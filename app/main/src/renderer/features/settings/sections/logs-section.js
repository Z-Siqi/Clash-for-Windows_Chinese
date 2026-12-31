// @ts-check
"use strict";

const { render } = require("./logs-section.template.html");
const { renderSettingsTemplate } = require("../render-helpers");
const {
    DEFAULT_LOG_RETENTION_DAYS,
    logRetentionDays,
    parseLogRetentionDays
} = require("../../../../shared/core/storage/log-retention");

/** @param {import("../settings-page-contract").SettingsRenderContext} context */
function renderLogsSection(context) {
    const { labels, viewModel } = context;
    const savedDays = logRetentionDays(viewModel.settings.logRetentionDays);
    const retentionOptions = {
        type: "number",
        min: 1,
        label: labels.logRetention(),
        suffix: labels.logRetentionUnit({ count: savedDays }),
        // A pause between typing "1" and "4" must not purge thirteen days of logs.
        commitOnBlur: true,
        validate: (/** @type {string} */ text) => (parseLogRetentionDays(text) ? "" : labels.logRetentionInvalid()),
        model: {
            value: savedDays,
            callback(/** @type {unknown} */ value) {
                const days = parseLogRetentionDays(value);
                if (days !== undefined) viewModel.settings.logRetentionDays = days;
            }
        }
    };
    return renderSettingsTemplate(render, context, { retentionOptions, defaultDays: DEFAULT_LOG_RETENTION_DAYS });
}

module.exports = { renderLogsSection };
