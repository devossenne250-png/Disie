// Hercules — best-effort pipeline (see modules/common.js).
const { bestEffort } = require("./common");

async function deobfuscate(src, opts) {
    const { code, report } = await bestEffort(src, { ...opts, label: "hercules" });
    return { code, report: { ...report, note: "Best-effort: strings/constants + structure recovered, VM not devirtualized." } };
}

module.exports = { deobfuscate };
