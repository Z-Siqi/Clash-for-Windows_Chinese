"use strict";

const { mountView } = require("../fixtures/mount-view");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Vuex = require("vuex");
const Vue = require("vue");

const { largeConnections } = require("../fixtures/large-connections");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createConnectionsPage } = require("../../main/src/renderer/features/connections/page");
const { createConnectionModel } = require("../../main/src/shared/features/connections/connection-model");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");

const EmptyComponent = {
    render() {
        return require("vue").h("span", this.$slots.default?.());
    }
};
const labels = new Proxy({ locale: () => "en" }, { get: (target, key) => target[key] || (() => String(key)) });

function createPage(overrides = {}) {
    return createConnectionsPage({
        defineComponent,
        Hint: EmptyComponent,
        EscCapture: EmptyComponent,
        cache: { get: () => null, put() {} },
        keys: {},
        moment: () => ({
            format: () => "now",
            locale() {
                return this;
            },
            fromNow: () => "now"
        }),
        Vuex,
        connectedStatus: "connected",
        path,
        formatBytes: (value) => `${value} B`,
        flattenValues: (value) => JSON.stringify(value),
        notify() {},
        clipboard: { writeText() {} },
        getLanguage: () => labels,
        getLanguageIndex: () => 1,
        normalizeConnectionsSnapshot: (value) => value,
        ...overrides
    });
}

test("Connections page: extracted owner sorts, filters and formats connection data", () => {
    const page = createPage();
    const first = {
        id: "a",
        start: "2026-01-01",
        upload: 20,
        download: 10,
        metadata: { host: "a", destinationIP: "1", network: "tcp" },
        chains: []
    };
    const second = {
        id: "b",
        start: "2026-01-02",
        upload: 5,
        download: 50,
        metadata: { host: "b", destinationIP: "2", network: "tcp" },
        chains: []
    };
    const model = createConnectionModel();
    model.ingest({ connections: [first, second] });
    const ordered = page.computed.orderedConnections.call({ data: model.view({ sort: 3 }) });
    assert.deepEqual(
        ordered.map((value) => value.id),
        ["b", "a"]
    );
    assert.equal(page.methods.traffic(1536), "1.50 KB");
    assert.equal(
        page.methods.calcSpeedText.call({ traffic: page.methods.traffic }, { speed: { upload: 1024, download: 0 } }),
        "↑1.00 KB/s"
    );
    assert.equal(page.__scopeId, "data-v-39b270f2");
    assert.equal(page.components.ConnectionInfoView.__scopeId, "data-v-947c6bac");
});

test("Mihomo connection details and exact worker filters retain multi-valued fields, IPv6 and numeric zeros", () => {
    const page = createPage();
    const info = {
        id: "ipv6",
        chains: ["alpha", "Auto"],
        providerChains: ["provider A", "provider B"],
        rule: "DomainSuffix",
        rulePayload: "site.example",
        metadata: {
            network: "tcp",
            sniffHost: "site.example",
            sourceIP: "::1",
            sourcePort: "12345",
            destinationIP: "2001:db8::1",
            destinationPort: "443",
            providerChains: "wrong",
            uid: 0,
            dscp: 0,
            process: "browser",
            inboundName: "local",
            inboundUser: "no-display",
            destinationGeoIP: ["gb", "fr"],
            destinationIPASN: "AS64500",
            remoteDestination: "[::1]:443"
        }
    };
    const details = page.components.ConnectionInfoView.computed.infoData.call({ connection: info });
    assert.equal(details.Source, "[::1]:12345");
    assert.equal(details.Destination, "site.example:443");
    assert.equal(details.sniffHost, "site.example");
    assert.equal(details.providerChain, "provider B → provider A");
    assert.equal(details.UID, "0");
    assert.equal(details.DSCP, "0");
    assert.equal(details.destinationASN, "AS64500");
    assert.equal(details.destinationGeoIP, "gb, fr");
    assert.doesNotMatch(JSON.stringify(details), /no-display/);
    assert.equal(page.methods.connectionProcess(info), "browser");
    assert.equal(
        page.methods.connectionAddress({ metadata: { destinationIP: "::1", destinationPort: "443" } }),
        "[::1]:443"
    );
    const model = createConnectionModel();
    model.ingest({ connections: [info] });
    for (const [field, value] of [
        ["providerChains", "provider B"],
        ["uid", "0"],
        ["dscp", "0"],
        ["destinationGeoIP", "fr"],
        ["chains", "alpha"],
        ["inboundName", "local"],
        ["sniffHost", "site.example"],
        ["rule", "DomainSuffix"],
        ["rulePayload", "site.example"]
    ]) {
        const view = model.view({ search: field + "=" + value, field, showLabels: true });
        assert.equal(view.count, 1, field);
        assert.ok(view.labels.includes(value), field);
    }
    assert.equal(model.view({ search: "providerChains=wrong" }).count, 0);
    assert.deepEqual(info.providerChains, ["provider A", "provider B"]);
    for (const core of ["mihomo", "clash"]) {
        const types = page.computed.filterTypes.call({ settings: { proxyCore: core } });
        assert.equal(types.length, core === "clash" ? 12 : 28);
        assert.equal(
            types.some((type) => type.key === "rulePayload"),
            true
        );
        assert.equal(
            types.some((type) => type.key === "sniffHost"),
            core === "mihomo"
        );
    }
});

