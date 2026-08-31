// Engine entry: detect -> route to the family module -> normalize result.

const { detect } = require("./detector");
const { getState } = require("./vm");

const MODULES = {
    prometheus: require("./prometheus/light"),
    moonsec: require("./modules/moonsec"),
    moonveil: require("./modules/moonveil"),
    hercules: require("./modules/hercules"),
    psu: require("./modules/psu"),
    luraph: require("./modules/luraph"),
    ironbrew2: require("./modules/ironbrew2"),
    luartex: require("./modules/luartex"),
    wearedevs: require("./modules/wearedevs"),
    generic: require("./modules/generic"),
};

// detector family -> module key
const ROUTE = {
    prometheus: "prometheus",
    vm_generic: "generic",
    generic_encrypted: "generic",
    unknown: "generic",
};

/**
 * @param {string} src
 * @param {{ log?: (...a) => void, force?: string }} opts
 */
async function deobfuscate(src, opts = {}) {
    const log = opts.log || (() => {});
    const detection = detect(src);
    log(`[engine] detected: ${detection.family} (${(detection.confidence * 100) | 0}%) ${detection.reasons.join("; ")}`);

    // structural noise below 0.5 -> generic floor; prometheus is safe to try from 0.25
    // (its devirt path re-validates the VM shape and degrades gracefully)
    const floor = detection.family === "prometheus" ? 0.25 : 0.5;
    const routeFamily = detection.confidence >= floor ? detection.family : "unknown";
    const key =
        opts.force && MODULES[opts.force]
            ? opts.force
            : ROUTE[routeFamily] || (MODULES[routeFamily] ? routeFamily : "generic");

    const mod = MODULES[key] || MODULES.generic;
    const state = await getState();

    const result = await mod.deobfuscate(src, { state, log });
    return {
        detection,
        routedTo: key,
        code: result.code,
        bytecode: result.bytecode || null,
        report: result.report,
    };
}

module.exports = { deobfuscate, detect };
