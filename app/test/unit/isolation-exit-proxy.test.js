"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { nativeHarness } = require("../fixtures/windows-native-admin");

function proxyFixture(settings = {}) {
    const fields = ["9", "(null)", "(null)", "(null)"];
    const calls = [];
    const commands = {
        run(args, done) {
            if (args[0] === "global") fields.splice(0, 3, "3", args[1], args[2] || "(null)");
            if (args[0] === "pac") {
                fields[0] = "5";
                fields[3] = args[1];
            }
            if (args[0] === "set") fields[0] = args[1];
            done(null, args[0] === "query" ? fields.join("\r\n") : "");
        }
    };
    const h = nativeHarness(null, {
        fs: { promises: { realpath: async (file) => file, readFile: async () => JSON.stringify(settings) } },
        childProcess: {
            execFile(file, args, options, done) {
                calls.push({ file, args, options });
                commands.run(args, done);
            }
        }
    });
    return { ...h, calls, fields, commands };
}

test("only the blocked exit closes this session's exact Windows HTTP or PAC proxy", async () => {
    const fresh = proxyFixture();
    assert.equal((await fresh.cleanupBlockedExit()).proxy, true);
    assert.deepEqual(fresh.calls, []);
    for (const settings of [
        {},
        { specifyHttpProxyProtocol: true, bypassText: "bypass: []" },
        { systemProxyTypeIndex: 1 }
    ]) {
        const h = proxyFixture(settings);
        assert.equal(await h.setSystemProxy(true), true);
        const action = settings.systemProxyTypeIndex ? "pac" : "global";
        assert.deepEqual(
            h.calls.map((c) => c.args[0]),
            [action]
        );
        h.fields[action === "pac" ? 1 : 3] = "inactive";
        assert.equal((await h.cleanupBlockedExit()).proxy, true);
        assert.deepEqual(
            h.calls.slice(1).map((c) => c.args),
            [["query"], ["set", "1"], ["query"]]
        );
        for (const { file, args, options } of h.calls) {
            assert.equal(file, "C:\\app\\resources\\static\\files\\win\\common\\sysproxy.exe");
            if (args[0] === "query") assert.equal(options.encoding, "utf16le");
            assert.equal(options.windowsHide, true);
            assert.equal(options.timeout, 5000);
        }
        assert.equal(h.fields[0], "1");
        assert.equal(h.requiresDesktop(), false);
    }
    const normal = proxyFixture();
    await normal.setSystemProxy(true);
    await normal.setSystemProxy(false);
    assert.equal((await normal.cleanupBlockedExit()).proxy, true);
    assert.deepEqual(
        normal.calls.map((c) => c.args[0]),
        ["global", "set"]
    );
});

test("a stale or uncertain Windows proxy is not authority to change system settings", async () => {
    for (const kind of ["mode", "proxy", "bypass", "pac", "missing", "refused", "off", "verify", "extra"]) {
        const h = proxyFixture({ systemProxyTypeIndex: kind === "pac" ? 1 : 0 });
        assert.equal(await h.setSystemProxy(true), true);
        if (kind === "mode") h.fields[0] = "9";
        if (kind === "proxy") h.fields[1] += "0";
        if (kind === "bypass") h.fields[2] += ";other";
        if (kind === "pac") h.fields[3] += "1";
        if (kind === "missing") h.fields.pop();
        if (kind === "extra") h.fields.push("");
        if (kind === "off") h.fields[0] = "1";
        if (kind === "refused") h.commands.run = (_args, done) => done(Error("private"));
        if (kind === "verify") h.commands.run = (_args, done) => done(null, h.fields.join("\r\n"));
        assert.equal((await h.cleanupBlockedExit()).proxy, kind === "off", kind);
        assert.deepEqual(
            h.calls.slice(1).map((c) => c.args[0]),
            kind === "verify" ? ["query", "set", "query"] : ["query"],
            kind
        );
    }
});

test("a blocked exit waits for a previously dispatched proxy transition", { timeout: 3000 }, async () => {
    const h = proxyFixture({ systemProxyTypeIndex: 1 });
    const run = h.commands.run;
    let started;
    const start = new Promise((resolve) => {
        started = resolve;
    });
    h.commands.run = (args, done) => {
        if (args[0] === "pac") started(() => run(args, done));
        else run(args, done);
    };
    const setting = h.setSystemProxy(true);
    const release = await start;
    const cleanup = h.cleanupBlockedExit();
    await new Promise(setImmediate);
    assert.equal(h.calls.length, 1);
    release();
    assert.equal(await setting, true);
    assert.equal((await cleanup).proxy, true);
    assert.deepEqual(
        h.calls.map((c) => c.args[0]),
        ["pac", "query", "set", "query"]
    );
});
