// Status dashboard: plain node:http, no framework.
//   GET /          -> status page
//   GET /api/status -> JSON

const http = require("http");
const { summary, state } = require("./state");

let server = null;

function renderPage(s, extra = {}) {
    const rows = s.recentJobs
        .map(
            (j) => `<tr>
        <td>${new Date(j.at).toLocaleTimeString()}</td>
        <td>${j.kind}</td>
        <td>${j.family ?? "-"}</td>
        <td>${j.bytes ? (j.bytes / 1024).toFixed(0) + " KB" : "-"}</td>
        <td>${j.ms ? j.ms + " ms" : "-"}</td>
        <td class="${j.ok ? "ok" : "bad"}">${j.ok ? "ok" : "failed: " + ((j.error || "").slice(0, 60) || "?")}</td>
      </tr>`
        )
        .join("\n");

    return `<!doctype html>
<html><head><meta charset="utf-8"><title>Disie deob bot</title>
<meta http-equiv="refresh" content="10">
<style>
 body { font-family: ui-monospace, monospace; background:#111318; color:#dbe1f0; margin:2rem; }
 h1 { color:#8ea1ff; } .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:1rem; margin:1.5rem 0; }
 .card { background:#1a1c25; border:1px solid #2b2e3f; border-radius:8px; padding:1rem; }
 .ok { color:#57d97a; } .bad { color:#ff6b6b; }
 table { border-collapse: collapse; width:100%; } td, th { border:1px solid #2b2e3f; padding:4px 8px; text-align:left; font-size:.85rem;}
 code { color:#8ea1ff; }
</style></head><body>
<h1>🥔 Disie — Lua deobfuscation bot</h1>
<p>${s.online ? `<span class="ok">● online</span> as <code>${s.botTag ?? "?"}</code>` : `<span class="bad">● offline</span> — set <code>TOKEN</code> in <code>disie-bot/.env</code> to connect${state.lastError ? ` <span class="bad">(${state.lastError})</span>` : ""}`}</p>
<div class="grid">
 <div class="card"><b>Uptime</b><br>${Math.floor(s.uptimeSec / 60)}m ${s.uptimeSec % 60}s</div>
 <div class="card"><b>Queue</b><br>${s.busy} running · ${s.queueDepth} waiting</div>
 <div class="card"><b>Jobs</b><br>${s.queueStats?.processed ?? 0} processed · ${s.queueStats?.failed ?? 0} failed</div>
 <div class="card"><b>Data</b><br>${((s.queueStats?.totalBytes ?? 0) / 1048576).toFixed(1)} MB handled</div>
</div>
<h2>Recent jobs</h2>
<table><tr><th>time</th><th>kind</th><th>family</th><th>size</th><th>took</th><th>status</th></tr>
${rows || '<tr><td colspan="6">no jobs yet — drop a script on the bot</td></tr>'}
</table>
<p>Engines: Prometheus <b>full devirtualizer</b> (VM + string-decrypt + control-flow recovery), MoonSec/Moonveil/Hercules/PSU/Luraph/Luartex/IronBrew2 detection + best-effort recovery, anti-tamper trap stripping, VM-assisted constant decoding.</p>
</body></html>`;
}

function startDashboard(port = process.env.PORT || 3000) {
    if (server) return server;
    server = http.createServer((req, res) => {
        if (req.url === "/api/status") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(summary(), null, 2));
            return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(renderPage(summary()));
    });
    server.listen(Number(port), "0.0.0.0", () => {
        console.log(`[dashboard] listening on 0.0.0.0:${port}`);
    });
    return server;
}

module.exports = { startDashboard };
