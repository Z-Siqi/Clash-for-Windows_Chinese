"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { preparePackagedSource, assertPackagingNodeVersion } = require("../../../scripts/build/package-application");

test("packaging states its separate Node requirement without raising the portable test minimum", () => {
    for (const version of ["18.20.8", "20.19.0", "22.11.0"])
        assert.throws(() => assertPackagingNodeVersion(version), /22\.12/);
    for (const version of ["22.12.0", "24.0.0", "26.0.0"])
        assert.doesNotThrow(() => assertPackagingNodeVersion(version));
    assert.equal(require("../../../package.json").engines.node, ">=18");
});

test("package assembly refuses the authored application source directory", () => {
    assert.throws(
        () => preparePackagedSource(path.resolve(__dirname, "../../main"), { platform: "win32" }),
        /copied staging directory/
    );
    assert.ok(fs.existsSync(path.resolve(__dirname, "../../main/src/renderer/index.js")));
});

test("packaged source keeps executable process entries and assembles browser assets without legacy aliases", (t) => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-package-layout-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    for (const relative of [
        "src/main/index.js",
        "src/preload/dashboard.js",
        "src/shared/core/policy.js",
        "src/workers/utility/profile-worker.js",
        "src/renderer/index.js",
        "src/workers/browser/connections-worker.js",
        "src/main/index.js",
        "resources/native-assets-manifest.json",
        "static/imgs/logo.png"
    ]) {
        const target = path.join(temporary, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "fixture");
    }
    const generated = path.resolve(__dirname, "../../build/generated");
    preparePackagedSource(
        temporary,
        { platform: "win32" },
        {
            rendererDirectory: path.join(generated, "renderer"),
            monacoDirectory: path.join(generated, "monaco")
        }
    );
    for (const relative of [
        "src/main/index.js",
        "src/preload/dashboard.js",
        "src/shared/core/policy.js",
        "src/workers/utility/profile-worker.js",
        "generated/renderer/index.html",
        "generated/renderer/styles.css",
        "generated/renderer/fonts/MaterialIcons-Regular..woff2",
        "generated/renderer/static/imgs/logo.png",
        "generated/monaco/monaco.css"
    ])
        assert.ok(fs.existsSync(path.join(temporary, relative)), relative);
    for (const relative of ["dist", "src/renderer", "src/workers/browser", "static", "resources"])
        assert.equal(fs.existsSync(path.join(temporary, relative)), false, relative);
});
