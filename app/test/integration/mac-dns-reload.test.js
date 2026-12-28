"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { dnsFixture } = require("../fixtures/mac-dns");
const { SettingsRepositoryService } = require("../../main/src/main/features/settings/settings-repository-service");

function scenario(initial = "127.0.0.2") {
    let actual = initial;
    const writes = [];
    const commands = {
        async run([scope, value]) {
            assert.equal(scope, "-dns");
            if (value === "query") return { success: true, output: `wifi=${actual};` };
            writes.push(value);
            actual = value === "reset" ? "" : value;
            return { success: true, output: "" };
        }
    };
    return {
        ...dnsFixture((args) => commands.run(args)),
        commands,
        writes,
        external: (value) => (actual = value)
    };
}

function preferences(policy) {
    const home = "/fixture/.config/clash";
    const service = new SettingsRepositoryService({
        fs: { promises: { realpath: async (file) => file } },
        path: require("node:path").posix,
        platform: "darwin",
        allowedHomes: [home, "/app/data"],
        repository: { loadAsync: async () => policy, saveAsync: async () => {} }
    });
    return {
        load: (directory = home) => service.execute("settings-load", { home: directory }),
        save: (settings) => service.execute("settings-save", { home, settings }),
        read: (directory) => service.dnsResetForExit(directory)
    };
}

test("a blocked replacement restores DNS only with this session's observed settings and confirmed services", async () => {
    for (const [servers, expected] of [
        [undefined, "127.0.0.2"],
        [[], "reset"],
        [["127.0.0.4"], "127.0.0.4"]
    ]) {
        const fixture = scenario();
        const settings = preferences({});
        await settings.load();
        assert.equal(await fixture.connect().helpers.setDns(["127.0.0.3"]), true);
        if (servers) await settings.save({ isUsingResetDNSServers: true, resetDNSServers: servers });
        fixture.reload();
        assert.equal((await fixture.cleanupBlockedExit(settings.read)).dns, true);
        assert.deepEqual(fixture.writes, ["127.0.0.3", expected]);
        assert.equal(fixture.requiresDesktop(), false);
    }
    const fresh = scenario();
    assert.equal((await fresh.cleanupBlockedExit()).dns, true);
    assert.deepEqual(fresh.writes, []);
});

test("an unowned DNS setting or service cannot become a blocked exit's restore target", async () => {
    for (const kind of ["missing", "home", "invalid", "address", "sparse", "scope", "external", "lost"]) {
        const fixture = scenario();
        const settings = preferences({});
        if (kind !== "missing") await settings.load(kind === "home" ? "/app/data" : undefined);
        if (kind === "invalid" || kind === "address" || kind === "sparse")
            await settings.save({
                isUsingResetDNSServers: true,
                resetDNSServers: kind === "invalid" ? {} : kind === "sparse" ? Array(1) : ["invalid"]
            });
        const run = fixture.commands.run;
        if (kind === "lost")
            fixture.commands.run = async (args) => {
                const result = await run(args);
                if (args[1] !== "query") throw Error("lost");
                return result;
            };
        assert.equal(await fixture.connect().helpers.setDns(["127.0.0.3"]), kind !== "lost");
        fixture.reload();
        if (kind === "scope")
            fixture.commands.run = async (args) => {
                const result = await run(args);
                return { ...result, output: result.output.replace("wifi=", "cable=") };
            };
        if (kind === "external") fixture.external("127.0.0.5");
        assert.equal((await fixture.cleanupBlockedExit(settings.read)).dns, false, kind);
        assert.deepEqual(fixture.writes, ["127.0.0.3"], kind);
    }
});

test("a blocked exit waits for an old document's DNS write and readback", { timeout: 3000 }, async () => {
    const fixture = scenario();
    const settings = preferences({});
    await settings.load();
    let release, started;
    const entered = new Promise((resolve) => {
        started = resolve;
    });
    const hold = new Promise((resolve) => {
        release = resolve;
    });
    const run = fixture.commands.run;
    fixture.commands.run = async (args) => {
        const result = await run(args);
        if (args[1] === "127.0.0.3") {
            started();
            await hold;
        }
        return result;
    };
    const write = fixture.connect().helpers.setDns(["127.0.0.3"]);
    await entered;
    fixture.reload();
    const exit = fixture.cleanupBlockedExit(settings.read);
    await new Promise(setImmediate);
    assert.deepEqual(fixture.writes, ["127.0.0.3"]);
    release();
    assert.equal(await write, true);
    assert.equal((await exit).dns, true);
    assert.deepEqual(fixture.writes, ["127.0.0.3", "127.0.0.2"]);
});

test("an authorized replacement page can still restore the pre-TUN DNS, even if it starts in TUN again", async () => {
    for (const initial of ["127.0.0.2", ""]) {
        for (const applyAgain of [false, true]) {
            const fixture = scenario(initial);
            const first = fixture.connect().helpers;
            assert.equal(await first.setDns(["127.0.0.3"]), true);
            assert.equal(fixture.requiresDesktop(), true);
            fixture.reload();
            const next = fixture.connect().helpers;
            assert.deepEqual(await next.getDns(), ["127.0.0.3"]);
            assert.equal(next.hasDnsChange(), true);
            if (applyAgain) assert.equal(await next.setDns(["127.0.0.3"]), true);
            assert.equal(await next.restoreDns(["127.0.0.3"], false), true);
            assert.deepEqual(fixture.writes, ["127.0.0.3", initial || "reset"]);
            assert.equal(next.hasDnsChange(), false);
            assert.equal(fixture.requiresDesktop(), false);
            assert.equal(fixture.owner.listenerCount("did-start-navigation"), 1);
            fixture.owner.emit("destroyed");
            assert.equal(fixture.owner.listenerCount("did-start-navigation"), 0);
        }
    }
});

