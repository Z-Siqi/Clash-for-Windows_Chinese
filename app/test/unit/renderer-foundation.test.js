"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { removeEmoji } = require("../../main/src/shared/core/text/remove-emoji");
const { getRendererTrayIcon } = require("../../main/src/renderer/features/tray/renderer-tray-icon");
const { createAutoLaunch } = require("../../main/src/shared/features/application/set-auto-launch");
const { createRendererCapabilities } = require("../../main/src/renderer/entry/capabilities");
const { createPlatform } = require("../../main/src/shared/core/runtime/platform");

test("platform identities preserve supported packaged target comparisons", () => {
    for (const [platform, arch, key] of [
        ["win32", "x64", "windowsX64"],
        ["win32", "arm64", "windowsArm64"],
        ["darwin", "x64", "macX64"],
        ["darwin", "arm64", "macArm64"],
        ["linux", "x64", "linuxX64"],
        ["linux", "arm64", "linuxArm64"]
    ]) {
        const target = createPlatform({ platform, arch });
        assert.equal(target.current(), target[key]);
        assert.equal(target.assetTarget(), target[key]);
        assert.equal(target.isWindows(), platform === "win32");
        assert.equal(target.isMacOS(), platform === "darwin");
        assert.equal(target.isLinux(), platform === "linux");
    }
    for (const arch of ["ia32", "arm"]) {
        const unsupported = createPlatform({ platform: "win32", arch });
        assert.equal(unsupported.current(), unsupported.unknown);
        assert.equal(unsupported.isWindows(), false);
    }
    const unknown = createPlatform({ platform: "freebsd", arch: "x64" });
    assert.equal(unknown.current(), unknown.unknown);
    assert.equal(unknown.isLinux(), false);
});

test("i18n retains legacy defaults and every page translation method", () => {
    assert.equal(createTranslator(null).locale(), "zh-cn");
    assert.equal(createTranslator(0).feedback(), "关于");
    assert.equal(createTranslator(1).feedback(), "Feedback");
    assert.equal(createTranslator(-1).locale(), "en-us");
    for (const key of Object.keys(createTranslator()).filter((key) => key !== "t")) {
        for (const locale of [0, 1]) {
            const value = createTranslator(locale)[key]();
            assert.ok(typeof value === "string" || Array.isArray(value), `${key}/${locale}`);
        }
    }
});

test("emoji removal preserves plain text and removes flags and joined family sequences", () => {
    assert.equal(removeEmoji("🇸🇬 test 👨‍👩‍👧‍👦 代理"), " test  代理");
    assert.equal(removeEmoji("plain 123 中文"), "plain 123 中文");
});

test("tray icons reflect every TUN/mixin/proxy combination and custom/mode preferences", () => {
    const colors = ["normal", "reverse", "purple", "light_blue", "pink", "green", "brown", "orange"];
    for (let mask = 0; mask < 8; mask++) {
        assert.equal(
            getRendererTrayIcon({
                path: path.posix,
                staticRoot: "/assets",
                isTun: !!(mask & 4),
                isMixin: !!(mask & 2),
                enabled: !!(mask & 1)
            }),
            `/assets/tray/win/tray_${colors[mask]}.ico`
        );
    }
    const deps = { path: path.posix, staticRoot: "/assets", clashPath: "/profile", enabled: true };
    assert.equal(getRendererTrayIcon({ ...deps, settings: { iconSystemProxy: "custom.ico" } }), "/profile/custom.ico");
    assert.equal(getRendererTrayIcon({ ...deps, settings: { iconSystemProxy: "/custom.ico" } }), "/custom.ico");
    assert.equal(
        getRendererTrayIcon({ ...deps, settings: { useModeIcons: true }, mode: "global" }),
        "/assets/tray/win/on_global.png"
    );
    const assetRoot = path.join(__dirname, "../../main/static/tray/win");
    for (const name of [
        "tray_normal.ico",
        "tray_reverse.ico",
        "tray_purple.ico",
        "tray_light_blue.ico",
        "tray_pink.ico",
        "tray_green.ico",
        "tray_brown.ico",
        "tray_orange.ico",
        "on_global.png",
        "on_rule.png",
        "on_direct.png",
        "on_script.png",
        "off_global.png",
        "off_rule.png",
        "off_direct.png",
        "off_script.png"
    ])
        assert.equal(require("node:fs").existsSync(path.join(assetRoot, name)), true, name);
});

test("auto launch client delegates all platforms to the native host", async () => {
    const calls = [];
    const deps = {
        path: path.posix,
        ipcRenderer: {
            invoke: async (...args) => {
                calls.push(args);
                return args[1] === "getVersion" ? "1.0" : args[2] === "exe" ? "/app/cfw" : "/home/user";
            }
        }
    };
    for (const platform of ["win32", "darwin", "linux"]) {
        await createAutoLaunch({ ...deps, platform })(false);
        assert.deepEqual(calls.at(-1), ["app", "setLoginItemSettings", { openAtLogin: false }]);
    }
});

test("Vue capability plugin reads current settings and publishes proxy status only after success", async () => {
    const calls = [],
        commands = [];
    let success = true;
    const store = {
        state: { app: { settings: {}, clashPath: "/profile" } },
        getters: { filesPath: "/files", mixedPort: 7890 },
        commit: (...args) => calls.push(args)
    };
    const app = { config: { globalProperties: {} } };
    const proxyOptions = {
        path,
        platform: "win32",
        staticRoot: "/static",
        modifyState: {},
        childProcess: {
            execFile: (...args) => {
                commands.push(args);
                queueMicrotask(() => args.at(-1)(success ? null : Error("fixture native failure"), ""));
            }
        },
        status: { SYSTEM_PROXY: "on", DEFAULT: "off" },
        logger: { info() {}, error() {} }
    };
    createRendererCapabilities({
        ...proxyOptions,
        systemProxy: require("../../main/src/shared/features/network/system-proxy-runtime").createSystemProxyRuntime({
            ...proxyOptions,
            filesPath: "/files",
            clashPath: "/data"
        })
    }).install(app, { store });
    assert.equal(await app.config.globalProperties.$setSystemProxy(true), true);
    assert.deepEqual(calls.at(-1), ["CHANGE_STATUS", { status: "on" }]);
    const count = calls.length;
    success = false;
    assert.equal(await app.config.globalProperties.$setSystemProxy(false), false);
    assert.equal(calls.length, count);
    assert.ok(commands.length >= 2);
});

test("all system proxy callers are serialized and a rejected command cannot strand later requests", async () => {
    const requests = [];
    let finish;
    const app = { config: { globalProperties: {} } };
    const store = { state: { app: { settings: {} } }, getters: { mixedPort: 7890 }, commit() {} };
    createRendererCapabilities({
        status: {},
        systemProxy: {
            set: async ({ enabled }) => {
                requests.push(enabled);
                if (requests.length === 1)
                    await new Promise((_resolve, reject) => {
                        finish = reject;
                    });
                return true;
            }
        }
    }).install(app, { store });
    const first = app.config.globalProperties.$setSystemProxy(true);
    const second = app.config.globalProperties.$setSystemProxy(false);
    const rejection = assert.rejects(first, /command failed/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(requests, [true]);
    finish(Error("command failed"));
    await rejection;
    assert.equal(await second, true);
    assert.deepEqual(requests, [true, false]);
});
