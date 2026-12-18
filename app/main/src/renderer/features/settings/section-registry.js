// @ts-check
"use strict";

const { renderSecuritySection } = require("./sections/security-section");
const { renderGeneralSection } = require("./sections/general-section");
const { renderAppearanceSection } = require("./sections/appearance-section");
const { renderSystemProxySection } = require("./sections/system-proxy-section");
const { renderMixinSection } = require("./sections/mixin-section");
const { renderProxiesSection } = require("./sections/proxies-section");
const { renderConnectionsSection } = require("./sections/connections-section");
const { renderProvidersSection } = require("./sections/providers-section");
const { renderOutboundSection } = require("./sections/outbound-section");
const { renderChildProcessesSection } = require("./sections/child-processes-section");
const { renderProfilesSection } = require("./sections/profiles-section");
const { renderLogsSection } = require("./sections/logs-section");
const { renderSsidSection } = require("./sections/ssid-section");
const { renderActionsSection } = require("./sections/actions-section");
const { renderShortcutsSection } = require("./sections/shortcuts-section");
const { renderEditorSection } = require("./sections/editor-section");
const { renderCacheSection } = require("./sections/cache-section");
const { renderExperimentalSection } = require("./sections/experimental-section");

const { visibleSettingsSections: visibleSections } = require("./section-catalog");
const renderers = {
    security: renderSecuritySection,
    general: renderGeneralSection,
    appearance: renderAppearanceSection,
    sysProxy: renderSystemProxySection,
    mixin: renderMixinSection,
    proxies: renderProxiesSection,
    connections: renderConnectionsSection,
    providers: renderProvidersSection,
    outbound: renderOutboundSection,
    childProcesses: renderChildProcessesSection,
    profiles: renderProfilesSection,
    logs: renderLogsSection,
    ssid: renderSsidSection,
    actions: renderActionsSection,
    shortcut: renderShortcutsSection,
    settingsEditor: renderEditorSection,
    cache: renderCacheSection,
    experimentalFeatures: renderExperimentalSection
};
/** @param {import("./settings-page-contract").SettingsPageView} viewModel */
function visibleSettingsSections(viewModel) {
    return visibleSections(viewModel).map((section) => ({ ...section, render: renderers[section.label] }));
}
module.exports = { visibleSettingsSections };
