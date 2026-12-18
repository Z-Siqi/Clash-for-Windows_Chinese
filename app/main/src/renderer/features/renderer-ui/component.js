// @ts-check
"use strict";

const { defineComponent: defineOptions } = require("vue");

// Preserve the instance Vue infers from setup, props, computed values and methods.
/**
 * @template {import("vue").Component} T
 * @param {T} options
 * @param {(this: import("vue").ComponentInstance<T>) => import("vue").VNodeChild} render
 * @param {string} [scopeId]
 */
function defineComponent(options, render, scopeId) {
    return defineOptions({ ...options, render, ...(scopeId && { __scopeId: `data-v-${scopeId}` }) });
}

module.exports = { defineComponent, defineOptions };
