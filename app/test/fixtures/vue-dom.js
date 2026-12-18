"use strict";

require("./compiled-templates");

const { JSDOM } = require("jsdom");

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
