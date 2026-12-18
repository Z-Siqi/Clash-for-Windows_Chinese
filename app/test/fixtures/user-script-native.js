"use strict";

// Only temporary saved configuration is used. The fixed production utility
// entry executes a persisted script, with native effects supplied by the fixture.
const { app, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const { registerUserScriptIpc } = require("../../main/src/main/features/scripts/register-user-script-ipc");

const root = process.env.CFW_USER_SCRIPT_TEST_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), "cfw-script-native-"));
const home = path.join(root, ".config", "clash");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(path.join(root, "user-data"), { recursive: true });
app.setPath("userData", path.join(root, "user-data"));
app.disableHardwareAcceleration();
let service;
const watchdog = setTimeout(() => {
    service?.close();
    fs.writeFileSync(path.join(root, "result.json"), JSON.stringify({ ok: false, code: "CFW_SCRIPT_NATIVE_TIMEOUT" }));
    app.exit(1);
}, 15000);
watchdog.unref();
app.on("window-all-closed", () => {
    /* This headless fixture owns shutdown. */
});

app.whenReady()
    .then(async () => {
        const handlers = {},
            workers = [],
            dialogs = [];
        const webContents = Object.assign(new EventEmitter(), { mainFrame: {} });
        const window = { webContents };
        service = registerUserScriptIpc({
            ipcMain: {
                handle(channel, callback) {
                    handlers[channel] = callback;
                }
            },
            app: {
                getPath: (name) => (name === "exe" ? path.join(root, "fixture.exe") : root),
                once: (name, callback) => app.once(name, callback)
            },
            getMainWindow: () => window,
            fs,
            path,
            yaml,
            workerPath: path.resolve(__dirname, "../../main/src/workers/utility/script-worker.js"),
            forkWorker(...args) {
                const worker = utilityProcess.fork(...args);
                workers.push(worker);
                return worker;
            },
            dialog: {
                async showMessageBox(_window, options) {
                    dialogs.push(options);
                    return { response: 0 };
                }
            },
            Notification: class {
                show() {
                    throw Error("No native notifications in this fixture");
                }
            },
            clashApi: {
                async queryDns(name, type) {
                    return { data: { name, type, fixture: true } };
                }
            }
        });
        const event = { sender: webContents, senderFrame: webContents.mainFrame };
        const run = () =>
            handlers["user-script"](event, {
                home,
                scriptType: "mixin",
                payload: { content: { proxies: [] } },
                mixinCode: "throw Error('renderer injection')"
            });
        await fs.promises.writeFile(
            path.join(home, "cfw-settings.yaml"),
            yaml.stringify({
                mixinType: 1,
                mixinCode:
                    "module.exports.parse = async payload => { await Promise.resolve(); return { ...payload.content, rules: ['MATCH,DIRECT'] }; };"
            })
        );
        assert.deepEqual(await run(), { proxies: [], rules: ["MATCH,DIRECT"] });
        assert.deepEqual(await run(), { proxies: [], rules: ["MATCH,DIRECT"] });
        assert.equal(workers.length, 1);
        await fs.promises.writeFile(
            path.join(home, "cfw-settings.yaml"),
            yaml.stringify({
                scriptsText: yaml.stringify({
                    scripts: {
                        proxy: {
                            code: "module.exports.run = async (payload, context) => { const dns = await context.resolveHost('fixture.invalid', 'A'); if (!dns.fixture) throw Error('wrong reply'); await context.dialog({ message: 'fixture dialog' }); };"
                        }
                    }
                })
            })
        );
        await handlers["user-script"](event, { home, scriptType: "proxy", payload: {} });
        assert.equal(dialogs.length, 1);
        webContents.emit("did-start-loading");
        const exit = new Promise((resolve) => workers[0].once("exit", resolve));
        await exit;
        assert.deepEqual(await run(), { proxies: [] });
        await fs.promises.writeFile(
            path.join(home, "cfw-settings.yaml"),
            yaml.stringify({ mixinType: 1, mixinCode: "module.exports.parse = () => ({ restarted: true });" })
        );
        assert.deepEqual(await run(), { restarted: true });
        assert.equal(workers.length, 2);
        const lastExit = new Promise((resolve) => workers[1].once("exit", resolve));
        service.close();
        await lastExit;
        await fs.promises.writeFile(
            path.join(root, "result.json"),
            JSON.stringify({
                ok: true,
                source: "saved",
                executions: 4,
                workers: 2,
                dns: true,
                dialogs: 1,
                reloadRetired: true
            })
        );
        app.exit(0);
    })
    .catch(async () => {
        service?.close();
        await fs.promises.writeFile(
            path.join(root, "result.json"),
            JSON.stringify({ ok: false, code: "CFW_SCRIPT_NATIVE_FAILED" })
        );
        app.exit(1);
    });
