// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");

const { createSettingsProxy } = require("../features/settings/settings-proxy");
const { isProxySetting } = require("../features/settings/proxy-operation-guards");

/** @param {import("./mount-application").MountDependencies} options */
function createGlobalMixin({
    Vuex,
    platform,
    ipcRenderer,
    cloneDeep,
    setLanguageIndex,
    settingsRepository,
    getLanguage
}) {
    return {
        computed: {
            ...Vuex.mapState({
                clashPath: (/** @type {{app:import("./runtime-types").AppState}} */ state) => state.app.clashPath,
                sts: (/** @type {{app:import("./runtime-types").AppState}} */ state) => state.app.settings
            }),
            ...Vuex.mapGetters({ theme: "theme", clashApi: "clashApi" }),
            isWindows() {
                return platform === "win32";
            },
            isMacOS() {
                return platform === "darwin";
            },
            isLinux() {
                return platform === "linux";
            },
            /** @this {import("vue").ComponentPublicInstance & {sts:import("./runtime-types").AppState["settings"],patchSettings:(payload:{obj:Record<string,unknown>})=>Promise<unknown>,reportSettingsSaveFailure:()=>Promise<void>}} */
            settings() {
                return createSettingsProxy({
                    getSettings: () => this.sts,
                    patchSettings: (obj) => this.patchSettings({ obj }),
                    cloneDeep,
                    onError: () => this.reportSettingsSaveFailure(),
                    canWrite: (key) => {
                        const operation = this.$store?.state.app.proxyOperationState;
                        // Only the operation owner may write the preference being applied.
                        return (
                            !operation?.busy ||
                            typeof key !== "string" ||
                            !isProxySetting(key) ||
                            (this.$options.name === "landing-page" &&
                                operation.operation === "mixin" &&
                                ["mixinType", "mixinText", "mixinCode"].includes(key)) ||
                            (this.$options.name === "landing-page" &&
                                operation.operation === "tap" &&
                                key === "legacyTapMode") ||
                            (this.$options.name === "landing-page" &&
                                operation.operation === "tapMulticast" &&
                                key === "tapAllowMulticast")
                        );
                    }
                });
            }
        },
        methods: {
            ...Vuex.mapMutations({ setSettingsObject: "SET_SETTINGS_OBJECT" }),
            ...Vuex.mapActions({
                saveSettingsObject: "SAVE_SETTINGS_OBJECT",
                patchSettings: "PATCH_SETTINGS",
                flushSettings: "FLUSH_SETTINGS"
            }),
            /** @this {import("vue").ComponentPublicInstance & {setSettingsObject:(payload:{obj:Record<string,unknown>})=>void}} */
            async reportSettingsSaveFailure() {
                try {
                    await this.$alert?.({
                        title: getLanguage?.().settings(),
                        content: getLanguage?.().settingsSaveFailed()
                    });
                } catch (_dismissed) {
                    /* The failed preference write was already shown. */
                }
            },
            /** @this {import("vue").ComponentPublicInstance & {setSettingsObject:(payload:{obj:Record<string,unknown>})=>void}} */
            async reloadElectron() {
                await this.flushSettings();
                await ipcRenderer.invoke(IPC_CHANNELS.APP, "relaunch");
                await ipcRenderer.invoke(IPC_CHANNELS.APP, "exit", 0);
            },
            /** @this {import("vue").ComponentPublicInstance & {setSettingsObject:(payload:{obj:Record<string,unknown>})=>void}} */
            async loadSettings() {
                const onProfileLanguage = (/** @type {unknown} */ language) => {
                    setLanguageIndex(language);
                };
                if (this.$store) return this.$store.dispatch("LOAD_SETTINGS", { onLanguage: onProfileLanguage });
                const repository = settingsRepository;
                const mergedSettings = await repository.loadAsync(this.clashPath, onProfileLanguage);
                this.setSettingsObject({ obj: mergedSettings });
            }
        }
    };
}

module.exports = { createGlobalMixin };
