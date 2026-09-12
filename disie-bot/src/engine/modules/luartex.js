// Luartex / WeAreDeors-style web obfuscators — best-effort pipeline.
const { bestEffort } = require("./common");
const mk = (label) => async (src, opts) => {
    const { code, report } = await bestEffort(src, { ...opts, label });
    return { code, report: { ...report, note: "Best-effort: strings/constants + structure recovered." } };
};

module.exports = { deobfuscate: mk("luartex") };
