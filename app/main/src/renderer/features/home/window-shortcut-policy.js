// @ts-check
"use strict";

/** @param {unknown} event */
function shouldCloseWindowForShortcut(event) {
    const target = event && typeof event === "object" && "target" in event ? event.target : undefined;
    return !(
        target &&
        typeof target === "object" &&
        "closest" in target &&
        typeof target.closest === "function" &&
        target.closest(".no-esc")
    );
}

module.exports = { shouldCloseWindowForShortcut };