test("a replacement document cannot regain DNS ownership from an external change or unconfirmed write", async () => {
    for (const event of ["external", "lost", "scope", "legacy"]) {
        const fixture = scenario();
        const operate = fixture.commands.run;
        if (event === "lost")
            fixture.commands.run = async (args) => {
                const result = await operate(args);
                if (args[1] !== "query") throw Error("private error");
                return result;
            };
        const first = fixture.connect();
        assert.equal(await first.helpers.setDns(["127.0.0.3"]), event !== "lost");
        if (event === "legacy") await first.client.dns.set(["127.0.0.3"]);
        if (event === "external") fixture.external("127.0.0.9");
        if (event === "scope")
            fixture.commands.run = async (args) => {
                const result = await operate(args);
                return { ...result, output: result.output.replace("wifi=", "cable=") };
            };
        fixture.reload();
        const next = fixture.connect();
        await next.helpers.getDns();
        fixture.external("127.0.0.3");
        fixture.commands.run = operate;
        assert.equal(await next.helpers.restoreDns(["127.0.0.7"], false), false);
        assert.equal(await next.helpers.setDns(["127.0.0.4"]), false);
        assert.deepEqual(fixture.writes, event === "legacy" ? ["127.0.0.3", "127.0.0.3"] : ["127.0.0.3"]);
    }
});

test("DNS handoff stays inside the same process, trusted owner and authorized home", async () => {
    const fixture = scenario();
    const old = fixture.connect();
    assert.equal(await old.helpers.setDns(["127.0.0.3"]), true);
    fixture.reload();
    await assert.rejects(old.client.dns.restore(), /Unauthorized/);
    await assert.rejects(fixture.connect("/other").client.dns.inspect(), /outside/);
    const other = fixture.connect("/app/data");
    await assert.rejects(other.client.dns.inspect(), /unavailable/);
    assert.equal(await other.helpers.restoreDns(null, false), false);
    assert.equal(await other.helpers.setDns(["127.0.0.4"]), false);
    const restarted = scenario("127.0.0.3");
    const fresh = restarted.connect().helpers;
    await fresh.getDns();
    assert.equal(fresh.hasDnsChange(), false);
    assert.equal(await fresh.restoreDns(["127.0.0.4"], false), true);
    assert.deepEqual(restarted.writes, []);
    assert.equal(await fixture.connect().helpers.restoreDns(["127.0.0.4"], false), true);
    assert.deepEqual(fixture.writes, ["127.0.0.3", "127.0.0.2"]);
});

test("DNS preflight is single-use and document-bound; the baseline can never be supplied by IPC", async () => {
    const fixture = scenario();
    const {
        client: { dns },
        invoke
    } = fixture.connect();
    const addresses = ["127.0.0.3"];
    await assert.rejects(dns.apply(addresses, "forged"), /preflight/);
    await assert.rejects(invoke("reset", { purpose: "restore", baseline: addresses }), /Invalid DNS/);
    await assert.rejects(invoke("set", { purpose: "custom", prepared: "unused", addresses }), /Invalid DNS/);
    await assert.rejects(invoke("set", { prepared: "unused", addresses: ["bad"] }), /Invalid DNS/);
    await assert.rejects(invoke("query", { purpose: "prepare", filesPath: "/other" }), /packaged files/);
    await assert.rejects(async () => invoke("query", { purpose: "restore" }));
    const stale = await dns.prepare();
    assert.deepEqual(Object.keys(stale).sort(), ["changed", "prepared"]);
    fixture.owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    await assert.rejects(dns.apply(addresses, stale.prepared), /preflight/);
    const current = await dns.prepare();
    fixture.owner.emit("did-start-navigation", {}, "file:///fixture#profile", true, true);
    fixture.owner.emit("did-start-navigation", {}, "file:///fixture", false, false);
    assert.deepEqual(await dns.apply(addresses, current.prepared), { success: true, changed: true });
    await assert.rejects(dns.apply(addresses, current.prepared), /preflight/);
    assert.deepEqual(fixture.writes, addresses);
});

test("a retired DNS request may finish a dispatched write but never begin another", { timeout: 5000 }, async () => {
    for (const phase of ["prepare", "write", "restore"]) {
        const fixture = scenario();
        const original = fixture.commands.run;
        const old = fixture.connect().helpers;
        if (phase === "restore") assert.equal(await old.setDns(["127.0.0.3"]), true);
        let entered, release;
        const waiting = new Promise((resolve) => (entered = resolve));
        const hold = new Promise((resolve) => (release = resolve));
        fixture.commands.run = async (args) => {
            const result = await original(args);
            if ((args[1] !== "query") === (phase === "write")) {
                entered();
                await hold;
            }
            return result;
        };
        const operation = phase === "restore" ? old.restoreDns(null, false) : old.setDns(["127.0.0.3"]);
        await waiting;
        fixture.reload();
        const next = fixture.connect().helpers;
        const reading = next.getDns();
        release();
        const [result, actual] = await Promise.all([operation, reading]);
        assert.equal(result, phase === "write");
        assert.deepEqual(actual, [phase === "prepare" ? "127.0.0.2" : "127.0.0.3"]);
        assert.deepEqual(fixture.writes, phase === "prepare" ? [] : ["127.0.0.3"]);
        assert.equal(await next.restoreDns(null, false), true);
        assert.deepEqual(fixture.writes, phase === "prepare" ? [] : ["127.0.0.3", "127.0.0.2"]);
    }
});
