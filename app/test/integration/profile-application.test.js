"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const yaml = require("../../main/node_modules/yaml");
const { bundledRefresh } = require("../fixtures/bundled-refresh");
const { buildStore } = require("../fixtures/renderer-store");
const { profilePage } = require("../fixtures/profile-pages");
const { rendererLanguage } = require("../fixtures/renderer-harness");

test("Core can accept a payload while the production mode and macOS DNS clients both report failure", async () => {
    const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
    const { createAppActions } = require("../../main/src/renderer/features/application-state/actions");
    const { dnsFixture } = require("../fixtures/mac-dns");
    const { homePage } = require("../fixtures/home-page");
    const { setMode } = createAppActions({ path });
    for (const rejection of [false, true]) {
        const calls = [];
        const { setDns } = dnsFixture(async () => {
            calls.push("dns");
            return { success: false, output: "private output" };
        }).connect().helpers;
        const model = {
            profilesPath: "fixture",
            profiles: { index: 0, files: [{ time: "example.yml", mode: "rule" }] },
            confData: {},
            settings: { proxyCore: "mihomo" },
            menuItems: [],
            isUserDNSChanged: true,
            clashApi: {
                putConfig: async () => {
                    calls.push("accepted");
                    return { status: 204 };
                },
                patchConfig: async () => {
                    calls.push("mode");
                    if (rejection) throw Error("private PATCH");
                    return { status: 400 };
                }
            },
            setMode(payload) {
                return setMode({ commit: () => calls.push("commit"), getters: this, state: this }, payload);
            },
            switchMode: homePage().methods.switchMode,
            setCurrentProfilePayload({ payload }) {
                this.currentProfilePayload = payload;
            },
            setMenuItems() {},
            killSpawned() {
                calls.push("stop");
            }
        };
        const result = await refreshProfile(model, {
            platform: "darwin",
            yaml,
            setDns,
            readProfileSource: async () => "tun: {enable: true, auto-detect-interface: true, dns-hijack: ['any:53']}",
            profileNetworkEffects: {},
            messages: {},
            onProfileApplied: () => calls.push("complete")
        });
        assert.deepEqual(calls, ["accepted", "mode", "dns", "stop"]);
        assert.equal(result.success, false);
        assert.equal(result.coreState, "accepted");
        assert.deepEqual(result.failedEffects, ["mode", "dns"]);
        assert.match(result.message, /mode/);
        assert.match(result.message, /DNS/);
        assert.doesNotMatch(result.message, /private/);
        assert.equal(model.isUserDNSChanged, true);
        assert.equal(model.currentProfilePayload.tun.enable, true);
    }
});

