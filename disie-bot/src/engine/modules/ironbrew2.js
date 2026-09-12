// IronBrew2 — deobfuscation via the bundled LuaAnalysis.Ironbrew2 tool
// (reference/ib2bot-main/ib2deobf, Windows/.NET) and optional bytecode
// decompiler API ("Oracle", as used by the original bot).
//
// On a host that can run the tool (or with IB2_TOOL pointing at an equivalent
// binary) this produces bytecode, which is then decompiled via:
//   * ORACLE_API_URL + ORACLE_KEY  (self-hosted / keyed service), or
//   * nothing -> bytecode is returned so the user can decompile elsewhere.
//
// Without the tool we still detect ib2 and dump its readable strings.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const os = require("os");
const { bestEffort } = require("./common");
const { detect } = require("../detector");

const DEFAULT_TOOL_DIR = path.resolve(__dirname, "../../../reference/ib2bot-main/ib2deobf");

function findTool() {
    const dir = process.env.IB2_TOOL_DIR || DEFAULT_TOOL_DIR;
    const exe = path.join(dir, "LuaAnalysis.Ironbrew2.exe");
    return fs.existsSync(exe) ? { dir, exe } : null;
}

function runTool(src) {
    const tool = findTool();
    if (!tool) throw new Error("IronBrew2 tool not available on this host");
    const id = Math.random().toString(16).slice(2, 18);
    const input = path.join(os.tmpdir(), `ib2-${id}.lua`);
    const output = path.join(os.tmpdir(), `ib2-${id}.luac`);
    fs.writeFileSync(input, src);
    return new Promise((resolve, reject) => {
        const proc = spawn(tool.exe, [input, output], { cwd: tool.dir, stdio: ["ignore", "ignore", "ignore"] });
        proc.on("error", reject);
        proc.on("exit", (code) => {
            if (code) return reject(new Error(`ib2 tool exited ${code}`));
            try {
                const buf = fs.readFileSync(output);
                fs.rmSync(input, { force: true });
                resolve(buf);
            } catch (err) {
                reject(new Error("ib2 tool produced no bytecode"));
            }
        });
    });
}

/** Decompile Lua bytecode via a keyed HTTP API (parity with the old bot's OracleClient). */
async function oracleDecompile(bytecode) {
    const key = process.env.ORACLE_KEY;
    const url = process.env.ORACLE_API_URL || `https://oracle.mshq.dev/decompile?key=${key}&version=2`;
    if (!key && !(process.env.ORACLE_API_URL)) throw new Error("no decompiler API configured (set ORACLE_KEY or ORACLE_API_URL)");
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: bytecode.toString("base64"), decompilerOptions: {} }),
    });
    if (!res.ok) throw new Error(`decompiler API ${res.status}`);
    return await res.text();
}

async function deobfuscate(src, opts = {}) {
    const log = opts.log || (() => {});
    if (findTool()) {
        try {
            log("[ib2] running external tool...");
            const bytecode = await runTool(src);
            try {
                const code = await oracleDecompile(bytecode);
                return { code, report: { obfuscator: "ironbrew2", mode: "tool+decompiler" } };
            } catch (err) {
                return {
                    code: null,
                    bytecode,
                    report: { obfuscator: "ironbrew2", mode: "tool", warnings: [`bytecode recovered, decompile failed: ${err.message}`] },
                };
            }
        } catch (err) {
            log("[ib2] tool failed:", err.message);
        }
    }
    const { code, report } = await bestEffort(src, { ...opts, label: "ironbrew2" });
    return {
        code,
        report: {
            ...report,
            note:
                "Full IronBrew2 devirtualization needs the ib2 tool + decompiler API (see README: IronBrew2 section). " +
                "Recovered strings and structure only.",
        },
    };
}

module.exports = { deobfuscate, findTool, oracleDecompile };
