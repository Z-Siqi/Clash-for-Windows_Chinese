"use strict";

const { mountView } = require("../fixtures/mount-view");

const { homeProvider } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Vue = require("vue");
const Vuex = require("vuex");
const moment = require("../../main/src/renderer/core/i18n/moment");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { createRuleEditor } = require("../../main/src/renderer/features/profiles/rule-editor-page");
const { createServerPage } = require("../../main/src/renderer/features/profiles/server-page");
const { createServerPageWorkflow } = require("../../main/src/renderer/features/profiles/server-page-workflow");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");

const EmptyComponent = {
    render() {
        return require("vue").h("span", this.$slots.default?.());
    }
};
const labels = new Proxy({}, { get: (_target, key) => () => String(key) });

function editorDependencies(overrides = {}) {
    return {
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        buildProxyConfig: (value) => value,
        profileFiles: { readProfile: async () => "{}", writeProfile: async () => {} },
        path,
        yaml: { parse: () => ({}), stringify: JSON.stringify },
        draggable: require("vuedraggable"),
        ...overrides
    };
}

test("Server page: profile editor delegates proxy construction with AnyTLS fields intact", () => {
    let state;
    const ProfileEditor = createProfileEditor(
        editorDependencies({
            buildProxyConfig(value) {
                state = value;
                return { name: value.proxyName, type: value.proxyType };
            }
        })
    );
    const AppendProxyView = ProfileEditor.components.AppendProxyView;
    const vmView = mountView(AppendProxyView, { props: { type: 1 } });
    const vm = vmView.vm;
    Object.assign(vm, {
        proxyType: "anytls",
        proxyName: "edge",
        proxyServer: "server.test",
        proxyPort: 443,
        proxyPassword: "secret",
        proxySni: "sni.test",
        proxyAlpn: "h2,http/1.1",
        proxyIdleSessionCheckInterval: 11,
        proxyIdleSessionTimeout: 22,
        proxyMinIdleSession: 3
    });

    vm.confirmInput();
    const [[result]] = vmView.emitted("inputDone");

    assert.equal(state.proxyType, "anytls");
    assert.equal(state.proxySni, "sni.test");
    assert.equal(state.proxyAlpn, "h2,http/1.1");
    assert.equal(state.proxyIdleSessionCheckInterval, 11);
    assert.equal(state.proxyIdleSessionTimeout, 22);
    assert.equal(state.proxyMinIdleSession, 3);
    assert.deepEqual(result.content, { name: "edge", type: "anytls" });
    assert.equal(vm.$options.__scopeId, "data-v-f638b328");
    assert.equal(ProfileEditor.__scopeId, "data-v-9e0b3cf4");
});

test("Server page: rule editor emits MATCH rules and applies serialized rules", async () => {
    const writes = [];
    const RuleEditor = createRuleEditor({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        moment: () => ({
            locale() {
                return this;
            },
            fromNow: () => "now"
        }),
        yaml: { parse: () => ({ existing: true }), stringify: JSON.stringify },
        profileFiles: { readProfile: async () => "{}", writeProfile: async (...args) => writes.push(args) },
        path,
        lodash: { debounce: (callback) => callback },
        notify() {},
        cloneJson: (value) => JSON.parse(JSON.stringify(value)),
        schedule: (callback) => callback()
    });
    const RuleAlterView = RuleEditor.components.RuleAlterView;
    const alterView = mountView(RuleAlterView, { props: { profileName: "profile.yml" } });
    const alter = alterView.vm;

    alter.selectedType = "MATCH";
    alter.selectedGroup = "DIRECT";
    alter.inputDone();
    const [[emitted]] = alterView.emitted("done");
    assert.deepEqual(emitted, { type: "MATCH", payload: "", proxy: "DIRECT" });
    assert.equal(alter.$options.__scopeId, "data-v-eea841c4");

    const context = {
        profilesPath: "profiles",
        profileName: "profile.yml",
        memoryData: [
            { type: "DOMAIN", payload: "example.test", proxy: "DIRECT", params: "" },
            { type: "MATCH", payload: "", proxy: "REJECT", params: "" }
        ],
        saveBtnText: "Save",
        $emit() {}
    };
    const edited = context.memoryData;
    context.refreshFilteredRules = () => {};
    context.refreshProviders = async () => {};
    await RuleEditor.methods.loadData.call(context);
    context.memoryData = edited;
    await RuleEditor.methods.applyRules.call(context);
    assert.deepEqual(JSON.parse(writes[0][2]).rules, ["DOMAIN,example.test,DIRECT", "MATCH,REJECT"]);
    assert.equal(context.saveBtnText, null);
    assert.equal(RuleEditor.__scopeId, "data-v-459dde1e");
});

