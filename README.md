# Disie

Repo contents:

- **`disie-bot/`** — the product: a full Discord Lua deobfuscation bot
  (Prometheus full devirtualizer, MoonSec/Moonveil/Hercules/PSU/Luraph/IronBrew2
  detection + recovery, anti-tamper bypass, 25MB files, dashboard). See
  [`disie-bot/README.md`](disie-bot/README.md).
- **`reference/ib2bot-main/`** — extracted `ib2-deobf (1).zip`: the original
  Discord bot shell (IronBrew2 .NET tool + Oracle API client) kept as reference.
  ⚠️ its `.env` contained live credentials — scrubbed here; revoke the token.
- **`reference/promdeobf/`** — extracted `promdeobf (1).rar`: the Prometheus
  deobfuscator research project + ~200 real obfuscated samples. The bot's
  engine (`disie-bot/src/engine`) is a stabilized port of this.

Quick start:

```bash
cd disie-bot && npm install && cp .env.example .env  # add your token
npm start          # bot + dashboard :3000
npm test           # 13-sample engine suite
node src/cli.js file.lua -o out.lua   # engine without Discord
```
