"use strict";

require("../fixtures/vue-dom");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const {
    refreshProfile,
    invalidateProfileRefresh,
    refreshTapAfterSetup
} = require("../../main/src/renderer/entry/refresh-profile");
const { buildStore } = require("../fixtures/renderer-store");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { profilePage, proxiesPage } = require("../fixtures/profile-pages");
const {
    saveProxyGroupSelection,
    pendingProxySelectionTime
} = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { homePage, homeRuntime } = require("../fixtures/home-page");
const { createTunRuntime } = require("../../main/src/main/features/tun/tun-runtime");
const { createTunClient } = require("../../main/src/renderer/core/native/tun-client");
const { createNativeAdminClient } = require("../../main/src/renderer/core/native/native-admin-client");
const { registerNativeAdminIpc } = require("../../main/src/main/entry/register-native-admin-ipc");

// The activation also contains the real temporary directory (including /private on macOS).
const privateDiagnostic = "profile-fixture-private-detail";

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function fixture(t, overrides = {}, pageOptions = {}, fileSystem = fs) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-race-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const sources = [
        "interface-name: Ethernet\ndns: { enable: true, listen: ':53' }\nrules: ['MATCH,DIRECT']\n",
        "dns: { enable: false }\nrules: ['MATCH,REJECT']\n"
    ];
    fs.writeFileSync(path.join(directory, "list.yml"), "index: -1\nfiles:\n  - time: tap.yaml\n  - time: plain.yaml\n");
    for (const [index, name] of ["tap.yaml", "plain.yaml"].entries())
        fs.writeFileSync(path.join(directory, name), sources[index]);
    const { store } = buildStore({ home: directory, fileSystem, profilesRepository: pageOptions.profilesRepository });
    await store.dispatch("LOAD_PROFILES");
    const payloads = [],
        events = [],
        dialogs = [];
    const model = {
        get profiles() {
            return store.state.app.profiles;
        },
        profilesPath: directory,
        clashStatus: "connected",
        createClashCoreRuntime: () => ({ getStatus: async () => ({ connected: true }) }),
        get settings() {
            return store.state.app.settings;
        },
        confData: {},
        menuItems: [],
        clashApi: {
            async putConfig({ payload }) {
                payloads.push(yaml.parse(payload));
                return { status: 204 };
            },
            async closeConnections() {
                events.push("closeConnections");
            }
        },
        setCurrentProfilePayload({ payload }) {
            this.currentProfilePayload = payload;
        },
        setMenuItems({ items }) {
            this.menuItems = items;
        },
        resetDNS() {
            events.push("resetDns");
        },
        spawnTun2socks() {
            events.push("startTap");
            this.tun2socks = { pid: 123 };
        },
        killSpawned(processHandle) {
            if (processHandle) events.push("stopTap");
        }
    };
    model.settings.legacyTapMode = "enabled";
    const dependencies = {
        readProfileSource: (folder, name) => fs.promises.readFile(path.join(folder, name), "utf8"),
        path,
        yaml,
        platform: "win32",
        messages: {},
        profileNetworkEffects: { hasTap: () => true },
        ...overrides
    };
    model.refreshProfile = (options) => refreshProfile(model, { ...dependencies, ...options });
    model.changeProfileIndex = (payload) => store.dispatch("CHANGE_PROFILES_INDEX", payload);
    model.invalidateProfileRefresh = () => invalidateProfileRefresh(model);
    const page = profilePage({ store, parent: model, dialogs, ...pageOptions });
    return { page, model, dependencies, payloads, events, dialogs, store };
}

function candidate(model, time = "plain.yaml") {
    return { time, directory: model.profilesPath };
}

function savedProfile(model) {
    const list = yaml.parse(fs.readFileSync(path.join(model.profilesPath, "list.yml"), "utf8"));
    return list.files[list.index]?.time;
}

function profileViews(store, labels, profilesRepository = {}, overrides = {}) {
    const { pageOptions } = require("../fixtures/renderer-pages");
    return pageOptions(
        labels,
        {
            store,
            profilesRepository,
            moment: require("../../main/src/renderer/core/i18n/moment"),
            utilities: { formatBytes: String, shortenText: String },
            ...overrides
        },
        { Hint: { render: () => null } }
    );
}

test("the first visit to Profiles checks only a finished startup selection", async (t) => {
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    for (const mode of ["absent", "pending", "unchanged", "replaced"])
        await t.test(mode, async (t) => {
            const labels = createTranslator(1);
            const submitted = deferred(),
                release = deferred();
            const { model, store, payloads, dependencies } = await fixture(t, { getLanguage: () => labels });
            await store.dispatch("CHANGE_PROFILES_INDEX", { index: 1 });
            const put = model.clashApi.putConfig;
            model.clashApi.putConfig = async (request) => {
                const response = await put(request);
                submitted.resolve();
                if (mode === "pending") await release.promise;
                return response;
            };
            t.after(() => release.resolve());
            const startup = mode === "absent" ? undefined : model.refreshProfile({ initializing: true });
            if (mode === "pending") await Promise.race([submitted.promise, startup]);
            else if (startup) assert.equal((await startup).success, true);
            const original = model.profileActivation;
            if (mode === "pending") assert.equal(original.phase, "applying");
            if (mode === "replaced")
                fs.writeFileSync(path.join(model.profilesPath, "plain.yaml"), "rules: ['MATCH,EXTERNAL']\n");
            let checks = 0;
            const { server, home } = profileViews(store, labels, {
                async readProfile(directory, time) {
                    checks++;
                    return fs.promises.readFile(path.join(directory, time), "utf8");
                },
                modificationTimes: async () => ({}),
                watch: () => ({ close() {} })
            });
            model.recheckRunningProfile = home.methods.recheckRunningProfile;
            const view = mountView(server, {
                store,
                provide: homeProvider(model),
                globals: { settings: model.settings }
            });
            let entered;
            server.beforeRouteEnter({}, {}, (mount) => (entered = mount(view.vm)));
            assert.equal(await entered, undefined, "a page visit never returns a write proof");
            assert.equal(checks, Number(mode === "unchanged" || mode === "replaced"));
            assert.equal(payloads.length, mode === "absent" ? 0 : 1);
            assert.equal(savedProfile(model), "plain.yaml");
            if (mode === "replaced") {
                assert.equal(model.profileActivation.phase, "unknown");
                assert.equal(model.profileActivation.message, labels.profileFileChanged());
                assert.equal(await view.vm.handleProfileClick(1), true);
                assert.deepEqual(
                    payloads.map((p) => p.rules[0]),
                    ["MATCH,REJECT", "MATCH,EXTERNAL"]
                );
            } else assert.equal(model.profileActivation, original);
            if (mode === "unchanged") {
                const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
                const proof = await verifyProfileSource(model, "plain.yaml", dependencies.readProfileSource);
                assert.equal(typeof proof, "string");
            }
            release.resolve();
            if (mode === "pending") assert.equal((await startup).success, true);
        });
});

test("returning to Profiles checks the running file without reapplying it", async (t) => {
    const { nextTick, shallowRef } = require("vue");
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    for (const mode of ["text", "external", "touch", "unreadable", "retired", "restart"])
        await t.test(mode, async (t) => {
            const labels = createTranslator(mode === "text" ? 0 : 1);
            let mixes = 0;
            const h = await fixture(t, {
                getLanguage: () => labels,
                runMixin: ({ content }) => {
                    mixes++;
                    return content;
                }
            });
            const { store, model, page, payloads, events } = h;
            model.isMixinEnable = true;
            Object.assign(model.settings, { mixinType: 1, mixinCode: "inert fixture" });
            const status = shallowRef(null);
            Object.defineProperty(model, "profileActivation", {
                get: () => status.value,
                set: (v) => (status.value = v)
            });
            assert.equal(await page.handleProfileClick(1), true);
            const original = status.value;
            const file = path.join(model.profilesPath, "plain.yaml");
            const changed = "rules: ['MATCH,EXTERNAL']\n";
            const held = deferred();
            let checking = false,
                notify;
            const { server, home } = profileViews(store, labels, {
                async readProfile(directory, time) {
                    if (checking && mode === "unreadable") throw Error("private read");
                    if (checking && (mode === "retired" || mode === "restart")) await held.promise;
                    return h.dependencies.readProfileSource(directory, time);
                },
                async writeProfile(directory, time, value) {
                    await fs.promises.writeFile(path.join(directory, time), value);
                    notify(time);
                },
                modificationTimes: async () => ({}),
                watch(_directory, onChange) {
                    notify = onChange;
                    return { close() {} };
                }
            });
            model.recheckRunningProfile = home.methods.recheckRunningProfile;
            const view = mountView(server, {
                store,
                provide: homeProvider(model),
                globals: { settings: model.settings, $code: async () => ({ code: changed }) }
            });
            const enter = () => {
                let entered;
                server.beforeRouteEnter({}, {}, (mount) => (entered = mount(view.vm)));
                return entered;
            };
            const leave = () => server.beforeRouteLeave.call(view.vm, {}, {}, () => {});
            await enter();
            const initialEvents = events.slice();
            if (mode === "text") await view.vm.openProfile(model.profiles.files[1]);
            else if (mode === "touch") fs.utimesSync(file, new Date(), new Date());
            else if (mode !== "unreadable") {
                fs.writeFileSync(file + ".replacement", changed);
                fs.renameSync(file + ".replacement", file);
                notify("plain.yaml");
            }
            leave();
            checking = true;
            const entering = enter();
            if (mode === "retired") leave();
            if (mode === "restart") model.coreRunRevision = 2;
            held.resolve();
            await entering;
            await nextTick();
            assert.deepEqual([payloads.length, mixes], [1, 1]);
            assert.deepEqual(events, initialEvents);
            assert.equal(savedProfile(model), "plain.yaml");
            if (["touch", "retired", "restart"].includes(mode)) {
                assert.equal(status.value, original);
                if (mode === "touch") assert.equal(view.findAll(".item-cur").length, 1);
                return;
            }
            assert.equal(status.value.phase, "unknown");
            assert.equal(view.findAll(".item-cur").length, 0);
            const notice = view.get(".cfw-profile-status").text();
            assert.ok(notice.includes(labels.profileFileChanged()));
            assert.ok(!notice.includes("private"));
            checking = false;
            assert.equal(await view.vm.handleProfileClick(1), true);
            assert.deepEqual([payloads.length, mixes], [2, 2]);
            assert.deepEqual(payloads[1].rules, mode === "unreadable" ? ["MATCH,REJECT"] : ["MATCH,EXTERNAL"]);
            assert.equal(status.value.phase, "applied");
        });
});

test("Profiles sorts by file identity and writes a manual choice only through the confirmed Home apply", async (t) => {
    const { nextTick, shallowRef } = require("vue");
    const Router = require("vue-router");
    const { createRendererRouter } = require("../../main/src/renderer/features/renderer-ui/router");
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    const { store, model, payloads } = await fixture(t);
    const pages = profileViews(store, createTranslator(1));
    model.changeProfileIndex = pages.home.methods.changeProfileIndex.bind({ $store: store });
    assert.equal((await model.refreshProfile({ candidate: candidate(model, "tap.yaml") })).success, true);
    let reordered, click, writing;
    const selections = [];
    const dispatch = store.dispatch;
    store.dispatch = (name, payload) => {
        if (name === "REORDER_PROFILES") return (reordered = dispatch(name, payload));
        if (name === "CHANGE_PROFILES_INDEX") {
            selections.push([
                payload.time,
                payload.index,
                typeof payload.current,
                /^[a-f0-9]{64}$/.test(payload.sourceDigest),
                payloads.length
            ]);
            return (writing = dispatch(name, payload));
        }
        return dispatch(name, payload);
    };
    model.requestProfileSelection = (action) => (click = action());
    const router = createRendererRouter({ Router, pages, history: Router.createMemoryHistory() });
    const record = router.resolve("/home/server").matched.at(-1);
    const page = mountView(record.components.default, {
        store,
        provide: { ...homeProvider(model), [Router.matchedRouteKey]: shallowRef(record) },
        globals: { settings: model.settings }
    });
    const list = page.findComponent(require("vuedraggable"));
    const item = list.find(".list-item").element;
    // Invoke the callbacks installed on Sortable. It moves the DOM node
    // before Vue Draggable emits the reordered list through v-model.
    const event = { item, from: item.parentElement, oldIndex: 0, newIndex: 1 };
    const sortable = list.vm._sortable.options;
    sortable.onStart(event);
    await nextTick();
    event.from.appendChild(item);
    sortable.onUpdate(event);
    sortable.onEnd(event);
    assert.equal(await reordered, true);
    await nextTick();
    assert.deepEqual(
        model.profiles.files.map((entry) => entry.time),
        ["plain.yaml", "tap.yaml"]
    );
    assert.equal(model.profiles.index, 1);
    assert.equal(savedProfile(model), "tap.yaml");
    assert.deepEqual(selections, []);
    assert.equal(payloads.length, 1);
    await page.findAll(".list-item")[0].trigger("click");
    const applied = await click;
    await writing;
    assert.deepEqual(selections, [["plain.yaml", 0, "function", true, 2]]);
    assert.equal(applied, true);
    assert.equal(model.profiles.index, 0);
    assert.equal(savedProfile(model), "plain.yaml");
    assert.equal(payloads[1].dns.enable, false);
});

test("a candidate reaches Core before its identity is saved and is resolved again after a reorder", async (t) => {
    const { model, store } = await fixture(t);
    assert.equal((await model.refreshProfile({ candidate: candidate(model, "tap.yaml") })).success, true);
    const started = deferred(),
        reply = deferred();
    model.clashApi.putConfig = async ({ payload }) => {
        assert.equal(yaml.parse(payload).dns.enable, false);
        started.resolve();
        return reply.promise;
    };
    const pending = model.refreshProfile({ candidate: candidate(model) });
    await started.promise;
    assert.equal(savedProfile(model), "tap.yaml");
    assert.equal(model.profiles.index, 0);
    assert.equal(model.profileActivation.pendingTime, "plain.yaml");
    assert.equal(model.profileActivation.runningTime, "tap.yaml");
    await store.dispatch("REORDER_PROFILES", { times: ["plain.yaml", "tap.yaml"] });
    reply.resolve({ status: 204 });
    const outcome = await pending;
    assert.equal(outcome.success, true);
    assert.equal(savedProfile(model), "plain.yaml");
    assert.equal(model.profiles.index, 0);
    assert.equal(model.profileActivation.runningTime, "plain.yaml");
    assert.equal(model.profileActivation.phase, "applied");
    assert.equal(JSON.stringify(model.profileActivation).includes("dns"), false);
});

test("an unexpected post-apply exception cannot leave a pending card or expose private diagnostics", async (t) => {
    const h = await fixture(t, {
        onProfileApplied() {
            throw Error("private listener");
        }
    });
    assert.equal(await h.page.handleProfileClick(0), false);
    assert.equal(h.model.profileActivation.phase, "unknown");
    assert.equal(h.model.profileActivation.pendingTime, undefined);
    assert.equal(h.model.profileActivation.runningTime, undefined);
    assert.ok(!JSON.stringify(h.dialogs).includes("private"));
    assert.equal(savedProfile(h.model), undefined);
    h.dependencies.onProfileApplied = undefined;
    assert.equal(await h.page.handleProfileClick(1), true);
});

test("changing a candidate's mode or group choice during PUT prevents publishing an obsolete preference snapshot", async (t) => {
    for (const patch of [{ mode: "global" }, { selected: [{ name: "proxy", now: "DIRECT" }] }]) {
        const h = await fixture(t);
        h.model.clashApi.putConfig = async () => {
            await h.store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch });
            return { status: 204 };
        };
        assert.equal(await h.page.handleProfileClick(1), false);
        assert.equal(savedProfile(h.model), undefined);
        assert.equal(h.model.profileActivation.runningTime, undefined);
        assert.equal(h.model.profileActivation.pendingTime, undefined);
    }
});

test("the Home preference action verifies both the original subscription identity and the file contents", async (t) => {
    for (const scenario of ["different-url", "different-source", "unchanged"]) {
        const h = await fixture(t);
        assert.equal(await h.page.switchProfile(1), true);
        const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
        const methods = homePage({
            verifyProfileSource,
            profileFiles: { readProfile: h.dependencies.readProfileSource }
        }).methods;
        h.model.$store = h.store;
        if (scenario === "different-url")
            await h.store.dispatch("PATCH_PROFILE", {
                time: "plain.yaml",
                patch: { url: "https://fixture.invalid/new" }
            });
        if (scenario === "different-source")
            fs.writeFileSync(path.join(h.model.profilesPath, "plain.yaml"), "mode: global");
        const saved = await methods.patchProfile.call(h.model, {
            time: "plain.yaml",
            patch: { mode: "rule" },
            current: () => true
        });
        assert.equal(saved, scenario === "unchanged");
        assert.equal(h.model.profiles.files[1].mode, scenario === "unchanged" ? "rule" : undefined);
        assert.equal(h.model.profileActivation.phase, scenario === "unchanged" ? "applied" : "unknown");
    }
});

test("a pending selector snapshot follows its running file across a reorder only within the same source and session", async (t) => {
    const { pageOptions } = require("../fixtures/renderer-pages");
    for (const change of ["reorder", "rename", "url", "headers", "generation", "directory", "core"]) {
        const { model, store, page, dependencies, payloads } = await fixture(t);
        const { methods } = pageOptions(createTranslator(1), {
            store,
            yaml,
            logger: {},
            processObject: { platform: dependencies.platform },
            profileNetworkEffects: dependencies.profileNetworkEffects,
            profilesRepository: { readProfile: dependencies.readProfileSource }
        }).home;
        model.refreshProfile = methods.refreshProfile;
        const directory = model.profilesPath;
        const pending = deferred();
        const writes = [];
        model.$store = store;
        Object.defineProperty(model, "pfs", { get: () => model.profiles });
        model.patchProfile = (payload) => {
            writes.push(payload.time);
            return methods.patchProfile.call(model, payload);
        };
        assert.equal(await page.switchProfile(1), true);
        assert.equal(payloads.length, 1);
        assert.equal(payloads[0].dns.enable, false);
        assert.equal(store.state.app.profileRefreshTimes, 1);
        model.clashApi.getProxies = () => pending.promise;
        const saving = methods.persistSelectedProxy.call(model);
        assert.equal(pendingProxySelectionTime(model.clashApi), "plain.yaml");
        await store.dispatch("REORDER_PROFILES", { times: ["plain.yaml", "tap.yaml"] });
        if (["rename", "url", "headers"].includes(change))
            await store.dispatch("PATCH_PROFILE", {
                time: "plain.yaml",
                patch: { [change === "rename" ? "name" : change]: "changed" }
            });
        if (change === "generation") model.profileApplyRevision++;
        if (change === "directory") model.profilesPath = path.join(directory, "other");
        if (change === "core") model.coreRunRevision = 2;
        const patches = [];
        const release = store.subscribeAction(({ type, payload }) => {
            if (type === "PATCH_PROFILE")
                patches.push([
                    payload.time,
                    Object.keys(payload.patch),
                    typeof payload.current,
                    typeof payload.verifySource
                ]);
        });
        pending.resolve({ data: { proxies: { group: { type: "Selector", name: "group", now: "later" } } } });
        await saving;
        release();
        const same = change === "reorder" || change === "rename";
        assert.deepEqual(writes, same ? ["plain.yaml"] : [], change);
        assert.deepEqual(patches, same ? [["plain.yaml", ["selected"], "function", "function"]] : [], change);
        assert.equal(pendingProxySelectionTime(model.clashApi), undefined);
        const disk = yaml.parse(fs.readFileSync(path.join(directory, "list.yml"), "utf8"));
        for (const list of [model.profiles, disk]) {
            assert.equal(list.index, 0);
            assert.equal(list.files[0].time, "plain.yaml");
            if (change === "rename") assert.equal(list.files[0].name, "changed");
            assert.deepEqual(list.files[0].selected, same ? [{ name: "group", now: "later" }] : undefined);
            assert.equal(list.files[1].selected, undefined);
        }
    }
});

test("a confirmed mixed port change restarts only the existing TAP under its accepted policy", async (t) => {
    for (const event of ["update", "inactive", "changed", "unknown", "failed", "stop failed", "retired", "replaced"]) {
        await t.test(event, async (t) => {
            const source = deferred();
            let hold = false;
            const { model, page, events, payloads } = await fixture(t, {
                async readProfileSource(folder, name) {
                    if (hold) await source.promise;
                    return fs.promises.readFile(path.join(folder, name), "utf8");
                }
            });
            const alerts = [];
            const labels = createTranslator("en-US");
            const actions = homePage({
                getLanguage: () => labels,
                showMessageBox: async ({ message }) => alerts.push(message),
                refreshTapRuntime: (vm, options) =>
                    refreshTapAfterSetup(vm, { ...options, connectedStatus: "connected" }, options.installed)
            }).methods;
            model.mixedPort = 7890;
            assert.equal(await page.switchProfile(0), true);
            const previous = model.tun2socks;
            assert.ok(previous);
            events.length = 0;
            model.mixedPort = 24001;
            model.spawnTun2socks = () => {
                events.push(["start", model.mixedPort]);
                if (event === "failed") throw Error("private start details");
                model.tun2socks = { pid: 456 };
                return true;
            };
            if (event === "inactive") model.tun2socks = null;
            if (event === "changed") fs.writeFileSync(path.join(model.profilesPath, "tap.yaml"), "mode: global");
            if (event === "unknown") model.profileActivation = { phase: "unknown" };
            if (event === "stop failed") model.killSpawned = () => false;
            hold = true;
            const operation = actions.rebindActiveTap.call(model, 24001);
            if (event === "retired") model.coreRunRevision = 22;
            if (event === "replaced") model.tun2socks = { pid: 814 };
            source.resolve();
            await operation;
            assert.equal(payloads.length, 1);
            assert.deepEqual(events, ["update", "failed"].includes(event) ? ["stopTap", ["start", 24001]] : []);
            if (event === "update") assert.equal(model.tun2socks.pid, 456);
            else if (event === "failed" || event === "inactive") assert.equal(model.tun2socks, null);
            else if (event === "replaced") assert.equal(model.tun2socks.pid, 814);
            else assert.equal(model.tun2socks, previous);
            assert.deepEqual(
                alerts,
                ["failed", "stop failed", "changed", "unknown"].includes(event) ? [labels.mixedPortTapFailed()] : []
            );
        });
    }
});

test("a source replaced after the preference check cannot lend TAP authority to a later installer", async (t) => {
    for (const edit of ["save", "before-install"]) {
        const h = await fixture(t);
        assert.equal(await h.page.switchProfile(0), true);
        const replace = () => fs.writeFileSync(path.join(h.model.profilesPath, "tap.yaml"), "mode: global");
        if (edit === "save") {
            const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
            const methods = homePage({
                profileFiles: { readProfile: h.dependencies.readProfileSource },
                verifyProfileSource: async (...args) => {
                    const proof = await verifyProfileSource(...args);
                    if (proof) replace();
                    return proof;
                }
            }).methods;
            h.model.$store = h.store;
            const result = await methods.patchProfile
                .call(h.model, { time: "tap.yaml", patch: { mode: "global" }, current: () => true })
                .catch(() => false);
            assert.equal(result, false);
            assert.equal(h.model.profiles.files[0].mode, undefined);
            assert.equal(h.model.profileActivation.phase, "unknown");
        } else replace();
        assert.equal(h.model.currentProfilePayload.dns.listen, ":53");
        h.model.clashStatus = "connected";
        h.model.tun2socks = null;
        h.events.length = 0;
        const result = await refreshTapAfterSetup(h.model, { connectedStatus: "connected" }, true);
        assert.equal(result.success, false, edit);
        assert.equal(h.model.profileActivation.phase, "unknown", edit);
        assert.deepEqual(h.events, [], edit);
        assert.equal(h.payloads.length, 1);
        assert.equal(savedProfile(h.model), "tap.yaml");
    }
});

test("retired profile evidence cannot start TAP or restore an old configuration", async (t) => {
    for (const reason of ["content", "url", "removed", "retained"]) {
        const h = await fixture(t);
        assert.equal(await h.page.switchProfile(0), true);
        const before = h.model.profiles;
        if (reason === "content") {
            fs.writeFileSync(path.join(h.model.profilesPath, "tap.yaml"), "mode: global");
            const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
            assert.equal(await verifyProfileSource(h.model, "tap.yaml", h.dependencies.readProfileSource), false);
        } else {
            const next = {
                ...before,
                files:
                    reason === "removed"
                        ? [before.files[1]]
                        : [
                              {
                                  ...before.files[0],
                                  ...(reason === "url"
                                      ? { url: "https://example.invalid/changed" }
                                      : { mode: "direct" })
                              },
                              before.files[1]
                          ]
            };
            homePage().watch.profiles?.call(h.model, next, before);
        }
        assert.equal(h.model.profileActivation.phase, reason === "retained" ? "applied" : "unknown", reason);
        h.model.clashStatus = "connected";
        const starts = h.events.filter((event) => event === "startTap").length;
        await refreshTapAfterSetup(h.model, { hasTap: () => true, connectedStatus: "connected" }, true);
        assert.equal(
            h.events.filter((event) => event === "startTap").length,
            starts + Number(reason === "retained"),
            reason
        );
        if (reason === "retained") continue;
        fs.writeFileSync(
            path.join(h.model.profilesPath, "plain.yaml"),
            "interface-name: Ethernet\ndns: {enable: true, listen: ':53'}"
        );
        h.model.spawnTun2socks = () => {
            throw Error("not ready");
        };
        assert.equal(await h.page.switchProfile(1), false);
        assert.equal(h.payloads.length, 2, reason);
    }
});

