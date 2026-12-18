// @ts-check
"use strict";

const { render } = require("./cache-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderCacheSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderCacheSection };
