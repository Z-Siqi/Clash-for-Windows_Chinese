"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const cloneDeep = require("../../main/node_modules/lodash/cloneDeep");
const { buildStore } = require("../fixtures/renderer-store");
const { createGlobalMixin } = require("../../main/src/renderer/entry/global-mixin");
const Vuex = require("vuex");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function temporary(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-store-app-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.writeFileSync(path.join(home, "list.yml"), "files: []\nindex: -1");
    return home;
}

test("Application: real Vuex and production module wiring persist settings and profile changes across restart", async (t) => {
    const home = temporary(t);
    const { store } = buildStore({ home });
    const model = {
        get sts() {
            return store.state.app.settings;
        },
        patchSettings: (payload) => store.dispatch("PATCH_SETTINGS", payload),
        reportSettingsSaveFailure() {
            throw Error("unexpected settings failure");
        }
    };
    const mixin = createGlobalMixin({ Vuex, cloneDeep, fs, path, yaml, modifyState: {}, setLanguageIndex() {} });
    const getter = mixin.computed;
    store.commit("SET_SETTINGS_OBJECT", { obj: { proxyCore: "clash", randomMixedPort: true, language: 0 } });
    const first = getter.settings.call(model),
        second = getter.settings.call(model);
    first.proxyCore = "mihomo";
    second.randomMixedPort = false;
    first.connProxyDisconnect = false;
    await store.dispatch("FLUSH_SETTINGS");
    await store.dispatch("LOAD_PROFILES");
    await store.dispatch("APPEND_PROFILE", {
        profile: { time: "one.yaml", selected: [{ name: "group", now: "DIRECT" }] }
    });
    await store.dispatch("CHANGE_PROFILES_INDEX", { index: 0 });
    await store.dispatch("CHANGE_PROFILE", {
        index: 0,
        profile: { ...store.state.app.profiles.files[0], mode: "direct" }
    });
    const restarted = buildStore({ home }).store;
    const loader = mixin.methods;
    await loader.loadSettings.call({
        $store: restarted
    });
    await restarted.dispatch("LOAD_PROFILES");
    assert.equal(restarted.state.app.settings.proxyCore, "mihomo");
    assert.equal(restarted.state.app.settings.randomMixedPort, false);
    assert.equal(restarted.state.app.settings.connProxyDisconnect, false);
    assert.equal(restarted.state.app.settings.language, 0);
    assert.equal(restarted.state.app.profiles.files[0].mode, "direct");
    assert.equal(restarted.state.app.profiles.index, 0);
    assert.equal(restarted.state.app.profiles.files[0].selected[0].now, "DIRECT");
    assert.equal(await restarted.dispatch("getParserLogPath"), path.join(home, "cfw-parser.log"));
    assert.equal(await restarted.dispatch("getScriptLogPath"), path.join(home, "cfw-script.log"));
});

test("an unconfirmed GUI edit does not claim the file stayed unchanged", async (t) => {
    for (const locale of ["zh-CN", "en-US"])
        for (const published of [false, true])
            await t.test(locale + (published ? " lost reply" : " refused write"), async (t) => {
                const home = temporary(t);
                const file = path.join(home, "cfw-settings.yaml");
                fs.writeFileSync(file, "proxyCore: clash\nmixinText: prior\n");
                const { store } = buildStore({
                    home,
                    fileSystem: {
                        ...fs,
                        promises: {
                            ...fs.promises,
                            async rename(from, to) {
                                if (published) await fs.promises.rename(from, to);
                                throw Object.assign(Error("private failure"), { code: "EACCES" });
                            }
                        }
                    }
                });
                await store.dispatch("LOAD_SETTINGS");
                const notices = [];
                const mixin = createGlobalMixin({ Vuex, cloneDeep, getLanguage: () => createTranslator(locale) });
                const view = {
                    get sts() {
                        return store.state.app.settings;
                    },
                    patchSettings: (payload) => store.dispatch("PATCH_SETTINGS", payload),
                    reportSettingsSaveFailure: mixin.methods.reportSettingsSaveFailure,
                    $alert: async ({ content }) => notices.push(content)
                };
                const settings = mixin.computed.settings.call(view);
                settings.mixinText = "edited";
                await assert.rejects(store.dispatch("FLUSH_SETTINGS"), { code: "CFW_SETTINGS_PERSIST_FAILED" });
                await new Promise(setImmediate);
                assert.equal(settings.mixinText, "prior");
                assert.equal(notices.length, 1);
                assert.doesNotMatch(notices[0], /private|edited|prior|已保留|have been kept/i);
                assert.ok(!notices[0].includes(home));
                assert.match(
                    notices[0],
                    locale === "zh-CN" ? /无法确认.*权限.*重新打开/ : /confirm.*permissions.*reopen/i
                );
                const restarted = buildStore({ home }).store;
                await restarted.dispatch("LOAD_SETTINGS");
                assert.equal(restarted.state.app.settings.mixinText, published ? "edited" : "prior");
                assert.equal(restarted.state.app.settings.proxyCore, "clash");
            });
});

