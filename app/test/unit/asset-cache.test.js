"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cacheMetadata, outputHashes, readCachedBuild } = require("../../../scripts/build/asset-cache");

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-asset-cache-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const output = path.join(root, "generated");
    for (const directory of [output, path.join(root, "src"), path.join(root, "node_modules/example")])
        fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(root, "src/entry.js"), "module.exports = 1;");
    fs.writeFileSync(path.join(root, "node_modules/example/index.js"), "module.exports = 2;");
    fs.writeFileSync(path.join(root, "node_modules/example/unused.js"), "not bundled");
    fs.writeFileSync(path.join(root, "node_modules/example/package.json"), "{}");
    fs.writeFileSync(path.join(root, "package-lock.json"), "{}");
    fs.writeFileSync(path.join(output, "app.js"), "built");
    const inputs = ["src", "package-lock.json"];
    const manifest = {
        files: outputHashes(output),
        cache: cacheMetadata(root, inputs, ["node_modules/example/index.js"])
    };
    fs.writeFileSync(path.join(output, "manifest.json"), JSON.stringify(manifest));
    return { root, output, inputs, manifest };
}

test("asset reuse validates inputs, complete output inventory and forced build requests", (t) => {
    const state = fixture(t);
    assert.deepEqual(readCachedBuild(state), state.manifest);
    assert.equal(readCachedBuild({ ...state, force: true }), null);
    fs.writeFileSync(path.join(state.output, "app.js"), "corrupt");
    assert.equal(readCachedBuild(state), null);
    fs.writeFileSync(path.join(state.output, "app.js"), "built");
    fs.writeFileSync(path.join(state.output, "stale.js"), "unexpected");
    assert.equal(readCachedBuild(state), null);
    fs.unlinkSync(path.join(state.output, "stale.js"));
    fs.unlinkSync(path.join(state.output, "app.js"));
    assert.equal(readCachedBuild(state), null);
});

for (const changed of [
    "src/new.js",
    "src/entry.js",
    "node_modules/example/new.js",
    "node_modules/example/index.js",
    "package-lock.json",
    "node_modules/example/package.json"
]) {
    test(`asset reuse invalidates changed input ${changed}`, (t) => {
        const state = fixture(t);
        fs.writeFileSync(path.join(state.root, changed), "changed");
        assert.equal(readCachedBuild(state), null);
    });
}

test("missing dependency and malformed cache metadata cause a rebuild", (t) => {
    const state = fixture(t);
    fs.rmSync(path.join(state.root, "node_modules/example"), { recursive: true });
    assert.equal(readCachedBuild(state), null);
    fs.writeFileSync(path.join(state.output, "manifest.json"), "{");
    assert.equal(readCachedBuild(state), null);
});

test("unused dependency file contents do not cause redundant asset builds", (t) => {
    const state = fixture(t);
    fs.writeFileSync(path.join(state.root, "node_modules/example/unused.js"), "still not bundled");
    assert.deepEqual(readCachedBuild(state), state.manifest);
});