test("replacing or deleting the candidate during preparation or a pending PUT cannot save it as running", async (t) => {
    for (const when of ["preparing", "submitting", "deleted", "core"]) {
        const { model, store, dependencies, payloads } = await fixture(t);
        const replace = () => fs.writeFileSync(path.join(model.profilesPath, "tap.yaml"), "rules: ['MATCH,REJECT']\n");
        if (when === "preparing")
            dependencies.profileNetworkEffects.hasTap = async () => {
                replace();
                return true;
            };
        else
            model.clashApi.putConfig = async () => {
                payloads.push(1);
                if (when === "submitting") replace();
                if (when === "deleted") await store.dispatch("DELETE_PROFILE", { index: 0 });
                if (when === "core") model.coreRunRevision = 2;
                return { status: 204 };
            };
        const result = await model.refreshProfile({ candidate: candidate(model, "tap.yaml") });
        assert.equal(result.success, false);
        assert.equal(model.profiles.index, -1);
        assert.equal(savedProfile(model), undefined);
        assert.equal(model.profileActivation?.runningTime, undefined);
        assert.equal(payloads.length, when === "preparing" ? 0 : 1);
    }
});

test("save-only retry never submits or reruns the profile and requires the original source", async (t) => {
    for (const changed of [false, true]) {
        const { model, payloads } = await fixture(t);
        const save = model.changeProfileIndex;
        model.changeProfileIndex = async () => {
            throw Object.assign(Error(`${privateDiagnostic} diagnostics`), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
        };
        const target = candidate(model);
        const failed = await model.refreshProfile({ candidate: target });
        assert.equal(failed.success, false);
        assert.equal(failed.coreState, "accepted");
        assert.equal(model.profileActivation.phase, "unsaved");
        assert.equal(model.profileActivation.runningTime, target.time);
        assert.equal(savedProfile(model), undefined);
        assert.ok(!JSON.stringify([model.profileActivation, failed]).includes(privateDiagnostic));
        if (changed) fs.writeFileSync(path.join(model.profilesPath, target.time), "{}");
        model.changeProfileIndex = save;
        const retry = await model.refreshProfile({ candidate: { ...target, saveOnly: true } });
        assert.equal(retry.success, !changed);
        assert.equal(savedProfile(model), changed ? undefined : target.time);
        assert.equal(payloads.length, 1);
    }
});

test("a failed settings flush during a pending PUT cannot leave a stale applying card or trust the old selection", async (t) => {
    for (const resume of [false, true]) {
        const h = await fixture(t);
        const home = homePage({
            refreshRendererProfile: (vm, options) =>
                refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
            invalidateRendererProfile: invalidateProfileRefresh
        });
        h.model.refreshProfile = home.methods.refreshProfile;
        assert.equal(await h.page.switchProfile(0), true);
        const put = h.model.clashApi.putConfig,
            barrier = deferred(),
            entered = deferred();
        h.model.clashApi.putConfig = async (...args) => {
            const response = await put(...args);
            entered.resolve();
            await barrier.promise;
            return response;
        };
        const pending = h.model.refreshProfile({ candidate: candidate(h.model) });
        await entered.promise;
        assert.equal(h.model.profileActivation.phase, "applying");
        h.model.flushSettings = async () => {
            throw Error(`${privateDiagnostic} folder`);
        };
        if (resume) await home.watch.isAppSuspend.call(h.model, false);
        else await h.model.refreshProfile({ candidate: candidate(h.model) }).catch(() => {});
        barrier.resolve();
        assert.equal((await pending).success, false);
        assert.equal(h.model.profileApplyCount, 0);
        assert.equal(h.model.profileActivation.phase, "unknown");
        assert.equal(h.model.profileActivation.pendingTime, undefined);
        assert.equal(h.model.profileActivation.runningTime, undefined);
        assert.equal(savedProfile(h.model), "tap.yaml");
        assert.equal(h.payloads.length, 2);
        assert.ok(!JSON.stringify(h.model.profileActivation).includes(privateDiagnostic));
        assert.match(h.model.profileActivation.message, /settings/i);
    }
});

test("the Profiles page retries only the failed startup choice through the production Home operation", async (t) => {
    const h = await fixture(t);
    assert.equal(await h.page.handleProfileClick(0), true);
    const save = h.model.changeProfileIndex;
    const method = homePage().methods;
    Object.assign(h.model, {
        requestProfileSelection: method.requestProfileSelection,
        runProxyOperation: method.runProxyOperation,
        publishProxyState() {},
        publishProxyOperation() {},
        changeProfileIndex: async () => {
            throw Object.assign(Error("private"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
        }
    });
    assert.equal(await h.page.handleProfileClick(1), false);
    assert.equal(h.model.profileActivation.phase, "unsaved");
    assert.equal(h.model.profileActivation.runningTime, "plain.yaml");
    assert.equal(savedProfile(h.model), "tap.yaml");
    h.model.changeProfileIndex = save;
    assert.equal(await h.page.retryProfileSelection(), true);
    assert.equal(savedProfile(h.model), "plain.yaml");
    assert.equal(h.model.profileActivation.phase, "applied");
    assert.equal(h.payloads.length, 2);
    assert.equal(await h.page.retryProfileSelection(), false);
});

test("a rejected network replacement cannot return to a different startup profile", async (t) => {
    for (const state of ["unsaved", "unconfirmed", "changed", "rename"])
        await t.test(state, async (t) => {
            const repository = createProfilesRepository({ fs, path, yaml });
            const unconfirmed = state === "unconfirmed" || state === "rename";
            let deny = false,
                loseRead = false,
                writes = 0;
            const h = await fixture(
                t,
                {},
                {
                    profilesRepository: {
                        async loadAsync(folder) {
                            if (loseRead) {
                                loseRead = false;
                                throw Error("private read");
                            }
                            return repository.loadAsync(folder);
                        },
                        async saveAsync(...args) {
                            writes++;
                            if (!deny) return repository.saveAsync(...args);
                            loseRead = unconfirmed;
                            throw Error("private denied");
                        }
                    }
                }
            );
            const { page, model, store } = h;
            Object.defineProperty(model, "profileSelectionUnconfirmed", {
                get: () => store.state.app.profileSelectionUnconfirmed
            });
            assert.equal(await page.handleProfileClick(1), true);
            deny = true;
            assert.equal(await page.handleProfileClick(0), false);
            deny = false;
            assert.equal(model.profileActivation.phase, unconfirmed ? "unconfirmed" : "unsaved");
            const home = homePage({
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                invalidateRendererProfile: invalidateProfileRefresh
            });
            model.refreshProfile = home.methods.refreshProfile;
            const entered = deferred(),
                reply = deferred(),
                put = model.clashApi.putConfig;
            model.clashApi.putConfig = async (...args) => {
                const result = await put(...args);
                if (h.payloads.length === 3) {
                    entered.resolve();
                    await reply.promise;
                }
                return h.payloads.length === 4 ? { status: 400 } : result;
            };
            model.finalInterfaceName = "first";
            const waking = home.watch.isAppSuspend.call(model, false);
            await entered.promise;
            model.finalInterfaceName = "second";
            if (state === "changed") fs.writeFileSync(path.join(model.profilesPath, "tap.yaml"), "mode: global");
            const replacement = home.watch.finalInterfaceName.call(model);
            reply.resolve();
            await Promise.all([waking, replacement]);
            const interrupted = model.profileActivation;
            assert.equal(h.payloads.length, 4);
            assert.equal(await page.retryProfileSelection(), false);
            if (state === "rename") {
                const { homeProvider } = require("../fixtures/home-workflow");
                const { mountView } = require("../fixtures/mount-view");
                const labels = createTranslator(1);
                const { server } = profileViews(store, labels);
                const view = mountView(server, {
                    store,
                    provide: homeProvider(model),
                    globals: { settings: model.settings, $input: async () => ({ name: "renamed" }) }
                });
                const notice = () => view.get(".cfw-profile-status").text();
                assert.ok(notice().includes(labels.profileStartupUnknown()));
                assert.equal(view.find(".cfw-profile-startup").exists(), false);
                await view.vm.handleEditItem(1);
                await view.vm.$nextTick();
                assert.equal(model.profiles.files[1].name, "renamed");
                assert.equal(view.get(".cfw-profile-startup").text(), labels.profileNextStartup());
                assert.match(notice(), /400/);
                assert.ok(notice().includes(labels.profileEffectsFailed()));
                assert.ok(!notice().includes(labels.profileStartupUnknown()));
                assert.equal(h.payloads.length, 4);
            }
            const starts = h.events.filter((event) => event === "startTap").length;
            await refreshTapAfterSetup(model, { connectedStatus: "connected" }, true);
            assert.equal(h.events.filter((event) => event === "startTap").length, starts);
            await home.watch.finalInterfaceName.call(model);
            if (state === "changed") {
                assert.equal(h.payloads.length, 4);
                assert.equal(interrupted.phase, "unknown");
            } else {
                assert.deepEqual(
                    h.payloads.map((item) => item.dns.enable),
                    [false, true, true, true, true]
                );
                assert.equal(interrupted.runningTime, "tap.yaml");
                assert.equal(interrupted.phase, "partial");
                assert.match(interrupted.message, /400/);
                assert.equal(model.profileActivation.phase, state === "rename" ? "unsaved" : state);
            }
            assert.equal(writes, state === "rename" ? 3 : 2);
            assert.equal(savedProfile(model), "plain.yaml");
            assert.equal(model.profileApplyCount, 0);
        });
});

test("a rejected or empty next profile cannot settle the running profile's previous startup save", async (t) => {
    for (const pending of ["unsaved", "unconfirmed"])
        for (const failure of [
            "rejected",
            "empty",
            "replaced",
            "interrupted read",
            "joined PUT",
            "new body during PUT",
            "interrupted PUT",
            "interrupted lost PUT",
            "interrupted changed",
            "interrupted empty"
        ])
            await t.test(pending + " " + failure, async (t) => {
                const repository = createProfilesRepository({ fs, path, yaml });
                let interrupt = false,
                    loseRead = false;
                const h = await fixture(
                    t,
                    {},
                    {
                        profilesRepository: {
                            async loadAsync(folder) {
                                if (loseRead) {
                                    loseRead = false;
                                    throw Error(`${privateDiagnostic} read`);
                                }
                                return repository.loadAsync(folder);
                            },
                            async saveAsync(...args) {
                                if (interrupt && pending === "unsaved") throw Error(`${privateDiagnostic} denied`);
                                await repository.saveAsync(...args);
                                if (interrupt) {
                                    loseRead = true;
                                    throw Error(`${privateDiagnostic} lost reply`);
                                }
                            }
                        }
                    }
                );
                const { model, store, page } = h;
                await store.dispatch("PATCH_PROFILE", {
                    time: "plain.yaml",
                    patch: { selected: [{ name: "group", now: "proxy" }] }
                });
                model.clashApi.selectProxy = async () => ({ status: 400 });
                assert.equal(await page.handleProfileClick(0), true);
                interrupt = true;
                assert.equal(await page.handleProfileClick(1), false);
                interrupt = false;
                assert.equal(model.profileActivation.phase, pending);
                const { unrestored, message } = model.profileActivation;
                assert.deepEqual(unrestored, [{ name: "group", now: "proxy" }]);
                assert.equal(model.profiles.index, 0);
                if (failure === "replaced")
                    fs.writeFileSync(path.join(model.profilesPath, "plain.yaml"), "mode: global");
                if (failure === "empty") fs.writeFileSync(path.join(model.profilesPath, "tap.yaml"), "");
                const put = model.clashApi.putConfig;
                const reject = async (...args) => {
                    await put(...args);
                    return { status: 400 };
                };
                const replacement = failure === "new body during PUT";
                const joined = failure === "joined PUT" || replacement;
                const overlap = joined || failure.startsWith("interrupted");
                if (overlap) {
                    const entered = deferred(),
                        reply = deferred();
                    const home = homePage({
                        refreshRendererProfile: (vm, options) =>
                            refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                        invalidateRendererProfile: invalidateProfileRefresh
                    });
                    model.refreshProfile = home.methods.refreshProfile;
                    const target = failure.endsWith("PUT") ? model.clashApi : h.dependencies;
                    const method = failure.endsWith("PUT") ? "putConfig" : "readProfileSource";
                    const call = target[method];
                    target[method] = async (...args) => {
                        const value = await call(...args);
                        target[method] = call;
                        entered.resolve();
                        await reply.promise;
                        if (failure === "interrupted lost PUT") throw Error(`${privateDiagnostic} lost PUT`);
                        return value;
                    };
                    const first = home.watch.isAppSuspend.call(model, false);
                    await entered.promise;
                    assert.equal(model.profileActivation.phase, "applying");
                    if (replacement || failure === "interrupted changed" || failure === "interrupted empty")
                        fs.writeFileSync(
                            path.join(model.profilesPath, "plain.yaml"),
                            failure === "interrupted empty" ? "" : "mode: global"
                        );
                    if (!replacement) model.clashApi.putConfig = reject;
                    // A setting change replaces this refresh. A network event
                    // with identical inputs now shares the accepted result.
                    const settingsChanged = failure === "interrupted PUT";
                    if (settingsChanged) model.settings.legacyTapMode = "disabled";
                    const second = settingsChanged
                        ? home.watch["settings.legacyTapMode"].call(model, "disabled", "enabled")
                        : home.watch.finalInterfaceName.call(model);
                    reply.resolve();
                    await Promise.all([first, second]);
                    assert.equal(model.profileApplyCount, 0);
                } else {
                    model.clashApi.putConfig = reject;
                    assert.equal(await page.handleProfileClick(0), false);
                }
                assert.equal(h.payloads.length, replacement ? 4 : failure.endsWith("empty") ? 2 : 3);
                if (replacement) assert.equal(h.payloads.at(-1).mode, "global");
                const startup = pending === "unsaved" ? "tap.yaml" : "plain.yaml";
                assert.equal(savedProfile(model), startup);
                const fresh = buildStore({ home: model.profilesPath }).store;
                await fresh.dispatch("LOAD_PROFILES");
                const saved = fresh.state.app.profiles;
                assert.equal(saved.files[saved.index].time, startup);
                if (failure === "replaced" || (overlap && !joined && failure !== "interrupted read")) {
                    assert.equal(model.profileActivation.runningTime, undefined);
                    assert.equal(await page.retryProfileSelection(), false);
                    assert.equal(!!store.state.app.profileSelectionUnconfirmed, pending === "unconfirmed");
                    await store.dispatch("LOAD_PROFILES");
                    assert.equal(!!store.state.app.profileSelectionUnconfirmed, false);
                    assert.equal(model.profiles.files[model.profiles.index].time, startup);
                    return;
                }
                assert.equal(model.profileActivation.phase, pending);
                assert.equal(model.profileActivation.runningTime, "plain.yaml");
                assert.ok(model.profileActivation.message.includes(message));
                if (!overlap) assert.ok(h.dialogs.at(-1).detail);
                assert.deepEqual(model.profileActivation.unrestored, unrestored);
                assert.equal(JSON.stringify(model.profileActivation).includes(privateDiagnostic), false);
                assert.equal(await page.retryProfileSelection(), pending === "unsaved");
                assert.equal(savedProfile(model), "plain.yaml");
                assert.equal(h.payloads.length, replacement ? 4 : failure === "empty" ? 2 : 3);
                assert.deepEqual(model.profileActivation.unrestored, unrestored);
            });
});

test("list edits after an unconfirmed startup save use the durable file identity, not the stale index", async (t) => {
    const { StartupCoordinator } = require("../../main/src/renderer/features/home/startup-coordinator");
    const { profileSourceDigest } = require("../../main/src/shared/core/storage/profile-source-digest");
    for (const operation of [
        "rename B",
        "rename C",
        "cancel",
        "reorder",
        "remove A",
        "remove B",
        "select A",
        "select C",
        "update",
        "read failed",
        "external edit",
        "retired"
    ])
        await t.test(operation, async (t) => {
            const repository = createProfilesRepository({ fs, path, yaml });
            let lose = false,
                block = false,
                edits = 0;
            const h = await fixture(
                t,
                {},
                {
                    profilesRepository: {
                        async loadAsync(folder) {
                            if (block) throw Error("private read");
                            return repository.loadAsync(folder);
                        },
                        async saveAsync(...args) {
                            edits++;
                            await repository.saveAsync(...args);
                            if (lose) {
                                block = true;
                                throw Error("private lost reply");
                            }
                        },
                        removeAsync: (...args) => repository.removeAsync(...args)
                    },
                    respondToDialog: async () => ({ response: 1 })
                }
            );
            const { model, page, store } = h;
            const folder = model.profilesPath;
            fs.writeFileSync(path.join(folder, "other.yaml"), "rules: ['MATCH,OTHER']\n");
            await store.dispatch("APPEND_PROFILE", { profile: { time: "other.yaml" } });
            assert.equal(await page.handleProfileClick(0), true);
            lose = true;
            assert.equal(await page.handleProfileClick(1), false);
            assert.equal(model.profileActivation.phase, "unconfirmed");
            assert.equal(model.profiles.index, 0);
            assert.equal(savedProfile(model), "plain.yaml");
            block = operation === "read failed";
            lose = false;
            edits = 0;
            h.dialogs.length = 0;
            if (operation === "external edit") {
                const edited = await repository.loadAsync(folder);
                edited.files[2].name = "external";
                await repository.saveAsync(folder, edited);
            }
            if (operation === "reorder")
                await store.dispatch("REORDER_PROFILES", { times: ["plain.yaml", "other.yaml", "tap.yaml"] });
            else if (operation.startsWith("remove")) {
                page.deleteProfile = (payload) => store.dispatch("DELETE_PROFILE", payload);
                await page.handleDeleteProfile(operation === "remove A" ? 0 : 1);
            } else if (operation.startsWith("select")) {
                assert.equal(await page.handleProfileClick(operation === "select A" ? 0 : 2), true);
            } else if (operation === "update") {
                const time = "other.yaml";
                const sourceDigest = await profileSourceDigest(fs.readFileSync(path.join(folder, time), "utf8"));
                assert.equal(
                    await store.dispatch("PATCH_PROFILE", {
                        time,
                        patch: { subInfo: { total: 42 } },
                        matchesSource: () => true,
                        current: () => true,
                        sourceDigest
                    }),
                    true
                );
            } else {
                page.patchProfile = (payload) => store.dispatch("PATCH_PROFILE", payload);
                page.$input = async () => {
                    if (operation === "cancel") throw Error("cancelled");
                    return { name: "renamed" };
                };
                if (operation === "retired") {
                    const load = repository.loadAsync.bind(repository);
                    repository.loadAsync = async (dir) => {
                        const saved = await load(dir);
                        store.state.app.profilesPath = "another-folder";
                        return saved;
                    };
                }
                await page.handleEditItem(operation === "rename C" ? 2 : 1);
            }
            if (["read failed", "external edit", "cancel", "retired"].includes(operation)) {
                assert.equal(edits, 0);
                assert.equal(h.dialogs.length, ["read failed", "external edit"].includes(operation) ? 1 : 0);
                assert.equal(JSON.stringify(h.dialogs).includes("private"), false);
                assert.equal(store.state.app.profileSelectionUnconfirmed, true);
            } else assert.equal(store.state.app.profileSelectionUnconfirmed, false);
            const expected =
                operation === "select A"
                    ? "tap.yaml"
                    : operation === "select C"
                      ? "other.yaml"
                      : operation === "remove B"
                        ? undefined
                        : "plain.yaml";
            assert.equal(savedProfile(model), expected);
            const fresh = buildStore({ home: folder }).store;
            await fresh.dispatch("LOAD_PROFILES");
            const saved = fresh.state.app.profiles;
            if (operation.startsWith("rename"))
                assert.equal(saved.files[operation === "rename B" ? 1 : 2].name, "renamed");
            if (operation === "update") assert.equal(saved.files[2].subInfo.total, 42);
            if (operation === "external edit") assert.equal(saved.files[2].name, "external");
            const startup = {
                ...model,
                isInitializing: true,
                profilesPath: folder,
                profileActivation: null,
                profiles: saved,
                refreshProfile: () => refreshProfile(startup, h.dependencies)
            };
            const result = await new StartupCoordinator().apply(startup);
            assert.equal(saved.files[saved.index]?.time, expected);
            if (expected) {
                assert.equal(result.success, true);
                assert.equal(startup.profileActivation.runningTime, expected);
                assert.equal(
                    h.payloads.at(-1).rules[0],
                    expected === "plain.yaml"
                        ? "MATCH,REJECT"
                        : expected === "tap.yaml"
                          ? "MATCH,DIRECT"
                          : "MATCH,OTHER"
                );
            }
        });
});

test("a recovered list enables save-only retry only for an unchanged running file absent from startup", async (t) => {
    const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
    for (const saved of [false, true])
        for (const operation of [
            "rename",
            "load",
            "changed",
            "other-core",
            "other-folder",
            "superseded",
            "rejected",
            "remove A",
            "reorder",
            "source",
            "headers",
            "refresh"
        ])
            await t.test((saved ? "written" : "denied") + " / " + operation, async (t) => {
                const repo = createProfilesRepository({ fs, path, yaml });
                let fault = false,
                    lose = false;
                const h = await fixture(
                    t,
                    {},
                    {
                        profilesRepository: {
                            removeAsync: (...args) => repo.removeAsync(...args),
                            async saveAsync(...args) {
                                if (!fault || saved) await repo.saveAsync(...args);
                                if (fault) {
                                    lose = true;
                                    throw Error("private save");
                                }
                            },
                            async loadAsync(dir) {
                                if (lose) {
                                    lose = false;
                                    throw Error("private read");
                                }
                                return repo.loadAsync(dir);
                            }
                        }
                    }
                );
                const { model, page, store } = h;
                model.$store = store;
                Object.defineProperty(model, "profileSelectionUnconfirmed", {
                    get: () => store.state.app.profileSelectionUnconfirmed
                });
                const directory = model.profilesPath;
                const home = homePage({
                    getLanguage: () => createTranslator(1),
                    verifyProfileSource: async (...args) => {
                        const proof = await verifyProfileSource(...args);
                        if (operation === "other-core") model.coreRunRevision = 2;
                        if (operation === "other-folder") model.profilesPath = "retired";
                        if (operation === "superseded") model.profileActivation = { phase: "unknown", directory };
                        if (operation === "refresh") await page.switchProfile(1, true);
                        return proof;
                    },
                    profileFiles: { readProfile: h.dependencies.readProfileSource }
                });
                assert.equal(await page.handleProfileClick(0), true);
                fault = true;
                assert.equal(await page.handleProfileClick(1), false);
                fault = false;
                assert.equal(store.state.app.profileSelectionUnconfirmed, true);
                assert.equal(model.profileActivation.phase, "unconfirmed");
                if (operation === "changed") fs.writeFileSync(path.join(directory, "plain.yaml"), "mode: direct");
                if (operation === "source" || operation === "headers") {
                    const external = await repo.loadAsync(directory);
                    if (operation === "source") external.files[1].url = "https://fixture.invalid/other";
                    else external.files[1].headers = "X-Fixture: other";
                    await repo.saveAsync(directory, external);
                }
                if (operation === "rejected") {
                    model.clashApi.putConfig = async () => ({ status: 400 });
                    assert.equal(await page.handleProfileClick(0), false);
                }
                const rejected = operation === "rejected" && model.profileActivation.message.split("\n")[0];
                let confirmation;
                t.after(
                    store.watch(
                        () => home.computed.profileToReconcile.call(model),
                        (status) => {
                            confirmation = home.watch.profileToReconcile.call(model, status);
                        }
                    )
                );
                if (operation === "rename") {
                    page.patchProfile = (payload) => store.dispatch("PATCH_PROFILE", payload);
                    page.$input = async () => ({ name: "renamed" });
                    await page.handleEditItem(1);
                } else if (operation === "remove A") await store.dispatch("DELETE_PROFILE", { index: 0 });
                else if (operation === "reorder")
                    await store.dispatch("REORDER_PROFILES", { times: ["plain.yaml", "tap.yaml"] });
                else await store.dispatch("LOAD_PROFILES");
                await confirmation;
                assert.equal(store.state.app.profileSelectionUnconfirmed, false);
                const file = saved ? "plain.yaml" : operation === "remove A" ? undefined : "tap.yaml";
                assert.equal(model.profiles.files[model.profiles.index]?.time, file);
                if (["other-core", "other-folder", "superseded", "changed", "source", "headers"].includes(operation)) {
                    assert.equal(await page.retryProfileSelection(), false);
                    if (["changed", "source", "headers"].includes(operation))
                        assert.equal(model.profileActivation.phase, "unknown");
                } else {
                    assert.equal(model.profileActivation.phase, saved ? "applied" : "unsaved");
                    assert.equal(model.profileActivation.runningTime, "plain.yaml");
                    if (rejected) assert.ok(model.profileActivation.message.includes(rejected));
                    assert.equal(await page.retryProfileSelection(), !saved);
                    assert.equal(savedProfile(model), "plain.yaml");
                }
                assert.equal(h.payloads.length, operation === "refresh" ? 3 : 2);
            });
});

test("a later complete proxy table can retire obsolete choices without writing or guessing a provider", async (t) => {
    const { recheckRunningProfile } = require("../../main/src/renderer/entry/refresh-profile");
    const { model, store, page, payloads, dependencies } = await fixture(t);
    const selected = ["removed", "static", "automatic", "plain", "feed", "valid", "unknown"].map((name) => ({
        name,
        now: "old"
    }));
    await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { selected } });
    const source = {
        proxies: [
            { name: "plain", type: "socks5" },
            { name: "unknown", type: "mystery" }
        ],
        "proxy-groups": [
            { name: "static", type: "select", proxies: ["DIRECT"] },
            { name: "automatic", type: "url-test", proxies: ["DIRECT"] },
            { name: "feed", type: "select", use: ["provider"] },
            { name: "valid", type: "select", proxies: ["DIRECT", "old"] }
        ]
    };
    fs.writeFileSync(path.join(model.profilesPath, "plain.yaml"), yaml.stringify(source));
    const table = Object.fromEntries(
        ["GLOBAL", "static", "feed", "valid"].map((name) => [
            name,
            { name, type: "Selector", all: ["DIRECT"], now: "DIRECT" }
        ])
    );
    table.valid.all.push("old");
    table.automatic = { name: "automatic", type: "URLTest" };
    table.plain = { name: "plain", type: "Socks5" };
    table.unknown = { name: "unknown", type: "Mystery" };
    let reads = 0;
    const choices = [];
    model.clashApi.selectProxy = async (name) => {
        choices.push(name);
        return { status: name === "removed" ? 404 : 400 };
    };
    model.clashApi.getProxies = async () => {
        if (++reads === 1) throw Error("not ready");
        if (reads === 2) return { status: 200, data: { proxies: { GLOBAL: table.GLOBAL } } };
        return { status: 200, data: { proxies: structuredClone(table) } };
    };
    assert.equal(await page.handleProfileClick(1), true);
    assert.deepEqual(model.profileActivation.unrestored, selected);
    const list = path.join(model.profilesPath, "list.yml");
    const before = fs.readFileSync(list);
    const review = () =>
        recheckRunningProfile(model, dependencies.readProfileSource, { current: () => true, message: "changed" });
    await review();
    assert.deepEqual(model.profileActivation.unrestored, selected);
    await review();
    assert.deepEqual(model.profileActivation.unrestored, selected.slice(4));
    assert.equal(reads, 3);
    // A PUT to the former selector would pin the new automatic group.
    // It must remain unconfirmed until the complete table arrives above.
    assert.deepEqual(
        choices,
        selected.filter(({ name }) => name !== "automatic").map(({ name }) => name)
    );
    assert.deepEqual(fs.readFileSync(list), before);
    assert.equal(payloads.length, 1);
});

test("only the confirmed group leaves the warning after a new choice or a read-only review", async (t) => {
    const { recheckRunningProfile } = require("../../main/src/renderer/entry/refresh-profile");
    const h = await fixture(t);
    const { model, store, page } = h;
    const original = ["primary", "other"].map((name) => ({ name, now: "prior" }));
    await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { selected: original } });
    const notices = [];
    const home = homePage({ saveProxyGroupSelection, notify: (...args) => notices.push(args) });
    Object.defineProperty(model, "pfs", { get: () => model.profiles });
    model.patchProfile = (payload) => store.dispatch("PATCH_PROFILE", payload);
    let selections = 0;
    model.clashApi.selectProxy = async () => {
        selections++;
        return { status: 400 };
    };
    const table = Object.fromEntries(
        original.map(({ name }) => [name, { name, type: "Selector", all: ["current"], now: "current" }])
    );
    model.clashApi.getProxies = async () => ({ status: 200, data: { proxies: structuredClone(table) } });
    assert.equal(await page.handleProfileClick(1), true);
    const review = (current = () => true) =>
        recheckRunningProfile(model, h.dependencies.readProfileSource, { current, message: "changed" });
    const remaining = () => model.profileActivation.unrestored?.map(({ name }) => name) || [];
    await review();
    assert.deepEqual(remaining(), ["primary", "other"]);
    const select = () => home.methods.persistSelectedProxy.call(model, "primary", "current");
    const save = model.patchProfile;
    model.patchProfile = () => false;
    await select();
    assert.equal(notices.length, 1);
    assert.deepEqual(model.profiles.files[1].selected, original);
    model.patchProfile = save;
    await select();
    assert.deepEqual(remaining(), ["other"]);
    assert.deepEqual(model.profiles.files[1].selected, [{ name: "primary", now: "current" }, original[1]]);
    model.profileActivation.warnings = ["another warning"];
    const get = model.clashApi.getProxies;
    model.clashApi.getProxies = async () => {
        throw Error("offline");
    };
    await review();
    model.clashApi.getProxies = get;
    table.other.now = "prior";
    await review();
    assert.deepEqual(remaining(), ["other"]);
    table.other.all.push("prior");
    await review(() => false);
    assert.deepEqual(remaining(), ["other"]);
    await review();
    assert.deepEqual(remaining(), []);
    assert.deepEqual(model.profileActivation.warnings, ["another warning"]);
    assert.equal(selections, 2);
    assert.equal(h.payloads.length, 1);
});

