// Signature-based obfuscator detection.
//
// Two signal classes:
//  1. watermarks  - explicit banners some obfuscators leave behind (high confidence)
//  2. structure   - statistical/structural fingerprints (weighted, lower confidence)
//
// Never trusted for deobfuscation routing on its own: each module re-validates
// the shape it needs and falls back to the generic pipeline.

const WATERMARKS = [
    { family: "luartex", re: /obfuscated by\s*luartex|luartex\s*v?\d/i, weight: 0.95, label: "Luartex" },
    { family: "25ms", re: /discord\.gg\/25ms|obfuscated @\s*25ms/i, weight: 0.95, label: "25ms" },
    { family: "wearedevs", re: /wearedevs\.net\/obfuscator/i, weight: 0.95, label: "WeAreDevs" },
    { family: "prometheus", re: /obfuscated with prometheus|prometheus\.github\.io|by prometheus/i, weight: 0.9, label: "Prometheus" },
    { family: "moonsec", re: /moon ?sec|moonsecv[123]/i, weight: 0.9, label: "MoonSec" },
    { family: "moonveil", re: /moonveil/i, weight: 0.9, label: "Moonveil" },
    { family: "hercules", re: /hercules/i, weight: 0.9, label: "Hercules" },
    { family: "psu", re: /\bpsu\b|python\s*script\s*utility|psu\.dev|protected by psu/i, weight: 0.85, label: "PSU" },
    { family: "luraph", re: /luraph|LPH_(NO_VIRTUALIZE|JIT|CRASH|ENCSTR|LITE)/, weight: 0.95, label: "Luraph" },
    { family: "ironbrew2", re: /iron ?brew/i, weight: 0.9, label: "IronBrew2" },
    { family: "xen", re: /synapse xen|\bxen\b|CREATED BY XEN/i, weight: 0.8, label: "Synapse Xen" },
    { family: "luaobfuscator", re: /luaobfuscator\.com/i, weight: 0.9, label: "LuaObfuscator.com" },
];

// structural fingerprints ----------------------------------------------------

/** fraction of string literals that look like base64 blobs */
function base64TableRatio(src) {
    const strings = src.match(/"(?:[^"\\]|\\.)*"/g) || [];
    if (strings.length < 8) return 0;
    const b64 = strings.filter((s) => {
        const body = s.slice(1, -1);
        return body.length >= 4 && /^[A-Za-z0-9+/]+=*$/.test(body);
    });
    return b64.length / strings.length;
}

/** fraction of string literals built from \ddd escapes (classic const-table encryption) */
function escapedStringRatio(src) {
    const strings = src.match(/"(?:[^"\\]|\\.)*"/g) || [];
    if (strings.length < 8) return 0;
    const esc = strings.filter((s) => (s.match(/\\\d{1,3}/g) || []).length >= 4);
    return esc.length / strings.length;
}

/** long single-line ratio: obfuscators strip formatting */
function minifiedRatio(src) {
    const lines = src.split("\n").filter((l) => l.trim().length);
    if (!lines.length) return 0;
    const long = lines.filter((l) => l.length > 500).length;
    return long / lines.length;
}

/** VM dispatcher fingerprints: huge `if pc == N then` ladders or opcode-table loops */
function vmDispatcherScore(src) {
    let score = 0;
    const pcCmp = src.match(/==\s*\d{1,4}\s*then/g) || [];
    if (pcCmp.length > 100) score += 0.35;
    if (pcCmp.length > 500) score += 0.2;
    if (/while\s+true\s+do/.test(src) && pcCmp.length > 100) score += 0.2;
    const getfenvUnpack = src.match(/getfenv|setfenv/g) || [];
    if (getfenvUnpack.length >= 2) score += 0.1;
    const unpackOr = src.match(/\(\s*unpack\s+or\s+|or\s+unpack\s*\)/g) || [];
    if (unpackOr.length) score += 0.1;
    const bit = src.match(/bit32|\.band|\.bxor|\.lshift|\.rshift/g) || [];
    if (bit.length > 20) score += 0.15;
    if (/LPH_|VIRTUALIZE/.test(src)) score += 0;
    return Math.min(score, 0.85);
}

