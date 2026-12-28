"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { StaticTrayMenu } = require("../../main/src/main/features/tray/build-static-tray-menu");
const { TrayContextMenuBuilder } = require("../../main/src/main/features/tray/build-context-menu");

test("static and popup tray menus share the catalog and popup language changes without recreation", async () => {
    const state = { language: 1, menuStyle: 2, isReady: true, coreType: "mihomo" };
    const actions = {
        showDashboard() {},
        sendRenderer() {},
        requestProxyOperation() {},
        toggleDevTools() {},
        moveToNearestMonitor() {},
        restart() {},
        forceQuit() {},
        requestQuit() {}
    };
    const popup = new TrayContextMenuBuilder({
        state,
        actions,
        isLinux: () => false,
        path,
        staticRoot: "packaged",
        nativeImage: { createFromPath: () => ({ resize: () => null }) },
        clashApi: {
            getProxies: async () => {
                throw Error("hidden groups must not be fetched");
            },
            getProxyProviders: async () => {
                throw Error("hidden health must not be fetched");
            },
            selectProxy: async () => ({ status: 204 }),
            closeConnections() {}
        }
    });
    const builtItems = new Set();
    for (const [language, locale] of [
        [1, "en"],
        [0, "cn"],
        [1, "en"]
    ]) {
        state.language = language;
        const text = createTranslator(language);
        const dynamic = await popup.build();
        const fixed = new StaticTrayMenu({
            Menu: { buildFromTemplate: (items) => items },
            locale,
            state,
            actions
        }).build();
        assert.equal(dynamic[0].label, text.t("trayDashboard"));
        assert.equal(fixed[0].label, dynamic[0].label);
        for (const id of ["tun", "mixin", "mode-global", "mode-rule", "mode-direct", "mode-script"])
            assert.equal(dynamic.find((item) => item.id === id).label, fixed.find((item) => item.id === id).label);
        const more = dynamic.find((item) => item.label === text.t("trayMore"));
        assert.equal(more.submenu[0].label, text.t("trayDevTools"));
        assert.equal(more.submenu[1].label, text.t("trayMoveMonitor"));
        for (const template of [fixed, dynamic]) {
            const entries = template.filter((item) => item.label === text.t("trayMore"));
            assert.equal(entries.length, 1);
            const items = entries[0].submenu;
            assert.deepEqual(
                items.map((item) => item.label),
                ["trayDevTools", "trayMoveMonitor", "restart", "forceQuit"].map((key) => text.t(key))
            );
            assert.deepEqual(
                items.map((item) => item.click),
                [actions.toggleDevTools, actions.moveToNearestMonitor, actions.restart, actions.forceQuit]
            );
            for (const value of [items, ...items]) {
                assert.equal(builtItems.has(value), false, "each menu owns its mutable native template");
                builtItems.add(value);
            }
        }
        assert.equal(
            fixed.some((item) => item.id === "system-proxy"),
            false
        );
        assert.equal(dynamic.find((item) => item.id === "system-proxy").label, text.t("traySystemProxy"));
    }
});
