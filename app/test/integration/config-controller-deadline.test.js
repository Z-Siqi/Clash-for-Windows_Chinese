"use strict";

const { mountView } = require("../fixtures/mount-view");

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Vue = require("vue");
const yaml = require("../../main/node_modules/yaml");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const { CommonJsScriptLoader } = require("../../main/src/workers/utility/core/runtime/commonjs-script-loader");
const scriptLoader = new CommonJsScriptLoader();
const { homePage } = require("../fixtures/home-page");
const { createAxiosClient } = require("../../main/src/shared/core/network/clash-clients");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");
const { createClashApiClient } = require("../../main/src/renderer/core/native/clash-api-client");
const { registerClashApiIpc } = require("../../main/src/main/entry/register-clash-api-ipc");
const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");

function controllerClient(transport) {
    const host = createClashApi({ getClient: () => transport });
    const sender = { mainFrame: {} },
        event = { sender, senderFrame: sender.mainFrame };
    let handler;
    registerClashApiIpc({
        ipcMain: {
            on() {},
            handle(_channel, action) {
                handler = action;
            }
        },
        getMainWindow: () => ({ webContents: sender }),
        clashApi: host
    });
    return createClashApiClient({
        isReady: () => true,
        ipcRenderer: {
            invoke: (_channel, operation, request) => handler(event, operation, request),
            send() {}
        }
    });
}

async function checkToggleDeadline(t, scenario) {
    let enabled = false,
        entered;
    const writes = [],
        timers = new Set();
    const server = http.createServer((request, response) => {
        if (request.method === "GET") {
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ connections: [] }));
            return;
        }
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk) => {
            body += chunk;
        });
        request.on("end", () => {
            const config = yaml.parse(JSON.parse(body).payload);
            const next = (scenario.kind === "tun" ? config.tun?.enable : config.dns?.enable) === true,
                changed = next !== enabled;
            enabled = next;
            writes.push(next);
            if (scenario.kind === "mixin") assert.equal(config.tun?.enable === true, false);
            entered?.();
            const reply = () => {
                response.writeHead(204);
                response.end();
            };
            // Model a slow core reload after the PUT is accepted, independently
            // of script execution and without relying on fake HTTP timers.
            // No operating-system proxy, adapter, DNS or routing state is changed.
            if (changed) timers.add(setTimeout(reply, 10200));
            else reply();
        });
    });
    t.after(
        () =>
            new Promise((resolve) => {
                for (const timer of timers) clearTimeout(timer);
                server.close(resolve);
                server.closeAllConnections?.();
            })
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const transport = createAxiosClient({ axios, controllerPort: server.address().port });
    transport.defaults.httpAgent = createLoopbackHttpAgent(t);
    const api = controllerClient(transport);
    const alerts = [],
        page = homePage({
            runtimeProcess: { platform: "win32", arch: "x64" },
            refreshRendererProfile: refreshProfile,
            getLanguage: () => createTranslator(1),
            profileFiles: { readProfile: async () => "rules: []\n" },
            profileNetworkEffects: { hasTap: async () => false },
            prepareMixin: async () => {},
            runMixin: async (payload) => scriptLoader.load(scenario.settings.mixinCode).parse(payload)
        });
    const vmView = mountView({
        render: () => null,
        data: () => ({
            ...page.data(),
            clashApi: api,
            isInitializing: false,
            isLaunching: false,
            isTunEnable: false,
            isMixinEnable: false,
            settings: { proxyCore: "mihomo", legacyTapMode: "disabled", ...scenario.settings },
            confData: {},
            profiles: { index: 0, files: [{ time: "local.yml" }] },
            profilesPath: "virtual",
            menuItems: []
        }),
        computed: { proxyBusy: page.computed.proxyBusy },
        watch: { isTunEnable: page.watch.isTunEnable, isMixinEnable: page.watch.isMixinEnable },
        methods: {
            ...page.methods,
            updateTrayIcon() {},
            async killSpawned() {},
            changeIsTunEnable({ isTun }) {
                this.isTunEnable = isTun;
            },
            changeIsMixinEnable({ isMixin }) {
                this.isMixinEnable = isMixin;
            },
            setCurrentProfilePayload({ payload }) {
                this.currentProfilePayload = payload;
            },
            setMenuItems({ items }) {
                this.menuItems = items;
            },
            $alert: async (message) => alerts.push(message)
        }
    });
    const vm = vmView.vm;

    assert.equal((await vm.refreshProfile()).success, true);
    for (const requested of [true, false]) {
        let accepted = false;
        const arrival = new Promise((resolve) => {
            entered = () => {
                accepted = true;
                resolve();
            };
        });
        const pending = vm.requestProfileToggle(scenario.kind, requested);
        await Promise.race([arrival, pending]);
        assert.equal(accepted, true, "the toggle must reach the controller");
        assert.equal(vm.proxyBusy, true);
        assert.equal(await vm.requestProfileToggle(scenario.kind, !requested), false);
        assert.equal(await pending, true);
        assert.equal(vm[scenario.key], requested);
        assert.equal(vm.proxyBusy, false);
    }
    assert.deepEqual(writes, [false, true, false]);
    assert.deepEqual(alerts, []);
}

