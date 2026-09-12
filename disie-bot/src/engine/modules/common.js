// Shared best-effort pipeline for the "known family, no public devirtualizer"
// obfuscators (MoonSec, Moonveil, Hercules, PSU, Luartex, WeAreDevs, Luraph, ...).
//
// What we can do honestly, without a per-family devirtualizer:
//   1. beautify (undo minification, solve arithmetic obfuscation)
//   2. strip anti-tamper / sanity traps
//   3. VM-assisted constant decoding: find a leading constant table + decoder
//      function, run them inside the Luau sandbox, substitute decoded strings
//   4. dump the (still-encrypted) constant table into the report
//
// No terrain is assumed: the module never guesses what the script is "for".

const beautify = require("../prometheus/mods/beautifier");
const { parse } = require("../prometheus/mods/luaparse");
const { is, protectEnv } = require("../prometheus/mods/helper");
const { stripAntitamper, dumpStrings } = require("../passes");
const { evalLua } = require("../vm");

const MAX_SUBSTITUTIONS = 5000;

/**
 * Find (constant table, decoder fn) pairs and replace `decoder(<literal>)`
 * calls with the decoded string using the Luau VM.
 */
async function vmDecodeConstants(ast, log = () => {}) {
    // candidate tables: `local T = { ... }` mostly strings, size >= 8
    const tables = ast.body.filter(
        (s) =>
            s.type === "LocalStatement" &&
            s.variables.length === 1 &&
            s.init.length === 1 &&
            is(s.init[0], { type: "TableConstructorExpression" }) &&
            s.init[0].fields.length >= 8
    );
    if (!tables.length) return { substituted: 0, tableDump: null };

    const decoders = [];
    const scanFns = (body) => {
        for (const stat of body) {
            if (stat.type === "FunctionDeclaration" && stat.identifier && stat.parameters.length >= 1) decoders.push(stat);
            if (stat.type === "LocalStatement") {
                for (const init of stat.init)
                    if (is(init, { type: "FunctionDeclaration" }) && init.parameters.length >= 1) decoders.push(init);
            }
            if (stat.body) scanFns(Array.isArray(stat.body) ? stat.body : [stat.body]);
        }
    };
    scanFns(ast.body);

    if (!decoders.length) return { substituted: 0, tableDump: null };

    const table = tables[0];
    const tableName = table.variables[0].name;
    const tableSrc = beautify([table], { solveMath: false });

    const strings = table.init[0].fields.filter((f) => f.type === "StringLiteral" || (f.type === "TableValue" && is(f.value, { type: "StringLiteral" })));
    const tableDump = table.init[0].fields
        .map((f) => (f.value ? f.value.raw ?? f.value.value : f.raw))
        .filter((v) => typeof v === "string")
        .slice(0, 400);

    let best = null;
    for (const fn of decoders.slice(0, 24)) {
        const fnSrc = beautify([fn], { solveMath: false });
        const name = fn.identifier ? fn.identifier.name || fn.identifier.name : null;
        if (!name) continue;
        const probe = `${protectEnv}${tableSrc}\n${fnSrc}\nlocal ok, r = pcall(${name}, 1)\nreturn ok, type(r), tostring(r)`;
        try {
            const [ok, t, v] = await evalLua(probe);
            if (ok && (t === "string" || t === "number")) {
                best = { name, src: fnSrc };
                break;
            }
        } catch {
            // decoder needs more prelude; try once with the whole prelude up to the fn
            try {
                const idx = ast.body.indexOf(fn.identifier && fn.identifier.type ? fn : null);
                const prelude = ast.body.slice(0, Math.max(idx, 0) || 40);
                const probe2 = `${protectEnv}${beautify(prelude, { solveMath: false })}\nlocal ok, r = pcall(${name}, 1)\nreturn ok, type(r), tostring(r)`;
                const [ok, t] = await evalLua(probe2);
                if (ok && (t === "string" || t === "number")) {
                    best = { name, src: null, prelude: true };
                    break;
                }
            } catch {}
        }
    }

    if (!best) return { substituted: 0, tableDump };

    // substitute decoder(<literal>) calls
    let substituted = 0;
    const calls = [];
    const walk = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        if (
            node.type === "CallExpression" &&
            is(node.base, { type: "Identifier", name: best.name }) &&
            node.arguments.length === 1 &&
            (is(node.arguments[0], { type: "NumericLiteral" }) || is(node.arguments[0], { type: "StringLiteral" }))
        ) {
            calls.push(node);
        }
        for (const k of Object.keys(node)) {
            if (k === "parent") continue;
            const v = node[k];
            if (v && typeof v === "object") walk(v);
        }
    };
    walk(ast.body);

    if (!calls.length) return { substituted: 0, tableDump };

    // decode in one batch inside the VM
    const args = calls.slice(0, MAX_SUBSTITUTIONS).map((c) => c.arguments[0].raw ?? JSON.stringify(c.arguments[0].value));
    const chunk = best.prelude
        ? `${protectEnv}${beautify(ast.body.slice(0, 40), { solveMath: false })}\nlocal __r = {}\nlocal __a = {${args.join(",")}}\nfor i = 1, #__a do local ok, v = pcall(${best.name}, __a[i]) __r[i] = ok and v or nil end\nreturn __r`
        : `${protectEnv}${tableSrc}\n${best.src}\nlocal __r = {}\nlocal __a = {${args.join(",")}}\nfor i = 1, #__a do local ok, v = pcall(${best.name}, __a[i]) __r[i] = ok and v or nil end\nreturn __r`;

    let results = null;
    try {
        results = (await evalLua(chunk))[0];
    } catch (err) {
        log("vm decode batch failed:", err.message);
        return { substituted: 0, tableDump };
    }
    if (!results) return { substituted: 0, tableDump };

    calls.slice(0, MAX_SUBSTITUTIONS).forEach((call, i) => {
        const v = results[i + 1];
        if (typeof v === "string" && v.length >= 0) {
            // mutate in place into a StringLiteral
            delete call.arguments;
            delete call.base;
            Object.assign(call, { type: "StringLiteral", value: v, raw: JSON.stringify(v) });
            substituted++;
        }
    });

    return { substituted, tableDump };
}

