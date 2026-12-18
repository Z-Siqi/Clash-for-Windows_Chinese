"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");

test("real window and log adapters use ordered asynchronous I/O through shutdown", async () => {
    const probe = path.resolve(__dirname, "../fixtures/async-io-observer.js");
    const result = await promisify(execFile)(process.execPath, [probe], { timeout: 15000 });
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Async I/O probe passed\n");
});
