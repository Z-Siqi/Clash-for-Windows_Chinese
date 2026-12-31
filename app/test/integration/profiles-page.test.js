"use strict";

const { mountView } = require("../fixtures/mount-view");

const { homeProvider } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Vue = require("vue");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const moment = require("../../main/src/renderer/core/i18n/moment");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { buildProxyConfig: buildNode } = require("../../main/src/renderer/features/profiles/proxy-editor-config");
const { createRuleEditor } = require("../../main/src/renderer/features/profiles/rule-editor-page");
const { createProfilesPage } = require("../../main/src/renderer/features/profiles/profiles-page");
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
        yaml,
        draggable: require("vuedraggable"),
        ...overrides
    };
}

test("Profiles page profile editor delegates proxy construction with AnyTLS fields intact", () => {
    let state;
    const ProfileEditor = createProfileEditor(
        editorDependencies({
            buildProxyConfig(value) {
                state = value;
                return buildNode(value);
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
    assert.equal(result.content.name, "edge");
    assert.equal(result.content.type, "anytls");
    assert.equal(result.content.password, state.proxyPassword);
    assert.equal(result.content.sni, state.proxySni);
    assert.deepEqual(result.content.alpn, ["h2", "http/1.1"]);
    assert.equal(result.content["min-idle-session"], 3);
    assert.equal(vm.$options.__scopeId, "data-v-f638b328");
    assert.equal(ProfileEditor.__scopeId, "data-v-9e0b3cf4");
});

test("Profiles page rule editor emits MATCH rules and applies serialized rules", async () => {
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
        yaml,
        profileFiles: {
            readProfile: async () => "# rule fixture\nexisting: true\n\nrules: [] # local\n",
            writeProfile: async (...args) => writes.push(args)
        },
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
    assert.deepEqual(yaml.parse(writes[0][2]), {
        existing: true,
        rules: ["DOMAIN,example.test,DIRECT", "MATCH,REJECT"]
    });
    assert.match(writes[0][2], /^# rule fixture\nexisting: true\n\nrules: \[.*\] # local\n$/);
    assert.equal(context.saveBtnText, null);
    assert.equal(RuleEditor.__scopeId, "data-v-459dde1e");
});

test("Profiles page extracted production component renders the profile shell and actionable recovery controls", async () => {
    const selected = [],
        refreshed = [],
        opened = [];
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
    const ProfilesPage = createProfilesPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        moment,
        formatBytes: String,
        draggable: require("vuedraggable"),
        ProfileEditor: EmptyComponent,
        RuleEditor: EmptyComponent,
        Hint: EmptyComponent,
        qrcode: { toDataURL: async () => "data:image/png;base64,test" },
        shortenText: (value) => value,
        confirmOpenExternal() {}
    });
    const actions = [];
    const home = Vue.reactive({
        proxyBusy: false,
        retryProfiles: () => actions.push("retry"),
        openProfilesFolder: () => actions.push("folder")
    });
    const vmView = mountView(ProfilesPage, { store, provide: homeProvider(home) });
    const vm = vmView.vm;
    vm.handleProfileClick = (index) => selected.push(index);
    vm.updateSubscription = (profile) => refreshed.push(profile.time);
    vm.openProfile = (profile) => opened.push(profile.time);

    assert.equal(vmView.attributes("id"), "main-server-view");
    assert.equal(vm.$options.__scopeId, "data-v-820f0efe");
    assert.equal(ProfilesPage.components.QRCodeView.__scopeId, "data-v-2c37fa0d");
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
    home.proxyBusy = true;
    await Vue.nextTick();
    assert.equal(cards[0].attributes("aria-disabled"), "true");
    assert.equal(cards[0].attributes("tabindex"), "-1");
    assert.equal(buttons[0].element.disabled, true);
    assert.equal(vmView.findAll(".list-view > i").length, 20);
});

test("Profiles page production entry delegates to named factories", () => {
    for (const factory of ["createProfileEditor", "createRuleEditor", "createProfilesPage"])
        assertRendererComposition(factory);
    assertRendererComposition("createProfilesPage", [
        'name: "QRCodeView"',
        "confirmInput: function",
        "handleRuleClick: function"
    ]);
});

test("Profiles page updated profile age reacts immediately to language switches and new modification times", async () => {
    const language = Vue.reactive({ index: 0 });
    const labels = createTranslator(() => language.index);
    const profiles = [
        { name: "remote", time: "remote.yaml", url: "https://fixture.test/profile", interval: 1 },
        { name: "local", time: "local.yaml", url: "" }
    ];
    const store = Vuex.createStore({
        state: { app: { profiles: { index: -1, files: profiles }, confData: {}, profilesPath: "virtual-profiles" } },
        getters: { clashAxiosClient: () => ({}) }
    });

    const savedMetadata = JSON.stringify(store.state.app.profiles);
    const Page = createProfilesPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        moment,
        formatBytes: String,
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
    const remoteTime = () => pageView.find(".item-time").classes().includes("item-expired");
    page.profileModificationTimes[profiles[0].time] = Date.now() - 2 * 60 * 60 * 1000;
    await Vue.nextTick();
    assert.equal(remoteTime(), true);
    page.profileModificationTimes[profiles[0].time] = Date.now();
    await Vue.nextTick();
    assert.equal(remoteTime(), false);
    assert.equal(JSON.stringify(store.state.app.profiles), savedMetadata);
});

test("the download form reports incomplete application and a click on the saved card retries without a transfer", async (t) => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale),
            directory = "profiles",
            url = "https://fixture.test/profile";
        const profile = { time: "remote.yaml", url, name: "Remote" };
        let transfers = 0;
        const requests = [],
            dialogs = [];
        const home = Vue.reactive({
            profilesPath: directory,
            coreRunRevision: 1,
            proxyBusy: false,
            profileActivation: null,
            requestProfileSelection: (action) => action(),
            refreshProfile: async ({ candidate }) => {
                requests.push(candidate);
                return requests.length === 1
                    ? { success: false, coreState: "rejected", message: labels.profileCoreUnknown() }
                    : { success: true };
            }
        });
        const store = Vuex.createStore({
            state: {
                app: { profiles: { index: -1, files: [profile] }, settings: {}, confData: {}, profilesPath: directory }
            },
            getters: { clashAxiosClient: () => ({}) }
        });
        const Page = createProfilesPage({
            defineComponent,
            Vuex,
            getLanguage: () => labels,
            moment,
            formatBytes: String,
            downloadProfile: async () => {
                transfers++;
                return { success: true, targetTime: "remote.yaml", targetIndex: 9 };
            },
            showMessageBox: async (dialog) => {
                dialogs.push(dialog);
                return { response: 0 };
            },
            draggable: require("vuedraggable"),
            ProfileEditor: EmptyComponent,
            RuleEditor: EmptyComponent,
            Hint: EmptyComponent,
            qrcode: {},
            shortenText: (value) => value
        });
        const view = mountView(Page, { store, provide: homeProvider(home) });
        t.after(() => view.unmount());
        await view.find("input").setValue(url);
        await view.find(".confirm-left").trigger("click");
        await new Promise(setImmediate);
        assert.equal(view.find("input").element.value, "");
        assert.equal(view.find(".btn-success").exists(), false);
        assert.equal(view.find(".btn-error").exists(), false);
        assert.equal(view.find(".confirm-left").text(), labels.download());
        assert.ok(view.find('[role="status"]').text().includes(labels.profileDownloadIncomplete()));
        assert.equal(dialogs.length, 1);
        assert.deepEqual(requests, [{ time: profile.time, url, directory }]);
        await view.find(".list-item").trigger("click");
        await new Promise(setImmediate);
        assert.equal(transfers, 1);
        assert.equal(requests.length, 2);
        assert.deepEqual(requests[1], requests[0]);
        assert.equal(view.text().includes(labels.profileDownloadIncomplete()), false);
    }
});

