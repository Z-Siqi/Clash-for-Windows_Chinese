"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CancelToken } = require("../../main/node_modules/axios");
const { ProxySession } = require("../../main/src/renderer/features/proxies/proxy-session");

const flush = () => new Promise(setImmediate);
function setup(t, count = 1) {
    const names = Array.from({ length: count }, (_, i) => "Group " + i);
    const proxies = {
        GLOBAL: { type: "Selector", all: ["Parent", ...names] },
        Parent: { type: "Selector", all: [...names, "plain", "healthy"], now: names[0] },
        plain: { type: "Http", history: [{ delay: 27, meanDelay: 27 }] },
        healthy: { type: "Selector", now: "plain", all: ["plain"], history: [{ delay: 24, meanDelay: 24 }] }
    };
    for (const name of names) proxies[name] = { type: "Selector", all: ["plain", "DIRECT"], now: "plain", history: [] };
    const requests = [];
    const view = {
        settings: { proxyCore: "mihomo", latencyUrl: "http://127.0.0.1:8080/check" },
        currentProfilePayload: {},
        profileRefreshTimes: 0,
        proxyRefreshTimes: 0,
        homeState: { proxyBusy: false, coreRunRevision: 0 },
        clashApi: {
            isReady: () => true,
            getProxies: async () => ({ data: { proxies } }),
            getProxyProviders: async () => ({ data: {} }),
            testProxyDelay: (name, { cancelToken }) =>
                new Promise((resolve) => {
                    requests.push({ name, cancelToken, finish: (delay) => resolve({ data: { delay } }) });
                })
        },
        delayKeyName: "delay",
        proxies: [],
        testingProxyNames: [],
        axiosCancelTokens: [],
        mode: "rule",
        get proxyInMode() {
            const name = { rule: "Parent", global: "GLOBAL" }[this.mode];
            return this.proxies.filter((group) => group.name === name);
        }
    };
    const session = new ProxySession(view, { CancelToken });
    session.activate();
    t.after(() => session.retire());
    const parent = () => view.proxies.find((group) => group.name === "Parent");
    const first = () => parent().data.all[0];
    return { session, view, proxies, requests, parent, first };
}

test("selector-only nodes and DIRECT get a single test across all parent groups, even with an offline peer", async (t) => {
    const { session, view, proxies } = setup(t, 0);
    const entries = ["Vmess", "Vless", "Shadowsocks", "DIRECT"];
    for (const name of entries) proxies[name] = { type: name === "DIRECT" ? "Direct" : name, history: [] };
    const skipped = ["REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE"];
    for (const name of skipped) proxies[name] = { history: [] };
    proxies.block = { type: "Reject" };
    proxies.broken = { type: "AnyTLS", history: [{ delay: 0 }], alive: false };
    proxies.Parent.all.push("broken", ...entries, ...skipped, "block", "missing");
    proxies.Parent.now = "DIRECT";
    proxies.Another = { type: "Selector", now: "Vmess", all: [...entries, "broken"] };
    Object.defineProperty(view, "proxyInMode", {
        get: () => view.proxies.filter(({ name }) => ["Parent", "Another"].includes(name))
    });
    const calls = [];
    view.clashApi.testProxyDelay = async (name, { params }, provider) => {
        calls.push({ name, params, provider });
        const delay = name === "broken" ? 0 : 18;
        proxies[name].history.push({ delay });
        if (!delay) throw Object.assign(Error("unreachable"), { response: { status: 503 } });
        return { status: 200, data: { delay } };
    };
    await session.fetchData();
    await flush();
    assert.deepEqual(calls.map(({ name }) => name).sort(), [...entries, "broken"].sort());
    assert.ok(
        calls.every(
            ({ params, provider }) => !provider && params.timeout === 3000 && params.url === view.settings.latencyUrl
        )
    );
    for (const group of view.proxyInMode) {
        const row = (name) => group.data.all.find((proxy) => proxy.name === name);
        for (const name of entries) assert.equal(row(name).latency, "18 ms");
        assert.equal(row("broken").latency, 0);
        assert.equal(row("broken").alive, false);
    }
    await session.fetchData(true);
    await flush();
    assert.equal(calls.length, 5);
    assert.deepEqual(Object.fromEntries(view.proxyInMode.map(({ name, data }) => [name, data.now])), {
        Parent: "DIRECT",
        Another: "Vmess"
    });
    proxies.broken.history.push({ delay: 17 });
    proxies.broken.alive = true;
    await session.fetchData(true);
    assert.equal(view.proxyInMode[0].data.all.find(({ name }) => name === "broken").latency, "17 ms");
    assert.equal(calls.length, 5);
});

