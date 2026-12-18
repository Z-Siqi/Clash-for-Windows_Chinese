"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { buildRenderer } = require("../../../scripts/build/build-renderer");

test("renderer template edits invalidate the build cache and forced packages retain identical compiled assets", async (context) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-template-build-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const repository = path.resolve(__dirname, "../../..");
    const renderer = path.join(root, "app/main/src/renderer");
    const feature = path.join(renderer, "features/counter");
    for (const directory of [
        feature,
        path.join(root, "app/main/src/shared"),
        path.join(root, "app/main/src/workers/browser"),
        path.join(root, "scripts/build")
    ])
        fs.mkdirSync(directory, { recursive: true });
    for (const relative of ["app/main/src/renderer/styles", "app/main/src/renderer/fonts", "app/main/static"])
        fs.cpSync(path.join(repository, relative), path.join(root, relative), { recursive: true });
    for (const relative of [
        "package-lock.json",
        "scripts/build/build-renderer.js",
        "scripts/build/build-styles.js",
        "scripts/build/asset-cache.js",
        "scripts/build/vue-templates.js"
    ])
        fs.copyFileSync(path.join(repository, relative), path.join(root, relative));
    fs.writeFileSync(path.join(renderer, "index.html"), "<!doctype html><div id=app></div>");
    fs.writeFileSync(
        path.join(renderer, "index.js"),
        'globalThis.compiledView = require("./features/counter/view.template.html").render;'
    );
    fs.writeFileSync(
        path.join(root, "app/main/src/workers/browser/connections-worker.js"),
        "self.onmessage = () => {}; "
    );
    const template = path.join(feature, "view.template.html");
    fs.writeFileSync(template, "<p>{{ first }}</p>");
    const first = await buildRenderer({ root });
    assert.ok(first.manifest.inputs.some((file) => file.endsWith("view.template.html")));
    assert.equal((await buildRenderer({ root })).reused, true);
    fs.writeFileSync(template, "<p>{{ second }}</p>");
    const edited = await buildRenderer({ root });
    assert.equal(edited.reused, undefined);
    assert.notEqual(edited.manifest.sha256, first.manifest.sha256);
    assert.equal((await buildRenderer({ root })).reused, true);
    const packaged = await buildRenderer({ root, force: true });
    assert.deepEqual(packaged.manifest.files, edited.manifest.files);
    assert.equal(
        packaged.manifest.inputs.some((file) => file.includes("compiler-dom") || file.includes("compiler-core")),
        false
    );
});

test("renderer cache preserves production bytes and repairs damaged assets in an isolated build root", async (t) => {
    const buildRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-renderer-cache-"));
    t.after(() => fs.rmSync(buildRoot, { recursive: true, force: true }));
    const cold = await buildRenderer({ buildRoot });
    const warm = await buildRenderer({ buildRoot });
    assert.equal(warm.reused, true);
    assert.deepEqual(warm.manifest, cold.manifest);
    fs.writeFileSync(path.join(warm.output, "renderer.js"), "damaged");
    const repaired = await buildRenderer({ buildRoot });
    assert.equal(repaired.reused, undefined);
    assert.equal(repaired.manifest.sha256, cold.manifest.sha256);
    const forced = await buildRenderer({ buildRoot, force: true });
    assert.equal(forced.reused, undefined);
    assert.deepEqual(forced.manifest.files, cold.manifest.files);
});

test("Monaco cache verifies complete assets and honors clean package builds", (t) => {
    const buildRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-monaco-cache-"));
    t.after(() => fs.rmSync(buildRoot, { recursive: true, force: true }));
    const root = path.resolve(__dirname, "../../..");
    function run(force = false) {
        const result = spawnSync(
            process.execPath,
            [path.join(root, "scripts/build/build-monaco.js"), ...(force ? ["--force"] : [])],
            {
                cwd: root,
                env: { ...process.env, CFW_BUILD_ROOT: buildRoot },
                encoding: "utf8",
                windowsHide: true
            }
        );
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    }
    assert.match(run(), /built/);
    assert.match(run(), /reused/);
    const manifest = JSON.parse(fs.readFileSync(path.join(buildRoot, "generated/monaco/manifest.json")));
    fs.unlinkSync(path.join(buildRoot, "generated/monaco/editor.worker.js"));
    assert.match(run(), /built/);
    assert.match(run(true), /built/);
    assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(buildRoot, "generated/monaco/manifest.json"))).files,
        manifest.files
    );
});
