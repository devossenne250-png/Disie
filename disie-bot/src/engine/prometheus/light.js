// Prometheus module: full devirtualization for vmify-style output,
// constant-array/string decryption + cleanup for light obfuscation.

const { devirtualize, NotVmStyle } = require("./devirt");
const beautify = require("./mods/beautifier");
const { parse } = require("./mods/luaparse");
const { stripAntitamper } = require("../passes");
const { detect } = require("../detector");

const runStep = (step, ...args) => require("./reversing/" + step)(...args);

async function deobfuscate(src, { state, log = () => {} }) {
    const report = { obfuscator: "prometheus", attempts: [] };

    // 1) VM path
    try {
        const r = await devirtualize(src, { state, log });
        return { code: r.code, report: { ...report, mode: "vm", ...r.report } };
    } catch (err) {
        report.attempts.push(`vm: ${err.name === "NotVmStyle" ? err.message : "failed: " + err.message}`);
        log("[prometheus] vm path unavailable ->", err.message);
    }

    // 2) light path (obfuscation without vmify: const array + encrypted strings)
    const warnings = [];
    report.mode = "light";
    let ast;
    const pretty = beautify(src);
    try {
        ast = parse(pretty);
    } catch (err) {
        return {
            code: pretty,
            report: { ...report, mode: "beautify-only", warnings: ["parse failed: " + err.message] },
        };
    }

    const Options = { fork: null, iterStats: [] };

    try {
        await runStep("constarray", ast, [], state, Options);
        report.mode = "light";
        report.stages = { constarray: "ok" };
    } catch (err) {
        warnings.push("constarray: " + err.message);
    }

    try {
        await runStep("decrypt", ast.body, Options.iterStats, {}, state);
        report.stages = { ...(report.stages || {}), decrypt: "ok" };
    } catch (err) {
        warnings.push("decrypt: " + err.message);
    }

    let removedTraps = 0;
    try {
        const r = stripAntitamper(beautify(ast, { solveMath: true }));
        removedTraps = r.removed;
        const cleaned = require("../passes").beautify(r.ast, { solveMath: false });
        return {
            code: cleaned,
            report: { ...report, warnings, removedTraps },
        };
    } catch (err) {
        warnings.push("antitamper: " + err.message);
    }

    return {
        code: beautify(ast, { solveMath: true }),
        report: { ...report, warnings },
    };
}

module.exports = { deobfuscate, detect };
