// Luraph — LPH_* pragmas survive obfuscation and litter the output.
// Bare pragmas (LPH_CRASH()) are removed; wrapping pragmas are neutralized by
// declaring them as identity functions so the cleaned output stays runnable.
const { bestEffort } = require("./common");

const PRAGMAS = ["LPH_NO_VIRTUALIZE", "LPH_JIT", "LPH_JIT_MAX", "LPH_ENCNUM", "LPH_ENCSTR", "LPH_OBFUSATED", "LPH_LIT", "LPH_CRASH"];

async function deobfuscate(src, opts) {
    const found = PRAGMAS.filter((p) => src.includes(p));
    let prelude = "";
    for (const p of found) {
        if (p === "LPH_CRASH") {
            src = src.split(`${p}()`).join("");
        } else {
            prelude += `local function ${p}(...) return ... end\n`;
        }
    }

    const { code, report } = await bestEffort(src, { ...opts, label: "luraph" });
    return {
        code: prelude + code,
        report: {
            ...report,
            pragmas: found,
            note: "Best-effort: strings/constants + structure recovered, VM not devirtualized.",
        },
    };
}

module.exports = { deobfuscate };
