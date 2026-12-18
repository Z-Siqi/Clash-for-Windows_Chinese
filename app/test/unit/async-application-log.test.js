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
