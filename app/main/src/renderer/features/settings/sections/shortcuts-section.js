// @ts-check
"use strict";

const { render } = require("./shortcuts-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderShortcutsSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderShortcutsSection };
