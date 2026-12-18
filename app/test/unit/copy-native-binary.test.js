"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { copyNativeBinary } = require("../fixtures/copy-native-binary");

test("native core fixtures make a temporary executable without changing source assets", (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-native-copy-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const source = path.join(directory, "packaged-core");
    fs.writeFileSync(source, Buffer.from([0, 1, 2, 255]), { mode: 0o644 });
    const originalMode = fs.statSync(source).mode;
    const output = path.join(directory, "profile");
    fs.mkdirSync(output);
    const binary = copyNativeBinary(source, output);
    assert.equal(path.dirname(binary), output);
    assert.notEqual(binary, source);
    assert.deepEqual(fs.readFileSync(binary), fs.readFileSync(source));
    assert.equal(fs.statSync(source).mode, originalMode);
    if (process.platform !== "win32") {
        assert.equal(fs.statSync(source).mode & 0o777, 0o644);
        assert.equal(fs.statSync(binary).mode & 0o777, 0o755);
    }
});
