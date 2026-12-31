"use strict";

require("../fixtures/compiled-templates");

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProxiesPage } = require("../../main/src/renderer/features/proxies/page");

function fixture() {
    const page = createProxiesPage({
        defineComponent: (options) => options,
        Vuex: { mapState: () => ({}), mapGetters: () => ({}), mapMutations: () => ({}), mapActions: () => ({}) },
        lodash: { debounce: (fn) => fn },
        cache: { get() {} },
        keys: {},
        scheduler: { add: () => "poll", stop() {} }
    });
    const effects = [];
    const owner = {
        proxyBusy: false,
        persistSelectedProxy: () => effects.push("persist"),
        breakConnections: () => effects.push("disconnect")
    };
    const vm = {
        ...page.data(),
        ...page.methods,
        settings: {},
        delayKeyName: "delay",
        profileRefreshTimes: 0,
        currentProfilePayload: {},
        ...homeWorkflow(owner),
        clashApi: {
            isReady: () => true,
            selectProxy: async () => ({ status: 204 }),
            getProxyProviders: async () => ({ data: { providers: {} } }),
            getProxies: async () => ({
                data: { proxies: { Auto: { type: "Selector", now: "old", all: ["old", "new"] } } }
            })
        }
    };
    return { vm, effects, owner, page };
}

test("node selection cannot bypass the active core/profile operation guard", async () => {
    const { vm, effects, owner } = fixture();
    let requests = 0;
    owner.proxyBusy = true;
    vm.clashApi.selectProxy = async () => {
        requests++;
        return { status: 204 };
    };
    await vm.switchProxy("Auto", "new");
    assert.equal(requests, 0);
    assert.deepEqual(effects, []);
});

test("the proxy page respects hidden groups, automatic selection support and the release operation", async () => {
    const { vm, page, effects, owner } = fixture();
    const groups = {
        visible: { type: "Selector", now: "a", all: ["a", "b"] },
        hidden: { type: "Selector", hidden: true, now: "a", all: ["a"] },
        automatic: { type: "URLTest", fixed: "", now: "a", all: ["a", "b"] },
        balance: { type: "LoadBalance", all: ["a", "b"] },
        a: { type: "Direct" },
        b: { type: "Reject" }
    };
    vm.currentMode = "rule";
    vm.settings = { proxyCore: "mihomo", hideUnselectableGroup: true };
    owner.persistSelectedProxy = (...args) => effects.push(args);
    vm.clashApi.getProxies = async () => ({ data: { proxies: groups } });
    vm.clashApi.selectProxy = async (group, name) => {
        groups[group].fixed = name;
        return { status: 204 };
    };
    vm.clashApi.unpinProxy = async (group) => {
        groups[group].fixed = "";
        effects.push(["release", group]);
        return { status: 204 };
    };
    await vm.fetchData();
    const shown = () => page.computed.proxyInMode.call(vm).map((group) => group.name);
    assert.deepEqual(shown(), ["visible", "automatic"]);
    await vm.switchProxy("automatic", "b");
    assert.equal(vm.proxies.find((group) => group.name === "automatic").data.fixed, "b");
    assert.equal(vm.proxies.find((group) => group.name === "automatic").data.now, "a");
    await vm.switchProxy("automatic", null);
    assert.equal(vm.proxies.find((group) => group.name === "automatic").data.fixed, "");
    for (const group of ["hidden", "balance"]) assert.equal(await vm.switchProxy(group, "a"), false);
    assert.equal(await vm.switchProxy("visible", null), false);
    vm.settings.proxyCore = "clash";
    assert.deepEqual(shown(), ["visible"]);
    assert.equal(await vm.switchProxy("automatic", "a"), false);
    assert.deepEqual(effects, [
        ["automatic", "b"],
        "disconnect",
        ["release", "automatic"],
        ["automatic", ""],
        "disconnect"
    ]);
});

test("group icon sources only accept bounded image data or explicitly allowed HTTPS", () => {
    const { groupIcon, describeGroupIcon } = require("../../main/src/renderer/core/ui/group-icon");
    const url = "https://icons.example/group.png";
    assert.equal(groupIcon(url), undefined);
    assert.equal(groupIcon(url, true), url);
    assert.equal(groupIcon("data:image/png;base64,YQ=="), "data:image/png;base64,YQ==");
    assert.deepEqual(describeGroupIcon(url, "true"), { issue: "disabled" });
    for (const emoji of ["🌍", "🇯🇵", "👩🏿‍💻", "🛡️"]) assert.deepEqual(describeGroupIcon(emoji), { emoji });
    for (const value of [
        "file:///missing",
        "http://example.org/x",
        "data:text/html,hi",
        "https://user@localhost/icon",
        "data:image/svg+xml;base64,YQ==",
        "data:image/png;base64," + "A".repeat(262144),
        url + "?q=" + "a".repeat(4096),
        "icons/local.png",
        "🌍<b>test</b>",
        "⚡⚡"
    ]) {
        assert.equal(groupIcon(value, true), undefined);
        assert.deepEqual(describeGroupIcon(value, true), { issue: "unsupported" });
    }
});

