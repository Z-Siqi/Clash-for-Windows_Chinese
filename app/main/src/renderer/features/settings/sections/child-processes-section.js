// @ts-check
"use strict";

const { render } = require("./child-processes-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const CHILD_PROCESS_DOCS_URL =
    "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/childprocess.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderChildProcessesSection(context) {
    return renderSettingsTemplate(render, context, { CHILD_PROCESS_DOCS_URL });
}

module.exports = { renderChildProcessesSection };