test("Profiles shows affected group names as text, translates and rechecks without another write", async (t) => {
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    const { ref, reactive, nextTick } = require("vue");
    const { model, store, page, payloads, dependencies } = await fixture(t);
    const locale = ref("en-US");
    const labels = createTranslator(() => locale.value);
    const name = "<em>Primary</em>";
    const now = "choice-not-for-display";
    await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { selected: [{ name, now }] } });
    model.clashApi.selectProxy = async () => ({ status: 400 });
    assert.equal(await page.handleProfileClick(1), true);
    model.profileActivation = reactive(model.profileActivation);
    const { server, home } = profileViews(store, labels, {
        readProfile: dependencies.readProfileSource,
        modificationTimes: async () => ({}),
        watch: () => ({ close() {} })
    });
    model.recheckRunningProfile = home.methods.recheckRunningProfile;
    const request = deferred(),
        started = deferred();
    let reads = 0;
    model.clashApi.getProxies = async () => {
        reads++;
        started.resolve();
        return request.promise;
    };
    const view = mountView(server, { store, provide: homeProvider(model), globals: { settings: model.settings } });
    t.after(() => view.unmount());
    const status = () => view.get(".cfw-profile-status");
    for (const language of ["en-US", "zh-CN"]) {
        locale.value = language;
        await nextTick();
        assert.ok(status().text().includes(labels.profileGroupWarning()));
        assert.ok(status().text().includes(name));
        assert.equal(status().find("em").exists(), false);
        assert.ok(!status().text().includes(now));
        assert.equal(status().get("button").text(), labels.profileCheckChoices());
    }
    const checking = view.vm.checkProxyChoices();
    await started.promise;
    await view.vm.checkProxyChoices();
    assert.equal(reads, 1);
    request.resolve({ status: 200, data: { proxies: { [name]: { name, type: "Selector", now, all: [now] } } } });
    await checking;
    await nextTick();
    assert.equal(view.find(".cfw-profile-status").exists(), false);
    assert.equal(payloads.length, 1);
});

test("a changed local file revokes save-only recovery without claiming its proxy choices were restored", async (t) => {
    const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    for (const language of [0, 1])
        for (const change of ["body", "account"])
            await t.test(language + " " + change, async (t) => {
                const labels = createTranslator(language);
                const h = await fixture(t, { getLanguage: () => labels });
                const { model, page, store } = h;
                await store.dispatch("PATCH_PROFILE", {
                    time: "plain.yaml",
                    patch: { selected: [{ name: "group", now: "proxy" }] }
                });
                let groupCalls = 0;
                model.clashApi.selectProxy = async () => {
                    groupCalls++;
                    return { status: 400 };
                };
                assert.equal(await page.handleProfileClick(0), true);
                model.changeProfileIndex = async () => false;
                assert.equal(await page.handleProfileClick(1), false);
                assert.equal(model.profileActivation.phase, "unconfirmed");
                assert.deepEqual(model.profileActivation.unrestored, [{ name: "group", now: "proxy" }]);
                if (change === "body") fs.writeFileSync(path.join(model.profilesPath, "plain.yaml"), "mode: global");
                else
                    await store.dispatch("PATCH_PROFILE", {
                        time: "plain.yaml",
                        patch: { headers: "X-Fixture: next" }
                    });
                await store.dispatch("LOAD_PROFILES");
                model.$store = store;
                const { home, server } = profileViews(store, labels, { readProfile: h.dependencies.readProfileSource });
                await home.watch.profileToReconcile.call(model, model.profileActivation);
                const view = mountView(server, {
                    store,
                    provide: homeProvider(model),
                    globals: { settings: model.settings }
                });
                assert.equal(model.profileActivation.phase, "unknown");
                assert.equal(view.findAll(".item-cur").length, 0);
                const notice = view.get(".cfw-profile-status").text();
                assert.equal(notice.includes(labels.profileGroupWarning()), change === "body");
                assert.ok(!notice.includes(labels.profileRetrySave()));
                assert.equal(await page.retryProfileSelection(), false);
                assert.equal(await verifyProfileSource(model, "plain.yaml", h.dependencies.readProfileSource), false);
                assert.equal(savedProfile(model), "tap.yaml");
                assert.equal(h.payloads.length, 2);
                assert.equal(groupCalls, 1);
            });
});

test("an earlier recovery read cannot prevent the restarted core from applying its startup item", async (t) => {
    const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
    const { SettingsActions } = require("../../main/src/renderer/features/settings/settings-actions");
    const { createHomeWorkflowCapabilities } = require("../../main/src/renderer/features/home/workflow-capabilities");
    for (const saved of [false, true])
        for (const order of ["read first", "connected first", "same core changed", "same core unavailable"])
            await t.test((saved ? "written" : "denied") + " / " + order, async (t) => {
                const reading = deferred(),
                    release = deferred(),
                    stopping = deferred(),
                    stopped = deferred();
                const repo = createProfilesRepository({ fs, path, yaml });
                let fault = false,
                    lose = false,
                    preparations = 0;
                const h = await fixture(
                    t,
                    {},
                    {
                        profilesRepository: {
                            async saveAsync(...args) {
                                if (!fault || saved) await repo.saveAsync(...args);
                                if (fault) {
                                    lose = true;
                                    throw Error("private save");
                                }
                            },
                            async loadAsync(dir) {
                                if (lose) {
                                    lose = false;
                                    throw Error("private read");
                                }
                                return repo.loadAsync(dir);
                            }
                        }
                    }
                );
                const { model, page, store } = h;
                const home = homePage({
                    getLanguage: () => createTranslator(1),
                    verifyProfileSource,
                    invalidateRendererProfile: invalidateProfileRefresh,
                    refreshRendererProfile: (vm, options) =>
                        refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                    profileFiles: {
                        async readProfile(...args) {
                            const value = await h.dependencies.readProfileSource(...args);
                            reading.resolve();
                            await release.promise;
                            if (order === "same core unavailable") throw Error("private read");
                            return order === "same core changed" ? value + "\n" : value;
                        }
                    }
                });
                let connected;
                Object.assign(model, {
                    $store: store,
                    coreRunRevision: 1,
                    isMixinEnable: true,
                    flushSettings: () => store.dispatch("FLUSH_SETTINGS"),
                    refreshProfile: home.methods.refreshProfile,
                    handlerRestartClash: home.methods.handlerRestartClash,
                    async killClashCore() {
                        stopping.resolve();
                        await stopped.promise;
                    },
                    async spawnClash() {},
                    async waitForCoreReady() {
                        return true;
                    },
                    setClashStatus({ status }) {
                        if (status === "connected") connected = home.watch.clashStatus.call(this, status);
                    },
                    setIsLaunching({ isLaunching }) {
                        this.isLaunching = isLaunching;
                    },
                    async checkMixedPortConflict() {}
                });
                model.settings.mixinType = 1;
                model.settings.mixinCode = "fixture";
                h.dependencies.runMixin = async ({ content }) => {
                    preparations++;
                    return content;
                };
                assert.equal(await page.handleProfileClick(0), true);
                fault = true;
                assert.equal(await page.handleProfileClick(1), false);
                fault = false;
                assert.equal(model.profileActivation.phase, "unconfirmed");
                let confirmation;
                t.after(
                    store.watch(
                        () => home.computed.profileToReconcile.call(model),
                        (status) => {
                            confirmation = home.watch.profileToReconcile.call(model, status);
                        }
                    )
                );
                await store.dispatch("LOAD_PROFILES");
                await reading.promise;
                const { cfwHomeOperations, cfwHomeState } = createHomeWorkflowCapabilities(model);
                if (order.startsWith("same core")) {
                    release.resolve();
                    await confirmation;
                    assert.equal(cfwHomeState.profileActivation.phase, "unknown");
                    assert.equal(await page.retryProfileSelection(), false);
                    assert.equal(h.payloads.length, 2);
                    return;
                }
                const restart = new SettingsActions({ homeOperations: cfwHomeOperations }, {}).refreshCore();
                await stopping.promise;
                assert.equal(model.coreRunRevision, 2);
                assert.equal(cfwHomeState.profileActivation.phase, "unknown");
                if (order === "read first") {
                    release.resolve();
                    await confirmation;
                }
                stopped.resolve();
                await restart;
                await connected;
                if (order === "connected first") {
                    release.resolve();
                    await confirmation;
                }
                const file = saved ? "plain.yaml" : "tap.yaml";
                assert.equal(savedProfile(model), file);
                assert.equal(h.payloads.length, 3);
                assert.equal(preparations, 3);
                assert.equal(h.payloads.at(-1).rules[0], saved ? "MATCH,REJECT" : "MATCH,DIRECT");
                assert.equal(cfwHomeState.profileActivation.phase, "applied");
                assert.equal(cfwHomeState.profileActivation.runningTime, file);
                assert.equal(model.profileApplyCount, 0);
            });
});