test("Profiles marks the running card, names the next startup choice and exposes save-only retry in both languages", async (t) => {
    const style = document.createElement("style");
    style.textContent = fs.readFileSync(
        path.join(__dirname, "../../main/src/renderer/styles/features/profiles/profiles-controls.css"),
        "utf8"
    );
    document.head.append(style);
    t.after(() => style.remove());
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const directory = "virtual";
        const entries = [
            { time: "a.yaml", url: "", name: "A" },
            { time: "b.yaml", url: "", name: "B" }
        ];
        const requests = [];
        const home = Vue.reactive({
            profilesPath: directory,
            coreRunRevision: 1,
            proxyBusy: false,
            profileActivation: {
                phase: "applying",
                pendingTime: "b.yaml",
                runningTime: "a.yaml",
                directory,
                coreRevision: 1
            },
            requestProfileSelection: (action) => action(),
            refreshProfile: async ({ candidate }) => {
                requests.push(candidate);
                return { success: true };
            }
        });
        const store = Vuex.createStore({
            state: { app: { profiles: { index: 0, files: entries }, confData: {}, profilesPath: directory } },
            getters: { clashAxiosClient: () => ({}) }
        });

        const Page = createProfilesPage({
            defineComponent,
            Vuex,
            getLanguage: () => labels,
            moment,
            formatBytes: String,
            draggable: require("vuedraggable"),
            ProfileEditor: EmptyComponent,
            RuleEditor: EmptyComponent,
            Hint: EmptyComponent,
            qrcode: {},
            shortenText: (value) => value
        });
        const view = mountView(Page, { store, provide: homeProvider(home) });
        t.after(() => view.unmount());
        const cards = () => view.findAll(".list-item");
        assert.ok(cards()[0].classes().includes("item-cur"));
        assert.equal(cards()[1].attributes("aria-busy"), "true");
        home.profileActivation = null;
        home.coreRestorePending = true;
        await Vue.nextTick();
        assert.equal(view.get(".cfw-profile-status").text(), labels.loading());
        assert.equal(view.find(".cfw-profile-status button").exists(), false);
        assert.equal(view.find(".item-cur").exists(), false);
        home.profileActivation = { phase: "unknown", directory, coreRevision: 1 };
        await Vue.nextTick();
        assert.ok(view.get(".cfw-profile-status").text().includes(labels.profileCoreUnknown()));
        home.profileActivation = {
            phase: "failed",
            directory,
            coreRevision: 1,
            message: labels.couldNotSwitchProfile()
        };
        await Vue.nextTick();
        assert.ok(view.get(".cfw-profile-status").text().includes(labels.couldNotSwitchProfile()));
        home.profileActivation = null;
        home.coreRestorePending = false;
        await Vue.nextTick();
        assert.ok(view.get(".cfw-profile-status").text().includes(labels.profileCoreUnknown()));
        assert.equal(view.get(".cfw-profile-status button").text(), labels.profileReapplyStartup());
        home.profileActivation = {
            phase: "unsaved",
            runningTime: "b.yaml",
            directory,
            coreRevision: 1,
            message: labels.profileSelectionUnsaved()
        };
        await Vue.nextTick();
        assert.equal(cards()[0].classes().includes("item-cur"), false);
        assert.ok(cards()[1].classes().includes("item-cur"));
        assert.ok(cards()[0].text().includes(labels.profileNextStartup()));
        assert.ok(view.find('[role="status"]').text().includes(labels.profileSelectionUnsaved()));
        const choices = Array.from({ length: 24 }, (_, index) => ({
            name: (index % 2 ? "代理组" : "LongName").repeat(30) + index,
            now: "private"
        }));
        home.profileActivation.unrestored = choices;
        await Vue.nextTick();
        const notice = view.get(".cfw-profile-status");
        const text = notice.get("span");
        for (const choice of choices) assert.ok(text.text().includes(choice.name));
        assert.equal(window.getComputedStyle(text.element).overflowWrap, "anywhere");
        assert.equal(window.getComputedStyle(text.element).overflowY, "auto");
        assert.notEqual(window.getComputedStyle(notice.element).overflowY, "auto");
        assert.equal(text.find("button").exists(), false);
        assert.deepEqual(
            notice.findAll("button").map((button) => button.text()),
            [labels.profileCheckChoices(), labels.profileRetrySave()]
        );
        assert.equal(cards().length, 2);
        delete home.profileActivation.unrestored;
        await Vue.nextTick();
        const retry = view.find(".cfw-profile-status button");
        assert.equal(retry.text(), labels.profileRetrySave());
        await retry.trigger("click");
        assert.deepEqual(requests, [{ time: "b.yaml", url: "", directory, saveOnly: true }]);
        home.profileActivation = {
            ...home.profileActivation,
            phase: "unconfirmed",
            selectionError: labels.couldNotSwitchProfile(),
            message: [labels.couldNotSwitchProfile(), labels.profileSelectionUnknown()].join("\n")
        };
        await Vue.nextTick();
        assert.ok(cards()[1].classes().includes("item-cur"));
        assert.equal(view.find(".cfw-profile-startup").exists(), false);
        assert.equal(view.find(".cfw-profile-status button").exists(), false);
        assert.ok(view.find('[role="status"]').text().includes(labels.profileSelectionUnknown()));
        // A later checked metadata edit can recover the actual disk choice
        // without touching the controller or settling the last rejected click.
        store.state.app.profileSelectionUnconfirmed = false;
        store.state.app.profiles = { index: 1, files: entries };
        const { homePage } = require("../fixtures/home-page");
        const watcher = homePage({
            verifyProfileSource: async () => true,
            profileFiles: { readProfile: async () => "{}" },
            getLanguage: () => labels
        }).watch.profileToReconcile;
        home.$store = store;
        home.profiles = store.state.app.profiles;
        await watcher.call(home, home.profileActivation);
        await Vue.nextTick();
        assert.equal(view.text().includes(labels.profileSelectionUnknown()), false);
        assert.ok(view.find('[role="status"]').text().includes(labels.couldNotSwitchProfile()));
        assert.equal(view.find(".cfw-profile-status button").exists(), false);
        assert.equal(view.find(".cfw-profile-startup").exists(), false);
        assert.ok(cards()[1].classes().includes("item-cur"));
        store.state.app.profiles = { index: 0, files: entries };
        home.profileActivation = {
            ...home.profileActivation,
            phase: "unsaved",
            message: [labels.couldNotSwitchProfile(), labels.profileSelectionUnsaved()].join("\n")
        };
        await Vue.nextTick();
        assert.ok(cards()[0].text().includes(labels.profileNextStartup()));
        assert.equal(view.find(".cfw-profile-status button").text(), labels.profileRetrySave());
        store.state.app.profiles = { index: -1, files: entries };
        await Vue.nextTick();
        assert.equal(view.find(".cfw-profile-startup").exists(), false);
        assert.ok(view.find('[role="status"]').text().includes(labels.profileNoStartup()));
        assert.equal(view.find(".cfw-profile-status button").text(), labels.profileRetrySave());
        store.state.app.profiles = { index: 0, files: [entries[0]] };
        await Vue.nextTick();
        assert.equal(view.text().includes(labels.profileRetrySave()), false);
        assert.equal(view.find(".cfw-profile-status button").text(), labels.profileReapplyStartup());
        assert.ok(view.find('[role="status"]').text().includes(labels.profileCoreUnknown()));
        assert.equal(view.find(".item-cur").exists(), false);
        store.state.app.profiles = { index: 0, files: entries };
        home.profileActivation = { phase: "unknown", directory, coreRevision: 1, message: labels.profileCoreUnknown() };
        await Vue.nextTick();
        assert.equal(view.find(".item-cur").exists(), false);
        assert.equal(view.text().includes(labels.profileRetrySave()), false);
        assert.equal(view.find(".cfw-profile-status button").text(), labels.profileReapplyStartup());
        store.state.app.profileSelectionUnconfirmed = true;
        for (const phase of ["unknown", "failed", "applying"]) {
            home.profileActivation = { phase, directory, coreRevision: 1, message: labels.profileFileChanged() };
            await Vue.nextTick();
            assert.equal(view.find(".cfw-profile-startup").exists(), false);
            assert.equal(view.find(".cfw-profile-status button").exists(), false);
            assert.equal(view.find(".item-cur").exists(), false);
            assert.ok(view.find('[role="status"]').text().includes(labels.profileFileChanged()));
            assert.ok(view.find('[role="status"]').text().includes(labels.profileStartupUnknown()));
        }
        store.state.app.profileSelectionUnconfirmed = false;
        await Vue.nextTick();
        assert.ok(cards()[0].text().includes(labels.profileNextStartup()));
        home.profileActivation = { phase: "applied", directory, runningTime: "a.yaml", coreRevision: 1 };
        await Vue.nextTick();
        assert.equal(view.find(".cfw-profile-status").exists(), false);
        home.coreRunRevision++;
        await Vue.nextTick();
        assert.equal(view.find(".item-cur").exists(), false);
    }
});

