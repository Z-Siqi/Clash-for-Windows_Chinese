"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

for (const [closed, warnings = false, terminal = false] of [
    [[]],
    [["stdout"]],
    [["stderr"]],
    [["stdout", "stderr"]],
    [[], true],
    [["stdout", "stderr"], true],
    [["stdout", "stderr"], true, true]
]) {
    test(
        "application log survives parent pipe closure: " +
            (closed.join("+") || "open") +
            (warnings ? " and cleanup warnings" : "") +
            (terminal ? " while reported as a terminal" : ""),
        { timeout: 15000 },
        async (t) => {
            const root = await fs.mkdtemp(path.join(os.tmpdir(), "cfw-log-pipes-"));
            const args = warnings ? [root, "warnings"] : [root];
            if (terminal) args.push("reported-terminal");
            const child = fork(path.join(__dirname, "../fixtures/application-log-pipes.js"), args, {
                silent: true,
                windowsHide: true
            });
            const exited = once(child, "close");
            t.after(async () => {
                if (child.exitCode === null && child.signalCode === null) child.kill();
                await exited;
                await fs.rm(root, { recursive: true, force: true });
            });
            const visible = { stdout: "", stderr: "" };
            let result;
            child.on("message", (message) => {
                if (message !== "ready") result = message;
            });
            assert.equal((await once(child, "message"))[0], "ready");
            await Promise.all(
                ["stdout", "stderr"].map(async (side) => {
                    if (!closed.includes(side)) {
                        child[side].setEncoding("utf8").on("data", (data) => {
                            visible[side] += data;
                        });
                        return;
                    }
                    const stopped = once(child[side], "close");
                    child[side].destroy();
                    await stopped;
                })
            );
            child.send("write");
            assert.deepEqual(await exited, [0, null]);
            assert.equal(result?.ordered, true);
            assert.equal(result.otherWriters, true);
            assert.equal(result.released, true);
            assert.equal(result.warnings, warnings ? 2 : 0);
            for (const side of ["stdout", "stderr"]) {
                assert.equal(result.applicationErrors[side], Number(closed.includes(side)));
                if (warnings && side === "stderr" && closed.includes(side))
                    assert.ok(result.errors[side] > result.applicationErrors[side]);
                else assert.equal(result.errors[side], result.applicationErrors[side]);
                const lines = visible[side].trim().split("\n").filter(Boolean);
                const ids = closed.includes(side) ? [] : side === "stdout" ? [0, 2, 4] : [1, 3, 5];
                const extra = closed.includes(side)
                    ? []
                    : side === "stdout"
                      ? ["set system proxy to false", "set system proxy to false"]
                      : ["System proxy operation failed { code: 'EACCES' }", "CFW_FIREWALL_STATUS_FAILED"];
                if (warnings && side === "stderr" && !closed.includes(side)) {
                    const diagnostics = lines.splice(ids.length + extra.length).join("\n");
                    assert.equal(diagnostics.match(/CFW_UPDATE_CLEANUP/g)?.length, 2);
                    assert.equal(diagnostics.includes("private"), false);
                }
                assert.equal(lines.length, ids.length + extra.length);
                assert.equal(
                    extra.every((value, index) => lines[ids.length + index].trim() === value),
                    true
                );
                assert.equal(
                    ids.every((id, index) => lines[index].trim() === "line-" + id + " <redacted>"),
                    true
                );
            }
        }
    );
}
