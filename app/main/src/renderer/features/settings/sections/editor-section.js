// @ts-check
"use strict";

const { render } = require("./editor-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderEditorSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderEditorSection };
