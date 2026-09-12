// MoonSec v1/v2/v3 — best-effort pipeline (beautify, trap removal,
// VM-assisted constant decoding) + full constant-table dump.
const { bestEffort } = require("./common");

async function deobfuscate(src, opts) {
    const { code, report } = await bestEffort(src, { ...opts, label: "moonsec" });
    return {
        code,
        report: {
            ...report,
            note:
                "MoonSec VM bytecode was not devirtualized; strings/constants and structure are recovered. " +
                "Partial output: readable control flow, decoded constants where statically safe.",
        },
    };
}

module.exports = { deobfuscate };
