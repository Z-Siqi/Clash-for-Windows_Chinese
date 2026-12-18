"use strict";

const { mountState, Vue } = require("./vue-state");
const { homeWorkflow, homeProvider } = require("./home-workflow");

const { rendererLanguage } = require("./renderer-harness");
const { createServerPageWorkflow } = require("../../main/src/renderer/features/profiles/server-page-workflow");
const { createProxiesPage } = require("../../main/src/renderer/features/proxies/page");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const Vuex = require("vuex");
const lodash = require("../../main/node_modules/lodash");

const EmptyComponent = { render: () => Vue.h("span") };

function profilePage({
    store,
    parent,
    dialogs,
    locale = 1,
    downloadProfile = async () => ({}),
    respondToDialog = async () => ({ response: 0 })
}) {
    parent.requestProfileSelection ||= (action) => action();
    const labels = rendererLanguage()(locale);
    const { methods } = createServerPageWorkflow({
        labels,
        getLanguage: () => labels,
        moment: () => ({
            locale() {
                return this;
            },
            from() {
                return "";
            }
        }),
        yaml: { parse: () => ({}) },
        fs: {},
        path: {},
        electron: {},
        lodash: {},
        CancelToken: class {},
        downloadProfile,
        runUserScript() {},
        profileScriptType: "profile",
        scheduler: {},
        confirmOpenExternal() {},
        cloneJson: (value) => value,
        showMessageBox: async (options) => {
            dialogs.push(options);
            return respondToDialog(options);
        },
        formatBytes: String
    });
    return {
        ...methods,
        loadingProfileIndex: [],
        profileCancellations: {},
        ...homeWorkflow(parent),
        $delete: (object, key) => {
            delete object[key];
        },
        get pfs() {
            return store.state.app.profiles;
        },
        get settings() {
            return store.state.app.settings;
        },
        get clashApi() {
            return store.getters.clashApi;
        },
        changeProfilesIndex: (payload) => store.dispatch("CHANGE_PROFILES_INDEX", payload),
        openProfile() {
            throw new Error("Unexpected editor opening");
        }
    };
}

function proxiesPage(store, locale = 1, reactive = false) {
    const labels = rendererLanguage()(locale);
    const page = createProxiesPage({
        defineComponent,
        Hint: EmptyComponent,
        Navigator: EmptyComponent,
        Vuex,
        axios: {},
        cache: { get: () => null, put() {} },
        keys: {},
        lodash,
        scripts: { TX: async (value) => value, ay: "proxy" },
        utilities: { EP: (value) => JSON.parse(JSON.stringify(value)) },
        status: { CONNECTED: "connected" },
        velocity() {},
        scheduler: { ZP: { add: () => "timer", stop() {} } },
        getLanguage: () => labels
    });
    if (reactive) {
        return mountState(
            {
                ...page,
                mounted: undefined,
                computed: {
                    ...page.computed,
                    clashApi: () => store.getters.clashApi,
                    settings: () => store.state.app.settings
                }
            },
            { store, provide: homeProvider() }
        );
    }
    return {
        ...homeWorkflow(),
        ...page.methods,
        proxies: [],
        testingProxyNames: [],
        delayKeyName: "delay",
        get clashApi() {
            return store.getters.clashApi;
        },
        get settings() {
            return store.state.app.settings;
        },
        get currentMode() {
            return store.state.app.mode;
        },
        get proxyInMode() {
            return page.computed.proxyInMode.call(this);
        }
    };
}

module.exports = { profilePage, proxiesPage };