test("Connections keyboard search keeps the query, closes filters and releases number shortcuts", async (t) => {
    const { mountComponent } = require("../fixtures/vue-dom");
    const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");
    const { installKeyboardNavigation } = require("../../main/src/renderer/core/ui/keyboard-navigation");
    const { shouldNavigateForShortcut } = require("../../main/src/renderer/features/home/menu-shortcuts");
    const settings = Vue.reactive({ proxyCore: "mihomo" });
    const store = Vuex.createStore({ state: { app: { clashStatus: "offline", settings } } });
    const view = mountComponent(createPage({ EscCapture: createEscCapture() }), { store, globals: { settings } });
    t.after(view.unmount);
    t.after(installKeyboardNavigation(document));
    const key = (name, extra = {}) => {
        const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra });
        document.activeElement.dispatchEvent(event);
        return event;
    };
    const search = view.element.querySelector(".search-box");
    search.focus();
    search.value = "keep123";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await Vue.nextTick();
    assert.equal(shouldNavigateForShortcut({ target: document.activeElement }), false);
    key("Escape", { isComposing: true });
    assert.equal(document.activeElement, search);
    assert.ok(key("Escape").defaultPrevented);
    assert.equal(document.activeElement, document.body);
    assert.equal(shouldNavigateForShortcut({ target: document.activeElement }), true);
    assert.equal(view.vm.searchText, "keep123");
    search.focus();
    key("ArrowDown");
    // Chromium commits a changed text input when focus enters the filter.
    search.addEventListener("blur", () => search.dispatchEvent(new Event("change")), { once: true });
    await Vue.nextTick();
    const popup = view.element.querySelector(".no-esc");
    assert.equal(document.activeElement, popup);
    key("Tab");
    assert.equal(document.activeElement, popup.querySelector("[data-connection-field]"));
    key("ArrowDown");
    key("Enter");
    await Vue.nextTick();
    assert.equal(view.vm.filterTypeIndex, 1);
    assert.ok(key("Escape").defaultPrevented);
    await Vue.nextTick();
    assert.equal(view.vm.isShowTypeFilter, false);
    assert.equal(document.activeElement, search);
    key("Escape");
    assert.equal(document.activeElement, document.body);
    assert.equal(search.value, "keep123");
    search.click();
    await Vue.nextTick();
    await Vue.nextTick();
    assert.equal(document.activeElement, search);
    assert.equal(view.vm.isShowTypeFilter, true);
    key("ArrowDown");
    await Vue.nextTick();
    assert.equal(document.activeElement, view.element.querySelector(".no-esc"));
    key("Escape");
    await Vue.nextTick();
    search.click();
    await Vue.nextTick();
    await Vue.nextTick();
    key("Escape");
    await Vue.nextTick();
    await Vue.nextTick();
    assert.equal(view.vm.isShowTypeFilter, false);
    assert.equal(document.activeElement, document.body);
    assert.equal(search.value, "keep123");
});