test("Profiles waits for a replacement core without hiding its own unconfirmed application", async (t) => {
    const { homePage } = require("../fixtures/home-page");
    const { pageOptions } = require("../fixtures/renderer-pages");
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const directory = "virtual";
        const profiles = { index: 0, files: [{ time: "a.yaml", name: "A" }] };
        const store = Vuex.createStore({
            state: { app: { profiles, profilesPath: directory, confData: {}, isTunEnable: true } },
            getters: { clashAxiosClient: () => ({}) }
        });
        const page = homePage();
        let release;
        const stopped = new Promise((resolve) => {
            release = resolve;
        });
        const requests = [];
        const home = Vue.reactive({
            ...page.data(),
            isInitializing: false,
            profilesPath: directory,
            coreRunRevision: 1,
            profileActivation: { phase: "applied", runningTime: "a.yaml", directory, coreRevision: 1 },
            get coreRestorePending() {
                return page.computed.coreRestorePending.call(this);
            },
            get proxyBusy() {
                return page.computed.proxyBusy.call(this);
            },
            setIsLaunching({ isLaunching }) {
                this.isLaunching = isLaunching;
            },
            setClashStatus({ status }) {
                this.clashStatus = status;
            },
            killClashCore: () => stopped,
            spawnClash: async () => {},
            waitForCoreReady: async () => false,
            refreshProfile: (input) => requests.push(input)
        });
        const pending = page.methods.handlerRestartClash.call(home);
        assert.equal(home.coreRunRevision, 2);
        const { server } = pageOptions(
            labels,
            { store, moment, utilities: { formatBytes: String, shortenText: String } },
            { Hint: EmptyComponent }
        );
        const view = mountView(server, { store, provide: homeProvider(home) });
        t.after(() => view.unmount());
        const notice = () => view.get(".cfw-profile-status");
        assert.equal(home.proxyBusy, true);
        assert.equal(notice().text(), labels.loading());
        assert.equal(notice().find("button").exists(), false);
        assert.equal(view.find(".item-cur").exists(), false);
        release();
        assert.equal(await pending, false);
        await Vue.nextTick();
        assert.ok(notice().text().includes(labels.profileCoreUnknown()));
        assert.equal(notice().get("button").text(), labels.profileReapplyStartup());

        home.isLaunching = true;
        home.profileActivation = { phase: "unknown", directory, coreRevision: 2, startupTunUnconfirmed: true };
        await Vue.nextTick();
        assert.ok(notice().text().includes(labels.profileStartupTunUnknown()));
        home.profileActivation = { phase: "unknown", directory, coreRevision: 2, message: labels.profileCoreUnknown() };
        await Vue.nextTick();
        assert.ok(notice().text().includes(labels.profileCoreUnknown()));
        assert.deepEqual(requests, []);
    }
});

