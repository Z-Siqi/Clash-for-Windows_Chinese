"use strict";

require("./vue-dom");
const { afterEach } = require("node:test");
const { mount, enableAutoUnmount } = require("@vue/test-utils");

enableAutoUnmount(afterEach);
function mountView(component, { props, store, plugins = [], provide, globals, mixins, stubs, components } = {}) {
    return mount(component, {
        props,
        global: {
            plugins: store ? [store, ...plugins] : plugins,
            provide,
            mixins,
            stubs,
            components,
            config: { globalProperties: globals || {} }
        }
    });
}

module.exports = { mountView };
