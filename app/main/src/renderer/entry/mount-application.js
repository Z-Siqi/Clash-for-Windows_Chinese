// @ts-check
"use strict";

const { createApp } = require("vue");
const { createGlobalMixin } = require("./global-mixin");
const { createApplicationComponent, createDialogHost } = require("../features/renderer-ui/application");

/**
 * @typedef {Pick<
 *     import("./runtime-types").Runtime,
 *     "store" | "settingsRepository" | "setLanguageIndex" | "getLanguage"
 * > & {
 *     Vuex: typeof import("vuex");
 *     router: import("vue-router").Router;
 *     document: Document;
 *     dialogs: Record<string, import("vue").Component>;
 *     plugins: import("./capabilities").RendererCapabilities[];
 *     dispose: () => void;
 *     platform: string;
 *     ipcRenderer: import("./runtime-types").Runtime["electron"]["ipcRenderer"];
 *     cloneDeep: typeof import("lodash/cloneDeep");
 * }} MountDependencies
 * @param {MountDependencies} deps */
function mountRendererApplication(deps) {
    const { store, router, document, plugins } = deps;
    const element = document.getElementById("app");
    if (!element) throw new Error("Dashboard mount element is missing");
    const dialogs = createDialogHost(deps.dialogs);
    const app = createApp(createApplicationComponent({ document, dialogs, dispose: deps.dispose }));
    app.use(store);
    app.use(router);
    for (const plugin of plugins) app.use(plugin, { store });
    Object.assign(app.config.globalProperties, dialogs.actions);
    app.mixin(createGlobalMixin(deps));
    app.mount(element);
    return app;
}

module.exports = { mountRendererApplication };