test("DIRECT and selected nodes are not stuck behind a large queue of unavailable nodes", async (t) => {
    const { session, proxies, requests } = setup(t, 0);
    const slow = Array.from({ length: 16 }, (_, i) => "offline" + i);
    for (const name of slow) proxies[name] = { type: "Http", history: [{ delay: 0 }], alive: false };
    proxies.DIRECT = { type: "Direct", history: [] };
    proxies.selected = { type: "Vmess", history: [] };
    proxies.Parent.all = [...slow, "selected", "DIRECT"];
    proxies.Parent.now = "selected";
    await session.fetchData();
    assert.equal(requests.length, 4);
    assert.ok(requests.some((item) => item.name === "DIRECT"));
    assert.ok(requests.some((item) => item.name === "selected"));
    session.retire();
    for (const request of requests) request.finish(0);
    await flush();
    assert.equal(requests.length, 4);
});

test("controller failures, canceled requests and malformed replies do not mark nodes as offline", async (t) => {
    for (const kind of ["delay", "meanDelay"]) {
        const { session, view, first, proxies } = setup(t);
        view.delayKeyName = kind;
        let calls = 0;
        view.clashApi.testProxyDelay = async () => {
            calls++;
            return { status: 404, data: {} };
        };
        await session.fetchData();
        await flush();
        assert.equal(first().latency, null);
        assert.equal(first().alive, true);
        await session.fetchData(true);
        assert.equal(calls, 1);
        proxies["Group 0"].history = [{ delay: 31, meanDelay: 31 }];
        await session.fetchData(true);
        for (const failure of [
            { code: "ERR_CANCELED" },
            { code: "ECONNREFUSED" },
            { response: { status: 401 } },
            { response: { status: 404 } },
            null
        ]) {
            view.clashApi.testProxyDelay = async () => {
                if (failure) throw failure;
                return { status: 200, data: {} };
            };
            await session.handleSingleSpeedtest(view.proxyInMode[0], first());
            assert.equal(first().latency, "31 ms");
            assert.equal(first().alive, true);
        }
        view.clashApi.testProxyDelay = async () => ({ status: 504, data: {} });
        await session.handleSingleSpeedtest(view.proxyInMode[0], first());
        assert.equal(first().latency, 0);
        assert.equal(first().alive, false);
    }
});

test("automatic group checks wait for a usable snapshot, bound concurrency and stop when the route retires", async (t) => {
    const { session, view, requests } = setup(t, 7);
    view.clashApi.isReady = () => false;
    await session.fetchData();
    view.clashApi.isReady = () => true;
    view.mode = "direct";
    await session.fetchData();
    view.mode = "global";
    view.homeState.proxyBusy = true;
    await session.fetchData();
    assert.equal(requests.length, 0);
    view.homeState.proxyBusy = false;
    await session.fetchData(true);
    assert.equal(view.testingProxyNames.length, 4);
    assert.deepEqual(
        requests.map((request) => request.name),
        ["Parent", "Group 0", "Group 1", "Group 2"]
    );
    requests[0].finish(10);
    await flush();
    assert.equal(requests[4].name, "Group 3");
    session.retire();
    for (const request of requests.slice(1)) {
        assert.ok(request.cancelToken.reason);
        request.finish(999);
    }
    await flush();
    assert.equal(requests.length, 5);
    assert.deepEqual(view.testingProxyNames, []);
    assert.ok(view.proxyInMode[0].data.all.every((proxy) => ![-1, "999 ms"].includes(proxy.latency)));
});

