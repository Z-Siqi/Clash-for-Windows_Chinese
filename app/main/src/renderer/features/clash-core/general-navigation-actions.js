// @ts-check
"use strict";
const { readLabel } = require("./general-settings");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { parsePort, buildDashboardUrl } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "electron" | "getLanguage" | "getNetworkInterfaces" | "keys" | "platform" | "sessionFor" | "terminal" | "utilities" | "yaml">} Dependencies */

/** Owns general navigation actions for one General page. */
class GeneralNavigationActions {
    /** @param {import("./general-page-types").GeneralView} view @param {Dependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    handleTitleClick() {
        const { electron } = this.dependencies;
        electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "reload");
    }
    handleShowDNSQueryDialog() {
        this.view.$dns().catch(() => {
            /* Closing the DNS tool is an ordinary dialog cancellation. */
        });
    }
    handleShowScriptTestDialog() {
        if (!supportsScriptMode(this.view.settings.proxyCore)) return false;
        return this.view.$script({}).catch(() => {
            /* Closing the script tool is an ordinary dialog cancellation. */
        });
    }
    async handlePreviewCurrentPayload() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, yaml } = this.dependencies;
        const labels = getLanguage();
        const state = this.view.networkStateKnown
            ? `${labels.networkAppliedState()} TUN: ${this.view.currentProfilePayload.tun?.enable ? labels.networkEnabled() : labels.networkDisabled()} · TAP: ${this.view.homeState.tapActive ? labels.networkEnabled() : labels.networkDisabled()}`
            : labels.networkStateUnavailable();
        const message = [
            state,
            ...(this.view.proxyBusy ? [labels.networkApplying()] : []),
            ...this.view.networkWarnings.map((key) => readLabel(labels, key))
        ].join("\n\n");
        try {
            const [selection] = await this.view.$select({
                title: labels.networkConfiguration(),
                message,
                items: [labels.previewSubmittedConfiguration(), labels.cancel()],
                isLastDifferent: true
            });
            if (selection === 0 && current())
                await this.view.$code({ code: yaml.stringify(this.view.currentProfilePayload), readOnly: true });
        } catch (_cancelled) {
            /* Closing either read-only dialog leaves runtime configuration untouched. */
        }
    }
    async openCmdWithProxy() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, terminal, platform } = this.dependencies;
        const labels = getLanguage();
        try {
            if (platform.isMacOS() || platform.isLinux()) {
                this.view.handlePortClick();
            } else if (platform.isWindows()) {
                const [selection, checks] = await this.view.$select({
                    title: labels.openTerminalSetProxy(),
                    message: labels.selectTterminal(),
                    items: ["CMD", "Powershell", "Windows Terminal", labels.copyCommandsOnly()],
                    checkList: [{ key: labels.runAsAdmin(), value: false }]
                });
                if (!current()) return;
                if (selection === 3) this.view.handlePortClick();
                else {
                    await terminal.open(selection, Array.isArray(checks) && checks[0]?.value === true, this.view.port);
                }
            }
        } catch (_error) {
            /* Dismissal or a failed terminal launch leaves the current proxy configuration intact. */
        }
    }
    handleCopyControllerURL() {
        const { electron } = this.dependencies;
        return electron.shell.openExternal(
            buildDashboardUrl({ controllerPort: this.view.controllerPort, secret: this.view.secret })
        );
    }
    spawnLoopback() {
        const { terminal, platform } = this.dependencies;
        if (platform.isWindows()) return terminal.loopback();
    }
    async openGithubRelease() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, electron, platform } = this.dependencies;
        const labels = getLanguage();
        if (platform.isMacOS() && this.view.isSilentUpgraded) {
            const [selection] = await this.view.$select({
                title: labels.automaticUpgradeCompleted(),
                message: labels.askRestartAPP(),
                items: [labels.restart(), labels.cancel()]
            });
            if (selection === 0 && current()) await this.view.reloadElectron();
            return;
        }
        let checked;
        try {
            checked = await this.view.homeOperations.checkForUpdate();
        } catch (_error) {
            checked = false;
        }
        if (!current()) return;
        if (checked === false) {
            await this.view.$alert({ title: labels.checkForUpdate(), content: labels.updateCheckFailed() });
            return false;
        }
        const { url, version, displayVersion, log, releasePage, reactions, reactionClick } =
            this.view.homeState.newVersionInfo;
        if (!url) {
            this.view.$alert({ title: labels.nowVersionUpToDate(), content: labels.nowVersionUpToDateDescribe() });
            return;
        }
        const [selection] = await this.view.$select({
            title: `${displayVersion || version}${labels.hadBeenReleased()}`,
            message: log,
            reactions,
            reactionClick,
            items: [labels.download(), labels.copyURL(), labels.cancel()]
        });
        if (!current()) return;
        if (selection === 0) {
            await electron.shell.openExternal(releasePage);
        } else if (selection === 1) electron.clipboard.writeText(releasePage);
    }
    handleHomeDirectoryOpen() {
        const { electron } = this.dependencies;
        return electron.ipcRenderer.invoke(IPC_CHANNELS.APPLICATION_FOLDER, "home", this.view.clashPath);
    }
    async handlePortClick() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, electron, cache, keys, getNetworkInterfaces, platform, utilities } = this.dependencies;
        const labels = getLanguage();
        const customCommand = async (/** @type {string} */ fallback) => {
            if (!current()) return "";
            const cached = cache.get(keys.SYSTEM_PROXY_COMMAND);
            const result = await this.view
                .$input({
                    title: labels.copyCommand(),
                    data: [{ name: "", key: "command", placeholder: "", value: cached || fallback }],
                    hint: "",
                    confirmText: labels.copy()
                })
                .catch(() => undefined);
            if (!result || !current()) return "";
            const command = result.command;
            cache.put(keys.SYSTEM_PROXY_COMMAND, command || "");
            const interfaces = await getNetworkInterfaces();
            return (command || "")
                .replace(/%mixedPort%/g, String(this.view.port))
                .replace(
                    /%(.+?)%/g,
                    (token) => (interfaces.find((item) => item.name === token.slice(1, -1)) || {}).address || ""
                );
        };
        let command;
        if (platform.isMacOS() || platform.isLinux()) {
            command = await customCommand(
                "export https_proxy=http://127.0.0.1:%mixedPort%;export http_proxy=http://127.0.0.1:%mixedPort%;export all_proxy=socks5://127.0.0.1:%mixedPort%"
            );
        } else if (platform.isWindows()) {
            try {
                const [selection] = await this.view.$select({
                    title: labels.copyProxySettingCommands(),
                    message: labels.selectTterminal(),
                    items: ["CMD", "Powershell", labels.custom()]
                });
                if (!current()) return;
                if (selection === 0)
                    command = `set http_proxy=http://127.0.0.1:${this.view.port} & set https_proxy=http://127.0.0.1:${this.view.port}`;
                else if (selection === 1)
                    command = `$Env:http_proxy="http://127.0.0.1:${this.view.port}";$Env:https_proxy="http://127.0.0.1:${this.view.port}"`;
                else
                    command = await customCommand(
                        "export https_proxy=http://127.0.0.1:%mixedPort%;export http_proxy=http://127.0.0.1:%mixedPort%;export all_proxy=socks5://127.0.0.1:%mixedPort%"
                    );
            } catch (_error) {
                /* Dismissal leaves command empty, so nothing is copied or executed. */
            }
        }
        if (command && current()) {
            electron.clipboard.writeText(command);
            utilities.notify(`${labels.cmmandsInCopied()}!`, command, true);
        }
    }
}
module.exports = { GeneralNavigationActions };
