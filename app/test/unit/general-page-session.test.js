"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { GeneralPageSession } = require("../../main/src/renderer/features/clash-core/general-page-session");
const {
    createGeneralConfigurationMethods
} = require("../../main/src/renderer/features/clash-core/general-configuration-actions");
const {
    createGeneralNavigationMethods
} = require("../../main/src/renderer/features/clash-core/general-navigation-actions");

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
    const actions = createGeneralConfigurationMethods({ sessionFor: () => session });
    const pending = actions.handleEditMixin.call(view);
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

test("a pending dashboard prompt cannot be replayed after leaving, switching or changing ports", async () => {
    for (const change of ["core", "path", "port", "retire", "timeout", "none"]) {
        const view = { settings: { proxyCore: "mihomo" }, clashPath: "/first", controllerPort: 9090 };
        const session = new GeneralPageSession(view);
        let finish,
            reject,
            prompts = 0,
            opens = 0;
        const actions = createGeneralNavigationMethods({
            sessionFor: () => session,
            getLanguage: () => new Proxy({}, { get: () => () => "label" }),
            electron: { shell: { openExternal: async () => opens++ } },
            utilities: {
                showMessageBox() {
                    prompts++;
                    return new Promise((resolve, fail) => {
                        finish = resolve;
                        reject = fail;
                    });
                }
            }
        });
        const pending = actions.openExternalDashboard.call(view);
        const repeated = actions.openExternalDashboard.call(view);
        assert.equal(prompts, 1);
        if (change === "core") view.settings.proxyCore = "clash";
        if (change === "path") view.clashPath = "/second";
        if (change === "port") view.controllerPort = 9091;
        if (change === "retire") session.retire();
        if (change === "timeout") reject(Error("dialog timeout"));
        else finish({ response: 1 });
        await Promise.all([pending, repeated]);
        assert.equal(opens, change === "none" ? 1 : 0);
    }
});

test("General directory changes invalidate a pending dialog", () => {
    const view = { settings: { proxyCore: "mihomo" }, clashPath: "/first" };
    const session = new GeneralPageSession(view);
    const current = session.capture();
    view.clashPath = "/second";
    assert.equal(current(), false);
});

test("a retired General page cannot show a late folder error", async () => {
    const view = { settings: { proxyCore: "clash" }, clashPath: "home", $alert: () => assert.fail("stale error") };
    const session = new GeneralPageSession(view);
    const owner = createGeneralNavigationMethods({
        sessionFor: () => session,
        openHome: async () => "private native error"
    });
    const result = owner.handleHomeDirectoryOpen.call(view);
    session.retire();
    await result;
});

test("retired General selectors cannot open a second dialog", async () => {
    for (const action of ["handlePreviewCurrentPayload", "copyProxyCommands"]) {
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
        const actions = createGeneralNavigationMethods({
            sessionFor: () => session,
            getLanguage: () => new Proxy({}, { get: () => () => "label" }),
            platform: { isWindows: () => true, isMacOS: () => false, isLinux: () => false }
        });
        const pending = actions[action].call(view);
        session.retire();
        finish([action === "copyProxyCommands" ? 2 : 0]);
        await pending;
        assert.equal(secondary, 0);
    }
});
