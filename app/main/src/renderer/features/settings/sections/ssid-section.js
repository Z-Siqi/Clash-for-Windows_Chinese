// @ts-check
"use strict";

const { render } = require("./ssid-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const SSID_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/ssid.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderSsidSection(context) {
    return renderSettingsTemplate(render, context, { SSID_DOCS_URL });
}

module.exports = { renderSsidSection };