/**
 * @param {string} src
 * @param {{ label: string, state: any, log?: (...a) => void }} opts
 */
async function bestEffort(src, { label, log = () => {} }) {
    const report = { obfuscator: label, mode: "best-effort", warnings: [] };

    let pretty;
    try {
        pretty = beautify(src);
        report.stages = { beautify: "ok" };
    } catch (err) {
        // beautifier died on exotic syntax (Luau backticks etc.) — keep raw
        pretty = src;
        report.stages = { beautify: `failed: ${err.message}` };
        report.warnings.push("beautifier failed, output kept as-is");
    }

    let ast = null;
    try {
        ast = parse(pretty);
    } catch (err) {
        report.warnings.push("parse failed: " + err.message);
    }

    let code = pretty;
    if (ast) {
        let decoded = 0;
        try {
            const r = await vmDecodeConstants(ast, log);
            decoded = r.substituted;
            if (r.tableDump) report.constantTable = r.tableDump;
            if (decoded) report.stages.vmDecode = `ok (${decoded} strings)`;
        } catch (err) {
            report.warnings.push("vm decode: " + err.message);
        }

        try {
            const clean = decoded ? beautify(ast, { solveMath: true }) : pretty;
            const r = stripAntitamper(clean);
            code = beautify(r.ast, { solveMath: true });
            report.removedTraps = r.removed;
            report.stages = { ...(report.stages || {}), antitamper: "ok" };
        } catch (err) {
            report.warnings.push("antitamper: " + err.message);
            code = beautify(ast, { solveMath: true });
        }
    }

    report.strings = dumpStrings(code).slice(0, 200).map((s) => s.value);
    report.lines = code.split("\n").length;
    return { code, report };
}

module.exports = { bestEffort, vmDecodeConstants };
