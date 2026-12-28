// @ts-check
"use strict";

const { MixedPortRecoveryController } = require("./mixed-port-recovery-controller");
const { parsePort } = require("../../../shared/core/network/tcp-port");
const { saveManualMixedPort } = require("../../../shared/core/network/manual-mixed-port");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {import("./mixed-port-recovery-controller").PortApi} PortApi */
/** @typedef {{[key: string]: unknown, "mixed-port"?: number}} PortConfiguration */
/** @typedef {Pick<import("../../../shared/core/i18n/language").TranslationClient,"changeMixedPort" | "mixedPortUnavailable" | "mixedPortRecoveryDescribe" | "newPort" | "randomMixedPort" | "cancel" | "invalidPort" | "mixedPortRollbackFailed" | "mixedPortSaveFailed" | "portUnavailable" | "mixedPortCheckUnknown" | "mixedPortCheckFailed" | "noAvailablePort" | "mixedPortUnsaved" | "mixedPortUnconfirmed" | "mixedPortFilesUnconfirmed" | "mixedPortVerifyFailed" | "ok" | "port">} PortLabels */
/** @typedef {{type: "warning" | "error" | "question" | "info" | "none", title?: string, message: string, detail?: string, buttons: string[], defaultId?: number, cancelId?: number}} PortMessage */
/** @typedef {{title: string, data: Array<{name: string, key: string, placeholder: number, value: string, validate: (value: unknown) => string}>, hint: string}} PortInput */
/**
 * @typedef {object} HomePortHost
 * @property {boolean} proxyBusy
 * @property {string | number | symbol} clashStatus
 * @property {number} clashMixedPort
 * @property {number} mixedPort
 * @property {{pid?:number}|null} tun2socks
 * @property {(port:number)=>Promise<void>} rebindActiveTap
 * @property {number} [coreRunRevision]
 * @property {boolean} [stopping]
 * @property {boolean} isResolvingMixedPortConflict
 * @property {string} clashPath
 * @property {PortApi} clashApi
 * @property {PortConfiguration} confData
 * @property {{randomMixedPort?: boolean}} settings
 * @property {(payload: {obj: {randomMixedPort: boolean}}) => Promise<unknown>} patchSettings
 * @property {(dialog: PortInput) => Promise<{port: unknown}>} $input
 * @property {(payload: {data: PortConfiguration}) => void} setConfData
 * @property {() => Promise<unknown>} resolveMixedPortConflict
 */
/**
 * @typedef {object} HomePortDependencies
 * @property {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">}} electron
 * @property {{join: (...parts: string[]) => string}} path
 * @property {(file: string, key: "mixed-port", port: number,expectedMixedPort?: number | "missing") => Promise<unknown>} updateYaml
 * @property {(message: PortMessage) => Promise<{response: number} | undefined>} showMessageBox
 * @property {() => PortLabels} getLanguage
 * @property {(port: number) => Promise<boolean | null>} checkMixedPort
 * @property {(home:string) => Promise<unknown>} readMixedPort
 * @property {() => Promise<number>} getPort
 * @property {(milliseconds: number) => Promise<unknown>} sleep
 * @property {(title: string, body: string, options: {silent: boolean}) => unknown} notify
 * @property {string | number | symbol} connectedStatus
 */

/** @param {HomePortHost} home @param {HomePortDependencies} dependencies */
function createHomePortRecovery(home, dependencies) {
    const {
        electron,
        path,
        updateYaml,
        showMessageBox,
        getLanguage,
        checkMixedPort,
        getPort,
        sleep,
        notify,
        connectedStatus
    } = dependencies;
    return new MixedPortRecoveryController({
        state: {
            read: () => ({
                busy: home.proxyBusy || home.stopping === true,
                connected: home.clashStatus === connectedStatus,
                mixedPort: home.clashMixedPort,
                generation: home.coreRunRevision || 0
            }),
            busy: (value) => {
                home.isResolvingMixedPortConflict = value;
            },
            actual: (port) => {
                home.clashMixedPort = port;
            },
            async commit(port, manual) {
                home.setConfData({ data: { ...home.confData, "mixed-port": port } });
                home.clashMixedPort = port;
                if (home.tun2socks) await home.rebindActiveTap(port);
            }
        },
        core: { api: () => home.clashApi, available: checkMixedPort, random: getPort },
        actions: { recover: () => home.resolveMixedPortConflict() },
        persistence: {
            async read() {
                const port = await dependencies.readMixedPort(home.clashPath);
                return typeof port === "number" ? parsePort(port) : null;
            },
            async save(port, manual) {
                const directory = home.clashPath,
                    file = path.join(directory, "config.yaml");
                if (!manual) return updateYaml(file, "mixed-port", port);
                await saveManualMixedPort({
                    port,
                    write: (value, expected) => updateYaml(file, "mixed-port", value, expected),
                    read: () => dependencies.readMixedPort(directory),
                    fix: () => home.patchSettings({ obj: { randomMixedPort: false } })
                });
            }
        },
        time: { sleep },
        view: {
            show: () => electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONTROL, "show"),
            async choose() {
                const labels = getLanguage();
                const result = await showMessageBox({
                    type: "warning",
                    title: labels.changeMixedPort(),
                    message: labels.mixedPortUnavailable(),
                    detail: labels.mixedPortRecoveryDescribe(),
                    buttons: [labels.newPort(), labels.randomMixedPort(), labels.cancel()],
                    defaultId: 1,
                    cancelId: 2
                });
                return result?.response === 0 ? "manual" : result?.response === 1 ? "random" : "cancel";
            },
            async manual() {
                const labels = getLanguage();
                const result = await home
                    .$input({
                        title: labels.changeMixedPort(),
                        data: [
                            {
                                name: labels.newPort(),
                                key: "port",
                                placeholder: home.mixedPort || 7890,
                                value: "",
                                validate: (value) => (parsePort(value) !== null ? "" : labels.invalidPort())
                            }
                        ],
                        hint: labels.mixedPortRecoveryDescribe()
                    })
                    .catch(() => null);
                return result ? parsePort(result.port) : null;
            },
            failure(reason) {
                const labels = getLanguage();
                const message = {
                    check: labels.mixedPortCheckFailed,
                    unknown: labels.mixedPortCheckUnknown,
                    rollback: labels.mixedPortRollbackFailed,
                    persist: labels.mixedPortSaveFailed,
                    random: labels.noAvailablePort,
                    unavailable: labels.portUnavailable,
                    verify: labels.mixedPortVerifyFailed,
                    unsaved: labels.mixedPortUnsaved,
                    unconfirmed: labels.mixedPortUnconfirmed,
                    files: labels.mixedPortFilesUnconfirmed
                }[reason];
                return showMessageBox({
                    type: "error",
                    title: labels.changeMixedPort(),
                    message: message({ port: home.clashMixedPort }),
                    buttons: [labels.ok()]
                });
            },
            recovered: (port) => {
                notify(getLanguage().port(), String(port), { silent: true });
            }
        }
    });
}
module.exports = { createHomePortRecovery };