test("a queued subscription can confirm the real startup item before or after the failed click finishes", async (t) => {
    const { verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
    const { profileSourceDigest } = require("../../main/src/shared/core/storage/profile-source-digest");
    const { shallowRef, nextTick, watch } = require("vue");
    for (const written of [true, false])
        for (const during of [true, false])
            await t.test((written ? "written" : "denied") + (during ? " during" : " after"), async (t) => {
                const repo = createProfilesRepository({ fs, path, yaml });
                let fault = false,
                    loseRead = false,
                    update;
                const h = await fixture(
                    t,
                    {
                        async readProfileSource(directory, time) {
                            if (update && time === "plain.yaml") await update;
                            return fs.promises.readFile(path.join(directory, time), "utf8");
                        }
                    },
                    {
                        profilesRepository: {
                            async saveAsync(...args) {
                                if (!fault || written) await repo.saveAsync(...args);
                                if (fault) {
                                    fault = false;
                                    loseRead = true;
                                    throw Error("private save failure");
                                }
                            },
                            async loadAsync(folder) {
                                if (loseRead) {
                                    loseRead = false;
                                    if (during) update = finishDownload();
                                    throw Error("private read failure");
                                }
                                return repo.loadAsync(folder);
                            }
                        }
                    }
                );
                const { page, model, store } = h;
                const time = "other.yaml";
                const source = "mode: rule";
                fs.writeFileSync(path.join(model.profilesPath, time), source);
                const sourceDigest = await profileSourceDigest(source);
                await store.dispatch("APPEND_PROFILE", { profile: { time } });
                const finishDownload = () =>
                    store.dispatch("PATCH_PROFILE", {
                        time,
                        patch: { subInfo: { total: 42 } },
                        matchesSource: () => true,
                        current: () => true,
                        sourceDigest
                    });
                const activation = shallowRef(null);
                model.$store = store;
                Object.defineProperties(model, {
                    profileActivation: {
                        get: () => activation.value,
                        set: (value) => {
                            activation.value = value;
                        }
                    },
                    profileSelectionUnconfirmed: { get: () => store.state.app.profileSelectionUnconfirmed }
                });
                const home = homePage({
                    verifyProfileSource,
                    profileFiles: { readProfile: h.dependencies.readProfileSource },
                    getLanguage: () => createTranslator(1)
                });
                const confirmations = [];
                const seen = [];
                t.after(
                    watch(
                        () => model.profileSelectionUnconfirmed,
                        (flag) => seen.push([flag, model.profileActivation?.phase]),
                        { flush: "sync" }
                    )
                );
                t.after(
                    watch(
                        () => home.computed.profileToReconcile.call(model),
                        (status) => confirmations.push(home.watch.profileToReconcile.call(model, status))
                    )
                );
                assert.equal(await page.handleProfileClick(0), true);
                fault = true;
                assert.equal(await page.handleProfileClick(1), false);
                if (!during) update = finishDownload();
                assert.equal(await update, true);
                await nextTick();
                await Promise.all(confirmations);
                assert.deepEqual(seen, [
                    [true, "applying"],
                    [false, during ? "applying" : "unconfirmed"]
                ]);
                assert.equal(model.profiles.files[2].subInfo.total, 42);
                assert.equal(model.profileSelectionUnconfirmed, false);
                assert.equal(savedProfile(model), written ? "plain.yaml" : "tap.yaml");
                assert.equal(model.profileActivation.phase, written ? "applied" : "unsaved");
                assert.equal(model.profileActivation.runningTime, "plain.yaml");
                assert.equal(await page.retryProfileSelection(), !written);
                assert.equal(savedProfile(model), "plain.yaml");
                assert.equal(h.payloads.length, 2);
            });
});

test("saving after a failed selection write retains warnings from optional group restoration", async (t) => {
    const h = await fixture(t);
    await h.store.dispatch("PATCH_PROFILE", {
        time: "plain.yaml",
        patch: { selected: [{ name: "group", now: "proxy" }] }
    });
    let attempts = 0;
    h.model.clashApi.selectProxy = async () => {
        attempts++;
        return { status: 400 };
    };
    const save = h.model.changeProfileIndex;
    h.model.changeProfileIndex = async () => {
        throw Object.assign(Error("write"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
    };
    assert.equal(await h.page.handleProfileClick(1), false);
    const unrestored = h.model.profileActivation.unrestored;
    assert.deepEqual(unrestored, [{ name: "group", now: "proxy" }]);
    h.model.changeProfileIndex = save;
    assert.equal(await h.page.retryProfileSelection(), true);
    assert.deepEqual(h.model.profileActivation.unrestored, unrestored);
    assert.equal(attempts, 1);
    assert.equal(h.payloads.length, 1);
});

test("connection cleanup follows confirmed manual running changes, not the saved startup index", async (t) => {
    for (const pending of ["unsaved", "unconfirmed"])
        for (const next of ["back", "same", "another", "save", "refresh", "rejected", "disabled"])
            await t.test(pending + " " + next, async (t) => {
                const h = await fixture(t);
                const { model, page, store } = h;
                fs.writeFileSync(path.join(model.profilesPath, "other.yaml"), "rules: ['MATCH,DIRECT']\n");
                await store.dispatch("APPEND_PROFILE", { profile: { time: "other.yaml" } });
                const closed = [];
                store.getters.clashApi.closeConnections = async () => closed.push(model.profileActivation?.runningTime);
                assert.equal(await page.handleProfileClick(0), true);
                model.settings.connProfile = next !== "disabled";
                const save = model.changeProfileIndex;
                model.changeProfileIndex = async () => {
                    if (pending === "unconfirmed") return false;
                    throw Object.assign(Error("refused"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
                };
                assert.equal(await page.handleProfileClick(1), false);
                assert.equal(model.profileActivation.phase, pending);
                assert.equal(model.profileActivation.runningTime, "plain.yaml");
                assert.equal(savedProfile(model), "tap.yaml");
                const first = closed.splice(0);
                model.changeProfileIndex = save;
                if (next === "rejected") model.clashApi.putConfig = async () => ({ status: 400 });
                if (next === "save") assert.equal(await page.retryProfileSelection(), pending === "unsaved");
                else if (next === "refresh") assert.equal(await page.switchProfile(1, true), true);
                else
                    assert.equal(
                        await page.handleProfileClick(next === "same" ? 1 : next === "another" ? 2 : 0),
                        next !== "rejected"
                    );
                assert.deepEqual(closed, next === "back" ? ["tap.yaml"] : next === "another" ? ["other.yaml"] : []);
                assert.deepEqual(first, next === "disabled" ? [] : ["plain.yaml"]);
            });
});

test("a different file arriving before the repository sees a save cannot become the next startup choice", async (t) => {
    const h = await fixture(t);
    assert.equal(await h.page.switchProfile(0), true);
    const save = h.model.changeProfileIndex;
    h.model.changeProfileIndex = async (payload) => {
        fs.writeFileSync(path.join(h.model.profilesPath, "plain.yaml"), "mode: global");
        return save(payload);
    };
    assert.equal(await h.page.switchProfile(1), false);
    assert.equal(h.model.profileActivation.phase, "unknown");
    assert.equal(savedProfile(h.model), "tap.yaml");
    assert.equal(h.model.profiles.index, 0);
});

test("a :53 profile TAP failure restores the completed profile selection and core payload", async (t) => {
    const h = await fixture(t);
    assert.equal(await h.page.switchProfile(1), true);
    h.model.spawnTun2socks = async () => {
        throw Error("route unavailable");
    };
    assert.equal(await h.page.switchProfile(0), false);
    assert.equal(h.store.state.app.profiles.index, 1);
    assert.equal(h.model.currentProfilePayload.dns.enable, false);
    assert.deepEqual(
        h.payloads.map((payload) => payload.dns.enable),
        [false, true, false]
    );
    assert.match(h.dialogs[0].detail, /TAP could not start/);
    assert.doesNotMatch(h.dialogs[0].detail, /route unavailable/);
    assert.deepEqual(h.page.loadingProfileIndex, []);
});

test("clicking empty YAML never displaces a confirmed TAP selection, even if its error dialog rejects", async (t) => {
    for (const reject of [false, true]) {
        const h = await fixture(
            t,
            {},
            {
                respondToDialog: async () => {
                    if (reject) throw Error("private dialog");
                    return { response: 0 };
                }
            }
        );
        assert.equal(await h.page.handleProfileClick(0), true);
        const active = h.model.tun2socks;
        const payload = h.model.currentProfilePayload;
        fs.writeFileSync(path.join(h.model.profilesPath, "plain.yaml"), "  # comment only\n");
        assert.equal(await h.page.handleProfileClick(1), false);
        assert.equal(h.model.profiles.index, 0);
        assert.equal(savedProfile(h.model), "tap.yaml");
        assert.equal(h.model.profileActivation?.runningTime, "tap.yaml");
        assert.equal(h.model.profileActivation.phase, "failed");
        assert.equal(h.payloads.length, 1);
        assert.equal(h.model.tun2socks, active);
        assert.equal(h.model.currentProfilePayload, payload);
        assert.equal(h.dialogs.length, 1);
        assert.deepEqual(h.page.loadingProfileIndex, []);
    }
});

test("a failed TAP compensation distinguishes the accepted payload from the saved startup selection", async (t) => {
    const h = await fixture(t);
    await h.page.switchProfile(1);
    const putConfig = h.model.clashApi.putConfig;
    h.model.clashApi.putConfig = async (payload) => (h.payloads.length === 2 ? { status: 500 } : putConfig(payload));
    h.model.spawnTun2socks = async () => {
        throw Error("route unavailable");
    };
    assert.equal(await h.page.switchProfile(0), false);
    assert.equal(h.store.state.app.profiles.index, 1);
    assert.equal(savedProfile(h.model), "plain.yaml");
    assert.equal(h.model.profileActivation.phase, "partial");
    assert.equal(h.model.profileActivation.runningTime, "tap.yaml");
    assert.equal(h.model.currentProfilePayload.dns.listen, ":53");
    assert.match(h.dialogs[0].detail, /500/);
});

test("TAP recovery requires a confirmed stop, the same completed source and an attributable Core reply", async (t) => {
    for (const fault of ["stop", "throw", "handle", "removed", "replaced", "lost", "status", "after", "retired"]) {
        await t.test(fault, async () => {
            const h = await fixture(t);
            assert.equal(await h.page.switchProfile(1), true);
            const base = path.join(h.model.profilesPath, "plain.yaml");
            const old = { pid: 50 },
                replacement = { pid: 51 };
            const put = h.model.clashApi.putConfig;
            let attempted = 0;
            h.model.spawnTun2socks = () => {
                h.model.tun2socks = old;
                throw Error(`${privateDiagnostic} start`);
            };
            h.model.killSpawned = () => {
                if (fault === "stop") return false;
                if (fault === "throw") throw Error(`${privateDiagnostic} stop`);
                if (fault === "handle") h.model.tun2socks = replacement;
                if (fault === "removed") fs.unlinkSync(base);
                if (fault === "replaced") fs.writeFileSync(base, "mode: global");
            };
            h.model.clashApi.putConfig = async (body) => {
                if (h.payloads.length !== 2) return put(body);
                attempted++;
                if (fault === "status") return { status: `${privateDiagnostic} status` };
                const response = await put(body);
                if (fault === "lost") throw Error(`${privateDiagnostic} reply`);
                if (fault === "after") fs.writeFileSync(base, "mode: direct");
                if (fault === "retired") h.model.invalidateProfileRefresh();
                return response;
            };
            const result = await h.model.refreshProfile({ candidate: candidate(h.model, "tap.yaml") });
            const dispatched = ["lost", "status", "after", "retired"].includes(fault);
            assert.equal(result.success, false);
            assert.equal(result.rolledBack, false);
            assert.equal(attempted, Number(dispatched));
            assert.equal(h.model.profileActivation.phase, dispatched ? "unknown" : "partial");
            assert.equal(h.model.profileActivation.runningTime, dispatched ? undefined : "tap.yaml");
            assert.equal(savedProfile(h.model), "plain.yaml");
            assert.ok(!JSON.stringify([result, h.model.profileActivation]).includes(privateDiagnostic));
            if (fault === "handle") assert.equal(h.model.tun2socks, replacement);
            if (fault === "stop" || fault === "throw") assert.equal(h.model.tun2socks, old);
            if (dispatched) assert.equal(result.actualState, undefined);
        });
    }
});

test("failed switching between :53 profiles restarts only the restored profile's TAP process", async (t) => {
    const h = await fixture(t);
    await h.page.switchProfile(0);
    fs.writeFileSync(
        path.join(h.model.profilesPath, "other.yaml"),
        "interface-name: Ethernet\ndns: {enable: true, listen: ':53', nameserver: [9.9.9.9]}\nrules: ['MATCH,REJECT']\n"
    );
    await h.store.dispatch("APPEND_PROFILE", { profile: { time: "other.yaml" } });
    let starts = 0;
    h.model.spawnTun2socks = async () => {
        if (++starts === 1) {
            h.model.tun2socks = null;
            throw Error("new TAP failed");
        }
        h.model.tun2socks = { pid: 200 };
    };
    assert.equal(await h.page.switchProfile(2), false);
    assert.equal(h.store.state.app.profiles.index, 0);
    assert.equal(h.model.tun2socks.pid, 200);
    assert.equal(starts, 2);
    assert.deepEqual(h.model.currentProfilePayload.rules, ["MATCH,DIRECT"]);
    assert.equal(h.model.currentProfilePayload.dns.nameserver, undefined);
    assert.deepEqual(
        h.payloads.map((payload) => payload.rules[0]),
        ["MATCH,DIRECT", "MATCH,REJECT", "MATCH,DIRECT"]
    );
});

test("a rollback refreshes the mounted proxy choice after an unconfirmed 204 and reports the pending save", async (t) => {
    for (const prior of [
        "pending",
        "late",
        "saved",
        "none",
        "switched",
        "renamed",
        "flush",
        "flush-failed",
        "rejected",
        "rejected-late",
        "proxy-read-failed",
        "provider-read-failed"
    ])
        await t.test(prior, async (t) => {
            const writing = deferred(),
                flushing = deferred(),
                release = deferred();
            const h = await fixture(
                t,
                {},
                {},
                {
                    ...fs,
                    promises: {
                        ...fs.promises,
                        async open(file, ...args) {
                            if (path.basename(file).startsWith(".cfw-settings.yaml.")) {
                                writing.resolve();
                                await release.promise;
                                if (prior === "flush-failed") throw Object.assign(Error("fixture"), { code: "EACCES" });
                            }
                            return fs.promises.open(file, ...args);
                        }
                    }
                }
            );
            const { model, store } = h;
            const pending = !["saved", "none"].includes(prior);
            const rejected = prior.startsWith("rejected");
            const notices = [],
                choices = [];
            const read = deferred(),
                resumeRead = deferred(),
                submitted = deferred(),
                resumePut = deferred();
            let current = "fallback",
                holdRead = false,
                failRead = false,
                refreshes = 0,
                persistence;
            const api = store.getters.clashApi;
            const send = model.clashApi.putConfig;
            Object.assign(api, model.clashApi, {
                isReady: () => true,
                async getProxyProviders() {
                    refreshes++;
                    if (failRead && prior === "provider-read-failed") throw Error("private failure");
                    return { data: { providers: {} } };
                },
                async getProxies() {
                    if (failRead && prior === "proxy-read-failed") throw Error("private failure");
                    const selected = current;
                    if (holdRead) {
                        holdRead = false;
                        read.resolve();
                        await resumeRead.promise;
                    }
                    return {
                        data: {
                            proxies: {
                                group: { name: "group", type: "Selector", now: selected, all: ["fallback", "later"] },
                                fallback: { type: "Direct" },
                                later: { type: "Reject" }
                            }
                        }
                    };
                },
                async selectProxy(_group, value) {
                    choices.push(value);
                    current = value;
                    return { status: 204 };
                },
                async putConfig(options) {
                    const result = await send(options);
                    if (h.payloads.length === 2) {
                        submitted.resolve();
                        await resumePut.promise;
                        if (rejected) return { status: 400 };
                    }
                    return result;
                }
            });
            model.clashApi = api;
            const labels = createTranslator(1);
            const home = homePage({
                saveProxyGroupSelection,
                pendingProxySelectionTime,
                notify: (...args) => notices.push(args),
                getLanguage: () => labels,
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, {
                        ...h.dependencies,
                        candidate: options.candidate,
                        pendingProxySelectionTime: options.pendingProxySelectionTime
                    })
            });
            h.dependencies.onProfileApplied = () => store.commit("ADD_PROFILE_REFRESH_TIMES", { times: 1 });
            Object.defineProperty(model, "pfs", { get: () => model.profiles });
            Object.defineProperty(model, "proxyBusy", { get: () => home.computed.proxyBusy.call(model) });
            Object.assign(model, {
                refreshProfile: home.methods.refreshProfile,
                flushSettings: () => store.dispatch("FLUSH_SETTINGS"),
                breakConnections() {},
                persistSelectedProxy() {
                    persistence = home.methods.persistSelectedProxy.call(this);
                },
                patchProfile: (payload) => store.dispatch("PATCH_PROFILE", payload),
                ...(prior === "switched" ? {} : { spawnTun2socks: () => false })
            });
            await store.dispatch("PATCH_PROFILE", {
                time: "plain.yaml",
                patch: { selected: [{ name: "group", now: "fallback" }] }
            });
            assert.equal(await h.page.switchProfile(1), true);
            const page = proxiesPage(store, 1, true, model);
            t.after(() => page.unmount());
            await page.vm.fetchData();
            const visible = () => page.vm.proxies.find((group) => group.name === "group").data.now;
            assert.equal(visible(), "fallback");
            if (prior !== "none") {
                holdRead = pending;
                await page.vm.switchProxy("group", "later");
                if (pending) await read.promise;
                else await persistence;
                assert.equal(visible(), "later");
            }
            if (prior === "renamed")
                await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { name: "renamed" } });
            let edit;
            if (prior.startsWith("flush")) {
                store.subscribeAction(({ type }) => {
                    if (type === "FLUSH_SETTINGS") flushing.resolve();
                });
                edit = store.dispatch("PATCH_SETTINGS", { obj: { showDelay: true } }).catch(() => false);
                await writing.promise;
            }
            const switching = h.page.handleProfileClick(0);
            if (edit) {
                await flushing.promise;
                assert.equal(h.payloads.length, 1);
                resumeRead.resolve();
                await persistence;
                release.resolve();
                assert.equal(await edit, prior === "flush");
            }
            if (prior !== "flush-failed") await submitted.promise;
            if (!["late", "switched", "rejected-late"].includes(prior)) {
                resumeRead.resolve();
                await persistence;
            }
            failRead = prior.endsWith("-read-failed");
            resumePut.resolve();
            assert.equal(await switching, prior === "switched");
            resumeRead.resolve();
            await persistence;
            await new Promise(setImmediate);
            assert.deepEqual(notices, []);
            if (prior === "switched") {
                assert.equal(model.profileActivation.runningTime, "tap.yaml");
                assert.equal(model.profileActivation.warnings?.length || 0, 0);
                assert.equal(model.profiles.files[1].selected[0].now, "fallback");
                assert.equal(model.profiles.files[0].selected, undefined);
                return;
            }
            const expected = prior === "saved" ? "later" : "fallback";
            const active = rejected || prior === "flush-failed" ? "later" : expected;
            assert.equal(h.payloads.length, rejected ? 2 : prior === "flush-failed" ? 1 : 3);
            assert.equal(current, active);
            const list = yaml.parse(fs.readFileSync(path.join(model.profilesPath, "list.yml"), "utf8"));
            assert.equal(list.files[list.index].selected[0].now, expected);
            if (prior === "renamed") assert.equal(list.files[list.index].name, "renamed");
            if (failRead) {
                assert.equal(refreshes, 2);
                assert.equal(page.vm.proxyReadFailed, true);
                assert.equal(visible(), undefined);
                failRead = false;
                await page.vm.fetchData();
                assert.equal(refreshes, 3);
                assert.equal(page.vm.proxyReadFailed, false);
            }
            assert.equal(visible(), active);
            assert.equal(model.profileActivation.runningTime, "plain.yaml");
            assert.equal(model.profileActivation.warnings?.includes(labels.profileProxyUnsaved()) || false, pending);
            assert.equal(choices.at(-1), active);
        });
});

test("rollback reviews the actual saved choice if its commit arrived after the next PUT started", async (t) => {
    const { recheckRunningProfile } = require("../../main/src/renderer/entry/refresh-profile");
    const repo = createProfilesRepository({ fs, path, yaml });
    const saved = deferred(),
        ack = deferred();
    let hold = false;
    const h = await fixture(
        t,
        {},
        {
            profilesRepository: {
                loadAsync: (dir) => repo.loadAsync(dir),
                async saveAsync(...args) {
                    await repo.saveAsync(...args);
                    if (hold) {
                        saved.resolve();
                        await ack.promise;
                    }
                }
            }
        }
    );
    t.after(() => ack.resolve());
    const { model, store, dependencies, payloads } = h;
    const home = homePage({
        saveProxyGroupSelection,
        pendingProxySelectionTime,
        refreshRendererProfile: (vm, options) =>
            refreshProfile(vm, {
                ...dependencies,
                candidate: options.candidate,
                pendingProxySelectionTime: options.pendingProxySelectionTime,
                pendingProxyChoices: options.pendingProxyChoices
            })
    });
    Object.defineProperty(model, "pfs", { get: () => model.profiles });
    model.refreshProfile = home.methods.refreshProfile;
    model.patchProfile = (payload) => store.dispatch("PATCH_PROFILE", payload);
    model.spawnTun2socks = () => false;
    model.clashApi.selectProxy = async () => ({ status: 204 });
    let current = "later";
    model.clashApi.getProxies = async () => ({
        status: 200,
        data: {
            proxies: {
                group: { name: "group", type: "Selector", now: current, all: ["fallback", "later"] }
            }
        }
    });
    await model.patchProfile({ time: "plain.yaml", patch: { selected: [{ name: "group", now: "fallback" }] } });
    assert.equal(await h.page.switchProfile(1), true);
    hold = true;
    const writing = home.methods.persistSelectedProxy.call(model, "group", "later");
    await Promise.race([saved.promise, writing]);
    const selected = [{ name: "group", now: "later" }];
    const list = path.join(model.profilesPath, "list.yml");
    assert.deepEqual(yaml.parse(fs.readFileSync(list, "utf8")).files[1].selected, selected);
    assert.equal(model.profiles.files[1].selected[0].now, "fallback");
    const put = model.clashApi.putConfig;
    model.clashApi.putConfig = async (request) => {
        const result = await put(request);
        current = "fallback";
        if (payloads.length === 2) {
            ack.resolve();
            await writing;
        }
        return result;
    };
    const outcome = await model.refreshProfile({ candidate: candidate(model, "tap.yaml") });
    assert.equal(outcome.rolledBack, true);
    assert.deepEqual(model.profiles.files[1].selected, selected);
    assert.deepEqual(model.profileActivation.warnings || [], []);
    assert.deepEqual(model.profileActivation.unrestored, selected);
    const review = () =>
        recheckRunningProfile(model, dependencies.readProfileSource, { current: () => true, message: "changed" });
    await review();
    assert.deepEqual(model.profileActivation.unrestored, selected);
    current = "later";
    await review();
    assert.deepEqual(model.profileActivation.unrestored, []);
    assert.equal(payloads.length, 3);
    assert.equal(model.profileActivation.phase, "failed");
});

test("an interrupted group save is settled only by a verified choice for that group", async (t) => {
    const { model, store, page, dependencies, payloads } = await fixture(t);
    const home = homePage({
        saveProxyGroupSelection,
        pendingProxySelectionTime,
        refreshRendererProfile: (vm, options) =>
            refreshProfile(vm, {
                ...dependencies,
                candidate: options.candidate,
                pendingProxySelectionTime: options.pendingProxySelectionTime,
                pendingProxyChoices: options.pendingProxyChoices
            })
    });
    Object.defineProperty(model, "pfs", { get: () => model.profiles });
    model.refreshProfile = home.methods.refreshProfile;
    const save = (payload) => store.dispatch("PATCH_PROFILE", payload);
    model.patchProfile = save;
    model.spawnTun2socks = () => false;
    const ack = deferred();
    t.after(() => ack.resolve());
    const table = Object.fromEntries(
        ["one", "two", "other"].map((name) => [
            name,
            { name, type: "Selector", now: "fallback", all: ["fallback", "later"] }
        ])
    );
    model.clashApi.selectProxy = async (name, now) => {
        table[name].now = now;
        return { status: 204 };
    };
    let hold = false;
    model.clashApi.getProxies = async () => {
        const proxies = structuredClone(table);
        if (hold) await ack.promise;
        return { status: 200, data: { proxies } };
    };
    const select = (group) => {
        table[group].now = "later";
        return home.methods.persistSelectedProxy.call(model, group, "later");
    };
    await save({
        time: "plain.yaml",
        patch: { selected: Object.keys(table).map((name) => ({ name, now: "fallback" })) }
    });
    assert.equal(await page.switchProfile(1), true);
    hold = true;
    const reads = Promise.all([select("one"), select("two")]);
    const put = model.clashApi.putConfig;
    model.clashApi.putConfig = async (request) => {
        const reply = await put(request);
        if (payloads.length === 2) {
            ack.resolve();
            await reads;
            hold = false;
        }
        return reply;
    };
    assert.equal((await model.refreshProfile({ candidate: candidate(model, "tap.yaml") })).rolledBack, true);
    const pending = () => model.profileActivation.unsavedProxyGroups;
    const error = model.profileActivation.message;
    assert.match(error, /previous configuration/);
    assert.deepEqual(pending(), ["one", "two"]);
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    const { reactive, ref, nextTick } = require("vue");
    const locale = ref("en-US");
    const labels = createTranslator(() => locale.value);
    const pages = profileViews(store, labels, {
        readProfile: dependencies.readProfileSource,
        modificationTimes: async () => ({}),
        watch: () => ({ close() {} })
    });
    model.profileActivation = reactive(model.profileActivation);
    model.recheckRunningProfile = pages.home.methods.recheckRunningProfile;
    const view = mountView(pages.server, {
        store,
        provide: homeProvider(model),
        globals: { settings: model.settings }
    });
    t.after(() => view.unmount());
    const text = () => view.get(".cfw-profile-status").text();
    for (const language of ["en-US", "zh-CN"]) {
        locale.value = language;
        await nextTick();
        assert.ok(text().includes(labels.profileProxyUnsaved()));
        assert.ok(text().includes("one, two"));
        assert.ok(!text().includes("later"));
    }
    await select("other");
    assert.deepEqual(pending(), ["one", "two"]);
    model.patchProfile = () => false;
    await select("one");
    assert.deepEqual(pending(), ["one", "two"]);
    model.patchProfile = save;
    await select("one");
    assert.deepEqual(pending(), ["two"]);
    await select("two");
    await nextTick();
    assert.deepEqual(pending(), []);
    assert.ok(!text().includes(labels.profileProxyUnsaved()));
    assert.match(text(), /previous configuration/);
    assert.equal(model.profileActivation.message, error);
    assert.deepEqual(model.profileActivation.warnings || [], []);
    const disk = yaml.parse(fs.readFileSync(path.join(model.profilesPath, "list.yml"), "utf8"));
    assert.deepEqual(
        disk.files[1].selected,
        Object.keys(table).map((name) => ({ name, now: "later" }))
    );
    assert.equal(payloads.length, 3);
});

test("a recovery PUT cannot by itself confirm earlier mode, routes, driver or optional group choices", async (t) => {
    for (const fault of [
        "mode",
        "mode-error",
        "mode-unknown",
        "mode-replaced",
        "mode-late",
        "driver",
        "missing",
        "start",
        "throw",
        "handle",
        "retire",
        "group",
        "group-overwritten",
        "group-late",
        "group-wait",
        "done"
    ]) {
        await t.test(fault, async () => {
            let available = true;
            const h = await fixture(t, { profileNetworkEffects: { hasTap: async () => available } });
            h.model.mode = "rule";
            assert.equal(await h.page.switchProfile(0), true);
            h.model.mode = "direct";
            await h.store.dispatch("PATCH_PROFILE", {
                time: "tap.yaml",
                patch: {
                    mode: "direct",
                    selected: [
                        { name: "one", now: "local" },
                        { name: "two", now: "fallback" }
                    ]
                }
            });
            fs.writeFileSync(
                path.join(h.model.profilesPath, "plain.yaml"),
                "interface-name: Ethernet\ndns: {enable: true, listen: ':53'}\nrules: ['MATCH,REJECT']"
            );
            const modes = [],
                groups = [];
            const entered = deferred(),
                release = deferred();
            const home = homePage({
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate })
            });
            if (fault === "group-wait") h.model.refreshProfile = home.methods.refreshProfile;
            let starts = 0;
            h.model.clashApi.selectProxy = async (group, choice) => {
                groups.push([group, choice]);
                if (fault === "group" && group === "one") throw Error(`${privateDiagnostic} selection`);
                if (fault === "group-late" && group === "one") h.model.profiles.files[0].selected[1].now = "later";
                if (fault === "group-wait" && group === "one") {
                    entered.resolve();
                    await release.promise;
                }
                return { status: 204 };
            };
            h.model.switchMode = async (mode, persist) => {
                modes.push([mode, persist]);
                if (fault === "mode-error") throw Error(`${privateDiagnostic} mode`);
                if (fault === "mode-unknown") return undefined;
                if (fault === "mode-late") h.model.profiles.files[0].mode = "global";
                if (fault === "retire") h.model.invalidateProfileRefresh();
                return fault !== "mode";
            };
            h.model.spawnTun2socks = async () => {
                if (++starts === 1) {
                    h.model.tun2socks = null;
                    if (fault === "driver") available = null;
                    if (fault === "missing") available = false;
                    if (fault === "mode-replaced")
                        await h.store.dispatch("PATCH_PROFILE", { time: "tap.yaml", patch: { mode: "global" } });
                    if (fault === "group-overwritten") h.model.profiles.files[0].selected[0].now = "later";
                    throw Error(`${privateDiagnostic} start`);
                }
                if (fault === "throw") throw Error(`${privateDiagnostic} restart`);
                if (fault === "start") return false;
                if (fault !== "handle") h.model.tun2socks = { pid: 901 };
                return true;
            };
            const pending = h.model.refreshProfile({ candidate: candidate(h.model) });
            if (fault === "group-wait") {
                await entered.promise;
                assert.equal(home.computed.proxyBusy.call(h.model), true);
                assert.deepEqual(groups, [
                    ["one", "local"],
                    ["two", "fallback"]
                ]);
                // The menu and page are busy. Even a delayed persist event must not save a preference.
                await home.methods.persistSelectedProxy.call({
                    ...h.model,
                    pfs: h.model.profiles,
                    clashApi: { getProxies: () => assert.fail("busy proxy preference read") },
                    patchProfile: () => assert.fail("busy proxy preference write")
                });
                h.model.profiles.files[0].selected[1].now = "later";
                release.resolve();
            }
            const result = await pending;
            if (fault === "group-wait") {
                assert.equal(home.computed.proxyBusy.call(h.model), false);
                assert.equal(h.model.profiles.files[0].selected[1].now, "later");
            }
            const completed = fault === "done" || fault.startsWith("group");
            assert.equal(result.success, false);
            assert.equal(result.rolledBack, completed);
            assert.equal(result.restoredProfileTime, completed ? "tap.yaml" : undefined);
            assert.deepEqual(modes, fault === "mode-replaced" ? [] : [["direct", false]]);
            assert.equal(starts, ["driver", "missing", "retire"].includes(fault) ? 1 : 2);
            assert.equal(h.payloads.length, 3);
            assert.equal(savedProfile(h.model), "tap.yaml");
            assert.ok(!JSON.stringify([result, h.model.profileActivation]).includes(privateDiagnostic));
            if (fault === "retire") {
                assert.equal(h.model.profileActivation.phase, "unknown");
                return;
            }
            assert.equal(h.model.profileActivation.phase, completed ? "failed" : "partial");
            assert.equal(h.model.profileActivation.runningTime, "tap.yaml");
            assert.match(result.message, /previous configuration/);
            if (fault.startsWith("mode")) assert.match(result.message, /routing mode/);
            if (["start", "throw", "handle", "driver", "missing"].includes(fault))
                assert.match(result.message, /previous TAP/);
            assert.deepEqual(
                groups,
                fault === "group-overwritten"
                    ? []
                    : [
                          ["one", "local"],
                          ["two", "fallback"]
                      ]
            );
            assert.equal(h.model.profileActivation.warnings?.length || 0, 0);
            assert.deepEqual(
                h.model.profileActivation.unrestored,
                fault === "group"
                    ? [{ name: "one", now: "local" }]
                    : fault.startsWith("group-")
                      ? h.model.profiles.files[0].selected
                      : undefined
            );
        });
    }
});

test("TAP started by a completed installation is also restarted when a later :53 profile fails", async (t) => {
    let installed = false;
    const h = await fixture(t, { profileNetworkEffects: { hasTap: async () => installed } });
    await h.page.switchProfile(0);
    assert.equal(h.model.tun2socks, null);
    h.model.clashStatus = "connected";
    installed = true;
    await refreshTapAfterSetup(h.model, { connectedStatus: "connected" }, true);
    assert.ok(h.model.tun2socks);
    let attempts = 0;
    h.model.spawnTun2socks = async () => {
        if (++attempts === 1) {
            h.model.tun2socks = null;
            throw Error("next startup failed");
        }
        h.model.tun2socks = { pid: 201 };
    };
    assert.equal(await h.page.switchProfile(0), false);
    assert.equal(attempts, 2);
    assert.equal(h.model.tun2socks.pid, 201);
    assert.equal(h.model.profiles.index, 0);
});

test("a delayed import may use a concurrent accepted download but never a renamed subscription", async (t) => {
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
    const { ProfileDownloadCommit } = require("../../main/src/main/features/profiles/profile-download-commit");
    const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
    const labels = createTranslator(1),
        url = "https://fixture.test/import";
    for (const entry of ["panel", "protocol"])
        for (const change of ["edit", "duplicates", "queued", "accepted"])
            await t.test(`${entry} / ${change}`, async () => {
                let client;
                const downloadProfile = (request) => client.downloadProfile(request);
                const h = await fixture(t, {}, { downloadProfile });
                const folder = h.model.profilesPath,
                    committed = deferred(),
                    release = deferred();
                const discarded = [],
                    alerts = [],
                    notifications = [];
                const commit = new ProfileDownloadCommit({
                    fs,
                    path,
                    profiles: createProfilesRepository({ fs, path, yaml })
                });
                let count = 0;
                client = createProfileDownloadClient({
                    store: h.store,
                    getLanguage: () => 1,
                    discardDownload: async (_folder, time) => discarded.push(time),
                    ipcRenderer: {
                        async invoke(_channel, request) {
                            const time = `import-${++count}.yml`;
                            const result = await commit.commit(
                                request,
                                folder,
                                time,
                                {
                                    result: { success: true },
                                    mutations: [{ type: "APPEND_PROFILE", payload: { profile: { url, time } } }],
                                    writes: [{ file: path.join(folder, time), content: "rules: ['MATCH,DIRECT']\n" }]
                                },
                                () => true
                            );
                            if (count === 1) {
                                committed.resolve();
                                await release.promise;
                            }
                            return result;
                        }
                    }
                });
                h.model.refreshProfile = homePage({
                    refreshRendererProfile: (vm, options) =>
                        refreshProfile(vm, { ...h.dependencies, candidate: options.candidate })
                }).methods.refreshProfile;
                assert.equal(await h.page.switchProfile(0), true);
                const desktop = createHomeDesktopSession(
                    h.model,
                    homePageDependencies({
                        getLanguage: () => labels,
                        notify: (_title, body) => notifications.push(body),
                        downloadProfile
                    })
                );
                h.page.$alert = ({ content }) => alerts.push(content);
                h.page.$input = async () => ({ name: "edit", url });
                h.page.patchProfile = (payload) => h.store.dispatch("PATCH_PROFILE", payload);
                h.page.subUrl = url;
                const pending =
                    entry === "panel"
                        ? h.page.handleDownload()
                        : desktop.open([`clash://install-config?url=${encodeURIComponent(url)}`]);
                await committed.promise;
                let editing;
                if (change === "accepted") assert.equal((await downloadProfile({ url })).targetTime, "import-2.yml");
                else {
                    editing = h.page.handleEditItem(1);
                    if (change !== "queued") await editing;
                    if (change === "duplicates") await h.page.handleEditItem(0);
                }
                release.resolve();
                await Promise.all([pending, editing]);
                const accepted = change === "accepted";
                assert.deepEqual(discarded, ["import-1.yml"]);
                assert.equal(h.page.profiles[1].url, accepted ? undefined : url);
                assert.equal(h.payloads.length, accepted ? 2 : 1);
                assert.equal(savedProfile(h.model), accepted ? "import-2.yml" : "tap.yaml");
                if (entry === "panel") {
                    assert.equal(h.page.btnType, accepted ? 2 : 1);
                    assert.equal(h.page.subUrl, accepted ? "" : url);
                    assert.equal(alerts.length, accepted ? 0 : 1);
                } else {
                    assert.equal(notifications.length, 1);
                    assert.equal(notifications[0] === labels.profileDownloaded(), accepted);
                }
            });
});

test("a protocol selection cannot save its pending file after actual Home quit or unmount", async (t) => {
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    for (const action of ["quit", "unmount"])
        await t.test(action, async (t) => {
            const h = await fixture(t),
                entered = deferred(),
                released = deferred();
            const url = "https://fixture.test/sub",
                time = "plain.yaml";
            await h.store.dispatch("PATCH_PROFILE", { time, patch: { url } });
            const page = homePage({
                invalidateRendererProfile: invalidateProfileRefresh,
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate })
            });
            Object.assign(h.model, {
                refreshProfile: page.methods.refreshProfile,
                invalidateProfileRefresh: page.methods.invalidateProfileRefresh,
                killClashCore: async () => {}
            });
            assert.equal(await h.page.switchProfile(0), true);
            const notifications = [];
            const desktop = createHomeDesktopSession(
                h.model,
                homePageDependencies({
                    notify: (_title, body) => notifications.push(body),
                    downloadProfile: async () => ({ success: true, targetTime: time, targetIndex: 1 })
                })
            );
            h.model.clashApi.putConfig = async () => {
                entered.resolve();
                await released.promise;
                return { status: 204 };
            };
            const pending = desktop.open([`clash://install-config?url=${encodeURIComponent(url)}`]);
            await entered.promise;
            if (action === "quit") await page.methods.quit.call(h.model);
            else page.beforeUnmount.call(h.model);
            released.resolve();
            await pending;
            assert.equal(savedProfile(h.model), "tap.yaml");
            assert.equal(h.model.profileApplyCount, 0);
            assert.deepEqual(notifications, []);
        });
});

