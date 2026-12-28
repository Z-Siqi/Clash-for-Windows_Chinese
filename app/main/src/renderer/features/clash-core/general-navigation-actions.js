// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { parsePort, buildDashboardUrl, readLabel } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "electron" | "getLanguage" | "getNetworkInterfaces" | "keys" | "openHome" | "platform" | "sessionFor" | "terminal" | "utilities" | "yaml">} Dependencies */

/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/** @param {Dependencies} dependencies */
function createGeneralNavigationMethods({
    cache,
    electron,
    getLanguage,
    getNetworkInterfaces,
    keys,
    openHome,
    platform,
    sessionFor,
    terminal,
    utilities,
    yaml
}) {
    return {
        /** @this {GeneralView} */
        handleTitleClick() {
            electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "reload");
        },
        /** @this {GeneralView} */
        handleShowDNSQueryDialog() {
            this.$dns().catch(() => {
                /* Closing the DNS tool is an ordinary dialog cancellation. */
            });
        },
        /** @this {GeneralView} */
        handleShowScriptTestDialog() {
            if (!supportsScriptMode(this.settings.proxyCore)) return false;
            return this.$script({}).catch(() => {
                /* Closing the script tool is an ordinary dialog cancellation. */
            });
        },
        /** @this {GeneralView} */
        async handlePreviewCurrentPayload() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            const state = this.networkStateKnown
                ? [
                      `${labels.networkAppliedState()} TUN: ${this.currentProfilePayload.tun?.enable ? labels.networkEnabled() : labels.networkDisabled()}`,
                      this.tunReportLabel,
                      this.homeState.tapActive ? labels.networkTapTracked() : labels.networkTapUntracked()
                  ].join("\n")
                : labels.networkStateUnavailable();
            const message = [
                state,
                ...(this.proxyBusy ? [labels.networkApplying()] : []),
                ...this.networkWarnings.map((key) => readLabel(labels, key))
            ].join("\n\n");
            try {
                const [selection] = await this.$select({
                    title: labels.networkConfiguration(),
                    message,
                    items: [labels.previewSubmittedConfiguration(), labels.cancel()],
                    isLastDifferent: true
                });
                if (selection === 0 && current())
                    await this.$code({ code: yaml.stringify(this.currentProfilePayload), readOnly: true });
            } catch (_cancelled) {
                /* Closing either read-only dialog leaves runtime configuration untouched. */
            }
        },
        /** @this {GeneralView} */
        async openCmdWithProxy() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            try {
                if (platform.isMacOS() || platform.isLinux()) {
                    this.copyProxyCommands();
                } else if (platform.isWindows()) {
                    const [selection, checks] = await this.$select({
                        title: labels.openTerminalSetProxy(),
                        message: labels.selectTterminal(),
                        items: ["CMD", "Powershell", "Windows Terminal", labels.copyCommandsOnly()],
                        checkList: [{ key: labels.runAsAdmin(), value: false }]
                    });
                    if (!current()) return;
                    if (selection === 3) this.copyProxyCommands();
                    else {
                        await terminal.open(selection, Array.isArray(checks) && checks[0]?.value === true, this.port);
                    }
                }
            } catch (_error) {
                /* Dismissal or a failed terminal launch leaves the current proxy configuration intact. */
            }
        },
        /** @this {GeneralView} */
        async openExternalDashboard() {
            const session = sessionFor(this);
            if (session.openingDashboard) return false;
            const current = session.capture();
            if (!current()) return false;
            const labels = getLanguage();
            const controllerPort = parsePort(this.controllerPort);
            session.openingDashboard = true;
            try {
                if (controllerPort === null) {
                    await this.$alert({ title: labels.openDashboard(), content: labels.dashboardPortUnavailable() });
                    return false;
                }
                const url = buildDashboardUrl({ controllerPort });
                const { response } = await utilities.showMessageBox({
                    type: "warning",
                    buttons: [labels.cancel(), labels.openDashboard()],
                    defaultId: 0,
                    cancelId: 0,
                    message: labels.confirmDashboard({ url }),
                    detail: labels.dashboardPrivacy({ address: `http://127.0.0.1:${controllerPort}` })
                });
                if (response !== 1 || !current() || parsePort(this.controllerPort) !== controllerPort) return false;
                try {
                    await electron.shell.openExternal(url);
                    return true;
                } catch {
                    if (current())
                        await this.$alert({ title: labels.openDashboard(), content: labels.dashboardLaunchFailed() });
                    return false;
                }
            } catch {
                // A closed or failed dialog grants no permission to launch a browser.
                return false;
            } finally {
                session.openingDashboard = false;
            }
        },
        /** @this {GeneralView} */
        spawnLoopback() {
            if (platform.isWindows()) return terminal.loopback();
        },
        /** @this {GeneralView} */
        async openGithubRelease() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            if (platform.isMacOS() && this.isSilentUpgraded) {
                const [selection] = await this.$select({
                    title: labels.automaticUpgradeCompleted(),
                    message: labels.askRestartAPP(),
                    items: [labels.restart(), labels.cancel()]
                });
                if (selection === 0 && current()) await this.reloadElectron();
                return;
            }
            let checked;
            try {
                checked = await this.homeOperations.checkForUpdate();
            } catch (_error) {
                checked = false;
            }
            if (!current()) return;
            if (checked === false) {
                await this.$alert({ title: labels.checkForUpdate(), content: labels.updateCheckFailed() });
                return false;
            }
            const { url, version, displayVersion, log, releasePage, reactions, reactionClick } =
                this.homeState.newVersionInfo;
            if (!url) {
                this.$alert({ title: labels.nowVersionUpToDate(), content: labels.nowVersionUpToDateDescribe() });
                return;
            }
            const [selection] = await this.$select({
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
        },
        /** @this {GeneralView} */
        async handleHomeDirectoryOpen() {
            const current = sessionFor(this).capture();
            if (!current()) return;
            try {
                // shell.openPath resolves to an empty string only on success.
                const result = await openHome(this.clashPath);
                if (result === "") return;
            } catch {
                // A rejected request can contain the full path. Use the same local feedback.
            }
            if (!current()) return;
            const labels = getLanguage();
            await this.$alert({ title: labels.homeDirectory(), content: labels.homeDirectoryOpenFailed() });
        },
        /** @this {GeneralView} */
        async copyProxyCommands() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            const customCommand = async (/** @type {string} */ fallback) => {
                if (!current()) return "";
                const cached = cache.get(keys.SYSTEM_PROXY_COMMAND);
                const result = await this.$input({
                    title: labels.copyCommand(),
                    data: [{ name: "", key: "command", placeholder: "", value: cached || fallback }],
                    hint: "",
                    confirmText: labels.copy()
                }).catch(() => undefined);
                if (!result || !current()) return "";
                const command = result.command;
                cache.put(keys.SYSTEM_PROXY_COMMAND, command || "");
                const interfaces = await getNetworkInterfaces();
                return (command || "")
                    .replace(/%mixedPort%/g, String(this.port))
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
                    const [selection] = await this.$select({
                        title: labels.copyProxySettingCommands(),
                        message: labels.selectTterminal(),
                        items: ["CMD", "Powershell", labels.custom()]
                    });
                    if (!current()) return;
                    if (selection === 0)
                        command = `set http_proxy=http://127.0.0.1:${this.port} & set https_proxy=http://127.0.0.1:${this.port}`;
                    else if (selection === 1)
                        command = `$Env:http_proxy="http://127.0.0.1:${this.port}";$Env:https_proxy="http://127.0.0.1:${this.port}"`;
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
    };
}

module.exports = { createGeneralNavigationMethods };
