// @ts-check
"use strict";

/** @param {unknown} event */
function shouldNavigateForShortcut(event) {
    if (!event || typeof event !== "object") return false;
    if (("defaultPrevented" in event && event.defaultPrevented) || ("isComposing" in event && event.isComposing))
        return false;
    const target = "target" in event ? event.target : undefined;
    if (!target || typeof target !== "object") return true;
    if ("isContentEditable" in target && target.isContentEditable) return false;
    return !(
        "closest" in target &&
        typeof target.closest === "function" &&
        target.closest(
            '.no-esc, .monaco-editor, input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])'
        )
    );
}

/** @param {{mousetrap: {bind: (keys: string | string[], handler: (event: unknown) => unknown, event?: string) => unknown}, getMenuItems: () => Array<{path: string}>, navigate: (path: string) => void, onNavigate: () => void}} dependencies */
function bindMenuShortcuts({ mousetrap, getMenuItems, navigate, onNavigate }) {
    for (let position = 1; position <= 9; position++) {
        mousetrap.bind(`${position}`, (event) => {
            // Monaco can use EditContext on a div, so Mousetrap's textarea guard is insufficient.
            if (!shouldNavigateForShortcut(event)) return undefined;
            const item = getMenuItems()[position - 1];
            if (!item) return undefined;
            onNavigate();
            navigate(item.path);
            return false;
        });
    }
}

module.exports = { bindMenuShortcuts, shouldNavigateForShortcut };
