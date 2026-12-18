"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter, once } = require("node:events");
const { DashboardWindowBounds } = require("../../main/src/main/features/window/window-bounds");
const { AsyncApplicationLog } = require("../../main/src/main/features/logs/async-application-log");
const { registerCoreShutdown } = require("../../main/src/main/features/clash-core/register-core-shutdown");

async function run() {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-async-io-"));
    const calls = [];
    const blocking = [];
    const originals = new Map();
    // Observe the real fs module as well as the injected adapter. Install
    // after loading modules to exclude Node's module loader from the probe.
    for (const name of Object.keys(fs).filter((key) => key.endsWith("Sync") && typeof fs[key] === "function")) {
        const original = fs[name];
        originals.set(name, original);
        fs[name] = (...args) => {
            blocking.push(name);
            return original(...args);
        };
    }
    const io = { ...fs.promises };
    for (const name of ["readFile", "mkdir", "stat", "lstat", "appendFile", "rename", "unlink", "open"]) {
        io[name] = async (...args) => {
            calls.push(name);
            const result = await fs.promises[name](...args);
            if (name !== "open") return result;
            return new Proxy(result, {
                get(handle, property) {
                    const value = Reflect.get(handle, property, handle);
                    if (typeof value !== "function") return value;
                    return (...methodArgs) => {
                        calls.push("handle." + String(property));
                        return value.apply(handle, methodArgs);
                    };
                }
            });
        };
    }
    const observedFs = { ...fs, promises: io };
    const boundsFile = path.join(root, "bounds.json");
    const logFile = path.join(root, "logs", "main.log");
    const screen = { getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] };
    const window = new EventEmitter();
    let rectangle = { x: 20, y: 20, width: 850, height: 603 };
    Object.assign(window, {
        getNormalBounds: () => rectangle,
        setBounds: (value) => {
            rectangle = value;
        },
        isMaximized: () => false,
        isFullScreen: () => false,
        isDestroyed: () => false,
        maximize() {},
        setFullScreen() {}
    });
    const output = [];
    const consoleSink = Object.fromEntries(
        ["info", "warn", "error", "debug"].map((name) => [name, (...args) => output.push(args)])
    );
    const logger = new AsyncApplicationLog({
        fs: io,
        path,
        file: logFile,
        console: consoleSink,
        maxBytes: 32,
        getSensitiveValues: () => ["fixture-credential"]
    });
    logger.transports.file.format = (message) => String(message.data[0]);
    const bounds = new DashboardWindowBounds({ fs: observedFs, path, file: boundsFile, screen });
    try {
        await bounds.load();
        bounds.attach(window);
        for (let index = 0; index < 25; index++) {
            rectangle = { ...rectangle, x: 20 + index };
            window.emit("move");
        }
        logger.info("first fixture-credential");
        logger.info("second");
        const app = new EventEmitter();
        app.quit = () => {
            app.emit("before-quit", { preventDefault: () => assert.fail("settled quit") });
            app.emit("will-quit", { preventDefault: () => assert.fail("settled quit") });
            app.emit("finished");
        };
        registerCoreShutdown({
            app,
            lifecycle: {
                async shutdown() {
                    logger.info("last core message");
                }
            },
            logger,
            flushWindowBounds: () => bounds.flush()
        });
        const finished = once(app, "finished");
        let prevented = 0;
        app.emit("will-quit", { preventDefault: () => prevented++ });
        await finished;
        assert.equal(prevented, 1);
        assert.deepEqual(blocking, []);
        assert.ok(calls.includes("readFile") && calls.includes("open") && calls.includes("handle.sync"));
        assert.ok(calls.includes("appendFile") && calls.includes("rename"));
        assert.ok(!JSON.stringify(output).includes("fixture-credential"));
        const stored = JSON.parse(await fs.promises.readFile(boundsFile, "utf8"));
        assert.equal(stored["1"].x, 44);
        const current = await fs.promises.readFile(logFile, "utf8");
        const previous = await fs.promises.readFile(path.join(root, "logs", "main.old.log"), "utf8");
        assert.equal(current, "last core message\n");
        assert.equal(previous, "first <redacted>\nsecond\n");
        assert.deepEqual((await fs.promises.readdir(root)).sort(), ["bounds.json", "logs"]);
        bounds.dispose();
        const restored = new DashboardWindowBounds({ fs: observedFs, path, file: boundsFile, screen });
        await restored.load();
        rectangle = { x: 0, y: 0, width: 850, height: 603 };
        restored.attach(window);
        assert.equal(rectangle.x, 44);
        restored.dispose();
    } finally {
        for (const [name, original] of originals) fs[name] = original;
        await fs.promises.rm(root, { recursive: true, force: true });
    }
}

run()
    .then(() => process.stdout.write("Async I/O probe passed\n"))
    .catch(() => {
        // Avoid printing file contents or credentials from failed assertions.
        process.stderr.write("Async I/O probe failed\n");
        process.exitCode = 1;
    });
