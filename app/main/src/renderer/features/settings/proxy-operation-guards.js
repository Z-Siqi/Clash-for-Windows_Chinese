// @ts-check
"use strict";

const NETWORK_SETTINGS = new Set([
    "proxyCore",
    "profilePath",
    "childProcessText",
    "interfaceName",
    "clashAuthentication",
    "systemProxyTypeIndex",
    "pacContentText",
    "bypassText",
    "specifyHttpProxyProtocol",
    "staticSystemProxyHost",
    "mixinType",
    "mixinText",
    "mixinCode",
    "legacyTapMode",
    "tapAllowMulticast",
    "isUsingResetDNSServers",
    "resetDNSServers",
    "ssidStrategyText",
    "connMode",
    "connProxyDisconnect",
    "enableDHCPServer",
    "randomMixedPort",
    "randomControllerPort"
]);
const NETWORK_ACTIONS = new Set([
    "handleProxyCoreChange",
    "refreshCore",
    "handleSelectInterface",
    "handleEditChildProcess",
    "handleChooseProfilePath",
    "handleEditPACContent",
    "handleEditBypass",
    "handleEditMixinYAML",
    "handleEditMixinJS",
    "handleEditSSIDStrategy",
    "handleReset",
    "handleSaveProfilePath",
    "handlerClearFakeIPCache",
    "handleGenerateUUIDSecret",
    "handleTrayScriptManualRun"
]);

/** @param {string} key */
function isProxySetting(key) {
    return NETWORK_SETTINGS.has(key);
}

// Consult the current operation on every write. A saved control or an editor
// opened before the operation started can still emit an event.
/** @param {string|symbol} key @param {{busy:boolean,operation:string}|undefined} operation @param {string|undefined} componentName */
function canWriteSetting(key, operation, componentName) {
    if (!operation?.busy || typeof key !== "string" || !isProxySetting(key)) return true;
    if (componentName !== "landing-page") return false;
    switch (operation.operation) {
        case "mixin":
            return key === "mixinType" || key === "mixinText" || key === "mixinCode";
        case "tap":
            return key === "legacyTapMode";
        case "tapMulticast":
            return key === "tapAllowMulticast";
        default:
            return false;
    }
}

/** @template {object} T @param {T} methods @returns {T} */
function guardSettingsMethods(methods) {
    const bindings = /** @type {Record<string, ((...args:unknown[])=>unknown)|undefined>} */ (
        /** @type {unknown} */ (methods)
    );
    for (const name of NETWORK_ACTIONS) {
        const action = bindings[name];
        if (action)
            bindings[name] =
                /** @this {import("./settings-page-contract").SettingsPageView} @param {...unknown} args */ function (
                    ...args
                ) {
                    if (this.homeState.proxyBusy || this.proxyBusy) return false;
                    return action.apply(this, args);
                };
    }
    return methods;
}

/** @template {object} T @param {{proxyBusy?:boolean}} viewModel @param {T} props */
function guardProxyControl(viewModel, props) {
    const bindings = { ...props };
    const events = /** @type {Record<string,unknown>} */ (bindings);
    for (const event of ["onChange", "onSelect", "onClick"]) {
        const handler = events[event];
        // A child can retain its listener after the operation starts.
        if (typeof handler === "function")
            events[event] = (/** @type {unknown[]} */ ...args) => {
                if (!viewModel.proxyBusy) return handler(...args);
            };
    }
    if (viewModel.proxyBusy)
        Object.assign(bindings, {
            disabled: true,
            inert: true,
            "aria-disabled": "true",
            class: [events.class, "cfw-operation-disabled"],
            style: [events.style, { pointerEvents: "none" }]
        });
    return bindings;
}

module.exports = { isProxySetting, canWriteSetting, guardSettingsMethods, guardProxyControl };
