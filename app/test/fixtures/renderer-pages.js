"use strict";
const path = require("node:path");
function pageOptions(labels, overrides = {}, components = {}) {
    const Vuex = require("vuex");
    const { createRendererPages } = require("../../main/src/renderer/entry/create-pages");
    const runtime = {
        getLanguage: () => labels,
        electron: { shell: {}, ipcRenderer: {} },
        cache: { get() {} },
        keys: {},
        platform: { isWindows: () => false, isMacOS: () => true, isLinux: () => false },
        processObject: { platform: "darwin" },
        lodash: require("../../main/node_modules/lodash"),
        path,
        serviceModule: { status: {} },
        utilities: {},
        profileNetworkEffects: {},
        yaml: {},
        store: { state: { app: {} } },
        scripts: {},
        firewall: {},
        axios: {},
        moment: () => new Date(),
        profilesRepository: {},
        coreLifecycle: {},
        downloadProfile: async () => ({ success: false }),
        providerFiles: {},
        scheduler: {},
        publicContent: {},
        ...overrides
    };
    return createRendererPages({
        Vuex,
        modifyState: { language: 0 },
        runtime,
        components: { SwitchView: "input", InfoIcon: "span", ...components },
        version: "fixture"
    });
}

module.exports = { pageOptions };