test("an obsolete node selection cannot persist into a newly fetched profile", async () => {
    const { vm, effects } = fixture();
    let finish;
    await vm.fetchData();
    vm.clashApi.selectProxy = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const selecting = vm.switchProxy("Auto", "new");
    vm.profileRefreshTimes++;
    vm.currentProfilePayload = {};
    await vm.fetchData();
    finish({ status: 204 });
    await selecting;
    assert.equal(vm.proxies[0].data.now, "old");
    assert.deepEqual(effects, []);
});

test("an ordinary refresh of the same profile does not discard a valid node selection", async () => {
    const { vm, effects } = fixture();
    let finish;
    await vm.fetchData();
    vm.clashApi.selectProxy = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const selecting = vm.switchProxy("Auto", "new");
    await vm.fetchData();
    finish({ status: 204 });
    await selecting;
    assert.equal(vm.proxies[0].data.now, "new");
    assert.deepEqual(effects, ["persist", "disconnect"]);
});

test("a confirmed re-selection identifies its exact group and choice only in the original application", async () => {
    for (const change of ["same", "coreRunRevision", "profileApplyRevision", "profilesPath"]) {
        const { vm, effects, owner } = fixture();
        Object.assign(owner, {
            coreRunRevision: 1,
            profileApplyRevision: 2,
            profilesPath: "first",
            profileActivation: { directory: "first", runningTime: "one", coreRevision: 1, phase: "applied" },
            persistSelectedProxy: (...args) => effects.push(args)
        });
        await vm.fetchData();
        const pending = vm.switchProxy("Auto", "old");
        if (change !== "same") owner[change] = change === "profilesPath" ? "second" : 3;
        await pending;
        assert.deepEqual(effects, change === "same" ? [["Auto", "old"], "disconnect"] : [], change);
    }
});

test("rapid selections serialize within one group, preserve other groups and publish successful core choices", async () => {
    const { vm, effects } = fixture();
    vm.proxies = ["Auto", "Other"].map((name) => ({ name, data: { now: "old", all: [] } }));
    const calls = [],
        pending = [];
    vm.clashApi.selectProxy = (group, name) =>
        new Promise((resolve) => {
            calls.push([group, name]);
            pending.push(resolve);
        });
    const first = vm.switchProxy("Auto", "one");
    const second = vm.switchProxy("Auto", "two");
    const other = vm.switchProxy("Other", "independent");
    assert.deepEqual(calls, [
        ["Auto", "one"],
        ["Other", "independent"]
    ]);
    pending[1]({ status: 204 });
    await other;
    pending[0]({ status: 204 });
    await first;
    await Promise.resolve();
    assert.deepEqual(calls.at(-1), ["Auto", "two"]);
    assert.equal(
        vm.proxies[0].data.now,
        "one",
        "the UI must reflect the last successful write while the next is pending"
    );
    pending[2]({ status: 204 });
    await second;
    assert.equal(vm.proxies[0].data.now, "two");
    assert.equal(vm.proxies[1].data.now, "independent");
    assert.deepEqual(effects, ["persist", "disconnect", "persist", "disconnect", "persist", "disconnect"]);
});

test("a failed final queued choice retains and persists the preceding successful core selection", async () => {
    for (const failure of ["status", "transport"]) {
        const { vm, effects } = fixture();
        vm.proxies = [{ name: "Auto", data: { now: "old" } }];
        let finish;
        vm.clashApi.selectProxy = (_group, name) =>
            name === "one"
                ? new Promise((resolve) => {
                      finish = resolve;
                  })
                : failure === "status"
                  ? Promise.resolve({ status: 404 })
                  : Promise.reject(Error("missing node"));
        const first = vm.switchProxy("Auto", "one");
        const second = vm.switchProxy("Auto", "missing");
        const completed = failure === "transport" ? assert.rejects(second, /missing node/) : second;
        finish({ status: 204 });
        await first;
        await completed;
        assert.equal(vm.proxies[0].data.now, "one");
        assert.deepEqual(effects, ["persist", "disconnect"]);
    }
});

test("failed selections release their group queue and queued choices cannot cross profiles", async () => {
    const { vm, effects } = fixture();
    vm.proxies = [{ name: "Auto", data: { now: "old" } }];
    let fail;
    const calls = [];
    vm.clashApi.selectProxy = (_group, name) => {
        calls.push(name);
        return name === "first"
            ? new Promise((_resolve, reject) => {
                  fail = reject;
              })
            : Promise.resolve({ status: 204 });
    };
    const first = vm.switchProxy("Auto", "first");
    const rejected = assert.rejects(first, /fixture/);
    const queued = vm.switchProxy("Auto", "obsolete");
    vm.profileRefreshTimes++;
    fail(Error("fixture failure"));
    await rejected;
    await queued;
    assert.deepEqual(calls, ["first"]);
    assert.deepEqual(effects, []);
    await vm.switchProxy("Auto", "current");
    assert.equal(vm.proxies[0].data.now, "current");
});

