"use strict";

const { VueTemplateCompiler } = require("../../../scripts/build/vue-templates");

// Source-level Node tests use the same compiled render body as the browser
// build. The compiler and this loader belong to tooling, never app resources.
function installCompiledTemplates(options) {
    const compiler = new VueTemplateCompiler(options);
    const previous = require.extensions[".html"];
    const loader = (module, filename) => {
        if (!filename.endsWith(".template.html")) {
            if (previous) return previous(module, filename);
            throw Error("Node test imports must use the .template.html suffix");
        }
        const originalRequire = module.require;
        module.require = (request) => {
            if (request !== "vue") throw Error("Compiled Node templates may load Vue runtime helpers only");
            return require("vue");
        };
        try {
            module._compile(compiler.compileFile(filename).commonJs, filename);
        } finally {
            module.require = originalRequire;
        }
    };
    require.extensions[".html"] = loader;
    return () => {
        if (require.extensions[".html"] !== loader) return;
        if (previous) require.extensions[".html"] = previous;
        else delete require.extensions[".html"];
    };
}

installCompiledTemplates();
module.exports = { installCompiledTemplates };
