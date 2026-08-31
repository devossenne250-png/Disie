// Source extraction: codeblock > attachment > URL (premium) > forwarded/replied
// chain. Ported from the original ib2bot with the same semantics.

const MAX_BYTES = 25 * 1024 * 1024; // hard cap (Discord attachment ceiling for bots)

/** @returns {[boolean, string]} [ok, payloadOrError] */
async function extractFromMessage(msg, { premium = false, depth = 0 } = {}) {
    if (depth >= 15) return [false, "Too many replied messages."];

    const content = msg.content || "";

    const multilineCodeblock = /```(?:\w{0,5}\n)?([\s\S]*?)\n?```/;
    const singleCodeblock = /`([^`]+)`/;
    const linkRegex = /\bhttps?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+\b/;

    const cb = content.match(multilineCodeblock) || content.match(singleCodeblock);
    if (cb && cb[1].trim()) return [true, cb[1]];

    const file = msg.attachments?.at?.(0);
    if (file) {
        if (file.size > MAX_BYTES) return [false, `File too large (${(file.size / 1048576).toFixed(1)}MB). Limit is 25MB.`];
        const res = await fetch(file.url);
        if (!res.ok) return [false, `Unable to download file (HTTP ${res.status}).`];
        return [true, await res.text()];
    }

    const url = content.match(linkRegex);
    if (url) {
        if (!premium) return [false, "URLs need premium access (`.access` for info)."];
        const res = await fetch(url[0]).catch(() => null);
        if (!res || !res.ok) return [false, `Unable to download URL (HTTP ${res ? res.status : "error"}).`];
        if ((Number(res.headers.get("content-length")) || 0) > MAX_BYTES) return [false, "URL content too large (limit 25MB)."];
        return [true, await res.text()];
    }

    // forwarded messages
    if (msg.messageSnapshots?.size > 0) {
        return extractFromMessage(msg.messageSnapshots.at(0), { premium, depth: depth + 1 });
    }
    if (msg.reference) {
        try {
            const ref = await msg.fetchReference();
            return extractFromMessage(ref, { premium, depth: depth + 1 });
        } catch {
            return [false, "Couldn't fetch the referenced message."];
        }
    }

    return [false, "No file, codeblock or URL detected."];
}

/** source used for slash-command attachments (no premium needed for direct uploads) */
async function extractFromInteraction(interaction, optionName = "file", { premium = false } = {}) {
    const attachment = interaction.options.getAttachment(optionName);
    if (attachment) {
        if (attachment.size > MAX_BYTES) return [false, `File too large (${(attachment.size / 1048576).toFixed(1)}MB). Limit is 25MB.`];
        const res = await fetch(attachment.url);
        if (!res.ok) return [false, `Unable to download file (HTTP ${res.status}).`];
        return [true, await res.text()];
    }

    const code = interaction.options.getString("code");
    if (code && code.trim()) return [true, code.replace(/^```(?:\w{0,5}\n)?/, "").replace(/```$/, "")];

    const url = interaction.options.getString("url");
    if (url) {
        if (!premium) return [false, "URLs need premium access."];
        const res = await fetch(url).catch(() => null);
        if (!res || !res.ok) return [false, `Unable to download URL (HTTP ${res ? res.status : "error"}).`];
        return [true, await res.text()];
    }

    return [false, "Attach a file, paste code, or provide a URL."];
}

module.exports = { extractFromMessage, extractFromInteraction, MAX_BYTES };
