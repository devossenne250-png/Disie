// Persistence on node:sqlite (built into Node 22+, no native compile needed).
// Schema mirrors the original ib2bot (users as JSON blobs + tables) so old
// concepts (credits, premium tiers, codes, vouches, leaderboard) carry over.

const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "../data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, "disie.db"));

db.exec(`
CREATE TABLE IF NOT EXISTS users (
    userId TEXT PRIMARY KEY,
    data   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS codes (
    code   TEXT PRIMARY KEY,
    used   INTEGER DEFAULT 0,
    at     INTEGER,
    kind   TEXT,
    payload TEXT
);
CREATE TABLE IF NOT EXISTS vouches (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    target  TEXT,
    by      TEXT,
    at      INTEGER
);
CREATE TABLE IF NOT EXISTS stats (
    key  TEXT PRIMARY KEY,
    val  INTEGER
);
`);

const DEFAULT_USER = () => ({
    credits: 0,
    premium: false,
    tier: 0,
    cooldowns: {},
    vouchesGiven: 0,
    jobs: 0,
    gifted: [],
});

function getUser(userId) {
    const row = db.prepare("SELECT data FROM users WHERE userId = ?").get(userId);
    if (!row) return DEFAULT_USER();
    return { ...DEFAULT_USER(), ...JSON.parse(row.data) };
}

function saveUser(userId, data) {
    db.prepare(
        "INSERT INTO users (userId, data) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET data = excluded.data"
    ).run(userId, JSON.stringify(data));
}

const isPremium = (userId) => {
    const u = getUser(userId);
    return !!(u.premium || (u.tier ?? 0) > 0);
};

// ---- codes ----------------------------------------------------------------

function generateCode(kind = "premium") {
    const chunk = () => Math.random().toString(36).slice(2, 6).toUpperCase();
    const code = `${chunk()}-${chunk()}-${chunk()}`;
    db.prepare("INSERT OR IGNORE INTO codes (code, used, kind) VALUES (?, 0, ?)").run(code, kind);
    return code;
}

function redeemCode(userId, code) {
    const row = db.prepare("SELECT * FROM codes WHERE code = ?").get(String(code).toUpperCase());
    if (!row) return [false, "Unknown code."];
    if (row.used) return [false, "Code already used."];
    db.prepare("UPDATE codes SET used = 1, at = ? WHERE code = ?").run(Date.now(), row.code);

    const u = getUser(userId);
    if (row.kind === "premium") {
        u.premium = true;
        u.tier = Math.max(u.tier || 0, 1);
    } else if (row.kind === "credits") {
        const value = JSON.parse(row.payload || "{}").value || 1;
        u.credits += value;
    }
    saveUser(userId, u);
    return [true, row.kind === "premium" ? "Premium unlocked." : "Credits added."];
}

function createCreditCode(value = 1) {
    const chunk = () => Math.random().toString(36).slice(2, 6).toUpperCase();
    const code = `${chunk()}-${chunk()}-${chunk()}`;
    db.prepare("INSERT OR IGNORE INTO codes (code, used, kind, payload) VALUES (?, 0, 'credits', ?)").run(
        code,
        JSON.stringify({ value })
    );
    return code;
}

// ---- credits / gifts --------------------------------------------------------

function giftCredits(fromId, toId, amount) {
    if (fromId === toId) return [false, "Gifting yourself is just moving money between pockets."];
    const from = getUser(fromId);
    const to = getUser(toId);
    if (from.credits < amount) return [false, `Not enough credits (you have ${from.credits}).`];
    if ((from.gifted || []).includes(toId)) return [false, "You already gifted this person (no repeats, bot policy from v1)."];
    from.credits -= amount;
    to.credits += amount;
    from.gifted = [...(from.gifted || []), toId];
    saveUser(fromId, from);
    saveUser(toId, to);
    return [true, `Gifted ${amount} credit(s). You: ${from.credits}, they: ${to.credits}.`];
}

// ---- vouches / leaderboard --------------------------------------------------

function vouch(targetId, byId) {
    const recent = db
        .prepare("SELECT 1 FROM vouches WHERE by = ? AND target = ? AND at > ?")
        .get(byId, targetId, Date.now() - 1000 * 60 * 60 * 24);
    if (recent) return [false, "You already vouched for them today."];
    db.prepare("INSERT INTO vouches (target, by, at) VALUES (?, ?, ?)").run(targetId, byId, Date.now());
    const u = getUser(targetId);
    u.vouchesGiven = (u.vouchesGiven || 0) + 1;
    saveUser(targetId, u);
    return [true, `Vouched. They now have ${u.vouchesGiven} vouch(es).`];
}

function vouchCount(userId) {
    return getUser(userId).vouchesGiven || 0;
}

function leaderboard(limit = 10) {
    return db
        .prepare("SELECT userId, COUNT(*) as n FROM vouches GROUP BY userId ORDER BY n DESC LIMIT ?")
        .all(limit);
}

// ---- stats ------------------------------------------------------------------

function bumpStat(key, by = 1) {
    db.prepare(
        "INSERT INTO stats (key, val) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET val = val + excluded.val"
    ).run(key, by);
}

function getStat(key) {
    const row = db.prepare("SELECT val FROM stats WHERE key = ?").get(key);
    return row ? row.val : 0;
}

function allStats() {
    return Object.fromEntries(db.prepare("SELECT key, val FROM stats").all().map((r) => [r.key, r.val]));
}

module.exports = {
    getUser,
    saveUser,
    isPremium,
    generateCode,
    redeemCode,
    createCreditCode,
    giftCredits,
    vouch,
    vouchCount,
    leaderboard,
    bumpStat,
    getStat,
    allStats,
};
