"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { compile } = require("@vue/compiler-dom");
const { parse } = require("@babel/parser");

const COMPILER_VERSION = "3.5.46";
const TEMPLATE_EXTENSION = ".template.html";

function within(directory, filename) {
    const relative = path.relative(directory, filename);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function commonJsTemplate(code, contextFields) {
    const ast = parse(code, { sourceType: "module" });
    const member = (node) => ["MemberExpression", "OptionalMemberExpression"].includes(node?.type);
    const property = (node) => (node.computed ? node.property?.value : node.property?.name);
    function checkContext(node) {
        if (!node || typeof node !== "object") return;
        if (node.type === "Identifier" && ["$parent", "$root"].includes(node.name))
            throw Error("Vue templates require explicit local props and operations");
        if (member(node) && (node.object?.name === "_ctx" || node.object?.type === "ThisExpression")) {
            const field = property(node);
            if (typeof field === "string") contextFields.add(field);
            if (["$parent", "$root"].includes(field))
                throw Error("Vue templates require explicit local props and operations");
        }
        // Record static nested accesses for explicitly supplied render contexts.
        if (member(node) && member(node.object) && node.object.object?.name === "_ctx") {
            const parent = property(node.object),
                field = property(node);
            if (typeof parent === "string" && typeof field === "string") contextFields.add(parent + "." + field);
        }
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach((child) => child?.type && checkContext(child));
            else if (value?.type) checkContext(value);
        }
    }
    checkContext(ast);
    const replacements = [];
    for (const statement of ast.program.body) {
        if (statement.type === "ImportDeclaration") {
            if (
                statement.source.value !== "vue" ||
                statement.specifiers.some((specifier) => specifier.type !== "ImportSpecifier")
            )
                throw Error("Compiled templates may import Vue runtime helpers only");
            const bindings = statement.specifiers.map((specifier) => {
                if (specifier.imported.type !== "Identifier") throw Error("Invalid compiled Vue helper");
                return `${specifier.imported.name}: ${specifier.local.name}`;
            });
            replacements.push({
                start: statement.start,
                end: statement.end,
                source: `const { ${bindings.join(", ")} } = require("vue");`
            });
        } else if (statement.type === "ExportNamedDeclaration") {
            if (statement.declaration?.type !== "FunctionDeclaration" || statement.declaration.id?.name !== "render")
                throw Error("Compiled templates may export their render function only");
            replacements.push({ start: statement.start, end: statement.declaration.start, source: "" });
        }
    }
    for (const replacement of replacements.sort((left, right) => right.start - left.start))
        code = code.slice(0, replacement.start) + replacement.source + code.slice(replacement.end);
    return `${code}\nmodule.exports = { render };\n`;
}

class VueTemplateCompiler {
    #rendererRoot;
    #cache = new Map();

    constructor({
        root = path.resolve(__dirname, "../.."),
        rendererRoot = path.join(root, "app/main/src/renderer")
    } = {}) {
        if (require("@vue/compiler-dom/package.json").version !== COMPILER_VERSION)
            throw Error("Unexpected Vue template compiler version");
        this.#rendererRoot = fs.realpathSync(rendererRoot);
    }

    assertImport(filename, importer) {
        const target = fs.realpathSync(filename);
        if (!filename.endsWith(TEMPLATE_EXTENSION) || !within(this.#rendererRoot, target))
            throw Error("Vue templates must belong to maintained renderer source");
        if (!importer) return;
        const owner = fs.realpathSync(importer);
        if (!within(this.#rendererRoot, owner)) throw Error("Only renderer modules may import Vue templates");
        const relativeOwner = path.relative(this.#rendererRoot, owner).replace(/\\/g, "/");
        const relativeTarget = path.relative(this.#rendererRoot, target).replace(/\\/g, "/");
        const feature = relativeOwner.match(/^features\/([^/]+)\//)?.[1];
        const targetFeature = relativeTarget.match(/^features\/([^/]+)\//)?.[1];
        if (relativeOwner.startsWith("core/") && !relativeTarget.startsWith("core/"))
            throw Error("Renderer infrastructure cannot import feature templates");
        if (feature && !relativeTarget.startsWith("core/") && targetFeature !== feature)
            throw Error("Renderer templates cannot cross feature ownership");
    }

    compileFile(filename) {
        this.assertImport(filename);
        const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        let source;
        try {
            const stat = fs.fstatSync(descriptor);
            if (!stat.isFile() || stat.nlink !== 1) throw Error("Vue template inputs must be ordinary source files");
            source = fs.readFileSync(descriptor, "utf8");
        } finally {
            fs.closeSync(descriptor);
        }
        const digest = crypto.createHash("sha256").update(source).digest("hex");
        const cached = this.#cache.get(filename);
        if (cached?.sha256 === digest) return cached;
        const relative = path.relative(this.#rendererRoot, filename).replace(/\\/g, "/");
        const compiled = compile(source, {
            mode: "module",
            prefixIdentifiers: true,
            // Scope IDs are owned by defineComponent and its existing CSS.
            // Create VNodes during render so even static descendants inherit them.
            hoistStatic: false,
            sourceMap: true,
            filename: relative,
            runtimeModuleName: "vue"
        });
        const contextFields = new Set();
        const result = {
            code: compiled.code,
            commonJs: commonJsTemplate(compiled.code, contextFields),
            contextFields: [...contextFields].sort(),
            map: compiled.map,
            sha256: digest
        };
        this.#cache.set(filename, result);
        return result;
    }
}

function vueTemplatePlugin(options) {
    const compiler = new VueTemplateCompiler(options);
    return {
        name: "precompiled-vue-templates",
        setup(build) {
            build.onResolve({ filter: /\.template\.html$/ }, (args) => {
                const filename = path.resolve(args.resolveDir, args.path);
                compiler.assertImport(filename, args.importer);
                return { path: filename };
            });
            build.onLoad({ filter: /\.template\.html$/ }, (args) => {
                const output = compiler.compileFile(args.path);
                const map = Buffer.from(JSON.stringify(output.map)).toString("base64");
                return {
                    contents: `${output.code}\n//# sourceMappingURL=data:application/json;base64,${map}`,
                    loader: "js",
                    resolveDir: path.dirname(args.path),
                    watchFiles: [args.path]
                };
            });
        }
    };
}

function templateCompilerInputs(root) {
    const files = new Set();
    function collect(current) {
        if (!current || files.has(current.filename)) return;
        files.add(current.filename);
        current.children.forEach(collect);
    }
    collect(require.cache[require.resolve("@vue/compiler-dom")]);
    return [...files].map((file) => path.relative(root, file).replace(/\\/g, "/")).sort();
}

module.exports = { VueTemplateCompiler, vueTemplatePlugin, templateCompilerInputs, TEMPLATE_EXTENSION };