test("protocol imports pass the current matching metadata through Home before publishing the startup choice", async (t) => {
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const labels = createTranslator(1),
        url = "https://fixture.test/duplicate";
    for (const result of ["accepted", "rejected", "save", "retired"]) {
        const h = await fixture(t);
        for (const time of ["tap.yaml", "plain.yaml"])
            await h.store.dispatch("PATCH_PROFILE", { time, patch: { url } });
        h.model.refreshProfile = homePage({
            refreshRendererProfile: (vm, options) =>
                refreshProfile(vm, { ...h.dependencies, candidate: options.candidate })
        }).methods.refreshProfile;
        assert.equal(await h.page.switchProfile(0), true);
        const notifications = [],
            order = [];
        const desktop = createHomeDesktopSession(
            h.model,
            homePageDependencies({
                getLanguage: () => labels,
                notify: (_title, body) => notifications.push(body),
                downloadProfile: async () => ({ success: true, targetTime: "plain.yaml", targetIndex: 0 })
            })
        );
        const save = h.model.changeProfileIndex;
        h.model.changeProfileIndex = async (payload) => {
            order.push(["save", payload.time]);
            if (result === "save") return false;
            if (result === "retired") {
                h.model.profilesPath = "other";
                return false;
            }
            return save(payload);
        };
        h.model.clashApi.putConfig = async ({ payload }) => {
            order.push(["put", yaml.parse(payload).rules[0]]);
            assert.equal(savedProfile(h.model), "tap.yaml");
            assert.deepEqual(notifications, []);
            return { status: result === "rejected" ? 400 : 204 };
        };
        await desktop.open([`clash://install-config?url=${encodeURIComponent(url)}`]);
        assert.deepEqual(order, [["put", "MATCH,REJECT"], ...(result === "rejected" ? [] : [["save", "plain.yaml"]])]);
        if (result === "retired") {
            assert.deepEqual(notifications, []);
            h.model.profilesPath = h.store.state.app.profilesPath;
        } else
            assert.deepEqual(notifications, [
                result === "accepted" ? labels.profileDownloaded() : labels.profileDownloadIncomplete()
            ]);
        assert.equal(savedProfile(h.model), result === "accepted" ? "plain.yaml" : "tap.yaml");
        assert.equal(h.model.profiles.index, result === "accepted" ? 1 : 0);
    }
});

test("download completion follows the running profile without replacing an unsaved startup choice", async (t) => {
    const url = "https://fixture.test/duplicate";
    const h = await fixture(
        t,
        {},
        { downloadProfile: async ({ time }) => ({ success: true, targetIndex: 0, targetTime: time }) }
    );
    for (const time of ["tap.yaml", "plain.yaml"]) await h.store.dispatch("PATCH_PROFILE", { time, patch: { url } });
    assert.equal(await h.page.switchProfile(0), true);
    const save = h.model.changeProfileIndex;
    h.model.changeProfileIndex = async () => {
        throw Object.assign(Error("private"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
    };
    assert.equal(await h.page.switchProfile(1), false);
    assert.equal(h.model.profileActivation.phase, "unsaved");
    h.model.changeProfileIndex = save;
    await h.page.updateConfig({ time: "tap.yaml", url });
    assert.equal(h.payloads.length, 2);
    assert.equal(savedProfile(h.model), "tap.yaml");
    await h.page.updateConfig({ time: "plain.yaml", url });
    assert.equal(h.payloads.length, 3);
    assert.equal(h.payloads[2].rules[0], "MATCH,REJECT");
    assert.equal(h.model.profileActivation.phase, "unsaved");
    assert.equal(h.model.profileActivation.runningTime, "plain.yaml");
    assert.equal(savedProfile(h.model), "tap.yaml");
    assert.equal(await h.page.retryProfileSelection(), true);
    assert.equal(savedProfile(h.model), "plain.yaml");
    assert.equal(h.payloads.length, 3);
    h.model.invalidateProfileRefresh();
    h.model.profileActivation = { phase: "unknown", directory: h.model.profilesPath };
    await h.page.updateConfig({ time: "plain.yaml", url });
    assert.equal(h.payloads.length, 3);
});

test("saving after a downloaded selection and replacing its refresh preserve separate startup intent", async (t) => {
    for (const scenario of ["retry", "overlap"])
        await t.test(scenario, async () => {
            const url = "https://fixture.test/sub";
            const h = await fixture(
                t,
                {},
                { downloadProfile: async () => ({ success: true, targetTime: "plain.yaml", targetIndex: 1 }) }
            );
            await h.store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { url } });
            const home = homePage({
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                invalidateRendererProfile: invalidateProfileRefresh
            });
            h.model.refreshProfile = home.methods.refreshProfile;
            h.model.invalidateProfileRefresh = home.methods.invalidateProfileRefresh;
            assert.equal(await h.page.switchProfile(0), true);
            const save = h.model.changeProfileIndex;
            h.model.changeProfileIndex = async () => {
                throw Object.assign(Error("private"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
            };
            assert.equal(await h.page.updateConfig({ url, selectAfterUpdated: true }), false);
            assert.equal(h.model.profileActivation.phase, "unsaved");
            assert.equal(h.page.downloadNotice, "downloaded");
            h.model.changeProfileIndex = save;
            if (scenario === "overlap") {
                const entered = deferred(),
                    release = deferred(),
                    read = h.dependencies.readProfileSource;
                h.dependencies.readProfileSource = async (...args) => {
                    entered.resolve();
                    await release.promise;
                    return read(...args);
                };
                const profile = h.page.profiles[1];
                const first = h.page.updateSubscription(profile);
                await entered.promise;
                assert.equal(h.model.profileActivation.phase, "applying");
                assert.equal(typeof h.page.profileCancellations["plain.yaml"], "function");
                await h.page.updateSubscription(profile);
                assert.equal(h.page.profileCancellations["plain.yaml"], undefined);
                const next = h.page.updateSubscription(profile);
                await new Promise(setImmediate);
                release.resolve();
                assert.equal(await first, false);
                assert.equal(await next, true);
                assert.equal(savedProfile(h.model), "tap.yaml");
                assert.equal(h.model.profileActivation.phase, "unsaved");
                assert.equal(h.payloads.length, 3);
            }
            const puts = h.payloads.length;
            assert.equal(await h.page.retryProfileSelection(), true);
            assert.equal(savedProfile(h.model), "plain.yaml");
            assert.equal(h.model.profileActivation.phase, "applied");
            assert.equal(h.payloads.length, puts);
            assert.equal(h.page.downloadNotice, "");
        });
});

test("settings persistence cannot transfer a pending click to another account before the first read", async (t) => {
    const h = await fixture(t),
        entered = deferred(),
        release = deferred();
    const time = "plain.yaml";
    const home = homePage({
        refreshRendererProfile: (vm, options) =>
            refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
        invalidateRendererProfile: invalidateProfileRefresh
    });
    h.model.refreshProfile = home.methods.refreshProfile;
    await h.store.dispatch("PATCH_PROFILE", {
        time,
        patch: { url: "https://fixture.test/source", headers: "X-Fixture: first" }
    });
    assert.equal(await h.page.switchProfile(0), true);
    h.model.flushSettings = async () => {
        entered.resolve();
        await release.promise;
    };
    const pending = h.page.handleProfileClick(1);
    await entered.promise;
    await h.store.dispatch("PATCH_PROFILE", { time, patch: { headers: "X-Fixture: second" } });
    release.resolve();
    assert.equal(await pending, false);
    assert.equal(savedProfile(h.model), "tap.yaml");
    assert.equal(h.payloads.length, 1);
    assert.equal(await h.page.handleProfileClick(1), true);
    assert.equal(savedProfile(h.model), time);
});

test("a pending click cannot transfer its startup choice to an edited subscription", async (t) => {
    for (const trigger of ["resume", "interface", "scheduled", "unobserved"])
        for (const change of ["url", "headers", "same"])
            await t.test(`${trigger} / ${change}`, async (t) => {
                const h = await fixture(t);
                const time = "plain.yaml",
                    url = "https://fixture.test/source",
                    entered = deferred(),
                    release = deferred();
                const options = {
                    moment: require("../../main/src/renderer/core/i18n/moment"),
                    profileFiles: { modificationTimes: async () => ({ [time]: new Date(0) }) },
                    downloadProfile: async () => {
                        fs.writeFileSync(path.join(h.model.profilesPath, time), "rules: ['MATCH,DIRECT']\n");
                        return { success: true, targetTime: time };
                    },
                    refreshRendererProfile: (vm, options) =>
                        refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                    invalidateRendererProfile: invalidateProfileRefresh
                };
                const home = homePage(options);
                Object.assign(h.model, {
                    profileUpdateFailed: {},
                    failedProfileTimes: [],
                    refreshProfile: home.methods.refreshProfile,
                    invalidateProfileRefresh: home.methods.invalidateProfileRefresh
                });
                if (trigger !== "unobserved")
                    t.after(
                        h.store.watch(
                            (state) => state.app.profiles,
                            (next, prior) => home.watch.profiles.call(h.model, next, prior)
                        )
                    );
                await h.store.dispatch("PATCH_PROFILE", {
                    time,
                    patch: { url, headers: "X-Fixture: first", interval: 1, name: "one" }
                });
                assert.equal(await h.page.switchProfile(0), true);
                const put = trigger === "interface";
                const read = h.dependencies.readProfileSource,
                    send = h.model.clashApi.putConfig;
                let first = true;
                const pause = async () => {
                    if (!first) return;
                    first = false;
                    entered.resolve();
                    await release.promise;
                };
                if (put)
                    h.model.clashApi.putConfig = async (options) => {
                        const result = await send(options);
                        await pause();
                        return result;
                    };
                else
                    h.dependencies.readProfileSource = async (...args) => {
                        await pause();
                        return read(...args);
                    };
                const pending = h.page.handleProfileClick(1);
                await entered.promise;
                assert.equal(h.model.profileActivation.pendingTime, time);
                h.page.patchProfile = (payload) => h.store.dispatch("PATCH_PROFILE", payload);
                h.page.$input = async () => ({
                    name: "one",
                    url: change === "url" ? "https://fixture.test/changed" : url,
                    headers: change === "headers" ? "X-Fixture: second" : "X-Fixture: first",
                    interval: 1
                });
                await h.page.handleEditItem(1);
                const replacement =
                    trigger === "scheduled"
                        ? homeRuntime(h.model, options).updates.update()
                        : trigger === "interface"
                          ? home.watch.finalInterfaceName.call(h.model)
                          : home.watch.isAppSuspend.call(h.model, false);
                await new Promise(setImmediate);
                release.resolve();
                await Promise.all([pending, replacement]);
                const changed = change !== "same";
                assert.equal(savedProfile(h.model), changed ? "tap.yaml" : time);
                assert.equal(h.model.profileActivation.phase, changed ? "unknown" : "applied");
                assert.equal(h.payloads.length, 1 + Number(put) + Number(!changed));
                assert.equal(h.model.profileApplyCount, 0);
                if (changed) {
                    assert.equal(await h.page.handleProfileClick(1), true);
                    assert.equal(savedProfile(h.model), time);
                    assert.equal(h.payloads.length, 2 + Number(put));
                }
            });
});

async function startupTunFixture(t, scenario) {
    const { nextTick, watch } = require("vue");
    const labels = createTranslator(1);
    const { model, store, payloads, dependencies, events, dialogs } = await fixture(t);
    const repository = createProfilesRepository({ fs, path, yaml });
    await store.dispatch("CHANGE_PROFILES_INDEX", { index: 1 });
    const file = path.join(model.profilesPath, "plain.yaml");
    const list = path.join(model.profilesPath, "list.yml");
    if (scenario === "profile") fs.appendFileSync(file, "tun: { enable: true, auto-detect-interface: true }\n");
    let reads = 0;
    const home = homePage({
        getLanguage: () => labels,
        profileFiles: {
            readProfile: dependencies.readProfileSource,
            loadAsync: (directory) => repository.loadAsync(directory)
        },
        runMixin: ({ content }) => {
            events.push("script");
            return content;
        },
        refreshRendererProfile: (vm, options) => refreshProfile(vm, { ...dependencies, ...options })
    });
    for (const key of [
        "publishProxyState",
        "publishProxyOperation",
        "runProxyOperation",
        "requestProfileToggle",
        "refreshProfile"
    ])
        model[key] = home.methods[key];
    Object.assign(model.settings, {
        proxyCore: scenario.startsWith("legacy") ? "clash" : "mihomo",
        mixinType: scenario === "script" ? 1 : 0,
        mixinCode: scenario === "script" ? "fixture" : "",
        mixinText: scenario === "mixin" ? "mixin: { tun: { enable: true, auto-detect-interface: true } }" : ""
    });
    Object.assign(model, {
        isInitializing: true,
        controllerPort: 9090,
        coreRunRevision: 1,
        isMixinEnable: ["script", "mixin"].includes(scenario),
        tunSettings: { isAutoDetectInterface: true, dnsHijacks: [] },
        changeIsTunEnable: (change) => store.commit("CHANGE_IS_TUN_ENABLE", change),
        $nextTick: nextTick,
        $alert: async (options) => dialogs.push(options.content),
        updateTrayIcon() {}
    });
    model.changeIsTunEnable({ isTun: true });
    Object.defineProperty(model, "isTunEnable", { get: () => store.state.app.isTunEnable });
    t.after(
        watch(
            () => model.isTunEnable,
            (value) => home.watch.isTunEnable.call(model, value)
        )
    );
    const put = model.clashApi.putConfig;
    model.clashApi.putConfig = async (...args) => {
        const reply = await put(...args);
        if (payloads.length === 1 && scenario === "initial 400") return { status: 400 };
        if (payloads.length === 1 || (scenario === "lost again" && payloads.length === 2))
            throw Object.assign(Error("disconnected"), { code: "ECONNRESET" });
        if (scenario === "refused" && payloads.length === 2) return { status: 400 };
        return reply;
    };
    model.clashApi.isReady = () => true;
    model.clashApi.getConnections = async () => ({ status: 200, data: { connections: [] } });
    model.clashApi.getConfig = async () => {
        reads++;
        if (scenario === "offline") throw Error("unavailable");
        if (scenario === "legacy invalid") return { status: 200, data: {} };
        const enabled =
            payloads.length < (["lost again", "refused"].includes(scenario) ? 3 : 2) &&
            (scenario !== "late" || reads >= 3);
        return {
            status: 200,
            data: { mode: "rule", ...(["missing", "legacy"].includes(scenario) ? {} : { tun: { enable: enabled } }) }
        };
    };
    const boot = await model.refreshProfile({ initializing: true });
    model.isInitializing = false;
    if (scenario === "initial 400") {
        assert.equal(boot.coreState, "rejected");
        return { model, payloads, reads: () => reads };
    }
    assert.equal(boot.coreState, "unknown");
    assert.equal(model.profileActivation.phase, "unknown");
    assert.deepEqual(
        payloads.map((item) => item.tun?.enable),
        [true]
    );
    assert.equal((await model.refreshProfile({ network: true })).coreState, "not-submitted");
    assert.equal(payloads.length, 1);
    assert.equal(reads, 0);
    return { model, store, payloads, labels, file, list, dialogs, events, reads: () => reads };
}

test("startup shutdown clears only previously observed TUN connections after confirmed disable", async (t) => {
    for (const scenario of [
        "direct",
        "legacy",
        "disabled",
        "lost again",
        "refused",
        "read error",
        "still on",
        "retired",
        "empty"
    ])
        await t.test(scenario, async (t) => {
            const { model, payloads, labels } = await startupTunFixture(t, scenario);
            model.settings.connProxyDisconnect = scenario !== "disabled";
            const order = [];
            const api = model.clashApi;
            const ready = api.getConfig;
            api.getConfig = async () => {
                order.push("status");
                if (payloads.length === 1) return ready();
                if (scenario === "read error") throw Error("unavailable");
                if (scenario === "retired") model.coreRunRevision++;
                return { status: 200, data: { tun: { enable: scenario === "still on" } } };
            };
            api.getConnections = async () => {
                order.push("snapshot");
                const entries = ["TUN", "Redir", "TProxy", "Socks5", "HTTP", "Mixed"];
                return {
                    status: 200,
                    data: {
                        connections:
                            scenario === "empty" ? null : entries.map((type) => ({ id: type, metadata: { type } }))
                    }
                };
            };
            const put = api.putConfig;
            api.putConfig = (...args) => {
                order.push("put");
                return put(...args);
            };
            api.closeConnection = async (id) => {
                order.push(id);
                return { status: 204 };
            };
            await model.requestProfileToggle("tun", false);
            const expected = ["status"];
            if (!["disabled", "legacy"].includes(scenario)) expected.push("snapshot");
            expected.push("put");
            if (!["lost again", "refused"].includes(scenario)) expected.push("status");
            if (scenario === "direct") expected.push("TUN");
            assert.deepEqual(order, expected);
            assert.equal(payloads.length, 2);
            if (scenario !== "retired")
                assert.equal(
                    model.profileActivation.warnings?.includes(labels.profileCleanupWarning()) ?? false,
                    ["still on", "read error"].includes(scenario)
                );
        });
});

test("a shortcut distinguishes the accepted TUN preference from the state after startup recovery", async (t) => {
    for (const scenario of ["still on", "empty still on", "read error", "off", "legacy"]) {
        await t.test(scenario, async (t) => {
            const { model, labels, payloads, dialogs } = await startupTunFixture(t, scenario);
            const notices = [],
                closed = [];
            const home = homePage({ getLanguage: () => labels, notify: (_title, text) => notices.push(text) });
            let trigger;
            model.rebindShortcut = (_key, _old, callback) => {
                trigger = callback;
            };
            home.watch["settings.shortcutTun"].call(model, "key", "");
            model.settings.connProxyDisconnect = true;
            model.clashApi.getConnections = async () => ({
                status: 200,
                data: { connections: scenario === "empty still on" ? null : [{ id: "a", metadata: { type: "TUN" } }] }
            });
            model.clashApi.closeConnection = async (id) => {
                closed.push(id);
                return { status: 204 };
            };
            const read = model.clashApi.getConfig;
            let checks = 0;
            model.clashApi.getConfig = async () => {
                if (payloads.length === 1) return read();
                checks++;
                if (scenario === "read error") throw Error("unavailable");
                if (scenario === "legacy") return read();
                return { status: 200, data: { tun: { enable: scenario !== "off" } } };
            };
            await trigger();
            assert.equal(model.isTunEnable, false);
            assert.equal(model.profileActivation.phase, "applied");
            assert.equal(payloads.length, 2);
            assert.deepEqual(closed, scenario === "off" ? ["a"] : []);
            const feedback = ["legacy", "off"].includes(scenario);
            assert.equal(notices.length, Number(feedback));
            if (feedback) {
                assert.match(notices[0], /switch.*off/i);
                assert.deepEqual(dialogs, []);
            } else
                assert.deepEqual(dialogs, [
                    scenario === "read error" ? labels.profileTunUnverified() : labels.networkTunStillActive()
                ]);
            assert.equal(checks, 1);
        });
    }
});

test("only explicitly turning off an unconfirmed startup TUN can submit the same profile once without TUN", async (t) => {
    for (const scenario of ["direct", "tray", "late", "legacy", "refused", "lost again"])
        await t.test(scenario, async (t) => {
            const { model, list, payloads, reads, dialogs } = await startupTunFixture(t, scenario);
            const before = fs.readFileSync(list);
            const disable = () => model.requestProfileToggle("tun", false, scenario === "tray" ? 99 : null);
            if (scenario === "refused" || scenario === "lost again") {
                assert.equal(await disable(), false);
                assert.equal(model.isTunEnable, true);
                assert.equal(model.profileActivation.phase, "unknown");
                assert.equal(dialogs.length, 1);
                const labels = createTranslator(1);
                assert.equal(dialogs[0].includes(labels.profileTunRetry()), scenario === "lost again");
                assert.equal(dialogs[0].includes(labels.profileTunReview()), scenario === "refused");
                if (scenario === "refused") assert.match(dialogs[0], /400/);
                assert.equal((await model.refreshProfile({ network: true })).coreState, "not-submitted");
                assert.equal(payloads.length, 2);
            }
            assert.equal(await disable(), true);
            assert.equal(model.profileActivation.phase, "applied");
            assert.equal(model.profileActivation.runningTime, "plain.yaml");
            assert.equal(model.isTunEnable, false);
            assert.equal(model.profileApplyCount, 0);
            assert.equal(model.proxyOperation, "");
            assert.equal(reads(), scenario === "late" ? 4 : dialogs.length + 2);
            assert.deepEqual(
                payloads.map((item) => !!item.tun?.enable),
                dialogs.length ? [true, false, false] : [true, false]
            );
            assert.deepEqual(fs.readFileSync(list), before);
        });
});

test("a confirmed shutdown PUT is still required when TUN stays off throughout the user's retry", async (t) => {
    for (const scenario of ["never started", "already disabled", "one reply", "incomplete reply", "unavailable"]) {
        await t.test(scenario, async (t) => {
            const { model, payloads, list } = await startupTunFixture(
                t,
                scenario === "already disabled" ? "lost again" : "direct"
            );
            const before = fs.readFileSync(list);
            const disable = () => model.requestProfileToggle("tun", false);
            if (scenario === "already disabled") {
                assert.equal(await disable(), false);
                assert.equal(model.profileActivation.phase, "unknown");
                assert.equal(model.isTunEnable, true);
                assert.deepEqual(
                    payloads.map((p) => !!p.tun?.enable),
                    [true, false]
                );
            }
            const previous = payloads.length;
            let reads = 0;
            model.clashApi.getConfig = async () => {
                if (++reads > 1) {
                    if (scenario === "one reply") throw Error("lost");
                    if (scenario === "incomplete reply") return { status: 200, data: {} };
                    if (scenario === "unavailable") return { status: 503, data: { tun: { enable: false } } };
                }
                return { status: 200, data: { mode: "rule", tun: { enable: false } } };
            };
            const success = scenario === "never started" || scenario === "already disabled";
            assert.equal(await disable(), success);
            assert.equal(reads, success ? 16 : 2);
            assert.equal(payloads.length, previous + Number(success));
            if (success) assert.equal(!!payloads.at(-1).tun?.enable, false);
            assert.equal(model.isTunEnable, !success);
            assert.equal(model.profileActivation.phase, success ? "applied" : "unknown");
            assert.deepEqual(fs.readFileSync(list), before);
        });
    }
});

test("an uncertain startup never authorizes a different input, script, or automatic TUN retry", async (t) => {
    for (const scenario of [
        "source",
        "selection",
        "account",
        "preferences",
        "core",
        "port",
        "mixin",
        "profile",
        "script",
        "automatic",
        "offline",
        "missing",
        "legacy invalid",
        "incomplete startup",
        "retired"
    ])
        await t.test(scenario, async (t) => {
            const { model, payloads, list, file, events, dialogs, reads, labels } = await startupTunFixture(
                t,
                scenario
            );
            if (scenario === "source") fs.appendFileSync(file, "# new body\n");
            if (["selection", "account", "preferences"].includes(scenario)) {
                const saved = yaml.parse(fs.readFileSync(list, "utf8"));
                if (scenario === "selection") saved.index = 0;
                if (scenario === "account") saved.files[1].url = "https://fixture.test/changed";
                if (scenario === "preferences") saved.files[1].mode = "global";
                fs.writeFileSync(list, yaml.stringify(saved));
            }
            if (scenario === "core") model.coreRunRevision++;
            if (scenario === "port") model.controllerPort++;
            if (scenario === "incomplete startup") model.profileSelectionUnconfirmed = true;
            if (scenario === "retired") model.invalidateProfileRefresh();
            const before = fs.readFileSync(list);
            if (scenario === "automatic") {
                model.changeIsTunEnable({ isTun: false });
                await model.$nextTick();
                await new Promise(setImmediate);
                assert.equal(reads(), 0);
            } else {
                assert.equal(await model.requestProfileToggle("tun", false), false);
                assert.equal(model.isTunEnable, true);
                assert.equal(dialogs.length, 1);
                assert.equal(dialogs[0].includes(labels.profileTunRetry()), scenario === "offline");
                assert.equal(dialogs[0].includes(labels.profileTunReview()), scenario !== "offline");
                if (scenario === "mixin" || scenario === "profile")
                    assert.ok(dialogs[0].includes(labels.profileTunOverride()));
            }
            assert.equal(model.profileActivation.phase, "unknown");
            assert.equal(payloads.length, 1);
            assert.deepEqual(events, scenario === "script" ? ["script"] : []);
            assert.deepEqual(fs.readFileSync(list), before);
        });
});

test("the startup TUN recovery hint belongs to the first unanswered enabling PUT only", async (t) => {
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    const { model, store, payloads } = await startupTunFixture(t, "direct");
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const { server } = profileViews(store, labels);
        const view = mountView(server, { store, provide: homeProvider(model), globals: { settings: model.settings } });
        assert.ok(view.get(".cfw-profile-status").text().includes(labels.profileStartupTunUnknown()));
        store.commit("SET_MATCHED_SSID", { ssid: "fixture" });
        model.changeIsTunEnable({ isTun: false });
        await model.$nextTick();
        const notice = view.get(".cfw-profile-status");
        assert.ok(!notice.text().includes(labels.profileStartupTunUnknown()));
        assert.ok(notice.get("span").text().includes(labels.profileReapplyStartup()));
        assert.equal(notice.get("button").text(), labels.profileReapplyStartup());
        assert.equal(payloads.length, 1);
        store.commit("SET_MATCHED_SSID", { ssid: "" });
        model.changeIsTunEnable({ isTun: true });
        await model.$nextTick();
        assert.ok(notice.text().includes(labels.profileStartupTunUnknown()));
        view.unmount();
    }
    assert.equal(await model.requestProfileToggle("tun", false), true);
    assert.equal(model.profileActivation.startupTunUnconfirmed, undefined);
    model.clashApi.putConfig = async () => {
        throw Error("disconnected");
    };
    await model.refreshProfile();
    assert.equal(model.profileActivation.startupTunUnconfirmed, undefined);
    assert.equal(model.profileActivation.phase, "unknown");
    assert.equal(payloads.length, 2);
});

test("a failed manual choice cannot release an earlier unconfirmed startup write to automatic replay", async (t) => {
    const { mountView } = require("../fixtures/mount-view");
    const { homeProvider } = require("../fixtures/home-workflow");
    for (const fault of ["empty", "rejected", "lost"]) {
        await t.test(fault, async (t) => {
            const { model, store, payloads, list, labels } = await startupTunFixture(t, "direct");
            const before = fs.readFileSync(list);
            fs.writeFileSync(path.join(model.profilesPath, "tap.yaml"), fault === "empty" ? "" : "mode: direct\n");
            const put = model.clashApi.putConfig;
            model.clashApi.putConfig = async (...args) => {
                const reply = await put(...args);
                if (payloads.length === 2 && fault === "lost") throw Error("no reply");
                if (payloads.length === 2 && fault === "rejected") return { status: 400 };
                return reply;
            };
            const choice = await model.refreshProfile({ candidate: candidate(model, "tap.yaml") });
            assert.equal(
                choice.coreState,
                fault === "empty" ? "not-submitted" : fault === "lost" ? "unknown" : "rejected"
            );
            assert.ok(choice.message);
            if (fault === "rejected") assert.match(choice.message, /400/);
            const next = await model.refreshProfile({ network: true });
            assert.equal(next.coreState, "not-submitted");
            assert.equal(model.profileActivation.phase, "unknown");
            assert.equal(model.profileActivation.runningTime, undefined);
            const { server } = profileViews(store, labels);
            const view = mountView(server, {
                store,
                provide: homeProvider(model),
                globals: { settings: model.settings }
            });
            const notice = view.get(".cfw-profile-status");
            assert.ok(notice.text().includes(choice.message));
            assert.equal(notice.text().includes(labels.profileStartupTunUnknown()), fault !== "lost");
            assert.equal(notice.get("button").text(), labels.profileReapplyStartup());
            view.unmount();
            assert.equal(await model.requestProfileToggle("tun", false), fault !== "lost");
            assert.deepEqual(
                payloads.map((entry) => !!entry.tun?.enable),
                fault === "empty" ? [true, false] : fault === "lost" ? [true, true] : [true, true, false]
            );
            assert.deepEqual(fs.readFileSync(list), before);
            assert.equal(model.profileApplyCount, 0);
        });
    }
});

test("an actual startup rejection keeps ordinary TUN switch behavior", async (t) => {
    const { model, payloads, reads } = await startupTunFixture(t, "initial 400");
    assert.equal(await model.requestProfileToggle("tun", false), true);
    assert.equal(model.isTunEnable, false);
    assert.equal(model.profileActivation.phase, "applied");
    assert.equal(reads(), 0);
    assert.deepEqual(
        payloads.map((item) => !!item.tun?.enable),
        [true, false]
    );
});

test("a delayed TUN readiness reply never authorizes closing another session or a changed profile", async (t) => {
    for (const scenario of [
        "slow",
        "sleep",
        "core",
        "body",
        "controller",
        "directory",
        "script",
        "settings",
        "wifi strategy"
    ]) {
        await t.test(scenario, async (t) => {
            const { model, payloads, events, file } = await startupTunFixture(t, "direct");
            const entered = deferred(),
                release = deferred();
            t.after(() => release.resolve());
            model.clashApi.getConfig = async ({ timeout }) => {
                entered.resolve(timeout);
                await release.promise;
                return { status: 200, data: { tun: { enable: payloads.length === 1 } } };
            };
            const disabling = model.requestProfileToggle("tun", false);
            const budget = await Promise.race([entered.promise, disabling]);
            assert.ok(budget >= 2000 && budget <= 3500);
            assert.equal(model.proxyOperation, "tun");
            assert.equal(model.isTunEnable, true);
            if (scenario === "slow") assert.equal((await model.refreshProfile({ network: true })).deferred, true);
            if (scenario === "sleep") model.isAppSuspend = true;
            if (scenario === "core") model.coreRunRevision++;
            if (scenario === "body") fs.appendFileSync(file, "# edited\n");
            if (scenario === "controller") model.controllerPort++;
            if (scenario === "directory") model.profilesPath = path.join(model.profilesPath, "other");
            if (scenario === "settings") model.settings.proxyCore = "clash";
            if (scenario === "wifi strategy") model.settings.ssidStrategyText = "strategy: {}";
            if (scenario === "script") {
                model.isMixinEnable = true;
                model.settings.mixinType = 1;
                model.settings.mixinCode = "fixture";
            }
            release.resolve();
            assert.equal(await disabling, scenario === "slow");
            assert.equal(payloads.length, scenario === "slow" ? 2 : 1);
            assert.equal(model.isTunEnable, scenario !== "slow");
            assert.equal(model.profileApplyCount, 0);
            assert.equal(model.proxyOperation, "");
            assert.ok(!events.includes("script"));
        });
    }
});

test("file bursts straddling startup or wake do not replay a settled application", async (t) => {
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    for (const action of [
        "startup",
        "wake",
        "wake rejected",
        "wake rejected edit",
        "wake rejected burst",
        "wake rejected burst edit",
        "wake rejected burst echo",
        "wake rejected burst echo early",
        "wake rejected burst echo overlapping",
        "wake rejected burst echo edit",
        "wake rejected burst echo manual",
        "wake rejected burst echo unavailable",
        "wake rejected burst save during review",
        "wake rejected burst save after denied",
        "wake rejected editor",
        "wake rejected download",
        "wake partial",
        "wake partial burst",
        "wake partial burst echo",
        "edit",
        "editor",
        "idle save",
        "download",
        "lost",
        "rejected",
        "changed during startup",
        "retired",
        "unreadable",
        "leave during review"
    ])
        await t.test(action, async (t) => {
            const labels = createTranslator(1);
            let mixes = 0;
            const { model, store, dependencies, payloads } = await fixture(t, {
                getLanguage: () => labels,
                runMixin: ({ content }) => {
                    mixes++;
                    return content;
                }
            });
            await store.dispatch("CHANGE_PROFILES_INDEX", { index: 1 });
            let reviewing = false;
            const read = dependencies.readProfileSource;
            dependencies.readProfileSource = async (...args) => {
                if (reviewing && action === "leave during review") {
                    pages.server.beforeRouteLeave.call(view.vm, {}, {}, () => {});
                    throw Error("read after leave");
                }
                if (reviewing && action === "unreadable") throw Error("read failed");
                return read(...args);
            };
            let version = "1".repeat(64);
            let writeVersion = "2".repeat(64);
            let reads = 0;
            let reviews = 0;
            let overlapping;
            const home = homePage({
                getLanguage: () => labels,
                profileFiles: {
                    readProfile: dependencies.readProfileSource,
                    async reviewProfile(folder, time, previous) {
                        reviews++;
                        if (version === previous || writeVersion === previous) return null;
                        reads++;
                        if (reads === 1 && action.includes("burst save")) {
                            if (action.endsWith("during review")) {
                                await dependencies.readProfileSource(folder, time);
                                replace();
                                notify(time);
                                return { unavailable: writeVersion };
                            }
                            throw Error("could not verify this read");
                        }
                        if (action.endsWith("overlapping") && reads === 1) {
                            notify("plain.yaml");
                            overlapping = flush();
                            await new Promise((resolve) => setImmediate(resolve));
                        }
                        if (action.endsWith("unavailable")) return { unavailable: writeVersion };
                        return { source: await dependencies.readProfileSource(folder, time), version, writeVersion };
                    }
                },
                refreshRendererProfile: (vm, { candidate }) => refreshProfile(vm, { ...dependencies, candidate })
            });
            Object.assign(model, {
                controllerPort: 9090,
                coreRunRevision: 1,
                isInitializing: true,
                isMixinEnable: true,
                refreshProfile: home.methods.refreshProfile,
                captureFileReview: home.methods.captureFileReview
            });
            Object.assign(model.settings, { mixinType: 1, mixinCode: "inert fixture" });
            const waking = action.startsWith("wake");
            const rejected = action === "rejected" || action.startsWith("wake rejected");
            const partial = action.startsWith("wake partial");
            let modes = 0;
            if (partial) {
                await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { mode: "rule" } });
                model.switchMode = async () => ++modes !== 2;
            }
            if (waking) {
                assert.equal((await model.refreshProfile({ initializing: true })).success, true);
                model.isInitializing = false;
                await home.watch.isAppSuspend.call(model, true);
            }
            let notify, flush, delay;
            const pages = profileViews(
                store,
                labels,
                {
                    readProfile: dependencies.readProfileSource,
                    modificationTimes: async () => {
                        if (reviewing && action.endsWith("early") && reads === 0) notify("plain.yaml");
                        return {};
                    },
                    watch(_folder, onChange) {
                        notify = onChange;
                        return { close() {} };
                    }
                },
                {
                    lodash: {
                        debounce: (callback, wait) => (filename) => {
                            delay = wait;
                            flush = () => callback(filename);
                        }
                    }
                }
            );
            model.recheckRunningProfile = pages.home.methods.recheckRunningProfile;
            const view = mountView(pages.server, {
                store,
                provide: homeProvider(model),
                globals: { settings: model.settings }
            });
            t.after(() => view.unmount());
            let entered;
            pages.server.beforeRouteEnter({}, {}, (mount) => (entered = mount(view.vm)));
            await entered;
            const file = "plain.yaml";
            const replace = () => fs.writeFileSync(path.join(model.profilesPath, file), "rules: ['MATCH,EXTERNAL']\n");
            const put = model.clashApi.putConfig;
            let phase;
            model.clashApi.putConfig = async (request) => {
                model.clashApi.putConfig = put;
                const response = await put(request);
                phase = model.profileActivation.phase;
                notify(file);
                if (action === "editor" || action === "download") notify(file, () => action === "editor");
                if (action === "changed during startup") replace();
                if (action === "lost") throw Error("lost reply");
                if (rejected) return { status: 400 };
                return response;
            };
            if (waking) await home.watch.isAppSuspend.call(model, false);
            else await model.refreshProfile({ initializing: true });
            model.isInitializing = false;
            assert.equal(phase, "applying");
            assert.equal(delay, 50);
            const uncertain = action === "lost" || action === "changed during startup";
            const settled = uncertain ? "unknown" : rejected ? "failed" : partial ? "partial" : "applied";
            assert.equal(model.profileActivation.phase, settled);
            assert.equal(model.profileApplyCount, 0);
            const before = model.profileActivation;
            if (waking && (rejected || partial)) {
                assert.equal(before.runningTime, file);
                if (partial) assert.ok(before.message.includes(labels.profileModeFailed()));
                else assert.equal(before.message, labels.profileSwitchStatus({ status: 400 }));
            }
            const changed =
                action === "edit" || action === "wake rejected edit" || action === "wake rejected burst edit";
            if (changed || action === "retired") replace();
            if (action === "retired") model.invalidateProfileRefresh();
            // A second notification can straddle the reply inside this same 50ms debounce.
            if (action === "idle save" || action.includes("burst")) notify(file);
            const saved = action === "wake rejected editor";
            if (saved || action === "wake rejected download") notify(file, () => saved);
            reviewing = true;
            await flush();
            if (action.includes("burst save")) {
                assert.equal(model.profileActivation, before);
                assert.equal(payloads.length, 2);
                if (action.endsWith("after denied")) {
                    replace();
                    notify(file);
                }
                version = "6".repeat(64);
                writeVersion = "7".repeat(64);
                await flush();
                assert.deepEqual(
                    payloads.map((p) => p.rules[0]),
                    ["MATCH,REJECT", "MATCH,REJECT", "MATCH,EXTERNAL"]
                );
                assert.equal(mixes, 3);
                assert.equal(model.profileActivation.phase, "applied");
                return;
            }
            const echo = action.includes("echo");
            if (echo) {
                assert.equal(model.profileActivation, before);
                // A notification caused by the source check itself starts a new debounce.
                if (overlapping) await overlapping;
                else {
                    if (!action.endsWith("early")) notify(file);
                    await flush();
                }
            }
            const expected = Array(waking ? 2 : 1).fill("MATCH,REJECT");
            if (changed) expected.push("MATCH,EXTERNAL");
            if (action === "editor" || action === "idle save" || saved) expected.push("MATCH,REJECT");
            assert.deepEqual(
                payloads.map((p) => p.rules[0]),
                expected
            );
            assert.equal(mixes, expected.length);
            assert.equal(
                model.profileActivation.phase,
                action === "unreadable" ? "unknown" : changed || saved ? "applied" : settled
            );
            if (waking && !changed && !saved) assert.equal(model.profileActivation, before);
            if (partial) assert.equal(modes, 2);
            if (action === "unreadable") assert.equal(model.profileActivation.message, labels.profileReadFailed());
            if (echo) {
                assert.equal(reviews, 2);
                assert.equal(reads, 1);
                if (action.endsWith("manual") || action.endsWith("unavailable")) {
                    await view.vm.switchProfile(1);
                    assert.equal(model.profileActivation.phase, "applied");
                    assert.equal(payloads.length, expected.length + 1);
                    assert.equal(mixes, expected.length + 1);
                    return;
                }
                // Attribute-only changes require a new body check. A real
                // edit can preserve the same file identity and write time.
                version = "3".repeat(64);
                if (action.endsWith("edit")) replace();
                notify(file);
                await flush();
                assert.equal(reads, 2);
                if (action.endsWith("edit")) {
                    assert.equal(payloads.length, expected.length + 1);
                    assert.equal(payloads.at(-1).rules[0], "MATCH,EXTERNAL");
                    return;
                }
                assert.equal(payloads.length, expected.length);
                assert.equal(model.profileActivation, before);
            }
            if (action === "startup" || waking) {
                // A later same-content save while idle is still a reload request.
                version = "4".repeat(64);
                writeVersion = "5".repeat(64);
                notify(file);
                await flush();
                assert.equal(payloads.length, expected.length + 1);
                assert.equal(mixes, expected.length + 1);
            }
        });
});

