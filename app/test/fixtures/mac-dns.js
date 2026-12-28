"use strict";

const { EventEmitter } = require("node:events");
const path = require("node:path").posix;
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const { NativeAdminService } = require("../../main/src/main/features/native-admin/native-admin-service");
const { createNativeAdminClient } = require("../../main/src/renderer/core/native/native-admin-client");
const { createMacDnsHelpers } = require("../../main/src/renderer/features/home/mac-dns-client");

// Share one real native administrator across document reloads. Only the protected
// helper is a substitute. It must never launch a program or change host DNS.
function dnsFixture(runMacCommand) {
    const owner = Object.assign(new EventEmitter(), { mainFrame: {} });
    const getMainWindow = () => ({ webContents: owner });
    const admin = new NativeAdminService({
        app: { isPackaged: true, getPath: (name) => (name === "home" ? "/fixture" : "/app/gui") },
        path,
        platform: "darwin",
        getMainWindow,
        createProfileNetworkEffects: () => ({}),
        createClashServiceApi: () => ({}),
        createMacSystemProxyCommand: () => runMacCommand
    });
    let invoke;
    const ipc = createAuthorizedIpcMain({
        getMainWindow,
        ipcMain: { handle: (_channel, handler) => (invoke = handler) }
    });
    ipc.handle("native-admin", (...args) => admin.execute(...args));
    const home = "/fixture/.config/clash";
    const files = "/app/static/files";
    function connect(directory = home) {
        const event = { sender: owner, senderFrame: owner.mainFrame };
        const client = createNativeAdminClient({
            ipcRenderer: { invoke: async (_channel, ...args) => invoke(event, ...args) },
            getClashPath: () => directory,
            getFilesPath: () => files
        });
        return {
            client,
            invoke: (action, input) =>
                invoke(event, "dns", action, { clashPath: directory, filesPath: files, ...input }),
            helpers: createMacDnsHelpers(client.dns)
        };
    }
    return {
        owner,
        connect,
        reload() {
            owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
            owner.mainFrame = {};
        },
        requiresDesktop: () => admin.requiresDesktop(),
        cleanupBlockedExit: (getDnsReset) => admin.cleanupBlockedExit(getDnsReset)
    };
}

module.exports = { dnsFixture };
