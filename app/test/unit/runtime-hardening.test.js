"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixShellPath = require("../../main/src/main/features/application/fix-shell-path");

test("runtime hardening keeps non-macOS PATH unchanged", async () => {
    const before = process.env.PATH;
    await fixShellPath("win32");
    assert.equal(process.env.PATH, before);
});

test("login shell PATH recovery has bounded fixed commands and preserves environment ownership", async () => {
    const { LoginShellPath } = fixShellPath;
    const environment = { PATH: "/initial" },
        calls = [];
    await new LoginShellPath({
        platform: "darwin",
        environment,
        async execute(file, args, options) {
            calls.push([file, args, options]);
            if (file.endsWith("zsh")) throw Error("unavailable");
            return "/resolved/bin:/initial\n";
        }
    }).apply();
    assert.equal(environment.PATH, "/resolved/bin:/initial");
    assert.deepEqual(
        calls.map((call) => call[0]),
        ["/bin/zsh", "/bin/bash"]
    );
    for (const call of calls) {
        assert.deepEqual(call[1], ["-ilc", 'printf %s "$PATH"']);
        assert.equal(call[2].timeout, 5000);
    }
    await new LoginShellPath({
        platform: "darwin",
        environment,
        async execute() {
            throw Error("unavailable");
        }
    }).apply();
    assert.equal(environment.PATH, "./node_modules/.bin:/opt/homebrew/bin:/usr/local/bin:/resolved/bin:/initial");
});

test("a pending login shell leaves the event loop and inherited path available", async () => {
    const environment = { PATH: "unchanged" };
    const loading = new fixShellPath.LoginShellPath({
        platform: "darwin",
        environment,
        execute: () => new Promise((resolve) => setImmediate(() => resolve("/ready")))
    }).apply();
    assert.equal(environment.PATH, "unchanged");
    await loading;
    assert.equal(environment.PATH, "/ready");
});
