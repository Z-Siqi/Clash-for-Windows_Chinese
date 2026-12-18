"use strict";

const Module = require("node:module");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

// The GUI fixture exercises production UI/composition, with native effects faked.
// Real core-process compatibility is verified by the separate integration tests.
let tapPresent = true;
let tapConfigured = false;
let productionElectronAdapter;
const childProcess = {
    execSync: () => Buffer.from(""),
    execFileSync: () => Buffer.from(""),
    spawnSync: () => ({ status: 0, stdout: Buffer.from("1"), output: [null, Buffer.from("1"), null] }),
    exec(command, options, callback) {
        const complete = callback || options;
        if (/(?:add|remove)_tap_device\.bat/.test(command)) {
            setTimeout(() => {
                tapConfigured = tapPresent = /add_tap_device\.bat/.test(command);
                complete?.(null, "", "");
            }, 150);
        } else if (command === "route print 0.0.0.0 mask 0.0.0.0") {
            complete?.(null, "0.0.0.0 0.0.0.0 192.0.2.254 192.0.2.1 1", "");
        } else if (command === "netstat -nr | grep default ") {
            complete?.(null, "default 192.0.2.254 UGSc en0", "");
        } else complete?.(null, "", "");
    },
    execFile(file, args, options, callback) {
        if (file === "netsh" && args.join(" ") === "interface show interface") {
            // Production treats incomplete enumeration as unknown, not absent.
            const table =
                "Admin State    State          Type             Interface Name\n" +
                "-------------------------------------------------------------------------\n" +
                (tapPresent ? "Enabled        Connected      Dedicated        cfw-tap\n" : "");
            (callback || options)?.(null, table, "");
            return;
        }
        if (file === "route" && args[0] === "print") {
            (callback || options)?.(
                null,
                "0.0.0.0 0.0.0.0 10.0.0.0 10.0.0.1 1\n10.0.0.0 255.255.255.0 On-link 10.0.0.1 1",
                ""
            );
            return;
        }
        if (file === "powershell.exe" && args.some((arg) => /get_tap_state\.ps1$/.test(arg))) {
            (callback || options)?.(
                null,
                JSON.stringify({ exists: tapPresent, configured: tapConfigured, interfaceIndex: 41 }),
                ""
            );
            return;
        }
        const error =
            file === "netsh" && args.includes("name=cfw-tap") && !tapPresent ? Error("fixture adapter absent") : null;
        (callback || options)?.(error, "", "");
    },
    spawn() {
        let closed = false;
        const child = Object.assign(new EventEmitter(), {
            pid: 424242,
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            kill() {
                if (closed) return false;
                closed = true;
                child.stdout.end();
                child.stderr.end();
                queueMicrotask(() => {
                    child.emit("exit", 0);
                    child.emit("close", 0);
                });
                return true;
            }
        });
        queueMicrotask(() => child.emit("spawn"));
        return child;
    }
};
const serviceApi = {
    ping: async () => ({ status: 503 }),
    version: async () => ({ status: 503 }),
    start: async () => ({ status: 503 }),
    stop: async () => ({ status: 200 }),
    shutdown: async () => ({ status: 200 }),
    systemProxy: async () => ({ status: 503 })
};
const originalLoad = Module._load;
Module._load = function loadFixtureModule(request, parent, isMain) {
    const filename = (parent?.filename || "").replace(/\\/g, "/");
    if (/\/src\/(?:main|workers|shared)\//.test(filename)) {
        if (request === "electron" && productionElectronAdapter) return productionElectronAdapter;
        if (request === "child_process" || request === "node:child_process") return childProcess;
        if (request === "dhcp")
            return {
                createServer() {
                    throw Error("DHCP is unavailable in the isolated GUI fixture");
                }
            };
        if (request === "os" || request === "node:os")
            return {
                ...originalLoad.call(this, request, parent, isMain),
                networkInterfaces: () => ({
                    [process.platform === "darwin" ? "en0" : "Fixture Ethernet"]: [
                        {
                            family: "IPv4",
                            internal: false,
                            address: "192.0.2.1",
                            netmask: "255.255.255.0",
                            mac: "00:00:00:00:00:01",
                            cidr: "192.0.2.1/24"
                        }
                    ]
                })
            };
        if (request === "@vscode/sudo-prompt")
            return { exec: (_command, _options, callback) => callback(null, "", "") };
        if (request.endsWith("/clash-service-api")) return { createClashServiceApi: () => serviceApi };
    }
    return originalLoad.call(this, request, parent, isMain);
};

function installApplicationEffects(app) {
    const protocolRegistrations = [];
    const registerProtocol = (protocol) => {
        protocolRegistrations.push(protocol);
        return false;
    };
    const relaunch = () => {};
    app.setLoginItemSettings = () => {};
    app.setAsDefaultProtocolClient = registerProtocol;
    app.relaunch = relaunch;
    return { protocolRegistrations, registerProtocol, relaunch };
}

function setProductionElectronAdapter(adapter) {
    productionElectronAdapter = adapter;
}

module.exports = { childProcess, installApplicationEffects, setProductionElectronAdapter };
