"use strict";
const { mountView } = require("../fixtures/mount-view");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { h } = require("vue");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const { homePage } = require("../fixtures/home-page");
const { buildStore } = require("../fixtures/renderer-store");
const { refreshProfile, invalidateProfileRefresh } = require("../../main/src/renderer/entry/refresh-profile");
const { createGeneralNetworkMethods } = require("../../main/src/renderer/features/clash-core/general-network-actions");
const { createToggle } = require("../../main/src/renderer/features/renderer-ui/components/toggle");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

// Only the controller and OS are substitutes. Vue, Vuex, serialized settings,
// the startup flag cache, profile preparation and the two flushes are real.
for (const scenario of ["accepted", "rejected", "write failed", "initial failure", "stopping", "changed core"]) {
    test(`TUN preference and queued settings write: ${scenario}`, { timeout: 10000 }, async (t) => {
        const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-tun-toggle-"));
        t.after(() => fs.promises.rm(home, { recursive: true, force: true }));
        fs.writeFileSync(path.join(home, "list.yml"), "index: 0\nfiles:\n  - time: test.yml\n");
        fs.writeFileSync(path.join(home, "test.yml"), "interface-name: fixture\nrules: ['MATCH,DIRECT']\n");
        const blocked = deferred(),
            writing = deferred(),
            submitted = deferred(),
            reply = deferred();
        const payloads = [],
            alerts = [];
        const fileSystem = {
            ...fs,
            promises: {
                ...fs.promises,
                async open(file, ...args) {
                    if (path.basename(file).startsWith(".cfw-settings.yaml.")) {
                        writing.resolve();
                        await blocked.promise;
                        if (scenario === "write failed" || scenario === "initial failure")
                            throw Object.assign(Error("private fixture"), { code: "EACCES" });
                    }
                    return fs.promises.open(file, ...args);
                }
            }
        };
        const { store, cache, keys, storage } = buildStore({ home, fileSystem });
        await store.dispatch("LOAD_PROFILES");
        store.commit("SET_IS_LAUNCHING", { isLaunching: false });
        store.commit("CHANGE_IS_TUN_ENABLE", { isTun: false });
        const page = homePage({
            store,
            runtimeProcess: { platform: "win32", arch: "x64" },
            profileFiles: { readProfile: (folder, name) => fs.promises.readFile(path.join(folder, name), "utf8") },
            profileNetworkEffects: { hasTap: async () => false, renewDhcp() {} },
            refreshRendererProfile: refreshProfile,
            invalidateRendererProfile: invalidateProfileRefresh,
            notify: (...values) => alerts.push(values)
        });
        const Toggle = createToggle();
        let general,
            operation,
            clicks = 0;
        const view = mountView(
            {
                render() {
                    return h(Toggle, {
                        on: this.isTunEnable,
                        loading: this.proxyBusy,
                        onChange: () => {
                            clicks++;
                            operation = general.handleTunSwitchClick().finally(() => {
                                returned = true;
                            });
                        }
                    });
                },
                data: () => ({
                    ...page.data(),
                    isInitializing: false,
                    isLaunching: false,
                    coreRunRevision: 1,
                    tunSettings: { dnsHijacks: [] },
                    clashApi: {
                        async putConfig({ payload }) {
                            payloads.push(yaml.parse(payload).tun?.enable === true);
                            if (payloads.length === 1) return { status: 204 };
                            submitted.resolve();
                            await reply.promise;
                            return { status: scenario === "rejected" ? 400 : 204 };
                        },
                        async closeConnections() {}
                    }
                }),
                computed: {
                    proxyBusy: page.computed.proxyBusy,
                    ...Vuex.mapState({
                        isTunEnable: (s) => s.app.isTunEnable,
                        profiles: (s) => s.app.profiles,
                        profilesPath: (s) => s.app.profilesPath,
                        settings: (s) => s.app.settings,
                        menuItems: (s) => s.app.menuItems,
                        confData: (s) => s.app.confData
                    })
                },
                watch: { isTunEnable: page.watch.isTunEnable },
                methods: {
                    ...page.methods,
                    ...Vuex.mapActions({ flushSettings: "FLUSH_SETTINGS", patchSettings: "PATCH_SETTINGS" }),
                    updateTrayIcon() {},
                    resetDNS() {},
                    killSpawned() {}
                }
            },
            { store }
        );
        const { vm } = view;
        general = {
            get isTunEnable() {
                return vm.isTunEnable;
            },
            homeOperations: vm,
            ...createGeneralNetworkMethods({})
        };
        assert.equal((await vm.refreshProfile()).success, true, "seed an actual previous apply");
        let edit,
            flushes = 0,
            returned = false;
        store.subscribeAction(({ type }) => {
            if (type === "FLUSH_SETTINGS") flushes++;
        });
        const patch = () => store.dispatch("PATCH_SETTINGS", { obj: { showDelay: true } }).catch(() => false);
        if (scenario === "initial failure") edit = patch();
        else
            store.subscribe(({ type, payload }) => {
                // A separate preference edit is queued before Vue runs the TUN watcher.
                if (type === "CHANGE_IS_TUN_ENABLE" && payload.isTun) edit = patch();
            });
        await view.get('[role="switch"]').trigger("click");
        await writing.promise;
        await new Promise(setImmediate);
        const returnedBeforeFlush = returned;
        const busyWhileWriting = view.get('[role="switch"]').attributes("aria-busy");
        await view.get('[role="switch"]').trigger("click");
        assert.equal(clicks, 1);
        assert.equal(await vm.requestProfileToggle("tun", false), false);
        assert.equal(flushes, scenario === "initial failure" ? 1 : 2);
        assert.deepEqual(payloads, [false]);
        if (scenario === "stopping") vm.stopping = true;
        if (scenario === "changed core") vm.coreRunRevision++;
        blocked.resolve();
        const failed = scenario === "write failed" || scenario === "initial failure";
        assert.equal(await edit, !failed);
        const sent = scenario === "accepted" || scenario === "rejected";
        if (sent) {
            await submitted.promise;
            const returnedBeforeCore = returned;
            reply.resolve();
            assert.equal(returnedBeforeCore, false);
        }
        assert.equal(await operation, scenario === "accepted");
        assert.equal(returnedBeforeFlush, false);
        assert.equal(busyWhileWriting, "true");
        assert.equal(vm.proxyBusy, false);
        assert.equal(vm.profileApplyCount, 0);
        assert.deepEqual(payloads, sent ? [false, true] : [false]);
        const enabled = scenario === "accepted" || scenario === "stopping" || scenario === "changed core";
        assert.equal(vm.isTunEnable, enabled);
        assert.equal(view.get('[role="switch"]').attributes("aria-checked"), String(enabled));
        assert.equal(cache.get(keys.IS_TUN), enabled);
        assert.equal(buildStore({ home, storage }).store.state.app.isTunEnable, enabled);
        assert.equal(alerts.length, Number(failed || scenario === "rejected"));
        assert.doesNotMatch(JSON.stringify(alerts), /private fixture/);
        if (!failed)
            assert.equal(yaml.parse(fs.readFileSync(path.join(home, "cfw-settings.yaml"), "utf8")).showDelay, true);
    });
}
