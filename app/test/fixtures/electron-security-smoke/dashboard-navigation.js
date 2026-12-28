"use strict";
const { createTranslator } = require("../../../main/src/shared/core/i18n/language");

// Count every native handoff from the start of the probe. Retain neither
// URLs nor dialog text, including when an unrelated destination is attempted.
function dashboardNavigation() {
    let prompts = 0,
        attempts = 0,
        approved = false;
    return {
        confirm(options, port) {
            const labels = [0, 1]
                .map((language) => createTranslator(language))
                .find(
                    (candidate) => candidate.confirmDashboard({ url: "https://yacd.haishan.me/" }) === options.message
                );
            if (
                options.cancelId !== 0 ||
                options.defaultId !== 0 ||
                !Number.isInteger(port) ||
                port < 1 ||
                port > 65535 ||
                !labels ||
                options.detail !== labels.dashboardPrivacy({ address: "http://127.0.0.1:" + port })
            )
                throw Error("Dashboard prompt did not default to cancellation or omitted the controller address");
            return { response: ++prompts === 2 ? 1 : 0 };
        },
        async openExternal(value) {
            attempts++;
            approved = prompts === 2 && value === "https://yacd.haishan.me/";
        },
        verified: () => approved && attempts === 1 && prompts === 2
    };
}
module.exports = { dashboardNavigation };
