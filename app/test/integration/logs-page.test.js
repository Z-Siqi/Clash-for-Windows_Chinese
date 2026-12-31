"use strict";

const { mountView } = require("../fixtures/mount-view");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Vue = require("vue");
const Vuex = require("vuex");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createLogsPage } = require("../../main/src/renderer/features/logs/page");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");

const labels = new Proxy({}, { get: (_target, key) => () => String(key) });
const SelectView = {
    render() {
        return require("vue").h("span", this.$slots.default?.());
    }
};

function createPage(overrides = {}) {
    return createLogsPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        moment: () => ({ format: () => "12:34:56" }),
        flattenValues: (value) => JSON.stringify(value),
        notify() {},
        uniqueId: (() => {
            let id = 0;
            return () => String(++id);
        })(),
        connectedStatus: "connected",
        clipboard: { writeText() {} },
        readCoreLog: async () => "",
        cache: { get: () => null, put() {} },
        keys: { LOG_MOUDLE_LEVEL: "level", LOG_MODULE_STYLE: "style", LOG_MODULE_SEARCH_TEXT: "search" },
        SelectView,
        normalizeStructuredLog: (value) => value,
        parseCoreLogLine: () => null,
        ...overrides
    });
}

test("Logs page: extracted owner parses, filters and renders structured logs", () => {
    const store = Vuex.createStore({
        state: { app: { isWindowShow: true, clashStatus: "connected", mode: "rule", logFilePath: "", settings: {} } },
        getters: { clashWSClient: () => () => null },
        actions: { getMode() {} }
    });
    const Component = { mixins: [{ computed: { theme: () => "dark" } }, createPage()] };
    const vmView = mountView(Component, { store });
    const vm = vmView.vm;
    vm.parseLog({ level: "info", message: "accepted", fields: [{ key: "rAddr", value: "example:443" }] });
    vm.searchText = "accepted";
    assert.equal(vm.logList.length, 1);
    assert.equal(vm.addrFieldStr(vm.logList[0]), "example:443");
    assert.equal(vmView.classes().join(" "), "main-log-view w-full");
    assert.equal(vm.$options.__scopeId, "data-v-6acd51f2");
});

test("Logs page: stream lifecycle normalizes messages and terminates the active client", () => {
    let messageHandler;
    let terminated = 0;
    const client = {
        readyState: 1,
        on(name, callback) {
            if (name === "message") messageHandler = callback;
        },
        terminate() {
            terminated++;
        }
    };
    const page = createPage();
    const parsed = [];
    const context = mountView({
        data: () => ({ logLevel: 0, client: null }),
        render: () => null,
        methods: { ...page.methods, clashWSClient: () => client, parseLog: (value) => parsed.push(value) }
    }).vm;
    context.openLogStream();
    messageHandler(JSON.stringify({ level: "info", message: "ok", fields: [] }));
    page.methods.closeLogStream.call(context);
    assert.equal(parsed[0].message, "ok");
    assert.equal(terminated, 1);
    assert.equal(context.client, null);
    messageHandler(JSON.stringify({ message: "obsolete" }));
    assert.equal(parsed.length, 1);
});

test("hiding Logs keeps its history but prevents late preload, reconnect and level changes reopening the stream", async () => {
    const clients = [];
    let finishRead;
    const page = createPage({
        readCoreLog: () =>
            new Promise((done) => {
                finishRead = done;
            }),
        parseCoreLogLine: (message) => ({ level: "info", message, fields: [] })
    });
    const store = Vuex.createStore({
        state: { app: { isWindowShow: true, clashStatus: "connected", mode: "rule", settings: {} } },
        getters: {
            clashWSClient: () => () => {
                const client = {
                    readyState: 1,
                    on() {},
                    terminate() {
                        this.readyState = 3;
                    }
                };
                clients.push(client);
                return client;
            }
        },
        actions: { getMode() {} }
    });
    const { vm } = mountView(
        { mixins: [{ computed: { theme: () => "dark" } }, page] },
        { store, globals: { settings: store.state.app.settings } }
    );
    let entered;
    page.beforeRouteEnter({}, {}, (callback) => {
        entered = callback(vm);
    });
    store.state.app.isWindowShow = false;
    await Vue.nextTick();
    finishRead("retained");
    await entered;
    assert.equal(clients.length, 0);
    store.state.app.clashStatus = "disconnected";
    await Vue.nextTick();
    store.state.app.clashStatus = "connected";
    await Vue.nextTick();
    vm.logLevel = 1;
    await Vue.nextTick();
    assert.equal(clients.length, 0);
    store.state.app.isWindowShow = true;
    await Vue.nextTick();
    assert.equal(clients.length, 1);
    store.state.app.isWindowShow = false;
    await Vue.nextTick();
    assert.equal(clients[0].readyState, 3);
    vm.handleBtnClick();
    store.state.app.isWindowShow = true;
    await Vue.nextTick();
    assert.equal(clients.length, 1);
    vm.handleBtnClick();
    assert.equal(clients.length, 2);
    vm.searchText = "retained";
    await Vue.nextTick();
    assert.deepEqual(
        vm.logList.map((row) => row.msg),
        ["retained"]
    );
});

