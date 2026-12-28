"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createAppMutations } = require("../../main/src/renderer/features/application-state/mutations");
const { createAppGetters } = require("../../main/src/renderer/features/application-state/getters");
const { createAppActions } = require("../../main/src/renderer/features/application-state/actions");
const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
const { createProfileNetworkEffects } = require("../../main/src/shared/features/network/profile-network-effects");

test("state transitions retain mode/status guards, immutable profile changes and counters", () => {
    const connectionStatus = { CONNECTED: Symbol(), DISCONNECTED: Symbol() };
    const mutations = createAppMutations({ path, connectionStatus });
    const state = {
        mode: "direct",
        clashStatus: connectionStatus.DISCONNECTED,
        profiles: { index: 0, files: [{ time: "a" }] },
        errors: [],
        profileRefreshTimes: 0,
        clashAxiosFlyingRequestCount: 0
    };
    mutations.CHANGE_MODE(state, { mode: "invalid" });
    assert.equal(state.mode, "direct");
    mutations.SET_CLASH_STATUS(state, { status: "unknown" });
    assert.equal(state.clashStatus, connectionStatus.DISCONNECTED);
    mutations.SET_CLASH_STATUS(state, { status: connectionStatus.CONNECTED });
    assert.equal(state.clashStatus, connectionStatus.CONNECTED);
    const previous = state.profiles;
    mutations.APPEND_PROFILE(state, { profile: { time: "b" } });
    assert.equal(previous.files.length, 1);
    mutations.CHANGE_PROFILE(state, { index: 0, profile: { time: "c" } });
    assert.equal(previous.files[0].time, "a");
    mutations.DELETE_PROFILE(state, { index: 1 });
    assert.equal(state.profiles.files.length, 1);
    mutations.ADD_PROFILE_REFRESH_TIMES(state, {});
    assert.equal(state.profileRefreshTimes, 1);
    mutations.ADD_AXIOS_FLYING_REQUEST_COUNT(state, { count: 2 });
    assert.equal(state.clashAxiosFlyingRequestCount, 2);
    mutations.SET_IS_DEV_MODE(state, { isDevMode: true });
    assert.equal(state.isWindowShow, true);
});

test("getters select both packaged cores, theme and controller clients", () => {
    const controllerApi = { getConfig: async () => ({ data: {} }) };
    const controllerStreams = () => null;
    const getters = createAppGetters({
        path,
        platform: "win32",
        arch: "x64",
        cache: { get: () => ["B", "A"] },
        keys: {},
        trim: (value) => value.trim(),
        controllerApi,
        controllerStreams
    });
    const state = {
        settings: {},
        confData: {},
        isDevMode: false,
        exePath: path.join("test", "CFW.exe"),
        menuItems: [{ title: "A" }, { title: "B" }]
    };
    assert.equal(getters.theme(state), "unknown");
    state.settings = { systemTheme: true };
    state.shouldUseDarkTheme = true;
    assert.equal(getters.theme(state), "dark");
    assert.deepEqual(
        getters.menuItemsWithOrder(state).map((item) => item.title),
        ["B", "A"]
    );
    assert.equal(state.menuItems[0].title, "A");
    assert.match(getters.clashBinaryPath(state, { filesPath: "files" }), /mihomo-windows-amd64.exe$/);
    state.settings.proxyCore = "clash";
    assert.match(getters.clashBinaryPath(state, { filesPath: "files" }), /clash-win64.exe$/);
    assert.equal(getters.clashAxiosClient(state, { controllerPort: 0 }), null);
    assert.equal(getters.clashGotClient(state, { controllerPort: 0 }), null);
    assert.equal(getters.clashAxiosClient(state, { controllerPort: 12345 }), controllerApi);
    assert.equal(getters.clashGotClient(state, { controllerPort: 12345 }), controllerApi);
    assert.equal(getters.clashApi(state), controllerApi);
    assert.equal(getters.clashWSClient(state), controllerStreams);
});

test("mode actions tolerate offline clients without mutating state", async () => {
    const actions = createAppActions({ path, ipcRenderer: {} });
    const context = {
        commit() {
            throw Error("must not commit");
        },
        state: { settings: { proxyCore: "clash" } },
        getters: {
            clashApi: {
                getConfig: async () => {
                    throw Error("offline");
                },
                patchConfig: async () => {
                    throw Error("offline");
                }
            }
        }
    };
    await actions.getMode(context);
    await actions.setMode(context, { mode: "rule" });
});

