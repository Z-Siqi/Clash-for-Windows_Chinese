"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const { homePage } = require("../fixtures/home-page");
const { homeWorkflowInjection } = require("../../main/src/shared/core/runtime/home-workflow-contract");
const { createGeneralPageWorkflow } = require("../../main/src/renderer/features/clash-core/general-page-workflow");

test("cached routes track their own Home across decoy ancestors and concurrent Homes", async (t) => {
    const options = homePage();
    const calls = [];
    const workflow = createGeneralPageWorkflow({ cache: { get() {} }, keys: {}, connectedStatus: "connected" });
    const route = {
        name: "FixtureRoute",
        inject: homeWorkflowInjection,
        render: () => null,
        data: () => ({ isTunEnable: false, clashStatus: "disconnected", refreshes: 0 }),
        computed: {
            proxyBusy: workflow.computed.proxyBusy,
            tunLoading: workflow.computed.tunLoading,
            coreErrorVisible: workflow.computed.coreErrorVisible
        },
        watch: { "homeState.coreStatusPending": workflow.watch["homeState.coreStatusPending"] },
        methods: {
            handleTunSwitchClick: workflow.methods.handleTunSwitchClick,
            setupComponent() {
                this.refreshes++;
            }
        }
    };
    const decoy = {
        props: ["revision"],
        data: () => ({ proxyBusy: false }),
        methods: {
            requestProfileToggle() {
                assert.fail("the intermediate component is not the operation owner");
            }
        },
        render() {
            return Vue.h(route, { key: this.revision });
        }
    };
    const owner = (name) =>
        mountView({
            provide: options.provide,
            data: () => ({
                proxyBusy: true,
                proxyOperation: "tun",
                coreStatusPending: true,
                isCoreRestarting: false,
                coreRestorePending: true,
                newVersionInfo: {},
                revision: 1,
                name
            }),
            methods: {
                requestProfileToggle(kind, value) {
                    calls.push([this.name, kind, value]);
                    return true;
                }
            },
            render() {
                return Vue.h(decoy, { revision: this.revision });
            }
        });
    const firstView = owner("first"),
        secondView = owner("second"),
        first = firstView.vm;
    const firstRoute = firstView.getComponent(route).vm,
        secondRoute = secondView.getComponent(route).vm;
    assert.equal(firstRoute.proxyBusy, true);
    assert.equal(firstRoute.tunLoading, true);
    assert.equal(firstRoute.coreErrorVisible, false, "initialization must not display a core failure");
    assert.throws(() => {
        firstRoute.homeState.proxyBusy = false;
    }, TypeError);
    assert.equal(firstRoute.homeState.$store, undefined);
    assert.equal(firstRoute.homeOperations.$data, undefined);
    first.proxyBusy = false;
    first.proxyOperation = "";
    first.coreRestorePending = false;
    first.coreStatusPending = false;
    await Vue.nextTick();
    assert.equal(firstRoute.proxyBusy, false);
    assert.equal(firstRoute.tunLoading, false);
    assert.equal(firstRoute.coreErrorVisible, true);
    assert.equal(firstRoute.refreshes, 1, "readiness changes cross the injected reactive getter");
    assert.equal(secondRoute.proxyBusy, true);
    assert.equal(secondRoute.coreErrorVisible, false);
    await firstRoute.handleTunSwitchClick();
    await secondRoute.handleTunSwitchClick();
    assert.deepEqual(calls, [
        ["first", "tun", true],
        ["second", "tun", true]
    ]);
    const originalCapability = firstRoute.homeOperations;
    first.revision++;
    await Vue.nextTick();
    const remounted = firstView.getComponent(route).vm;
    assert.equal(remounted.homeOperations, originalCapability, "route remounts keep the Home reservation identity");
    assert.notEqual(remounted.homeOperations, secondRoute.homeOperations);
});

test("error repair emits a General-owned action and log opening uses the injected Home", async (t) => {
    const { createGeneralPage } = require("../../main/src/renderer/features/clash-core/general-page");
    const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
    const Vuex = require("vuex");
    const calls = [];
    const page = createGeneralPage({
        defineComponent,
        Vuex,
        components: {},
        workflow: {},
        scheduler: { add: () => "timer", stop() {} },
        getLanguage: () => new Proxy({}, { get: () => () => "label" }),
        utilities: { showMessageBox: async () => ({ response: 1 }) }
    });
    const store = Vuex.createStore({ state: { app: {} } });
    const decoy = {
        methods: {
            autoFix() {
                assert.fail("hierarchy access");
            },
            showLogsFolder() {
                assert.fail("hierarchy access");
            }
        },
        render() {
            return Vue.h(page.components.ErrorView, {
                onRepair() {
                    calls.push(["repair"]);
                }
            });
        }
    };
    const wrapper = mountView(
        {
            provide: homePage().provide,
            methods: {
                showLogsFolder(folder) {
                    calls.push(["logs", folder]);
                }
            },
            render() {
                return Vue.h(decoy);
            }
        },
        { store }
    );
    const error = wrapper.getComponent(page.components.ErrorView).vm;
    error.openLogsFolder();
    await error.autoFix();
    assert.deepEqual(calls, [["logs", true], ["repair"]]);
});
