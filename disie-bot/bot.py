#!/usr/bin/env python3
"""
Disie — single-file Discord Lua deobfuscation bot (Python / discord.py).

For Python-only hosts. Same commands as the Node bot; engine is detection +
string dumping + text-level cleanup (pragmas, bare trap loops). For the full
Prometheus devirtualizer use the Node bot (bot.js / disie-bot/).

Setup:
    pip install -U discord.py
    export DISIE_TOKEN="your-token"          (or put in .env next to this file)
    export DISIE_ADMINS="1511685692357611764"
    python bot.py

Enable MESSAGE CONTENT INTENT in the Developer Portal before running.
"""

import json
import os
import random
import re
import string
import time

# ---------------------------------------------------------------------------
# engine (pure functions, no discord dependency)
# ---------------------------------------------------------------------------

WATERMARKS = [
    ("luartex", re.compile(r"obfuscated by\s*luartex|luartex\s*v?\d", re.I), 0.95, "Luartex"),
    ("25ms", re.compile(r"discord\.gg/25ms|obfuscated @\s*25ms", re.I), 0.95, "25ms"),
    ("wearedevs", re.compile(r"wearedevs\.net/obfuscator", re.I), 0.95, "WeAreDevs"),
    ("prometheus", re.compile(r"obfuscated with prometheus|prometheus\.github\.io|by prometheus", re.I), 0.9, "Prometheus"),
    ("moonsec", re.compile(r"moon ?sec|moonsecv[123]", re.I), 0.9, "MoonSec"),
    ("moonveil", re.compile(r"moonveil", re.I), 0.9, "Moonveil"),
    ("hercules", re.compile(r"hercules", re.I), 0.9, "Hercules"),
    ("psu", re.compile(r"\bpsu\b|python\s*script\s*utility|psu\.dev|protected by psu", re.I), 0.85, "PSU"),
    ("luraph", re.compile(r"luraph|LPH_(NO_VIRTUALIZE|JIT|CRASH|ENCSTR|LITE)"), 0.95, "Luraph"),
    ("ironbrew2", re.compile(r"iron ?brew", re.I), 0.9, "IronBrew2"),
    ("xen", re.compile(r"synapse xen|\bxen\b|CREATED BY XEN", re.I), 0.8, "Synapse Xen"),
    ("luaobfuscator", re.compile(r"luaobfuscator\.com", re.I), 0.9, "LuaObfuscator.com"),
]

LABELS = dict((f, l) for f, _, _, l in WATERMARKS)
LABELS.update({
    "prometheus": "Prometheus",
    "vm_generic": "Unknown VM-based",
    "generic_encrypted": "Unknown (encrypted constants)",
})

