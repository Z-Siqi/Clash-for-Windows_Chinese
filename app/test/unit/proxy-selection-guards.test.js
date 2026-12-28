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

test("a late proxy read failure cannot clear a newer selection, controller or page", async () => {
    for (const reason of ["newer", "selected", "controller", "profile", "left"]) {
        const { vm, page } = fixture();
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
