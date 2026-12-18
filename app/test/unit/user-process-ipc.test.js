"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const { registerUserProcessIpc } = require("../../main/src/main/features/scripts/register-user-process-ipc");

test("user process IPC starts only saved commands and shuts down only its owned handles", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-process-ipc-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
        path.join(home, "cfw-settings.yaml"),
        yaml.stringify({
            childProcessText: yaml.stringify({
                processes: [{ command: "saved-tool", args: ["saved-arg"], options: {} }]
            })
        })
    );
    const mainFrame = {};
    const webContents = { mainFrame };
    let handler;
    let quit;
    let kills = 0;
    let spawns = 0;
    registerUserProcessIpc({
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        app: {
            getPath: (name) => (name === "home" ? root : path.join(root, "app.exe")),
            once(_event, callback) {
                quit = callback;
            }
        },
        getMainWindow: () => ({ webContents }),
        fs,
        path,
        yaml,
        childProcess: {
            spawn(command, args, options) {
                spawns++;
                assert.equal(command, "saved-tool");
                assert.deepEqual(args, ["saved-arg"]);
                assert.equal(options.windowsHide, true);
                return Object.assign(new EventEmitter(), {
                    kill() {
                        kills++;
                    }
                });
            }
        }
    });
    const event = { sender: webContents, senderFrame: mainFrame };
    assert.throws(() => handler({ ...event, senderFrame: {} }, home), /sender/);
    assert.throws(() => handler(event, { home, command: "injected" }), /home/);
    assert.equal(await handler(event, home, { command: "injected" }), 1);
    assert.equal(await handler(event, home), 1);
    assert.equal(spawns, 1);
    quit();
    assert.equal(kills, 1);
});

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function asynchronousProcessHost(
    t,
    { beforeOpen = async () => {}, processes = [{ command: "owned-tool", args: [] }], childProcess } = {}
) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-process-owned-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    const file = path.join(home, "cfw-settings.yaml");
    fs.writeFileSync(file, yaml.stringify({ childProcessText: yaml.stringify({ processes }) }));
    const owner = { mainFrame: {} },
        children = [];
    let handler, quit;
    const forbidden = Object.fromEntries(
        Object.entries(fs)
            .filter(([key, value]) => key.endsWith("Sync") && typeof value === "function")
            .map(([key]) => [
                key,
                () => {
                    throw Error("synchronous process settings IO must not run");
                }
            ])
    );
    const service = registerUserProcessIpc({
        fs: {
            ...fs,
            ...forbidden,
            promises: {
                ...fs.promises,
                async open(...args) {
                    await beforeOpen();
                    return fs.promises.open(...args);
                }
            }
        },
        path,
        yaml,
        app: {
            getPath: (name) => (name === "home" ? root : path.join(root, "app.exe")),
            once(_event, callback) {
                quit = callback;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        childProcess: childProcess || {
            spawn(command, args, options) {
                const child = Object.assign(new EventEmitter(), {
                    command,
                    args,
                    options,
                    kills: 0,
                    kill() {
                        this.kills++;
                    }
                });
                children.push(child);
                return child;
            }
        }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    return { root, home, file, children, service, start: () => handler(event, home), quit: () => quit() };
}

test("concurrent saved-process starts share one pending async read and one child list", async (t) => {
    const entered = deferred(),
        gate = deferred();
    const host = asynchronousProcessHost(t, {
        beforeOpen: async () => {
            entered.resolve();
            await gate.promise;
        }
    });
    const first = host.start(),
        second = host.start();
    assert.equal(first, second);
    await entered.promise;
    assert.equal(host.children.length, 0);
    gate.resolve();
    assert.equal(await first, 1);
    assert.equal(await second, 1);
    assert.equal(host.children.length, 1);
    assert.equal(await host.start(), 1);
    host.quit();
    assert.equal(host.children[0].kills, 1);
});

test("quit during a pending saved-settings read prevents late child creation", async (t) => {
    const entered = deferred(),
        gate = deferred();
    const host = asynchronousProcessHost(t, {
        beforeOpen: async () => {
            entered.resolve();
            await gate.promise;
        }
    });
    const starting = host.start();
    await entered.promise;
    host.quit();
    gate.resolve();
    assert.equal(await starting, 0);
    assert.equal(host.children.length, 0);
    assert.throws(() => host.start(), /closed/);
});

test("missing or malformed nested settings can be repaired and retried before the one-time launch", async (t) => {
    const host = asynchronousProcessHost(t);
    fs.unlinkSync(host.file);
    assert.equal(await host.start(), 0);
    fs.writeFileSync(host.file, yaml.stringify({ childProcessText: "[broken" }));
    assert.equal(await host.start(), 0);
    assert.equal(host.children.length, 0);
    fs.writeFileSync(
        host.file,
        yaml.stringify({ childProcessText: yaml.stringify({ processes: [{ command: "repaired-tool" }] }) })
    );
    assert.equal(await host.start(), 1);
    assert.equal(host.children[0].command, "repaired-tool");
    host.quit();
});

test("process cleanup uses owned handles and does not kill a child that already exited", async (t) => {
    const host = asynchronousProcessHost(t, { processes: [{ command: "first" }, { command: "second" }] });
    assert.equal(await host.start(), 2);
    host.children[0].emit("exit", 0);
    host.quit();
    assert.equal(host.children[0].kills, 0);
    assert.equal(host.children[1].kills, 1);
});

test("a real short-lived saved child drains stdout and stderr into only its configured temporary directory", async (t) => {
    const native = require("node:child_process");
    let closed,
        spawns = 0;
    const host = asynchronousProcessHost(t, {
        childProcess: {
            spawn(...args) {
                spawns++;
                const child = native.spawn(...args);
                closed = new Promise((resolve) => child.once("close", resolve));
                return child;
            }
        }
    });
    fs.writeFileSync(
        host.file,
        yaml.stringify({
            childProcessText: yaml.stringify({
                processes: [
                    {
                        command: process.execPath,
                        args: ["-e", "process.stdout.write('owned output');process.stderr.write('owned error')"],
                        options: { cwd: host.root },
                        log: true
                    }
                ]
            })
        })
    );
    await host.start();
    await closed;
    let stdout = "",
        stderr = "";
    for (let attempt = 0; attempt < 100; attempt++) {
        stdout = await fs.promises.readFile(path.join(host.root, "cfw-child-process-out.log"), "utf8").catch(() => "");
        stderr = await fs.promises.readFile(path.join(host.root, "cfw-child-process-err.log"), "utf8").catch(() => "");
        if (stdout === "owned output" && stderr === "owned error") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(stdout, "owned output");
    assert.equal(stderr, "owned error");
    assert.equal(spawns, 1);
    host.quit();
});
