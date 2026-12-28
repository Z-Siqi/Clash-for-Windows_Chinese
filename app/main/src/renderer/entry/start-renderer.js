// @ts-check
"use strict";

const { reactive } = require("vue");
const Vuex = require("vuex");
const Router = require("vue-router");

const { proxyStatus } = require("../features/application-state/status");
const { createRendererRouter } = require("../features/renderer-ui/router");
const { createRendererCapabilities } = require("./capabilities");
const { createRendererPages } = require("./create-pages");
const { createRendererRuntime } = require("./create-renderer-runtime");
const { createSharedComponents } = require("./create-shared-components");
const { mountRendererApplication } = require("./mount-application");

const { displayVersion } = require("../../shared/core/release/release-info");

/** @param {{windowObject?:import("./runtime-types").RendererWindow,documentObject?:Document,staticRoot?:string,processObject?:import("./runtime-types").RendererProcess,electronHost?:import("./runtime-types").RuntimeOptions["electronHost"]}} [options] */
function startRenderer({
    windowObject = window,
    documentObject = document,
    staticRoot = globalThis.__static,
    processObject = process,
    electronHost
} = {}) {
    const modifyState = reactive({
        language: -1,
        isTun: false,
        isMixin: false
    });
    const runtime = createRendererRuntime({
        Vuex,
        modifyState,
        windowObject,
        staticRoot,
        processObject,
        electronHost
    });
    /** @type {import("./runtime-types").SharedComponents|undefined} */
    let components;
    function dispose() {
        components?.editorLanguages.dispose();
        runtime.dispose();
    }
    try {
        components = createSharedComponents({
            getLanguage: runtime.getLanguage,
            windowObject,
            documentObject,
            electron: runtime.electron,
            platform: runtime.platform,
            utilities: runtime.utilities,
            localStorageKeys: runtime.keys,
            cache: runtime.cache,
            store: runtime.store,
            publicContent: runtime.publicContent,
            providerFiles: runtime.providerFiles
        });
        return mountDashboard({ runtime, components, modifyState, documentObject, processObject, staticRoot, dispose });
    } catch (error) {
        dispose();
        throw error;
    }
}

/** @param {import("./runtime-types").Dashboard} dashboard */
function mountDashboard({ runtime, components, modifyState, documentObject, processObject, staticRoot, dispose }) {
    const pages = createRendererPages({
        Vuex,
        modifyState,
        runtime,
        components,
        version: displayVersion()
    });
    const router = createRendererRouter({ Router, pages });
    const capabilities = createRendererCapabilities({
        platform: processObject.platform,
        ipcRenderer: runtime.electron.ipcRenderer,
        path: runtime.path,
        systemProxy: runtime.systemProxy,
        logger: runtime.logger,
        status: proxyStatus,
        modifyState,
        staticRoot
    });

    return mountRendererApplication({
        Vuex,
        store: runtime.store,
        router,
        document: documentObject,
        dialogs: components.dialogs,
        plugins: [capabilities],
        dispose,
        platform: processObject.platform,
        ipcRenderer: runtime.electron.ipcRenderer,
        settingsRepository: runtime.settingsRepository,
        cloneDeep: runtime.lodash.cloneDeep,
        getLanguage: runtime.getLanguage,
        setLanguageIndex: runtime.setLanguageIndex
    });
}

module.exports = { VERSION: displayVersion(), startRenderer };