test("Application: failed settings and profiles writes leave Vuex and saved files unchanged", async (t) => {
    const home = temporary(t);
    const { store } = buildStore({
        home,
        fileSystem: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename() {
                    throw Error("disk locked");
                }
            },
            renameSync() {
                throw Error("disk locked");
            }
        }
    });
    store.commit("SET_SETTINGS_OBJECT", { obj: { proxyCore: "clash" } });
    await store.dispatch("LOAD_PROFILES");
    await assert.rejects(store.dispatch("SAVE_SETTINGS_OBJECT", { obj: { proxyCore: "mihomo" } }), {
        code: "CFW_SETTINGS_PERSIST_FAILED"
    });
    assert.equal(store.state.app.settings.proxyCore, "clash");
    await assert.rejects(() => store.dispatch("APPEND_PROFILE", { profile: { time: "new.yaml" } }), {
        code: "CFW_PROFILES_WRITE_IO"
    });
    assert.equal(store.state.app.profiles.files.length, 0);
    assert.equal(yaml.parse(fs.readFileSync(path.join(home, "list.yml"), "utf8")).files.length, 0);
    assert.deepEqual(fs.readdirSync(home), ["list.yml"]);
});

test("asynchronous profile actions serialize rapid edits and publish only after a durable replacement", async (t) => {
    const home = temporary(t);
    let entered, release;
    const started = new Promise((resolve) => {
        entered = resolve;
    });
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async rename(from, to) {
                if (path.basename(to) === "list.yml") {
                    entered();
                    await gate;
                }
                return fs.promises.rename(from, to);
            }
        }
    };
    const { store } = buildStore({ home, fileSystem });
    await store.dispatch("LOAD_PROFILES");
    const first = store.dispatch("APPEND_PROFILE", { profile: { time: "1.yml" } });
    const second = store.dispatch("APPEND_PROFILE", { profile: { time: "2.yml" } });
    await started;
    assert.equal(store.state.app.profiles.files.length, 0);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(
        store.state.app.profiles.files.map((profile) => profile.time),
        ["1.yml", "2.yml"]
    );
    assert.deepEqual(
        yaml.parse(fs.readFileSync(path.join(home, "list.yml"), "utf8")).files.map((profile) => profile.time),
        ["1.yml", "2.yml"]
    );
});

test("asynchronous removal preserves profile bytes and selection when index replacement fails", async (t) => {
    const home = temporary(t);
    fs.writeFileSync(path.join(home, "list.yml"), "files: [{time: '1.yml'}, {time: '2.yml'}]\nindex: 1");
    fs.writeFileSync(path.join(home, "1.yml"), "preserve user bytes");
    let fail = true;
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async rename(from, to) {
                if (fail && path.basename(to) === "list.yml")
                    throw Object.assign(Error("private diagnostic"), { code: "EPERM" });
                return fs.promises.rename(from, to);
            }
        }
    };
    const { store } = buildStore({ home, fileSystem });
    await store.dispatch("LOAD_PROFILES");
    await assert.rejects(() => store.dispatch("DELETE_PROFILE", { index: 0 }), {
        code: "CFW_PROFILES_WRITE_PERMISSION"
    });
    assert.equal(fs.readFileSync(path.join(home, "1.yml"), "utf8"), "preserve user bytes");
    assert.equal(store.state.app.profiles.index, 1);
    assert.equal(store.state.app.profiles.files.length, 2);
    fail = false;
    await store.dispatch("DELETE_PROFILE", { index: 0 });
    assert.equal(store.state.app.profiles.index, 0);
    assert.equal(store.state.app.profiles.files[0].time, "2.yml");
    assert.equal(fs.existsSync(path.join(home, "1.yml")), false);
});

