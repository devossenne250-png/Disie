# 🥔 Disie — Lua Deobfuscation Discord Bot

A full rewrite of the `ib2bot` shell around a real, local deobfuscation engine.
No external "Oracle" dependency for the main path — the heavy lifting happens
in-process.

## What it handles

| Obfuscator | Pipeline | Result |
|---|---|---|
| **Prometheus (vmify)** | full devirtualizer: VM entry detection → constant-array decryption (Luau VM sandbox) → control-flow recovery (`uncff`) → inlining → string decryption → localify | ✅ readable source, decrypted strings, recovered decryption keys |
| **Prometheus (light)** | constant-array + string decryption, beautify, anti-tamper strip | ✅ cleaned source |
| **MoonSec v1/v2/v3** | detection, beautify, anti-tamper trap removal, VM-assisted constant decoding, constant-table dump | 🟡 best-effort (VM not devirtualized) |
| **Moonveil / Hercules / PSU / Luartex / WeAreDevs** | same best-effort path | 🟡 best-effort |
| **Luraph** | `LPH_*` pragma neutralization + best-effort | 🟡 best-effort |
| **IronBrew2** | detection + strings; full devirt via the bundled `LuaAnalysis.Ironbrew2` tool + optional decompiler API when the host can run it | 🟡/✅ host-dependent |
| **anything else** | beautify + constant folding + trap strip | 🟡 cleanup |

**Anti-tamper bypass** (Prometheus-style sanity checks, `while true do end`
traps, tamper callbacks) is stripped in every pipeline.

**Big files**: inputs up to **25 MB** (Discord's ceiling). Larger-than-one-file
outputs are split into `deobfuscated.part1.lua`, `part2`, … automatically.

## Single-file hosting (`bot.js` / `bot.py`)

For "paste a file into a host" platforms:

- **`bot.js`** — one self-contained Node file. Only dependency: `discord.js`
  (`npm i discord.js`, or most hosts install it for you). Contains the inlined
  parser/beautifier engine: obfuscator detection, beautify + constant folding,
  anti-tamper trap stripping, string dumping, JSON-file credits/premium/vouches,
  slash + prefix commands, optional status endpoint on `$PORT`, and a CLI mode
  (`node bot.js script.lua -o out.lua`).
  - **Auto-upgrade**: if the file sits inside this repository next to `src/`,
    it automatically loads the **full engine** (Prometheus devirtualizer +
    VM-assisted constant decoding) — no code changes needed.
  - Config via env/`.env`: `TOKEN`, `ADMIN_IDS`, `GUILD_ID`, `PORT`,
    `COOLDOWN_MS`.
- **`bot.py`** — the same UX for Python-only hosts (`pip install -U discord.py`).
  Engine scope is detection + string dump + text-level cleanup (Luraph pragmas,
  bare trap loops); it says so honestly in every reply. Config: `DISIE_TOKEN`
  (or `TOKEN`) + `DISIE_ADMINS`.

Rebuild `bot.js` after engine changes with `node tools/build-standalone.js`.

## Architecture

```
disie-bot/
├── src/
│   ├── index.js        Discord bot (slash + prefix commands, queue, cooldowns)
│   ├── cli.js          engine without Discord: node src/cli.js file.lua
│   ├── dashboard.js    http status page (0.0.0.0:$PORT, /api/status JSON)
│   ├── jobs.js         job runner + output chunking
│   ├── queue.js        single-worker queue (deobf is CPU-bound) + cooldowns
│   ├── input.js        file/codeblock/URL/reply extraction (25MB cap)
│   ├── store.js        node:sqlite — users, premium, codes, credits, vouches
│   └── engine/
│       ├── detector.js signature/statistical obfuscator detection
│       ├── vm.js       luau-web sandbox (constant evaluation)
│       ├── passes.js   anti-tamper strip, string dump, generic clean
│       ├── prometheus/ vendored devirtualizer (mods + reversing steps)
│       └── modules/    per-family routes (moonsec, hercules, luraph, ...)
└── test/run.js         13-case suite over real obfuscated samples
```

The deobfuscation engine is a stabilized library port of the `promdeobf`
research project (see `reference/promdeobf`), which itself targets the
Prometheus obfuscator (`reference/promdeobf/Prometheus` is the obfuscator the
samples were generated with). All research code quirks (`process.argv` probes,
console spam) are patched out; every stage degrades independently.

## Running

```bash
cd disie-bot
npm install
cp .env.example .env     # put your bot token in it
npm start                # bot + dashboard on :3000
```

No token? It still boots the dashboard and tells you what's missing.

### CLI (no Discord needed)

```bash
node src/cli.js obfuscated.lua -o clean.lua
node src/cli.js obfuscated.lua --detect
node src/cli.js obfuscated.lua --strings
node src/cli.js obfuscated.lua --force prometheus
```

### Tests

```bash
npm test   # runs the engine over 13 real samples from reference/promdeobf
```

## Bot commands

| Slash | Prefix | What |
|---|---|---|
| `/deobfuscate file:<.lua> [mode]` | `.l` (also `.prom` `.ib2` `.moonsec` `.hercules`) | full pipeline |
| `/detect` | `.detect` | identify the obfuscator |
| `/strings` | `.strings` | dump string constants to a file |
| `/status` `/stats` | `.status` | queue + usage |
| `/redeem CODE` | `.redeem CODE` | premium / credits codes |
| `/credits [@user]` | `.creds` | credit balance |
| `/gift @user n` | `.gift @user n` | gift credits |
| `/vouch @user` | `.vouch @user` | vouch (1/user/day) |
| `/leaderboard` | `.lb` | most vouched |
| `/help` | `.help` | help |

Free users: 30s cooldown, file + codeblock input.
Premium (`.access` for info): URLs, no cooldown. Admins: `.gencode premium` /
`.gencode credits <n>`.

## Security note

The uploaded `ib2-deobf (1).zip` contained a **live Discord bot token and an
API key** in its `.env`. They were scrubbed in this repo's extracted copy —
**revoke that token anyway** (Discord Developer Portal → Bot → Reset Token),
since it exists inside the uploaded archive in git history.

## Status dashboard

`http://localhost:3000` (or the exposed preview port) shows queue depth, job
history with per-job timing/size/family, and uptime. JSON at `/api/status`.

## Deploying somewhere with internet

The dev sandbox this was built in has an egress allowlist (npm/GitHub only), so
the Discord gateway can't be reached from there — the bot boots, attempts
login, reports the network error on the dashboard and stays alive. Anywhere
with normal outbound access it connects for real:

1. Node 22+ (`node --version` — `node:sqlite` needs 22.5+)
2. Get the code, then `cd disie-bot && npm install`
3. `cp .env.example .env` and fill in:
   - `TOKEN` — Discord Developer Portal → your app → Bot → Reset Token
   - `ADMIN_IDS` — your Discord user id
   - **Enable `MESSAGE CONTENT INTENT`** under Bot → Privileged Gateway Intents
     (the bot reads attachments/codeblocks from messages; without it, login is
     refused with `Used disallowed intents`)
4. `npm start` (or `node src/index.js`)
5. Invite the bot: Developer Portal → OAuth2 → URL generator → scopes
   `bot` + `applications.commands`; permissions: Send Messages, Attach Files,
   Embed Links, Read Message History

Slash commands register globally (can take a few minutes to show up). For
instant registration while testing, set `GUILD_ID` in `.env` to your server id.

Kept-alive options: any $5 VPS with `systemd`/`pm2`, or free-tier container
hosts (Railway, Fly.io, Replit, ...) — it's a single Node process; the
dashboard port is optional.
