// @ts-check
"use strict";
const { readLabel } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "getLanguage" | "platform" | "serviceFor" | "sessionFor" | "statusFor">} Dependencies */

/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/** @param {Dependencies} dependencies */
function createGeneralServiceMethods({ getLanguage, platform, serviceFor, sessionFor, statusFor }) {
    return {
        /** @this {GeneralView} */
        serviceStatusMessage() {
            const labels = getLanguage(),
                state = this.serviceDetails;
            const installed =
                state.installed === null
                    ? labels.serviceStateUnknown()
                    : state.installed
                      ? labels.serviceInstalled()
                      : labels.serviceNotInstalled();
            const reachable =
                state.reachable === null
                    ? labels.serviceStateUnknown()
                    : state.reachable
                      ? labels.serviceHelperReachable()
                      : labels.serviceHelperUnavailable();
            const mode = state.managed
                ? labels.serviceCoreManaged()
                : state.local
                  ? labels.serviceCoreLocal()
                  : labels.serviceCoreUnconfirmed();
            /** @type {Record<string,string>} */
            const reasons = {
                CFW_SERVICE_START_TIMEOUT: "serviceStartTimedOut",
                CFW_SERVICE_STOP_UNCONFIRMED: "serviceStopUnconfirmed",
                CFW_SERVICE_CONTROLLER_OCCUPIED: "serviceControllerOccupied",
                CFW_SERVICE_IDENTITY_MISMATCH: "serviceIdentityMismatch",
                CFW_SERVICE_AUTH_FAILED: "serviceAuthFailed",
                CFW_SERVICE_CREDENTIALS_MISSING: "serviceCredentialsMissing",
                CFW_SERVICE_UPDATE_REQUIRED: "serviceUpdateRequired",
                CFW_SERVICE_UNAVAILABLE: "serviceHelperUnavailable"
            };
            const reasonText = state.reason ? readLabel(labels, reasons[state.reason] || "serviceCoreUnconfirmed") : "";
            const reason =
                state.reason && state.reason !== "CFW_SERVICE_NOT_INSTALLED"
                    ? `${reasonText === reachable ? "" : `${reasonText} `}(${state.reason})`
                    : "";
            return [installed, reachable, mode, reason].filter(Boolean).join("\n");
        },
        /** @this {GeneralView} */
        refreshServiceStatus() {
            return statusFor(this).refreshServiceStatus();
        },
        /** @this {GeneralView} */
        async installService() {
            const current = sessionFor(this).capture();
            if (this.serviceDialogOpen || this.proxyBusy) return;
            this.serviceDialogOpen = true;
            const labels = getLanguage();
            try {
                await this.refreshServiceStatus();
            } catch {
                this.serviceDialogOpen = false;
                return;
            }
            if (!current()) {
                this.serviceDialogOpen = false;
                return;
            }
            const installed = this.serviceDetails.installed;
            const actions =
                installed === true ? ["retry", "update", "uninstall"] : installed === false ? ["install"] : ["refresh"];
            /** @type {Record<string,string>} */
            const actionLabels = {
                retry: labels.serviceRetryManagement(),
                update: labels.update(),
                uninstall: labels.uninstall(),
                install: labels.install(),
                refresh: labels.serviceRefreshStatus()
            };
            const items = [...actions.map((action) => actionLabels[action]), labels.cancel()];
            let selection;
            try {
                const [selected, method] = await this.$select({
                    title: labels.serviceManagement(),
                    message: this.serviceStatusMessage(),
                    items,
                    subSelectItems:
                        platform.isWindows() && installed === false
                            ? [`schtasks(${labels.recommended()})`, "winsw"]
                            : [],
                    subSelectTitle: labels.installMethod()
                });
                if (!current() || this.proxyBusy) return;
                selection = selected;
                const action = actions[selection];
                if (action === "retry") {
                    const success = await this.homeOperations.retryServiceManagement();
                    if (!current()) return;
                    await this.refreshServiceStatus();
                    if (!current()) return;
                    if (!success || !this.serviceDetails.managed)
                        await this.$alert({
                            title: labels.serviceMode(),
                            content: this.serviceStatusMessage()
                        });
                } else if (action === "refresh") await this.refreshServiceStatus();
                else if (action) await this.applyServiceChange(action, method);
            } catch (error) {
                if (selection === undefined || !current()) return;
                const [action] = await this.$select({
                    title: `${labels.failTo()}${items[selection].toLowerCase()}${labels.serviceMode()}`,
                    message: error instanceof Error ? error.message : String(error),
                    items: [labels.reloadAPP(), labels.cancel()]
                });
                if (action === 0 && current()) {
                    this.homeOperations.setServiceOperation("restarting");
                    try {
                        await this.reloadElectron();
                    } catch (reloadError) {
                        this.homeOperations.setServiceOperation("");
                        throw reloadError;
                    }
                }
            } finally {
                this.serviceDialogOpen = false;
            }
        },
        /** @this {GeneralView} @param {string} action @param {unknown} method */
        applyServiceChange(action, method) {
            return serviceFor(this).apply(action, method);
        }
    };
}

module.exports = { createGeneralServiceMethods };
