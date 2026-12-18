// @ts-check
"use strict";

const { render } = require("./connections-section.template.html");
const { renderSettingsTemplate, renderSwitchControl } = require("../render-helpers");

/** @param {import("../settings-page-contract").SettingsRenderContext} context @param {import("../settings-page-contract").SettingsRenderDependencies} dependencies */
function renderConnectionsSection(context, { renderConnectionDisconnectSettings }) {
    const { labels } = context;
    const disconnectRows = renderConnectionDisconnectSettings({
        labels,
        Info: context.components.Info,
        renderSwitch: (key) => renderSwitchControl(context, key)
    });
    return renderSettingsTemplate(render, context, { disconnectRows });
}

module.exports = { renderConnectionsSection };
