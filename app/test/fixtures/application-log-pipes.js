"use strict";

const { EventEmitter, once, errorMonitor } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { AsyncApplicationLog } = require("../../main/src/main/features/logs/async-application-log");
const { ApplicationLogService } = require("../../main/src/main/features/logs/register-application-log-ipc");
const { registerNativeAdminIpc } = require("../../main/src/main/entry/register-native-admin-ipc");
const { createFirewallRuntime } = require("../../main/src/main/features/network/firewall-runtime");
const { UpdateDownloads } = require("../../main/src/main/features/download/register-download-ipc");
const { watchMainOutput } = require("../../main/src/main/core/native/application-console");

async function warnAboutReplacedDirectory() {
    const refusal = Error("private");
    const owner = Object.assign(new EventEmitter(), {
        mainFrame: {},
        session: new EventEmitter(),
        isDestroyed: () => false,
        downloadURL() {
            throw refusal;
        }
    });
    let identity = 3;
    const downloads = new UpdateDownloads({
        getMainWindow: () => ({ webContents: owner }),
        platform: "win32",
        path,
        app: { getPath: () => process.argv[2] },
        fs: {
            promises: {
                mkdtemp: async (prefix) => prefix + "fixture",
                lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false, dev: 1, ino: identity++ })
            }
        }
    });
    try {
        const event = { sender: owner, senderFrame: owner.mainFrame };
        await downloads.start(
            event,
            "https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/download/v1/update.exe"
        );
    } catch (error) {
        if (error === refusal && identity === 5) return;
    } finally {
        downloads.close();
    }
    throw Error("Synthetic download was not rejected as expected");
}

async function probeOtherWriters(event) {
    let invoke;
    let calls = 0;
    const root = process.argv[2];
    // Real production registration with all native commands replaced. No
    // helper, shell, proxy or firewall operation is available to this probe.
    registerNativeAdminIpc({
        ipcMain: {
            handle(_channel, handler) {
                invoke = handler;
            }
        },
        app: {
            isPackaged: true,
            once() {},
            getPath: (name) => (name === "exe" ? path.join(root, "fixture.exe") : root)
        },
        getMainWindow: () => ({ webContents: event.sender }),
        fs: { promises: { realpath: async (file) => file, readFile: async () => "{}" } },
        resourcesPath: root,
        path,
        platform: "win32",
        arch: "x64",
        childProcess: {
            execFile(_file, _args, _options, callback) {
                calls++;
                callback(calls === 1 ? null : Object.assign(Error("private"), { code: "EACCES" }), "");
            }
        }
    });
    const request = {
        enabled: false,
        mixedPort: 24001,
        filesPath: path.join(root, "static", "files"),
        clashPath: path.join(root, ".config", "clash")
    };
    const first = await invoke(event, "system-proxy", "set", request);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await invoke(event, "system-proxy", "set", request);
    await new Promise((resolve) => setImmediate(resolve));
    const firewall = createFirewallRuntime({
        isWindows: () => true,
        getBinaryPath: () => "fixture",
        realpath: async () => {
            throw Error("private");
        }
    });
    return first === true && second === false && calls === 2 && (await firewall.status()) === false;
}

async function run() {
    const { stdout, stderr } = process;
    // Win11 can report both inherited streams as terminals even after
    // their parent has gone. Only the classification is simulated here.
    if (process.argv[4] === "reported-terminal") {
        Object.defineProperty(stdout, "isTTY", { value: true });
        Object.defineProperty(stderr, "isTTY", { value: true });
    }
    const counts = () => [stdout.listenerCount("error"), stderr.listenerCount("error")];
    const initial = counts();
    const dispose = watchMainOutput(process);
    const errors = { stdout: 0, stderr: 0 };
    // Observe without installing an error handler that could hide a crash.
    for (const side of ["stdout", "stderr"]) {
        process[side].on(errorMonitor, (error) => {
            if (error.code === "EPIPE") errors[side]++;
        });
    }
    process.send("ready");
    await once(process, "message");
    const file = path.join(process.argv[2], "main.log");
    const owner = { mainFrame: {} };
    const event = { sender: owner, senderFrame: owner.mainFrame };
    const levels = ["info", "warn", "info", "error", "info", "warn"];
    const logger = new AsyncApplicationLog({
        fs,
        path,
        file,
        getSensitiveValues: () => ["placeholder"]
    });
    const service = new ApplicationLogService({ logger, getMainWindow: () => ({ webContents: owner }) });
    for (const [i, level] of levels.entries()) {
        service.write(event, level, ["line-" + i + " placeholder"]);
        if (i < levels.length - 1) await new Promise((resolve) => setImmediate(resolve));
    }
    const otherWriters = await probeOtherWriters(event);
    await logger.close();
    await new Promise((resolve) => setImmediate(resolve));
    const applicationErrors = { ...errors };
    let warnings = 0;
    if (process.argv[3] === "warnings") {
        process.on("warning", (warning) => {
            if (
                warning.code === "CFW_UPDATE_CLEANUP" &&
                warning.message === "Update download directory identity changed"
            )
                warnings++;
        });
        // Different event-loop turns expose failures hidden by a single burst.
        for (let i = 0; i < 2; i++) {
            await warnAboutReplacedDirectory();
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
    const saved = (await fs.readFile(file, "utf8")).trim().split("\n");
    dispose();
    process.send({
        otherWriters,
        warnings,
        applicationErrors,
        errors,
        ordered:
            saved.length === levels.length &&
            levels.every((level, i) => saved[i].includes("level=" + level + ' msg="line-' + i + ' <redacted>"')),
        released: counts().every((value, index) => value === initial[index])
    });
    process.disconnect();
}

run().catch(() => {
    process.exitCode = 2;
    process.disconnect();
});
