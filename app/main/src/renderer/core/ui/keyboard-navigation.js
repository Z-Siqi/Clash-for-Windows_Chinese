// @ts-check
"use strict";

const controls = 'button, input, textarea, select, a[href], summary, [tabindex], [contenteditable="true"]';
const actions = '[role="button"], [role="switch"], [role="checkbox"], [role="menuitem"]';
const editors = 'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])';
const backwards = new Set(["ArrowLeft", "ArrowUp", "End"]);
const movement = new Set([...backwards, "ArrowRight", "ArrowDown", "Home"]);

/** @param {KeyboardEvent} event */
function composing(event) {
    return event.isComposing || event.keyCode === 229;
}

/** @param {HTMLElement} element */
function available(element) {
    return (
        element.tabIndex >= 0 &&
        !element.matches(':disabled, [disabled], [aria-disabled="true"]') &&
        !element.closest("[hidden], [inert]") &&
        (element.checkVisibility?.({ visibilityProperty: true }) ?? !element.closest('[style*="display: none"]'))
    );
}

/** @param {Element|Document} root @param {HTMLElement|null} from @param {boolean} reverse */
function nextControl(root, from, reverse) {
    const items = /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll(controls));
    const step = reverse ? -1 : 1;
    let index = from ? Array.prototype.indexOf.call(items, from) : -1;
    if (index < 0 && reverse) index = items.length;
    for (index += step; index >= 0 && index < items.length; index += step) {
        if (available(items[index])) return items[index];
    }
    return null;
}

/** @param {KeyboardEvent} event */
function consume(event) {
    event.preventDefault();
    event.stopPropagation();
}

/** @param {KeyboardEvent} event */
function releaseInput(event) {
    if (event.defaultPrevented || composing(event) || event.key !== "Escape") return;
    const target = /** @type {HTMLElement|null} */ (event.target);
    if (!target?.matches?.(editors) || target.closest(".no-esc, .monaco-editor")) return;
    consume(event);
    target.blur();
}

/** @param {KeyboardEvent} event @param {HTMLElement} item */
function openContextMenu(event, item) {
    const view = item.ownerDocument.defaultView;
    if (!view || !available(item)) return;
    consume(event);
    if (event.repeat) return;
    // Chromium does not synthesize Shift+F10 on every platform. Give the
    // existing menu the focused row's position even without a mouse cursor.
    const rect = item.getBoundingClientRect();
    item.dispatchEvent(
        new view.MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: rect.left + Math.min(24, rect.width / 2),
            clientY: rect.top + Math.min(24, rect.height / 2)
        })
    );
}

/** @param {KeyboardEvent} event */
function navigate(event) {
    if (event.defaultPrevented || composing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = /** @type {HTMLElement|null} */ (event.target);
    if (!target?.matches?.(controls) || target.closest(".monaco-editor")) return;
    const action = target.matches(actions);
    if (target.matches(editors) && !action) return;
    if (event.shiftKey) {
        const item = /** @type {HTMLElement|null} */ (target.closest('[aria-haspopup="menu"]'));
        if (event.key === "F10" && item) openContextMenu(event, item);
        return;
    }
    if (event.key === "Enter" || event.key === " ") {
        if (target.hasAttribute("data-menu-only")) return openContextMenu(event, target);
        // Leave native controls to Chromium. Handle custom buttons before the
        // surrounding dialog's Enter-to-submit or a parent card sees the key.
        if (!action || target.matches("button, a[href]")) return;
        consume(event);
        if (!event.repeat && available(target)) target.click();
        return;
    }
    if (!movement.has(event.key) || (!action && !target.matches("button, a[href], .no-esc, [data-keyboard-group]")))
        return;
    const root = target.closest("[data-keyboard-group], .no-esc, main") || target.ownerDocument;
    const from = event.key === "Home" || event.key === "End" || root === target ? null : target;
    const next = nextControl(root, from, backwards.has(event.key));
    if (!next) return;
    consume(event);
    next.focus();
}

/** @param {Document} document */
function installKeyboardNavigation(document) {
    document.addEventListener("keydown", navigate, true);
    // Let the input discard its own draft or end composition before blurring.
    document.addEventListener("keydown", releaseInput);
    return () => {
        document.removeEventListener("keydown", navigate, true);
        document.removeEventListener("keydown", releaseInput);
    };
}

/** @template T
 * @param {KeyboardEvent} event @param {T[]} items @param {number} index @param {(items:T[])=>void} apply */
function reorderByKey(event, items, index, apply) {
    if (
        event.defaultPrevented ||
        composing(event) ||
        !event.altKey ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        !event.key.startsWith("Arrow") ||
        !movement.has(event.key)
    )
        return;
    consume(event);
    const to = index + (backwards.has(event.key) ? -1 : 1);
    if (index < 0 || index >= items.length || to < 0 || to >= items.length) return;
    const reordered = items.slice();
    [reordered[index], reordered[to]] = [reordered[to], reordered[index]];
    const item = /** @type {HTMLElement|null} */ (event.target);
    apply(reordered);
    // A keyed DOM move can make Chromium drop focus even when Vue reuses the item.
    queueMicrotask(() => {
        if (item?.isConnected && item.ownerDocument.activeElement === item.ownerDocument.body) item.focus();
    });
}

module.exports = { composing, consume, installKeyboardNavigation, nextControl, releaseInput, reorderByKey };
