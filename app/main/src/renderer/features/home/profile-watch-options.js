// @ts-check
"use strict";

/** @typedef {import("./profile-observers-adapter").ProfileObservedHome} ObservedHome */
/** @param {(home: ObservedHome) => import("./profile-observers").HomeProfileObservers} owner */
function createProfileWatchOptions(owner) {
    return {
        /** @this {ObservedHome} @param {number} value */
        clashMixedPort(value) {
            return owner(this).portChanged(value);
        },
        /** @this {ObservedHome} */
        mixedPort() {
            return owner(this).mixedPortChanged();
        },
        /** @this {ObservedHome} */
        controllerPort() {
            return owner(this).controllerChanged();
        },
        /** @this {ObservedHome} */
        finalInterfaceName() {
            return owner(this).interfaceChanged();
        },
        /** @this {ObservedHome} @param {string | number | symbol} value */
        clashStatus(value) {
            return owner(this).connectionChanged(value);
        },
        /** @this {ObservedHome} @param {boolean} value */
        isMixinEnable(value) {
            return owner(this).tunnelChanged("mixin", value);
        },
        /** @this {ObservedHome} @param {boolean} value */
        isTunEnable(value) {
            return owner(this).tunnelChanged("tun", value);
        },
        /** @this {ObservedHome} */
        "settings.mixinText"() {
            return owner(this).mixinTextChanged();
        },
        /** @this {ObservedHome} */
        "settings.mixinCode"() {
            return owner(this).mixinCodeChanged();
        },
        /** @this {ObservedHome} */
        "settings.mixinType"() {
            return owner(this).refresh();
        },
        /** @this {ObservedHome} @param {unknown} _value @param {unknown} previous */
        "settings.legacyTapMode"(_value, previous) {
            return owner(this).tapChanged(previous);
        },
        /** @this {ObservedHome} @param {unknown} _value @param {unknown} previous */
        "settings.tapAllowMulticast"(_value, previous) {
            return owner(this).tapChanged(previous);
        },
        /** @this {ObservedHome} */
        "settings.clashAuthentication"() {
            return owner(this).refresh();
        },
        /** @this {ObservedHome} */
        tunSettings() {
            return owner(this).tunSettingsChanged();
        },
        /** @this {ObservedHome} @param {boolean} value */
        isAppSuspend(value) {
            return owner(this).resumed(value);
        },
        /** @this {ObservedHome} */
        innerServerPort() {
            return owner(this).mixedPortChanged();
        },
        mode: {
            immediate: true,
            /** @this {ObservedHome} @param {string} value */
            handler(value) {
                return owner(this).modeChanged(value);
            }
        }
    };
}

module.exports = { createProfileWatchOptions };
