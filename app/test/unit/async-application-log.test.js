"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { Readable } = require("node:stream");
const { EventEmitter, once } = require("node:events");
const { registerCoreShutdown } = require("../../main/src/main/features/clash-core/register-core-shutdown");
const { createRedactedLogStream } = require("../../main/src/main/features/clash-core/redacted-log-stream");
const { AsyncApplicationLog, applicationLogPath } = require("../../main/src/main/features/logs/async-application-log");
const { createApplicationConsole, watchMainOutput } = require("../../main/src/main/core/native/application-console");

function consoleFixture() {
    const messages = [];
    return {
        messages,
        info: (...args) => messages.push(["info", ...args]),
        warn: (...args) => messages.push(["warn", ...args]),
        error: (...args) => messages.push(["error", ...args]),
        debug: (...args) => messages.push(["debug", ...args])
    };
}
test("core output redacts random credentials across byte boundaries and preserves surrounding UTF-8", async () => {
    const secret = randomBytes(24).toString("hex");
    const input = Buffer.from(`前🙂 ${secret} middle ${secret} 后🙂`);
    const stream = Readable.from([...input].map((byte) => Buffer.from([byte]))).pipe(createRedactedLogStream([secret]));
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const output = Buffer.concat(chunks).toString("utf8");
    assert.ok(!output.includes(secret));
    assert.ok(output === "前🙂 <redacted> middle <redacted> 后🙂");
});
test("native quit joins core shutdown and flushes even when shutdown fails", async () => {
    const app = new EventEmitter();
    const calls = [];
    registerCoreShutdown({
        app,
        lifecycle: {
            async shutdown() {
                calls.push("shutdown");
                throw Error("fixture failure");
            }
        },
        logger: {
            error: () => calls.push("error"),
            async flush() {
                calls.push("flush");
                throw Error("fixture disk failure");
            }
        },
        async flushWindowBounds() {
            calls.push("bounds");
        }
    });
    const quit = once(app, "quit-finished");
    app.quit = () => {
        calls.push("quit");
        app.emit("will-quit", { preventDefault: () => assert.fail("quit was already settled") });
        app.emit("quit-finished");
    };
    let prevented = 0;
    app.emit("will-quit", { preventDefault: () => prevented++ });
    app.emit("will-quit", { preventDefault: () => prevented++ });
    await quit;
    assert.equal(prevented, 2);
    assert.deepEqual(calls, ["shutdown", "error", "flush", "bounds", "quit"]);
});
async function temporary(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cfw-log-test-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return root;
}
test("main log locations follow the application directories", () => {
    assert.equal(
        applicationLogPath(path.posix, "darwin", "/home/user", "/user-data", "CFW"),
        "/home/user/Library/Logs/CFW/main.log"
    );
    assert.equal(
        applicationLogPath(path.win32, "win32", "C:\\Users\\u", "C:\\AppData\\CFW", "CFW"),
        "C:\\AppData\\CFW\\logs\\main.log"
    );
    assert.equal(
        applicationLogPath(path.posix, "linux", "/home/user", "/user-data", "CFW"),
        "/user-data/logs/main.log"
    );
});
test("writes are ordered, redacted on both transports, rotated and flushed on close", async (t) => {
    const root = await temporary(t);
    const file = path.join(root, "logs", "main.log");
    const console = consoleFixture();
    const logger = new AsyncApplicationLog({
        fs,
        path,
        file,
        console,
        maxBytes: 40,
        getSensitiveValues: () => ["secret"]
    });
    logger.transports.file.format = (message) => String(message.data[0]);
    logger.info("first secret");
    logger.error("second secret");
    logger.warn("third secret");
    await logger.close();
    assert.equal(await fs.readFile(file, "utf8"), "third <redacted>\n");
    assert.equal(
        await fs.readFile(path.join(root, "logs", "main.old.log"), "utf8"),
        "first <redacted>\nsecond <redacted>\n"
    );
    assert.ok(!JSON.stringify(console.messages).includes("secret"));
    logger.info("after close");
    assert.equal(console.messages.length, 3);
});
test("GUI log splits queued messages by local day and archives a previous session", async (t) => {
    const root = await temporary(t);
    const file = path.join(root, "main.log");
    const old = new Date(2025, 11, 30, 10);
    await fs.writeFile(file, "previous");
    await fs.utimes(file, old, old);
    let now = new Date(2025, 11, 31, 23, 59, 59);
    const logger = new AsyncApplicationLog({ fs, path, file, console: consoleFixture(), now: () => now });
    logger.transports.file.format = (message) => String(message.data[0]);
    logger.info("yesterday");
    now = new Date(2026, 0, 1);
    logger.info("today");
    await logger.close();
    assert.equal(await fs.readFile(path.join(root, "main.2025-12-30.log"), "utf8"), "previous");
    assert.equal(await fs.readFile(path.join(root, "main.2025-12-31.log"), "utf8"), "yesterday\n");
    assert.equal(await fs.readFile(file, "utf8"), "today\n");
});

