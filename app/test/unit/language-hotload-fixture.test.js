"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { verifyLanguageHotload } = require("../fixtures/electron-security-smoke/language-hotload");

test("language hotload proof waits for durable save and reloads persisted preferences", async () => {
    let persisted = 0;
    let pending = 0;
    let writes = 0;
    let reads = 0;
    const selection = {
        items: ["简体中文"],
        index: 0,
        handleItemClick(index) {
            pending = index;
            this.index = index;
        }
    };
    const settings = {
        scrollTop: 80,
        get sections() {
            return [selection.index === 0 ? "安全" : "Security"];
        },
        async loadSettings() {
            await new Promise((resolve) => setImmediate(resolve));
            reads++;
            root.$store.state.app.settings.language = persisted;
        }
    };
    const sidebar = { tabs: [{ path: "/home" }, { path: "/settings" }] };
    const root = {
        $route: { path: "/settings" },
        $nextTick: async () => {},
        $store: {
            state: { app: { settings: { language: persisted } } },
            _actions: { FLUSH_SETTINGS: true },
            async dispatch(action) {
                assert.equal(action, "FLUSH_SETTINGS");
                await new Promise((resolve) => setImmediate(resolve));
                persisted = pending;
                writes++;
            }
        }
    };
    const context = {
        __CFW_PROBE__: {
            root: () => root,
            children: (component) =>
                component === root ? [settings, sidebar] : component === settings ? [selection] : [],
            scope: (component) =>
                component === settings ? "data-v-fc0cd1de" : component === sidebar ? "data-v-149ea1bd" : "",
            uid: () => 17
        },
        document: {
            querySelectorAll: () => [
                { innerText: selection.index === 0 ? "设置" : "Settings" },
                { innerText: selection.index === 0 ? "主页" : "General" }
            ]
        }
    };
    assert.equal(await vm.runInNewContext(`(${verifyLanguageHotload.toString()})()`, context), true);
    assert.equal(writes, 4);
    assert.equal(reads, 4);
    assert.equal(persisted, 0);
});