test("an old automatic group snapshot cannot cross a payload replacement with an unchanged refresh counter", async () => {
    const { vm } = fixture();
    await vm.fetchData();
    let finish;
    vm.clashApi.getProxies = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const work = vm.fetchData();
    vm.currentProfilePayload = {};
    finish({ data: { proxies: { Auto: { type: "URLTest", now: "stale", fixed: "stale", all: ["stale"] } } } });
    await work;
    assert.equal(vm.proxies[0].data.now, "old");
    assert.equal(vm.proxies[0].data.fixed, undefined);
});

test("unconfirmed proxy snapshots retire a pin even without a current node or an available controller", async () => {
    for (const reason of ["offline", "not-ready", "legacy"]) {
        const { vm, effects } = fixture();
        vm.settings.proxyCore = "mihomo";
        const online = async () => ({
            data: {
                proxies: {
                    Auto: { type: "Fallback", all: ["a", "b"], fixed: "b", now: reason === "not-ready" ? "a" : "" }
                }
            }
        });
        vm.clashApi.getProxies = online;
        await vm.fetchData();
        assert.equal(vm.proxies[0].data.fixed, "b");
        assert.equal(vm.canPin(vm.proxies[0]), true);
        if (reason === "legacy") vm.settings.proxyCore = "clash";
        vm.clashApi.getProxies = async () => {
            throw Error("offline");
        };
        if (reason === "not-ready") vm.clashApi.isReady = () => false;
        await vm.fetchData();
        assert.equal(vm.proxies[0].data.fixed, undefined, reason);
        assert.equal(vm.proxies[0].data.now, undefined, reason);
        assert.equal(vm.proxies[0].data.all.length, 2);
        assert.equal(vm.canPin(vm.proxies[0]), false);
        assert.equal(await vm.switchProxy("Auto", null), false);
        assert.deepEqual(effects, []);
        vm.clashApi.isReady = () => true;
        vm.clashApi.getProxies = online;
        await vm.fetchData();
        assert.equal(vm.canPin(vm.proxies[0]), reason !== "legacy");
        assert.equal(vm.proxyReadFailed, false);
    }
});

test("a late proxy read failure cannot clear a newer selection, controller or page", async () => {
    for (const reason of ["newer", "selected", "controller", "profile", "left", "restarted", "applied"]) {
        const { vm, page, owner } = fixture();
        await vm.fetchData();
        let fail;
        const read = vm.clashApi.getProxies;
        vm.clashApi.getProxies = () =>
            new Promise((_, reject) => {
                fail = reject;
            });
        const request = vm.fetchData();
        vm.clashApi.getProxies = read;
        if (reason === "newer") await vm.fetchData();
        if (reason === "selected") await vm.switchProxy("Auto", "new");
        if (reason === "controller") vm.clashApi = { ...vm.clashApi };
        if (reason === "restarted") owner.coreRunRevision = 1;
        if (reason === "applied") owner.profileApplyRevision = 1;
        if (reason === "profile") vm.currentProfilePayload = {};
        if (reason === "left") page.beforeRouteLeave.call(vm, {}, {}, () => {});
        fail(Error("synthetic rejection"));
        await request;
        assert.equal(vm.proxyReadFailed, false);
        assert.equal(vm.proxies[0].data.now, reason === "selected" ? "new" : "old");
    }
});

test("retiring Proxies drops late controller reads and queued selection side effects", async () => {
    const { vm, effects, page } = fixture();
    await vm.fetchData();
    let finishRead, finishSelection;
    const snapshot = await vm.clashApi.getProxies();
    vm.clashApi.getProxies = () =>
        new Promise((resolve) => {
            finishRead = resolve;
        });
    vm.clashApi.selectProxy = () =>
        new Promise((resolve) => {
            finishSelection = resolve;
        });
    const selection = vm.switchProxy("Auto", "new");
    const read = vm.fetchData();
    page.beforeRouteLeave.call(vm, {}, {}, () => {});
    finishRead(snapshot);
    finishSelection({ status: 204 });
    await Promise.all([read, selection]);
    assert.equal(vm.proxies[0].data.now, "old");
    assert.deepEqual(effects, []);
});

test("a cached Proxies reentry cannot publish a previous lifetime's successful selection", async () => {
    const { vm, effects, page } = fixture();
    await vm.fetchData();
    let finish;
    vm.clashApi.selectProxy = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const selection = vm.switchProxy("Auto", "new");
    page.beforeRouteLeave.call(vm, {}, {}, () => {});
    vm.getMode = () => {};
    let entered;
    page.beforeRouteEnter({}, {}, (callback) => {
        entered = callback(vm);
    });
    await entered;
    finish({ status: 204 });
    await selection;
    assert.equal(vm.proxies[0].data.now, "old");
    assert.deepEqual(effects, []);
    page.beforeUnmount.call(vm);
});