describe("full-configuration controller deadlines", { concurrency: true }, () => {
    for (const scenario of [
        { name: "TUN", kind: "tun", key: "isTunEnable", settings: {} },
        {
            name: "YAML Mixin",
            kind: "mixin",
            key: "isMixinEnable",
            settings: { mixinType: 0, mixinText: "mixin:\n  dns: {enable: true}\n" }
        },
        {
            name: "JavaScript Mixin",
            kind: "mixin",
            key: "isMixinEnable",
            settings: {
                mixinType: 1,
                mixinCode: "module.exports.parse = async ({ content }) => ({ ...content, dns: { enable: true } });"
            }
        }
    ]) {
        test(
            `${scenario.name} toggles survive acknowledgements beyond ten seconds without rollback or duplicate writes`,
            { timeout: 45000 },
            (t) => checkToggleDeadline(t, scenario)
        );
    }
});

test("saved profile retries keep independent timeouts through the gateway and Axios", async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    for (const provider of [false, true]) {
        const transport = createAxiosClient({ axios, controllerPort: 9090 });
        const timeouts = [],
            waits = [];
        // Skip only the physical wait. Observe the merged request at the Axios
        // adapter and advance the clock by the entire timeout on every loss.
        transport.defaults.adapter = async ({ timeout }) => {
            timeouts.push(timeout);
            now += timeout;
            throw Object.assign(Error("timeout"), { code: "ECONNABORTED" });
        };
        const profiles = { index: 0, files: [{ time: "local.yml" }] };
        const page = homePage({
            refreshRendererProfile: refreshProfile,
            getLanguage: () => createTranslator(1),
            profileFiles: {
                loadAsync: async () => profiles,
                readProfile: async () =>
                    provider ? "proxy-providers: { local: {type: file, path: local.yml} }" : "rules: []"
            },
            profileNetworkEffects: { hasTap: () => false },
            sleep: async (ms) => waits.push(ms)
        });
        const vm = {
            ...page.data(),
            isInitializing: false,
            isLaunching: false,
            profiles,
            profilesPath: "virtual",
            settings: { proxyCore: "mihomo", legacyTapMode: "disabled" },
            confData: {},
            clashApi: controllerClient(transport)
        };
        const result = await page.methods.refreshProfile.call(vm, { network: true });
        assert.deepEqual(timeouts, [provider ? 300000 : 60000, 10000, 10000, 10000]);
        assert.deepEqual(waits, [1000, 2000, 8000]);
        assert.equal(result.coreState, "unknown");
        assert.equal(vm.profileApplyCount, 0);
    }
});
