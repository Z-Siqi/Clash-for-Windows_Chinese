// @ts-check
"use strict";

const { render } = require("./providers-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderProvidersSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderProvidersSection };
