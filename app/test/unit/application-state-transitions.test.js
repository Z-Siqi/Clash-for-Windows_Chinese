"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
    ApplicationStateTransitions
} = require("../../main/src/renderer/features/application-state/application-state-transitions");
const { connectionStatus } = require("../../main/src/renderer/features/application-state/status");

test("the mutation adapter forwards default browser timeouts with their receiver and cancels pending hides", async () => {
    const vm = require("node:vm");
    const fs = require("node:fs");
    const { browserTimerContext } = require("../fixtures/browser-timer-context");
    const context = browserTimerContext({
        require: (name) => require(path.join(__dirname, "../../main/src/renderer/features/application-state", name))
    });
    vm.runInContext(
        fs.readFileSync(require.resolve("../../main/src/renderer/features/application-state/mutations"), "utf8"),
        context
    );
    const owner = context.module.exports.createAppMutationOwner({ path, connectionStatus });
    const state = { isSubViewShow: true };
    owner.mutations.SET_IS_SUB_VIEW_SHOW(state, { isShow: false });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(state.isSubViewShow, false, "the default browser timeout actually fires");
    owner.mutations.SET_IS_SUB_VIEW_SHOW(state, { isShow: true });
    owner.mutations.SET_IS_SUB_VIEW_SHOW(state, { isShow: false });
    owner.dispose();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(state.isSubViewShow, true, "disposal cancels the next default browser timeout");
    assert.deepEqual(Array.from(context.timerCalls), ["setTimeout", "setTimeout", "clearTimeout"]);
});

function fixture(timers) {
    const callbacks = [];
    const cancelled = [];
    const owner = new ApplicationStateTransitions({
        paths: path.posix,
        statuses: connectionStatus,
        timers: timers || {
            schedule(callback, delay) {
                callbacks.push({ callback, delay });
                return callbacks.length;
            },
            cancel: (handle) => cancelled.push(handle)
        }
    });
    const state = {
        isDevMode: false,
        isWindowShow: false,
        clashStatus: connectionStatus.DISCONNECTED,
        errors: [],
        clashAxiosFlyingRequestCount: 0,
        isSubViewShow: true,
        profileRefreshTimes: 0,
        proxyRefreshTimes: 0,
        mode: "rule"
    };
    return { owner, state, callbacks, cancelled };
}

test("a queued close cannot hide a newly reopened subview even when native cancellation races", () => {
    const { owner, state, callbacks, cancelled } = fixture();
    owner.setSubview(state, { isShow: false });
    assert.equal(state.isSubViewShow, true);
    assert.equal(callbacks[0].delay, 50);
    owner.setSubview(state, { isShow: true });
    assert.deepEqual(cancelled, [1]);
    callbacks[0].callback();
    assert.equal(state.isSubViewShow, true);
    owner.setSubview(state, { isShow: false });
    callbacks[0].callback();
    assert.equal(state.isSubViewShow, true);
    callbacks[1].callback();
    assert.equal(state.isSubViewShow, false);
});

test("renderer disposal cancels its pending close and prevents late visibility publications", () => {
    const { owner, state, callbacks, cancelled } = fixture();
    owner.setSubview(state, { isShow: false });
    owner.dispose();
    owner.dispose();
    assert.deepEqual(cancelled, [1]);
    callbacks[0].callback();
    owner.setSubview(state, { isShow: false });
    assert.equal(state.isSubViewShow, true);
    assert.equal(callbacks.length, 1);
});

test("synchronous injected clocks leave no retired timer for teardown to cancel", () => {
    const cancelled = [];
    const { owner, state } = fixture({
        schedule(callback) {
            callback();
            return 1;
        },
        cancel: (handle) => cancelled.push(handle)
    });
    owner.setSubview(state, { isShow: false });
    assert.equal(state.isSubViewShow, false);
    owner.dispose();
    assert.deepEqual(cancelled, []);
});

test("application state bindings retain aliases, normalized paths, Symbol status guards and counters", () => {
    const { owner, state } = fixture();
    const mutations = owner.bindings();
    mutations.SET_CONF_DATA(state, { data: { "mixed-port": 7890 } });
    mutations.SET_CLASH_PATH(state, { path: "root/../profiles" });
    mutations.SET_IS_DEV_MODE(state, { isDevMode: true });
    mutations.SET_CLASH_STATUS(state, { status: connectionStatus.CONNECTED });
    mutations.SET_CLASH_STATUS(state, { status: "not an accepted status" });
    mutations.CHANGE_MODE(state, { mode: "global" });
    mutations.CHANGE_MODE(state, { mode: "invalid" });
    const previous = state.errors;
    mutations.APPEND_ERROR(state, { error: "test" });
    mutations.ADD_AXIOS_FLYING_REQUEST_COUNT(state, { count: 2 });
    mutations.ADD_AXIOS_FLYING_REQUEST_COUNT(state, { count: -1 });
    mutations.ADD_PROFILE_REFRESH_TIMES(state, {});
    mutations.ADD_PROXY_REFRESH_TIMES(state, { times: 2 });
    assert.deepEqual(state.confData, { "mixed-port": 7890 });
    assert.equal(state.clashPath, "profiles");
    assert.equal(state.isWindowShow, true);
    assert.equal(state.clashStatus, connectionStatus.CONNECTED);
    assert.equal(state.mode, "global");
    assert.deepEqual(previous, []);
    assert.deepEqual(state.errors, ["test"]);
    assert.equal(state.clashAxiosFlyingRequestCount, 1);
    assert.equal(state.profileRefreshTimes, 1);
    assert.equal(state.proxyRefreshTimes, 2);
});
