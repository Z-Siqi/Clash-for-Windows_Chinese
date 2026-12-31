// @ts-check
"use strict";

const { composing, consume, nextControl } = require("./keyboard-navigation");

/** @type {WeakMap<HTMLElement, HTMLElement>} */
const openers = new WeakMap();

/** @param {import("vue").VNode} vnode */
function enterDialog({ el }) {
    const root = /** @type {HTMLElement} */ (el);
    const active = /** @type {HTMLElement|null} */ (root.ownerDocument.activeElement);
    if (active && root.contains(active)) return;
    if (active && active !== root.ownerDocument.body) openers.set(root, active);
    root.focus({ preventScroll: true });
}

/** @param {import("vue").VNode} vnode */
function exitDialog({ el }) {
    const root = /** @type {HTMLElement} */ (el);
    const opener = openers.get(root);
    openers.delete(root);
    const active = root.ownerDocument.activeElement;
    if (opener?.isConnected && (!active || active === root.ownerDocument.body || root.contains(active)))
        opener.focus({ preventScroll: true });
}

/** @param {KeyboardEvent} event @param {()=>void} close */
function handleDialogKey(event, close) {
    if (event.defaultPrevented || composing(event)) return;
    const key = String(event.key || "").toLowerCase();
    const closeShortcut = (event.metaKey || event.ctrlKey) && (event.keyCode === 87 || key === "w");
    if (key === "escape" || event.keyCode === 27 || closeShortcut) {
        consume(event);
        if (!event.repeat) close();
        return;
    }
    if (key !== "tab" || event.ctrlKey || event.metaKey || event.altKey) return;
    const root = /** @type {HTMLElement} */ (event.currentTarget);
    const active = root.ownerDocument.activeElement;
    if (active !== root && active !== nextControl(root, null, !event.shiftKey)) return;
    consume(event);
    (nextControl(root, null, event.shiftKey) || root).focus();
}

const dialogRoot = {
    class: "no-esc",
    tabindex: -1,
    onVnodeMounted: enterDialog,
    onVnodeBeforeUnmount: exitDialog
};

/** @param {()=>void} close */
function dialogBindings(close) {
    return {
        ...dialogRoot,
        onKeydown: (/** @type {KeyboardEvent} */ event) => handleDialogKey(event, close)
    };
}

module.exports = { dialogRoot, dialogBindings, handleDialogKey };
