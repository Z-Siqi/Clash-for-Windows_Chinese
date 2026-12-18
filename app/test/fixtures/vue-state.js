"use strict";

const { mountComponent, Vue } = require("./vue-dom");

// State-only tests exercise Options API reactivity and lifetime hooks without
// constructing the page's unrelated child controls.
function mountState(component, options) {
    return mountComponent({ ...component, render: () => null }, options);
}

module.exports = { mountState, Vue };
