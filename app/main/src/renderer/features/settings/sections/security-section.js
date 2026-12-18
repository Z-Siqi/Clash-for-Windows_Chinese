// @ts-check
"use strict";

const { render } = require("./security-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const CLASH_CONFIG_REFERENCE_URL =
    "https://web.archive.org/web/20231001060822/dreamacro.github.io/clash/configuration/configuration-reference.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderSecuritySection(context) {
    return renderSettingsTemplate(render, context, { CLASH_CONFIG_REFERENCE_URL });
}

module.exports = { renderSecuritySection };
