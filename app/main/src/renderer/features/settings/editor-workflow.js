// @ts-check
"use strict";

const { isProxySetting } = require("./proxy-operation-guards");
/**
 * @typedef {{
 *     settings: Record<string, unknown>;
 *     homeState: { proxyBusy?: boolean };
 *     isEditingExternal: boolean;
 *     $code: (options: {
 *         code: string;
 *         language: string;
 *         fontSize: unknown;
 *     }) => Promise<{ code?: string }>;
 *     patchSettings: (request: { obj: Record<string, unknown> }) => Promise<unknown>;
 *     reportSettingsSaveFailure: () => Promise<unknown>;
 * }} EditorView
 */
/** @typedef {Parameters<import("../../core/native/external-editor-client").ExternalEditorClient["edit"]>[0]} EditorLanguage */
/** @typedef {Pick<import("../../core/native/external-editor-client").ExternalEditorClient,"edit"|"cancel">} ExternalEditor */

/** Owns editor admission and the lifetime of a pending settings edit. */
class SettingsEditorWorkflow {
    #pending = false;
    #retired = false;
    #epoch = 0;
    /** @param {EditorView} view @param {ExternalEditor} external */
    constructor(view, external) {
        this.view = view;
        this.external = external;
    }
    resume() {
        this.#retired = false;
    }
    retire() {
        this.#retired = true;
        this.#epoch++;
        if (this.view.isEditingExternal) this.cancel();
    }
    cancel() {
        this.#epoch++;
        this.external.cancel();
    }
    /** @param {string} name @param {string} [fallback] @param {EditorLanguage} [language] @param {(text:string)=>unknown|Promise<unknown>} [validate] */
    async edit(name, fallback = "", language = "yaml", validate) {
        if (this.#retired || this.#pending || (isProxySetting(name) && this.view.homeState.proxyBusy)) return false;
        this.#pending = true;
        const epoch = this.#epoch,
            current = () => !this.#retired && epoch === this.#epoch;
        try {
            const saved = this.view.settings[name],
                content = typeof saved === "string" && saved ? saved : fallback;
            let text;
            if ((this.view.settings.editor ?? 0) === 0) {
                const result = await this.view.$code({
                    code: content,
                    language,
                    fontSize: this.view.settings.editorFontSize
                });
                text = result.code ?? "";
            } else {
                this.view.isEditingExternal = true;
                text = await this.external.edit(language, content);
            }
            if (!current()) return false;
            if (validate) await validate(text);
            if (!current() || (isProxySetting(name) && this.view.homeState.proxyBusy)) return false;
            await this.view.patchSettings({ obj: { [name]: text } });
            // An accepted save completes, but a retired page cannot trigger a restart.
            return current() && text !== content;
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "CFW_SETTINGS_PERSIST_FAILED")
                await this.view.reportSettingsSaveFailure();
            return false;
        } finally {
            this.view.isEditingExternal = false;
            this.#pending = false;
        }
    }
}
module.exports = { SettingsEditorWorkflow };
