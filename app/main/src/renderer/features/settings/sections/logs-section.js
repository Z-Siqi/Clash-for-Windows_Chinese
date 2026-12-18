// @ts-check
"use strict";

const { render } = require("./logs-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderLogsSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderLogsSection };
