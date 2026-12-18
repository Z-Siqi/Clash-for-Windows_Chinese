"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { sourceImports, assertSourceBoundaries } = require("../helpers/source-boundaries");
const root = path.resolve(__dirname, "../../main/src");

test("boundary inspection recognizes CommonJS whitespace, comments, templates, concatenation and resolution", () => {
    for (const expression of [
        'require ( "../../renderer/features/renderer-ui/router" )',
        'require /* dependency */ ("../../renderer/features/renderer-ui/router")',
        "require(`../../renderer/features/renderer-ui/router`)",
        'require("../../renderer/" + "features/renderer-ui/router")',
        'require.resolve("../../renderer/features/renderer-ui/router")',
        'require["resolve"]("../../renderer/features/renderer-ui/router")'
    ])
        assert.throws(
            () => assertSourceBoundaries(root, path.join(root, "main/core/probe.js"), expression),
            /crosses process/
        );
    assert.throws(
        () => assertSourceBoundaries(root, path.join(root, "shared/core/probe.js"), 'require ( "vue" )'),
        /framework-neutral/
    );
    assert.throws(() => sourceImports("require(selectedModule)"), /statically inspectable/);
    assert.deepEqual(sourceImports('/* require("decoy") */ const x = "require(\\"decoy\\")"; require("node:fs")'), [
        "node:fs"
    ]);
});

test("boundary inspection preserves process-local and shared policy imports", () => {
    assert.doesNotThrow(() =>
        assertSourceBoundaries(
            root,
            path.join(root, "main/core/probe.js"),
            'require("../../shared/core/network/certificate-request-options")'
        )
    );
    assert.doesNotThrow(() =>
        assertSourceBoundaries(root, path.join(root, "workers/utility/probe.js"), 'require("node:fs")')
    );
    assert.throws(
        () =>
            assertSourceBoundaries(
                root,
                path.join(root, "workers/browser/probe.js"),
                'require("../utility/script-worker")'
            ),
        /crosses process/
    );
});

test("directory imports follow their real CommonJS entry before checking ownership", (t) => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-boundary-imports-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const directory = path.join(temporary, "main/core/group");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "index.js"), "module.exports = {};");
    const file = path.join(temporary, "main/core/probe.js");
    assert.doesNotThrow(() => assertSourceBoundaries(temporary, file, 'require("./group")'));
    const target = path.join(temporary, "renderer/features/probe/index.js");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "module.exports = {};");
    fs.writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({ main: "../../../renderer/features/probe" })
    );
    // A fresh folder avoids Node's directory-resolution cache from the index probe above.
    fs.renameSync(directory, `${directory}-redirect`);
    assert.throws(() => assertSourceBoundaries(temporary, file, 'require("./group-redirect")'), /crosses process/);
});