async function savedProfileRetryFixture(t, replies, options = {}) {
    const h = await fixture(t);
    const { model: vm, dependencies, events, store } = h;
    const repository = createProfilesRepository({ fs, path, yaml });
    const labels = createTranslator(1);
    const requests = [],
        delays = [],
        phases = [];
    const home = homePage({
        getLanguage: () => labels,
        profileFiles: { readProfile: dependencies.readProfileSource, loadAsync: (dir) => repository.loadAsync(dir) },
        async sleep(ms) {
            delays.push(ms);
            phases.push(vm.profileActivation.phase);
            await options.wait?.(vm, delays.length);
        },
        verifySavedMixin: async (code) => code === "authorized fixture" && !options.revoke,
        runMixin({ content }) {
            events.push("script");
            return { ...content, "allow-lan": false };
        },
        profileNetworkEffects: { hasTap: () => false, renewDhcp: () => true },
        refreshRendererProfile: (view, input) =>
            refreshProfile(view, { ...dependencies, ...input, onProfileApplied: () => events.push("applied") }),
        invalidateRendererProfile: invalidateProfileRefresh
    });
    await store.dispatch("CHANGE_PROFILES_INDEX", { index: 1 });
    await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { mode: "rule" } });
    Object.assign(vm, {
        controllerPort: 9090,
        coreRunRevision: 1,
        refreshProfile: home.methods.refreshProfile,
        isTunEnable: !!options.tun,
        tunSettings: { isAutoDetectInterface: true, dnsHijacks: [] },
        isMixinEnable: !!options.script,
        switchMode(mode) {
            events.push(mode);
            return !options.partial;
        },
        checkMixedPortConflict() {},
        setIsLaunching() {}
    });
    if (options.script) Object.assign(vm.settings, { mixinType: 1, mixinCode: "authorized fixture" });
    vm.clashApi.putConfig = async ({ payload }) => {
        requests.push(payload);
        const status = replies.shift();
        if (typeof status === "string") throw Object.assign(Error("private failure"), { code: status });
        await options.beforeReply?.(vm);
        return { status };
    };
    return { ...h, vm, home, labels, requests, delays, phases };
}

test("saved profile retries use the same prepared body and settle only after actual confirmation", async (t) => {
    for (const scenario of ["wake", "startup", "third", "exhausted", "later rejection", "initial rejection", "partial"])
        await t.test(scenario, async (t) => {
            const replies = {
                wake: ["ECONNRESET", 204],
                startup: ["EPIPE", 204],
                third: ["EPIPE", "ECONNREFUSED", "ECONNRESET", 204],
                exhausted: ["ECONNRESET", "EPIPE", "EPIPE", "ECONNRESET"],
                "later rejection": ["ECONNRESET", 400, 400, 400],
                "initial rejection": [400],
                partial: ["EPIPE", 204]
            }[scenario];
            const count = replies.length;
            const h = await savedProfileRetryFixture(t, replies, {
                tun: scenario === "wake",
                script: scenario === "third",
                partial: scenario === "partial"
            });
            const { vm, home, labels, requests, delays, phases, events } = h;
            const list = path.join(vm.profilesPath, "list.yml");
            const before = fs.readFileSync(list, "utf8");
            const activate = async () => {
                if (scenario === "startup") {
                    vm.isInitializing = true;
                    return vm.refreshProfile({ initializing: true });
                }
                if (scenario === "wake") {
                    await home.watch.isAppSuspend.call(vm, true);
                    return home.watch.isAppSuspend.call(vm, false);
                }
                return vm.refreshProfile({ network: true });
            };
            const result = await activate();
            assert.equal(requests.length, count);
            assert.equal(new Set(requests).size, 1);
            assert.deepEqual(delays, [1000, 2000, 4000].slice(0, count - 1));
            assert.deepEqual(phases, Array(count - 1).fill("applying"));
            assert.equal(events.filter((e) => e === "script").length, Number(scenario === "third"));
            assert.equal(vm.profileApplyCount, 0);
            assert.equal(fs.readFileSync(list, "utf8"), before);
            assert.equal(savedProfile(vm), "plain.yaml");
            const accepted = ["wake", "startup", "third", "partial"].includes(scenario);
            assert.equal(events.filter((e) => e === "rule").length, Number(accepted));
            assert.equal(events.filter((e) => e === "applied").length, Number(accepted && scenario !== "partial"));
            if (scenario === "initial rejection") {
                assert.equal(result.coreState, "rejected");
                assert.equal(vm.profileActivation.message, labels.profileSwitchStatus({ status: 400 }));
            } else if (scenario === "partial") {
                assert.equal(vm.profileActivation.phase, "partial");
                assert.ok(vm.profileActivation.message.includes(labels.profileModeFailed()));
            } else if (accepted) {
                assert.equal(result.success, true);
                assert.equal(vm.profileActivation.phase, "applied");
                assert.equal(vm.profileActivation.runningTime, "plain.yaml");
                if (scenario === "wake") assert.equal(yaml.parse(requests[0]).tun.enable, true);
            } else {
                assert.equal(result.coreState, "unknown");
                assert.equal(vm.profileActivation.phase, "unknown");
                assert.ok(vm.profileActivation.message.includes(labels.profileCoreUnknown()));
                if (scenario === "later rejection")
                    assert.ok(vm.profileActivation.message.includes(labels.profileSwitchStatus({ status: 400 })));
                await home.watch.clashStatus.call(vm, "disconnected");
                await home.watch.clashStatus.call(vm, "connected");
                assert.equal(requests.length, 4);
                replies.push(204);
                assert.equal(await h.page.handleProfileClick(1), true);
                assert.equal(requests.length, 5);
                assert.equal(vm.profileActivation.phase, "applied");
            }
        });
});

test("saved profile retries remember a transport timeout only until this apply finishes", async (t) => {
    const replies = ["ECONNRESET", "ECONNABORTED", "EPIPE", "ECONNRESET"];
    const h = await savedProfileRetryFixture(t, replies, { tun: true, script: true });
    const result = await h.vm.refreshProfile({ network: true });
    assert.deepEqual(h.delays, [1000, 2000, 8000]);
    assert.equal(h.requests.length, 4);
    assert.equal(new Set(h.requests).size, 1);
    assert.equal(h.events.filter((event) => event === "script").length, 1);
    assert.equal(result.coreState, "unknown");
    assert.equal(h.vm.profileActivation.phase, "unknown");

    // A new explicit Apply has its own budget. HTTP statuses are not transport timeouts.
    replies.push("EPIPE", 408, 504, 204);
    assert.equal(await h.page.handleProfileClick(1), true);
    assert.deepEqual(h.delays, [1000, 2000, 8000, 1000, 2000, 4000]);
    assert.equal(h.requests.length, 8);
    assert.equal(h.events.filter((event) => event === "script").length, 2);
    assert.equal(h.vm.profileActivation.phase, "applied");
    assert.equal(h.vm.profileApplyCount, 0);
});

test("saved profile retries can recover when only the second retry times out", async (t) => {
    const h = await savedProfileRetryFixture(t, ["EPIPE", "ECONNRESET", "ETIMEDOUT", 204]);
    assert.equal((await h.vm.refreshProfile({ network: true })).success, true);
    assert.deepEqual(h.delays, [1000, 2000, 8000]);
    assert.equal(h.requests.length, 4);
    assert.equal(h.vm.profileActivation.phase, "applied");
});

test("saved profile retries recheck ownership after a longer wait caused by the initial timeout", async (t) => {
    const h = await savedProfileRetryFixture(t, ["ETIMEDOUT", "EPIPE", "ECONNRESET", 204], {
        wait(vm, attempt) {
            if (attempt === 3) vm.coreRunRevision++;
        }
    });
    await h.vm.refreshProfile({ network: true });
    assert.deepEqual(h.delays, [1000, 2000, 8000]);
    assert.equal(h.requests.length, 3);
    assert.equal(h.vm.profileApplyCount, 0);
    assert.deepEqual(h.events, []);
});

test("saved profile retries stop when the verified input or owner changes", async (t) => {
    for (const change of [
        "file",
        "list",
        "uncertain",
        "directory",
        "controller",
        "core",
        "switch",
        "suspend",
        "script",
        "quit"
    ])
        await t.test(change, async (t) => {
            const h = await savedProfileRetryFixture(t, ["EPIPE", 204], {
                script: change === "script",
                revoke: change === "script",
                wait(vm) {
                    if (change === "file") fs.appendFileSync(path.join(vm.profilesPath, "plain.yaml"), "# edit\n");
                    if (change === "list")
                        fs.writeFileSync(
                            path.join(vm.profilesPath, "list.yml"),
                            "index: 0\nfiles:\n - time: tap.yaml\n"
                        );
                    if (change === "directory") vm.profilesPath += ".retired";
                    if (change === "uncertain") vm.profileSelectionUnconfirmed = true;
                    if (change === "controller") vm.controllerPort++;
                    if (change === "core") vm.coreRunRevision++;
                    if (change === "switch") vm.isTunEnable = true;
                    if (change === "suspend") vm.isAppSuspend = true;
                    if (change === "quit") vm.stopping = true;
                }
            });
            await h.vm.refreshProfile({ network: true });
            assert.deepEqual(h.delays, [1000]);
            assert.equal(h.requests.length, 1);
            assert.equal(h.vm.profileApplyCount, 0);
            assert.deepEqual(h.events, change === "script" ? ["script"] : []);
        });
});

