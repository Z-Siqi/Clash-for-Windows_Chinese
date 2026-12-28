"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const prettier = require("prettier");
const { checkQuality, checkTypePolicy } = require("../../../scripts/check-quality");

test("the full test command lists every file without repeating the checkout path", async () => {
    const root = path.resolve(__dirname, "../../..");
    const runner = fs.readFileSync(path.join(root, "scripts/run-test-group.js"), "utf8");
    const calls = [];
    const modules = {
        "node:fs": fs,
        "node:path": path,
        "node:os": os,
        "node:child_process": {
            spawnSync(binary, args, options) {
                calls.push({ binary, args: [...args], cwd: options.cwd });
                return { status: 1 };
            }
        },
        "./build/mihomo-dependency": { prepareMihomo() {} },
        "./build/native-assets": { prepareNativeAssets() {} },
        "./build/runtime-dependencies": { prepareRuntimeDependencies() {} }
    };
    const host = { argv: ["node", "run-test-group.js", "all"], execPath: process.execPath, platform: "win32", env: {} };
    await require("node:vm").runInNewContext(runner, {
        __dirname: path.join(root, "scripts"),
        process: host,
        require: (name) => modules[name]
    });
    assert.equal(calls.length, 1);
    assert.equal(host.exitCode, 1);
    const [{ binary, args, cwd }] = calls;
    assert.equal(binary, process.execPath);
    assert.equal(cwd, root);
    assert.deepEqual(args.slice(0, 2), ["--test", "--test-concurrency=1"]);
    const files = args.slice(2);
    assert.ok(
        files.every((file) => !path.isAbsolute(file)),
        "the checkout path must not be repeated per file"
    );
    const expected = [];
    for (const group of ["architecture", "integration", "unit"]) {
        const directory = path.join(root, "app", "test", group);
        for (const file of fs.readdirSync(directory).sort())
            if (file.endsWith(".test.js")) expected.push(path.join(directory, file));
    }
    const resolved = files.map((file) => path.resolve(cwd, file));
    assert.deepEqual(resolved, expected);
});

test("new readable templates receive formatting and syntax checks without a Git baseline", async (context) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-template-quality-"));
    context.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    const folder = path.join(repository, "app/main/src/renderer/features/counter");
    for (const directory of [
        folder,
        path.join(repository, "scripts"),
        path.join(repository, "app/test"),
        path.join(repository, "types")
    ])
        fs.mkdirSync(directory, { recursive: true });
    const file = path.join(folder, "view.template.html");
    fs.writeFileSync(
        file,
        await prettier.format('<button @click="increment">{{ count }}</button>', { filepath: file })
    );
    await checkQuality({ repository });
    const declaration = path.join(repository, "types", "counter.d.ts");
    fs.writeFileSync(declaration, "export type Count=number;");
    await assert.rejects(checkQuality({ repository }), /counter\.d\.ts: run Prettier/);
    fs.writeFileSync(declaration, "export type Count = number;\n");
    await checkQuality({ repository });
    fs.writeFileSync(file, '<button       @click="increment"     >count</button>');
    await assert.rejects(checkQuality({ repository }), /run Prettier/);
    fs.writeFileSync(file, "<p>{{");
    await assert.rejects(checkQuality({ repository, mode: "types" }));
});

test("all authored modules require explicit checking and reject suppressions", () => {
    assert.match(checkTypePolicy("old.js", "const x = 1;")[0], /@ts-check/);
    assert.deepEqual(checkTypePolicy("new.js", "// @ts-check\nconst x = 1;"), []);
    assert.match(checkTypePolicy("new.js", "// @ts-check\n// @ts-ignore\nconst x = 1;")[0], /suppress/);
    assert.match(checkTypePolicy("new.js", "// @ts-check\n/** @param {any} value */")[0], /unknown/);
    assert.match(checkTypePolicy("new.js", "const misleading = `\n// @ts-check\n`;")[0], /@ts-check/);
    assert.deepEqual(checkTypePolicy("new.js", "// @ts-check\nconst example = '// @ts-ignore';"), []);
});

test("portable lint rejects empty catches, mutable constants and duplicate keys", (t) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-lint-policy-"));
    t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    fs.mkdirSync(path.join(repository, "app/main/src"), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "../../../biome.json"), path.join(repository, "biome.json"));
    fs.writeFileSync(
        path.join(repository, "app/main/src/quality-probe.js"),
        '"use strict"; try { throw Error(); } catch (_error) {} let value = 1; console.log(value); const obj = { x: 1, x: 2 };'
    );
    const result = spawnSync(process.execPath, [require.resolve("@biomejs/biome/bin/biome"), "lint", "app/main/src"], {
        cwd: repository,
        encoding: "utf8",
        windowsHide: true
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /noEmptyBlockStatements/);
    assert.match(result.stderr, /useConst/);
    assert.match(result.stderr, /noDuplicateObjectKeys/);
});

test("a stale baseline cannot exempt unchecked or unformatted modules in an archive", async (t) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-quality-archive-"));
    t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    for (const dir of ["app/main/src", "app/test", "scripts", "types"])
        fs.mkdirSync(path.join(repository, dir), { recursive: true });
    const file = "app/main/src/old.js";
    fs.writeFileSync(
        path.join(repository, "quality-baseline.json"),
        JSON.stringify({ unchecked: [file], format: { [file]: "" } })
    );
    fs.writeFileSync(path.join(repository, file), "const first={ x:1 };\n");
    await assert.rejects(checkQuality({ repository, mode: "types" }), /@ts-check/);
    await assert.rejects(checkQuality({ repository, mode: "format" }), /run Prettier/);
    fs.writeFileSync(path.join(repository, file), "// @ts-check\nconst first = { x: 1 };\n");
    await checkQuality({ repository });
});

test("strict checking is enabled for every application directory", () => {
    const ts = require("typescript");
    const root = path.resolve(__dirname, "../../..");
    const config = require("../../../jsconfig.json");
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root);
    assert.equal(parsed.options.strict, true);
    assert.equal(parsed.options.checkJs, true);
    assert.equal(parsed.options.skipLibCheck, false);
    const included = new Set(parsed.fileNames.map((file) => path.resolve(file)));
    for (const dir of ["app/main/src", "types"])
        for (const file of require("../../../scripts/check-quality").sourceFiles(dir))
            if (file.endsWith(".js") || file.endsWith(".d.ts")) assert.ok(included.has(path.resolve(root, file)), file);
});
