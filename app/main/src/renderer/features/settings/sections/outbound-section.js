// @ts-check
"use strict";

const { render } = require("./outbound-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderOutboundSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderOutboundSection };
