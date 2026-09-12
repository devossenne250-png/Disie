// Disie — full Discord Lua deobfuscation bot.
// Replaces the original ib2bot shell with a local multi-obfuscator engine.

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const {
    Client,
    GatewayIntentBits,
    Partials,
    Events,
    EmbedBuilder,
} = require("discord.js");

const { extractFromMessage, extractFromInteraction } = require("./input");
const { JobQueue, Cooldowns } = require("./queue");
const { runDeobfJob, runDetectJob } = require("./jobs");
const store = require("./store");
const { startDashboard } = require("./dashboard");
const { state } = require("./state");
const { MODES } = require("./commands");

const TOKEN = process.env.TOKEN && !process.env.TOKEN.startsWith("paste-") ? process.env.TOKEN : null;
const ADMIN_IDS = (process.env.ADMIN_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
const COOLDOWN_MS = Number(process.env.COOLDOWN_MS || 30000);

const queue = new JobQueue(Number(process.env.WORKERS || 1));
const cooldowns = new Cooldowns(COOLDOWN_MS);
state.queue = queue;
state.cooldowns = cooldowns;

const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
    partials: [Partials.Channel],
});

// --------------------------------------------------------------------------
// shared flows

const fail = (embedTitle, message) =>
    new EmbedBuilder().setColor(0xed4245).setTitle(embedTitle).setDescription(message);

async function runDeobfFlow({ userId, respond, edit, src, premium, mode = null, kind = "deobf" }) {
    const cdLeft = cooldowns.check(userId, premium);
    if (cdLeft > 0) {
        return respond({
            embeds: [fail("Slow down", `Free cooldown: **${Math.ceil(cdLeft / 1000)}s** left. Premium has no cooldown.`)],
        });
    }
    cooldowns.hit(userId);

    const t = await respond({ content: "Queued — detecting obfuscator…" });

    try {
        const ticket =
            kind === "detect"
                ? await runDetectJob(src, queue)
                : await runDeobfJob({ src, userId, mode }, queue, cooldowns);

        // one position nudge while waiting
        const nudge = setInterval(() => {
            const p = ticket.position();
            const text = p > 0 ? `Queued — position **${p}**…` : "Running — this can take a while on big files…";
            edit(t, { content: text }).catch(() => clearInterval(nudge));
        }, 4000);

        try {
            if (kind === "detect") {
                const { detection, sampleStrings } = await ticket.done;
                clearInterval(nudge);
                const embed = new EmbedBuilder()
                    .setColor(0xfee75c)
                    .setTitle(`Detected: ${detection.label}`)
                    .setDescription(
                        [
                            `**Family:** \`${detection.family}\` — confidence **${Math.round(detection.confidence * 100)}%**`,
                            `**VM-style:** ${detection.vm ? "yes (bytecode VM dispatcher)" : "no (static obfuscation)"}`,
                            detection.reasons.length ? `**Signals:** ${detection.reasons.join(" · ")}` : null,
                            sampleStrings.length ? `\n**Sample strings:**\n\`\`\`\n${sampleStrings.slice(0, 10).join("\n").slice(0, 900)}\n\`\`\`` : null,
                        ]
                            .filter(Boolean)
                            .join("\n")
                    );
                return edit(t, { content: "", embeds: [embed] });
            }

            const { files, embed, result } = await ticket.done;
            clearInterval(nudge);
            store.bumpStat("jobs_total");
            store.bumpStat("bytes_total", Buffer.byteLength(src));

            const u = store.getUser(userId);
            u.jobs = (u.jobs || 0) + 1;
            store.saveUser(userId, u);

            const warnings = result.report.warnings?.length
                ? result.report.warnings.slice(0, 8).map((w) => `⚠️ ${w}`).join("\n")
                : null;

            return edit(t, {
                content: null,
                embeds: [embed],
                files,
            });
        } catch (err) {
            clearInterval(nudge);
            throw err;
        }
    } catch (err) {
        console.error("[job]", err);
        return edit(t, {
            content: null,
            embeds: [fail("Deobfuscation failed", `\`${(err.message || String(err)).slice(0, 1500)}\``)],
        });
    }
}