test("a retained connection filter stays usable when only Mihomo's active field disappears", async () => {
    const settings = Vue.reactive({ proxyCore: "mihomo" });
    const store = Vuex.createStore({ state: { app: { clashStatus: "offline", settings } } });
    const view = mountView(createPage(), { store, globals: { settings } });
    try {
        const vm = view.vm;
        vm.isShowTypeFilter = true;
        vm.filterTypeIndex = vm.filterTypes.findIndex((field) => field.key === "sniffHost");
        await Vue.nextTick();
        assert.equal(vm.viewQuery().field, "sniffHost");
        settings.proxyCore = "clash";
        await Vue.nextTick();
        assert.equal(vm.filterTypeIndex, 0);
        assert.equal(vm.filterTypes[0].key, "sourceIP");
        assert.equal(vm.viewQuery().field, "sourceIP");
        vm.selectMetadataLabel("127.0.0.1");
        assert.equal(vm.searchText, "sourceIP=127.0.0.1");
        vm.filterTypeIndex = vm.filterTypes.findIndex((field) => field.key === "chains");
        settings.proxyCore = "mihomo";
        await Vue.nextTick();
        assert.equal(vm.viewQuery().field, "chains");
        assert.equal(vm.searchText, "sourceIP=127.0.0.1");
    } finally {
        view.unmount();
    }
});

test("the smoke must wait for copyable details of the selected connection", async () => {
    const {
        waitForConnectionCopy,
        waitForAuditCondition
    } = require("../fixtures/electron-security-smoke/interaction-audit");
    const writes = [];
    const page = createPage({ clipboard: { writeText: (text) => writes.push(text) } });
    const details = mountView(page.components.ConnectionInfoView, {
        props: { connection: null, formatSpeed: () => "" },
        store: Vuex.createStore({ getters: { theme: () => "dark" } })
    });
    const [selected, other] = largeConnections(2);
    const selection = {};
    page.methods.handleItemSelected.call(selection, selected);
    await Vue.nextTick();
    assert.ok(details.vm.$el.querySelector(".content-list"));
    assert.equal(details.vm.$el.querySelector(".item-value > div"), null);
    let checks = 0;
    const copy = await waitForConnectionCopy(selection, details.vm, async (button, label) => {
        assert.equal(label, "connection copy");
        assert.ok(!button());
        await details.setProps({ connection: other });
        assert.ok(details.vm.$el.querySelector(".item-value > div"));
        assert.ok(!button());
        await details.setProps({ connection: selected });
        assert.ok(button());
        checks++;
    });
    assert.equal(checks, 1);
    assert.ok(copy, "connection copy");
    copy.click();
    assert.deepEqual(writes, [selected.metadata.host]);
    await details.setProps({ connection: null });
    assert.ok(details.vm.$el.querySelector(".item-value > div"), "closed rows retain their last rendered details");
    await assert.rejects(
        waitForConnectionCopy(selection, details.vm, (button, label) => waitForAuditCondition(button, label, 0)),
        /Interaction audit: connection copy/
    );
    assert.deepEqual(writes, [selected.metadata.host]);
});

test("Connections page: stream lifecycle delegates raw snapshots and ignores retired sockets", () => {
    let messageHandler;
    let terminated = 0;
    const client = {
        on(name, callback) {
            if (name === "message") messageHandler = callback;
        },
        terminate() {
            terminated++;
        }
    };
    const page = createPage({ normalizeConnectionsSnapshot: (value) => ({ ...value, normalized: true }) });
    const received = [];
    const context = mountView({
        data: () => ({ client: null }),
        render: () => null,
        methods: { ...page.methods, clashWSClient: () => client, updateView: (value) => received.push(value) }
    }).vm;
    context.openStream();
    messageHandler(JSON.stringify({ connections: [] }));
    assert.deepEqual(received, ['{"connections":[]}']);
    page.methods.closeStream.call(context);
    assert.equal(terminated, 1);
    assert.equal(context.client, null);
    messageHandler("obsolete");
    assert.equal(received.length, 1);
});

test("Connections page: unfiltered Close All uses one semantic API request", async () => {
    let calls = 0;
    await createPage().methods.handleCloseAllConnections.call({
        searchText: "",
        closingConnections: false,
        clashApi: { closeConnections: async () => calls++ }
    });
    assert.equal(calls, 1);
});

