// @ts-check
"use strict";

const ACTIONS = new Set([
    "shortcutSystemProxy",
    "shortcutTun",
    "shortcutMixin",
    "shortcutGlobalMode",
    "shortcutRuleMode",
    "shortcutDirectMode",
    "shortcutScriptMode",
    "shortcutRunTrayScript",
    "shortcutShowHideDashboard"
]);

class ShortcutBindings {
    #globalShortcut;
    #onPressed;
    #bindings = new Map();
    #capturing = false;

    /** @param {{globalShortcut: import("electron").GlobalShortcut, onPressed: (action: string) => void}} dependencies */
    constructor({ globalShortcut, onPressed }) {
        this.#globalShortcut = globalShortcut;
        this.#onPressed = onPressed;
    }

    /** @param {boolean} value */
    capture(value) {
        if (typeof value !== "boolean") throw new Error("Invalid shortcut capture state");
        this.#capturing = value;
    }

    /** @param {string} action @param {string} shortcut */
    bind(action, shortcut) {
        if (!ACTIONS.has(action) || typeof shortcut !== "string" || shortcut.length > 128)
            throw new Error("Invalid shortcut binding");
        const previous = this.#bindings.get(action) || "";
        if (shortcut === previous && (!shortcut || this.#globalShortcut.isRegistered(shortcut)))
            return { success: true, shortcut };
        if (shortcut) {
            try {
                if (
                    !this.#globalShortcut.register(shortcut, () => {
                        if (!this.#capturing) this.#onPressed(action);
                    })
                )
                    return { success: false, shortcut: previous };
            } catch (_error) {
                return { success: false, shortcut: previous };
            }
        }
        // Failed replacement retains the previously working native registration.
        if (previous && previous !== shortcut) this.#globalShortcut.unregister(previous);
        if (shortcut) this.#bindings.set(action, shortcut);
        else this.#bindings.delete(action);
        return { success: true, shortcut };
    }
}

/** @param {ConstructorParameters<typeof ShortcutBindings>[0]} dependencies */
function createShortcutBindings(dependencies) {
    return new ShortcutBindings(dependencies);
}

module.exports = { ShortcutBindings, createShortcutBindings };
