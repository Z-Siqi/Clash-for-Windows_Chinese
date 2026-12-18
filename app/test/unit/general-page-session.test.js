"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { GeneralPageSession } = require("../../main/src/renderer/features/clash-core/general-page-session");
const {
    GeneralConfigurationActions
} = require("../../main/src/renderer/features/clash-core/general-configuration-actions");
const { GeneralNavigationActions } = require("../../main/src/renderer/features/clash-core/general-navigation-actions");

test("General dialog results cannot change settings after leaving or switching cores", async () => {
    let finish;
    const result = new Promise((resolve) => {
        finish = resolve;
    });
    const view = {
        settings: { proxyCore: "mihomo", mixinText: "old" },
        clashPath: "/profile",
        $code: () => result
    };
    const session = new GeneralPageSession(view);
    const actions = new GeneralConfigurationActions(view, { sessionFor: () => session });
    const pending = actions.handleEditMixin();
    session.retire();
    session.resume();
    view.settings.proxyCore = "clash";
    finish({ code: "new" });
    await pending;
    assert.equal(view.settings.mixinText, "old");

    const current = session.capture();
    view.settings.proxyCore = "mihomo";
    assert.equal(current(), false);
    view.settings.proxyCore = "clash";
    session.invalidate();
    assert.equal(current(), false);
});

test("General directory changes invalidate a pending dialog", () => {
    const view = { settings: { proxyCore: "mihomo" }, clashPath: "/first" };
    const session = new GeneralPageSession(view);
    const current = session.capture();
    view.clashPath = "/second";
    assert.equal(current(), false);
});

test("retired General selectors cannot open a second dialog", async () => {
    for (const action of ["handlePreviewCurrentPayload", "handlePortClick"]) {
        let finish,
            secondary = 0;
        const selected = new Promise((resolve) => {
            finish = resolve;
        });
        const view = {
            settings: { proxyCore: "mihomo" },
            clashPath: "/profile",
            port: 7890,
            networkStateKnown: false,
            proxyBusy: false,
            networkWarnings: [],
            $select: () => selected,
            $code: () => {
                secondary++;
            },
            $input: () => {
                secondary++;
            }
        };
        const session = new GeneralPageSession(view);
        const actions = new GeneralNavigationActions(view, {
            sessionFor: () => session,
            getLanguage: () => new Proxy({}, { get: () => () => "label" }),
            platform: { isWindows: () => true, isMacOS: () => false, isLinux: () => false }
        });
        const pending = actions[action]();
        session.retire();
        finish([action === "handlePortClick" ? 2 : 0]);
        await pending;
        assert.equal(secondary, 0);
    }
});
