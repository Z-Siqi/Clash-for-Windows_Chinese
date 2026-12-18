// @ts-check
"use strict";
/** @typedef {{isWindows?:boolean,isMacOS?:boolean}} SettingsPlatformView */
/** @typedef {{label:import("./settings-page-contract").SettingsSectionName,visible?:(view:SettingsPlatformView)=>boolean|undefined}} SettingsSection */
/** UI metadata stays independent of the section renderers and their templates. */
/** @type {SettingsSection[]} */
const sections = [
    { label: "security" },
    { label: "general" },
    { label: "appearance" },
    { label: "sysProxy", visible: (view) => view.isWindows || view.isMacOS },
    { label: "mixin" },
    { label: "proxies" },
    { label: "connections" },
    { label: "providers" },
    { label: "outbound" },
    { label: "childProcesses" },
    { label: "profiles" },
    { label: "logs" },
    { label: "ssid" },
    { label: "actions" },
    { label: "shortcut" },
    { label: "settingsEditor" },
    { label: "cache" },
    { label: "experimentalFeatures", visible: (view) => view.isMacOS }
];
/** @param {SettingsPlatformView} view */
function visibleSettingsSections(view) {
    return sections.filter((section) => !section.visible || section.visible(view));
}
module.exports = { visibleSettingsSections };
