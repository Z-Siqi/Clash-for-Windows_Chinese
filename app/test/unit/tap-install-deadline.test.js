"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createTapViews } = require("../../main/src/renderer/features/clash-core/tap-management-view");
const { createTunRuntime } = require("../../main/src/main/features/tun/tun-runtime");

test("TAP dialog blocks Close, Escape and backdrop dismissal throughout native and runtime work", async () => {
    const Hint = {
        inheritAttrs: false,
        setup(_props, { slots }) {
            return () => slots.default?.();
        }
    };
    const { TapManagementView } = createTapViews({
        defineComponent,
        EscCapture: createEscCapture(),
        Hint,
        getLanguage: () => createTranslator(1)
    });
    const busy = Vue.ref(true);
    let closed = 0;
    const { element, unmount } = mountComponent({
        render: () => Vue.h(TapManagementView, { busy: busy.value, onClose: () => closed++ })
    });
    const backdrop = element.querySelector(".cfw-tap-dialog");
    const escape = () => backdrop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    escape();
    backdrop.dispatchEvent(new MouseEvent("mousedown"));
    const close = element.querySelector("footer button");
    assert.equal(close.disabled, true);
    close.click();
    assert.equal(closed, 0);
    assert.equal(element.querySelector("section").getAttribute("aria-busy"), "true");
    busy.value = false;
    await Vue.nextTick();
    escape();
    assert.equal(closed, 1);
    unmount();
});

test("route readiness has one ten-second budget and failure cleans up instead of reporting success", async () => {
    let time = 0;
    const calls = [];
    const runtime = createTunRuntime({
        path,
        platform: "win32",
        arch: "x64",
        filesPath: "packaged",
        logger: { info() {} },
        now: () => time,
        sleep: async (milliseconds) => {
            time += milliseconds;
        },
        childProcess: {
            spawn: () => ({ pid: 42 }),
            execFile(file, args, options, callback) {
                calls.push([file, args]);
                if (file === "route") {
                    time += options.timeout;
                    callback(Error("stalled"));
                } else callback(null, "");
            }
        }
    });
    await assert.rejects(runtime.spawnTun2socks({ mixedPort: 7890 }), /within 10 seconds/);
    assert.equal(time, 10000);
    assert.deepEqual(calls.at(-1), ["taskkill", ["/F", "/PID", "42"]]);
    assert.equal(
        calls.some(([file, args]) => file === "route" && args[0] === "add"),
        false
    );
});

test("post-install configuration is bounded separately from UAC and the installer on both Windows packages", () => {
    const roots = ["win-x64", "win-arm64"].map((target) =>
        path.resolve(__dirname, "../../build/native", target, "static/files/win/common/tun2socks")
    );
    const scripts = roots.map((root) => fs.readFileSync(path.join(root, "add_tap_device.bat"), "utf8"));
    const workers = roots.map((root) => fs.readFileSync(path.join(root, "configure_tap_device.ps1"), "utf8"));
    assert.equal(scripts[0], scripts[1]);
    assert.equal(workers[0], workers[1]);
    assert.match(scripts[0], /start "" \/wait/);
    assert.doesNotMatch(scripts[0], /^netsh |^".*tapinstall\.exe"/m);
    assert.doesNotMatch(scripts[0], /waitfor|wait_for_device/);
    assert.match(workers[0], /WaitForExit\(8000\)/);
    assert.match(workers[0], /WaitForExit\(500\)/);
    assert.match(workers[0], /CFW_TAP_SETUP_TIMEOUT/);
    assert.match(workers[0], /CreateNoWindow = \$true/);
});

test("a timed-out configuration is reported as a setup error rather than ordinary UAC cancellation", async () => {
    const runtime = createTunRuntime({
        path,
        platform: "win32",
        arch: "x64",
        filesPath: "packaged",
        readTapState: async () => ({ exists: false, configured: false }),
        childProcess: {
            execFile(_file, _args, _options, callback) {
                callback(null, "admin");
            },
            exec(_command, _options, callback) {
                callback(Error("exit 10"), "CFW_TAP_SETUP_TIMEOUT");
            }
        }
    });
    await assert.rejects(runtime.setupTapDevice(true), /not complete after the setup deadline/);
});

test("a TAP spawn error during route discovery cannot add a default route or crash the main event loop", async () => {
    const process = Object.assign(new EventEmitter(), {
            pid: 42,
            kill() {
                this.exitCode = 0;
                this.emit("exit", 0, null);
                return true;
            }
        }),
        calls = [];
    const runtime = createTunRuntime({
        path,
        platform: "win32",
        arch: "x64",
        filesPath: "packaged",
        logger: { info() {} },
        multicastRoutes: { acquire: async () => null, release: async () => {} },
        childProcess: {
            spawn: () => process,
            execFile(file, args, _options, callback) {
                calls.push([file, ...args]);
                process.emit("error", Error("binary missing"));
                callback(null, "10.0.0.0 255.255.255.0 10.0.0.1");
            }
        }
    });
    await assert.rejects(runtime.spawnTun2socks({ mixedPort: 7890 }), /binary missing/);
    assert.equal(
        calls.some((call) => call[1] === "add"),
        false
    );
    assert.deepEqual(
        calls,
        [["route", "print", "-4"]],
        "a post-spawn failure permits observation but no route mutation"
    );
    assert.equal(process.exitCode, 0, "the created child is stopped through its owned handle");
});
