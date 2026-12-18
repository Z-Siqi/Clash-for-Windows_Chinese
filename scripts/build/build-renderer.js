"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const esbuild = require("esbuild");
const { cacheMetadata, outputHashes, readCachedBuild } = require("./asset-cache");
const { vueTemplatePlugin, templateCompilerInputs } = require("./vue-templates");

function sha256Buffer(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function emitRendererStyles({ root, buildRoot, output }) {
    await require("./build-styles").buildStyles({ root, buildRoot });
    return fs.readFileSync(path.join(output, "styles.css"));
}

async function buildRenderer({
    root = path.resolve(__dirname, "../.."),
    buildRoot = path.resolve(process.env.CFW_BUILD_ROOT || path.join(root, "app/build")),
    force = false
} = {}) {
    const version = require("esbuild/package.json").version;
    if (version !== "0.28.2") throw new Error("Unexpected renderer builder version");
    const rendererSourceRoot = path.join(root, "app/main/src/renderer");
    const output = path.join(buildRoot, "generated/renderer");
    const cacheInputs = [
        "scripts/build/build-renderer.js",
        "scripts/build/build-styles.js",
        "scripts/build/asset-cache.js",
        "scripts/build/vue-templates.js",
        ...templateCompilerInputs(root),
        "package-lock.json",
        "app/main/src/renderer",
        "app/main/src/shared",
        "app/main/src/workers/browser",
        "app/main/static"
    ];
    const cached = readCachedBuild({ root, output, inputs: cacheInputs, force });
    if (cached)
        return { output, bytes: fs.statSync(path.join(output, "renderer.js")).size, manifest: cached, reused: true };
    // The output is a dedicated generated subtree, never an authored directory.
    if (path.dirname(path.resolve(output)) !== path.resolve(buildRoot, "generated"))
        throw new Error("Unexpected renderer output directory");
    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(output, { recursive: true });

    const result = await esbuild.build({
        absWorkingDir: root,
        entryPoints: [path.join(rendererSourceRoot, "index.js")],
        bundle: true,
        platform: "browser",
        target: ["chrome120"],
        format: "iife",
        minify: true,
        write: false,
        metafile: true,
        alias: { vue: require.resolve("vue/dist/vue.runtime.esm-bundler.js") },
        define: {
            "process.env.NODE_ENV": '"production"',
            "process.env": "{}",
            global: "globalThis",
            __VUE_OPTIONS_API__: "true",
            __VUE_PROD_DEVTOOLS__: "false",
            __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false"
        },
        plugins: [
            vueTemplatePlugin({ root }),
            {
                name: "isolated-electron-host",
                setup(build) {
                    build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "isolated-host" }));
                    build.onLoad({ filter: /.*/, namespace: "isolated-host" }, () => ({
                        contents: "module.exports = globalThis.__CFW_HOST__.electron;",
                        loader: "js"
                    }));
                }
            }
        ]
    });
    // Browser mode rejects Node built-ins rather than silently replacing native APIs.
    const content = result.outputFiles[0].contents;
    fs.writeFileSync(path.join(output, "renderer.js"), content);

    const worker = await esbuild.build({
        absWorkingDir: root,
        entryPoints: [path.join(root, "app/main/src/workers/browser/connections-worker.js")],
        bundle: true,
        platform: "browser",
        target: ["chrome120"],
        format: "iife",
        minify: true,
        write: false,
        metafile: true
    });
    const workerContent = worker.outputFiles[0].contents;
    fs.writeFileSync(path.join(output, "connections-worker.js"), workerContent);

    const stylesContent = await emitRendererStyles({ root, buildRoot, output });
    const htmlContent = fs.readFileSync(path.join(rendererSourceRoot, "index.html"));
    fs.writeFileSync(path.join(output, "index.html"), htmlContent);
    fs.cpSync(path.join(rendererSourceRoot, "fonts"), path.join(output, "fonts"), { recursive: true });
    // Dashboard images use relative static/imgs URLs; native consumers keep the
    // same authored assets separately under resources/static outside app.asar.
    fs.cpSync(path.join(root, "app/main/static"), path.join(output, "static"), { recursive: true });

    const manifest = {
        builder: `esbuild@${version}`,
        sha256: sha256Buffer(content),
        connectionsWorkerSha256: sha256Buffer(workerContent),
        stylesSha256: sha256Buffer(stylesContent),
        htmlSha256: sha256Buffer(htmlContent),
        inputs: Object.keys(result.metafile.inputs).sort(),
        files: outputHashes(output),
        cache: cacheMetadata(root, cacheInputs, [
            ...Object.keys(result.metafile.inputs),
            ...Object.keys(worker.metafile.inputs)
        ])
    };
    fs.writeFileSync(path.join(output, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    return { output, bytes: content.length, manifest };
}

async function main() {
    const { bytes, reused } = await buildRenderer({ force: process.argv.includes("--force") });
    console.log(`Browser renderer: ${reused ? "reused verified" : "built"} ${bytes} bytes without Node built-ins`);
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}

module.exports = { buildRenderer };
