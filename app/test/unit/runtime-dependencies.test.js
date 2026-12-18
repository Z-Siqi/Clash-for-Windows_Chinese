"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { updateRuntimeDependencies } = require("../../../scripts/build/update-runtime-dependencies");
const {
    treeFingerprint,
    lockIdentity,
    assertRuntimeLock,
    applyRuntimePatches,
    reviewRuntimeDependencies,
    prepareRuntimeDependencies,
    verifyPackagedRuntime
} = require("../../../scripts/build/runtime-dependencies");

const digest = (source) => crypto.createHash("sha256").update(source).digest("hex");
const upstream = "module.exports = 'upstream';\n";
const patched = "module.exports = 'localized';\n";

test("runtime locks cannot import a checkout or a local linked dependency", () => {
    assert.doesNotThrow(() =>
        assertRuntimeLock({ packages: { "": {}, "node_modules/example": { version: "1.0.0" } } })
    );
    for (const [name, record] of [
        ["../..", {}],
        ["node_modules/example", { link: true }],
        ["node_modules/example", { resolved: "file:../../private" }]
    ])
        assert.throws(() => assertRuntimeLock({ packages: { "": {}, [name]: record } }), /Runtime lock cannot/);
});

test("an exact previously reviewed tree upgrades but a local edit to it is preserved", (context) => {
    const state = fixture(context);
    fs.mkdirSync(path.join(state.destination, "example"), { recursive: true });
    const file = path.join(state.destination, "example/index.js");
    fs.writeFileSync(file, "previous reviewed release\n");
    state.manifest.previousTrees = [treeFingerprint(state.destination)];
    fs.writeFileSync(file, "private local edit\n");
    assert.throws(() => prepareRuntimeDependencies(state.options), /Refusing to replace unrecognized/);
    assert.equal(fs.readFileSync(file, "utf8"), "private local edit\n");
    assert.equal(state.installs(), 0);
    fs.writeFileSync(file, "previous reviewed release\n");
    assert.deepEqual(prepareRuntimeDependencies(state.options), { reused: false, files: 1 });
    assert.equal(fs.readFileSync(file, "utf8"), patched);
});

test("review derives fresh locked pins and retains only exact prior trees plus the original legacy pin", (context) => {
    const state = fixture(context);
    const directory = path.join(state.root, "fresh-install");
    fs.mkdirSync(path.join(directory, "example"), { recursive: true });
    fs.writeFileSync(path.join(directory, "example/index.js"), upstream);
    const previous = { sha256: "a".repeat(64), files: 2 };
    const oldManifest = { ...state.manifest, patchedTree: previous, previousTrees: [previous], packagingOmissions: [] };
    const updated = reviewRuntimeDependencies({ directory, manifest: oldManifest, packageJson: {}, lock: {} });
    assert.deepEqual(updated.upstreamTree, state.manifest.upstreamTree);
    assert.deepEqual(updated.patchedTree, state.manifest.patchedTree);
    assert.deepEqual(updated.packagedTree, state.manifest.patchedTree);
    assert.deepEqual(updated.previousTrees, [previous]);
    assert.deepEqual(updated.legacyTree, state.manifest.legacyTree);
    assert.equal(fs.readFileSync(path.join(directory, "example/index.js"), "utf8"), patched);
    assert.throws(
        () =>
            reviewRuntimeDependencies({
                directory,
                manifest: { ...oldManifest, packagingOmissions: ["example/index.js"] },
                packageJson: {},
                lock: {}
            }),
        /packaging metadata/
    );
});