test("a failed group is checked again only when its selected member changes", async (t) => {
    const { session, view, proxies, requests, first } = setup(t);
    const group = proxies["Group 0"];
    view.homeOperations = { persistSelectedProxy() {}, breakConnections() {} };
    view.clashApi.selectProxy = async (_name, node) => {
        group.now = node;
        return { status: 204 };
    };
    await session.fetchData();
    requests[0].finish(0);
    await flush();
    assert.equal(first().latency, 0);
    group.history = [{ delay: 0 }];
    group.alive = false;
    await session.fetchData(true);
    assert.equal(requests.length, 1);
    await session.switchProxy("Group 0", "DIRECT");
    assert.equal(requests.length, 2);
    requests[1].finish(0);
    await flush();
    await session.fetchData(true);
    assert.equal(requests.length, 2);
    proxies["Group 0"] = { ...group, now: "plain" };
    await session.fetchData(true);
    assert.equal(requests.length, 3);
    requests[2].finish(14);
    await flush();
    assert.equal(first().latency, "14 ms");
});

test("a changed downstream choice invalidates the delay of its enclosing selector", async (t) => {
    const { session, proxies, requests, first } = setup(t);
    proxies["Group 0"] = { type: "Selector", now: "inner", all: ["inner"], history: [{ delay: 23 }] };
    proxies.inner = { type: "Selector", now: "plain", all: ["plain", "DIRECT"] };
    await session.fetchData();
    assert.equal(first().latency, "23 ms");
    assert.equal(requests.length, 0);
    proxies.inner = { ...proxies.inner, now: "DIRECT" };
    await session.fetchData(true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].name, "Group 0");
    requests[0].finish(0);
    await flush();
    assert.equal(first().latency, 0);
});

test("manual Mihomo selectors use one group measurement and fall back when unsupported", async (t) => {
    const { session, view, parent, requests } = setup(t, 0);
    view.showSecIdxs = [];
    await session.fetchData();
    const groups = [];
    view.clashApi.testGroupDelay = async (name, options) => {
        groups.push([name, options.params]);
        return { status: 200, data: { plain: 19 } };
    };
    await session.startLatencyTest("Parent", 0);
    assert.deepEqual(groups, [["Parent", { timeout: 3000, url: view.settings.latencyUrl }]]);
    assert.deepEqual(
        parent().data.all.map((item) => item.latency),
        ["19 ms", 0]
    );
    assert.deepEqual(requests, []);
    assert.deepEqual(view.testingProxyNames, []);
    assert.deepEqual(view.axiosCancelTokens, []);
    view.clashApi.testGroupDelay = async () => ({ status: 404, data: {} });
    view.clashApi.testProxyDelay = async (name) => ({ status: 200, data: { delay: name === "plain" ? 61 : 18 } });
    await session.startLatencyTest("Parent", 0);
    assert.deepEqual(
        parent().data.all.map((item) => item.latency),
        ["61 ms", "18 ms"]
    );
    let batchCalls = 0;
    view.clashApi.testGroupDelay = async () => {
        batchCalls++;
        return { status: 504 };
    };
    view.settings.proxyCore = "clash";
    await session.startLatencyTest("Parent", 0);
    view.settings.proxyCore = "mihomo";
    view.delayKeyName = "meanDelay";
    await session.startLatencyTest("Parent", 0);
    assert.equal(batchCalls, 0);
    view.delayKeyName = "delay";
    await session.startLatencyTest("Parent", 0);
    assert.equal(batchCalls, 1);
    assert.deepEqual(
        parent().data.all.map((item) => item.latency),
        [0, 0]
    );
});