const helpEmbed = () =>
    new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle("Disie — Lua deobfuscation bot")
        .setDescription(
            [
                "**Slash commands (preferred):**",
                "`/deobfuscate file:<.lua> [mode]` — full pipeline (Prometheus devirtualizer, MoonSec/Moonveil/Hercules/PSU/Luraph/IronBrew2 recovery, anti-tamper bypass, string decryption)",
                "`/detect` — identify the obfuscator",
                "`/strings` — dump string constants",
                "`/status` `/stats` — queue + usage",
                "`/redeem` `/credits` `/gift` `/vouch` `/leaderboard` — credits & rep",
                "",
                "**Prefix commands:** `.l <file|codeblock>` `.prom` `.ib2` `.detect` `.strings` `.redeem` `.creds` `.gift` `.vouch` `.lb` `.access`",
                "",
                "Files up to **25MB** — bigger jobs get split into parts. URLs need premium.",
            ].join("\n")
        );

// --------------------------------------------------------------------------
// prefix commands (parity with the original bot)

client.on(Events.MessageCreate, async (msg) => {
    if (msg.author.bot || !msg.content) return;
    const content = msg.content.trim();
    if (!content.startsWith(".")) return;

    const [cmdRaw, ...args] = content.split(/\s+/);
    const cmd = cmdRaw.slice(1).toLowerCase();
    const userId = msg.author.id;
    const premium = store.isPremium(userId);

    try {
        switch (cmd) {
            case "l":
            case "deobf":
            case "prom":
            case "ib2":
            case "moonsec":
            case "hercules": {
                const mode =
                    cmd === "prom" ? "prometheus" : cmd === "ib2" ? "ironbrew2" : cmd === "moonsec" ? "moonsec" : cmd === "hercules" ? "hercules" : null;
                const [ok, srcOrErr] = await extractFromMessage(msg, { premium });
                if (!ok) return msg.reply({ embeds: [fail("No input", srcOrErr)] });
                return runDeobfFlow({
                    userId,
                    premium,
                    mode,
                    src: srcOrErr,
                    respond: (p) => msg.reply(p),
                    edit: (m, p) => m.edit(p),
                });
            }

            case "detect":
            case "strings": {
                const [ok, srcOrErr] = await extractFromMessage(msg, { premium });
                if (!ok) return msg.reply({ embeds: [fail("No input", srcOrErr)] });
                return runDeobfFlow({
                    userId,
                    premium,
                    kind: "detect",
                    src: srcOrErr,
                    respond: (p) => msg.reply(p),
                    edit: (m, p) => m.edit(p),
                });
            }

            case "redeem": {
                if (!args[0]) return msg.reply("Usage: `.redeem CODE`");
                const [ok, message] = store.redeemCode(userId, args[0]);
                return msg.reply(ok ? `✅ ${message}` : `❌ ${message}`);
            }

            case "creds":
            case "credits": {
                const target = msg.mentions.users.at(0);
                if (target) {
                    const u = store.getUser(target.id);
                    return msg.reply(`**${target.username}** — ${u.credits} credit(s), ${store.vouchCount(target.id)} vouches.`);
                }
                const u = store.getUser(userId);
                return msg.reply(`You have **${u.credits}** credit(s) and **${store.vouchCount(userId)}** vouches.`);
            }

            case "gift": {
                const target = msg.mentions.users.at(0);
                const amount = parseInt(args[1] || args[0], 10);
                if (!target || !amount) return msg.reply("Usage: `.gift @user amount`");
                const [ok, message] = store.giftCredits(userId, target.id, amount);
                return msg.reply(ok ? `🎁 ${message}` : `❌ ${message}`);
            }

            case "vouch": {
                const target = msg.mentions.users.at(0);
                if (!target) return msg.reply("Usage: `.vouch @user`");
                const [ok, message] = store.vouch(target.id, userId);
                return msg.reply(ok ? `✅ ${message}` : `❌ ${message}`);
            }

            case "lb":
            case "leaderboard": {
                const rows = store.leaderboard(10);
                if (!rows.length) return msg.reply("No vouches yet.");
                const lines = await Promise.all(
                    rows.map(async (r, i) => {
                        const u = await client.users.fetch(r.userId).catch(() => null);
                        return `**${i + 1}.** ${u ? u.username : r.userId} — ${r.n} vouches`;
                    })
                );
                return msg.reply(`🏆 **Most vouched**\n${lines.join("\n")}`);
            }

            case "access": {
                return msg.reply({
                    embeds: [
                        new EmbedBuilder()
                            .setColor(0x57f287)
                            .setTitle("Access & credits")
                            .setDescription(
                                [
                                    "Everything deobfuscation-related is **free** — attach a file or codeblock.",
                                    "**Premium** adds: URL inputs, no cooldown, priority queue.",
                                    "Ask the bot host for a code, then `.redeem CODE`.",
                                ].join("\n")
                            ),
                    ],
                });
            }

            case "status": {
                const s = queue.stats;
                return msg.reply(
                    `🟢 online · queue: ${queue.busy} running / ${queue.depth} waiting · processed ${s.processed} (failed ${s.failed})`
                );
            }

            case "gencode": {
                if (!ADMIN_IDS.includes(userId)) return;
                const kind = args[0] || "premium";
                const code = kind === "credits" ? store.createCreditCode(parseInt(args[1] || "1", 10)) : store.generateCode("premium");
                return msg.reply(`Generated \`${kind}\` code: \`${code}\``);
            }

            case "help":
                return msg.reply({ embeds: [helpEmbed()] });
        }
    } catch (err) {
        console.error("[prefix]", err);
        msg.reply({ embeds: [fail("Error", `\`${(err.message || String(err)).slice(0, 1000)}\``)] }).catch(() => {});
    }
});

