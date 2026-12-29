"use strict";

require("../fixtures/vue-dom");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const esbuild = require("esbuild");
const { spawnSync } = require("node:child_process");
const { mountView } = require("../fixtures/mount-view");
const { installCompiledTemplates } = require("../fixtures/compiled-templates");
const {
    VueTemplateCompiler,
    vueTemplatePlugin,
    templateCompilerInputs
} = require("../../../scripts/build/vue-templates");

test("the Vue DOM fixture round-trips HTML text with unpaired UTF-16 units and valid pairs", () => {
    const label = "A\udc00\udc01 & \ud83d\ude00";
    const element = document.createElement("div");
    element.textContent = label;
    const copy = document.createElement("div");
    copy.innerHTML = element.innerHTML;
    assert.equal(copy.textContent, label);
});

function fixture(context) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-vue-template-"));
    const rendererRoot = path.join(root, "app/main/src/renderer");
    const folder = path.join(rendererRoot, "features/counter");
    fs.mkdirSync(folder, { recursive: true });
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, rendererRoot, folder };
}

test("template metadata finds inactive branches, static keys and events while excluding loop locals", (t) => {
    const state = fixture(t);
    const file = path.join(state.folder, "view.template.html");
    fs.writeFileSync(
        file,
        '<section v-if="visible"><button v-for="item in rows" @click="select(item)">{{ item.id }} {{ viewModel?.title }} {{ labels[&quot;missing&quot;]() }}</button></section>'
    );
    const { contextFields } = new VueTemplateCompiler(state).compileFile(file);
    assert.deepEqual(contextFields, [
        "labels",
        "labels.missing",
        "rows",
        "select",
        "viewModel",
        "viewModel.title",
        "visible"
    ]);
});

test("direct Node imports use the same compiled Vue render body for events, models, lists and slots", async (context) => {
    const state = fixture(context);
    const file = path.join(state.folder, "view.template.html");
    fs.writeFileSync(
        file,
        '<section><input v-model="name"><button @click="increment">{{ count }} {{ name }}</button><span v-for="item in items" :key="item">{{ item }}</span><slot name="detail">fallback</slot></section>'
    );
    const restore = installCompiledTemplates(state);
    context.after(restore);
    const { render } = require(file);
    const compiled = new VueTemplateCompiler(state).compileFile(file);
    assert.ok(compiled.commonJs.includes(render.toString()));
    assert.deepEqual(compiled.map.sources, ["features/counter/view.template.html"]);
    const wrapper = mountView({
        render,
        data: () => ({ name: "first", count: 0, items: ["one", "two"] }),
        methods: {
            increment() {
                this.count++;
            }
        }
    });
    await wrapper.find("input").setValue("second");
    await wrapper.find("button").trigger("click");
    assert.equal(wrapper.find("button").text(), "1 second");
    assert.deepEqual(
        wrapper.findAll("span").map((item) => item.text()),
        ["one", "two"]
    );
    assert.equal(wrapper.text().endsWith("fallback"), true);
    wrapper.unmount();
    delete require.cache[require.resolve(file)];
    fs.writeFileSync(file, "<p>changed</p>");
    assert.notEqual(require(file).render, render);
    delete require.cache[require.resolve(file)];
});

test("plain node --test loads a source page through the shared fixture without esbuild", (context) => {
    const state = fixture(context);
    fs.writeFileSync(path.join(state.folder, "view.template.html"), "<p>{{ count }}</p>");
    const page = path.join(state.folder, "view.js");
    fs.writeFileSync(page, 'module.exports = require("./view.template.html");');
    const child = path.join(state.root, "page.test.js");
    fs.writeFileSync(
        child,
        `
        const assert = require("node:assert/strict");
        const {test} = require("node:test");
        const Module = require("node:module");
        const originalLoad = Module._load;
        Module._load = function(request, ...args) {
            if (request === "esbuild") throw Error("Node template imports must not invoke esbuild");
            return originalLoad.call(this, request, ...args);
        };
        require(${JSON.stringify(require.resolve("../fixtures/compiled-templates"))}).installCompiledTemplates({root:${JSON.stringify(state.root)}});
        test("compiled source page", () => assert.equal(typeof require(${JSON.stringify(page)}).render, "function"));
    `
    );
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", child], {
        encoding: "utf8",
        windowsHide: true,
        env: environment
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /compiled source page/);
});

test("checked JavaScript sees compiled template exports as Vue render functions", (context) => {
    const state = fixture(context);
    const page = path.join(state.folder, "view.js");
    fs.writeFileSync(path.join(state.folder, "view.template.html"), "<p>typed</p>");
    fs.writeFileSync(
        page,
        '// @ts-check\nconst {render} = require("./view.template.html");\n// @ts-expect-error Render functions are not arbitrary untyped values.\nrender.toFixed();\n'
    );
    const typescript = require("typescript");
    const repository = path.resolve(__dirname, "../../..");
    const program = typescript.createProgram([page, path.join(repository, "types/vue-templates.d.ts")], {
        allowJs: true,
        checkJs: true,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: typescript.ScriptTarget.ES2022,
        module: typescript.ModuleKind.CommonJS,
        typeRoots: [path.join(repository, "node_modules/@types")]
    });
    assert.deepEqual(
        typescript
            .getPreEmitDiagnostics(program)
            .map((item) => typescript.flattenDiagnosticMessageText(item.messageText, "\n")),
        []
    );
});