test("the review command publishes a staged lock and pins while preserving active files and concurrent edits", (context) => {
    const state = fixture(context, { legacy: true });
    const manifestFile = path.join(state.root, "app/main/runtime-dependencies-manifest.json");
    fs.writeFileSync(manifestFile, JSON.stringify(state.manifest));
    const updated = updateRuntimeDependencies({
        root: state.root,
        install: state.install,
        updateLock(stage) {
            const file = path.join(stage, "package-lock.json");
            const lock = JSON.parse(fs.readFileSync(file, "utf8"));
            lock.packages[""].license = "MIT";
            fs.writeFileSync(file, JSON.stringify(lock));
        }
    });
    assert.deepEqual(updated.patchedTree, state.manifest.patchedTree);
    assert.equal(
        JSON.parse(fs.readFileSync(path.join(state.root, "app/main/package-lock.json"))).packages[""].license,
        "MIT"
    );
    assert.equal(fs.readFileSync(path.join(state.destination, "legacy.js"), "utf8"), "original\r\n");
    const before = fs.readFileSync(manifestFile);
    assert.throws(
        () =>
            updateRuntimeDependencies({
                root: state.root,
                updateLock() {},
                install(stage) {
                    state.install(stage);
                    fs.appendFileSync(path.join(state.root, "app/main/package-lock.json"), "\n");
                }
            }),
        /inputs changed during installation/
    );
    assert.deepEqual(fs.readFileSync(manifestFile), before);
    assert.deepEqual(fs.readdirSync(path.join(state.root, "app/build/dependencies/runtime-review")), []);
});

