// @ts-check
"use strict";

const { render } = require("./page.template.html");
const { dialogBindings } = require("../../core/ui/dialog-focus");
const { guardProxyControl } = require("./proxy-operation-guards");
const { renderSection } = require("./render-helpers");
const { visibleSettingsSections } = require("./section-registry");

/** @param {import("./settings-page-contract").SettingsRenderDependencies & {components:import("./settings-page-contract").SettingsComponents,getLanguage:()=>import("./settings-page-contract").SettingsLabels}} dependencies */
function createSettingsPageRender({
    components,
    getLanguage,
    cache,
    setLanguageIndex,
    languageKey,
    renderConnectionDisconnectSettings
}) {
    const dependencies = { cache, setLanguageIndex, languageKey, renderConnectionDisconnectSettings };
    return /** @this {import("vue").ComponentPublicInstance} */ function renderSettingsPage() {
        // The page supplies the settings workflows through its options and injection.
        const viewModel = /** @type {import("./settings-page-contract").SettingsPageView} */ (
            /** @type {unknown} */ (this)
        );
        const labels = getLanguage();
        const context = { viewModel, components, labels };
        const sectionNodes = viewModel.settings
            ? visibleSettingsSections(viewModel).map(({ label, render }) =>
                  renderSection(context, labels[label](), render(context, dependencies))
              )
            : [];
        const renderTemplate = /** @type {(context:object,cache:unknown[])=>import("vue").VNode} */ (
            /** @type {unknown} */ (render)
        );
        return renderTemplate(
            {
                viewModel,
                components,
                labels,
                sectionNodes,
                dialogBindings,
                resetControl: guardProxyControl(viewModel, {
                    role: "button",
                    tabindex: 0,
                    onClick: viewModel.handleReset
                })
            },
            []
        );
    };
}

module.exports = { createSettingsPageRender };