test("saved profile retries recheck the source after acknowledgement and keep save failures separate", async (t) => {
    for (const action of ["edited", "save failed"])
        await t.test(action, async (t) => {
            const h = await savedProfileRetryFixture(t, ["EPIPE", 204], {
                beforeReply(vm) {
                    if (action === "edited") fs.appendFileSync(path.join(vm.profilesPath, "plain.yaml"), "# edit\n");
                }
            });
            let saves = 0;
            h.vm.changeProfileIndex = async () => {
                saves++;
                throw Object.assign(Error("denied"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
            };
            assert.equal(await h.page.handleProfileClick(1), false);
            assert.equal(h.requests.length, 2);
            assert.equal(h.vm.profileApplyCount, 0);
            const edited = action === "edited";
            assert.equal(saves, edited ? 0 : 1);
            assert.equal(h.vm.profileActivation.phase, edited ? "unknown" : "unsaved");
            assert.equal(h.events.includes("rule"), !edited);
            assert.equal(
                h.vm.profileActivation.message,
                edited ? h.labels.profileFileChanged() : h.labels.profileSelectionUnsaved()
            );
        });
});

test("saved profile retries belong to Home during a second wake and Profiles visits", async (t) => {
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    const started = deferred(),
        resume = deferred();
    const h = await savedProfileRetryFixture(t, [204, "ECONNRESET", "EPIPE", "EPIPE", 400, 204], {
        tun: true,
        wait(_vm, attempt) {
            if (attempt !== 1) return;
            started.resolve();
            return resume.promise;
        }
    });
    const { vm, home, store, labels, requests, delays, dialogs } = h;
    const power = (suspend) => {
        vm.isAppSuspend = suspend;
        return home.watch.isAppSuspend.call(vm, suspend);
    };
    const mount = () => {
        const { server } = profileViews(store, labels);
        return mountView(server, { store, provide: homeProvider(vm), globals: { settings: vm.settings } });
    };
    assert.equal((await vm.refreshProfile()).success, true);
    await power(true);
    const waking = power(false);
    await Promise.race([started.promise, waking]);
    assert.deepEqual(delays, [1000]);
    assert.equal(vm.profileActivation.phase, "applying");
    const firstVisit = mount();
    assert.ok(!firstVisit.text().includes(labels.profileCoreUnknown()));
    firstVisit.unmount();
    await power(true);
    const secondWake = power(false);
    const nextVisit = mount();
    assert.ok(!nextVisit.text().includes(labels.profileCoreUnknown()));
    nextVisit.unmount();
    assert.equal(requests.length, 2);
    resume.resolve();
    await Promise.all([waking, secondWake]);
    assert.equal(requests.length, 5);
    assert.deepEqual(delays, [1000, 2000, 4000]);
    assert.equal(new Set(requests).size, 1);
    assert.deepEqual(dialogs, []);
    const rejected = mount();
    const notice = rejected.get(".cfw-profile-status");
    assert.ok(notice.text().includes(labels.profileSwitchStatus({ status: 400 })));
    assert.ok(notice.text().includes(labels.profileCoreUnknown()));
    assert.equal(notice.get("button").text(), labels.profileReapplyStartup());
    rejected.unmount();
    assert.equal(await h.page.handleProfileClick(1), true);
    assert.equal(requests.length, 6);
    await store.dispatch("LOAD_PROFILES");
    assert.equal(savedProfile(vm), "plain.yaml");
    const confirmed = mount();
    assert.ok(!confirmed.text().includes(labels.profileCoreUnknown()));
    assert.equal(confirmed.findAll(".item-cur").length, 1);
    confirmed.unmount();
});

test("saved profile retries require the same persisted selection and an uncancelled request", async (t) => {
    for (const action of ["other profile", "cancelled", "same profile"])
        await t.test(action, async (t) => {
            const h = await savedProfileRetryFixture(t, [action === "cancelled" ? "ERR_CANCELED" : "EPIPE", 204]);
            const saves = [];
            const save = h.vm.changeProfileIndex;
            h.vm.changeProfileIndex = (args) => {
                saves.push(args.time);
                return save(args);
            };
            const same = action === "same profile";
            assert.equal(await h.page.handleProfileClick(action === "other profile" ? 0 : 1), same);
            assert.equal(h.requests.length, same ? 2 : 1);
            assert.deepEqual(saves, same ? ["plain.yaml"] : []);
            assert.equal(savedProfile(h.vm), "plain.yaml");
            assert.equal(h.vm.profileActivation.phase, same ? "applied" : "unknown");
        });
});

test("saved profile retries stop at an explicit authorization denial without forgetting the lost write", async (t) => {
    for (const status of [401, 403]) {
        const h = await savedProfileRetryFixture(t, ["ECONNRESET", status, 204]);
        const result = await h.vm.refreshProfile({ network: true });
        assert.equal(result.coreState, "unknown");
        assert.deepEqual(h.delays, [1000]);
        assert.equal(h.requests.length, 2);
        assert.ok(h.vm.profileActivation.message.includes(h.labels.profileSwitchStatus({ status })));
    }
});

async function wakeFixture(t, options = {}) {
    const labels = createTranslator(1);
    const h = await fixture(t, { getLanguage: () => labels });
    const home = homePage({
        getLanguage: () => labels,
        refreshRendererProfile: (vm, { candidate, onUnconfirmedPut }) =>
            refreshProfile(vm, { ...h.dependencies, candidate, onUnconfirmedPut }),
        invalidateRendererProfile: invalidateProfileRefresh,
        ...options
    });
    const vm = h.model;
    Object.assign(vm, {
        controllerPort: 9090,
        coreRunRevision: 1,
        refreshProfile: home.methods.refreshProfile,
        setClashStatus({ status }) {
            this.clashStatus = status;
        },
        setIsLaunching() {},
        checkMixedPortConflict: async () => {}
    });
    assert.equal(await h.page.switchProfile(1), true);
    const power = (suspended) => {
        vm.isAppSuspend = suspended;
        return home.watch.isAppSuspend.call(vm, suspended);
    };
    const connection = (status) => {
        vm.clashStatus = status;
        return home.watch.clashStatus.call(vm, status);
    };
    await power(true);
    return { ...h, vm, home, power, connection, labels };
}

test("suspended Profiles leaves file changes to the next wake or reconnect", async (t) => {
    const { nextTick } = require("vue");
    const { homeProvider } = require("../fixtures/home-workflow");
    const { mountView } = require("../fixtures/mount-view");
    for (const action of ["touch", "edit", "unsaved reconnect", "lost"])
        await t.test(action, async (t) => {
            const { vm, power, connection, page, store, labels, payloads, dependencies, events } = await wakeFixture(t);
            await power(false);
            const unsaved = action === "unsaved reconnect";
            if (unsaved) {
                vm.changeProfileIndex = async () => {
                    throw Object.assign(Error("denied"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
                };
                assert.equal(await page.handleProfileClick(0), false);
                assert.equal(vm.profileActivation.phase, "unsaved");
            }
            const time = unsaved ? "tap.yaml" : "plain.yaml";
            const watchers = [];
            const { server, home } = profileViews(
                store,
                labels,
                {
                    readProfile: dependencies.readProfileSource,
                    modificationTimes: async () => ({}),
                    watch(_folder, changed) {
                        const watch = {
                            changed,
                            closed: false,
                            close() {
                                this.closed = true;
                            }
                        };
                        watchers.push(watch);
                        return watch;
                    }
                },
                { lodash: { debounce: (callback) => callback } }
            );
            vm.recheckRunningProfile = home.methods.recheckRunningProfile;
            const view = mountView(server, { store, provide: homeProvider(vm), globals: { settings: vm.settings } });
            t.after(() => view.unmount());
            let entered;
            server.beforeRouteEnter({}, {}, (mount) => (entered = mount(view.vm)));
            await entered;
            const suspend = async (isSuspend) => {
                store.commit("SET_IS_APP_SUSPEND", { isSuspend });
                await nextTick();
                return power(isSuspend);
            };
            const count = payloads.length;
            const before = events.slice();
            const original = vm.profileActivation;
            const put = vm.clashApi.putConfig;
            if (action === "lost")
                vm.clashApi.putConfig = async (request) => {
                    await put(request);
                    throw Error("lost reply");
                };
            await suspend(true);
            if (unsaved) await connection("disconnected");
            if (action === "edit" || unsaved)
                fs.writeFileSync(path.join(vm.profilesPath, time), "rules: ['MATCH,EXTERNAL']\n");
            // The previous native watcher can still deliver a queued callback after suspension.
            await watchers[0].changed(time);
            assert.equal(payloads.length, count);
            assert.deepEqual(events, before);
            assert.equal(vm.profileActivation, original);
            assert.equal(watchers[0].closed, true);
            const dispatched = deferred(),
                release = deferred();
            if (action === "edit")
                vm.clashApi.putConfig = async (request) => {
                    const result = await put(request);
                    dispatched.resolve();
                    await release.promise;
                    return result;
                };
            const waking = suspend(false);
            if (action === "edit") {
                await Promise.race([dispatched.promise, waking]);
                assert.equal(payloads.length, count + 1);
                assert.deepEqual(payloads.at(-1).rules, ["MATCH,EXTERNAL"]);
                fs.writeFileSync(path.join(vm.profilesPath, time), "rules: ['MATCH,DURING']\n");
                const changed = watchers[1].changed(time);
                await new Promise(setImmediate);
                release.resolve();
                await changed;
            }
            await waking;
            if (unsaved) {
                assert.equal(payloads.length, count);
                await connection("connected");
            }
            await watchers[0].changed(time);
            assert.equal(payloads.length, count + 1 + Number(action === "edit"));
            assert.deepEqual(payloads.at(-1).rules, [
                action === "edit" ? "MATCH,DURING" : unsaved ? "MATCH,EXTERNAL" : "MATCH,REJECT"
            ]);
            assert.equal(vm.profileApplyCount, 0);
            assert.equal(savedProfile(vm), "plain.yaml");
            if (action === "lost") {
                assert.equal(vm.profileActivation.phase, "unknown");
                vm.clashApi.putConfig = put;
                await connection("disconnected");
                await connection("connected");
                assert.equal(payloads.length, count + 1);
                assert.equal(await view.vm.handleProfileClick(1), true);
                assert.equal(payloads.length, count + 2);
            }
            assert.equal(vm.profileActivation.runningTime, time);
            assert.equal(vm.profileActivation.phase, unsaved ? "unsaved" : "applied");
            assert.equal(watchers.length, 2);
            if (action === "touch") {
                // Once awake, an ordinary same-content save still requests a reload.
                await watchers[1].changed(time);
                assert.equal(payloads.length, count + 2);
            }
            fs.writeFileSync(path.join(vm.profilesPath, time), "rules: ['MATCH,SECOND']\n");
            await watchers[1].changed(time);
            assert.deepEqual(payloads.at(-1).rules, ["MATCH,SECOND"]);
            server.beforeRouteLeave.call(view.vm, {}, {}, () => {});
            assert.equal(watchers[1].closed, true);
        });
});

test("unconfirmed configuration diagnostics classify a single PUT without forwarding transport data", async (t) => {
    for (const [code, category] of [
        ["ECONNRESET", "connection interrupted"],
        ["EPIPE", "connection interrupted"],
        ["ECONNREFUSED", "connection refused"],
        ["ETIMEDOUT", "timeout"],
        ["ECONNABORTED", "timeout"],
        ["ERR_CANCELED", "canceled"],
        ["missing response", "invalid response"],
        ["untrusted-code", ""]
    ]) {
        const warnings = [];
        const { vm, power, labels } = await wakeFixture(t, {
            logger: { info() {}, warn: (...args) => warnings.push(args) }
        });
        const timeouts = [];
        vm.clashApi.putConfig = async (_request, options) => {
            timeouts.push(options.timeout);
            if (code === "missing response") return {};
            throw Object.assign(Error("untrusted transport details"), { code, request: { data: "not printable" } });
        };
        await power(false);
        assert.deepEqual(timeouts, [60000]);
        assert.equal(vm.profileActivation.phase, "unknown");
        assert.ok(vm.profileActivation.message.includes(labels.profileCoreUnknown()));
        assert.deepEqual(warnings, [[`Profile apply: Core PUT unconfirmed${category ? " - " + category : ""}`]]);
    }
});

test("a file notification during a wake waits for the dispatched PUT and checks the actual input", async (t) => {
    for (const event of ["touch", "edited", "unreadable", "rejected", "lost", "lost after edit", "restoring"])
        await t.test(event, async (t) => {
            const warnings = [];
            const { vm, power, payloads, page, labels, dialogs, store, dependencies } = await wakeFixture(t, {
                logger: {
                    info() {},
                    warn(...args) {
                        warnings.push(args);
                        if (event === "lost after edit") throw Error("diagnostic unavailable");
                    }
                }
            });
            const filename = path.join(vm.profilesPath, "plain.yaml");
            const entered = deferred(),
                release = deferred();
            const put = vm.clashApi.putConfig,
                read = dependencies.readProfileSource;
            const modes = [];
            let reads = 0;
            dependencies.readProfileSource = async (...args) => {
                reads++;
                if (event === "unreadable" && reads > 1) throw Error("private path");
                return read(...args);
            };
            await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { mode: "rule" } });
            vm.switchMode = async (mode) => {
                modes.push(mode);
                if (event === "restoring") {
                    entered.resolve();
                    await release.promise;
                }
                return true;
            };
            vm.clashApi.putConfig = async (...args) => {
                const response = await put(...args);
                if (payloads.length !== 2 || event === "restoring") return response;
                entered.resolve();
                await release.promise;
                if (event.startsWith("lost")) throw Error("private transport error");
                return event === "rejected" ? { status: 400 } : response;
            };
            const waking = power(false);
            await entered.promise;
            if (event === "edited" || event === "lost after edit")
                fs.writeFileSync(filename, "rules: ['MATCH,DIRECT']\n");
            else {
                const { atime, mtime } = fs.statSync(filename);
                fs.utimesSync(filename, atime, mtime);
            }
            // The file monitor reapplies the running entry without selecting it for startup.
            const observing = page.switchProfile(1, true);
            await new Promise(setImmediate);
            release.resolve();
            const [first] = await Promise.all([waking, observing]);
            assert.equal(first.superseded, undefined);
            assert.equal(payloads.length, event === "edited" ? 3 : 2);
            assert.equal(vm.profileApplyCount, 0);
            assert.equal(savedProfile(vm), "plain.yaml");
            assert.deepEqual(dialogs, []);
            assert.deepEqual(warnings, [
                ...(event.startsWith("lost") ? [["Profile apply: Core PUT unconfirmed"]] : []),
                ...(event.startsWith("lost") || event === "unreadable"
                    ? [["Profile review: file event deferred with unknown state"]]
                    : [])
            ]);
            if (event.startsWith("lost")) {
                assert.equal(vm.profileActivation.phase, "unknown");
                assert.ok(vm.profileActivation.message.includes(labels.profileCoreUnknown()));
                assert.deepEqual(modes, []);
                assert.equal(await page.handleProfileClick(1), true);
                assert.equal(payloads.length, 3);
                assert.equal(vm.profileActivation.phase, "applied");
                assert.equal(vm.profileApplyCount, 0);
                assert.deepEqual(modes, ["rule"]);
            } else if (event === "rejected") {
                assert.equal(vm.profileActivation.phase, "failed");
                assert.equal(vm.profileActivation.message, labels.profileSwitchStatus({ status: 400 }));
                assert.deepEqual(modes, []);
            } else if (event === "unreadable") {
                assert.equal(vm.profileActivation.phase, "unknown");
                assert.equal(vm.profileActivation.message, labels.profileReadFailed());
            } else {
                assert.ok(reads >= 2);
                assert.equal(vm.profileActivation.phase, "applied");
                assert.deepEqual(modes, event === "edited" ? ["rule", "rule"] : ["rule"]);
                assert.deepEqual(payloads.at(-1).rules, [event === "edited" ? "MATCH,DIRECT" : "MATCH,REJECT"]);
            }
        });
});

test("a subscription completing during wake can claim only its own verified body", async (t) => {
    const { profileSourceDigest } = require("../../main/src/shared/core/storage/profile-source-digest");
    for (const event of ["same", "new", "replaced", "wrong receipt", "lost", "different account", "new core"])
        await t.test(event, async (t) => {
            const { vm, power, payloads, page, labels, dialogs, store } = await wakeFixture(t);
            const file = path.join(vm.profilesPath, "plain.yaml");
            const original = fs.readFileSync(file, "utf8");
            const update = "rules: ['MATCH,DIRECT']\n";
            const receipt = await profileSourceDigest(event === "same" ? original : update);
            const entered = deferred(),
                release = deferred();
            const put = vm.clashApi.putConfig;
            vm.clashApi.putConfig = async (...args) => {
                const response = await put(...args);
                if (payloads.length === 2) {
                    entered.resolve();
                    await release.promise;
                    if (event === "lost") throw Error("lost reply");
                }
                return response;
            };
            const waking = power(false);
            await entered.promise;
            if (event !== "same" && event !== "wrong receipt") fs.writeFileSync(file, update);
            const download = page.switchProfile(1, true, (digest) => receipt === digest);
            await new Promise(setImmediate);
            if (event === "replaced") fs.writeFileSync(file, "rules: []\n");
            if (event === "different account")
                await store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { headers: "X-Fixture: changed" } });
            if (event === "new core") {
                vm.coreRunRevision++;
                vm.profileActivation = null;
            }
            release.resolve();
            const [first, applied] = await Promise.all([waking, download]);
            assert.equal(applied, event === "same" || event === "new");
            assert.equal(vm.profileApplyCount, 0);
            assert.equal(savedProfile(vm), "plain.yaml");
            assert.deepEqual(dialogs, []);
            assert.equal(payloads.length, event === "new" ? 3 : 2);
            if (event === "new core") assert.equal(vm.profileActivation, null);
            else if (event === "lost") {
                assert.equal(vm.profileActivation.phase, "unknown");
                assert.ok(vm.profileActivation.message.includes(labels.profileCoreUnknown()));
            } else if (applied || event === "wrong receipt") {
                assert.equal(first.success, true);
                assert.equal(vm.profileActivation.phase, "applied");
                assert.deepEqual(payloads.at(-1).rules, [event === "new" ? "MATCH,DIRECT" : "MATCH,REJECT"]);
            } else assert.equal(vm.profileActivation.phase, "unknown");
        });
});

test("network events join the in-flight refresh unless its inputs really changed", async (t) => {
    for (const event of ["online", "reconnect", "resume", "interface", "source", "lost", "retired"])
        await t.test(event, async (t) => {
            const { vm, home, power, connection, payloads, labels, dialogs } = await wakeFixture(t);
            const entered = deferred(),
                release = deferred();
            const put = vm.clashApi.putConfig;
            const interfaces = [],
                settled = [];
            vm.finalInterfaceName = "first";
            vm.clashApi.putConfig = async (...args) => {
                interfaces.push(vm.finalInterfaceName);
                const response = await put(...args);
                if (interfaces.length === 1) {
                    entered.resolve();
                    await release.promise;
                    if (event === "lost") throw Error("lost reply");
                }
                return response;
            };
            vm.checkMixedPortConflict = async () => settled.push("port");
            const waking = power(false);
            await entered.promise;
            if (event === "interface" || event === "lost") vm.finalInterfaceName = "second";
            if (event === "source")
                fs.writeFileSync(path.join(vm.profilesPath, "plain.yaml"), "rules: ['MATCH,DIRECT']\n");
            let next;
            if (event === "reconnect") {
                await connection("disconnected");
                next = connection("connected");
            } else if (event === "resume") {
                await power(true);
                next = power(false);
            } else if (event === "online") {
                vm.detectInterfaceName = async () => {};
                home.mounted.call(vm);
                t.after(() => home.beforeUnmount.call(vm));
                const refresh = vm.refreshProfile,
                    online = deferred();
                vm.refreshProfile = (options) => {
                    const pending = refresh.call(vm, options);
                    online.resolve(pending);
                    return pending;
                };
                window.dispatchEvent(new window.Event("online"));
                next = online.promise;
            } else next = home.watch.finalInterfaceName.call(vm);
            await new Promise(setImmediate);
            if (event === "retired") {
                vm.coreRunRevision++;
                vm.profileActivation = null;
            }
            release.resolve();
            const [first] = await Promise.all([waking, next]);
            assert.equal(vm.profileApplyCount, 0);
            assert.deepEqual(dialogs, []);
            assert.deepEqual(settled, event === "reconnect" ? ["port"] : []);
            if (event === "retired") {
                assert.equal(vm.profileActivation, null);
                assert.deepEqual(interfaces, ["first"]);
                return;
            }
            assert.equal(first.superseded, event === "source" || event === "interface" ? true : undefined);
            if (event === "lost") {
                assert.equal(vm.profileActivation.phase, "unknown");
                assert.ok(vm.profileActivation.message.includes(labels.profileCoreUnknown()));
            } else assert.equal(vm.profileActivation.phase, "applied");
            const names =
                event === "interface" ? ["first", "second"] : event === "source" ? ["first", "first"] : ["first"];
            assert.deepEqual(interfaces, names);
            assert.deepEqual(payloads.at(-1).rules, [event === "source" ? "MATCH,DIRECT" : "MATCH,REJECT"]);
        });
});

test("wake waits for a fresh controller response before reapplying a connected profile", async (t) => {
    const { vm, payloads, power } = await wakeFixture(t);
    const calls = [];
    let available = false;
    vm.createClashCoreRuntime = () => ({
        async getStatus() {
            const connected = available;
            calls.push(connected ? "ready" : "offline");
            available = true;
            return { connected };
        }
    });
    const put = vm.clashApi.putConfig;
    vm.clashApi.putConfig = async (request) => {
        calls.push("put");
        if (!available) throw Error("offline");
        return put(request);
    };
    await power(false);
    assert.deepEqual(calls, ["offline", "ready", "put"]);
    assert.equal(vm.profileActivation.phase, "applied");
    assert.equal(vm.profileActivation.runningTime, "plain.yaml");
    assert.equal(payloads.length, 2);
    assert.equal(vm.profileApplyCount, 0);
});

test("wake and reconnect give one owner the refresh despite simultaneous network events", async (t) => {
    for (const disconnected of [false, true])
        await t.test(disconnected ? "disconnected before wake" : "disconnect during probe", async (t) => {
            const { vm, home, payloads, power, connection } = await wakeFixture(t);
            const status = deferred();
            let probes = 0,
                online = 0;
            vm.createClashCoreRuntime = () => ({
                getStatus: () => {
                    probes++;
                    return status.promise;
                }
            });
            vm.detectInterfaceName = async () => online++;
            home.mounted.call(vm);
            t.after(() => home.beforeUnmount.call(vm));
            if (disconnected) await connection("disconnected");
            const waking = power(false);
            window.dispatchEvent(new window.Event("online"));
            await home.watch.finalInterfaceName.call(vm);
            assert.equal(online, 1);
            assert.equal(probes, disconnected ? 0 : 1);
            assert.equal(vm.profileApplyCount, 0);
            if (!disconnected) await connection("disconnected");
            await connection("connected");
            status.resolve({ connected: true });
            await waking;
            assert.equal(payloads.length, 2);
            assert.equal(vm.profileActivation.phase, "applied");
        });
});

test("wake drops stale probe results after a newer operation or session change", async (t) => {
    for (const change of ["selection", "controller", "core", "directory", "suspend", "unmount"])
        await t.test(change, async (t) => {
            const { vm, home, payloads, page, power } = await wakeFixture(t);
            const status = deferred();
            vm.createClashCoreRuntime = () => ({ getStatus: () => status.promise });
            const waking = power(false);
            if (change === "selection") assert.equal(await page.switchProfile(0), true);
            if (change === "controller") vm.controllerPort++;
            if (change === "core") vm.coreRunRevision++;
            if (change === "directory") vm.profilesPath += "-other";
            if (change === "suspend") await power(true);
            if (change === "unmount") home.beforeUnmount.call(vm);
            const before = vm.profileActivation;
            status.resolve({ connected: true, mixedPort: 0 });
            await waking;
            assert.equal(payloads.length, change === "selection" ? 2 : 1);
            assert.equal(vm.profileActivation, before);
            assert.equal(vm.clashMixedPort, undefined);
            assert.equal(vm.profileApplyCount, 0);
        });
});

test("wake still reports a lost PUT reply and reconnect does not replay it", async (t) => {
    const { vm, page, payloads, power, connection, labels } = await wakeFixture(t);
    vm.createClashCoreRuntime = () => ({ getStatus: async () => ({ connected: true }) });
    const put = vm.clashApi.putConfig;
    vm.clashApi.putConfig = async (request) => {
        await put(request);
        throw Error("lost reply");
    };
    await power(false);
    assert.equal(vm.profileActivation.phase, "unknown");
    assert.equal(vm.profileActivation.message, labels.profileCoreUnknown());
    assert.equal(vm.profileApplyCount, 0);
    vm.clashApi.putConfig = put;
    await connection("disconnected");
    await connection("connected");
    assert.equal(vm.profileActivation.phase, "unknown");
    assert.equal(payloads.length, 2);
    assert.equal(await page.switchProfile(1), true);
    assert.equal(vm.profileActivation.phase, "applied");
    assert.equal(payloads.length, 3);
});