function fixture(context, { legacy = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-runtime-dependencies-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const app = path.join(root, "app/main");
    fs.mkdirSync(app, { recursive: true });
    const packageJson = { name: "fixture", version: "1.0.0", dependencies: { example: "1.0.0" } };
    const lock = { name: "fixture", version: "1.0.0", lockfileVersion: 3, packages: { "": packageJson } };
    fs.writeFileSync(path.join(app, "package.json"), JSON.stringify(packageJson));
    fs.writeFileSync(path.join(app, "package-lock.json"), JSON.stringify(lock));
    const reference = path.join(root, "reference");
    fs.mkdirSync(reference);
    fs.writeFileSync(path.join(reference, "legacy.js"), "original\n");
    const legacyTree = treeFingerprint(reference, { legacy: true });
    fs.unlinkSync(path.join(reference, "legacy.js"));
    fs.mkdirSync(path.join(reference, "example"));
    fs.writeFileSync(path.join(reference, "example/index.js"), upstream);
    const upstreamTree = treeFingerprint(reference);
    fs.writeFileSync(path.join(reference, "example/index.js"), patched);
    const patchedTree = treeFingerprint(reference);
    const manifest = {
        version: 1,
        lockSha256: lockIdentity(packageJson, lock),
        upstreamTree,
        patchedTree,
        legacyTree,
        patches: [
            {
                file: "example/index.js",
                upstreamSha256: digest(upstream),
                patchedSha256: digest(patched),
                changes: [{ from: "'upstream'", to: "'localized'" }]
            }
        ]
    };
    const destination = path.join(app, "node_modules");
    if (legacy) {
        fs.mkdirSync(destination);
        fs.writeFileSync(path.join(destination, "legacy.js"), "original\r\n");
    }
    let installs = 0;
    const install = (stage) => {
        installs++;
        fs.mkdirSync(path.join(stage, "node_modules/example"), { recursive: true });
        fs.writeFileSync(path.join(stage, "node_modules/example/index.js"), upstream);
        fs.writeFileSync(path.join(stage, "node_modules/.package-lock.json"), '{"npmReceipt":true}');
    };
    const options = { root, manifest, cacheRoot: path.join(root, "cache"), install };
    return { root, destination, options, install, manifest, installs: () => installs };
}

test("a locked staged tree is patched, verified, published and then reused without npm work", (context) => {
    const state = fixture(context);
    assert.deepEqual(prepareRuntimeDependencies(state.options), { reused: false, files: 1 });
    assert.equal(fs.readFileSync(path.join(state.destination, "example/index.js"), "utf8"), patched);
    assert.equal(fs.existsSync(path.join(state.destination, ".package-lock.json")), false);
    assert.deepEqual(prepareRuntimeDependencies(state.options), { reused: true, files: 1 });
    assert.equal(state.installs(), 1);
});

test("the reviewed legacy tree recognizes Windows CRLF and replaces only its exact known contents", (context) => {
    const state = fixture(context, { legacy: true });
    prepareRuntimeDependencies(state.options);
    assert.equal(fs.existsSync(path.join(state.destination, "legacy.js")), false);
    assert.equal(treeFingerprint(state.destination).sha256, state.manifest.patchedTree.sha256);
});

test("unknown old and current runtime trees are never replaced or silently adopted", (context) => {
    const state = fixture(context, { legacy: true });
    const filename = path.join(state.destination, "private.js");
    fs.writeFileSync(filename, "developer edit");
    assert.throws(() => prepareRuntimeDependencies(state.options), /Refusing to replace unrecognized/);
    assert.equal(state.installs(), 0);
    assert.equal(fs.readFileSync(filename, "utf8"), "developer edit");
    fs.unlinkSync(filename);
    prepareRuntimeDependencies(state.options);
    fs.writeFileSync(filename, "new local edit");
    assert.throws(() => prepareRuntimeDependencies(state.options), /Refusing to replace unrecognized/);
    assert.equal(fs.readFileSync(filename, "utf8"), "new local edit");
});

test("intervening edits after recognition roll back intact instead of being deleted", (context) => {
    const state = fixture(context, { legacy: true });
    assert.throws(
        () =>
            prepareRuntimeDependencies({
                ...state.options,
                install(stage) {
                    state.install(stage);
                    fs.writeFileSync(path.join(state.destination, "legacy.js"), "edited during install");
                }
            }),
        /Refusing to replace unrecognized/
    );
    assert.equal(fs.readFileSync(path.join(state.destination, "legacy.js"), "utf8"), "edited during install");
    assert.equal(fs.existsSync(path.join(state.destination, "example")), false);
});

test("an unrelated destination appearing during retrieval is preserved", (context) => {
    const state = fixture(context);
    assert.throws(() =>
        prepareRuntimeDependencies({
            ...state.options,
            install(stage) {
                state.install(stage);
                fs.mkdirSync(state.destination);
                fs.writeFileSync(path.join(state.destination, "private.js"), "retain");
            }
        })
    );
    assert.equal(fs.readFileSync(path.join(state.destination, "private.js"), "utf8"), "retain");
});

test("an invalid upstream install preserves the old tree and removes only owned staging", (context) => {
    const state = fixture(context, { legacy: true });
    assert.throws(
        () =>
            prepareRuntimeDependencies({
                ...state.options,
                install(stage) {
                    state.install(stage);
                    fs.writeFileSync(path.join(stage, "node_modules/example/index.js"), "unrecognized upstream");
                }
            }),
        /do not match the pinned upstream/
    );
    assert.equal(fs.readFileSync(path.join(state.destination, "legacy.js"), "utf8"), "original\r\n");
    assert.deepEqual(fs.readdirSync(state.options.cacheRoot), []);
});

test("a stale shared cache is rejected without removing its unknown files", (context) => {
    const state = fixture(context);
    prepareRuntimeDependencies(state.options);
    fs.rmSync(state.destination, { recursive: true });
    const artifact = fs.readdirSync(state.options.cacheRoot).find((name) => /^[a-f0-9]{64}$/.test(name));
    const filename = path.join(state.options.cacheRoot, artifact, "node_modules/private.js");
    fs.writeFileSync(filename, "retain stale cache edit");
    assert.throws(() => prepareRuntimeDependencies(state.options), /Refusing to replace unrecognized/);
    assert.equal(fs.readFileSync(filename, "utf8"), "retain stale cache edit");
    assert.equal(fs.existsSync(state.destination), false);
});

test("runtime patches require exact reviewed input and output and are idempotent", (context) => {
    const state = fixture(context);
    const directory = path.join(state.root, "patch-test");
    fs.mkdirSync(path.join(directory, "example"), { recursive: true });
    const filename = path.join(directory, "example/index.js");
    fs.writeFileSync(filename, upstream);
    applyRuntimePatches(directory, state.manifest.patches);
    applyRuntimePatches(directory, state.manifest.patches);
    assert.equal(fs.readFileSync(filename, "utf8"), patched);
    fs.writeFileSync(filename, "local edit");
    assert.throws(() => applyRuntimePatches(directory, state.manifest.patches), /Unrecognized runtime patch input/);
    assert.equal(fs.readFileSync(filename, "utf8"), "local edit");
});

test("packaging checks the complete runtime tree and rejects missing, extra or changed bytes", (context) => {
    const state = fixture(context);
    prepareRuntimeDependencies(state.options);
    assert.equal(verifyPackagedRuntime(state.destination, state.manifest.patchedTree).files, 1);
    const filename = path.join(state.destination, "example/index.js");
    fs.writeFileSync(filename, "changed library");
    assert.throws(
        () => verifyPackagedRuntime(state.destination, state.manifest.patchedTree),
        /differs from its reviewed pin/
    );
    fs.writeFileSync(filename, patched);
    const extra = path.join(state.destination, "unexpected.js");
    fs.writeFileSync(extra, "unexpected");
    assert.throws(
        () => verifyPackagedRuntime(state.destination, state.manifest.patchedTree),
        /differs from its reviewed pin/
    );
    fs.unlinkSync(extra);
    fs.unlinkSync(filename);
    assert.throws(
        () => verifyPackagedRuntime(state.destination, state.manifest.patchedTree),
        /differs from its reviewed pin/
    );
});

test("hardlinked and symlinked dependency files cannot be patched or replaced", (context) => {
    const state = fixture(context, { legacy: true });
    const external = path.join(state.root, "external");
    fs.writeFileSync(external, "original\r\n");
    const filename = path.join(state.destination, "legacy.js");
    fs.unlinkSync(filename);
    fs.linkSync(external, filename);
    assert.throws(() => prepareRuntimeDependencies(state.options), /must not be links/);
    assert.equal(fs.readFileSync(external, "utf8"), "original\r\n");
    fs.unlinkSync(filename);
    const linked = path.join(state.root, "linked-runtime");
    fs.symlinkSync(state.destination, linked, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => treeFingerprint(linked), /must not be links/);
});

test("release version synchronization preserves the dependency key while dependency changes invalidate it", (context) => {
    const state = fixture(context);
    const packageFile = path.join(state.root, "app/main/package.json");
    const lockFile = path.join(state.root, "app/main/package-lock.json");
    const pkg = JSON.parse(fs.readFileSync(packageFile));
    const lock = JSON.parse(fs.readFileSync(lockFile));
    pkg.version = lock.version = lock.packages[""].version = "2.0.0";
    assert.equal(lockIdentity(pkg, lock), state.manifest.lockSha256);
    pkg.dependencies.example = "2.0.0";
    assert.notEqual(lockIdentity(pkg, lock), state.manifest.lockSha256);
});

test(
    "Linux case-distinct inputs cannot produce an ambiguous Windows runtime tree",
    { skip: process.platform === "win32" ? "Windows cannot create case-distinct sibling files" : false },
    (context) => {
        const state = fixture(context);
        const directory = path.join(state.root, "case-test");
        fs.mkdirSync(directory);
        fs.writeFileSync(path.join(directory, "Input.js"), "first");
        if (fs.existsSync(path.join(directory, "input.js"))) return context.skip("Case-insensitive filesystem");
        fs.writeFileSync(path.join(directory, "input.js"), "second");
        assert.throws(() => treeFingerprint(directory), /case collision/);
    }
);
