// @ts-check
"use strict";

const { render } = require("./appearance-section.template.html");
const { renderSettingsTemplate, createSettingModel } = require("../render-helpers");

const ENHANCED_TRAY_DOCS_URL = "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/tray.html";

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderAppearanceSection(context) {
    const { viewModel } = context;
    const model = createSettingModel(viewModel, "trayOrders");
    const showCustomTrayIcons = viewModel.isWindows && !viewModel.settings.useModeIcons;
    const showTrayDelayIndicator = !viewModel.isLinux && [0, 1].includes(viewModel.settings.trayProxiesStyle ?? 0);

    return renderSettingsTemplate(render, context, {
        ENHANCED_TRAY_DOCS_URL,
        model,
        showCustomTrayIcons,
        showTrayDelayIndicator
    });
}

module.exports = { renderAppearanceSection };
