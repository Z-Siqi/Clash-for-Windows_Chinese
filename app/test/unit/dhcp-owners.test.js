"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { isIPv4 } = require("node:net");
const { registerDhcpIpc } = require("../../main/src/main/features/router/register-dhcp-ipc");

function fixture(t, options = {}) {
    const app = new EventEmitter(),
        servers = [],
        timers = new Map(),
        callbacks = [],
        stops = [];
    let sequence = 0,
        failBlocker = options.failBlocker,
        handler;
    const owner = () =>
        Object.assign(new EventEmitter(), {
            mainFrame: {},
            isDestroyed: () => false,
            messages: [],
            send(...args) {
                this.messages.push(args);
            }
        });
    let current = owner();
    const config = {
        localAddress: "10.0.0.2",
        rangeFrom: "10.0.0.100",
        rangeTo: "10.0.0.200",
        netmask: "255.255.255.0",
        defaultRouter: "10.0.0.1",
        broadAddress: "10.0.0.255",
        primaryDns: "8.8.8.8",
        secondlyDns: ""
    };
    const service = registerDhcpIpc({
        app,
        getMainWindow: () => ({ webContents: current }),
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        isIPv4,
        networkInterfaces: () => ({ fixture: [{ address: config.localAddress, internal: false }] }),
        dhcp: {
            createServer(settings) {
                const server = Object.assign(new EventEmitter(), {
                    settings,
                    closes: 0,
                    listen(port) {
                        assert.equal(port, 67);
                        if (!options.holdListening) queueMicrotask(() => this.emit("listening"));
                    },
                    close() {
                        this.closes++;
                        this.emit("close");
                    }
                });
                servers.push(server);
                return server;
            }
        },
        powerSaveBlocker: {
            start() {
                if (failBlocker) throw Error("fixture blocker failure");
                return servers.length;
            },
            stop(id) {
                stops.push(id);
            }
        },
        setTimeoutFn(callback, delay) {
            assert.equal(delay, 10000);
            const id = ++sequence;
            timers.set(id, callback);
            callbacks.push(callback);
            return id;
        },
        clearTimeoutFn(id) {
            timers.delete(id);
        }
    });
    t.after(() => service.close());
    return {
        app,
        config,
        servers,
        timers,
        callbacks,
        stops,
        service,
        get owner() {
            return current;
        },
        replace() {
            current = owner();
        },
        allowBlocker() {
            failBlocker = false;
        },
        execute(operation, request = { config }) {
            return handler({ sender: current, senderFrame: current.mainFrame }, operation, request);
        }
    };
}

test("retired dashboard callbacks cannot stop the replacement dashboard's DHCP session", async (t) => {
    const f = fixture(t);
    await f.execute("start");
    const previous = f.owner,
        oldServer = f.servers[0];
    await f.execute("stop");
    f.replace();
    await f.execute("start");
    previous.emit("destroyed");
    previous.emit("did-start-navigation", {}, "file:///fixture", false, true);
    oldServer.emit("error", Error("retired"));
    f.callbacks[0]();
    assert.equal(f.servers[1].closes, 0);
    assert.deepEqual(f.stops, [1]);
    f.owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(f.servers[1].closes, 1);
    assert.deepEqual(f.stops, [1, 2]);
});

test("a failed listening blocker closes only its socket, settles startup and permits retry", async (t) => {
    const f = fixture(t, { failBlocker: true });
    await assert.rejects(f.execute("start"), /cancelled/);
    assert.equal(f.servers[0].closes, 1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.stops, []);
    assert.ok(
        f.owner.messages.some(
            ([, message]) => message.type === "error" && message.value === "DHCP service is unavailable"
        )
    );
    f.allowBlocker();
    await f.execute("start");
    assert.equal(f.servers.length, 2);
    assert.equal(f.servers[1].closes, 0);
});

