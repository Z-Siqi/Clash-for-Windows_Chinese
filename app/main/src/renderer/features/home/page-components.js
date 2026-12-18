// @ts-check
"use strict";

const { createTrafficComponents } = require("./traffic-components");
const { createMenuComponents } = require("./menu-components");

/**
 * @typedef {object} HomeWidgetDependencies
 * @property {import("../../core/ui/component-contract").PageFactory} defineComponent
 * @property {typeof import("vuex")} Vuex
 * @property {Pick<typeof import("lodash"), "isEqual" | "capitalize">} lodash
 * @property {import("vue").Component} draggable
 * @property {{get: (key: string) => unknown, put: (key: string, value: unknown) => unknown}} cache
 * @property {{MENU_ITEM_ORDER: string, IS_PIN_ENABLED: string}} keys
 * @property {string | number | symbol} connectedStatus
 * @property {{ipcRenderer: import("../../../shared/core/ipc/contracts").RendererIpc}} electron
 * @property {{join: (...parts: string[]) => string}} path
 * @property {() => Promise<unknown>} runTrayScript
 * @property {{add: (action: () => void, delay: number) => string, stop: (id: string) => void}} scheduler
 * @property {import("vue").Component} Hint
 * @property {() => import("../../../shared/core/i18n/language").TranslationClient} getLanguage
 */
/** @param {HomeWidgetDependencies} dependencies */
function createHomePageComponents(dependencies) {
    const traffic = createTrafficComponents(dependencies);
    const menu = createMenuComponents({ ...dependencies, ...traffic });
    return { ...traffic, ...menu };
}

module.exports = { createHomePageComponents };
