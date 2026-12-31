// @ts-check
"use strict";

/** @param {unknown} value @param {boolean} [allowRemote] */
function groupIcon(value, allowRemote) {
    if (typeof value !== "string" || !value || value.length > 262144) return;
    if (/^data:image\/(?:png|gif|jpeg|webp);base64,[A-Za-z\d+/]+=*$/i.test(value)) return value;
    if (allowRemote !== true || !/^https:\/\//i.test(value) || value.length > 4096) return;
    try {
        const url = new URL(value);
        if (!url.username && !url.password) return url.href;
    } catch {
        // An invalid subscription icon does not prevent rendering the group.
    }
}

// Accept a single emoji (including flags, modifiers and ZWJ sequences).
// Arbitrary profile text, paths and URL schemes never become markup or src.
/** @param {unknown} value */
function groupEmoji(value) {
    if (typeof value !== "string" || value.length > 48) return;
    if (
        /^(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u.test(
            value
        )
    )
        return value;
}

/** @param {unknown} value @param {boolean} [allowRemote] */
function describeGroupIcon(value, allowRemote) {
    if (typeof value !== "string" || !value.trim()) return;
    const text = value.trim();
    const emoji = groupEmoji(text);
    if (emoji) return { emoji };
    const src = groupIcon(text, true);
    if (!src) return { issue: "unsupported" };
    if (allowRemote !== true && src.startsWith("https:")) return { issue: "disabled" };
    return { src };
}

module.exports = { describeGroupIcon, groupIcon };