test("hiding the focused dashboard leaves DHCP active until an actual quit", async (t) => {
    const { DashboardVisibility } = require("../../main/src/main/features/window/register-window-control-ipc");
    const {
        registerMainWindowLifecycle
    } = require("../../main/src/main/features/window/register-main-window-lifecycle");
    const { ApplicationCommands } = require("../../main/src/main/features/application/register-application-ipc");
    for (const mode of ["ordinary", "lightweight"])
        await t.test(mode, async (t) => {
            const f = fixture(t);
            let hidden = false,
                preserved = false;
            const mainWindow = Object.assign(new EventEmitter(), {
                webContents: f.owner,
                isFocused: () => !hidden,
                isVisible: () => !hidden,
                isMaximized: () => false,
                blur() {},
                hide() {
                    hidden = true;
                }
            });
            const dependencies = {
                app: f.app,
                getMainWindow: () => mainWindow,
                preserveServiceOnQuit: () => (preserved = true),
                showMainWindow: () => (hidden = false)
            };
            registerMainWindowLifecycle({
                app: f.app,
                mainWindow,
                getTray: () => ({}),
                platform: "win32",
                globalShortcut: { unregisterAll() {} }
            });
            f.app.quit = () => {
                const before = new Event("before-quit", { cancelable: true });
                f.app.emit("before-quit", before);
                if (before.defaultPrevented) return;
                const close = new Event("close", { cancelable: true });
                mainWindow.emit("close", close);
                if (!close.defaultPrevented) f.app.emit("will-quit");
            };
            const visibility = new DashboardVisibility(dependencies);
            await f.execute("start");
            visibility.execute("show-or-hide");
            assert.equal(hidden, true);
            assert.equal(f.servers[0].closes, 0);
            assert.deepEqual(f.stops, []);
            visibility.execute("show-or-hide");
            assert.equal(hidden, false);
            await f.execute("stop");
            await f.execute("start");
            assert.deepEqual(f.stops, [1]);
            new ApplicationCommands(dependencies).cleanupDone(
                { sender: f.owner, senderFrame: f.owner.mainFrame },
                mode === "lightweight" ? mode : undefined
            );
            assert.equal(preserved, mode === "lightweight");
            assert.deepEqual(f.stops, [1, 2]);
            assert.deepEqual(
                f.servers.map((server) => server.closes),
                [1, 1]
            );
            await assert.rejects(f.execute("start"), /closed/);
        });
});

test("quit cancels pending startup and ignores late packets, listening and timeout callbacks", async (t) => {
    const f = fixture(t, { holdListening: true }),
        pending = assert.rejects(f.execute("start"), /cancelled/);
    f.app.emit("before-quit");
    assert.equal(f.servers[0].closes, 0);
    f.app.emit("will-quit");
    await pending;
    const count = f.owner.messages.length,
        server = f.servers[0];
    server.emit("listening");
    server.emit("message", { chaddr: "fixture-mac", options: {} });
    server.emit("bound", {});
    f.callbacks[0]();
    assert.equal(f.owner.messages.length, count);
    assert.equal(server.closes, 1);
    assert.deepEqual(f.stops, []);
    assert.equal(f.timers.size, 0);
    await assert.rejects(f.execute("start"), /closed/);
});

test("startup timeout releases its reservation and late listening cannot acquire a blocker", async (t) => {
    const f = fixture(t, { holdListening: true }),
        pending = assert.rejects(f.execute("start"), /cancelled/);
    f.callbacks[0]();
    await pending;
    f.servers[0].emit("listening");
    assert.equal(f.servers[0].closes, 1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.stops, []);
    const next = f.execute("start");
    f.servers[1].emit("listening");
    await next;
    f.callbacks[0]();
    assert.equal(f.servers[1].closes, 0);
});

test("a stopped session's retained native callbacks cannot publish leases to its former owner", async (t) => {
    const f = fixture(t);
    await f.execute("start");
    const server = f.servers[0];
    await f.execute("stop");
    const count = f.owner.messages.length;
    server.emit("message", { chaddr: "fixture-mac", options: { 61: "fixture" } });
    server.emit("bound", { fixture: { address: "10.0.0.101" } });
    server.emit("error", Error("retired"));
    assert.equal(f.owner.messages.length, count);
    assert.equal(server.closes, 1);
});

test("failed packet delivery retires only its owned socket without escaping the native callback", async (t) => {
    const f = fixture(t);
    await f.execute("start");
    f.owner.send = () => {
        throw Error("fixture dashboard retired");
    };
    assert.doesNotThrow(() => f.servers[0].emit("message", { chaddr: "fixture-mac", options: {} }));
    assert.equal(f.servers[0].closes, 1);
    assert.deepEqual(f.stops, [1]);
});
