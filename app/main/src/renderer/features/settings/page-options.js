// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { useRouteScroll } = require("../../core/ui/use-route-scroll");

const { homeWorkflowInjection } = require("../../../shared/core/runtime/home-workflow-contract");

const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { readDownloadExceptions } = require("../../../shared/core/network/profile-download-policy");
const { normalizeCertificateExceptions } = require("../../../shared/core/network/certificate-exceptions");
const { guardSettingsMethods } = require("./proxy-operation-guards");
const { SettingsActions } = require("./settings-actions");
const { SettingsEditorWorkflow } = require("./editor-workflow");

const { visibleSettingsSections } = require("./section-catalog");
const { SettingsDirectoryWorkflow } = require("./directory-workflow");

/** @template {object} T @param {T & ThisType<import("./settings-page-contract").SettingsPageView>} options @returns {T} */
function withSettingsView(options) {
    return options;
}

/** @param {import("./settings-page-contract").SettingsOptionsDependencies} dependencies */
function createSettingsPageOptions({
    reviewCore,
    components,
    yaml,
    defaultBypass,
    defaultPac,
    getNetworkInterfaces,
    electron,
    path,
    externalEditor,
    profileDirectory,
    openApplicationLog,
    uuid,
    isMacOS,
    isWindows,
    showMessageBox,
    updateYaml,
    getWlanInterfaces,
    getLanguage
}) {
    /** @type {WeakMap<import("./settings-page-contract").SettingsPageView,SettingsActions>} */
    const actionOwners = new WeakMap();
    const actionDependencies = {
        reviewCore,
        IPC_CHANNELS,
        supportsScriptMode,
        readDownloadExceptions,
        normalizeCertificateExceptions,
        yaml,
        defaultBypass,
        defaultPac,
        getNetworkInterfaces,
        electron,
        path,
        openApplicationLog,
        uuid,
        showMessageBox,
        updateYaml,
        getWlanInterfaces,
        getLanguage
    };
    /** @param {import("./settings-page-contract").SettingsPageView} view */
    function actionsFor(view) {
        let owner = actionOwners.get(view);
        if (!owner) {
            owner = new SettingsActions(view, actionDependencies);
            actionOwners.set(view, owner);
        }
        return owner;
    }
    /** @type {WeakMap<import("./settings-page-contract").SettingsPageView,SettingsDirectoryWorkflow>} */
    const directoryOwners = new WeakMap();
    /** @type {WeakMap<import("./settings-page-contract").SettingsPageView,SettingsEditorWorkflow>} */
    const editorOwners = new WeakMap();
    /** @param {import("./settings-page-contract").SettingsPageView} view */
    function editorFor(view) {
        let owner = editorOwners.get(view);
        if (!owner) {
            owner = new SettingsEditorWorkflow(view, externalEditor);
            editorOwners.set(view, owner);
        }
        return owner;
    }
    /** @param {import("./settings-page-contract").SettingsPageView} view */
    function directoryFor(view) {
        let owner = directoryOwners.get(view);
        if (!owner) {
            owner = new SettingsDirectoryWorkflow(view, {
                client: profileDirectory,
                path,
                confirmDirectory: async (directory) => {
                    const labels = getLanguage();
                    const result = await showMessageBox({
                        type: "warning",
                        message: labels.profileDirectoryConfirm({ path: directory }),
                        buttons: [labels.no(), labels.saveAndRestart()],
                        defaultId: 0,
                        cancelId: 0
                    });
                    return result?.response === 1;
                },
                showBusy: () => showMessageBox({ type: "info", message: getLanguage().profileDirectoryBusy() }),
                showFailure: (reason) =>
                    showMessageBox({
                        type: "error",
                        message:
                            reason === "busy"
                                ? getLanguage().profileDirectoryBusy()
                                : getLanguage().profileDirectoryFailed()
                    }),
                confirmRecoveryExit: async (code) => {
                    const labels = getLanguage();
                    const result = await showMessageBox({
                        type: "error",
                        message: labels.profileDirectoryRecoveryFailed(),
                        detail: code,
                        buttons: [labels.exitApplication(), labels.cancel()],
                        defaultId: 1,
                        cancelId: 1
                    });
                    return result?.response === 0;
                },
                quit: () => electron.ipcRenderer.invoke(IPC_CHANNELS.APP, "quit")
            });
            directoryOwners.set(view, owner);
        }
        return owner;
    }
    return {
        inject: homeWorkflowInjection,
        setup: useRouteScroll,
        components,
        data() {
            return {
                scrollTop: 0,
                fontFamilyPlaceholder: isMacOS() ? "PingFang SC" : isWindows() ? "Microsoft Yahei" : "system-ui",
                isEditingExternal: false,
                profilePathDraft: ""
            };
        },
        computed: withSettingsView({
            proxyBusy() {
                return !!this.homeState.proxyBusy;
            },
            sections() {
                const labels = getLanguage();
                return visibleSettingsSections(this).map((section) => labels[section.label]());
            },
            detectedInterfaceName() {
                return this.$store.state.app.detectedInterfaceName;
            },
            pacRuntimePort() {
                return this.$store.state.app.innerServerPort;
            },
            confData() {
                return this.$store.state.app.confData;
            },
            scriptModeVisible() {
                return supportsScriptMode(this.$store.state.app.settings.proxyCore);
            },
            clashAxiosClient() {
                return this.$store.getters.clashAxiosClient;
            },
            secret() {
                return this.$store.getters.secret;
            }
        }),
        watch: {
            "sts.profilePath": {
                immediate: true,
                /** @this {import("./settings-page-contract").SettingsPageView} @param {string|undefined} value */
                handler(value) {
                    this.profilePathDraft = value || "";
                }
            }
        },
        methods: guardSettingsMethods(
            withSettingsView({
                /** @param {Record<string,unknown>} value */
                setConfData(value) {
                    this.$store.commit("SET_CONF_DATA", value);
                },
                getParserLogPath() {
                    return this.$store.dispatch("getParserLogPath");
                },
                getScriptLogPath() {
                    return this.$store.dispatch("getScriptLogPath");
                },
                /** @param {Parameters<SettingsActions["handleProxyCoreChange"]>} args */
                handleProxyCoreChange(...args) {
                    return actionsFor(this).handleProxyCoreChange(...args);
                },
                /** @param {Parameters<SettingsActions["refreshCore"]>} args */
                refreshCore(...args) {
                    return actionsFor(this).refreshCore(...args);
                },
                /** @param {number} index */
                handleNavigateToGroup(index) {
                    this.$nextTick(() => {
                        const scrollContainer = /** @type {HTMLElement|undefined} */ (
                            this.$refs["mixin-scroll-content"]
                        );
                        const section = /** @type {HTMLElement|undefined} */ (scrollContainer?.children[index]);
                        if (section) scrollContainer.scrollTop = section.offsetTop - 110;
                    });
                },
                cancelExternalEdit() {
                    editorFor(this).cancel();
                },
                /** @param {string} settingName @param {string} [fallback] @param {import("./editor-workflow").EditorLanguage} [language] @param {(text:string)=>unknown} [validate] */
                async edit(settingName, fallback = "", language = "yaml", validate) {
                    return editorFor(this).edit(settingName, fallback, language, validate);
                },
                /** @param {Parameters<SettingsActions["handleEditBypass"]>} args */
                handleEditBypass(...args) {
                    return actionsFor(this).handleEditBypass(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditPACContent"]>} args */
                handleEditPACContent(...args) {
                    return actionsFor(this).handleEditPACContent(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditMixinYAML"]>} args */
                handleEditMixinYAML(...args) {
                    return actionsFor(this).handleEditMixinYAML(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditMixinJS"]>} args */
                handleEditMixinJS(...args) {
                    return actionsFor(this).handleEditMixinJS(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditUnsafeURLs"]>} args */
                handleEditUnsafeURLs(...args) {
                    return actionsFor(this).handleEditUnsafeURLs(...args);
                },
                /** @param {Parameters<SettingsActions["editSecuritySetting"]>} args */
                editSecuritySetting(...args) {
                    return actionsFor(this).editSecuritySetting(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditUnsafeOrigins"]>} args */
                handleEditUnsafeOrigins(...args) {
                    return actionsFor(this).handleEditUnsafeOrigins(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditDownloadExceptions"]>} args */
                handleEditDownloadExceptions(...args) {
                    return actionsFor(this).handleEditDownloadExceptions(...args);
                },
                /** @param {Parameters<SettingsActions["handleRemoteProfileParsersChange"]>} args */
                handleRemoteProfileParsersChange(...args) {
                    return actionsFor(this).handleRemoteProfileParsersChange(...args);
                },
                /** @param {Parameters<SettingsActions["handleHttpExternalLinksChange"]>} args */
                handleHttpExternalLinksChange(...args) {
                    return actionsFor(this).handleHttpExternalLinksChange(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditHeaders"]>} args */
                handleEditHeaders(...args) {
                    return actionsFor(this).handleEditHeaders(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditChildProcess"]>} args */
                handleEditChildProcess(...args) {
                    return actionsFor(this).handleEditChildProcess(...args);
                },
                /** @param {Parameters<SettingsActions["handleSelectInterface"]>} args */
                handleSelectInterface(...args) {
                    return actionsFor(this).handleSelectInterface(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditActionScripts"]>} args */
                handleEditActionScripts(...args) {
                    return actionsFor(this).handleEditActionScripts(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditSSIDStrategy"]>} args */
                handleEditSSIDStrategy(...args) {
                    return actionsFor(this).handleEditSSIDStrategy(...args);
                },
                /** @param {Parameters<SettingsActions["handleFetchCurrentSSID"]>} args */
                handleFetchCurrentSSID(...args) {
                    return actionsFor(this).handleFetchCurrentSSID(...args);
                },
                /** @param {Parameters<SettingsActions["handleOpenActionScriptsConsoleFile"]>} args */
                handleOpenActionScriptsConsoleFile(...args) {
                    return actionsFor(this).handleOpenActionScriptsConsoleFile(...args);
                },
                /** @param {Parameters<SettingsActions["handleEditProfileParsers"]>} args */
                handleEditProfileParsers(...args) {
                    return actionsFor(this).handleEditProfileParsers(...args);
                },
                /** @param {Parameters<SettingsActions["handleOpenConsoleFile"]>} args */
                handleOpenConsoleFile(...args) {
                    return actionsFor(this).handleOpenConsoleFile(...args);
                },
                /** @param {Parameters<SettingsActions["handleChooseDefaultIcon"]>} args */
                handleChooseDefaultIcon(...args) {
                    return actionsFor(this).handleChooseDefaultIcon(...args);
                },
                /** @param {Parameters<SettingsActions["handleChooseSystemProxytOnIcon"]>} args */
                handleChooseSystemProxytOnIcon(...args) {
                    return actionsFor(this).handleChooseSystemProxytOnIcon(...args);
                },
                /** @param {Parameters<SettingsActions["handleChooseProfilePath"]>} args */
                handleChooseProfilePath(...args) {
                    return actionsFor(this).handleChooseProfilePath(...args);
                },
                /** @param {Parameters<SettingsActions["handleSaveProfilePath"]>} args */
                handleSaveProfilePath(...args) {
                    return actionsFor(this).handleSaveProfilePath(...args);
                },
                /** @param {string} directory @param {boolean} [reset] @param {boolean} [confirmed] */
                restartWithProfileDirectory(directory, reset = false, confirmed = false) {
                    return directoryFor(this).restart(directory, reset, confirmed);
                },
                /** @param {Parameters<SettingsActions["handleSelectTrayScriptPath"]>} args */
                handleSelectTrayScriptPath(...args) {
                    return actionsFor(this).handleSelectTrayScriptPath(...args);
                },
                /** @param {Parameters<SettingsActions["handleTrayScriptManualRun"]>} args */
                handleTrayScriptManualRun(...args) {
                    return actionsFor(this).handleTrayScriptManualRun(...args);
                },
                /** @param {Parameters<SettingsActions["chooseFileOrPath"]>} args */
                chooseFileOrPath(...args) {
                    return actionsFor(this).chooseFileOrPath(...args);
                },
                /** @param {Parameters<SettingsActions["handleReset"]>} args */
                handleReset(...args) {
                    return actionsFor(this).handleReset(...args);
                },
                /** @param {Parameters<SettingsActions["handleOpenGUILog"]>} args */
                handleOpenGUILog(...args) {
                    return actionsFor(this).handleOpenGUILog(...args);
                },
                /** @param {Parameters<SettingsActions["handleOpenGUIDataFolder"]>} args */
                handleOpenGUIDataFolder(...args) {
                    return actionsFor(this).handleOpenGUIDataFolder(...args);
                },
                /** @param {Parameters<SettingsActions["handleQuit"]>} args */
                handleQuit(...args) {
                    return actionsFor(this).handleQuit(...args);
                },
                /** @param {Parameters<SettingsActions["handlerClearFakeIPCache"]>} args */
                handlerClearFakeIPCache(...args) {
                    return actionsFor(this).handlerClearFakeIPCache(...args);
                },
                /** @param {Parameters<SettingsActions["handleGenerateUUIDSecret"]>} args */
                handleGenerateUUIDSecret(...args) {
                    return actionsFor(this).handleGenerateUUIDSecret(...args);
                }
            })
        ),
        /** @param {unknown} _route @param {unknown} _previousRoute @param {(callback:(view:import("./settings-page-contract").SettingsPageView)=>void)=>void} next */
        beforeRouteEnter(_route, _previousRoute, next) {
            next((view) => {
                directoryOwners.get(view)?.resume();
                editorOwners.get(view)?.resume();
            });
        },
        /** @this {import("./settings-page-contract").SettingsPageView} @param {unknown} _route @param {unknown} _previousRoute @param {()=>void} next */
        beforeRouteLeave(_route, _previousRoute, next) {
            directoryOwners.get(this)?.retire();
            editorOwners.get(this)?.retire();
            next();
        },
        /** @this {import("./settings-page-contract").SettingsPageView} */
        beforeUnmount() {
            directoryOwners.get(this)?.retire();
            editorOwners.get(this)?.retire();
        }
    };
}

module.exports = { createSettingsPageOptions };
