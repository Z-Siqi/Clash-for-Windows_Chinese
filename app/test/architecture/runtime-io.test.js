"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { sourceFiles } = require("../../../scripts/check-quality");

const blockingNames = new Set([
    ...Object.keys(fs).filter((name) => name.endsWith("Sync")),
    "execSync",
    "execFileSync",
    "spawnSync",
    "sendSync",
    "showMessageBoxSync",
    "showOpenDialogSync",
    "showSaveDialogSync"
]);

function blockingReferences(source) {
    const tree = ts.createSourceFile("runtime.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const found = [];
    function visit(node) {
        if (
            ts.isIdentifier(node) &&
            blockingNames.has(node.text) &&
            !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
        )
            found.push(node.text);
        if (
            ts.isElementAccessExpression(node) &&
            ts.isStringLiteralLike(node.argumentExpression) &&
            blockingNames.has(node.argumentExpression.text)
        )
            found.push(node.argumentExpression.text);
        ts.forEachChild(node, visit);
    }
    visit(tree);
    return found;
}

test("runtime IO check catches renamed imports and computed access without flagging IPC strings", () => {
    assert.deepEqual(
        blockingReferences(
            'const {readFileSync:read}=require("fs"); child["execSync"]("tool"); const name = "showOpenDialogSync";'
        ),
        ["readFileSync", "execSync"]
    );
});

test("Electron application modules use asynchronous filesystem, process and dialog APIs", () => {
    const failures = [];
    for (const file of sourceFiles("app/main/src").filter((file) => file.endsWith(".js"))) {
        const source = fs.readFileSync(path.join(__dirname, "../../..", file), "utf8");
        for (const name of blockingReferences(source)) failures.push(file + " uses " + name);
    }
    assert.deepEqual(failures, []);
});