test("the Profiles route downloads a clicked subscription once and follows its selection preference", async () => {
    const { pageOptions } = require("../fixtures/renderer-pages");
    const Router = require("vue-router");
    const { createRendererRouter } = require("../../main/src/renderer/features/renderer-ui/router");
    const directory = "profiles";
    const profile = { time: "remote.yaml", url: "https://example.invalid/new", name: "Remote" };
    const downloads = [],
        candidates = [],
        alerts = [];
    const home = {
        profilesPath: directory,
        coreRunRevision: 1,
        proxyBusy: false,
        requestProfileSelection: (action) => action(),
        refreshProfile: async ({ candidate }) => {
            candidates.push(candidate);
            return { success: true };
        }
    };
    const settings = Vue.reactive({ selectAfterUpdated: false });
    const store = Vuex.createStore({
        state: { app: { profiles: { index: -1, files: [profile] }, settings, confData: {}, profilesPath: directory } },
        getters: { clashAxiosClient: () => ({}) }
    });
    const pages = pageOptions(
        createTranslator(0),
        {
            moment,
            store,
            axios: {
                CancelToken: class {
                    constructor(start) {
                        start(() => {});
                    }
                }
            },
            downloadProfile: async (options) => {
                downloads.push(options);
                return { success: true, targetTime: profile.time };
            }
        },
        { Hint: EmptyComponent }
    );
    function resolveProfiles(pages) {
        const router = createRendererRouter({ Router, pages, history: Router.createMemoryHistory() });
        const page = router.resolve("/home/server").matched.at(-1).components.default;
        assert.equal(page.__scopeId, "data-v-820f0efe");
        return page;
    }
    assert.throws(() => resolveProfiles({ ...pages, server: pages.general }), assert.AssertionError);
    const view = mountView(resolveProfiles(pages), {
        store,
        provide: homeProvider(home),
        globals: { settings, $alert: (dialog) => alerts.push(dialog) }
    });
    for (const select of [false, true]) {
        settings.selectAfterUpdated = select;
        const control = view.findAll(".list-item .icon").find((icon) => icon.text() === "refresh");
        await control.trigger("click");
        await new Promise(setImmediate);
        assert.equal(downloads.length, select ? 2 : 1);
        assert.equal(downloads.at(-1).time, profile.time);
        assert.equal(downloads.at(-1).url, profile.url);
        assert.equal(candidates.length, Number(select));
        assert.equal(alerts.length, 0);
    }
    assert.deepEqual(candidates, [{ time: profile.time, url: profile.url, directory }]);
});
