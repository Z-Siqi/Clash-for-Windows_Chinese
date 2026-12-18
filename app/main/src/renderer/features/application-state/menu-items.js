// @ts-check
"use strict";

const { createTranslator } = require("../../../shared/core/i18n/language");

/** @type {Record<string,string>} */
const MENU_LABELS = {
    "/home/general": "general",
    "/home/proxy": "proxies",
    "/home/server": "profiles",
    "/home/log": "logs",
    "/home/connection": "connections",
    "/home/setting": "settings",
    "/home/about": "feedback",
    "/home/provider": "providers",
    "/home/router": "router"
};
/** @type {Map<string,string>} */
const legacyTitles = new Map();
for (const index of [0, 1]) {
    const labels = createTranslator(index);
    for (const [path, key] of Object.entries(MENU_LABELS)) legacyTitles.set(String(labels.t(key)), path);
}

/**
 * @param {{path:string,title?:string}[]} items
 * @param {import("../../../shared/core/i18n/language").TranslationClient} labels
 * @param {string[]} [order]
 */
function localizeMenuItems(items, labels, order = []) {
    // Older preferences used translated titles; resolve either language without losing the order.
    const paths = order.map((item) => legacyTitles.get(item) || item);
    return items
        .map((item) => ({
            ...item,
            title: MENU_LABELS[item.path] ? String(labels.t(MENU_LABELS[item.path])) : item.title
        }))
        .sort((left, right) => {
            const leftIndex = paths.indexOf(left.path || left.title || "");
            const rightIndex = paths.indexOf(right.path || right.title || "");
            return (leftIndex === -1 ? paths.length : leftIndex) - (rightIndex === -1 ? paths.length : rightIndex);
        });
}

module.exports = { localizeMenuItems };
