"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("the renderer ships a single pinned Vue 3 runtime and native component contracts", () => {
    const root = path.resolve(__dirname, "../../..");
    const source = path.join(root, "app/main/src/renderer");
    const renderer = fs.readFileSync(path.join(source, "entry/start-renderer.js"), "utf8");
    const dependencies = require(path.join(root, "package.json")).devDependencies;
    assert.equal(dependencies.vue, require("vue").version);
    assert.match(dependencies.vue, /^3\.\d+\.\d+$/);
    assert.match(renderer, /require\("vue"\)/);
    assert.match(renderer, /version: displayVersion\(\)/);
    const manifest = require(path.join(root, "app/build/generated/renderer/manifest.json"));
    assert.equal(manifest.inputs.filter((file) => /\/vue\/dist\//.test(file)).length, 1);
    for (const file of manifest.inputs.filter((file) => file.startsWith("app/main/src/renderer/"))) {
        const code = fs.readFileSync(path.join(root, file), "utf8");
        assert.doesNotMatch(
            code,
            /\._self\._c|\.\$(?:createElement|listeners|set|delete)\b|Vue\.(?:prototype|extend|use)\b/,
            file
        );
    }
});
