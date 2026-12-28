"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Vue = require("vue");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const lodash = require("../../main/node_modules/lodash");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createJsonCache } = require("../../main/src/shared/core/storage/json-cache");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");
const { connectionStatus, proxyStatus } = require("../../main/src/renderer/features/application-state/status");
const { localStorageKeys } = require("../../main/src/renderer/features/settings/local-storage-keys");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { createRendererAppModule, createRendererStore } = require("../../main/src/renderer/entry/create-renderer-store");

function buildStore({
    home,
    storage = new Map(),
    fileSystem = fs,
    profilesRepository = createProfilesRepository({ fs: fileSystem, path, yaml }),
    controllerApi = createClashApi({ getClient: () => null }),
    controllerStreams = () => null,
    systemLanguage = "zh-CN"
}) {
    const cache = createJsonCache({
        getItem: (key) => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, value)
    });
    const ipcCalls = [];
    const modifyState = Vue.reactive({ language: -1 });
    const app = createRendererAppModule({
        settingsRepository: createSettingsRepository({ fs: fileSystem, path, yaml }),
        profilesRepository,
        path,
        yaml,
        controllerApi,
        controllerStreams,
        trim: lodash.trim,
        platform: process.platform,
        arch: process.arch,
        cache,
        keys: localStorageKeys,
        connectionStatus,
        proxyStatus,
        systemLanguage,
        ipcRenderer: {
            invoke: async (...args) => {
                ipcCalls.push(args);
                return home;
            }
        },
        modifyState,
        labels: createTranslator(() => modifyState.language)
    });
    const store = createRendererStore({ Vuex, modules: { app } });
    store.commit("SET_CLASH_PATH", { path: home });
    store.commit("SET_PROFILES_PATH", { path: home });
    return {
        store,
        cache,
        keys: localStorageKeys,
        storage,
        connectionStatus,
        proxyStatus,
        modifyState,
        ipcCalls
    };
}

module.exports = { buildStore };