test("GUI retention waits for saved settings, trims sparse archives and expires only an old size backup", async (t) => {
    const root = await temporary(t);
    const file = path.join(root, "main.log");
    const backup = path.join(root, "main.old.log");
    const old = new Date(2026, 0, 5, 9);
    const now = new Date(2026, 0, 15, 12);
    await fs.writeFile(file, "prior session");
    await fs.utimes(file, old, old);
    await fs.writeFile(backup, "backup");
    await fs.utimes(backup, old, old);
    const kept = [
        "main.2026-01-12.log",
        "main.2026-01-14.log",
        "main.2025-02-30.log",
        "main.2026-02-01.log",
        "other.log",
        "2000-01-01-000000.log"
    ];
    for (const name of [...kept, "main.2025-12-01.log"]) await fs.writeFile(path.join(root, name), "keep");
    const logger = new AsyncApplicationLog({
        fs,
        path,
        file,
        console: consoleFixture(),
        now: () => now,
        deferRetention: true
    });
    logger.info("today");
    await logger.flush();
    const previous = path.join(root, "main.2026-01-05.log");
    assert.equal(await fs.readFile(previous, "utf8"), "prior session");
    logger.setLogRetentionDays(14);
    await logger.flush();
    await assert.rejects(fs.stat(path.join(root, "main.2025-12-01.log")), { code: "ENOENT" });
    assert.equal(await fs.readFile(previous, "utf8"), "prior session");
    assert.equal(await fs.readFile(backup, "utf8"), "backup");
    logger.setLogRetentionDays(3);
    await logger.close();
    assert.deepEqual((await fs.readdir(root)).sort(), [...kept, "main.log"].sort());
    assert.match(await fs.readFile(file, "utf8"), /today/);
});

test("GUI retention checks idle logs and respects a longer setting even during an in-flight scan", async (t) => {
    const root = await temporary(t);
    const archive = path.join(root, "main.2026-01-01.log");
    await fs.writeFile(archive, "archived");
    let now = new Date(2026, 0, 10);
    let scans = 0;
    const logger = new AsyncApplicationLog({
        fs: {
            ...fs,
            async readdir(...args) {
                if (++scans === 1) logger.setLogRetentionDays(14);
                return fs.readdir(...args);
            }
        },
        path,
        file: path.join(root, "main.log"),
        console: consoleFixture(),
        now: () => now
    });
    logger.setLogRetentionDays(2);
    await logger.flush();
    assert.equal(await fs.readFile(archive, "utf8"), "archived");
    logger.setLogRetentionDays(14);
    await logger.flush();
    assert.equal(scans, 2, "unrelated settings changes must not scan the directory");
    now = new Date(2026, 0, 16);
    logger.cleanupLogs();
    await logger.close();
    assert.deepEqual(await fs.readdir(root), []);
});

