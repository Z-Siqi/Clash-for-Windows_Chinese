// @ts-check
"use strict";

const { h, Teleport } = require("vue");
const { RouterView } = require("vue-router");
const { installKeyboardNavigation } = require("../../core/ui/keyboard-navigation");

/** @param {Record<string,import("vue").Component>} components */
function createDialogHost(components) {
    /** @type {Map<string,{show:(...args:unknown[])=>unknown}>} */
    const instances = new Map();
    /** @type {Record<string,(...args:unknown[])=>unknown>} */
    const actions = {};
    const outlets = Object.entries(components).map(([name, component]) => {
        actions[`$${name}`] = (...args) => {
            const dialog = instances.get(name);
            if (!dialog) throw new Error("Dialog is not mounted");
            return dialog.show(...args);
        };
        return () =>
            h(component, {
                key: name,
                ref: /** @param {Element|import("vue").ComponentPublicInstance|null} instance */ (instance) => {
                    if (instance && "show" in instance && typeof instance.show === "function")
                        instances.set(name, /** @type {{show:(...args:unknown[])=>unknown}} */ (instance));
                    else instances.delete(name);
                }
            });
    });
    return {
        actions,
        render: () =>
            h(
                Teleport,
                { to: "body" },
                outlets.map((render) => render())
            )
    };
}

/** @param {{document:Document,dialogs:ReturnType<typeof createDialogHost>,dispose?:()=>void}} dependencies */
function createApplicationComponent({ document, dialogs, dispose }) {
    /** @type {(()=>void)|undefined} */
    let removeKeyboard;
    return {
        name: "Clash",
        mounted() {
            removeKeyboard = installKeyboardNavigation(document.body.ownerDocument);
        },
        beforeUnmount() {
            removeKeyboard?.();
        },
        // Child components release page resources before the application transport closes.
        unmounted() {
            dispose?.();
        },
        watch: {
            theme: {
                immediate: true,
                handler: /** @param {string} theme */ (theme) => {
                    document.body.className = `theme-${theme}`;
                }
            }
        },
        render() {
            return [dialogs.render(), h(RouterView)];
        }
    };
}

module.exports = { createApplicationComponent, createDialogHost };
