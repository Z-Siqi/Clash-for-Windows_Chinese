"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProvidersPage } = require("../../main/src/renderer/features/providers/page");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function fixture(api) {
    const page = createProvidersPage({
        defineComponent: (options) => options,
        Vuex: { mapState: () => ({}), mapGetters: () => ({}) },
        getLanguage: () => ({
            couldNotUpdateProvider: () => "failed",
            providerRefreshFailed: () => "readback failed",
            providerNodesMissing: () => "no nodes"
        })
    });
    const vm = { ...page.data(), ...page.methods, clashApi: api };
    return { page, vm };
}
const provider = (name) => ({
    name,
    vehicleType: "HTTP",
    proxies: [],
    isChecking: false,
    isUpdating: false,
    message: ""
});
const response = (name) => ({ status: 200, data: { providers: { [name]: provider(name) } } });

test("late Provider updates cannot overwrite a new profile's row at the old index", async () => {
    const pending = deferred();
    const { vm } = fixture({
        updateProxyProvider: () => pending.promise,
        getProxyProviders: async () => response("new"),
        getRuleProviders: async () => response("new-rule")
    });
    vm.providers = [provider("old")];
    const update = vm.handleProviderUpdate(0);
    await vm.fetchData();
    pending.resolve({ status: 204 });
    await update;
    assert.equal(vm.providers[0].name, "new");
});

test("concurrent Provider update and health check preserve each other's progress and metadata", async () => {
    const health = deferred(),
        update = deferred();
    const { vm } = fixture({
        healthCheckProxyProvider: () => health.promise,
        updateProxyProvider: () => update.promise,
        getProvider: async () => ({ status: 200, data: { ...provider("one"), updatedAt: "new-version" } })
    });
    vm.providers = [provider("one")];
    const checking = vm.handleHealthCheck(0),
        updating = vm.handleProviderUpdate(0);
    health.resolve();
    await checking;
    assert.equal(vm.providers[0].isUpdating, true);
    update.resolve({ status: 204 });
    await updating;
    assert.equal(vm.providers[0].updatedAt, "new-version");
    assert.equal(vm.providers[0].message, "no nodes");
    assert.equal(vm.providers[0].isChecking, false);
});

test("an older Provider fetch cannot replace a newer response", async () => {
    const old = deferred();
    let count = 0;
    const { vm } = fixture({
        getProxyProviders: () => (++count === 1 ? old.promise : Promise.resolve(response("new"))),
        getRuleProviders: async () => response("rules")
    });
    const previous = vm.fetchData();
    await vm.fetchData();
    old.resolve(response("old"));
    await previous;
    assert.equal(vm.providers[0].name, "new");
});

test("Provider health checks ignore duplicate clicks and leaving the page invalidates late results", async () => {
    const pending = deferred();
    let calls = 0;
    const { page, vm } = fixture({
        healthCheckProxyProvider() {
            calls++;
            return pending.promise;
        }
    });
    vm.providers = [provider("one")];
    const checking = vm.handleHealthCheck(0);
    const duplicate = vm.handleHealthCheck(0);
    assert.equal(calls, 1);
    page.beforeRouteLeave.call(vm, {}, {}, () => {});
    vm.providers = [provider("new")];
    pending.resolve();
    await Promise.all([checking, duplicate]);
    assert.equal(vm.providers[0].name, "new");
});

test("failed Provider refresh releases obsolete progress flags without unhandled rejections", async () => {
    const { vm } = fixture({
        getProxyProviders: async () => {
            throw Error("offline");
        },
        getRuleProviders: async () => response("rules")
    });
    vm.providers = [{ ...provider("one"), isUpdating: true, isChecking: true }];
    await vm.fetchData();
    assert.equal(vm.providers[0].isUpdating, false);
    assert.equal(vm.providers[0].isChecking, false);
    assert.equal(vm.ruleProviders[0]?.name, "rules");
});

test("a Provider refresh cannot rename a row from a mismatched response", async () => {
    const { vm } = fixture({
        updateProxyProvider: async () => ({ status: 204 }),
        getProvider: async () => ({ status: 200, data: provider("unrelated") })
    });
    vm.providers = [provider("current")];
    await vm.handleProviderUpdate(0);
    assert.equal(vm.providers[0].name, "current");
    assert.equal(vm.providers[0].isUpdating, false);
    assert.equal(vm.providers[0].message, "readback failed");
});

