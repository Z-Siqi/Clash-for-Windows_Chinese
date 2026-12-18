// @ts-check
"use strict";

const { render } = require("./profiles-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const PARSER_DIFF_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/diff.html";
const PARSER_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/parser.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderProfilesSection(context) {
    const { viewModel, labels } = context;
    const profilePathDraftOptions = {
        ref: "profilePathInput",
        class: "short-input",
        placeholder: labels.profilesFolderPath(),
        model: {
            value: viewModel.profilePathDraft,
            /** @param {string} value */
            callback(value) {
                viewModel.profilePathDraft = value;
            }
        }
    };
    return renderSettingsTemplate(render, context, { PARSER_DIFF_DOCS_URL, PARSER_DOCS_URL, profilePathDraftOptions });
}

module.exports = { renderProfilesSection };