test("Server page: extracted production component renders the profile shell and actionable recovery controls", async () => {
    const selected = [],
        refreshed = [],
        opened = [];
    const workflow = {
        data: () => ({
            editProfileName: "",
            editProfileType: -1,
            inputFocus: false,
            subUrl: "",
            qrcodeURL: "",
            loadingProfileIndex: [],
            profileCancellations: {},
            busy: false
        }),
        computed: {
            profiles: {
                get() {
                    return this.pfs.files || [];
                },
                set() {}
            },
            getBtnClass: () => ({ confirm: true }),
            getBtnText: () => "download",
            profileSwitchBlocked() {
                return this.busy;
            }
        },
        methods: {
            pasteURL() {},
            parseDomain: (value) => value || "local",
            parseTime: () => "now",
            isProifleExpired: () => false,
            subInfoArr: () => null,
            handleProfileClick(index) {
                selected.push(index);
            },
            refreshProfile(profile) {
                refreshed.push(profile.time);
            },
            openProfile(profile) {
                opened.push(profile.time);
            },
            handleProfileRightClick() {},
            dropProfile() {},
            dragOverProfile() {},
            handleURLConfirm() {},
            handleDownload() {},
            handleUpdateAllProfiles() {},
            handleImport() {},
            handleDragStart() {},
            handleDragEnd() {}
        },
        beforeRouteEnter() {},
        beforeRouteLeave() {}
    };
    const store = Vuex.createStore({
        state: { app: { clashPath: "", profiles: { index: -1, files: [] }, confData: {}, profilesPath: "" } },
        getters: { clashAxiosClient: () => ({}) },
        mutations: {
            CHANGE_PROFILES() {},
            CHANGE_PROFILES_INDEX() {},
            CHANGE_PROFILE() {},
            APPEND_PROFILE() {},
            DELETE_PROFILE() {}
        }
    });
    const ServerPage = createServerPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        getLanguageIndex: () => 1,
        workflow,
        draggable: require("vuedraggable"),
        ProfileEditor: EmptyComponent,
        RuleEditor: EmptyComponent,
        Hint: EmptyComponent,
        qrcode: { toDataURL: async () => "data:image/png;base64,test" },
        shortenText: (value) => value,
        confirmOpenExternal() {}
    });
    const actions = [];
    const vmView = mountView(ServerPage, {
        store,
        provide: homeProvider({
            proxyBusy: false,
            retryProfiles: () => actions.push("retry"),
            openProfilesFolder: () => actions.push("folder")
        })
    });
    const vm = vmView.vm;

    assert.equal(vmView.attributes("id"), "main-server-view");
    assert.equal(vm.$options.__scopeId, "data-v-820f0efe");
    assert.equal(ServerPage.components.QRCodeView.__scopeId, "data-v-2c37fa0d");
    assert.equal(vmView.find(".cfw-profile-recovery").exists(), false, "healthy profiles retain the ordinary layout");
    store.state.app.profilesRecovery = { unavailable: true, code: "CFW_PROFILES_READ_PERMISSION" };
    await Vue.nextTick();
    assert.equal(vmView.find(".cfw-profile-recovery h2").text(), "profilesRecoveryTitle");
    assert.equal(vmView.find(".cfw-profile-recovery p").text(), "profilesUnavailable");
    assert.equal(vmView.find(".cfw-profile-recovery").text().includes("CFW_PROFILES"), false);
    const buttons = vmView.findAll(".cfw-profile-recovery-actions button");
    assert.deepEqual(
        buttons.map((button) => button.text()),
        ["profilesRetry", "profilesOpenFolder"]
    );
    await buttons[0].trigger("click");
    await buttons[1].trigger("click");
    assert.deepEqual(actions, ["retry", "folder"]);
    store.state.app.profiles.files = [
        { time: "remote.yml", name: "Remote", url: "https://fixture.invalid/profile" },
        { time: "local.yml", name: "Local", url: "" }
    ];
    await Vue.nextTick();
    const cards = vmView.findAll(".list-item");
    assert.equal(cards.length, 2);
    assert.equal(cards[0].attributes("role"), "button");
    assert.equal(cards[0].attributes("aria-disabled"), "false");
    await cards[0].trigger("keydown", { key: "Enter" });
    await cards[1].trigger("keydown", { key: " " });
    assert.deepEqual(selected, [0, 1]);
    await cards[0].find(".item-icon").trigger("click");
    await cards[1].find(".item-icon").trigger("click");
    assert.deepEqual(refreshed, ["remote.yml"]);
    assert.deepEqual(opened, ["local.yml"]);
    assert.deepEqual(selected, [0, 1], "inline actions must not also select the card");
    vm.busy = true;
    await Vue.nextTick();
    assert.equal(cards[0].attributes("aria-disabled"), "true");
    assert.equal(cards[0].attributes("tabindex"), "-1");
    assert.equal(buttons[0].element.disabled, true);
    assert.equal(vmView.findAll(".list-view > i").length, 20);
});