test("background refreshes do not replace a running unsaved profile with the startup index", async (t) => {
    for (const event of ["resume", "interface", "connection", "online", "unknown"])
        await t.test(event, async () => {
            const h = await fixture(t),
                home = homePage({
                    refreshRendererProfile: (vm, options) =>
                        refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                    invalidateRendererProfile: invalidateProfileRefresh
                });
            Object.assign(h.model, {
                refreshProfile: home.methods.refreshProfile,
                invalidateProfileRefresh: home.methods.invalidateProfileRefresh,
                setIsLaunching() {},
                checkMixedPortConflict: async () => {},
                detectInterfaceName: async () => {}
            });
            assert.equal(await h.page.switchProfile(0), true);
            const save = h.model.changeProfileIndex;
            h.model.changeProfileIndex = async () => {
                throw Object.assign(Error("private"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
            };
            assert.equal(await h.page.switchProfile(1), false);
            h.model.changeProfileIndex = save;
            assert.equal(h.model.profileActivation.phase, "unsaved");
            if (event === "unknown") {
                h.model.profileActivation = { phase: "unknown", directory: h.model.profilesPath };
                const result = await home.watch.isAppSuspend.call(h.model, false);
                assert.equal(result.success, false);
                assert.equal(h.payloads.length, 2);
                assert.equal(h.model.profileActivation.phase, "unknown");
                assert.equal(await h.page.switchProfile(0), true);
                assert.equal(h.payloads.length, 3);
                return;
            }
            if (event === "resume") await home.watch.isAppSuspend.call(h.model, false);
            if (event === "interface") await home.watch.finalInterfaceName.call(h.model);
            if (event === "connection") await home.watch.clashStatus.call(h.model, "connected");
            if (event === "online") {
                let online;
                const {
                    createHomeDesktopSession
                } = require("../../main/src/renderer/features/home/desktop-session-adapter");
                const { homePageDependencies } = require("../fixtures/home-page");
                const desktop = createHomeDesktopSession(
                    h.model,
                    homePageDependencies({
                        events: {
                            on() {},
                            online(callback) {
                                online = callback;
                            },
                            dispatch() {}
                        }
                    })
                );
                desktop.network();
                await online();
            }
            assert.equal(h.payloads.length, 3);
            assert.equal(h.payloads[2].rules[0], "MATCH,REJECT");
            assert.equal(h.model.profileActivation.phase, "unsaved");
            assert.equal(h.model.profileActivation.runningTime, "plain.yaml");
            assert.equal(savedProfile(h.model), "tap.yaml");
        });
});

test("page and scheduled updates replacing an ordinary pending reload never become startup selections", async (t) => {
    for (const first of ["reload", "scheduled", "page"])
        await t.test(first, async () => {
            const url = "https://fixture.test/sub",
                downloadProfile = async () => ({ success: true, targetTime: "plain.yaml", targetIndex: 1 });
            const h = await fixture(t, {}, { downloadProfile });
            await h.store.dispatch("PATCH_PROFILE", { time: "plain.yaml", patch: { url, interval: 1 } });
            assert.equal(await h.page.switchProfile(1), true);
            const options = {
                moment: require("../../main/src/renderer/core/i18n/moment"),
                profileFiles: { modificationTimes: async () => ({ "plain.yaml": new Date(0) }) },
                downloadProfile,
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                invalidateRendererProfile: invalidateProfileRefresh
            };
            const home = homePage(options);
            Object.assign(h.model, {
                profileUpdateFailed: {},
                failedProfileTimes: [],
                refreshProfile: home.methods.refreshProfile,
                invalidateProfileRefresh: home.methods.invalidateProfileRefresh
            });
            const saves = [],
                save = h.model.changeProfileIndex;
            h.model.changeProfileIndex = (payload) => {
                saves.push(payload.time);
                return save(payload);
            };
            const entered = deferred(),
                release = deferred(),
                read = h.dependencies.readProfileSource;
            h.dependencies.readProfileSource = async (...args) => {
                entered.resolve();
                await release.promise;
                return read(...args);
            };
            const { updates } = homeRuntime(h.model, options);
            const scheduled = () => updates.update();
            const page = () => h.page.updateSubscription(h.page.profiles[1]);
            const original =
                first === "reload" ? h.model.refreshProfile() : first === "scheduled" ? scheduled() : page();
            await entered.promise;
            assert.equal(h.model.profileActivation.phase, "applying");
            const replacing = first === "page" ? scheduled() : page();
            await new Promise(setImmediate);
            release.resolve();
            await Promise.all([original, replacing]);
            assert.equal(h.payloads.length, 2);
            assert.deepEqual(saves, []);
            assert.equal(h.model.profileActivation.phase, "applied");
            assert.equal(savedProfile(h.model), "plain.yaml");
        });
});

test("the scheduled updater reloads B once while A remains the durable startup selection", async (t) => {
    const h = await fixture(t);
    const url = "https://fixture.test/duplicate",
        downloads = [];
    for (const time of ["tap.yaml", "plain.yaml"])
        await h.store.dispatch("PATCH_PROFILE", { time, patch: { url, interval: 1 } });
    assert.equal(await h.page.switchProfile(0), true);
    const save = h.model.changeProfileIndex;
    h.model.changeProfileIndex = async () => {
        throw Object.assign(Error("private"), { code: "CFW_PROFILE_SELECTION_UNSAVED" });
    };
    assert.equal(await h.page.switchProfile(1), false);
    h.model.changeProfileIndex = save;
    Object.assign(h.model, { profileUpdateFailed: {}, failedProfileTimes: ["tap.yaml", "plain.yaml"] });
    const { updates } = homeRuntime(h.model, {
        moment: require("../../main/src/renderer/core/i18n/moment"),
        profileFiles: { modificationTimes: async () => ({ "tap.yaml": new Date(0), "plain.yaml": new Date(0) }) },
        downloadProfile: async ({ time }) => {
            downloads.push(time);
            return { success: true, targetTime: time, targetIndex: 0 };
        }
    });
    await updates.update();
    assert.deepEqual(downloads, ["tap.yaml", "plain.yaml"]);
    assert.equal(h.payloads.length, 3);
    assert.equal(h.payloads[2].rules[0], "MATCH,REJECT");
    assert.equal(h.model.profileActivation.phase, "unsaved");
    assert.equal(h.model.profileActivation.runningTime, "plain.yaml");
    assert.equal(savedProfile(h.model), "tap.yaml");
    assert.deepEqual(h.model.failedProfileTimes, []);
});

test("updating an active subscription without :53 stops TAP through manual and scheduled update paths", async (t) => {
    for (const trigger of ["manual", "scheduled"]) {
        await t.test(trigger, async () => {
            let state;
            const downloadProfile = async () => {
                fs.writeFileSync(
                    path.join(state.model.profilesPath, "tap.yaml"),
                    "dns: { enable: true, listen: '127.0.0.1:1053' }\nrules: ['MATCH,DIRECT']\n"
                );
                return { success: true, targetIndex: 0, targetTime: "tap.yaml" };
            };
            state = await fixture(t, {}, { downloadProfile });
            await state.store.dispatch("PATCH_PROFILE", {
                time: "tap.yaml",
                patch: { url: "https://fixture.test/profile", interval: 1 }
            });
            assert.equal(await state.page.switchProfile(0), true);
            assert.ok(state.model.tun2socks);
            if (trigger === "manual") await state.page.updateConfig({ url: "https://fixture.test/profile" });
            else {
                Object.assign(state.model, { profileUpdateFailed: {}, failedProfileTimes: [] });
                await homeRuntime(state.model, {
                    downloadProfile,
                    moment: require("../../main/src/renderer/core/i18n/moment"),
                    profileFiles: {
                        async modificationTimes() {
                            return { "tap.yaml": new Date(0) };
                        }
                    }
                }).updates.update();
            }
            assert.equal(state.model.profiles.index, 0);
            assert.equal(state.model.currentProfilePayload.dns.listen, "127.0.0.1:1053");
            assert.equal(state.model.tun2socks, null);
            assert.deepEqual(
                state.events.filter((event) => /Tap$/.test(event)),
                ["startTap", "stopTap"]
            );
            assert.equal(state.payloads.length, 2);
            assert.deepEqual(state.dialogs, []);
        });
    }
});

test("subscription DNS removal respects final Mixin DNS and preserves TAP on a rejected update", async (t) => {
    for (const scenario of ["missing-dns", "retained-mixin", "rejected"]) {
        await t.test(scenario, async () => {
            let state;
            state = await fixture(
                t,
                {},
                {
                    downloadProfile: async () => {
                        fs.writeFileSync(path.join(state.model.profilesPath, "tap.yaml"), "rules: ['MATCH,DIRECT']\n");
                        return { success: true, targetIndex: 0, targetTime: "tap.yaml" };
                    }
                }
            );
            await state.store.dispatch("PATCH_PROFILE", {
                time: "tap.yaml",
                patch: { url: "https://fixture.test/profile" }
            });
            if (scenario === "retained-mixin") {
                state.model.settings.legacyTapMode = "mixin";
                state.model.isMixinEnable = true;
                state.model.settings.mixinText =
                    "mixin:\n  interface-name: Ethernet\n  dns: { enable: true, listen: ':53' }\n";
            }
            assert.equal(await state.page.switchProfile(0), true);
            const accepted = state.model.currentProfilePayload;
            if (scenario === "rejected")
                state.model.clashApi.putConfig = async () => ({ status: 400, data: { message: "rejected" } });
            await state.page.updateConfig({ url: "https://fixture.test/profile" });
            assert.equal(!!state.model.tun2socks, scenario !== "missing-dns");
            if (scenario === "rejected") assert.equal(state.model.currentProfilePayload, accepted);
            else
                assert.equal(
                    state.model.currentProfilePayload.dns?.listen,
                    scenario === "retained-mixin" ? ":53" : undefined
                );
            assert.equal(state.dialogs.length, scenario === "rejected" ? 1 : 0);
        });
    }
});

test(
    "a network review cancels only the obsolete TAP start without waiting for it to finish",
    { timeout: 5000 },
    async (t) => {
        for (const changed of [false, true]) {
            const entered = deferred(),
                release = deferred(),
                compared = deferred();
            const h = await fixture(t);
            assert.equal(await h.page.switchProfile(0), true);
            assert.ok(h.model.tun2socks);
            const home = homePage({
                refreshRendererProfile: (vm, options) =>
                    refreshProfile(vm, { ...h.dependencies, candidate: options.candidate }),
                invalidateRendererProfile: invalidateProfileRefresh
            });
            h.model.refreshProfile = home.methods.refreshProfile;
            const read = h.dependencies.readProfileSource;
            let checking = false,
                canceled = 0;
            h.dependencies.readProfileSource = async (...args) => {
                const text = await read(...args);
                if (checking) compared.resolve();
                return text;
            };
            h.model.spawnTun2socks = async ({ signal }) => {
                signal.addEventListener(
                    "abort",
                    () => {
                        canceled++;
                        release.resolve();
                    },
                    { once: true }
                );
                entered.resolve();
                await release.promise;
                if (signal.aborted) return false;
                h.model.tun2socks = { pid: 234 };
                return true;
            };
            const waking = home.watch.isAppSuspend.call(h.model, false);
            await entered.promise;
            if (changed) fs.writeFileSync(path.join(h.model.profilesPath, "tap.yaml"), "dns: { enable: false }\n");
            checking = true;
            const next = home.watch.finalInterfaceName.call(h.model);
            await compared.promise;
            await new Promise(setImmediate);
            const beforeRelease = canceled;
            release.resolve();
            await Promise.all([waking, next]);
            assert.equal(beforeRelease, Number(changed));
            assert.equal(h.payloads.length, changed ? 3 : 2);
            assert.equal(h.model.currentProfilePayload.dns.enable, !changed);
            assert.equal(!!h.model.tun2socks, !changed);
            assert.equal(h.model.profileActivation.phase, "applied");
            assert.equal(h.model.profileApplyCount, 0);
            assert.deepEqual(h.dialogs, []);
        }
    }
);

test("an update removing :53 cancels pending TAP startup even when the selected profile identity stays the same", async (t) => {
    const entered = deferred();
    let state;
    state = await fixture(
        t,
        {},
        {
            downloadProfile: async () => {
                fs.writeFileSync(path.join(state.model.profilesPath, "tap.yaml"), "dns: { enable: false }\n");
                return { success: true, targetIndex: 0, targetTime: "tap.yaml" };
            }
        }
    );
    await state.store.dispatch("PATCH_PROFILE", { time: "tap.yaml", patch: { url: "https://fixture.test/profile" } });
    let canceled = false;
    state.model.spawnTun2socks = async ({ signal }) => {
        entered.resolve();
        await new Promise((resolve) =>
            signal.addEventListener(
                "abort",
                () => {
                    canceled = true;
                    resolve();
                },
                { once: true }
            )
        );
    };
    const starting = state.page.switchProfile(0);
    await entered.promise;
    await Promise.all([starting, state.page.updateConfig({ url: "https://fixture.test/profile" })]);
    assert.equal(canceled, true);
    assert.equal(state.model.profiles.index, 0);
    assert.equal(state.model.currentProfilePayload.dns.enable, false);
    assert.equal(state.model.tun2socks, null);
    assert.equal(state.payloads.length, 2);
    assert.deepEqual(state.dialogs, []);
});

test("manual profile clicks keep the first selection locked through TAP startup and accept a new selection after completion", async (t) => {
    const state = await fixture(t),
        entered = deferred(),
        ready = deferred();
    const methods = homePage().methods;
    Object.assign(state.model, {
        proxyOperation: "",
        runProxyOperation: methods.runProxyOperation,
        requestProfileSelection: methods.requestProfileSelection,
        publishProxyState() {},
        publishProxyOperation() {}
    });
    Object.defineProperty(state.model, "proxyBusy", {
        get() {
            return !!this.proxyOperation;
        }
    });
    state.model.spawnTun2socks = async () => {
        entered.resolve();
        await ready.promise;
        state.model.tun2socks = { pid: 200 };
    };
    const first = state.page.handleProfileClick(0);
    await entered.promise;
    for (let index = 0; index < 20; index++) assert.equal(await state.page.handleProfileClick(1), false);
    assert.equal(state.store.state.app.profiles.index, -1);
    assert.equal(savedProfile(state.model), undefined);
    assert.equal(state.model.profileActivation.pendingTime, "tap.yaml");
    assert.deepEqual(state.page.loadingProfileIndex, [0]);
    assert.equal(state.payloads.length, 1);
    ready.resolve();
    assert.equal(await first, true);
    assert.equal(savedProfile(state.model), "tap.yaml");
    assert.equal(state.model.proxyBusy, false);
    assert.deepEqual(state.page.loadingProfileIndex, []);
    assert.equal(await state.page.handleProfileClick(1), true);
    assert.equal(state.store.state.app.profiles.index, 1);
    assert.equal(state.model.tun2socks, null);
});

test("the click entry blocks other cards synchronously even if parent busy state stays stale", async (t) => {
    const h = await fixture(t),
        entered = deferred(),
        finish = deferred();
    // A parent callback alone is not a reliable input lock. Keep its busy flag
    // deliberately stale to exercise the local reservation before Vue paints.
    h.model.proxyBusy = false;
    h.model.spawnTun2socks = async () => {
        entered.resolve();
        await finish.promise;
        h.model.tun2socks = { pid: 200 };
    };
    const first = h.page.handleProfileClick(0);
    for (let index = 0; index < 50; index++) assert.equal(await h.page.handleProfileClick(1), false);
    await entered.promise;
    assert.equal(await h.page.switchProfile(1), false, "a second entry must not bypass the click reservation");
    h.page.dragSelectedName = "plain.yaml";
    h.page.handleDragEnd();
    assert.equal(h.model.profiles.index, -1);
    assert.equal(h.model.profileActivation.pendingTime, "tap.yaml");
    assert.equal(h.payloads.length, 1);
    finish.resolve();
    assert.equal(await first, true);
    assert.equal(h.model.profiles.index, 0);
    assert.equal(await h.page.handleProfileClick(1), true);
    assert.equal(h.model.profiles.index, 1);
});

test("a rejected parent reservation releases the click latch for the next user action", async (t) => {
    const h = await fixture(t);
    h.model.requestProfileSelection = () => {
        throw Error("cannot reserve");
    };
    await assert.rejects(h.page.handleProfileClick(0), /cannot reserve/);
    h.model.requestProfileSelection = (action) => action();
    assert.equal(await h.page.handleProfileClick(1), true);
});

test("a background profile apply also blocks manual clicks until it finishes", async (t) => {
    const h = await fixture(t),
        entered = deferred(),
        finish = deferred();
    h.model.proxyBusy = false;
    h.model.spawnTun2socks = async () => {
        entered.resolve();
        await finish.promise;
        h.model.tun2socks = { pid: 200 };
    };
    const background = h.page.switchProfile(0);
    await entered.promise;
    assert.equal(await h.page.handleProfileClick(1), false);
    assert.equal(h.model.profiles.index, -1);
    assert.equal(h.model.profileActivation.pendingTime, "tap.yaml");
    finish.resolve();
    await background;
    assert.equal(h.model.profiles.index, 0);
    assert.equal(await h.page.handleProfileClick(1), true);
});

test("rapid TAP/plain profile selections discard obsolete queued refreshes and apply only the last choice", async (t) => {
    for (const lastIndex of [0, 1]) {
        const entered = deferred(),
            read = deferred();
        let reads = 0;
        const fixtureState = await fixture(t, {
            async readProfileSource(directory, name) {
                if (++reads === 1) {
                    entered.resolve();
                    await read.promise;
                }
                return fs.readFileSync(path.join(directory, name), "utf8");
            }
        });
        const requests = [fixtureState.page.switchProfile(0)];
        await entered.promise;
        for (let index = 0; index < 20; index++) requests.push(fixtureState.page.switchProfile(index % 2));
        requests.push(fixtureState.page.switchProfile(lastIndex));
        read.resolve();
        await Promise.all(requests);
        assert.equal(fixtureState.payloads.length, 1, "only the latest selection may reach the core");
        assert.equal(!!fixtureState.model.currentProfilePayload.dns.enable, lastIndex === 0);
        assert.equal(!!fixtureState.model.tun2socks, lastIndex === 0);
        assert.equal(fixtureState.events.filter((event) => event === "startTap").length, lastIndex === 0 ? 1 : 0);
        assert.equal(fixtureState.store.state.app.profiles.index, lastIndex);
        assert.deepEqual(fixtureState.dialogs, []);
        assert.deepEqual(fixtureState.page.loadingProfileIndex, []);
    }
});

test("rapid selections still obey disabled and strict Mixin-only TAP permission", async (t) => {
    for (const [mode, authorize, expectedTap] of [
        ["disabled", true, false],
        ["mixin", false, false],
        ["mixin", true, true]
    ]) {
        const entered = deferred(),
            read = deferred();
        let reads = 0;
        const fixtureState = await fixture(t, {
            async readProfileSource(directory, name) {
                if (++reads === 1) {
                    entered.resolve();
                    await read.promise;
                }
                return fs.readFileSync(path.join(directory, name), "utf8");
            }
        });
        fixtureState.model.settings.legacyTapMode = mode;
        fixtureState.model.settings.mixinType = 1;
        fixtureState.model.settings.mixinCode = "fixture";
        fixtureState.model.isMixinEnable = true;
        fixtureState.dependencies.runMixin = async ({ content }) =>
            authorize ? { ...content, "cfw-tap": true } : content;
        const first = fixtureState.page.switchProfile(0);
        await entered.promise;
        const middle = fixtureState.page.switchProfile(1);
        const last = fixtureState.page.switchProfile(0);
        read.resolve();
        await Promise.all([first, middle, last]);
        assert.equal(fixtureState.payloads.length, 1);
        assert.equal(!!fixtureState.model.tun2socks, expectedTap, `${mode}/${authorize}`);
        assert.equal(Object.hasOwn(fixtureState.model.currentProfilePayload, "cfw-tap"), false);
        assert.equal(fixtureState.store.state.app.profiles.index, 0);
        assert.deepEqual(fixtureState.dialogs, []);
    }
});

test("closing an old error dialog cannot clear or open the editor for a newer A -> B -> A choice", async (t) => {
    const shown = deferred(),
        dismiss = deferred(),
        entered = deferred(),
        applied = deferred();
    const fixtureState = await fixture(
        t,
        {},
        {
            respondToDialog() {
                shown.resolve();
                return dismiss.promise;
            }
        }
    );
    fixtureState.model.clashApi.putConfig = async ({ payload }) => {
        fixtureState.payloads.push(yaml.parse(payload));
        if (fixtureState.payloads.length === 1) return { status: 400, data: { message: "first attempt rejected" } };
        if (fixtureState.payloads.length === 3) {
            entered.resolve();
            await applied.promise;
        }
        return { status: 204 };
    };
    const oldSelection = fixtureState.page.switchProfile(0);
    await shown.promise;
    await fixtureState.page.switchProfile(1);
    const lastSelection = fixtureState.page.switchProfile(0);
    await entered.promise;
    dismiss.resolve({ response: 1 });
    await oldSelection;
    assert.equal(fixtureState.store.state.app.profiles.index, 1);
    assert.equal(savedProfile(fixtureState.model), "plain.yaml");
    assert.equal(fixtureState.model.profileActivation.pendingTime, "tap.yaml");
    assert.equal(fixtureState.payloads.length, 3, "the newest background refresh is still in flight");
    applied.resolve();
    await lastSelection;
    assert.equal(savedProfile(fixtureState.model), "tap.yaml");
    assert.equal(fixtureState.model.currentProfilePayload.dns.enable, true);
    assert.equal(fixtureState.dialogs.length, 1);
    assert.deepEqual(fixtureState.page.loadingProfileIndex, []);
});

test("profile cancellation crosses native IPC and kills pending TAP startup before adding a default route", async (t) => {
    const waiting = deferred(),
        resume = deferred(),
        commands = [];
    const fixtureState = await fixture(t);
    let ready = false,
        nextPid = 100;
    const directory = fixtureState.model.profilesPath;
    const resourcesPath = path.join(directory, "resources"),
        filesPath = path.join(resourcesPath, "static", "files");
    const mainWindow = { webContents: { mainFrame: {} } };
    const event = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
    let handler;
    registerNativeAdminIpc({
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        app: {
            once() {},
            isPackaged: true,
            getPath: (name) => (name === "home" ? directory : path.join(directory, "app.exe"))
        },
        getMainWindow: () => mainWindow,
        fs: {},
        path,
        platform: "win32",
        arch: "x64",
        resourcesPath,
        sudoPrompt: {
            exec() {
                assert.fail("TAP elevation is outside this test");
            }
        },
        createTapRuntime: (options) =>
            createTunRuntime({
                ...options,
                logger: { info() {} },
                sleep() {
                    waiting.resolve();
                    return resume.promise;
                }
            }),
        childProcess: {
            spawn() {
                const processHandle = { pid: ++nextPid };
                commands.push(["spawn", processHandle.pid]);
                return processHandle;
            },
            execFile(command, argumentsList, _options, callback) {
                commands.push([command, ...argumentsList]);
                callback(
                    null,
                    command === "route" && argumentsList[0] === "print" && ready
                        ? "10.0.0.0 255.255.255.0 On-link 10.0.0.1 257\n0.0.0.0 0.0.0.0 10.0.0.0 10.0.0.1 2"
                        : ""
                );
            }
        }
    });
    const native = createNativeAdminClient({
        ipcRenderer: {
            invoke(_channel, scope, action, payload) {
                return handler(event, scope, action, structuredClone(payload));
            }
        },
        getClashPath: () => path.join(directory, ".config", "clash"),
        getFilesPath: () => filesPath
    });
    const client = createTunClient({ tun: native.tun, getTapInfo: () => ({}) });
    const methods = homePage().methods;
    Object.assign(fixtureState.model, {
        mixedPort: 7890,
        createTunRuntime: () => client,
        spawnTun2socks: methods.spawnTun2socks,
        killSpawned: methods.killSpawned
    });
    const oldSelection = fixtureState.page.switchProfile(0);
    await waiting.promise;
    await native.tun.cancel("0-0");
    assert.equal(
        commands.some((command) => command[0] === "taskkill"),
        false,
        "unrelated cancellation must not stop this process"
    );
    await assert.rejects(native.tun.cancel("invalid"), /Invalid TAP request identity/);
    await assert.rejects(handler({ sender: {}, senderFrame: {} }, "tun", "cancel", {}), /main window/);
    const lastSelection = fixtureState.page.switchProfile(1);
    ready = true;
    resume.resolve();
    await Promise.all([oldSelection, lastSelection]);
    assert.equal(
        commands.some((command) => command[0] === "route" && command[1] === "add"),
        false
    );
    assert.deepEqual(
        commands.filter((command) => command[0] === "taskkill"),
        [["taskkill", "/F", "/PID", "101"]]
    );
    assert.equal(fixtureState.model.tun2socks, null);
    assert.equal(fixtureState.store.state.app.profiles.index, 1);
    await fixtureState.page.switchProfile(0);
    assert.equal(fixtureState.model.tun2socks.pid, 102);
    assert.equal(commands.filter((command) => command[0] === "route" && command[1] === "add").length, 0);
    assert.deepEqual(fixtureState.dialogs, []);

    await t.test(
        "Enable burst switching between two :53 profiles replaces TAP once and leaves only the final process",
        async () => {
            fs.writeFileSync(
                path.join(directory, "other-tap.yaml"),
                "interface-name: Ethernet\ndns: { enable: true, listen: '0.0.0.0:53', nameserver: [9.9.9.9] }\nrules: ['MATCH,REJECT']\n"
            );
            await fixtureState.store.dispatch("APPEND_PROFILE", { profile: { time: "other-tap.yaml" } });
            const entered = deferred(),
                applied = deferred();
            let writes = 0;
            fixtureState.model.clashApi.putConfig = async ({ payload }) => {
                fixtureState.payloads.push(yaml.parse(payload));
                if (++writes === 1) {
                    entered.resolve();
                    await applied.promise;
                }
                return { status: 204 };
            };
            const requests = [fixtureState.page.switchProfile(2)];
            await entered.promise;
            for (let index = 0; index < 20; index++) requests.push(fixtureState.page.switchProfile(index % 2 ? 2 : 0));
            requests.push(fixtureState.page.switchProfile(2));
            await new Promise(setImmediate);
            assert.equal(writes, 1, "an in-flight controller write must finish first");
            assert.equal(
                fixtureState.model.tun2socks.pid,
                102,
                "the previously accepted TAP remains active while preparing the next profile"
            );
            applied.resolve();
            await Promise.all(requests);
            assert.equal(writes, 2, "only the in-flight and final configurations reach the core");
            assert.equal(fixtureState.store.state.app.profiles.index, 2);
            assert.deepEqual(fixtureState.model.currentProfilePayload.dns.nameserver, ["9.9.9.9"]);
            assert.equal(fixtureState.model.tun2socks.pid, 103);
            const spawned = commands.filter((command) => command[0] === "spawn").map((command) => command[1]);
            const killed = new Set(
                commands.filter((command) => command[0] === "taskkill").map((command) => Number(command[3]))
            );
            assert.deepEqual(spawned, [101, 102, 103]);
            assert.deepEqual(
                spawned.filter((pid) => !killed.has(pid)),
                [103],
                "only the latest TAP process survives"
            );
            assert.deepEqual(fixtureState.page.loadingProfileIndex, []);
            assert.deepEqual(fixtureState.dialogs, []);
        }
    );
});

test("a TAP profile accepted after a newer selection cannot start TAP or overwrite the final profile", async (t) => {
    const entered = deferred(),
        applied = deferred();
    const fixtureState = await fixture(t);
    fixtureState.model.clashApi.putConfig = async ({ payload }) => {
        fixtureState.payloads.push(yaml.parse(payload));
        if (fixtureState.payloads.length === 1) {
            entered.resolve();
            await applied.promise;
        }
        return { status: 204 };
    };
    const oldSelection = fixtureState.page.switchProfile(0);
    await entered.promise;
    const finalSelection = fixtureState.page.switchProfile(1);
    await new Promise(setImmediate);
    assert.equal(fixtureState.payloads.length, 1, "the next controller write waits for the in-flight write");
    applied.resolve();
    await Promise.all([oldSelection, finalSelection]);
    assert.equal(fixtureState.payloads.length, 2);
    assert.equal(fixtureState.events.includes("startTap"), false);
    assert.equal(fixtureState.store.state.app.profiles.index, 1);
    assert.equal(fixtureState.model.currentProfilePayload.dns.enable, false);
    assert.equal(fixtureState.model.tun2socks, null);
    assert.deepEqual(fixtureState.dialogs, []);
});

test("a delayed rejection from an old profile cannot clear a later successful selection", async (t) => {
    const entered = deferred(),
        rejected = deferred();
    const fixtureState = await fixture(t);
    fixtureState.model.clashApi.putConfig = async ({ payload }) => {
        fixtureState.payloads.push(yaml.parse(payload));
        if (fixtureState.payloads.length === 1) {
            entered.resolve();
            await rejected.promise;
            return { status: 400, data: { message: "old profile rejected" } };
        }
        return { status: 204 };
    };
    const oldSelection = fixtureState.page.switchProfile(0);
    await entered.promise;
    const finalSelection = fixtureState.page.switchProfile(1);
    rejected.resolve();
    await Promise.all([oldSelection, finalSelection]);
    assert.equal(fixtureState.store.state.app.profiles.index, 1);
    assert.equal(fixtureState.model.currentProfilePayload.dns.enable, false);
    assert.deepEqual(fixtureState.dialogs, []);
    assert.deepEqual(fixtureState.page.loadingProfileIndex, []);
});