test("Application: production refresh adapter reads disk, applies config, updates state and restores selection", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-app-"));
    try {
        fs.writeFileSync(path.join(home, "profile.yaml"), "proxies: []\nproxy-groups: []\nrules: []\n");
        const events = [];
        const model = {
            profilesPath: home,
            profiles: {
                index: 0,
                files: [{ time: "profile.yaml", mode: "direct", selected: [{ name: "group", now: "DIRECT" }] }]
            },
            confData: { ipv6: false, "log-level": "warning" },
            settings: {},
            menuItems: [{ path: "/home/provider" }],
            clashApi: {
                async putConfig(body) {
                    events.push("apply");
                    assert.equal(yaml.parse(body.payload)["log-level"], "warning");
                    return { status: 204 };
                },
                async selectProxy() {
                    events.push("select");
                }
            },
            setCurrentProfilePayload({ payload }) {
                this.payload = payload;
            },
            setMenuItems({ items }) {
                this.menuItems = items;
            },
            resetDNS() {
                events.push("resetDNS");
            },
            switchMode(mode) {
                events.push(mode);
            },
            killSpawned() {
                events.push("stopTAP");
            }
        };
        const refresh = bundledRefresh("linux");
        assert.equal((await refresh.call(model)).success, true);
        assert.deepEqual(events, ["apply", "select", "direct", "resetDNS", "stopTAP"]);
        assert.equal(model.menuItems.length, 0);
        assert.deepEqual(model.payload.rules, []);
        fs.writeFileSync(path.join(home, "profile.yaml"), "[broken");
        const previous = events.length;
        assert.equal((await refresh.call(model)).success, false);
        assert.equal(events.length, previous);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

for (const locale of [0, 1]) {
    test(`Application: locale ${locale} reports YAML syntax errors and clears failed selection via the click handler`, async (t) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-selection-"));
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        fs.writeFileSync(path.join(home, "list.yml"), "index: -1\nfiles:\n  - time: broken.yaml\n");
        fs.writeFileSync(path.join(home, "broken.yaml"), "proxy-groups: [\n");
        const { store } = buildStore({ home });
        await store.dispatch("LOAD_PROFILES");
        let apiCalls = 0;
        const parent = {
            profilesPath: home,
            get profiles() {
                return store.state.app.profiles;
            },
            settings: {},
            confData: {},
            clashApi: {
                putConfig() {
                    apiCalls++;
                    throw Error("invalid YAML must not reach the core");
                }
            }
        };
        parent.refreshProfile = bundledRefresh("linux", locale).bind(parent);
        const dialogs = [];
        const page = profilePage({ store, parent, dialogs, locale });
        await page.handleProfileClick(0);
        assert.equal(apiCalls, 0);
        assert.equal(dialogs.length, 1);
        assert.equal(dialogs[0].message, rendererLanguage()(locale).couldNotSwitchProfile());
        const labels = rendererLanguage()(locale);
        assert.ok(dialogs[0].detail.includes(labels.profileInvalidYaml()));
        assert.equal(store.state.app.profiles.index, -1);
        assert.equal(page.loadingProfileIndex.length, 0);
        fs.writeFileSync(path.join(home, "broken.yaml"), "not a configuration");
        await page.handleProfileClick(0);
        assert.equal(dialogs.length, 2);
        assert.equal(dialogs[1].detail, labels.profileApplyError({ reason: labels.profileNotMapping(), location: "" }));
        assert.equal(apiCalls, 0);
        assert.equal(store.state.app.profiles.index, -1);
        assert.equal(page.loadingProfileIndex.length, 0);
    });

    test(`Application: locale ${locale} reports a missing TAP interface with the real translations`, async (t) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-tap-message-"));
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        fs.writeFileSync(path.join(home, "profile.yaml"), "dns:\n  enable: true\n  listen: 0.0.0.0:53\n");
        const result = await bundledRefresh("win32", locale).call({
            profilesPath: home,
            profiles: { index: 0, files: [{ time: "profile.yaml" }] },
            settings: { legacyTapMode: "enabled" },
            detectInterfaceName() {},
            finalInterfaceName: "",
            clashApi: {
                putConfig() {
                    throw Error("must not apply without an interface");
                }
            }
        });
        assert.equal(result.success, false);
        assert.equal(result.message, rendererLanguage()(locale).modeTAPEnableNoINthisYAML());
        assert.match(result.message, locale === 0 ? /接口名称/ : /interface-name/);
    });
}

test("Application: unexpected refresh failures are visible and cannot leave a false selection", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-refresh-failure-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.writeFileSync(path.join(home, "list.yml"), "index: -1\nfiles:\n  - time: profile.yaml\n");
    const { store } = buildStore({ home });
    await store.dispatch("LOAD_PROFILES");
    for (const fail of [
        () => {
            throw Error("refresh initialization failed");
        },
        () => Promise.reject(Error("refresh initialization failed"))
    ]) {
        const dialogs = [];
        const page = profilePage({ store, parent: { refreshProfile: fail }, dialogs });
        await page.handleProfileClick(0);
        assert.equal(dialogs.length, 1);
        assert.equal(dialogs[0].type, "error");
        assert.equal(dialogs[0].detail, rendererLanguage()(1).profileCoreUnknown());
        assert.ok(!JSON.stringify(dialogs).includes("refresh initialization failed"));
        assert.equal(store.state.app.profiles.index, -1);
        assert.equal(page.loadingProfileIndex.length, 0);
    }
});