// --------------------------------------------------------------------------
// slash commands

client.on(Events.InteractionCreate, async (interaction) => {
    try {
        if (!interaction.isChatInputCommand()) return;
        const userId = interaction.user.id;
        const premium = store.isPremium(userId);
        const editFn = async (_t, p) => interaction.editReply(p);

        switch (interaction.commandName) {
            case "deobfuscate": {
                const cdLeft = cooldowns.check(userId, premium);
                if (cdLeft > 0)
                    return interaction.reply({
                        embeds: [fail("Slow down", `Free cooldown: **${Math.ceil(cdLeft / 1000)}s** left. Premium has no cooldown.`)],
                        ephemeral: true,
                    });
                const [ok, srcOrErr] = await extractFromInteraction(interaction, "file", { premium });
                if (!ok) return interaction.reply({ embeds: [fail("No input", srcOrErr)], ephemeral: true });
                cooldowns.hit(userId);
                return runDeobfFlow({
                    userId,
                    premium,
                    mode: interaction.options.getString("mode"),
                    src: srcOrErr,
                    respond: async (p) => {
                        await interaction.reply(p);
                    },
                    edit: editFn,
                });
            }
            case "detect": {
                const [ok, srcOrErr] = await extractFromInteraction(interaction, "file", { premium });
                if (!ok) return interaction.reply({ embeds: [fail("No input", srcOrErr)], ephemeral: true });
                return runDeobfFlow({
                    userId,
                    premium,
                    kind: "detect",
                    src: srcOrErr,
                    respond: async (p) => {
                        await interaction.reply(p);
                    },
                    edit: editFn,
                });
            }
            case "strings": {
                const [ok, srcOrErr] = await extractFromInteraction(interaction, "file", { premium });
                if (!ok) return interaction.reply({ embeds: [fail("No input", srcOrErr)], ephemeral: true });
                await interaction.reply({ content: "Dumping strings…" });
                const { runStringsJob } = require("./jobs");
                const ticket = await runStringsJob(srcOrErr, queue);
                const { files, count } = await ticket.done;
                return interaction.editReply({
                    content: `🔑 ${count} string literal(s) found.`,
                    files,
                });
            }
                case "redeem": {
                    const [ok, message] = store.redeemCode(userId, interaction.options.getString("code", true));
                    return interaction.reply(ok ? `✅ ${message}` : `❌ ${message}`);
                }
                case "credits": {
                    const target = interaction.options.getUser("user");
                    const u = store.getUser(target ? target.id : userId);
                    return interaction.reply(
                        `**${target ? target.username : "You"}** — ${u.credits} credit(s), ${store.vouchCount(target ? target.id : userId)} vouches.`
                    );
                }
                case "gift": {
                    const target = interaction.options.getUser("user", true);
                    const [ok, message] = store.giftCredits(userId, target.id, interaction.options.getInteger("amount", true));
                    return interaction.reply(ok ? `🎁 ${message}` : `❌ ${message}`);
                }
                case "vouch": {
                    const target = interaction.options.getUser("user", true);
                    const [ok, message] = store.vouch(target.id, userId);
                    return interaction.reply(ok ? `✅ ${message}` : `❌ ${message}`);
                }
                case "leaderboard": {
                    const rows = store.leaderboard(10);
                    if (!rows.length) return interaction.reply("No vouches yet.");
                    const lines = await Promise.all(
                        rows.map(async (r, i) => {
                            const u = await client.users.fetch(r.userId).catch(() => null);
                            return `**${i + 1}.** ${u ? u.username : r.userId} — ${r.n} vouches`;
                        })
                    );
                    return interaction.reply(`🏆 **Most vouched**\n${lines.join("\n")}`);
                }
                case "status": {
                    const s = queue.stats;
                    return interaction.reply(
                        `🟢 online · queue: ${queue.busy} running / ${queue.depth} waiting · processed ${s.processed} (failed ${s.failed})`
                    );
                }
                case "stats": {
                    const all = store.allStats();
                    return interaction.reply(
                        `📊 jobs: **${all.jobs_total || 0}** · bytes handled: **${((all.bytes_total || 0) / 1048576).toFixed(1)} MB**`
                    );
                }
            case "help":
                return interaction.reply({ embeds: [helpEmbed()] });
        }
    } catch (err) {
        console.error("[interaction]", err);
        const payload = { embeds: [fail("Error", `\`${(err.message || String(err)).slice(0, 1000)}\``)] };
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
        else await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
    }
});