/** fraction of string literals that look like obfuscator constant blobs (printable, no spaces) */
function blobTableRatio(src) {
    const strings = src.match(/"(?:[^"\\\n]|\\.)*"/g) || [];
    if (strings.length < 8) return 0;
    const blobs = strings.filter((s) => {
        const body = s.slice(1, -1);
        return body.length >= 6 && /^[\x21-\x7e]+$/.test(body) && !/\s/.test(body);
    });
    return blobs.length / strings.length;
}

/** Prometheus-VM entry shape: `return (function(...) ... end)(getfenv() or ..., unpack or ..., ...)` */
function prometheusVmShape(src) {
    const head = src.slice(0, 3000);
    // getfenv/unpack-or live after the (huge, minified) const table in VM dumps
    const wide = src.length > 400000 ? src.slice(0, 400000) : src;
    const hasWrapper = /return\s*\(?\s*function\s*\(\s*\.\.\.\s*\)/.test(head);
    const hasGetfenv = /getfenv\s*\(\s*\)\s*or/.test(wide);
    const hasUnpack = /unpack\s+or/.test(wide);
    const hasBlobTable = /local\s+\w+\s*=\s*\{\s*"[^\s"]{6,}"/.test(head);
    if (hasGetfenv && hasUnpack) return 0.85;
    if (hasGetfenv && hasBlobTable) return 0.7;
    if (hasWrapper && hasBlobTable && hasUnpack) return 0.75;
    // wrapper alone is too common in clean code -> nearly no signal
    return hasWrapper ? 0.05 : 0;
}

/**
 * @param {string} src
 * @returns {{ family: string, label: string, confidence: number, vm: boolean, reasons: string[] }}
 */
function detect(src) {
    const reasons = [];
    const scores = {};

    for (const wm of WATERMARKS) {
        if (wm.re.test(src.slice(0, 20000))) {
            scores[wm.family] = (scores[wm.family] || 0) + wm.weight;
            reasons.push(`watermark: ${wm.label}`);
        }
    }

    const b64 = base64TableRatio(src);
    const blob = blobTableRatio(src);
    const esc = escapedStringRatio(src);
    const vm = vmDispatcherScore(src);
    const prom = prometheusVmShape(src);
    const mini = minifiedRatio(src);

    if (b64 > 0.6) {
        scores.prometheus = (scores.prometheus || 0) + 0.3;
        reasons.push(`const table is ${(b64 * 100) | 0}% base64`);
    }
    if (blob > 0.6 && mini > 0.5) {
        scores.prometheus = (scores.prometheus || 0) + 0.25;
        reasons.push(`const table is ${(blob * 100) | 0}% encoded blobs`);
    }
    if (esc > 0.6) {
        scores.generic_encrypted = (scores.generic_encrypted || 0) + 0.25;
        reasons.push(`const table is ${(esc * 100) | 0}% \\ddd-escaped`);
    }
    if (vm > 0.4) {
        scores.vm_generic = (scores.vm_generic || 0) + vm;
        reasons.push(`VM dispatcher fingerprint ${vm.toFixed(2)}`);
    }
    if (prom > 0.5) {
        scores.prometheus = (scores.prometheus || 0) + prom;
        reasons.push(`prometheus entry shape ${prom.toFixed(2)}`);
    }
    if (mini > 0.8) reasons.push("heavily minified");

    // prometheus VM implies the vmify path
    if (scores.prometheus > 0.55 && vm > 0.3) {
        scores.prometheus = (scores.prometheus || 0) + 0.1;
    }

    let best = null;
    for (const [family, confidence] of Object.entries(scores)) {
        if (!best || confidence > best.confidence) best = { family, confidence };
    }

    const isVm = vm >= 0.4;
    if (!best) {
        return {
            family: "unknown",
            label: "Unknown / not obfuscated",
            confidence: 0,
            vm: isVm,
            reasons,
        };
    }

    const labels = Object.fromEntries(WATERMARKS.map((w) => [w.family, w.label]));
    labels.prometheus = "Prometheus";
    labels.vm_generic = "Unknown VM-based";
    labels.generic_encrypted = "Unknown (encrypted constants)";

    return {
        family: best.family,
        label: labels[best.family] || best.family,
        confidence: Math.min(best.confidence, 1),
        vm: isVm,
        reasons,
    };
}

module.exports = { detect };
