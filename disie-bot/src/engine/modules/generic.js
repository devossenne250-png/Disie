// Unknown obfuscator / clean script — generic floor: beautify + trap strip.
const { genericClean, dumpStrings } = require("../passes");

async function deobfuscate(src, opts = {}) {
    const { code, removedTraps } = genericClean(src);
    return {
        code,
        report: {
            obfuscator: "generic",
            mode: "cleanup",
            removedTraps,
            strings: dumpStrings(code).slice(0, 200).map((s) => s.value),
            lines: code.split("\n").length,
        },
    };
}

module.exports = { deobfuscate };
