"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");

function directory(t) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-build-dependency-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return folder;
}

test("test-utils' formatter dependencies retain glob and editorconfig behavior on the portable test runtime", async (t) => {
    const folder = directory(t);
    fs.writeFileSync(
        path.join(folder, ".editorconfig"),
        "root = true\n[*.js]\nindent_style = space\nindent_size = 2\n"
    );
    for (const name of ["one", "two"]) fs.writeFileSync(path.join(folder, `${name}.js`), `const ${name}={value:1};\n`);
    const fromFormatter = createRequire(require.resolve("js-beautify/package.json"));
    const editorconfig = fromFormatter("editorconfig");
    assert.equal((await editorconfig.parse(path.join(folder, "one.js"))).indent_size, 2);
    const cli = path.join(path.dirname(require.resolve("js-beautify/package.json")), "js/bin/js-beautify.js");
    execFileSync(process.execPath, [cli, "--replace", "--editorconfig", "*.js"], {
        cwd: folder,
        stdio: "pipe"
    });
    for (const name of ["one", "two"]) {
        assert.match(fs.readFileSync(path.join(folder, `${name}.js`), "utf8"), /\n {2}value: 1\n/);
    }
});

test(
    "the pinned asar builder packages and reads a real nested asset tree",
    {
        skip: Number(process.versions.node.split(".")[0]) < 22 && "Packaging requires Node 22.12 or newer"
    },
    async (t) => {
        const folder = directory(t);
        const source = path.join(folder, "source");
        fs.mkdirSync(path.join(source, "assets"), { recursive: true });
        fs.writeFileSync(path.join(source, "main.js"), "module.exports = 1;\n");
        fs.writeFileSync(path.join(source, "assets", "fixture.txt"), "packaged fixture");
        const asar = await import("@electron/asar");
        const archive = path.join(folder, "application.asar");
        await asar.createPackage(source, archive);
        assert.equal(asar.extractFile(archive, "assets/fixture.txt").toString(), "packaged fixture");
        assert.ok(asar.listPackage(archive).some((file) => file.replace(/\\/g, "/").endsWith("assets/fixture.txt")));
    }
);
