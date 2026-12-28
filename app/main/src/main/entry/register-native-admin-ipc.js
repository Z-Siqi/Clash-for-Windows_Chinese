// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");

const { createClashServiceApi } = require("../core/network/clash-service-api");
const { applicationConsole } = require("../core/native/application-console");
const { createFirewallRuntime } = require("../features/network/firewall-runtime");
const { createServiceModeManager, SERVICE_STATUS } = require("../features/service-mode/service-mode-manager");
const { createSystemProxyRuntime } = require("../../shared/features/network/system-proxy-runtime");
const { createMacSystemProxyCommand } = require("../features/network/mac-system-proxy-command");
const { getDefaultBypass } = require("../../shared/features/network/proxy-defaults");
const { createSettingsRepository } = require("../../shared/features/settings/settings-repository");
const {
    readServiceCredentialsAsync: readServiceCredentials,
    createServiceCredentialsAsync: createServiceCredentials
} = require("../core/network/service-credentials");
const { parsePort } = require("../../shared/core/network/tcp-port");
const { createTunRuntime } = require("../features/tun/tun-runtime");
const { createProfileNetworkEffects } = require("../../shared/features/network/profile-network-effects");
const { windowsServiceDirectory } = require("../core/native/windows-service-paths");

const { NativeAdminService } = require("../features/native-admin/native-admin-service");

/**
 * @typedef {Pick<import("../features/native-admin/native-admin-service").NativeAdminDependencies,
 * "getMainWindow"|"fs"|"path"|"crypto"|"childProcess"|"sudoPrompt"|"axios"|"getPort"|"shell"> &
 * {ipcMain:import("../core/native/authorized-ipc").MainIpcTransport,
 * app:import("../features/native-admin/native-admin-service").NativeApplication & Pick<import("electron").App,"once">,
 * getActiveCore?:import("../features/native-admin/native-admin-service").NativeAdminDependencies["getActiveCore"],
 * platform?:NodeJS.Platform,arch?:NodeJS.Architecture,resourcesPath?:string,
 * createTapRuntime?:import("../features/native-admin/native-admin-service").NativeAdminDependencies["createTapRuntime"]}} NativeAdminIpcDependencies
 */
/** @param {NativeAdminIpcDependencies} dependencies */
function registerNativeAdminIpc({
    ipcMain,
    app,
    getMainWindow,
    getActiveCore = () => null,
    fs,
    path,
    crypto,
    childProcess,
    sudoPrompt,
    axios,
    getPort,
    shell,
    platform = process.platform,
    arch = process.arch,
    resourcesPath = "resourcesPath" in process ? String(process.resourcesPath) : undefined,
    createTapRuntime = createTunRuntime
}) {
    const service = new NativeAdminService({
        app,
        getMainWindow,
        getActiveCore,
        fs,
        path,
        crypto,
        childProcess,
        sudoPrompt,
        axios,
        getPort,
        shell,
        platform,
        arch,
        resourcesPath,
        createTapRuntime,
        createClashServiceApi,
        createFirewallRuntime,
        createServiceModeManager,
        SERVICE_STATUS,
        createSystemProxyRuntime: (options) => createSystemProxyRuntime({ logger: applicationConsole, ...options }),
        createMacSystemProxyCommand,
        getDefaultBypass,
        createSettingsRepository,
        readServiceCredentials,
        createServiceCredentials,
        parsePort,
        createProfileNetworkEffects,
        windowsServiceDirectory
    });
    ipcMain.handle(IPC_CHANNELS.NATIVE_ADMIN, (event, scope, action, payload) => {
        if (
            typeof scope !== "string" ||
            typeof action !== "string" ||
            !payload ||
            typeof payload !== "object" ||
            Array.isArray(payload)
        )
            throw Error("Invalid administrator request");
        return service.execute(
            /** @type {import("../features/native-admin/native-admin-service").NativeRequestEvent} */ (event),
            scope,
            action,
            /** @type {Record<string,unknown>} */ (payload)
        );
    });
    app.once("will-quit", (event) => service.onWillQuit(event));
    return {
        requiresDesktop: () => service.requiresDesktop(),
        cleanupBlockedExit: service.cleanupBlockedExit.bind(service)
    };
}

module.exports = { registerNativeAdminIpc };
