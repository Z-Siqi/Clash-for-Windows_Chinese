"use strict";

// Node 18 exposes Web Crypto through node:crypto; Electron supplies it globally.
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

const { mountState, Vue } = require("./vue-state");
const { homeWorkflow, homeProvider } = require("./home-workflow");

const { rendererLanguage } = require("./renderer-harness");
const { createProfilesPageOptions } = require("../../main/src/renderer/features/profiles/profiles-page-options");
const { createProxiesPage } = require("../../main/src/renderer/features/proxies/page");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const Vuex = require("vuex");
const lodash = require("../../main/node_modules/lodash");

const EmptyComponent = { render: () => Vue.h("span") };

function profilePage({
    store,
    parent,
    profileFiles,
    dialogs,
    locale = 1,
    downloadProfile = async () => ({}),
    respondToDialog = async () => ({ response: 0 })
}) {
    parent.requestProfileSelection ||= (action) => action();
    parent.changeProfileIndex ||= (payload) => store.dispatch("CHANGE_PROFILES_INDEX", payload);
    const labels = rendererLanguage()(locale);
    const { methods } = createProfilesPageOptions({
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
        CancelToken: require("../../main/node_modules/axios").CancelToken,
        downloadProfile,
        profileFiles,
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
        get profiles() {
            return store.state.app.profiles.files;
        },
        get profilesPath() {
            return store.state.app.profilesPath;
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

function proxiesPage(store, locale = 1, reactive = false, home) {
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
            { store, provide: homeProvider(home) }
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