test("mode actions normalize legacy Script mode before calling Mihomo", async () => {
    const requests = [],
        commits = [];
    const actions = createAppActions({ path, ipcRenderer: {} });
    await actions.setMode(
        {
            state: { settings: { proxyCore: "mihomo" } },
            getters: { clashApi: { patchConfig: async (body) => (requests.push(body), { status: 204 }) } },
            commit: (name, payload) => commits.push([name, payload])
        },
        { mode: "script" }
    );
    assert.deepEqual(requests, [{ mode: "rule" }]);
    assert.deepEqual(commits, [["CHANGE_MODE", { mode: "rule" }]]);
});

test("a delayed mode GET cannot overwrite a PATCH, a newer read, or a different profile", async () => {
    for (const change of ["patch", "newer-read", "profile", "directory", "client", "round-trip"]) {
        const actions = createAppActions({ path, ipcRenderer: {} });
        const commits = [];
        let reply, read;
        const entered = new Promise((resolve) => {
            read = resolve;
        });
        const api = {
            getConfig: () =>
                new Promise((resolve) => {
                    reply = resolve;
                    read();
                }),
            patchConfig: async () => ({ status: 204 })
        };
        const context = {
            state: {
                settings: {},
                profilesPath: "folder",
                profiles: { index: 0, files: [{ time: "one.yaml" }, { time: "two.yaml" }] }
            },
            getters: { clashApi: api },
            commit: (_name, { mode }) => commits.push(mode)
        };
        const pending = actions.getMode(context);
        await entered;
        api.getConfig = async () => ({ status: 200, data: { mode: "global" } });
        if (change === "patch") assert.equal(await actions.setMode(context, { mode: "global" }), true);
        if (change === "newer-read") await actions.getMode(context);
        if (change === "profile") context.state.profiles.index = 1;
        if (change === "directory") context.state.profilesPath = "different";
        if (change === "client") context.getters.clashApi = { ...api };
        if (change === "round-trip") context.state.profiles = structuredClone(context.state.profiles);
        reply({ status: 200, data: { mode: "rule" } });
        await pending;
        assert.deepEqual(commits, ["patch", "newer-read"].includes(change) ? ["global"] : []);
        await actions.getMode(context);
        assert.equal(commits.at(-1), "global");
    }
});

test("a retired mode PATCH cannot publish an old response into a newer profile session", async () => {
    const { setMode } = createAppActions({ path, ipcRenderer: {} });
    const commits = [];
    let current = true;
    const result = await setMode(
        {
            state: { settings: {} },
            getters: {
                clashApi: {
                    patchConfig: async () => {
                        current = false;
                        return { status: 204 };
                    }
                }
            },
            commit: (...args) => commits.push(args)
        },
        { mode: "global", current: () => current }
    );
    assert.equal(result, false);
    assert.deepEqual(commits, []);
});

test("selection persistence never writes an old response into a newly selected profile", async () => {
    let finish;
    let profiles = { index: 0, files: [{ time: "a" }, { time: "b" }] };
    const changes = [];
    const running = saveProxyGroupSelection({
        getProfiles: () => profiles,
        saveSelected: (selected) => changes.push(selected),
        clashApi: {
            getProxies: () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        }
    });
    profiles = { ...profiles, index: 1 };
    finish({ data: { proxies: { group: { type: "Selector", name: "group", now: "DIRECT" } } } });
    await running;
    assert.equal(changes.length, 0);
    await saveProxyGroupSelection({
        getProfiles: () => profiles,
        saveSelected: (selected) => changes.push(selected),
        clashApi: {
            getProxies: async () => ({
                data: {
                    proxies: { group: { type: "Selector", name: "group", now: "DIRECT" }, node: { type: "Direct" } }
                }
            })
        }
    });
    assert.deepEqual(changes[0], [{ name: "group", now: "DIRECT" }]);
});

test("DHCP retries stop after five attempts even when probing fails", async () => {
    let tick;
    const cancellations = [];
    const effects = createProfileNetworkEffects({
        childProcess: {},
        getPort: async () => {
            throw Error("probe failed");
        },
        setInterval: (fn) => {
            tick = fn;
            return 5;
        },
        clearInterval: (handle) => cancellations.push(handle)
    });
    effects.renewDhcp();
    for (let i = 0; i < 5; i++) await tick();
    assert.deepEqual(cancellations, [5]);
});
