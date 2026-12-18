"use strict";

require("../fixtures/compiled-templates");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProxiesPage } = require("../../main/src/renderer/features/proxies/page");
const { homeWorkflow } = require("../fixtures/home-workflow");
const { verifyProxyNodeSelection } = require("../fixtures/electron-security-smoke/proxy-selection-proof");

function fixture(blocked = false) {
    const component = createProxiesPage({
        defineComponent: (options) => options,
        Vuex: { mapState: () => ({}), mapGetters: () => ({}), mapMutations: () => ({}), mapActions: () => ({}) },
        lodash: { debounce: (action) => action }
    });
    let finish,
        clock = 0,
        selecting;
    const effects = [];
    const page = {
        ...component.data(),
        ...component.methods,
        settings: { proxyCore: "mihomo" },
        currentProfilePayload: {},
        profileRefreshTimes: 0,
        ...homeWorkflow({
            proxyBusy: blocked,
            persistSelectedProxy: () => effects.push("persist"),
            breakConnections: () => effects.push("disconnect")
        }),
        clashApi: {
            selectProxy: () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        },
        proxies: [{ name: "Auto", data: { now: "old", all: [] } }]
    };
    const group = { getAttribute: () => "Auto", querySelectorAll: () => [visible] };
    const node = (selected) => ({
        closest: () => group,
        querySelector: () => ({ textContent: "new" }),
        classList: { contains: (name) => name === "selected" && selected }
    });
    const original = node(false);
    let visible = original;
    original.click = () => {
        selecting = page.switchProxy("Auto", "new");
    };
    page.$el = { querySelectorAll: () => [group] };
    const timing = {
        now: () => clock,
        timeout: 500,
        async tick() {
            await Promise.resolve();
            visible = node(page.proxies[0].data.now === "new");
        },
        async wait(milliseconds) {
            clock += milliseconds;
            if (clock >= 150 && finish) {
                finish({ status: 204 });
                finish = null;
            }
            await Promise.resolve();
        }
    };
    return { page, original, timing, effects, settled: () => selecting, now: () => clock };
}

test("proxy audit waits past the old 35ms tick for a genuine controller acknowledgement and the replacement DOM node", async () => {
    const item = fixture();
    assert.equal(await verifyProxyNodeSelection(item.page, item.original, item.timing), true);
    await item.settled();
    assert.ok(item.now() >= 150);
    assert.equal(item.page.proxies[0].data.now, "new");
    assert.equal(item.original.classList.contains("selected"), false);
    assert.deepEqual(item.effects, ["persist", "disconnect"]);
});

test("bounded proxy audit still rejects a selection blocked by the active profile operation", async () => {
    const item = fixture(true);
    await assert.rejects(verifyProxyNodeSelection(item.page, item.original, item.timing), /deadline/);
    assert.equal(await item.settled(), false);
    assert.equal(item.now(), 500);
    assert.equal(item.page.proxies[0].data.now, "old");
    assert.deepEqual(item.effects, []);
});
