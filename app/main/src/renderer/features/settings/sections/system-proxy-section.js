// @ts-check
"use strict";

const { parsePort } = require("../../../../shared/core/network/tcp-port");
const { render } = require("./system-proxy-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const WINDOWS_PROXY_SUPPORT_URL =
    "https://support.microsoft.com/en-us/windows/use-a-proxy-server-in-windows-03096c53-0554-4ffe-b6ab-8b1deee8dae1";
const MDN_PAC_DOCS_URL =
    "https://developer.mozilla.org/en-US/docs/Web/HTTP/Proxy_servers_and_tunneling/Proxy_Auto-Configuration_PAC_file";
const BYPASS_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/bypass.html";
const MAC_PROXY_SUPPORT_URL =
    "https://support.apple.com/guide/mac-help/enter-proxy-server-settings-on-mac-mchlp25912/mac";
const CHROMIUM_PROXY_SOURCE_URL = "https://source.chromium.org/chromium/chromium/src/+/main:net/proxy_resolution/";
const CPYTHON_PROTOCOL_PR_URL = "https://github.com/python/cpython/pull/26307";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderSystemProxySection(context) {
    const { viewModel, labels } = context;
    const isPacMode = viewModel.settings.systemProxyTypeIndex === 1;
    const isWindowsPac = viewModel.isWindows && isPacMode;
    const innerServerPortOptions = {
        placeholder: "random",
        type: "number",
        validate: (/** @type {string} */ value) =>
            value === "" || parsePort(value) !== null ? "" : labels.invalidPort()
    };
    return renderSettingsTemplate(render, context, {
        WINDOWS_PROXY_SUPPORT_URL,
        MDN_PAC_DOCS_URL,
        BYPASS_DOCS_URL,
        MAC_PROXY_SUPPORT_URL,
        CHROMIUM_PROXY_SOURCE_URL,
        CPYTHON_PROTOCOL_PR_URL,
        isPacMode,
        isWindowsPac,
        innerServerPortOptions
    });
}

module.exports = { renderSystemProxySection };
