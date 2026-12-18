// @ts-check
"use strict";

/** @typedef {Record<string,unknown>} SettingsRecord */
/** @typedef {{getSettings:()=>SettingsRecord|undefined,saveSettings?:(settings:SettingsRecord)=>unknown,patchSettings?:(patch:SettingsRecord)=>Promise<unknown>,cloneDeep:(value:unknown)=>unknown,canWrite?:(key:string|symbol)=>boolean,onError?:(error:unknown)=>void}} SettingsProxyDependencies */

/** Presents confirmed preferences while dispatching isolated edits to their owner. */
class SettingsProxy {
    /** @param {SettingsProxyDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    value() {
        const { getSettings, cloneDeep, canWrite, patchSettings, saveSettings, onError } = this.dependencies;
        if (!getSettings()) return undefined;
        return new Proxy(
            {},
            {
                get(_target, key) {
                    return typeof key === "string" ? cloneDeep(getSettings()?.[key]) : undefined;
                },
                ownKeys() {
                    return Reflect.ownKeys(getSettings() || {});
                },
                getOwnPropertyDescriptor(_target, key) {
                    if (typeof key === "string" && Object.hasOwn(getSettings() || {}, key))
                        return {
                            configurable: true,
                            enumerable: true,
                            writable: true,
                            value: cloneDeep(getSettings()?.[key])
                        };
                    return undefined;
                },
                set(_target, key, value) {
                    if (typeof key !== "string" || canWrite?.(key) === false) return true;
                    const edit = cloneDeep(value);
                    if (patchSettings) void patchSettings({ [key]: edit }).catch((error) => onError?.(error));
                    else {
                        // Explicit compatibility adapter used by isolated legacy consumers.
                        const next = /** @type {SettingsRecord} */ (cloneDeep(getSettings() || {}));
                        next[key] = edit;
                        saveSettings?.(next);
                    }
                    return true;
                }
            }
        );
    }
}
/** @param {SettingsProxyDependencies} dependencies */
function createSettingsProxy(dependencies) {
    return new SettingsProxy(dependencies).value();
}
module.exports = { SettingsProxy, createSettingsProxy };
