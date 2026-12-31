// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {ReturnType<typeof import("../../../shared/core/i18n/language").createTranslator>} Labels */
/**
 * @typedef {{
 *     settings: Record<string, unknown>;
 *     homeState: { proxyBusy?: boolean; mode?: string };
 *     clashPath: string;
 *     profilePathDraft: string;
 *     $refs: { profilePathInput?: { handleBlur?: () => void } };
 *     $select: (options: Record<string, unknown>) => Promise<number[]>;
 *     $alert: (options: Record<string, unknown>) => Promise<unknown>;
 *     edit: (
 *         name: string,
 *         fallback?: string,
 *         language?: import("./editor-workflow").EditorLanguage,
 *         validate?: (text: string) => unknown,
 *     ) => Promise<boolean>;
 *     patchSettings: (request: { obj: Record<string, unknown> }) => Promise<unknown>;
 *     reloadElectron: () => Promise<unknown>;
 *     homeOperations: {
 *         switchMode: (mode: string) => Promise<unknown>;
 *         handlerRestartClash: () => Promise<unknown>;
 *         runProxyOperation: (name: string, action: () => Promise<unknown>) => Promise<unknown>;
 *         quit: () => unknown;
 *     };
 *     clashApi: {
 *         flushFakeIpCache: (
 *             options: object,
 *         ) => Promise<{ status: number; data?: { message?: string } }>;
 *     };
 *     restartWithProfileDirectory: (
 *         directory: string,
 *         reset?: boolean,
 *         confirmed?: boolean,
 *     ) => Promise<unknown>;
 * }} SettingsActionsView
 */
/**
 * @typedef {{
 *     supportsScriptMode: (core: string) => boolean;
 *     reviewCore?: (core:"clash"|"mihomo")=>Promise<string[]>;
 *     readDownloadExceptions: (options: {
 *         yaml: { parse: (text: string) => unknown };
 *         text: string;
 *     }) => unknown;
 *     normalizeCertificateExceptions: (entries: unknown[], strict: boolean) => unknown[];
 *     yaml: { parse: (text: string) => unknown; stringify: (value: unknown) => string };
 *     defaultBypass: unknown;
 *     defaultPac: string;
 *     getNetworkInterfaces: () => Promise<{ name: string }[]>;
 *     getWlanInterfaces: () => Promise<Record<string, string>[]>;
 *     electron: {
 *         ipcRenderer: Pick<
 *             import("../../../shared/core/ipc/contracts").RendererIpc,
 *             "send" | "invoke"
 *         >;
 *         clipboard: { writeText: (text: string) => void };
 *     };
 *     path: { join: (...parts: string[]) => string };
 *     openApplicationLog: (name: string) => Promise<unknown>;
 *     uuid: { v4: () => string };
 *     showMessageBox: (options: Record<string, unknown>) => Promise<{ response: number }>;
 *     updateYaml: (file: string, key: "secret", value: unknown) => Promise<unknown>;
 *     getLanguage: () => Labels;
 * }} SettingsActionsDependencies
 */