test("Application: DHCP raw identities and long identity tokens persist independently across restart", (t) => {
    const home = temporary(t),
        first = buildStore({ home });
    const token = "a".repeat(64);
    first.store.commit("SET_ROUTER_HIJACK_MAC_ADDRESSES", { addresses: [token, "legacy-client"] });
    first.store.commit("SET_ROUTER_HIJACK_IDENTITY_TOKENS", { tokens: [token] });
    const restarted = buildStore({ home, storage: first.storage }).store;
    assert.deepEqual(Array.from(restarted.state.app.routerHijackMacAddresses), [token, "legacy-client"]);
    assert.deepEqual(Array.from(restarted.state.app.routerHijackIdentityTokens), [token]);
});

test("Application: SSID overrides remain temporary; ordinary TUN/mixin preferences restore", (t) => {
    const home = temporary(t);
    const h = buildStore({ home });
    h.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: true });
    h.store.commit("CHANGE_IS_MIXIN_ENABLE", { isMixin: true });
    h.store.commit("SET_IS_SYSTEM_PROXY_ON", { isOn: true });
    h.store.commit("SET_MATCHED_SSID", { ssid: "temporary-network" });
    h.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: false });
    h.store.commit("CHANGE_IS_MIXIN_ENABLE", { isMixin: false });
    h.store.commit("SET_IS_SYSTEM_PROXY_ON", { isOn: false });
    assert.equal(h.modifyState.isTun, false);
    assert.equal(h.modifyState.isMixin, false);
    const restarted = buildStore({ home, storage: h.storage }).store;
    assert.equal(restarted.state.app.isTunEnable, true);
    assert.equal(restarted.state.app.isMixinEnable, true);
    assert.equal(restarted.state.app.isSystemProxyOn, true);
});

test("Application: Vuex uses semantic API and changes mode only after successful responses", async (t) => {
    const home = temporary(t);
    let code = 204;
    const requests = [];
    const controllerApi = createClashApi({
        getClient: () => ({
            patch: async (url, data) => {
                requests.push([url, data]);
                return { status: code };
            },
            get: async () => ({ status: 200, data: { mode: "global" } })
        })
    });
    const { store } = buildStore({ home, controllerApi });
    store.commit("SET_CONF_DATA", { data: { "external-controller": "127.0.0.1:12345", "mixed-port": 7891 } });
    await store.dispatch("setMode", { mode: "direct" });
    assert.equal(store.state.app.mode, "direct");
    code = 500;
    await store.dispatch("setMode", { mode: "rule" });
    assert.equal(store.state.app.mode, "direct");
    await store.dispatch("getMode");
    assert.equal(store.state.app.mode, "global");
    assert.equal(requests[0][0], "/configs");
    assert.deepEqual(requests[0][1], { mode: "direct" });
    assert.equal(store.getters.mixedPort, 7891);
    assert.equal(store.getters.controllerPort, 12345);
});

test("real Vuex settings actions hold publication through async replacement and merge rapid patches", async (t) => {
    const home = temporary(t);
    let entered, release;
    const pending = new Promise((resolve) => {
            entered = resolve;
        }),
        gate = new Promise((resolve) => {
            release = resolve;
        });
    const { store } = buildStore({
        home,
        fileSystem: {
            ...fs,
            writeFileSync() {
                throw Error("synchronous settings IO");
            },
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (path.basename(to) === "cfw-settings.yaml") {
                        entered();
                        await gate;
                    }
                    return fs.promises.rename(from, to);
                }
            }
        }
    });
    store.commit("SET_SETTINGS_OBJECT", { obj: { first: 0, second: 0, proxyCore: "clash" } });
    const first = store.dispatch("PATCH_SETTINGS", { obj: { first: 1 } }),
        second = store.dispatch("PATCH_SETTINGS", { obj: { second: 2 } });
    await pending;
    assert.equal(store.state.app.settings.first, 0);
    assert.equal(store.state.app.settings.second, 0);
    release();
    await Promise.all([first, second, store.dispatch("FLUSH_SETTINGS")]);
    assert.equal(store.state.app.settings.first, 1);
    assert.equal(store.state.app.settings.second, 2);
    const saved = yaml.parse(await fs.promises.readFile(path.join(home, "cfw-settings.yaml"), "utf8"));
    assert.deepEqual(saved, { first: 1, second: 2, proxyCore: "clash" });
});