test("a profile switch clears stale rows and independent collection reads still succeed", async () => {
    let offline = false;
    const { vm } = fixture({
        getProxyProviders: async () => (offline ? { status: 503 } : response("old")),
        getRuleProviders: async () => response(offline ? "new-rule" : "old-rule")
    });
    vm.currentProfilePayload = {};
    await vm.fetchData();
    offline = true;
    await vm.fetchData();
    assert.equal(vm.providers[0]?.name, "old");
    vm.currentProfilePayload = {};
    const refresh = vm.fetchData();
    assert.deepEqual(vm.providers, []);
    await refresh;
    assert.deepEqual(vm.providers, []);
    assert.equal(vm.ruleProviders[0]?.name, "new-rule");
});

test("cancelled proxy updates and offline readback never put request errors into Vue state", async () => {
    const { vm } = fixture({
        updateProxyProvider: async () => ({ status: 204 }),
        getProvider: async () => {
            throw Error("private request details");
        }
    });
    vm.providers = [provider("one")];
    await vm.handleProviderUpdate(0);
    assert.equal(vm.providers[0].message, "readback failed");
    vm.clashApi.updateProxyProvider = async () => {
        vm.updateAbortCtl.abort();
        throw Error("cancelled");
    };
    await vm.handleProviderUpdate(0);
    assert.equal(vm.providers[0].message, "");
    assert.equal(vm.providers[0].isUpdating, false);
});

test("rule updates share one list read, skip Inline and keep partial failures independent", async () => {
    const updates = [];
    let lists = 0;
    const { vm } = fixture({
        updateRuleProvider: async (name) => {
            updates.push(name);
            return name === "failed" ? { status: 500, data: { message: "offline" } } : { status: 204 };
        },
        getRuleProviders: async () => {
            lists++;
            return {
                status: 200,
                data: {
                    providers: {
                        a: { ...provider("a"), ruleCount: 21 },
                        b: { ...provider("b"), ruleCount: 12 },
                        failed: { ...provider("failed"), ruleCount: 99 }
                    }
                }
            };
        }
    });
    vm.ruleProviders = ["a", "b", "failed", "inline"].map((name) => ({
        ...provider(name),
        vehicleType: name === "inline" ? "Inline" : "File",
        ruleCount: 1
    }));
    await vm.handleAllProvidersUpdate();
    assert.deepEqual(updates, ["a", "b", "failed"]);
    assert.equal(lists, 1);
    assert.deepEqual(
        vm.ruleProviders.map((row) => row.ruleCount),
        [21, 12, 1, 1]
    );
    assert.deepEqual(
        vm.ruleProviders.map((row) => row.message),
        ["", "", "offline", ""]
    );
    assert.equal(
        vm.ruleProviders.some((row) => row.isUpdating),
        false
    );
});

test("single and bulk updates reload File aliases after their HTTP cache, with one rule list read", async () => {
    for (const all of [false, true]) {
        const remote = deferred(),
            calls = [];
        const { vm } = fixture({
            updateRuleProvider: async (name) => {
                calls.push(name);
                if (name === "remote") await remote.promise;
                return { status: 204 };
            },
            getRuleProviders: async () => {
                calls.push("list");
                return {
                    status: 200,
                    data: {
                        providers: Object.fromEntries(vm.ruleProviders.map((p) => [p.name, { ...p, ruleCount: 3 }]))
                    }
                };
            }
        });
        vm.currentProfilePayload = {
            "rule-providers": {
                remote: { path: "cache.yaml" },
                alias: { path: "cache.yaml" },
                unrelated: { path: "local.yaml" }
            }
        };
        vm.ruleProviders = ["alias", "remote", "unrelated"].map((name) => ({
            ...provider(name),
            ruleCount: 2,
            vehicleType: name === "remote" ? "HTTP" : "File"
        }));
        const running = all ? vm.handleAllProvidersUpdate() : vm.handleRuleProviderUpdate(1);
        assert.deepEqual(calls, all ? ["remote", "unrelated"] : ["remote"]);
        assert.equal(vm.ruleProviders[0].isUpdating, true);
        remote.resolve();
        await running;
        assert.deepEqual(calls, all ? ["remote", "unrelated", "alias", "list"] : ["remote", "alias", "list"]);
        assert.deepEqual(
            vm.ruleProviders.map((row) => row.ruleCount),
            [3, 3, all ? 3 : 2]
        );
        assert.equal(
            vm.ruleProviders.some((row) => row.isUpdating),
            false
        );
    }
});

