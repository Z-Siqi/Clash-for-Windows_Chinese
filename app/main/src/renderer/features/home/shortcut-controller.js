// @ts-check
"use strict";

/** @typedef {(...args: unknown[]) => unknown} ShortcutAction */
/**
 * @typedef {object} ShortcutDependencies
 * @property {{read: (action: string) => string | undefined, busy: () => boolean, handler: (action: string, callback: ShortcutAction | null) => void, restore: (action: string, shortcut?: string) => Promise<unknown>}} state
 * @property {{bind: (action: string, shortcut: string) => Promise<{success: boolean, shortcut?: string}>}} registration
 * @property {() => Promise<unknown>} warn
 */

class HomeShortcutController {
    /** @param {ShortcutDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        /** @type {Map<string, number>} */
        this.revisions = new Map();
        /** @type {Map<string, number>} */
        this.accepted = new Map();
        this.closed = false;
    }
    /** @param {string} action @param {number} revision */
    current(action, revision) {
        return !this.closed && this.revisions.get(action) === revision;
    }
    /** @param {string | undefined} shortcut @param {string | undefined} previous @param {ShortcutAction} callback @param {string} action */
    async rebind(shortcut, previous, callback, action) {
        if (this.closed) return false;
        const { state, registration, warn } = this.dependencies;
        const revision = (this.revisions.get(action) || 0) + 1;
        this.revisions.set(action, revision);
        let retained = previous;
        try {
            const result = await registration.bind(action, shortcut || "");
            if (!this.current(action, revision)) return false;
            if (result.success) {
                this.accepted.set(action, revision);
                state.handler(
                    action,
                    shortcut
                        ? (...args) => {
                              if (!this.closed && this.accepted.get(action) === revision && !state.busy())
                                  return callback(...args);
                          }
                        : null
                );
                return true;
            }
            retained = result.shortcut;
        } catch (_error) {
            // Failed native registration retains the last confirmed binding.
        }
        if (!this.current(action, revision)) return false;
        if (previous !== undefined && state.read(action) === shortcut) await state.restore(action, retained);
        if (!this.current(action, revision)) return false;
        await warn();
        return false;
    }
    dispose() {
        this.closed = true;
    }
}

module.exports = { HomeShortcutController };