test("compiled static descendants retain component scope attributes", (context) => {
    const state = fixture(context);
    const file = path.join(state.folder, "view.template.html");
    fs.writeFileSync(file, '<section><div class="static"><b>fixed</b></div><span>{{ count }}</span></section>');
    const restore = installCompiledTemplates(state);
    context.after(restore);
    const wrapper = mountView({
        render: require(file).render,
        __scopeId: "data-v-compiled-test",
        data: () => ({ count: 1 })
    });
    for (const node of [wrapper.element, ...wrapper.element.querySelectorAll("*")])
        assert.equal(node.hasAttribute("data-v-compiled-test"), true);
    wrapper.unmount();
    delete require.cache[require.resolve(file)];
});

test("inline templates cannot bypass named IPC auditing", (context) => {
    const state = fixture(context);
    const file = path.join(state.folder, "view.template.html");
    fs.writeFileSync(file, "<button @click=\"ipc.send('window-control', 'minimize')\">blocked</button>");
    const { auditIpcTree } = require("../../../scripts/check-ipc-contracts");
    const results = auditIpcTree(state.rendererRoot, { compiler: new VueTemplateCompiler(state) });
    assert.match(results.flatMap((item) => item.errors).join("\n"), /shared named channel/);
});

test("template compilation validates syntax and invalidates cached bodies after a source edit", (context) => {
    const state = fixture(context);
    const compiler = new VueTemplateCompiler(state);
    const file = path.join(state.folder, "view.template.html");
    fs.writeFileSync(file, "<p>{{ count }}</p>");
    const first = compiler.compileFile(file);
    assert.equal(compiler.compileFile(file), first);
    fs.writeFileSync(file, "<p>{{ name }}</p>");
    const second = compiler.compileFile(file);
    assert.notEqual(first.sha256, second.sha256);
    assert.notEqual(first.code, second.code);
    for (const source of [
        "<p>{{",
        "<script>require('node:fs')</script>",
        "<style>body { color: red }</style>",
        "<p>{{ $parent.value }}</p>",
        "<p>{{ $root.value }}</p>",
        "<p>{{ this['$parent'].value }}</p>"
    ]) {
        fs.writeFileSync(file, source);
        assert.throws(() => compiler.compileFile(file));
    }
});

test("template imports preserve process, infrastructure and feature boundaries", (context) => {
    const state = fixture(context);
    const compiler = new VueTemplateCompiler(state);
    const template = path.join(state.folder, "view.template.html");
    const owner = path.join(state.folder, "view.js");
    fs.writeFileSync(template, "<p>owned</p>");
    fs.writeFileSync(owner, "module.exports = {};");
    assert.doesNotThrow(() => compiler.assertImport(template, owner));
    for (const relative of [
        "app/main/src/main/index.js",
        "app/main/src/renderer/core/adapter.js",
        "app/main/src/renderer/features/other/view.js"
    ]) {
        const file = path.join(state.root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "module.exports = {};");
        assert.throws(() => compiler.assertImport(template, file), /renderer|infrastructure|ownership/i);
    }
    const outside = path.join(state.root, "outside.template.html");
    fs.writeFileSync(outside, "<p>outside</p>");
    assert.throws(() => compiler.compileFile(outside), /maintained renderer/);
});

test("the browser plugin bundles runtime helpers only and records template inputs", async (context) => {
    const state = fixture(context);
    const template = path.join(state.folder, "view.template.html");
    const entry = path.join(state.folder, "view.js");
    fs.writeFileSync(template, '<button @click="increment">{{ count }}</button>');
    fs.writeFileSync(entry, 'module.exports = require("./view.template.html");');
    const result = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        platform: "browser",
        format: "iife",
        write: false,
        metafile: true,
        alias: { vue: require.resolve("vue/dist/vue.runtime.esm-bundler.js") },
        define: {
            "process.env.NODE_ENV": '"production"',
            __VUE_OPTIONS_API__: "true",
            __VUE_PROD_DEVTOOLS__: "false",
            __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false"
        },
        plugins: [vueTemplatePlugin(state)]
    });
    const source = result.outputFiles[0].text;
    assert.doesNotMatch(source, /new Function|compileToFunction|eval\(/);
    const inputs = Object.keys(result.metafile.inputs);
    assert.ok(inputs.some((file) => file.endsWith("view.template.html")));
    assert.ok(inputs.some((file) => file.endsWith("vue.runtime.esm-bundler.js")));
    assert.equal(
        inputs.some((file) => file.includes("compiler-dom") || file.includes("compiler-core")),
        false
    );
    const toolInputs = templateCompilerInputs(path.resolve(__dirname, "../../.."));
    assert.ok(toolInputs.some((file) => file.includes("@vue/compiler-dom/")));
    assert.ok(toolInputs.some((file) => file.includes("@vue/compiler-core/")));
});