// --------------------------------------------------------------------------
// boot

client.once(Events.ClientReady, async () => {
    console.log(`Logged in as ${client.user.tag}`);
    state.online = true;
    state.botTag = client.user.tag;

    const { definitions } = require("./commands");
    try {
        if (process.env.GUILD_ID) {
            const guild = await client.guilds.fetch(process.env.GUILD_ID);
            await guild.commands.set(definitions);
            console.log(`[slash] registered ${definitions.length} guild commands (instant)`);
        } else {
            await client.application.commands.set(definitions);
            console.log(`[slash] registered ${definitions.length} global commands`);
        }
    } catch (err) {
        console.error("[slash] registration failed:", err.message);
        state.lastError = "slash registration failed: " + err.message;
    }
});

async function main() {
    startDashboard();
    require("./cache-dir").ensure();

    if (!TOKEN) {
        console.warn(
            "\n⚠️  No TOKEN configured. The dashboard is up, but the bot cannot connect to Discord.\n" +
            "   1. Create an application: https://discord.com/developers/applications\n" +
            "   2. Bot -> Token -> copy\n" +
            "   3. Put it in disie-bot/.env as TOKEN=...\n"
        );
        state.lastError = "missing TOKEN";
        return;
    }

    try {
        await client.login(TOKEN);
    } catch (err) {
        console.error("Login failed:", err.message);
        state.lastError = "login failed: " + err.message;
    }
}

main();
