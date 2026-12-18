// @ts-check
"use strict";

const i18next = require("i18next");
const resources = {
    "zh-CN": { translation: require("./locales/zh-CN.json") },
    "en-US": { translation: require("./locales/en-US.json") }
};

const i18n = i18next.createInstance();
// Packaged resources are available synchronously, including in utility workers.
i18n.init({
    resources,
    lng: "zh-CN",
    fallbackLng: "en-US",
    supportedLngs: Object.keys(resources),
    initAsync: false,
    returnObjects: true,
    keySeparator: false,
    // Vue text nodes and native dialogs handle escaping at their presentation boundary.
    interpolation: { escapeValue: false }
});

/** @param {unknown} value */
function languageIndex(value) {
    return value == null || value === 0 || value === "0" || /^zh(?:-|$)/i.test(String(value)) ? 0 : 1;
}

/** @param {unknown} value */
function languageLocale(value) {
    return languageIndex(value) === 0 ? "zh-CN" : "en-US";
}

/** @param {unknown} savedLanguage @param {unknown} systemLanguage */
function initialLanguageIndex(savedLanguage, systemLanguage) {
    if (savedLanguage != null) return languageIndex(savedLanguage);
    // The first OS UI language wins; unsupported languages fall back to English.
    return /^zh(?:[-_]|$)/i.test(String(systemLanguage || "").trim()) ? 0 : 1;
}

/** @param {{getPreferredSystemLanguages?:()=>string[],getLocale?:()=>string}} app */
function getSystemLanguage(app) {
    return app.getPreferredSystemLanguages?.()?.[0] || app.getLocale?.() || "en";
}

/** @typedef {typeof import("./locales/en-US.json")} EnglishLabels */
/** @typedef {{[K in keyof EnglishLabels]: (options?: Record<string, unknown>) => EnglishLabels[K] extends string ? string : EnglishLabels[K]}} LabelMethods */
/** @typedef {Translator & LabelMethods} TranslationClient */

class Translator {
    #selectedLanguage;
    /** @param {unknown} [selectedLanguage] */
    constructor(selectedLanguage = 0) {
        this.#selectedLanguage = selectedLanguage;
        // Locale and translation methods are also injected as standalone callbacks.
        this.locale = this.locale.bind(this);
        this.t = this.t.bind(this);
        // Existing pages use semantic label methods; all strings have one owner.
        const methods = /** @type {Record<string,(options?:Record<string,unknown>)=>unknown>} */ (
            /** @type {unknown} */ (this)
        );
        for (const key of Object.keys(resources["en-US"].translation)) methods[key] = (options) => this.t(key, options);
    }
    selectedLocale() {
        return languageLocale(
            typeof this.#selectedLanguage === "function" ? this.#selectedLanguage() : this.#selectedLanguage
        );
    }
    /** @param {string} key @param {Record<string,unknown>} [options] */
    t(key, options) {
        return i18n.t(key, { ...options, lng: this.selectedLocale() });
    }
    locale() {
        return this.selectedLocale().toLowerCase();
    }
}
/** @param {unknown} [selectedLanguage] @returns {TranslationClient} */
function createTranslator(selectedLanguage) {
    return /** @type {TranslationClient} */ (/** @type {unknown} */ (new Translator(selectedLanguage)));
}

module.exports = {
    Translator,
    createTranslator,
    languageIndex,
    languageLocale,
    initialLanguageIndex,
    getSystemLanguage
};