test("a retired selector request cannot relabel a replacement group or launch member probes", async (t) => {
    const { session, view, parent, requests } = setup(t, 0);
    view.showSecIdxs = [];
    await session.fetchData();
    let finish;
    view.clashApi.testGroupDelay = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const pending = session.startLatencyTest("Parent", 0);
    assert.equal(parent().data.all[0].latency, -1);
    session.cancelLatencyTest();
    finish({ status: 404, data: {} });
    await pending;
    assert.equal(parent().data.all[0].latency, "27 ms");
    assert.deepEqual(requests, []);
});

test("a manual group test deduplicates repeated members and updates every row", async (t) => {
    const { session, view, proxies, parent, requests } = setup(t);
    proxies.Parent.all = ["DIRECT", "DIRECT"];
    proxies.DIRECT = { type: "Direct", history: [{ delay: 26 }] };
    view.showSecIdxs = [];
    await session.fetchData();
    const measuring = session.startLatencyTest("Parent", 0);
    assert.equal(requests.length, 1);
    requests[0].finish(19);
    await measuring;
    assert.deepEqual(
        parent().data.all.map((node) => node.latency),
        ["19 ms", "19 ms"]
    );
    assert.deepEqual(view.axiosCancelTokens, []);
});

test("a lost controller stops the queue and a confirmed reconnect retries pending nodes", async (t) => {
    const { session, view, requests, first } = setup(t, 6);
    await session.fetchData();
    view.clashApi.isReady = () => false;
    await session.fetchData(true);
    assert.ok(requests.every((request) => request.cancelToken.reason));
    for (const request of requests) request.finish(0);
    await flush();
    assert.equal(requests.length, 4);
    assert.equal(first().latency, null);
    assert.equal(first().alive, true);
    view.clashApi.isReady = () => true;
    await session.fetchData(true);
    assert.equal(requests.length, 8);
    for (const request of requests.slice(4)) request.finish(17);
    await flush();
    assert.equal(first().latency, "17 ms");
    assert.equal(requests.length, 10);
    for (const request of requests.slice(8)) request.finish(14);
    await flush();
    assert.deepEqual(view.testingProxyNames, []);
});

test("manual checks take precedence over automatic checks and update all references", async (t) => {
    const { session, view, requests, parent, first } = setup(t);
    await session.fetchData();
    assert.deepEqual(
        requests.map((request) => request.name),
        ["Group 0"]
    );
    const manual = session.handleSingleSpeedtest(parent(), first());
    assert.ok(requests[0].cancelToken.reason);
    requests[1].finish(17);
    await manual;
    requests[0].finish(999);
    await flush();
    assert.equal(first().latency, "17 ms");
    assert.equal(view.proxies.find((group) => group.name === "GLOBAL").data.all[1].latency, "17 ms");
    assert.deepEqual(view.testingProxyNames, []);
});

test("group checks and paired means cannot cross controller, profile or provider revisions", async (t) => {
    for (const change of [
        (view) => view.homeState.coreRunRevision++,
        (view) => view.profileRefreshTimes++,
        (view) => view.proxyRefreshTimes++,
        (view) => {
            view.currentProfilePayload = {};
        }
    ]) {
        const { session, view, requests, first } = setup(t);
        view.delayKeyName = "meanDelay";
        await session.fetchData();
        change(view);
        await session.fetchData();
        assert.ok(requests[0].cancelToken.reason);
        requests[0].finish(999);
        requests[1].finish(10);
        await flush();
        assert.equal(requests.length, 3);
        requests[2].finish(20);
        await flush();
        assert.equal(first().latency, "15 ms");
        await session.fetchData(true);
        assert.equal(first().latency, "15 ms");
        assert.equal(requests.length, 3);
    }
});
