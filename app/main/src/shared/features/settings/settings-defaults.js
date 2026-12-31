// @ts-check
"use strict";
const { normalizeCoreType } = require("../../core/clash-core/core-selection");
const { resolveTapMode } = require("../../core/network/legacy-tap-policy");
const { logRetentionDays } = require("../../core/storage/log-retention");

const DEFAULT_TRAY_ORDERS = [["icon"], ["status", "traffic", "text"]];

class SettingsDefaults {
    /** @param {Record<string,unknown>} [settings] */
    mergeSettings(settings = {}) {
        const { legacyTapEnabled: _legacyTapEnabled, ...saved } = settings;
        return {
            ...saved,
            ...Object.fromEntries(
                [
                    "shortcutSystemProxy",
                    "shortcutTun",
                    "shortcutMixin",
                    "shortcutGlobalMode",
                    "shortcutRuleMode",
                    "shortcutDirectMode",
                    "shortcutScriptMode",
                    "shortcutRunTrayScript",
                    "shortcutShowHideDashboard"
                ].map((key) => [key, settings[key] ?? ""])
            ),
            showNewVersionIcon: settings.showNewVersionIcon !== false,
            hideAfterStartup: settings.hideAfterStartup === true,
            randomControllerPort: settings.randomControllerPort !== false,
            runTimeFormat: settings.runTimeFormat || "hh : mm : ss",
            trayOrders: settings.trayOrders || this.#cloneDefaultTrayOrders(),
            hideTrayIcon: settings.hideTrayIcon === true,
            connShowProcess: settings.connShowProcess !== false,
            connProxyDisconnect: settings.connProxyDisconnect !== false,
            logRetentionDays: logRetentionDays(settings.logRetentionDays),
            legacyTapMode: resolveTapMode(settings),
            tapAllowMulticast: settings.tapAllowMulticast === true,
            allowRemoteGroupIcons:
                settings.allowRemoteGroupIcons === undefined || settings.allowRemoteGroupIcons === true,
            showTrayProxyDelayIndicator: settings.showTrayProxyDelayIndicator !== false,
            checkForUpdates: settings.checkForUpdates !== false,
            actionScriptsEnabled: settings.actionScriptsEnabled !== false,
            disableLoadingAdsLink: settings.disableLoadingAdsLink !== false,
            allowRemoteProfileParsers: settings.allowRemoteProfileParsers === true,
            allowHttpExternalLinks: settings.allowHttpExternalLinks === true,
            proxyCore: normalizeCoreType(settings.proxyCore)
        };
    }

    #cloneDefaultTrayOrders() {
        return DEFAULT_TRAY_ORDERS.map((group) => [...group]);
    }
}

const policy = new SettingsDefaults();

module.exports = { SettingsDefaults, mergeSettings: policy.mergeSettings.bind(policy) };