test("an implicit proxy cache alias reload is skipped after cancellation or failure", async () => {
    for (const outcome of ["cancel", "fail", "success"]) {
        const remote = deferred(),
            calls = [];
        const { vm } = fixture({
            updateProxyProvider: async (name) => {
                calls.push(name);
                if (name === "remote") return remote.promise;
                return { status: 204 };
            },
            getProvider: async (kind, name) => ({ status: 200, data: vm.providers.find((p) => p.name === name) })
        });
        vm.currentProfilePayload = {
            "proxy-providers": { remote: { path: "cache.yaml" }, alias: { path: "cache.yaml" } }
        };
        vm.providers = [provider("remote"), { ...provider("alias"), vehicleType: "File" }];
        const running = vm.handleProviderUpdate(0);
        assert.deepEqual(calls, ["remote"]);
        if (outcome === "cancel") vm.updateAbortCtl.abort();
        remote.resolve({ status: outcome === "fail" ? 503 : 204 });
        await running;
        assert.deepEqual(calls, outcome === "success" ? ["remote", "alias"] : ["remote"]);
        assert.equal(
            vm.providers.some((row) => row.isUpdating),
            false
        );
    }
});

test("switching the applied payload during a download retires pending File aliases before the next render", async () => {
    const remote = deferred(),
        calls = [];
    const { vm } = fixture({
        updateRuleProvider: (name) => {
            calls.push(name);
            return remote.promise;
        }
    });
    vm.currentProfilePayload = { "rule-providers": { remote: { path: "same" }, alias: { path: "same" } } };
    vm.ruleProviders = [provider("remote"), { ...provider("alias"), vehicleType: "File" }];
    const work = vm.handleRuleProviderUpdate(0);
    vm.currentProfilePayload = { ...vm.currentProfilePayload };
    remote.resolve({ status: 204 });
    await work;
    assert.deepEqual(calls, ["remote"]);
    assert.deepEqual(vm.ruleProviders, []);
});

test("switching core or controller retires pending HTTP cache updates and dependent File reloads", async () => {
    for (const reason of ["core", "controller"]) {
        const remote = deferred(),
            calls = [];
        const { vm } = fixture({
            updateRuleProvider: (name) => {
                calls.push(name);
                return remote.promise;
            }
        });
        vm.settings = { proxyCore: "mihomo" };
        vm.currentProfilePayload = { "rule-providers": { remote: { path: "same" }, alias: { path: "same" } } };
        vm.ruleProviders = [provider("remote"), { ...provider("alias"), vehicleType: "File" }];
        const work = vm.handleRuleProviderUpdate(0);
        if (reason === "core") vm.settings.proxyCore = "clash";
        else vm.clashApi = { ...vm.clashApi };
        remote.resolve({ status: 204 });
        await work;
        assert.deepEqual(calls, ["remote"]);
        assert.deepEqual(vm.ruleProviders, []);
    }
});

test("a delayed rule readback never overwrites a new profile with the same provider name", async () => {
    const read = deferred(),
        started = deferred();
    let calls = 0;
    const { vm } = fixture({
        updateRuleProvider: async () => ({ status: 204 }),
        getProxyProviders: async () => response("n"),
        getRuleProviders: async () => {
            if (calls++) return response("rules");
            started.resolve();
            return read.promise;
        }
    });
    vm.ruleProviders = [provider("rules")];
    const work = vm.handleRuleProviderUpdate(0);
    await started.promise;
    await vm.fetchData();
    read.resolve({ status: 200, data: { providers: { rules: { ...provider("rules"), ruleCount: 9 } } } });
    await work;
    assert.equal(vm.ruleProviders[0].ruleCount, undefined);
    assert.equal(vm.ruleProviders[0].isUpdating, false);
});
