// Builds disie-bot/bot.js: a single-file standalone Discord bot with the
// vendored engine's parser/beautifier inlined (luaparse, helper, beautifier).
// The emitted file only *requires* discord.js (+ optional dotenv; the full
// devirtualizer is picked up automatically when run inside the repo).

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const prom = path.join(root, "src/engine/prometheus/mods");

const read = (p) => fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

const sources = {
    luaparse: read(path.join(prom, "luaparse.js")),
    helper: read(path.join(prom, "helper.js")),
    beautifier: read(path.join(prom, "beautifier.js")),
};

// each module is defined as a plain IIFE over its real source — no escaping
const registryBlocks = Object.entries(sources)
    .map(([name, src]) => {
        return [
            `// ---- inlined: ${name} ----`,
            `(function () {`,
            `    const __mod = { exports: {} };`,
            `    (function (module, exports, require) {`,
            src,
            `    })(__mod, __mod.exports, __require);`,
            `    __modules[${JSON.stringify(name)}] = __mod.exports;`,
            `})();`,
            ``,
        ].join("\n");
    })
    .join("\n");

const registry = [
    `// ==== inlined vendored modules (from reference/promdeobf) ====`,
    `const __modules = {};`,
    `function __require(name) {`,
    `    const key = String(name).replace(/^\\.\\//, "").replace(/\\.js$/, "");`,
    `    if (!__modules[key]) throw new Error("[standalone] module not bundled: " + name);`,
    `    return __modules[key];`,
    `}`,
    ``,
    registryBlocks,
    `const beautify = __require("beautifier");`,
    `const __luaparse = __require("luaparse");`,
    `try { __luaparse.defaultOptions.comments = false; } catch {}`,
    `// ==== end inlined modules ====`,
].join("\n");

const template = read(path.join(__dirname, "bot.standalone.template.js"));
const out = template.replace("/* __MODULE_REGISTRY__ */", () => registry);

fs.writeFileSync(path.join(root, "bot.js"), out);
console.log(`built bot.js (${(out.length / 1024).toFixed(0)} KB) — inlined: ${Object.keys(sources).join(", ")}`);
