// Test harness: runs the engine over a matrix of real obfuscated samples
// from reference/promdeobf and reports per-sample outcomes.
// Usage: node test/run.js [filter]

const fs = require("fs");
const path = require("path");
const { deobfuscate } = require("../src/engine");

const REF = path.resolve(__dirname, "../../reference/promdeobf");

const CASES = [
    { name: "prom-vm-hello", file: "samples/hello.lua", expect: /Hello, world!/ },
    { name: "prom-light-medium", file: "samples/medium/onmeow.lua" },
    { name: "prom-light-hello-encstr", file: "samples/encrypt_strings/hello.lua", expect: /hello/ },
    { name: "prom-vm-out1", file: "out/1.lua" },
    { name: "prom-vm-out41", file: "out/41.lua" },
    { name: "prom-vm-out68", file: "out/68.lua" },
    { name: "luartex", file: "samples/luartex.txt" },
    { name: "25ms", file: "samples/25ms/print_hi.lua" },
    { name: "wearedevs", file: "samples/wearedevs/hi.lua" },
    { name: "big-submitted-1.4mb", file: "samples/submitted/1.lua", maxSeconds: 600 },
    { name: "prom-vm-out68-forced-vm", file: "out/68.lua", force: "prometheus" },
    { name: "clean-lua", file: "samples/src/print.lua" },
    { name: "antitamper-full", file: "samples/antitampers/full.lua" },
];

const only = process.argv[2];

function ms(n) {
    return n >= 1000 ? (n / 1000).toFixed(1) + "s" : n + "ms";
}

(async () => {
    const results = [];
    for (const c of CASES) {
        if (only && !c.name.includes(only)) continue;
        const p = path.join(REF, c.file);
        if (!fs.existsSync(p)) {
            results.push({ ...c, status: "missing" });
            continue;
        }
        const src = fs.readFileSync(p, "utf8");
        const t0 = Date.now();
        process.stdout.write(`\n=== ${c.name} (${src.length} bytes) ...\n`);
        try {
            const r = await deobfuscate(src, { log: () => {}, force: c.force });
            const dt = Date.now() - t0;
            const code = String(r.code || "");
            const okExpect = c.expect ? c.expect.test(code) : true;
            const status = !code ? "no-code" : okExpect ? "pass" : "ok(expect-miss)";
            results.push({ ...c, status, dt, family: r.detection.family, mode: r.report.mode, lines: r.report.lines });
            console.log(`    -> ${status} [${r.detection.family}/${r.report.mode}] ${ms(dt)}, ${r.report.lines ?? code.split("\n").length} lines`);
            if (c.expect && !okExpect) console.log("    expected", c.expect, "got:", code.slice(0, 200));
        } catch (err) {
            results.push({ ...c, status: "error", dt: Date.now() - t0, err: err.message });
            console.log("    -> ERROR", err.message.slice(0, 300));
        }
    }

    console.log("\n================ SUMMARY ================");
    for (const r of results) {
        console.log(
            `${r.status.padEnd(16)} ${String(r.dt ?? "-").padStart(8)} ${r.name.padEnd(24)} ${r.family ?? "-"}`
        );
    }
    const bad = results.filter((r) => r.status === "error");
    console.log(`\n${results.length - bad.length}/${results.length} cases clean`);
    process.exit(bad.length ? 1 : 0);
})();
