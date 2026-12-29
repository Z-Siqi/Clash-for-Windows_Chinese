"use strict";

require("./compiled-templates");

function loadJsdom() {
    if (process.features.require_module) return require("jsdom");

    // jsdom 26 loads parse5 synchronously. Older Node versions need its ESM
    // entry bundled as CommonJS only while this test fixture loads jsdom.
    const { Module, createRequire } = require("node:module");
    const entry = createRequire(require.resolve("jsdom")).resolve("parse5");
    if (require.cache[entry]) return require("jsdom");
    const { outputFiles } = require("esbuild").buildSync({
        entryPoints: [entry],
        platform: "node",
        target: "node18",
        format: "cjs",
        bundle: true,
        write: false
    });
    const parser = new Module(entry);
    parser._compile(outputFiles[0].text, entry);
    parser.loaded = true;
    require.cache[entry] = parser;
    try {
        return require("jsdom");
    } finally {
        delete require.cache[entry];
    }
}

const { JSDOM } = loadJsdom();

// Vue's DOM renderer captures document on first import. Node's test runner
// isolates files in separate processes, so each suite owns its browser globals.
const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true
});
for (const key of [
    "window",
    "document",
    "history",
    "location",
    "navigator",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Document",
    "ShadowRoot",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLTextAreaElement",
    "Node",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame"
]) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
}
const Vue = require("vue");

function mountComponent(component, { props, store, provide = {}, globals = {}, mixins = [], plugins = [] } = {}) {
    const element = document.body.appendChild(document.createElement("div"));
    const app = Vue.createApp(component, props);
    if (store) app.use(store);
    for (const plugin of plugins) app.use(plugin);
    for (const mixin of mixins) app.mixin(mixin);
    for (const key of Reflect.ownKeys(provide)) app.provide(key, provide[key]);
    Object.assign(app.config.globalProperties, globals);
    return {
        app,
        element,
        vm: app.mount(element),
        unmount() {
            app.unmount();
            element.remove();
        }
    };
}

module.exports = { mountComponent, Vue };
