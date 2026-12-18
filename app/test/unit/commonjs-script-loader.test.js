"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CommonJsScriptLoader } = require("../../main/src/workers/utility/core/runtime/commonjs-script-loader");

test("utility script loading preserves CommonJS relative imports, file identity and asynchronous exports", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-script-loader-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    fs.writeFileSync(path.join(directory, "value.json"), JSON.stringify({ value: 7 }));
    const loader = new CommonJsScriptLoader(directory);
    const loaded = loader.load(
        `exports.parse = async input => ({
        input, value: require('./value.json').value, filename: __filename, directory: __dirname,
        sameRequire: module.require === require
    });`,
        "saved.js"
    );
    assert.deepEqual(await loaded.parse("profile"), {
        input: "profile",
        value: 7,
        filename: path.join(directory, "saved.js"),
        directory,
        sameRequire: true
    });
    const source = "module.exports = { count: 0, run() { return ++this.count; } };";
    assert.equal(loader.load(source).run(), 1);
    assert.equal(loader.load(source).run(), 1, "inline modules do not share mutable exports between jobs");
    assert.throws(() => loader.load("module.exports = (", "invalid.js"), SyntaxError);
});
