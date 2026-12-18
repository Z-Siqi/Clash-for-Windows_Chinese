// @ts-check
"use strict";
const { readLabel } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "getLanguage" | "platform" | "serviceFor" | "sessionFor" | "statusFor">} Dependencies */

/** Owns general service actions for one General page. */
class GeneralServiceActions {
    /** @param {import("./general-page-types").GeneralView} view @param {Dependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    serviceStatusMessage() {
        const { getLanguage } = this.dependencies;
        const labels = getLanguage(),
            state = this.view.serviceDetails;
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
    }
    refreshServiceStatus() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).refreshServiceStatus();
    }
    async installService() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, platform } = this.dependencies;
        if (this.view.serviceDialogOpen || this.view.proxyBusy) return;
        this.view.serviceDialogOpen = true;
        const labels = getLanguage();
        try {
            await this.view.refreshServiceStatus();
        } catch {
            this.view.serviceDialogOpen = false;
            return;
        }
        if (!current()) {
            this.view.serviceDialogOpen = false;
            return;
        }
        const installed = this.view.serviceDetails.installed;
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
            const [selected, method] = await this.view.$select({
                title: labels.serviceManagement(),
                message: this.view.serviceStatusMessage(),
                items,
                subSelectItems:
                    platform.isWindows() && installed === false ? [`schtasks(${labels.recommended()})`, "winsw"] : [],
                subSelectTitle: labels.installMethod()
            });
            if (!current() || this.view.proxyBusy) return;
            selection = selected;
            const action = actions[selection];
            if (action === "retry") {
                const success = await this.view.homeOperations.retryServiceManagement();
                if (!current()) return;
                await this.view.refreshServiceStatus();
                if (!current()) return;
                if (!success || !this.view.serviceDetails.managed)
                    await this.view.$alert({
                        title: labels.serviceMode(),
                        content: this.view.serviceStatusMessage()
                    });
            } else if (action === "refresh") await this.view.refreshServiceStatus();
            else if (action) await this.view.applyServiceChange(action, method);
        } catch (error) {
            if (selection === undefined || !current()) return;
            const [action] = await this.view.$select({
                title: `${labels.failTo()}${items[selection].toLowerCase()}${labels.serviceMode()}`,
                message: error instanceof Error ? error.message : String(error),
                items: [labels.reloadAPP(), labels.cancel()]
            });
            if (action === 0 && current()) {
                this.view.homeOperations.setServiceOperation("restarting");
                try {
                    await this.view.reloadElectron();
                } catch (reloadError) {
                    this.view.homeOperations.setServiceOperation("");
                    throw reloadError;
                }
            }
        } finally {
            this.view.serviceDialogOpen = false;
        }
    }
    /** @param {string} action @param {unknown} method */
    applyServiceChange(action, method) {
        const { serviceFor } = this.dependencies;
        return serviceFor(this.view).apply(action, method);
    }
}
module.exports = { GeneralServiceActions };
