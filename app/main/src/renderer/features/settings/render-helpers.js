// @ts-check
"use strict";

const { h, Fragment } = require("vue");

const { guardProxyControl, isProxySetting } = require("./proxy-operation-guards");

/** @param {import("./settings-page-contract").SettingsPageView} viewModel @param {string} key @param {unknown} [value] */
function createSettingModel(viewModel, key, value = viewModel.settings[key]) {
    return {
        value,
        /** @param {unknown} nextValue */
        callback(nextValue) {
            viewModel.settings[key] = nextValue;
        }
    };
}

/** @param {import("./settings-page-contract").SettingsRenderContext} context @param {string} title @param {unknown[]} children */
function renderSection({ components }, title, children) {
    if (!children.some((child) => child && typeof child === "object")) return null;
    return h(components.Section, { title }, { default: () => children });
}

/** @param {import("./settings-page-contract").SettingsPageView} viewModel @param {string} key @param {Record<string,unknown>} props */
function settingBindings(viewModel, key, props) {
    const bindings = { ...props, key };
    return isProxySetting(key) || key === "profilePathDraft" ? guardProxyControl(viewModel, bindings) : bindings;
}

/** @param {import("./settings-page-contract").SettingsRenderContext} context @param {string} key @param {import("vue").Component} component @param {Record<string,unknown>} props */
function renderSettingControl({ viewModel }, key, component, props) {
    return h(component, settingBindings(viewModel, key, props));
}

/** @param {import("./settings-page-contract").SettingsRenderContext} context @param {string} key @param {unknown} [value] */
function renderSwitchControl(context, key, value = context.viewModel.settings[key]) {
    const model = createSettingModel(context.viewModel, key, value);
    return renderSettingControl(context, key, context.components.SwitchView, {
        on: value,
        onChange: model.callback
    });
}

// Compiled section fragments render inside the page's current Vue instance.
// Keeping that instance preserves scoped CSS, model listeners and native refs.
/** @param {import("vue").RenderFunction} render @param {import("./settings-page-contract").SettingsRenderContext} context @param {object} [locals] */
function renderSettingsTemplate(render, context, locals = {}) {
    const { viewModel } = context;
    const settingControl = (/** @type {string} */ key, /** @type {Record<string,unknown>} */ props) =>
        settingBindings(viewModel, key, props);
    const switchControl = (/** @type {string} */ key, /** @type {unknown} */ value = viewModel.settings[key]) =>
        settingControl(key, {
            on: value,
            onChange: createSettingModel(viewModel, key).callback
        });
    const selectControl = (
        /** @type {string} */ key,
        /** @type {unknown[]} */ items,
        /** @type {{value:unknown,callback:(value:unknown)=>unknown}} */ model = createSettingModel(viewModel, key)
    ) =>
        settingControl(key, {
            items,
            index: model.value,
            onSelect: model.callback
        });
    const inputControl = (
        /** @type {string} */ key,
        /** @type {Record<string,unknown> & {model?:{value:unknown,callback:(value:unknown)=>unknown}}} */ options = {}
    ) => {
        const { model = createSettingModel(viewModel, key), ...props } = options;
        return settingControl(key, { ...props, value: model.value, onChange: model.callback });
    };
    const actionControl = (/** @type {string} */ text, /** @type {()=>unknown} */ onClick, guarded = false) => {
        const props = { class: "hint", text, onClick };
        return guarded ? guardProxyControl(viewModel, props) : props;
    };
    const renderTemplate = /** @type {(context:object,cache:unknown[])=>import("vue").VNode} */ (
        /** @type {unknown} */ (render)
    );
    const vnode = renderTemplate(
        { ...context, ...locals, settingControl, switchControl, selectControl, inputControl, actionControl },
        []
    );
    return vnode.type === Fragment && Array.isArray(vnode.children) ? vnode.children : [vnode];
}

module.exports = {
    renderSettingsTemplate,
    createSettingModel,
    renderSection,
    renderSettingControl,
    renderSwitchControl
};
