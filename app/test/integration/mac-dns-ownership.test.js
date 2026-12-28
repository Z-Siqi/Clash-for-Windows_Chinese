"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { homePage } = require("../fixtures/home-page");
const { refreshProfile, invalidateProfileRefresh } = require("../../main/src/renderer/entry/refresh-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

// All Darwin reads and writes stay in this fixture. Never touch host DNS.
function fixture({ first = "127.0.0.2", blocked = false, reply = "ok", custom = false, stage } = {}) {
    const entered = deferred(),
        release = deferred(),
        reread = deferred(),
        reading = deferred(),
        sent = [],
        writes = [],
        notices = [];
    let records = first,
        key = "dns",
        tunnel = true,
        otherService,
        unreadable = false;
    let delayRead = false;
    async function at(name) {
        if (stage !== name) return;
        entered.resolve();
        await release.promise;
    }
    const home = homePage({
        runtimeProcess: { platform: "darwin", arch: "arm64" },
        isMacOS: () => true,
        isWindows: () => false,
        net: require("node:net"),
        logger: { info() {}, warn: (warning) => notices.push(warning) },
        notify: (_title, body) => notices.push(body),
        getLanguage: () => createTranslator(1),
        profileFiles: {
            readProfile: async () => {
                if (delayRead) {
                    reading.resolve();
                    await reread.promise;
                }
                return tunnel ? "tun: {enable: true, auto-detect-interface: true, dns-hijack: ['127.0.0.3:53']}" : "{}";
            }
        },
        runMixin: async ({ content }) => {
            await at("prepare");
            return content;
        },
        refreshRendererProfile: refreshProfile,
        invalidateRendererProfile: invalidateProfileRefresh,
        runMacCommand: async ([action, value]) => {
            assert.equal(action, "-dns");
            if (value === "query" && reply === "slow-query") {
                entered.resolve();
                await release.promise;
            }
            if (value === "query" && unreadable) return { success: false, output: "private query" };
            if (value === "query" && reply.startsWith("multiple-")) {
                const second = reply === "multiple-different" ? "127.0.0.8" : (otherService ?? records);
                const fields = [`Network A=${records};`, `Network B=${second};`];
                if (writes.length === 1) fields.reverse();
                return { success: true, output: fields.join("\n") + "\n" };
            }
            if (value === "query") return { success: true, output: `${key}=${records};` };
            writes.push(value);
            if (writes.length > 1 && reply === "restore-unchanged") return { success: true, output: "" };
            records = value === "reset" ? "" : value;
            if (writes.length > 1 && reply === "restore-lost") throw Error("private restoration");
            if (writes.length === 1) {
                entered.resolve();
                if (blocked) await release.promise;
                if (reply === "lost") throw Error("private DNS result");
                if (reply === "false") return { success: false, output: "private DNS failure" };
            }
            return { success: true, output: "" };
        }
    });
    const vm = {
        ...home.data(),
        ...home.methods,
        clashStatus: "connected",
        createClashCoreRuntime: () => ({ getStatus: async () => ({ connected: true }) }),
        profilesPath: "isolated",
        profiles: { index: 0, files: [{ time: "a.yaml" }] },
        isInitializing: false,
        isLaunching: false,
        isSystemProxyOn: false,
        userDNS: first ? [first] : [],
        settings: { isUsingResetDNSServers: custom, resetDNSServers: ["127.0.0.4"] },
        menuItems: [],
        clashApi: {
            putConfig: async ({ payload }) => {
                sent.push(!!require("../../main/node_modules/yaml").parse(payload).tun?.enable);
                await at("put");
                if (reply === "lost-put") throw Error("private transport");
                return { status: 204 };
            },
            selectProxy: async () => {
                await at("selection");
                return { status: 204 };
            }
        },
        setCurrentProfilePayload({ payload }) {
            this.currentProfilePayload = payload;
        },
        setMenuItems() {},
        killSpawned: async () => null,
        killClashCore: async () => true
    };
    if (stage === "prepare") {
        vm.isMixinEnable = true;
        Object.assign(vm.settings, { mixinType: 1, mixinCode: "fixture" });
    }
    if (stage === "selection") vm.profiles.files[0].selected = [{ name: "GLOBAL", now: "DIRECT" }];
    return {
        vm,
        writes,
        notices,
        entered,
        release,
        sent,
        reread,
        reading,
        delay() {
            delayRead = true;
        },
        refresh: () => home.watch.finalInterfaceName.call(vm),
        apply: () => {
            tunnel = true;
            return home.watch.isAppSuspend.call(vm, false);
        },
        plain: () => {
            tunnel = false;
            return home.watch.finalInterfaceName.call(vm);
        },
        external: (value) => {
            records = value;
        },
        scope: (value = "other") => {
            key = value;
        },
        externalSecond: (value) => {
            otherService = value;
        },
        failQuery: (value = true) => {
            unreadable = value;
        },
        actual: () => records
    };
}

test("network review checks both source and interface before a pending macOS write", { timeout: 10000 }, async (t) => {
    for (const stage of ["prepare", "put", "selection", "dns-query", "dns-write"]) {
        for (const change of ["same", "body", "interface"])
            await t.test(stage + " / " + change, async () => {
                const h = fixture({
                    stage,
                    blocked: stage === "dns-write",
                    reply: stage === "dns-query" ? "slow-query" : "ok"
                });
                h.vm.finalInterfaceName = "one";
                const first = h.apply();
                await h.entered.promise;
                if (change === "interface") h.vm.finalInterfaceName = "two";
                const next = change === "body" ? h.plain() : h.refresh();
                h.release.resolve();
                const [original] = await Promise.all([first, next]);
                assert.equal(original.superseded, change === "same" ? undefined : true);
                const nextTun = change !== "body";
                assert.deepEqual(
                    h.sent,
                    change === "same" ? [true] : stage === "prepare" ? [nextTun] : [true, nextTun]
                );
                assert.deepEqual(
                    h.writes,
                    nextTun ? ["127.0.0.3"] : stage === "dns-write" ? ["127.0.0.3", "127.0.0.2"] : []
                );
                assert.equal(h.vm.profileActivation.phase, "applied");
                assert.equal(h.vm.profileApplyCount, 0);
            });
    }
});

test("a replacement arriving before an unacknowledged PUT cannot replay it or start DNS", async () => {
    const h = fixture({ stage: "put", reply: "lost-put" });
    const pending = h.apply();
    await h.entered.promise;
    const next = h.plain();
    await new Promise(setImmediate);
    h.release.resolve();
    const [first] = await Promise.all([pending, next]);
    assert.equal(first.coreState, "unknown");
    assert.equal(first.superseded, undefined);
    assert.equal(h.vm.profileActivation.phase, "unknown");
    assert.deepEqual(h.sent, [true]);
    assert.deepEqual(h.writes, []);
    assert.equal(h.vm.profileApplyCount, 0);
});

test("a completed application does not suppress a later network refresh", async () => {
    const h = fixture();
    assert.equal((await h.apply()).success, true);
    assert.equal((await h.refresh()).success, true);
    assert.deepEqual(h.sent, [true, true]);
    assert.deepEqual(h.writes, ["127.0.0.3"]);
});

test(
    "a late source comparison must finish before releasing the preflight for a DNS write",
    { timeout: 5000 },
    async () => {
        const h = fixture({ reply: "slow-query" });
        const pending = h.apply();
        await h.entered.promise;
        h.delay();
        const next = h.plain();
        await h.reading.promise;
        h.release.resolve();
        await new Promise(setImmediate);
        const earlyWrites = [...h.writes];
        h.reread.resolve();
        await Promise.all([pending, next]);
        assert.deepEqual(earlyWrites, []);
        assert.deepEqual(h.writes, []);
        assert.deepEqual(h.sent, [true, false]);
    }
);

test("DNS preflight cannot outlive a service or address change during source review", { timeout: 5000 }, async () => {
    for (const event of ["service", "value", "same"]) {
        const h = fixture({ reply: "slow-query" });
        const pending = h.apply();
        await h.entered.promise;
        h.delay();
        const next = h.refresh();
        await h.reading.promise;
        h.release.resolve();
        await new Promise(setImmediate);
        if (event === "service") h.scope();
        if (event === "value") h.external("127.0.0.8");
        h.reread.resolve();
        const [first] = await Promise.all([pending, next]);
        assert.deepEqual(h.writes, event === "same" ? ["127.0.0.3"] : []);
        assert.equal(first.success, event === "same");
        assert.deepEqual(h.sent, [true]);
        if (event !== "same") assert.equal(h.vm.profileActivation.phase, "partial");
    }
});

test("a late confirmed macOS DNS write is still restored by the next plain profile or quit", async () => {
    for (const exit of [false, true]) {
        const h = fixture({ blocked: true });
        const first = h.apply();
        await h.entered.promise;
        const next = exit ? h.vm.quit() : h.plain();
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(h.writes, ["127.0.0.3"]);
        h.release.resolve();
        const previous = await first;
        const result = await next;
        assert.equal(h.actual(), "127.0.0.2");
        assert.deepEqual(h.writes, ["127.0.0.3", "127.0.0.2"]);
        assert.equal(previous.superseded, true);
        if (!exit) assert.equal(result.success, true);
        assert.equal(h.vm.isUserDNSChanged, false);
    }
});

test("macOS DNS reset preserves an external edit, unreadable state and an unacknowledged change", async (t) => {
    for (const reason of ["manual", "interface", "unreadable", "lost", "false"]) {
        await t.test(reason, async () => {
            const h = fixture({ reply: reason });
            const result = await h.apply();
            assert.equal(result.success, !["lost", "false"].includes(reason));
            if (reason === "manual") h.external("127.0.0.8");
            if (reason === "interface") h.scope();
            if (reason === "unreadable") h.failQuery();
            const next = await h.plain();
            assert.equal(next.success, false);
            assert.equal(h.vm.profileActivation.phase, "partial");
            assert.match(next.message, /DNS/);
            assert.doesNotMatch(JSON.stringify([result, next, h.notices]), /private/);
            await h.vm.quit();
            assert.ok(h.notices.includes(createTranslator(1).profileDnsFailed()));
            assert.deepEqual(h.writes, ["127.0.0.3"]);
            assert.equal(h.actual(), reason === "manual" ? "127.0.0.8" : "127.0.0.3");
        });
    }
});

test("multiple macOS DNS rows must agree before the list-only helper can safely restore them", async () => {
    for (const first of ["127.0.0.2", ""]) {
        const h = fixture({ first, reply: "multiple-equal" });
        assert.equal((await h.apply()).success, true);
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3", first || "reset"]);
    }
    const h = fixture({ reply: "multiple-different" });
    const result = await h.apply();
    assert.equal(result.success, false);
    assert.match(result.message, /network service/);
    assert.deepEqual(h.writes, []);
});

test("returning to the same DNS value after an intervening change cannot prove ownership", async () => {
    for (const kind of ["value", "key"]) {
        const h = fixture();
        assert.equal((await h.apply()).success, true);
        if (kind === "key") h.scope();
        else h.external("127.0.0.8");
        assert.equal((await h.plain()).success, false);
        h.scope("dns");
        h.external("127.0.0.3");
        assert.equal((await h.plain()).success, false);
        assert.equal((await h.apply()).success, false);
        assert.deepEqual(h.writes, ["127.0.0.3"]);
        // The user has independently restored the known baseline. No reset is required.
        h.external("127.0.0.2");
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3"]);
        assert.equal((await h.apply()).success, true);
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3", "127.0.0.3", "127.0.0.2"]);
    }
});

test("a confirmed edit on one service revokes DNS ownership, while a failed query alone permits a fresh check", async () => {
    for (const fault of ["external", "apply-again", "retry-query"]) {
        const h = fixture({ reply: "multiple-equal" });
        assert.equal((await h.apply()).success, true);
        if (fault === "retry-query") h.failQuery();
        else h.externalSecond("127.0.0.8");
        assert.equal((await (fault === "apply-again" ? h.apply() : h.plain())).success, false);
        assert.deepEqual(h.writes, ["127.0.0.3"]);
        h.failQuery(false);
        h.externalSecond(undefined);
        assert.equal((await h.plain()).success, fault === "retry-query");
        if (fault === "retry-query") {
            assert.deepEqual(h.writes, ["127.0.0.3", "127.0.0.2"]);
            continue;
        }
        assert.equal((await h.apply()).success, false);
        await h.vm.quit();
        assert.deepEqual(h.writes, ["127.0.0.3"]);
    }
});

test("a retired DNS preflight cannot start a write, and recovery requires both acknowledgement and readback", async () => {
    const h = fixture({ reply: "slow-query" });
    const pending = h.apply();
    await h.entered.promise;
    const next = h.plain();
    h.release.resolve();
    assert.equal((await pending).superseded, true);
    assert.equal((await next).success, true);
    assert.deepEqual(h.writes, []);
    for (const reply of ["restore-lost", "restore-unchanged"]) {
        const record = fixture({ reply });
        assert.equal((await record.apply()).success, true);
        const result = await record.plain();
        assert.equal(result.success, false);
        assert.equal(record.vm.profileActivation.phase, "partial");
        assert.equal(record.vm.isUserDNSChanged, true);
        assert.doesNotMatch(JSON.stringify([result, record.notices]), /private/);
        assert.deepEqual(record.writes, ["127.0.0.3", "127.0.0.2"]);
    }
});

test("malformed custom DNS cannot request DHCP or consume the original restore", async () => {
    for (const value of [{}, false, 0, "", null, "127.0.0.5", ["invalid"]]) {
        const h = fixture({ custom: true });
        assert.equal((await h.apply()).success, true);
        h.vm.settings.resetDNSServers = value;
        assert.equal((await h.plain()).success, false);
        assert.equal(h.vm.profileActivation.phase, "partial");
        assert.ok(h.notices.length > 0);
        assert.deepEqual(h.writes, ["127.0.0.3"]);
        h.vm.settings.isUsingResetDNSServers = false;
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3", "127.0.0.2"]);
    }
    for (const value of [[], undefined]) {
        const h = fixture({ custom: true });
        assert.equal((await h.apply()).success, true);
        if (value) h.vm.settings.resetDNSServers = value;
        else delete h.vm.settings.resetDNSServers;
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3", "reset"]);
    }
});

test("DNS restoration distinguishes explicit DHCP, custom restoration and unavailable baseline", async () => {
    for (const custom of [false, true]) {
        const h = fixture({ first: "", custom });
        assert.equal((await h.apply()).success, true);
        assert.equal((await h.plain()).success, true);
        assert.deepEqual(h.writes, ["127.0.0.3", custom ? "127.0.0.4" : "reset"]);
    }
    for (const reason of ["malformed", "unreadable"]) {
        const h = fixture({ first: reason === "malformed" ? "127.0.0.2,invalid" : "127.0.0.2" });
        if (reason === "unreadable") h.failQuery();
        assert.equal((await h.apply()).success, false);
        assert.deepEqual(h.writes, []);
    }
});
