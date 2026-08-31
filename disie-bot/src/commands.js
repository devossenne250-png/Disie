// Slash command definitions.

const { SlashCommandBuilder } = require("discord.js");

const MODES = ["auto", "prometheus", "moonsec", "moonveil", "hercules", "psu", "luraph", "ironbrew2", "luartex", "wearedevs", "generic"];

const deobfuscate = new SlashCommandBuilder()
    .setName("deobfuscate")
    .setDescription("Deobfuscate a Lua script (MoonSec, Prometheus, Moonveil, Hercules, IronBrew2, Luraph, PSU, ...)")
    .addAttachmentOption((o) => o.setName("file").setDescription(".lua/.luau/.txt file (up to 25MB)"))
    .addStringOption((o) => o.setName("code").setDescription("Paste the script (or a ``` codeblock)"))
    .addStringOption((o) => o.setName("url").setDescription("Direct URL to the script (premium)"))
    .addStringOption((o) =>
        o.setName("mode").setDescription("Force a pipeline").addChoices(...MODES.slice(1).map((m) => ({ name: m, value: m })))
    );

const detect = new SlashCommandBuilder()
    .setName("detect")
    .setDescription("Identify the obfuscator used by a script")
    .addAttachmentOption((o) => o.setName("file").setDescription("Script file"))
    .addStringOption((o) => o.setName("code").setDescription("Paste the script"))
    .addStringOption((o) => o.setName("url").setDescription("Direct URL (premium)"));

const strings = new SlashCommandBuilder()
    .setName("strings")
    .setDescription("Dump every string literal in a script (great first look at VM-obfuscated files)")
    .addAttachmentOption((o) => o.setName("file").setDescription("Script file"))
    .addStringOption((o) => o.setName("code").setDescription("Paste the script"))
    .addStringOption((o) => o.setName("url").setDescription("Direct URL (premium)"));

const status = new SlashCommandBuilder().setName("status").setDescription("Bot + queue status");
const stats = new SlashCommandBuilder().setName("stats").setDescription("Global deobfuscation stats");

const redeem = new SlashCommandBuilder()
    .setName("redeem")
    .setDescription("Redeem a premium/credits code")
    .addStringOption((o) => o.setName("code").setDescription("XXXX-XXXX-XXXX").setRequired(true));

const credits = new SlashCommandBuilder()
    .setName("credits")
    .setDescription("Show your (or someone else's) credits")
    .addUserOption((o) => o.setName("user").setDescription("Who (default: you)"));

const gift = new SlashCommandBuilder()
    .setName("gift")
    .setDescription("Gift credits to someone")
    .addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true))
    .addIntegerOption((o) => o.setName("amount").setDescription("How many credits").setRequired(true).setMinValue(1));

const vouch = new SlashCommandBuilder()
    .setName("vouch")
    .setDescription("Vouch for a user after a successful deobfuscation")
    .addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true));

const leaderboard = new SlashCommandBuilder().setName("leaderboard").setDescription("Top vouched users");
const help = new SlashCommandBuilder().setName("help").setDescription("How to use the bot");

module.exports = {
    MODES,
    definitions: [deobfuscate, detect, strings, status, stats, redeem, credits, gift, vouch, leaderboard, help].map((c) => c.toJSON()),
};