/** Owns settings operations invoked by the page. */
class SettingsActions {
    /** @param {SettingsActionsView} view @param {SettingsActionsDependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    /** @param {number} index */
    async handleProxyCoreChange(index) {
        const { supportsScriptMode, electron } = this.dependencies;
        const nextCore = index === 1 ? "mihomo" : "clash";
        if (this.view.settings.proxyCore === nextCore) return;
        const change = async () => {
            const notes = await this.dependencies.reviewCore?.(nextCore);
            if (notes?.length) {
                const labels = this.dependencies.getLanguage();
                try {
                    const [choice] = await this.view.$select({
                        title: labels.coreReviewTitle({ core: nextCore === "mihomo" ? "Mihomo" : "Clash" }),
                        message: notes.join("\n\n"),
                        bounded: true,
                        items: [labels.cancel(), labels.continueAction()]
                    });
                    if (choice !== 1) return false;
                } catch {
                    return false;
                }
            }
            if (!supportsScriptMode(nextCore) && this.view.homeState.mode === "script") {
                if ((await this.view.homeOperations.switchMode("rule")) === false) return false;
            }
            // This write belongs to the acquired core operation, bypassing
            // only the UI settings guard; preserve all other current values.
            await this.view.patchSettings({ obj: { proxyCore: nextCore } });
            electron.ipcRenderer.send(IPC_CHANNELS.CORE_TYPE_CHANGED, nextCore);
            await this.view.homeOperations.handlerRestartClash();
            return true;
        };
        return this.view.homeOperations.runProxyOperation("core", change);
    }
    async refreshCore() {
        await this.view.homeOperations.handlerRestartClash();
    }
    async handleEditBypass() {
        const { yaml, defaultBypass } = this.dependencies;
        await this.view.edit("bypassText", yaml.stringify({ bypass: defaultBypass }));
    }
    async handleEditPACContent() {
        const { defaultPac } = this.dependencies;
        await this.view.edit("pacContentText", defaultPac, "javascript");
    }
    async handleEditMixinYAML() {
        await this.view.edit("mixinText", "mixin: # object\n");
    }
    async handleEditMixinJS() {
        const template =
            "module.exports.parse = ({ content, name, url }, { yaml, axios, notify }) => {\n  return content\n}";
        await this.view.edit("mixinCode", template, "javascript");
    }
    async handleEditUnsafeURLs() {
        await this.view.edit("unsafeURLsText", "urls: # array\n");
    }
    /** @param {string} name @param {string} template @param {(text:string)=>unknown} validate */
    async editSecuritySetting(name, template, validate) {
        const { showMessageBox, getLanguage } = this.dependencies;
        return this.view.edit(name, template, "yaml", async (code) => {
            try {
                validate(code);
            } catch (error) {
                await showMessageBox({
                    type: "error",
                    message: getLanguage().invalidSecuritySetting(),
                    detail: error instanceof Error ? error.message : String(error)
                });
                throw error;
            }
        });
    }
    async handleEditUnsafeOrigins() {
        const { yaml, normalizeCertificateExceptions } = this.dependencies;
        return this.editSecuritySetting(
            "unsafeURLOriginsText",
            "origins: []\n# origins:\n#   - https://trusted.example:8443\n",
            (code) => {
                let document;
                try {
                    document = yaml.parse(code);
                } catch {
                    throw new Error("Invalid origins YAML");
                }
                if (document == null) return;
                const entries = "origins" in Object(document) ? (Reflect.get(Object(document), "origins") ?? []) : [];
                if (
                    !document ||
                    typeof document !== "object" ||
                    Array.isArray(document) ||
                    Object.keys(document).some((key) => key !== "origins") ||
                    !Array.isArray(entries) ||
                    normalizeCertificateExceptions(entries, true).length !== entries.length
                ) {
                    throw new Error(
                        "Use origins: [] with at most 128 exact HTTPS origins; paths, queries, credentials and wildcards are not allowed"
                    );
                }
            }
        );
    }
    async handleEditDownloadExceptions() {
        const { readDownloadExceptions, yaml } = this.dependencies;
        const template =
            "exceptions: []\n# exceptions:\n#   - url: https://trusted.example/profile.yaml\n#     maxSizeMiB: 64\n#     timeoutSeconds: 180\n#     processingTimeoutSeconds: 600\n";
        return this.editSecuritySetting("profileDownloadExceptionsText", template, (text) =>
            readDownloadExceptions({ yaml, text })
        );
    }
    /** @param {boolean} enabled */
    async handleRemoteProfileParsersChange(enabled) {
        const { getLanguage, showMessageBox } = this.dependencies;
        if (enabled === (this.view.settings.allowRemoteProfileParsers === true)) return;
        if (enabled) {
            const labels = getLanguage();
            const result = await showMessageBox({
                type: "warning",
                message: labels.confirmRemoteProfileParsers(),
                buttons: [labels.no(), labels.yes()],
                defaultId: 0,
                cancelId: 0
            });
            if (result.response !== 1) return;
        }
        this.view.settings.allowRemoteProfileParsers = enabled === true;
    }
    /** @param {boolean} enabled */
    async handleHttpExternalLinksChange(enabled) {
        const { getLanguage, showMessageBox } = this.dependencies;
        if (enabled === (this.view.settings.allowHttpExternalLinks === true)) return;
        if (enabled) {
            const labels = getLanguage();
            const result = await showMessageBox({
                type: "warning",
                message: labels.confirmHttpExternalLinks(),
                buttons: [labels.no(), labels.yes()],
                defaultId: 0,
                cancelId: 0
            });
            if (result.response !== 1) return;
        }
        this.view.settings.allowHttpExternalLinks = enabled === true;
    }
    async handleEditHeaders() {
        await this.view.edit("headersText", "headers: # object\n");
    }
    async handleEditChildProcess() {
        if (await this.view.edit("childProcessText", "processes: # array\n")) await this.refreshCore();
    }
    async handleSelectInterface() {
        const { getLanguage, getNetworkInterfaces } = this.dependencies;
        const labels = getLanguage();
        try {
            const interfaces = (await getNetworkInterfaces()).map((networkInterface) => networkInterface.name);
            const [selectedIndex] = await this.view.$select({
                title: labels.chooseOutboundInterface(),
                message: labels.chooseOutboundInterfaceDescribe(),
                items: [...interfaces, labels.reset()],
                isLastDifferent: true
            });
            this.view.settings.interfaceName = selectedIndex === interfaces.length ? "" : interfaces[selectedIndex];
        } catch (_error) {
            /* Closing interface selection preserves the current interface. */
        }
    }
    async handleEditActionScripts() {
        const { yaml } = this.dependencies;
        await this.view.edit("scriptsText", yaml.stringify({ scripts: { proxy: {}, profile: {} } }));
    }
    async handleEditSSIDStrategy() {
        await this.view.edit("ssidStrategyText", "strategy: # object\n");
    }
    async handleFetchCurrentSSID() {
        const { getLanguage, getWlanInterfaces, showMessageBox, electron } = this.dependencies;
        const labels = getLanguage();
        let ssids;
        try {
            ssids = (await getWlanInterfaces()).map((networkInterface) => networkInterface.SSID).filter(Boolean);
        } catch (_error) {
            await showMessageBox({ type: "error", message: labels.failed() });
            return false;
        }
        try {
            const [selectedIndex] = await this.view.$select({
                title: labels.currentSSID(),
                message: labels.currentSSIDDescribe(),
                items: [...ssids, labels.cancel()]
            });
            if (ssids[selectedIndex]) electron.clipboard.writeText(ssids[selectedIndex]);
        } catch (_cancelled) {
            /* Closing the SSID chooser does not copy or modify settings. */
        }
    }
    async handleOpenActionScriptsConsoleFile() {
        const { openApplicationLog } = this.dependencies;
        await openApplicationLog("script");
    }
    async handleEditProfileParsers() {
        await this.view.edit("profileParsersText", "parsers: # array\n");
    }
    async handleOpenConsoleFile() {
        const { openApplicationLog } = this.dependencies;
        await openApplicationLog("parser");
    }
    async handleChooseDefaultIcon() {
        const selectedPath = await this.chooseFileOrPath();
        if (selectedPath) this.view.settings.iconDefault = selectedPath;
    }
    async handleChooseSystemProxytOnIcon() {
        const selectedPath = await this.chooseFileOrPath();
        if (selectedPath) this.view.settings.iconSystemProxy = selectedPath;
    }
    async handleChooseProfilePath() {
        const selectedPath = await this.chooseFileOrPath(false);
        if (selectedPath && !this.view.homeState.proxyBusy) this.view.profilePathDraft = selectedPath;
    }
    async handleSaveProfilePath() {
        this.view.$refs.profilePathInput?.handleBlur?.();
        return this.view.restartWithProfileDirectory(this.view.profilePathDraft);
    }
    async handleSelectTrayScriptPath() {
        const selectedPath = await this.chooseFileOrPath();
        if (selectedPath) this.view.settings.trayScriptPath = selectedPath;
    }
    handleTrayScriptManualRun() {
        this.view.settings.trayScriptManualRunTime = Date.now();
    }
    async chooseFileOrPath(chooseFile = true) {
        const { electron, getLanguage } = this.dependencies;
        const selectedPaths = await electron.ipcRenderer.invoke(IPC_CHANNELS.DIALOG, "showOpenDialogSync", {
            title: chooseFile ? getLanguage().openFile() : getLanguage().openFolder(),
            buttonLabel: getLanguage().open(),
            properties: [chooseFile ? "openFile" : "openDirectory"]
        });
        return Array.isArray(selectedPaths) && typeof selectedPaths[0] === "string" ? selectedPaths[0] : undefined;
    }
    async handleReset() {
        const { getLanguage } = this.dependencies;
        const labels = getLanguage();
        try {
            await this.view.$alert({
                title: labels.warning(),
                content: `${labels.askResetAllSettings()}\n${labels.settingsResetRestart()}`,
                isShowErrorBtn: true
            });
            if (this.view.homeState.proxyBusy) return false;
            return this.view.restartWithProfileDirectory("", true, true);
        } catch (_error) {
            /* Dismissing reset confirmation leaves saved settings intact. */
        }
    }
    handleOpenGUILog() {
        const { openApplicationLog } = this.dependencies;
        return openApplicationLog("gui");
    }
    async handleOpenGUIDataFolder() {
        const { electron } = this.dependencies;
        await electron.ipcRenderer.invoke(IPC_CHANNELS.APPLICATION_FOLDER, "gui");
    }
    async handleQuit(cleanupDone = false) {
        const { getLanguage, showMessageBox, electron } = this.dependencies;
        const labels = getLanguage();
        const result = await showMessageBox({
            type: "warning",
            message: labels.askQuit(),
            buttons: [labels.no(), labels.yes()]
        });
        if (result.response !== 1) return;
        if (cleanupDone) electron.ipcRenderer.send(IPC_CHANNELS.CLEANUP_DONE);
        else this.view.homeOperations.quit();
    }
    async handlerClearFakeIPCache() {
        const { showMessageBox, getLanguage } = this.dependencies;
        const response = await this.view.clashApi.flushFakeIpCache({ validateStatus: () => true });
        const message = response.data?.message || "";
        await showMessageBox({
            message:
                response.status === 204
                    ? getLanguage().fakeIPCacheCleared()
                    : getLanguage().fakeIPCacheClearFailed({ reason: message })
        });
    }
    async handleGenerateUUIDSecret() {
        const { getLanguage, showMessageBox, uuid, updateYaml, path } = this.dependencies;
        const labels = getLanguage();
        const result = await showMessageBox({
            type: "warning",
            message: labels.askSetConfig(),
            buttons: [labels.no(), labels.yes()]
        });
        if (result.response !== 1) return;
        if (this.view.homeState.proxyBusy) return false;
        const save = async () => {
            const secret = uuid.v4();
            await updateYaml(path.join(this.view.clashPath, "config.yaml"), "secret", secret);
            await this.view.reloadElectron();
        };
        return this.view.homeOperations.runProxyOperation("core", save);
    }
}

module.exports = { SettingsActions };