test("Server page: production entry delegates to named factories", () => {
    for (const factory of ["createProfileEditor", "createRuleEditor", "createServerPage"])
        assertRendererComposition(factory);
    assertRendererComposition("createServerPage", [
        'name: "QRCodeView"',
        "confirmInput: function",
        "handleRuleClick: function"
    ]);
});

test("Server page: updated profile age reacts immediately to language switches and new modification times", async () => {
    const language = Vue.reactive({ index: 0 });
    const labels = createTranslator(() => language.index);
    const profiles = [
        { name: "remote", time: "remote.yaml", url: "https://fixture.test/profile" },
        { name: "local", time: "local.yaml", url: "" }
    ];
    const store = Vuex.createStore({
        state: { app: { profiles: { index: -1, files: profiles }, confData: {}, profilesPath: "virtual-profiles" } },
        getters: { clashAxiosClient: () => ({}) }
    });
    const workflow = createServerPageWorkflow({ labels, getLanguage: () => labels, moment, formatBytes: String });
    const savedMetadata = JSON.stringify(store.state.app.profiles);
    const Page = createServerPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        workflow,
        draggable: require("vuedraggable"),
        ProfileEditor: EmptyComponent,
        RuleEditor: EmptyComponent,
        Hint: EmptyComponent,
        qrcode: {},
        shortenText: (value) => value
    });
    const pageView = mountView(Page, { store, provide: homeProvider() });
    const page = pageView.vm;
    page.now = moment("2026-10-22T12:00:00Z");
    page.profileModificationTimes = Object.fromEntries(
        profiles.map((profile) => [profile.time, page.now.clone().subtract(5, "minutes").valueOf()])
    );
    const visible = () => pageView.findAll(".item-time").map((row) => row.text().trim());
    const origins = () => pageView.findAll(".item-name-bottom > span:first-child").map((row) => row.text().trim());
    for (const [index, expected] of [
        [1, "(5 minutes ago)"],
        [0, "(5 分钟前)"],
        [1, "(5 minutes ago)"]
    ]) {
        language.index = index;
        await Vue.nextTick();
        assert.deepEqual(visible(), [expected, expected]);
        assert.deepEqual(origins(), ["fixture.test", index === 0 ? "本地文件" : "local file"]);
    }
    page.profileModificationTimes[profiles[0].time] = page.now.clone().subtract(30, "seconds").valueOf();
    await Vue.nextTick();
    assert.deepEqual(visible(), ["(a few seconds ago)", "(5 minutes ago)"]);
    language.index = 0;
    await Vue.nextTick();
    assert.deepEqual(visible(), ["(几秒前)", "(5 分钟前)"]);
    page.profileModificationTimes[profiles[1].time] = 0;
    await Vue.nextTick();
    assert.deepEqual(visible(), ["(几秒前)", "(文件不存在)"]);
    language.index = 1;
    await Vue.nextTick();
    assert.deepEqual(visible(), ["(a few seconds ago)", "(missing file)"]);
    assert.deepEqual(origins(), ["fixture.test", "local file"]);
    assert.equal(JSON.stringify(store.state.app.profiles), savedMetadata);
});
