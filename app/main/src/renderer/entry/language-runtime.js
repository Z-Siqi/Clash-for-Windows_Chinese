// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { languageIndex } = require("../../shared/core/i18n/language");

/** @typedef {{modifyState:{language:number},cache:Pick<import("../../shared/core/storage/json-cache").JsonCache,"put">,ipcRenderer:Pick<import("../../shared/core/ipc/contracts").RendererIpc,"invoke">,languageKey?:string}} LanguageDependencies */
class RendererLanguage {
    #deps;
    #labels;
    /** @param {LanguageDependencies} dependencies */
    constructor({ modifyState, cache, ipcRenderer, languageKey = "language" }) {
        this.#deps = { modifyState, cache, ipcRenderer, languageKey };
        const { createTranslator } = require("../../shared/core/i18n/language");
        this.#labels = createTranslator(() => modifyState.language);
        this.getLanguage = this.getLanguage.bind(this);
        this.setLanguageIndex = this.setLanguageIndex.bind(this);
    }
    getLanguage() {
        return this.#labels;
    }
    /** @param {unknown} value */
    setLanguageIndex(value) {
        const { modifyState, cache, ipcRenderer, languageKey } = this.#deps;
        const index = languageIndex(value);
        // Persist before publishing the new language.
        cache.put(languageKey, index);
        if (modifyState.language === index) return Promise.resolve();
        modifyState.language = index;
        return ipcRenderer.invoke(IPC_CHANNELS.CFW_LANGUAGE, index);
    }
}
/** @param {LanguageDependencies} dependencies */
function createRendererLanguage(dependencies) {
    const language = new RendererLanguage(dependencies);
    // Runtime composition spreads these callbacks into its public interface.
    return Object.assign(language, {
        getLanguage: language.getLanguage,
        setLanguageIndex: language.setLanguageIndex
    });
}
module.exports = { RendererLanguage, createRendererLanguage };
