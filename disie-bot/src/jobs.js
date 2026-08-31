// Job runner shared by slash + prefix commands.

const { AttachmentBuilder, EmbedBuilder } = require("discord.js");
const { deobfuscate } = require("./engine");
const { dumpStrings } = require("./engine/passes");
const { state } = require("./state");

const PART_LIMIT = 8 * 1024 * 1024; // stay well under Discord's per-file ceiling
const JOB_TIMEOUT_MS = 10 * 60 * 1000;

function withTimeout(promise, ms, label = "job") {
    let timer;
    const timeout = new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** split text into <= PART_LIMIT attachments, cutting on line boundaries */
function chunkToFiles(code, baseName) {
    if (Buffer.byteLength(code) <= PART_LIMIT) {
        return [new AttachmentBuilder(Buffer.from(code, "utf8"), { name: baseName })];
    }
    const parts = [];
    const lines = code.split("\n");
    let buf = "";
    for (const line of lines) {
        if (Buffer.byteLength(buf) + Buffer.byteLength(line) + 1 > PART_LIMIT) {
            parts.push(buf);
            buf = "";
        }
        buf += line + "\n";
    }
    if (buf.trim()) parts.push(buf);
    return parts.map((p, i) =>
        new AttachmentBuilder(Buffer.from(p, "utf8"), {
            name: baseName.replace(/(\.\w+)?$/, (m) => `.part${i + 1}${m || ".lua"}`),
        })
    );
}

function buildEmbed(result, meta) {
    const { detection, report } = result;
    const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle(`Deobfuscated — ${detection.label}`)
        .setDescription(
            [
                `**Detected:** ${detection.label} (${Math.round(detection.confidence * 100)}% confidence)`,
                detection.reasons.length ? `*${detection.reasons.slice(0, 3).join(" · ")}*` : null,
                `**Pipeline:** ${report.mode || "cleanup"} · **Lines out:** ${report.lines ?? "?"} · **Took:** ${meta.ms}`,
                report.removedTraps ? `**Anti-tamper traps removed:** ${report.removedTraps}` : null,
                report.constantTable ? `**Constant table:** ${report.constantTable.length} entries dumped` : null,
                report.pragmas?.length ? `**Luraph pragmas:** ${report.pragmas.join(", ")}` : null,
                report.note ? `\n📝 ${report.note}` : null,
                report.warnings?.length ? `⚠️ ${report.warnings.length} warning(s) — see job log` : null,
            ]
                .filter(Boolean)
                .join("\n")
        )
        .setFooter({ text: `queue ${meta.queueInfo} · engine v1` });
    return embed;
}

/**
 * @param {{ src: string, userId: string, mode?: string, wantStrings?: boolean }} input
 * @param {import("./queue").JobQueue} queue
 */
async function runDeobfJob(input, queue, cooldowns) {
    const bytes = Buffer.byteLength(input.src);
    const ticket = queue.enqueue(async () => {
        const t0 = Date.now();
        try {
            const result = await withTimeout(
                deobfuscate(input.src, { force: input.mode, log: () => {} }),
                JOB_TIMEOUT_MS,
                "deobfuscation"
            );
            const ms = Date.now() - t0;
            queue.stats.totalBytes += bytes;
            queue.stats.totalMs += ms;
            state.pushJob({ kind: "deobf", userId: input.userId, bytes, ms, ok: true, family: result.detection.family });

            const files = result.code != null ? chunkToFiles(String(result.code), "deobfuscated.lua") : [];
            const embed = buildEmbed(result, { ms, queueInfo: "processed" });
            return { files, embed, result };
        } catch (err) {
            state.pushJob({ kind: "deobf", userId: input.userId, bytes, ms: Date.now() - t0, ok: false, error: err.message });
            state.lastError = err.message;
            throw err;
        }
    });

    return ticket;
}

async function runDetectJob(src, queue) {
    const ticket = queue.enqueue(async () => {
        const { detect } = require("./engine");
        const detection = detect(src);
        const strings = dumpStrings(src)
            .slice(0, 30)
            .map((s) => s.value)
            .filter((v) => v.length > 2);
        return { detection, sampleStrings: strings };
    });
    return ticket;
}

/** full string dump as a text file attachment */
async function runStringsJob(src, queue) {
    const ticket = queue.enqueue(async () => {
        const all = dumpStrings(src);
        const unique = [...new Set(all.map((s) => s.value))].filter((v) => v.length > 1);
        const body = unique.map((v, i) => `${String(i + 1).padStart(5)}  ${JSON.stringify(v)}`).join("\n");
        const files = chunkToFiles(body || "(no string literals found)", "strings.txt");
        state.pushJob({ kind: "strings", bytes: src.length, ms: 0, ok: true, family: "-" });
        return { files, count: unique.length };
    });
    return ticket;
}

module.exports = { runDeobfJob, runDetectJob, runStringsJob, chunkToFiles, buildEmbed };
