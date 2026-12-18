// @ts-check
"use strict";

const { render } = require("./proxies-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderProxiesSection(context) {
    return renderSettingsTemplate(render, context);
}

module.exports = { renderProxiesSection };