test("log cleanup skips redirected directories, links, unrelated files and busy archives", async (t) => {
    const root = await temporary(t);
    const logs = path.join(root, "logs");
    const outside = path.join(root, "elsewhere");
    const archive = "main.2000-01-01.log";
    const busy = "main.2000-01-02.log";
    const link = "main.2000-01-03.log";
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, archive), "outside");
    await fs.symlink(outside, logs, "junction");
    const attempts = [];
    const logger = new AsyncApplicationLog({
        fs: {
            ...fs,
            async unlink(file) {
                attempts.push(path.basename(file));
                if (path.basename(file) === busy) throw Error("busy");
                await fs.unlink(file);
            }
        },
        path,
        file: path.join(logs, "main.log"),
        console: consoleFixture()
    });
    logger.cleanupLogs();
    await logger.flush();
    assert.deepEqual(attempts, []);
    await fs.unlink(logs);
    await fs.mkdir(logs);
    if (process.platform === "win32") await fs.symlink(outside, path.join(logs, link), "junction");
    else await fs.symlink(path.join(outside, archive), path.join(logs, link));
    for (const name of [archive, busy, "notes.log"]) await fs.writeFile(path.join(logs, name), "fixture");
    logger.cleanupLogs();
    await logger.close();
    assert.deepEqual(attempts.sort(), [archive, busy]);
    assert.deepEqual((await fs.readdir(logs)).sort(), [busy, link, "notes.log"]);
    assert.equal(await fs.readFile(path.join(outside, archive), "utf8"), "outside");
});

test("a GUI directory replaced during enumeration cannot inherit deletion of the old listing", async (t) => {
    const root = await temporary(t);
    const logs = path.join(root, "logs");
    const archive = path.join(logs, "main.2000-01-01.log");
    await fs.mkdir(logs);
    await fs.writeFile(archive, "old");
    const logger = new AsyncApplicationLog({
        fs: {
            ...fs,
            async readdir(...args) {
                const entries = await fs.readdir(...args);
                await fs.rename(logs, path.join(root, "previous"));
                await fs.mkdir(logs);
                await fs.writeFile(archive, "replacement");
                return entries;
            }
        },
        path,
        file: path.join(logs, "main.log"),
        console: consoleFixture()
    });
    logger.cleanupLogs();
    await logger.close();
    assert.equal(await fs.readFile(archive, "utf8"), "replacement");
});

test("a synchronous pipe failure leaves the other transport, file redaction and order intact", async (t) => {
    const root = await temporary(t);
    const file = path.join(root, "main.log");
    const console = consoleFixture();
    let calls = 0;
    console.info = () => {
        calls++;
        throw Object.assign(Error("private console failure"), { code: "EPIPE" });
    };
    const log = new AsyncApplicationLog({ fs, path, file, console, getSensitiveValues: () => ["placeholder"] });
    log.transports.file.format = (entry) => entry.data[0];
    log.info("first placeholder");
    log.debug("second");
    log.info("third");
    log.warn("last placeholder");
    await log.close();
    assert.equal(calls, 1);
    assert.equal(await fs.readFile(file, "utf8"), "first <redacted>\nsecond\nthird\nlast <redacted>\n");
    assert.deepEqual(console.messages, [["warn", "last <redacted>"]]);
});

test("a broken warning pipe cannot reject file failure or overflow cleanup", async () => {
    for (const fault of ["file", "overflow"]) {
        const console = consoleFixture();
        const warnings = [];
        console.warn = (message) => {
            warnings.push(message);
            throw Object.assign(Error("private warning failure"), { code: "EPIPE" });
        };
        const log = new AsyncApplicationLog({
            path,
            file: "unused",
            console,
            capacity: 1,
            fs: {
                mkdir: async () => {
                    if (fault === "file") throw Error("private disk failure");
                },
                stat: async () => ({ size: 0, mtime: new Date() }),
                appendFile: async () => {}
            }
        });
        log.info("one");
        if (fault === "overflow") log.info("two");
        await log.close();
        assert.deepEqual(warnings, [
            fault === "file" ? "Could not write application log" : "Application log queue overflow"
        ]);
    }
});

test("only a standard pipe write failure is handled, including the final callback after log close", async (t) => {
    const root = await temporary(t);
    const file = path.join(root, "main.log");
    const broken = () => Object.assign(Error("closed"), { code: "EPIPE", syscall: "write" });
    const other = Object.assign(Error("storage"), { code: "EIO" });
    for (const fault of ["after-close", "no-event", "other", "unrelated", "observer"]) {
        const stdout = new EventEmitter();
        const stderr = new EventEmitter();
        const runtime = Object.assign(new EventEmitter(), { stdout, stderr });
        const callbacks = [];
        const output = consoleFixture();
        output.info = () => callbacks.push((error) => stdout.emit("error", error));
        const observed = [];
        if (fault === "observer") stdout.once("error", (value) => observed.push(value));
        const release = watchMainOutput(runtime);
        watchMainOutput(runtime);
        assert.equal(runtime.listenerCount("exit"), 1);
        assert.equal(stdout.listenerCount("error"), fault === "observer" ? 2 : 1);
        const log = new AsyncApplicationLog({ fs, path, file, console: output, streams: runtime });
        log.info("line");
        await log.close();
        assert.equal(callbacks.length, 1);
        const error = fault === "other" ? other : broken();
        const finish = callbacks.shift();
        if (fault === "other" || fault === "unrelated") {
            if (fault === "unrelated") finish(error);
            assert.throws(
                () => finish(other),
                (value) => value === other
            );
        } else if (fault !== "no-event") finish(error);
        await new Promise((resolve) => setImmediate(resolve));
        runtime.emit("exit");
        release();
        assert.equal(stdout.listenerCount("error"), 0);
        assert.equal(stderr.listenerCount("error"), 0);
        assert.equal(runtime.listenerCount("exit"), 0);
        assert.throws(
            () => stdout.emit("error", error),
            (value) => value === error
        );
        assert.deepEqual(observed, fault === "observer" ? [error] : []);
    }
    const console = consoleFixture();
    console.info = () => {
        throw other;
    };
    const log = new AsyncApplicationLog({ fs, path, file, console });
    assert.throws(
        () => log.info("line"),
        (error) => error === other
    );
    await log.close();
});

test("output protection leaves terminals, unrelated errors, warnings and existing listeners untouched", () => {
    const stdout = Object.assign(new EventEmitter(), { isTTY: true });
    const stderr = new EventEmitter();
    const runtime = Object.assign(new EventEmitter(), { stdout, stderr });
    const release = watchMainOutput(runtime);
    assert.equal(stdout.listenerCount("error"), 1);
    const terminal = consoleFixture();
    const log = createApplicationConsole(terminal, runtime);
    log.info("healthy", 1);
    log.debug("visible", 2);
    stdout.emit("error", Object.assign(Error("closed"), { code: "EPIPE", syscall: "write" }));
    log.info("closed");
    log.error("other side", 3);
    assert.deepEqual(terminal.messages, [
        ["info", "healthy", 1],
        ["debug", "visible", 2],
        ["error", "other side", 3]
    ]);
    assert.equal(runtime.listenerCount("warning"), 0);
    assert.equal(runtime.listenerCount("uncaughtException"), 0);
    assert.equal(runtime.listenerCount("unhandledRejection"), 0);
    const observed = [];
    for (const values of [{ code: "EPIPE" }, { code: "EPIPE", syscall: "read" }, { code: "EIO", syscall: "write" }]) {
        const error = Object.assign(Error("unrelated"), values);
        for (const stream of [stdout, stderr])
            assert.throws(
                () => stream.emit("error", error),
                (cause) => cause === error
            );
        stderr.once("error", (cause) => observed.push(cause));
        stderr.emit("error", error);
        assert.equal(observed.at(-1), error);
    }
    const regular = (error) => observed.push(error);
    stderr.on("error", regular);
    release();
    assert.equal(stdout.listenerCount("error"), 0);
    assert.deepEqual(stderr.listeners("error"), [regular]);
    assert.equal(runtime.listenerCount("exit"), 0);
});

test("queue is bounded and write failures do not reject flush or expose errors", async () => {
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const console = consoleFixture();
    const logger = new AsyncApplicationLog({
        fs: {
            ...fs,
            mkdir: async () => {
                await gate;
                throw Error("secret");
            }
        },
        path,
        file: "/fixture/main.log",
        console,
        capacity: 2
    });
    for (let i = 0; i < 10; i++) logger.info("message %d", i);
    const flush = logger.flush();
    release();
    await flush;
    assert.ok(console.messages.some((entry) => entry[1] === "Application log queue overflow"));
    assert.ok(console.messages.some((entry) => entry[1] === "Could not write application log"));
    assert.ok(!JSON.stringify(console.messages).includes("secret"));
    await logger.close();
});
