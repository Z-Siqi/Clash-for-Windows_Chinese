// @ts-check
"use strict";

/** @typedef {import("./profile-observers-adapter").ProfileObservedHome} ObservedHome */
/**
 * @param {(home: ObservedHome) => import("./profile-observers").HomeProfileObservers} owner
 * @param {Pick<import("./page-options").HomePageDependencies,"verifyProfileSource"|"profileFiles"|"getLanguage">} dependencies
 */
function createProfileWatchOptions(owner, { verifyProfileSource, profileFiles, getLanguage }) {
    return {
        /** @this {import("./page-views").HomePageView} @param {import("../../../shared/core/network/profile-refresh-state").ProfileActivation|undefined} status */
        async profileToReconcile(status) {
            // The list queue confirmed its index. Only the still-running
            // original file may gain a save-only action from that evidence.
            if (!status?.runningTime) return;
            const { profileApplyRevision, clashApi } = this;
            const current = () =>
                !this.stopping &&
                !this.$store.state.app.profileSelectionUnconfirmed &&
                this.profileActivation === status &&
                this.profilesPath === status.directory &&
                this.coreRunRevision === status.coreRevision &&
                this.profileApplyRevision === profileApplyRevision &&
                this.clashApi === clashApi;
            if (!current()) return;
            const matches = await verifyProfileSource(this, status.runningTime, profileFiles.readProfile).catch(
                () => false
            );
            if (!current()) return;
            if (!matches) {
                this.profileActivation = {
                    phase: "unknown",
                    directory: status.directory,
                    coreRevision: status.coreRevision,
                    warnings: status.warnings,
                    unrestored: status.unrestored
                };
                return;
            }
            const saved = this.profiles.files[this.profiles.index]?.time === status.runningTime;
            this.profileActivation = {
                ...status,
                phase: saved ? "applied" : "unsaved",
                message: [status.selectionError, !saved && getLanguage().profileSelectionUnsaved()]
                    .filter(Boolean)
                    .join("\n")
            };
        },
        /** @this {ObservedHome} @param {ObservedHome["profiles"]} next @param {ObservedHome["profiles"]} previous */
        profiles(next, previous) {
            const status = this.profileActivation;
            if (!status || status.directory !== this.profilesPath || status.coreRevision !== this.coreRunRevision)
                return;
            const time = status.phase === "applying" ? status.pendingTime : status.runningTime;
            if (!time) return;
            const before = previous?.files?.find((entry) => entry.time === time);
            const after = next?.files?.find((entry) => entry.time === time);
            if (
                !after ||
                (before &&
                    ((before.url ?? "") !== (after.url ?? "") || (before.headers ?? "") !== (after.headers ?? "")))
            )
                this.profileActivation = {
                    phase: "unknown",
                    directory: this.profilesPath,
                    coreRevision: this.coreRunRevision
                };
        },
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
