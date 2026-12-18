"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { HomeStartupEnvironment } = require("../../main/src/renderer/features/home/startup-environment");

function pending() {
    let resolve;
    const promise = new Promise((answer) => {
        resolve = answer;
    });
    return { promise, resolve };
}

function fixture() {
    const events = [];
    const state = { stopping: false, devMode: true, settings: { proxyCore: "mihomo" }, clashPath: "" };
    const dependencies = {
        ipc: {
            async invoke(channel, operation, value) {
                events.push([channel, operation, value]);
                if (operation === "getPath") return value === "home" ? "/temporary/home" : "/package/cfw";
                if (operation === "getRuntimeInfo") return { portableDataExists: false, release: "10" };
                return true;
            },
            send: (...args) => events.push(args)
        },
        state: {
            read: () => state,
            visible() {},
            started() {},
            development: (value) => {
                state.devMode = value;
            },
            executable() {},
            theme() {},
            paths: (_home, folder) => {
                state.clashPath = folder;
            },
            profiles: (folder) => events.push(["profiles", folder]),
            local: (local) => events.push(["local", local]),
            dns: (addresses) => events.push(["dns", addresses])
        },
        view: { restoreRoute: async () => {}, pac: async () => {} },
        configuration: {
            initialize: async () => {},
            loadConfiguration: async () => {},
            loadSettings: async () => {},
            randomizePorts: async () => events.push(["randomize", state.settings.proxyCore])
        },
        services: {
            dns: async () => [],
            pac: async () => {},
            serviceStatus: async () => "active",
            activeStatus: "active"
        },
        platform: { join: path.join, isMac: () => false, isWindows: () => false, lightweight: () => false },
        report: (event) => events.push(["report", event])
    };
    return { owner: new HomeStartupEnvironment(dependencies), dependencies, state, events };
}

test("startup awaits saved settings before publishing the core and allocating ports", async () => {
    const item = fixture(),
        settings = pending();
    item.state.devMode = false;
    item.dependencies.configuration.loadSettings = async () => {
        await settings.promise;
        item.state.settings.proxyCore = "clash";
    };
    const operation = item.owner.prepareConfiguration();
    await new Promise(setImmediate);
    assert.equal(
        item.events.some((event) => event[0] === "core-type-changed" || event[0] === "randomize"),
        false
    );
    settings.resolve();
    assert.equal(await operation, true);
    assert.deepEqual(
        item.events.filter((event) => event[0] === "core-type-changed"),
        [["core-type-changed", "clash"]]
    );
    assert.deepEqual(
        item.events.filter((event) => event[0] === "randomize"),
        [["randomize", "clash"]]
    );
});

test("disposing during settings load cannot publish preferences or continue startup", async () => {
    const item = fixture(),
        settings = pending();
    item.dependencies.configuration.loadSettings = () => settings.promise;
    const operation = item.owner.prepareConfiguration();
    await new Promise(setImmediate);
    const before = [...item.events];
    item.owner.dispose();
    settings.resolve();
    assert.equal(await operation, false);
    assert.deepEqual(item.events, before);
});

test("a late desktop query and DNS result cannot mutate a retired renderer", async () => {
    const item = fixture(),
        visible = pending();
    item.dependencies.ipc.invoke = () => visible.promise;
    const operation = item.owner.prepareDesktop();
    item.owner.dispose();
    visible.resolve(true);
    assert.equal(await operation, false);
    assert.deepEqual(item.events, []);

    const dnsItem = fixture(),
        dns = pending();
    dnsItem.dependencies.platform.isMac = () => true;
    dnsItem.dependencies.services.dns = () => dns.promise;
    await dnsItem.owner.prepareConfiguration();
    dnsItem.owner.dispose();
    dns.resolve(["127.0.0.1"]);
    await new Promise(setImmediate);
    assert.equal(
        dnsItem.events.some((event) => event[0] === "dns"),
        false
    );
});