test("Connections page: filtered Close All covers offscreen matches with bounded request concurrency", async (t) => {
    const model = createConnectionModel();
    const worker = {
        postMessage(message) {
            queueMicrotask(() => {
                if (message.payload !== undefined) model.ingest(JSON.parse(message.payload));
                if (message.operation === "beginClose") model.beginClose(message.query);
                worker.onmessage({
                    data: {
                        id: message.id,
                        ...(message.operation === "closeBatch"
                            ? { batch: model.closeBatch() }
                            : { view: model.view(message.query) })
                    }
                });
            });
        },
        terminate() {}
    };
    const vmView = mountView(
        { ...createPage({ createWorker: () => worker }), render: () => null },
        { store: Vuex.createStore({ state: { app: { clashStatus: "connected" } } }) }
    );
    const vm = vmView.vm;

    let concurrent = 0,
        maximum = 0;
    const closed = [];
    Object.defineProperty(vm, "clashApi", {
        value: {
            async closeConnection(id) {
                concurrent++;
                maximum = Math.max(maximum, concurrent);
                await new Promise((resolve) => setImmediate(resolve));
                closed.push(id);
                concurrent--;
            }
        }
    });
    vm.isActive = true;
    vm.searchText = "network=udp";
    vm.updateView(JSON.stringify({ connections: largeConnections(1000) }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(vm.data.count, 500);
    assert.ok(vm.orderedConnections.length < 30);
    await vm.handleCloseAllConnections();
    assert.equal(closed.length, 500);
    assert.ok(closed.includes("connection-999"));
    assert.ok(closed.every((id) => Number(id.split("-")[1]) % 2 === 1));
    assert.ok(maximum <= 16);
});

test("Connections page: production entry delegates to the named factory", () => {
    assertRendererComposition("createConnectionsPage", [
        'name: "ConnectionInfoView"',
        "openStream()",
        "orderedConnections()"
    ]);
});

test("Connections returns to the saved viewport without an empty worker view, including paused pages", async (t) => {
    let workers = 0;
    const page = createPage({
        createWorker: () => {
            workers++;
            const model = createConnectionModel();
            const worker = {
                terminate() {},
                postMessage(message) {
                    queueMicrotask(() => {
                        if (message.payload !== undefined) model.ingest(message.payload);
                        worker.onmessage({ data: { id: message.id, view: model.view(message.query) } });
                    });
                }
            };
            return worker;
        }
    });
    const vmView = mountView(
        { ...page, render: () => Vue.h("div", { ref: "connectionsViewport" }) },
        {
            store: Vuex.createStore({
                state: { app: { clashStatus: "connected" } },
                getters: { clashWSClient: () => () => ({ on() {}, terminate() {} }) }
            })
        }
    );
    const vm = vmView.vm;

    Object.defineProperty(vm.$refs.connectionsViewport, "clientHeight", { value: 600 });
    vm.isActive = true;
    vm.updateView({ connections: largeConnections(1000) });
    await new Promise((resolve) => setImmediate(resolve));
    vm.scrollTop = vm.$refs.connectionsViewport.scrollTop = 63000;
    vm.updateView();
    await new Promise((resolve) => setImmediate(resolve));
    for (const paused of [false, true]) {
        vm.isPause = paused;
        page.beforeRouteLeave.call(vm, {}, {}, () => {});
        vm.$refs.connectionsViewport.scrollTop = 0; // keep-alive DOM reinsertion
        const count = vm.data.count,
            previousWorkers = workers;
        page.beforeRouteEnter({ query: {} }, {}, (callback) => callback(vm));
        await Vue.nextTick();
        assert.equal(vm.$refs.connectionsViewport.scrollTop, 63000);
        assert.equal(vm.data.count, count);
        assert.equal(workers, previousWorkers, "measurement must not create an empty worker");
        if (!paused) vm.updateView({ connections: largeConnections(1000) });
        else vm.updateView();
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(vm.data.range.offset > 60000);
        assert.ok(vm.data.rows.length > 0);
        assert.equal(vm.$refs.connectionsViewport.scrollTop, 63000);
    }
    vm.$refs.connectionsViewport.scrollTop = 30000; // a native scroll awaiting event delivery
    vm.updateView({ connections: largeConnections(1000) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
        vm.$refs.connectionsViewport.scrollTop,
        30000,
        "worker replies must not overwrite a pending user scroll"
    );
});

test("Connection route searches treat equals in node names literally and retain manual metadata filters", () => {
    const model = createConnectionModel();
    model.ingest({
        connections: [
            { id: "node", start: "", metadata: { network: "tcp" }, chains: ["network=udp"] },
            { id: "metadata", start: "", metadata: { network: "udp" }, chains: ["other"] }
        ]
    });
    const vm = { setupComponent() {} };
    createPage().beforeRouteEnter({ query: { searchText: "network=udp" } }, {}, (callback) => callback(vm));
    assert.deepEqual(
        model.view({ search: vm.searchText }).rows.map((row) => row.id),
        ["node"]
    );
    assert.deepEqual(
        model.view({ search: "network=udp" }).rows.map((row) => row.id),
        ["metadata"]
    );
});
