// Shared AST passes usable on any obfuscator output.

const { parse } = require("./prometheus/mods/luaparse");
const beautify = require("./prometheus/mods/beautifier");
const { is, search } = require("./prometheus/mods/helper");
const query = require("./prometheus/mods/query");

defaultGuard();

function defaultGuard() {
    try {
        require("./prometheus/mods/luaparse").defaultOptions.comments = false;
    } catch {}
}

const isForeverLoop = (stat) =>
    stat &&
    (stat.type === "WhileStatement" || stat.type === "RepeatStatement") &&
    (stat.type === "RepeatStatement"
        ? is(stat.condition, { type: "TrueLiteral" }) || !stat.condition
        : is(stat.condition, { type: "TrueLiteral" }) || !stat.condition);

const bodyIsTrap = (body = []) =>
    body.length > 0 &&
    body.every((s) => isForeverLoop(s) || s.type === "BreakStatement" || (s.type === "DoStatement" && bodyIsTrap(s.body)));

/**
 * Remove anti-tamper traps:
 *   - `if <sanity> then while true do end end` / `repeat until false`-style dead loops
 *   - bare `while true do end` statements
 * Prometheus's sanity checks (valid ~= 'wj' -> infinite loop, etc.) collapse here.
 * @returns {{ ast: any, removed: number }}
 */
function stripAntitamper(src) {
    const ast = parse(src);
    let removed = 0;

    const clean = (body) => {
        if (!Array.isArray(body)) return;
        for (let i = body.length - 1; i >= 0; i--) {
            const stat = body[i];
            if (stat.type === "IfStatement") {
                // if EVERY clause body is only traps -> whole statement is a trap
                const clauses = stat.clauses || [];
                if (clauses.length && clauses.every((c) => bodyIsTrap(c.body))) {
                    body.splice(i, 1);
                    removed++;
                    continue;
                }
                clauses.forEach((c) => clean(c.body));
            } else if (stat.type === "DoStatement") {
                clean(stat.body);
                if (!stat.body.length) {
                    body.splice(i, 1);
                    removed++;
                }
            } else if (isForeverLoop(stat)) {
                body.splice(i, 1);
                removed++;
            } else if (stat.body) {
                clean(stat.body);
            }
        }
    };

    clean(ast.body);
    return { ast, removed };
}

/**
 * Dump every string literal with line numbers + quick threat-ish stats.
 */
function dumpStrings(src) {
    const lines = src.split("\n");
    const out = [];
    lines.forEach((line, i) => {
        const re = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
        let m;
        while ((m = re.exec(line))) {
            if (m[0].length < 3) continue;
            out.push({ line: i + 1, value: m[0].slice(1, -1) });
        }
    });
    return out;
}

/**
 * Full generic cleanup: antitamper strip + beautify.
 * The safe floor every module falls back to.
 */
function genericClean(src) {
    let removed = 0;
    let code = src;
    try {
        const r = stripAntitamper(code);
        removed = r.removed;
        code = beautify(r.ast, { solveMath: true });
    } catch {
        // unparseable -> at least beautify what we can textually
        code = beautify(code);
    }
    return { code, removedTraps: removed };
}

module.exports = { stripAntitamper, dumpStrings, genericClean, beautify };
