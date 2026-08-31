// WeAreDevs web obfuscator — best-effort pipeline.
const { bestEffort } = require("./common");

async function deobfuscate(src, opts) {
    const { code, report } = await bestEffort(src, { ...opts, label: "wearedevs" });
    return { code, report: { ...report, note: "Best-effort: strings/constants + structure recovered." } };
}

module.exports = { deobfuscate };
