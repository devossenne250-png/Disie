#!/usr/bin/env node
// CLI: use the engine without Discord.
//   node src/cli.js <file.lua> [-o out.lua] [--force prometheus] [--detect] [--strings]

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { deobfuscate } = require("./engine");
const { dumpStrings } = require("./engine/passes");
require("./cache-dir").ensure();

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const get = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
};
const out = get("-o") || get("--out");
const force = get("--force");
const detectOnly = args.includes("--detect");
const stringsOnly = args.includes("--strings");

if (!file) {
    console.error(`Usage: node src/cli.js <file.lua> [-o out.lua] [--force <engine>] [--detect] [--strings]
Engines: prometheus moonsec moonveil hercules psu luraph ironbrew2 luartex wearedevs generic`);
    process.exit(1);
}

const src = fs.readFileSync(file, "utf8");
const log = (...a) => console.error("[engine]", ...a);

(async () => {
    if (detectOnly) {
        const { detect } = require("./engine");
        console.log(JSON.stringify(detect(src), null, 2));
        return;
    }

    if (stringsOnly) {
        const all = [...new Set(dumpStrings(src).map((s) => s.value))];
        console.log(all.map((v, i) => `${i + 1}\t${JSON.stringify(v)}`).join("\n"));
        return;
    }

    const t0 = Date.now();
    const result = await deobfuscate(src, { force, log });
    const code = String(result.code ?? "");
    const r = result.report;

    console.error("────────────────────────────────────────────");
    console.error(`detected : ${result.detection.label} (${Math.round(result.detection.confidence * 100)}%)`);
    console.error(`pipeline : ${r.mode ?? "cleanup"} → ${code.split("\n").length} lines in ${Date.now() - t0}ms`);
    if (r.removedTraps) console.error(`traps    : ${r.removedTraps} anti-tamper blocks removed`);
    if (r.warnings?.length) console.error(`warnings : ${r.warnings.join(" | ")}`);
    console.error("────────────────────────────────────────────");

    if (out) {
        fs.writeFileSync(out, code);
        console.error(`written  : ${out}`);
    } else {
        console.log(code);
    }
})().catch((err) => {
    console.error("FAILED:", err.message);
    process.exit(1);
});
