"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TrayState, TrayStateController } = require("../../main/src/main/features/tray/tray-state");

function nativeMenu() {
    const items = new Map(
        ["system-proxy", "tun", "mixin", "mode-global", "mode-rule", "mode-direct", "mode-script"].map((id) => [
            id,
            { id }
        ])
    );
    return { items, getMenuItemById: (id) => items.get(id) };
}

test("tray core capabilities restore available modes without enabling choices during an active operation", () => {
    const state = new TrayState(),
        english = nativeMenu(),
        chinese = nativeMenu();
    let refreshed = 0;
    const owner = new TrayStateController({
        state,
        isLinux: () => true,
        getLocalizedMenu: () => english,
        getMenus: () => [english, chinese],
        refreshMenu: () => {
            refreshed++;
        },
        showMainWindow() {},
        ipcMain: { on() {}, handle() {} }
    });
    state.setReady(0);
    owner.coreType("clash");
    owner.mode("script");
    assert.equal(english.getMenuItemById("mode-script").enabled, true);
    assert.equal(state.menuMode, "script");
    owner.coreType("mihomo");
    for (const menu of [english, chinese]) {
        assert.equal(menu.getMenuItemById("mode-script").visible, false);
        assert.equal(menu.getMenuItemById("mode-script").enabled, false);
        assert.equal(menu.getMenuItemById("mode-rule").checked, true);
    }
    assert.equal(state.menuMode, "rule");
    owner.mode("script");
    owner.mode("arbitrary");
    assert.equal(state.menuMode, "rule");
    state.proxyBusy = true;
    owner.coreType("clash");
    for (const menu of [english, chinese]) {
        assert.equal(menu.getMenuItemById("mode-script").visible, true);
        assert.equal(menu.getMenuItemById("mode-script").enabled, false);
    }
    state.proxyBusy = false;
    owner.coreStatus(0);
    assert.equal(english.getMenuItemById("mode-script").enabled, true);
    owner.coreStatus(1);
    assert.equal(english.getMenuItemById("tun").enabled, false);
    owner.language("0");
    assert.equal(state.language, 0);
    owner.language("en-US");
    assert.equal(state.language, 1);
    assert.ok(refreshed > 0);
});
