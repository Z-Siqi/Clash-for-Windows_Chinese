// @ts-check
"use strict";

/** @param {unknown} event */
function shouldCloseWindowForShortcut(event) {
    if (
        event &&
        typeof event === "object" &&
        (("defaultPrevented" in event && event.defaultPrevented) ||
            ("isComposing" in event && event.isComposing) ||
            ("repeat" in event && event.repeat))
    )
        return false;
    const target = event && typeof event === "object" && "target" in event ? event.target : undefined;
    return !(
        target &&
        typeof target === "object" &&
        "closest" in target &&
        typeof target.closest === "function" &&
        (target.closest(".no-esc") ||
            target.closest(
                '.monaco-editor, input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])'
            ))
    );
}

module.exports = { shouldCloseWindowForShortcut };
