// @ts-check
"use strict";

const { render } = require("./actions-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const ACTIONS_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/actions.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderActionsSection(context) {
    return renderSettingsTemplate(render, context, { ACTIONS_DOCS_URL });
}

module.exports = { renderActionsSection };