STRING_RE = re.compile(r'"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'')


def _string_list(src: str):
    return STRING_RE.findall(src)


def detect(src: str) -> dict:
    reasons = []
    scores = {}
    head = src[:20000]
    for family, rx, weight, label in WATERMARKS:
        if rx.search(head):
            scores[family] = scores.get(family, 0.0) + weight
            reasons.append(f"watermark: {label}")

    strings = _string_list(src)
    if len(strings) >= 8:
        b64 = [s for s in strings if len(s) >= 6 and re.fullmatch(r'"[A-Za-z0-9+/]+=*"', s)]
        if len(b64) / len(strings) > 0.6:
            scores["prometheus"] = scores.get("prometheus", 0.0) + 0.3
            reasons.append(f"const table is {int(len(b64) / len(strings) * 100)}% base64")

    pc_cmps = re.findall(r"==\s*\d{1,4}\s*then", src)
    vm = 0.0
    if len(pc_cmps) > 100:
        vm += 0.35
    if len(pc_cmps) > 500:
        vm += 0.2
    if re.search(r"while\s+true\s+do", src) and len(pc_cmps) > 100:
        vm += 0.2
    if len(re.findall(r"getfenv|setfenv", src)) >= 2:
        vm += 0.1
    if re.search(r"\(\s*unpack\s+or\s+|or\s+unpack\s*\)", src):
        vm += 0.1
    if len(re.findall(r"bit32|\.band|\.bxor|\.lshift|\.rshift", src)) > 20:
        vm += 0.15
    vm = min(vm, 0.85)
    if vm > 0.4:
        scores["vm_generic"] = scores.get("vm_generic", 0.0) + vm
        reasons.append(f"VM dispatcher fingerprint {vm:.2f}")

    wide = src[:400000]
    has_getfenv = bool(re.search(r"getfenv\s*\(\s*\)\s*or", wide))
    has_unpack = bool(re.search(r"unpack\s+or", wide))
    has_blob_table = bool(re.search(r'local\s+\w+\s*=\s*\{\s*"[^\s"]{6,}"', src[:3000]))
    prom = 0.0
    if has_getfenv and has_unpack:
        prom = 0.85
    elif has_getfenv and has_blob_table:
        prom = 0.7
    if prom > 0.5:
        scores["prometheus"] = scores.get("prometheus", 0.0) + prom
        reasons.append(f"prometheus entry shape {prom:.2f}")

    best = max(scores.items(), key=lambda kv: kv[1]) if scores else None
    if not best:
        return {"family": "unknown", "label": "Unknown / not obfuscated", "confidence": 0.0, "vm": vm >= 0.4, "reasons": reasons}
    family, confidence = best
    return {"family": family, "label": LABELS.get(family, family), "confidence": min(confidence, 1.0), "vm": vm >= 0.4, "reasons": reasons}


def dump_strings(src: str, limit: int = 5000):
    out = []
    for lineno, line in enumerate(src.splitlines(), 1):
        for m in STRING_RE.finditer(line):
            if len(m.group(0)) >= 3:
                out.append((lineno, m.group(0)[1:-1]))
            if len(out) >= limit:
                return out
    return out


LPH_PRAGMAS = ["LPH_NO_VIRTUALIZE", "LPH_JIT", "LPH_JIT_MAX", "LPH_ENCNUM", "LPH_ENCSTR", "LPH_OBFUSATED", "LPH_LIT", "LPH_CRASH"]


def cleanup(src: str) -> dict:
    """Text-level cleanup: Luraph pragmas + bare trap loops. Never rewrites code it can't parse."""
    removed = 0
    out = src
    for p in LPH_PRAGMAS:
        if f"{p}()" in out:
            out = out.replace(f"{p}()", "")
            removed += 1
    bare_trap = re.compile(r"(?m)^\s*while\s+true\s+do\s+end\s*$")
    out, n = bare_trap.subn("", out)
    removed += n
    return {"code": out, "removedTraps": removed}


def deobfuscate(src: str, mode: str = None) -> dict:
    detection = detect(src)
    cleaned = cleanup(src)
    return {
        "detection": detection,
        "code": cleaned["code"],
        "report": {
            "mode": "text-cleanup",
            "removedTraps": cleaned["removedTraps"],
            "lines": cleaned["code"].count("\n") + 1,
            "note": "Python standalone: detection + string dump + pragma/trap cleanup. "
            "For the full Prometheus devirtualizer run the Node bot (bot.js).",
        },
    }


# ---------------------------------------------------------------------------
# storage (JSON file) + tiny helpers
# ---------------------------------------------------------------------------

DATA_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bot-data.json")
COOLDOWN_MS = int(os.environ.get("DISIE_COOLDOWN_MS", "30000"))
MAX_BYTES = 25 * 1024 * 1024


def _load_db():
    try:
        with open(DATA_FILE) as f:
            db = json.load(f)
    except Exception:
        db = {}
    db.setdefault("users", {})
    db.setdefault("codes", {})
    db.setdefault("vouches", {})
    db.setdefault("stats", {"jobs_total": 0, "bytes_total": 0})
    return db


DB = _load_db()


def save_db():
    with open(DATA_FILE, "w") as f:
        json.dump(DB, f)


def get_user(uid: str) -> dict:
    return DB["users"].get(uid) or {"credits": 0, "premium": False, "tier": 0, "vouches": 0, "jobs": 0, "gifted": []}


def set_user(uid: str, u: dict):
    DB["users"][uid] = u
    save_db()


def is_premium(uid: str) -> bool:
    u = get_user(uid)
    return bool(u.get("premium") or u.get("tier", 0) > 0)


def gen_code(kind="premium", value=1):
    chunk = lambda: "".join(random.choices(string.ascii_uppercase + string.digits, k=4))
    code = f"{chunk()}-{chunk()}-{chunk()}"
    DB["codes"][code] = {"kind": kind, "used": False, "value": value}
    save_db()
    return code


# ---------------------------------------------------------------------------
# discord layer
# ---------------------------------------------------------------------------

def main():
    import discord
    from discord import app_commands

    token = os.environ.get("DISIE_TOKEN")
    if not token:
        env_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
        if os.path.exists(env_file):
            with open(env_file) as f:
                for line in f:
                    if line.startswith("DISIE_TOKEN="):
                        token = line.split("=", 1)[1].strip()
                    elif line.startswith("TOKEN="):
                        token = line.split("=", 1)[1].strip()
    admins = set(filter(None, os.environ.get("DISIE_ADMINS", "").split(",")))

    intents = discord.Intents.default()
    intents.message_content = True
    client = discord.Client(intents=intents)
    tree = app_commands.CommandTree(client)

    cooldowns = {}

    def cd_left(uid: str) -> int:
        if is_premium(uid):
            return 0
        return max(0, int(cooldowns.get(uid, 0) - time.time() * 1000))

    def hit_cd(uid: str):
        cooldowns[uid] = time.time() * 1000 + COOLDOWN_MS

    async def extract_source(message_or_int=None, *, attachment=None, code=None, url=None, premium=False):
        if attachment is not None:
            if attachment.size > MAX_BYTES:
                return None, f"File too large ({attachment.size / 1048576:.1f}MB)."
            data = await attachment.read()
            return data.decode("utf-8", "replace"), None
        if code and code.strip():
            code = re.sub(r"^```(?:\w{0,5}\n)?", "", code.strip())
            code = re.sub(r"```$", "", code)
            return code, None
        if url:
            if not premium:
                return None, "URLs need premium."
            import aiohttp

            async with aiohttp.ClientSession() as s:
                async with s.get(url) as r:
                    if r.status != 200:
                        return None, f"Download failed (HTTP {r.status})."
                    return await r.text(), None
        if message_or_int is not None:
            content = message_or_int.content or ""
            m = re.search(r"```(?:\w{0,5}\n)?([\s\S]*?)\n?```", content) or re.search(r"`([^`]+)`", content)
            if m and m.group(1).strip():
                return m.group(1), None
            if message_or_int.attachments:
                att = message_or_int.attachments[0]
                if att.size > MAX_BYTES:
                    return None, f"File too large ({att.size / 1048576:.1f}MB)."
                data = await att.read()
                return data.decode("utf-8", "replace"), None
            m = re.search(r"\bhttps?://\S+", content)
            if m:
                if not premium:
                    return None, "URLs need premium (`.access`)."
                return await extract_source(url=m.group(0), premium=True)
        return None, "No file, codeblock or URL detected."

    def result_embed(r: dict, ms: int):
        d, rep = r["detection"], r["report"]
        desc = [
            f"**Detected:** {d['label']} ({int(d['confidence'] * 100)}%)",
            "*(" + " · ".join(d["reasons"][:3]) + ")*" if d["reasons"] else None,
            f"**Pipeline:** {rep['mode']} · **Lines:** {rep['lines']} · **Took:** {ms}ms",
            f"**Anti-tamper/pragma removals:** {rep['removedTraps']}" if rep["removedTraps"] else None,
            f"📝 {rep['note']}" if rep.get("note") else None,
        ]
        return discord.Embed(title=f"Deobfuscated — {d['label']}", description="\n".join(x for x in desc if x), color=0x5865F2)

    async def run_deobf(respond, src: str, uid: str, premium: bool):
        left = cd_left(uid)
        if left > 0:
            return await respond(f"⏳ **{left // 1000}s** cooldown left. Premium has none.", file=None)
        hit_cd(uid)
        await respond("Working…", file=None)
        t0 = time.time()
        r = await _run_async(src)
        ms = int((time.time() - t0) * 1000)
        DB["stats"]["jobs_total"] += 1
        DB["stats"]["bytes_total"] += len(src)
        save_db()
        u = get_user(uid)
        u["jobs"] = u.get("jobs", 0) + 1
        set_user(uid, u)
        code = r["code"]
        fname = "deobfuscated.lua"
        if len(code.encode()) > 7_500_000:
            fname = "deobfuscated_PART1.lua"
        import io

        f = discord.File(io.BytesIO(code.encode()), filename=fname)
        await respond(embed=result_embed(r, ms), file=f)

    # engine work is CPU-bound; run it off the event loop
    import asyncio

    async def _run_async(src: str) -> dict:
        return await asyncio.get_event_loop().run_in_executor(None, lambda: deobfuscate(src))

    # ---- slash commands ---------------------------------------------------

    @tree.command(name="deobfuscate", description="Deobfuscate a Lua script")
    @app_commands.describe(file="Script file", code="Paste the script", url="Direct URL (premium)")
    async def slash_deobf(interaction: discord.Interaction, file: discord.Attachment = None, code: str = None, url: str = None):
        src, err = await extract_source(interaction, attachment=file, code=code, url=url, premium=is_premium(interaction.user.id))
        if src is None:
            return await interaction.response.send_message(f"❌ {err}", ephemeral=True)
        await interaction.response.defer()
        msgs = []

        async def respond(text=None, embed=None, file=None):
            kwargs = {"content": text}
            if embed:
                kwargs["embed"] = embed
            if file:
                kwargs["attachments"] = [file]
            if not msgs:
                msgs.append(await interaction.followup.send(**kwargs, wait=True))
            else:
                await interaction.followup.send(**kwargs)

        # respond() above is post-defer; send the "Working…" via followup too
        await run_deobf(lambda text=None, embed=None, file=None: _resp2(interaction, text, embed, file, msgs), src, str(interaction.user.id), is_premium(interaction.user.id))

    async def _resp2(interaction, text, embed, file, msgs):
        import io

        kwargs = {"content": text}
        if embed:
            kwargs["embed"] = embed
        if file:
            kwargs["file"] = file
        if not getattr(_resp2, "_used", False):
            _resp2._used = True  # noqa - per-call state kept simple
        try:
            return await interaction.edit_original_response(**kwargs)
        except Exception:
            return await interaction.followup.send(**kwargs)

    @tree.command(name="detect", description="Identify the obfuscator")
    @app_commands.describe(file="Script file", code="Paste the script")
    async def slash_detect(interaction: discord.Interaction, file: discord.Attachment = None, code: str = None):
        src, err = await extract_source(interaction, attachment=file, code=code)
        if src is None:
            return await interaction.response.send_message(f"❌ {err}", ephemeral=True)
        await interaction.response.defer()
        d = await asyncio.get_event_loop().run_in_executor(None, lambda: detect(src))
        strings = [v for _, v in dump_strings(src) if len(v) > 2][:10]
        desc = [
            f"**Family:** `{d['family']}` — **{int(d['confidence'] * 100)}%**",
            f"**VM-style:** {'yes' if d['vm'] else 'no'}",
            "*(" + " · ".join(d["reasons"]) + ")*" if d["reasons"] else None,
            "```\n" + "\n".join(strings)[:900] + "\n```" if strings else None,
        ]
        e = discord.Embed(title=f"Detected: {d['label']}", description="\n".join(x for x in desc if x), color=0xFEE75C)
        await interaction.followup.send(embed=e)

    @tree.command(name="strings", description="Dump string literals")
    @app_commands.describe(file="Script file", code="Paste the script")
    async def slash_strings(interaction: discord.Interaction, file: discord.Attachment = None, code: str = None):
        src, err = await extract_source(interaction, attachment=file, code=code)
        if src is None:
            return await interaction.response.send_message(f"❌ {err}", ephemeral=True)
        await interaction.response.defer()
        pairs = dump_strings(src)
        seen, uniq = set(), []
        for _, v in pairs:
            if v not in seen and len(v) > 1:
                seen.add(v)
                uniq.append(v)
        body = "\n".join(f"{i + 1}\t{json.dumps(v)}" for i, v in enumerate(uniq)) or "(none)"
        import io

        await interaction.followup.send(content=f"🔑 {len(uniq)} string literal(s).", file=discord.File(io.BytesIO(body.encode()), filename="strings.txt"))

    @tree.command(name="status", description="Bot status")
    async def slash_status(interaction: discord.Interaction):
        await interaction.response.send_message(f"🟢 up · {DB['stats']['jobs_total']} jobs processed · {DB['stats']['bytes_total'] / 1048576:.1f} MB handled (python engine)")

    @tree.command(name="redeem", description="Redeem a code")
    @app_commands.describe(code="XXXX-XXXX-XXXX")
    async def slash_redeem(interaction: discord.Interaction, code: str):
        entry = DB["codes"].get(code.upper())
        if not entry:
            return await interaction.response.send_message("❌ Unknown code.")
        if entry.get("used"):
            return await interaction.response.send_message("❌ Already used.")
        entry["used"] = True
        entry["by"] = str(interaction.user.id)
        u = get_user(str(interaction.user.id))
        if entry["kind"] == "premium":
            u["premium"] = True
            u["tier"] = max(u.get("tier", 0), 1)
        else:
            u["credits"] += entry.get("value", 1)
        set_user(str(interaction.user.id), u)
        await interaction.response.send_message("✅ Redeemed!")

    @tree.command(name="credits", description="Show credits")
    @app_commands.describe(user="Who (default: you)")
    async def slash_credits(interaction: discord.Interaction, user: discord.User = None):
        uid = str(user.id if user else interaction.user.id)
        u = get_user(uid)
        await interaction.response.send_message(f"**{user.name if user else 'You'}** — {u['credits']} credit(s), {u['vouches']} vouches.")

    @tree.command(name="gift", description="Gift credits")
    @app_commands.describe(user="Who", amount="How many")
    async def slash_gift(interaction: discord.Interaction, user: discord.User, amount: int):
        uid, tid = str(interaction.user.id), str(user.id)
        if uid == tid:
            return await interaction.response.send_message("❌ Gifting yourself is just pocket juggling.")
        f, t = get_user(uid), get_user(tid)
        if f["credits"] < amount:
            return await interaction.response.send_message("❌ Not enough credits.")
        if tid in f.get("gifted", []):
            return await interaction.response.send_message("❌ Already gifted them once.")
        f["credits"] -= amount
        t["credits"] += amount
        f.setdefault("gifted", []).append(tid)
        set_user(uid, f)
        set_user(tid, t)
        await interaction.response.send_message(f"🎁 Gifted {amount} credit(s).")

    @tree.command(name="vouch", description="Vouch for someone")
    @app_commands.describe(user="Who")
    async def slash_vouch(interaction: discord.Interaction, user: discord.User):
        tid, by = str(user.id), str(interaction.user.id)
        key = f"{tid}:{by}"
        if DB["vouches"].get(key, 0) > time.time() - 86400:
            return await interaction.response.send_message("❌ Already vouched today.")
        DB["vouches"][key] = time.time()
        u = get_user(tid)
        u["vouches"] = u.get("vouches", 0) + 1
        set_user(tid, u)
        await interaction.response.send_message(f"✅ Vouched — they now have {u['vouches']}.")

    @tree.command(name="leaderboard", description="Most vouched")
    async def slash_lb(interaction: discord.Interaction):
        rows = sorted(((uid, u.get("vouches", 0)) for uid, u in DB["users"].items()), key=lambda kv: -kv[1])[:10]
        rows = [(uid, n) for uid, n in rows if n]
        if not rows:
            return await interaction.response.send_message("No vouches yet.")
        lines = [f"**{i + 1}.** <@{uid}> — {n} vouches" for i, (uid, n) in enumerate(rows)]
        await interaction.response.send_message("🏆 **Most vouched**\n" + "\n".join(lines))

    @tree.command(name="help", description="Help")
    async def slash_help(interaction: discord.Interaction):
        e = discord.Embed(
            title="Disie — Lua deobfuscation bot (python)",
            description=(
                "🐍 Python engine: detection + string dump + pragma/trap cleanup.\n"
                "For the full Prometheus devirtualizer use the Node bot (bot.js).\n\n"
                "`/deobfuscate file:<.lua>` · `/detect` · `/strings` · `/status`\n"
                "`/redeem` `/credits` `/gift` `/vouch` `/leaderboard` `/help`\n"
                "Prefix: `.l` `.detect` `.strings` `.status` `.redeem` `.creds` `.gift` `.vouch` `.lb`"
            ),
            color=0x5865F2,
        )
        await interaction.response.send_message(embed=e)

    # ---- prefix commands ----------------------------------------------------

    @client.event
    async def on_message(message: discord.Message):
        if message.author.bot or not message.content.startswith("."):
            return
        parts = message.content.split()
        cmd = parts[0][1:].lower()
        uid = str(message.author.id)
        premium = is_premium(uid)

        if cmd in ("l", "deobf", "detect", "strings"):
            src, err = await extract_source(message, premium=premium)
            if src is None:
                return await message.reply(f"❌ {err}")
            if cmd == "strings":
                uniq = []
                seen = set()
                for _, v in dump_strings(src):
                    if v not in seen and len(v) > 1:
                        seen.add(v)
                        uniq.append(v)
                import io

                body = "\n".join(f"{i + 1}\t{json.dumps(v)}" for i, v in enumerate(uniq)) or "(none)"
                return await message.reply(content=f"🔑 {len(uniq)} string literal(s).", file=discord.File(io.BytesIO(body.encode()), filename="strings.txt"))
            if cmd == "detect":
                d = detect(src)
                strings = [v for _, v in dump_strings(src) if len(v) > 2][:10]
                desc = [f"**Family:** `{d['family']}` — **{int(d['confidence'] * 100)}%**", f"**VM-style:** {'yes' if d['vm'] else 'no'}"]
                if d["reasons"]:
                    desc.append("*(" + " · ".join(d["reasons"]) + ")*")
                if strings:
                    desc.append("```\n" + "\n".join(strings)[:900] + "\n```")
                return await message.reply(embed=discord.Embed(title=f"Detected: {d['label']}", description="\n".join(desc), color=0xFEE75C))
            msgs = []

            async def respond(text=None, embed=None, file=None):
                if not msgs:
                    msgs.append(await message.reply(text or "Working…"))
                kwargs = {}
                if text and msgs:
                    pass
                if embed:
                    kwargs["embed"] = embed
                if file:
                    kwargs["file"] = file
                if kwargs:
                    await msgs[0].edit(**kwargs)
                return msgs[0]

            def respond_sync(text=None, embed=None, file=None):
                import asyncio as _a

                return _a.create_task(respond(text, embed, file))

            await run_deobf(lambda text=None, embed=None, file=None: _edit_or_send(message, msgs, text, embed, file), src, uid, premium)

        elif cmd == "status":
            await message.reply(f"🟢 up · {DB['stats']['jobs_total']} jobs processed (python engine)")
        elif cmd == "redeem":
            if len(parts) < 2:
                return await message.reply("Usage: `.redeem CODE`")
            entry = DB["codes"].get(parts[1].upper())
            if not entry:
                return await message.reply("❌ Unknown code.")
            if entry.get("used"):
                return await message.reply("❌ Already used.")
            entry["used"] = True
            u = get_user(uid)
            if entry["kind"] == "premium":
                u["premium"] = True
                u["tier"] = max(u.get("tier", 0), 1)
            else:
                u["credits"] += entry.get("value", 1)
            set_user(uid, u)
            await message.reply("✅ Redeemed!")
        elif cmd in ("creds", "credits"):
            u = get_user(uid)
            await message.reply(f"You have **{u['credits']}** credit(s) and **{u['vouches']}** vouches.")
        elif cmd == "access":
            await message.reply("Deobfuscation is free. Premium = URLs + no cooldown. Ask the host for a code, then `.redeem CODE`.")
        elif cmd == "gencode":
            if uid not in admins:
                return
            kind = parts[1] if len(parts) > 1 else "premium"
            code = gen_code(kind, int(parts[2]) if len(parts) > 2 else 1)
            await message.reply(f"Code: `{code}` ({kind})")
        elif cmd == "help":
            await message.reply(
                "`.l <file|codeblock>` deobfuscate · `.detect` · `.strings` · `.status` · `.redeem CODE` · `.creds` · `.gift` · `.vouch` · `.lb`"
            )

    async def _edit_or_send(message, msgs, text, embed, file):
        import io

        if not msgs:
            msgs.append(await message.reply(text or "Working…"))
            return msgs[0]
        kwargs = {}
        if embed:
            kwargs["embed"] = embed
        if file:
            kwargs["attachments"] = [file]
        if kwargs:
            try:
                await msgs[0].edit(**kwargs)
            except Exception:
                pass
        return msgs[0]

    @client.event
    async def on_ready():
        print(f"Logged in as {client.user} (python engine)")
        try:
            await tree.sync()
            print("[slash] commands synced")
        except Exception as e:
            print("[slash] sync failed:", e)

    if not token:
        print("No DISIE_TOKEN/TOKEN configured — set it in the environment or .env")
        return

    client.run(token)


if __name__ == "__main__":
    main()
