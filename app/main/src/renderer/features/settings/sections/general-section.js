// @ts-check
"use strict";

const { languageIndex } = require("../../../../shared/core/i18n/language");
const { render } = require("./general-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");

const MIXED_PORT_REFERENCE_URL =
    "https://web.archive.org/web/20231001060822/dreamacro.github.io/clash/configuration/configuration-reference.htmll";
const LIGHTWEIGHT_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/lightweight.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context @param {import("../settings-page-contract").SettingsRenderDependencies} dependencies */
function renderGeneralSection(context, { setLanguageIndex }) {
    const { viewModel, labels } = context;
    const proxyCoreOptions = {
        value: viewModel.settings.proxyCore === "mihomo" ? 1 : 0,
        /** @param {number} value */
        async callback(value) {
            return viewModel.handleProxyCoreChange(value);
        }
    };
    const languageOptions = {
        value: languageIndex(labels.locale()),
        /** @param {number} value */
        async callback(value) {
            // Every explicit selection enters the queue: the confirmed cache
            // may still match a newer choice while an older save is pending.
            try {
                await viewModel.patchSettings({ obj: { language: value } });
                await setLanguageIndex(value);
            } catch (_error) {
                await viewModel.reportSettingsSaveFailure();
            }
        }
    };
    return renderSettingsTemplate(render, context, {
        MIXED_PORT_REFERENCE_URL,
        LIGHTWEIGHT_DOCS_URL,
        proxyCoreOptions,
        languageOptions
    });
}

module.exports = { renderGeneralSection };
