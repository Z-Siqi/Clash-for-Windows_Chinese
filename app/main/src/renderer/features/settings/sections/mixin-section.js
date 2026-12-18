// @ts-check
"use strict";

const { render } = require("./mixin-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const MIXIN_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/mixin.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderMixinSection(context) {
    return renderSettingsTemplate(render, context, { MIXIN_DOCS_URL });
}

module.exports = { renderMixinSection };
