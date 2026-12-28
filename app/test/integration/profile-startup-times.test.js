"use strict";

const { mountView } = require("../fixtures/mount-view");

const { homeProvider } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Vue = require("vue");
const Vuex = require("vuex");
const moment = require("../../main/src/renderer/core/i18n/moment");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createProfilesPage } = require("../../main/src/renderer/features/profiles/profiles-page");

const settle = async () => {
    await Vue.nextTick();
    await new Promise(setImmediate);
};
function pending() {
    let resolve, reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
function fixture(t, readTimes) {
    const calls = [],
        timers = new Map(),
        watches = [];
    const labels = createTranslator(0);
    const store = Vuex.createStore({
        state: { app: { profilesPath: "", profiles: {} } },
        getters: { clashAxiosClient: () => ({}) }
    });
    const options = {
        getLanguage: () => labels,
        moment,
        lodash: { debounce: (callback) => callback },
        profileFiles: {
            modificationTimes: (folder) => {
                calls.push(folder);
                return readTimes(folder);
            },
            watch(folder, onChange) {
                const watch = {
                    folder,
                    onChange,
                    closed: false,
                    close() {
                        this.closed = true;
                    }
                };
                watches.push(watch);
                return watch;
            }
        },
        scheduler: {
            add(callback) {
                const key = Symbol("scheduled task");
                timers.set(key, callback);
                return key;
            },
            stop: (key) => timers.delete(key)
        }
    };
    const Empty = {
        render() {
            return require("vue").h("div", this.$slots.default?.());
        }
    };
    const Page = createProfilesPage({
        defineComponent,
        Vuex,
        ...options,
        draggable: Empty,
        ProfileEditor: Empty,
        RuleEditor: Empty,
        Hint: Empty
    });
    const pageView = mountView(Page, { store, provide: homeProvider() });
    const page = pageView.vm;
    const enter = () => Page.beforeRouteEnter({}, {}, (callback) => callback(page));
    const leave = () => Page.beforeRouteLeave.call(page, {}, {}, () => {});
    t.after(() => pageView.unmount());
    function ready(folder = "virtual-profiles") {
        store.state.app.profilesPath = folder;
        store.state.app.profiles = { index: -1, files: [{ name: "local", time: "local.yml", url: "" }] };
    }
    return { page, store, calls, timers, watches, enter, leave, ready, unmount: () => pageView.unmount() };
}

test("restoring the profiles route before startup directories are ready automatically loads real modification times", async (t) => {
    const read = pending();
    const f = fixture(t, () => read.promise);
    await f.enter();
    assert.deepEqual(f.calls, [], "startup must not read an uninitialized directory");
    assert.equal(f.page.parseTime({ time: "local.yml" }), "");
    f.ready();
    await settle();
    assert.deepEqual(f.calls, ["virtual-profiles"]);
    assert.equal(f.page.parseTime({ time: "local.yml" }), "");
    read.resolve({ "local.yml": f.page.now.clone().subtract(5, "minutes").valueOf() });
    await settle();
    assert.equal(f.page.parseTime({ time: "local.yml" }), "5 分钟前");
    assert.equal(f.watches.filter((watch) => !watch.closed).length, 1);
    assert.equal(f.timers.size, 1);
});

test("leaving during the initial metadata read cannot restart monitoring or publish stale times", async (t) => {
    const read = pending();
    const f = fixture(t, () => read.promise);
    f.ready();
    f.enter();
    await settle();
    f.leave();
    read.resolve({ "local.yml": Date.now() });
    await settle();
    assert.equal(f.timers.size, 0);
    assert.equal(f.watches.filter((watch) => !watch.closed).length, 0);
    assert.deepEqual(f.page.profileModificationTimes, {});
});

test("two power cycles retire old file callbacks and do not resume a cached route after leaving", async (t) => {
    const read = pending();
    let sequence = 0;
    const f = fixture(t, async () => (++sequence === 2 ? read.promise : { "local.yml": sequence }));
    f.ready();
    f.enter();
    await settle();
    const old = f.watches[0];
    let claims = 0;
    const reading = old.onChange("local.yml", () => ++claims === 1);
    assert.equal(sequence, 2);
    f.store.state.app.isAppSuspend = true;
    await settle();
    assert.equal(old.closed, true);
    await old.onChange("local.yml");
    for (const tick of f.timers.values()) await tick();
    assert.equal(sequence, 2);
    f.store.state.app.isAppSuspend = false;
    await settle();
    read.resolve({ "local.yml": 99 });
    await reading;
    assert.equal(claims, 0);
    assert.deepEqual(f.page.profileModificationTimes, { "local.yml": 3 });
    assert.equal(f.watches.length, 2);
    assert.equal(f.watches[1].closed, false);
    f.store.state.app.isAppSuspend = true;
    await settle();
    assert.equal(f.watches[1].closed, true);
    f.leave();
    f.store.state.app.isAppSuspend = false;
    await settle();
    assert.equal(f.watches.length, 2);
    assert.equal(sequence, 3);
    assert.equal(f.timers.size, 0);
});

test("unmounting an active Profiles page closes its host watcher and ignores pending metadata", async (t) => {
    const read = pending();
    const active = fixture(t, () => read.promise);
    active.ready();
    active.enter();
    await settle();
    assert.equal(active.watches.length, 1);
    active.unmount();
    assert.equal(active.watches[0].closed, true);
    assert.equal(active.timers.size, 0);
    const calls = active.calls.length;
    active.watches[0].onChange("local.yml");
    read.resolve({ "local.yml": Date.now() });
    await settle();
    assert.equal(active.calls.length, calls);
    assert.deepEqual(active.page.profileModificationTimes, {});
});

test("a changed startup directory discards earlier metadata and keeps one watcher", async (t) => {
    const old = pending(),
        current = pending();
    const f = fixture(t, (folder) => (folder === "first" ? old.promise : current.promise));
    f.ready("first");
    f.enter();
    await settle();
    f.ready("second");
    await settle();
    const modified = f.page.now.clone().subtract(2, "hours").valueOf();
    current.resolve({ "local.yml": modified });
    await settle();
    old.resolve({ "local.yml": 0 });
    await settle();
    assert.equal(f.page.parseTime({ time: "local.yml" }), "2 小时前");
    assert.equal(f.watches.filter((watch) => !watch.closed).length, 1);
    assert.equal(f.watches.at(-1).folder, "second");
});

test("failed startup metadata remains unknown and can recover while a confirmed missing file stays distinct", async (t) => {
    let fail = true;
    const f = fixture(t, async () => {
        if (fail) throw Error("temporary metadata failure");
        return { "local.yml": moment().subtract(5, "minutes").valueOf(), "gone.yml": 0 };
    });
    f.ready();
    await f.enter();
    await settle();
    assert.equal(f.page.parseTime({ time: "local.yml" }), "");
    assert.equal(f.watches.filter((watch) => !watch.closed).length, 1);
    fail = false;
    for (const timer of f.timers.values()) await timer();
    await settle();
    assert.equal(f.page.parseTime({ time: "local.yml" }), "5 分钟前");
    assert.equal(f.page.parseTime({ time: "gone.yml" }), "文件不存在");
});

test("leaving before directory initialization never activates a cached profiles page", async (t) => {
    const f = fixture(t, async () => ({}));
    f.enter();
    f.leave();
    f.ready();
    await settle();
    assert.deepEqual(f.calls, []);
    assert.equal(f.watches.length, 0);
    assert.equal(f.timers.size, 0);
});

test("entering Profiles only monitors an empty list and leaves default creation to application startup", async (t) => {
    const f = fixture(t, async () => ({}));
    const created = [],
        selected = [];
    f.page.localCopy = async (name) => {
        created.push(name);
        f.store.state.app.profiles.files.push({ time: "new.yml", url: "" });
    };
    f.page.switchProfile = async (index) => {
        selected.push(index);
    };
    f.enter();
    f.store.state.app.profilesPath = "virtual-profiles";
    f.store.state.app.profiles = { index: -1, files: [] };
    await settle();
    f.enter();
    await f.page.startProfileFileMonitoring();
    await settle();
    assert.deepEqual(created, []);
    assert.deepEqual(selected, []);
    assert.equal(f.store.state.app.profiles.index, -1);
    assert.equal(f.watches.filter((watch) => !watch.closed).length, 1);
    assert.equal(f.timers.size, 1);
});
