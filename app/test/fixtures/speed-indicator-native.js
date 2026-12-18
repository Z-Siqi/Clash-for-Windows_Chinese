"use strict";

// Run with an unpacked stock Electron runtime. This fixture opens only a hidden
// indicator window, uses isolated data/temp roots, and creates no native tray.
const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { SpeedIndicator } = require("../../main/src/main/features/tray/register-speed-indicator");

const root = process.env.CFW_SPEED_INDICATOR_TEST_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), "cfw-speed-native-"));
const temporary = path.join(root, "shells");
fs.mkdirSync(temporary, { recursive: true });
const userData = path.join(root, "user-data");
fs.mkdirSync(userData, { recursive: true });
app.setPath("userData", userData);
app.setPath("temp", temporary);
app.disableHardwareAcceleration();
const watchdog = setTimeout(() => {
    fs.writeFileSync(path.join(root, "result.json"), JSON.stringify({ ok: false, code: "CFW_SPEED_NATIVE_TIMEOUT" }));
    app.exit(1);
}, 15000);
watchdog.unref();
app.on("window-all-closed", () => {
    /* The fixture owns cleanup and exit after its last hidden window closes. */
});

app.whenReady()
    .then(async () => {
        let shellWrites = 0;
        const originals = {};
        for (const name of ["mkdtemp", "writeFile", "rm"]) {
            originals[name] = fs.promises[name];
            fs.promises[name] = (...args) => {
                shellWrites++;
                return originals[name](...args);
            };
        }
        const indicator = new SpeedIndicator({
            BrowserWindow: function HiddenWindow(options) {
                const window = new BrowserWindow({ ...options, show: false });
                window.show = () => {};
                return window;
            },
            nativeImage,
            path,
            staticRoot: path.resolve(__dirname, "../../main/static"),
            preloadPath: path.resolve(__dirname, "../../main/src/preload/speed-indicator.js"),
            getTray: () => ({ setImage() {} }),
            platform: "win32"
        });
        try {
            const first = nativeImage
                .createFromBitmap(Buffer.alloc(200 * 69 * 4, 200), { width: 200, height: 69 })
                .toDataURL();
            await indicator.update(first, 80, "#123456");
            const window = indicator.getWindow();
            assert.ok(window);
            const preferences = window.webContents.getLastWebPreferences();
            assert.equal(preferences.nodeIntegration, false);
            assert.equal(preferences.contextIsolation, true);
            assert.equal(preferences.sandbox, true);
            const read = () =>
                window.webContents.executeJavaScript(`({
            image: document.getElementById("img").src.startsWith("data:image/png;base64,"),
            background: document.body.style.backgroundColor,
            node: typeof require !== "undefined" || typeof process !== "undefined"
        })`);
            let observed;
            for (let attempt = 0; attempt < 100; attempt++) {
                observed = await read();
                if (observed.image && observed.background === "rgb(18, 52, 86)") break;
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            assert.equal(observed.image, true);
            assert.equal(observed.background, "rgb(18, 52, 86)");
            assert.equal(observed.node, false);
            for (let index = 0; index < 100; index++) await indicator.update(first, 80 + (index % 5), "#abcdef");
            assert.deepEqual(await fs.promises.readdir(temporary), []);
            assert.equal(shellWrites, 0);
            await indicator.update("", 60);
            assert.equal(indicator.getWindow(), null);
            assert.deepEqual(await fs.promises.readdir(temporary), []);
            for (const name of Object.keys(originals)) fs.promises[name] = originals[name];
            await fs.promises.writeFile(
                path.join(root, "result.json"),
                JSON.stringify({
                    ok: true,
                    sandbox: true,
                    nodeIntegration: false,
                    shellWrites,
                    frames: 101,
                    cleaned: true
                })
            );
            app.exit(0);
        } finally {
            for (const name of Object.keys(originals)) fs.promises[name] = originals[name];
            await indicator.dispose();
        }
    })
    .catch(async () => {
        await fs.promises.writeFile(
            path.join(root, "result.json"),
            JSON.stringify({ ok: false, code: "CFW_SPEED_NATIVE_FAILED" })
        );
        app.exit(1);
    });