test("Logs details retain a different routing mode and nodes named like a mode", () => {
    const page = createPage();
    const context = { listData: [], mode: "rule" };
    const fields = [
        { key: "mode", value: "direct" },
        { key: "proxy", value: "rule" },
        { key: "rAddr", value: "example.test:443" }
    ];
    page.methods.parseLog.call(context, { level: "info", message: "accepted", fields });
    assert.deepEqual(context.listData[0].fields, fields);
    page.methods.parseLog.call(context, {
        level: "info",
        message: "accepted",
        fields: [{ key: "mode", value: "rule" }, ...fields.slice(1)]
    });
    assert.deepEqual(context.listData[1].fields, fields.slice(1), "only the redundant mode field is hidden");
});

test("Logs page: production entry delegates to the named factory", () => {
    assertRendererComposition("createLogsPage", [
        "openLogStream: function",
        "parseStringLog: function",
        "handleWindwEvent: function"
    ]);
});

test("Logs route retirement rejects stale preloads even after the cached page is entered again", async () => {
    const reads = [],
        parsed = [];
    let opened = 0;
    const listeners = new Set();
    const page = createPage({
        readCoreLog: () => new Promise((resolve) => reads.push(resolve)),
        parseCoreLogLine: (message) => ({ level: "info", message, fields: [] })
    });
    const context = {
        settings: {},
        logLevel: 0,
        client: null,
        $refs: {
            list: {
                addEventListener(_event, callback) {
                    listeners.add(callback);
                },
                removeEventListener(_event, callback) {
                    listeners.delete(callback);
                }
            }
        },
        handleScroll() {},
        getMode() {},
        parseLog: (value) => parsed.push(value),
        clashWSClient() {
            opened++;
            return null;
        }
    };
    let first, second;
    page.beforeRouteEnter({}, {}, (enter) => {
        first = enter(context);
    });
    page.beforeRouteLeave.call(context, {}, {}, () => {});
    page.beforeRouteEnter({}, {}, (enter) => {
        second = enter(context);
    });
    reads[0]("obsolete");
    await first;
    assert.deepEqual(parsed, []);
    assert.equal(opened, 0);
    reads[1]("current");
    await second;
    assert.deepEqual(
        parsed.map((value) => value.message),
        ["current"]
    );
    assert.equal(opened, 1);
    assert.equal(listeners.size, 1, "only the current route attaches its scroll listener");
    page.beforeUnmount.call(context);
    assert.equal(context.isActive, false);
    assert.equal(listeners.size, 0);
});

test("Logs stream is retired before synchronous termination callbacks can publish", () => {
    let receive;
    const parsed = [];
    const client = {
        readyState: 1,
        on(_event, callback) {
            receive = callback;
        },
        terminate() {
            receive(JSON.stringify({ message: "late" }));
        }
    };
    const page = createPage();
    const context = { logLevel: 0, client: null, clashWSClient: () => client, parseLog: (value) => parsed.push(value) };
    page.methods.openLogStream.call(context);
    page.methods.closeLogStream.call(context);
    assert.deepEqual(parsed, []);
    assert.equal(context.client, null);
});

test("Logs production adapters normalize structured socket entries and native text preloads", async () => {
    const {
        normalizeStructuredLog,
        parseCoreLogLine
    } = require("../../main/src/shared/features/clash-core/core-api-compat");
    let receive;
    const client = {
        readyState: 1,
        on(_event, callback) {
            receive = callback;
        },
        terminate() {}
    };
    const page = createPage({
        normalizeStructuredLog,
        parseCoreLogLine,
        readCoreLog: async () => 'time="2026-09-22T13:29:14+08:00" level=info msg="native entry" network=tcp'
    });
    const context = {
        settings: {},
        mode: "rule",
        logLevel: 0,
        client: null,
        listData: [],
        $refs: {},
        getMode() {},
        clashWSClient: () => client,
        parseLog(log) {
            page.methods.parseLog.call(this, log);
        }
    };
    let entered;
    page.beforeRouteEnter({}, {}, (callback) => {
        entered = callback(context);
    });
    await entered;
    receive(JSON.stringify({ level: "debug", message: "socket entry", fields: { network: "udp" } }));
    assert.deepEqual(
        context.listData.map((entry) => [entry.type, entry.msg, entry.fields]),
        [
            ["info", "native entry", [{ key: "network", value: "tcp" }]],
            ["debug", "socket entry", [{ key: "network", value: "udp" }]]
        ]
    );
    receive(
        JSON.stringify({ type: "info", payload: "[TCP] 127.0.0.1:1234 --> example.test:443 match Match using DIRECT" })
    );
    assert.equal(page.methods.addrFieldStr(context.listData.at(-1)), "example.test:443");
    page.beforeUnmount.call(context);
});
