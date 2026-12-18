// @ts-check
"use strict";

const { render } = require("./experimental-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderExperimentalSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderExperimentalSection };
