"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const { createSystemProxyRuntime } = require(
    path.join(root, "app/main/src/shared/features/network/system-proxy-runtime")
);

const calls = [];
const childProcess = {
    execFile(command, args, options, callback) {
        calls.push([command, args, options]);
        queueMicrotask(() => callback(null, args[0] === "query" ? "5" : ""));
    }
};
const windows = createSystemProxyRuntime({
    platform: "win32",
    childProcess,
    path,
    filesPath: "C:\\files",
    clashPath: "C:\\clash",
    runMacCommand: () => Promise.resolve({ success: false }),
    parseBypass: () => ({ bypass: ["localhost", "127.0.0.1"] }),
    defaultBypass: ["default"],
    logger: { info() {}, error() {} }
});

async function run() {
    assert.equal(
        await windows.set({
            enabled: true,
            settings: { bypassText: "bypass", specifyHttpProxyProtocol: true },
            mixedPort: 7890,
            innerServerPort: 3333
        }),
        true
    );
    assert.deepEqual(calls.at(-1)[1], [
        "global",
        "http=http://127.0.0.1:7890;https=http://127.0.0.1:7890",
        "localhost;127.0.0.1"
    ]);

    assert.equal(
        await windows.set({
            enabled: true,
            settings: { systemProxyTypeIndex: 1, staticSystemProxyHost: "localhost" },
            mixedPort: 7890,
            innerServerPort: 3333
        }),
        true
    );
    assert.equal(calls.at(-1)[1][0], "pac");
    assert.match(calls.at(-1)[1][1], /^http:\/\/localhost:3333\/pac\?t=\d+$/);
    assert.equal(await windows.getStatus(), true);
    assert.equal(calls.at(-1)[2].timeout, 5000);
    assert.equal(calls.at(-1)[2].windowsHide, true);

    const macCommands = [];
    const mac = createSystemProxyRuntime({
        platform: "darwin",
        childProcess,
        path,
        filesPath: "/files",
        clashPath: "/clash",
        runMacCommand: (args) => {
            macCommands.push(args);
            return Promise.resolve({ success: true });
        },
        parseBypass: () => ({ bypass: [] }),
        logger: { info() {}, error() {} }
    });
    assert.equal(await mac.set({ enabled: true, settings: {}, mixedPort: 7890 }), true);
    assert.deepEqual(macCommands, [
        ["-http", "127.0.0.1:7890", "-https", "127.0.0.1:7890", "-socks", "127.0.0.1:7890"],
        ["-bypass", ""]
    ]);

    const diagnostics = [];
    const failing = createSystemProxyRuntime({
        platform: "win32",
        path,
        filesPath: "/fixture",
        childProcess: {
            execFile(_command, _args, _options, callback) {
                callback(Object.assign(new Error("private host state"), { code: "ENOENT" }));
            }
        },
        logger: { info() {}, error: (...args) => diagnostics.push(args) }
    });
    assert.equal(await failing.set({ enabled: true, mixedPort: 7890 }), false);
    assert.equal(await failing.getStatus(), false);
    assert.deepEqual(diagnostics, Array(2).fill(["System proxy operation failed", { code: "ENOENT" }]));
    console.log("system proxy smoke: PASS");
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
