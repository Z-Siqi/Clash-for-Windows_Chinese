"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { treeFingerprint, lockIdentity } = require("../../../scripts/build/runtime-dependencies");
const { parse } = require("@babel/parser");

const root = path.resolve(__dirname, "../../..");
const manifest = require("../../main/runtime-dependencies-manifest.json");

test("each declared runtime dependency has an authored runtime consumer", () => {
    const used = new Set();
    function visit(node) {
        if (!node || typeof node !== "object") return;
        let specifier;
        if (
            node.type === "ImportDeclaration" ||
            node.type === "ExportNamedDeclaration" ||
            node.type === "ExportAllDeclaration"
        )
            specifier = node.source?.value;
        if (
            node.type === "CallExpression" &&
            node.callee?.type === "Identifier" &&
            node.callee.name === "require" &&
            node.arguments[0]?.type === "StringLiteral"
        )
            specifier = node.arguments[0].value;
        if (typeof specifier === "string" && !specifier.startsWith(".") && !specifier.startsWith("/"))
            used.add(specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]);
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value === "object") visit(value);
        }
    }
    function scan(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) scan(file);
            else if (entry.name.endsWith(".js"))
                visit(parse(fs.readFileSync(file, "utf8"), { sourceType: "unambiguous" }));
        }
    }
    scan(path.join(root, "app/main/src"));
    assert.deepEqual(
        Object.keys(require("../../main/package.json").dependencies).filter((dependency) => !used.has(dependency)),
        [],
        "Runtime packages must have actual authored consumers, not dead factory wiring"
    );
});

test("runtime source is exactly the locked reviewed patched tree on every platform and in source archives", () => {
    assert.equal(
        lockIdentity(require("../../main/package.json"), require("../../main/package-lock.json")),
        manifest.lockSha256
    );
    assert.deepEqual(treeFingerprint(path.join(root, "app/main/node_modules")), manifest.patchedTree);
    assert.equal(manifest.patches.length, 1);
    assert.equal(manifest.patches[0].file, "@vscode/sudo-prompt/index.js");
    assert.equal(manifest.patches[0].changes.length, 2);
    assert.deepEqual(manifest.packagingOmissions, ["combined-stream/yarn.lock"]);
});

test("generated runtime dependency bytes cannot reenter the source index", (context) => {
    try {
        const repository = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true
        }).trim();
        if (fs.realpathSync(repository) !== fs.realpathSync(root))
            return context.skip("Source archive has no index; runtime tree pin remains checked");
        const files = execFileSync("git", ["ls-files", "--", "app/main/node_modules"], {
            cwd: root,
            encoding: "utf8",
            windowsHide: true
        }).trim();
        assert.equal(files, "");
    } catch (error) {
        if (error.code === "ERR_ASSERTION") throw error;
        context.skip("Source archive has no index; runtime tree pin remains checked");
    }
});
