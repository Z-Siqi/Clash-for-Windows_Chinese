"use strict";

require("../fixtures/vue-dom");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { copyNativeBinary, removeNativeFixture } = require("../fixtures/copy-native-binary");
const http = require("node:http");
const net = require("node:net");
const dgram = require("node:dgram");
const { createHash, randomInt, randomBytes } = require("node:crypto");
const controllerKey = randomBytes(24).toString("hex");
const authHeaders = () => ({ Authorization: "Bearer " + controllerKey });
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { after, test } = require("node:test");
const { bundledRefresh } = require("../fixtures/bundled-refresh");
const { verifyDisconnect } = require("../fixtures/core-disconnect");
const { waitForInitialConfig } = require("../fixtures/core-startup-readiness");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");
const { ProviderSession } = require("../../main/src/renderer/features/providers/provider-session");
const { isMixedPortAvailable } = require("../../main/src/main/core/network/mixed-port-availability");
const { setManualMixedPort } = require("../../main/src/shared/core/network/manual-mixed-port");
const { buildStore } = require("../fixtures/renderer-store");
const { homePage } = require("../fixtures/home-page");
const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
const { profilePage, proxiesPage } = require("../fixtures/profile-pages");
const yaml = require("../../main/node_modules/yaml");
const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
const { createRendererConfiguration } = require("../fixtures/renderer-configuration");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
const { ProfilePreparation } = require("../../main/src/renderer/features/profiles/prepare-profile");
const { createLatencyPolicy } = require("../../main/src/renderer/features/proxies/latency-policy");
const { verifyProxyPageDelays } = require("../fixtures/proxy-page-delays");

const root = path.resolve(__dirname, "../../..");
const targets = {
    "win32:x64": {
        clash: "app/build/native/win-x64/static/files/win/x64/clash-win64.exe",
        mihomo: "app/build/native/win-x64/static/files/win/x64/mihomo-windows-amd64.exe"
    },
    "win32:arm64": {
        clash: "app/build/native/win-arm64/static/files/win/arm64/clash-win-arm64.exe",
        mihomo: "app/build/native/win-arm64/static/files/win/arm64/mihomo-windows-arm64.exe"
    },
    "linux:x64": {
        clash: "app/build/native/linux-x64/static/files/linux/x64/clash-linux",
        mihomo: "app/build/native/linux-x64/static/files/linux/x64/mihomo-linux-amd64"
    },
    "linux:arm64": {
        clash: "app/build/native/linux-arm64/static/files/linux/arm64/clash-linux",
        mihomo: "app/build/native/linux-arm64/static/files/linux/arm64/mihomo-linux-arm64"
    },
    "darwin:x64": {
        clash: "app/build/native/darwin-x64/static/files/darwin/x64/clash-darwin",
        mihomo: "app/build/native/darwin-x64/static/files/darwin/x64/mihomo-darwin-amd64"
    },
    "darwin:arm64": {
        clash: "app/build/native/darwin-arm64/static/files/darwin/arm64/clash-darwin",
        mihomo: "app/build/native/darwin-arm64/static/files/darwin/arm64/mihomo-darwin-arm64"
    }
};
const platformTargets = targets[`${process.platform}:${process.arch}`];
const loopbackAgent = createLoopbackHttpAgent({ after });

async function freePort(excluded = []) {
    // The mixed listener needs both TCP and UDP; a TCP-only probe can select a
    // port reserved for UDP by Windows or already occupied by another process.
    for (let attempt = 0; attempt < 100; attempt++) {
        const port = await new Promise((resolve, reject) => {
            const server = net.createServer();
            server.unref();
            server.once("error", (error) =>
                ["EACCES", "EADDRINUSE"].includes(error.code) ? resolve(0) : reject(error)
            );
            // Windows may allocate successive TCP ports inside a UDP-excluded
            // range. Escape that range instead of repeating ephemeral picks.
            const candidate = attempt < 8 ? 0 : randomInt(1024, 65536);
            server.listen(candidate, "127.0.0.1", () => {
                const { port } = server.address();
                if (excluded.includes(port)) return server.close(() => resolve(0));
                const udp = dgram.createSocket("udp4");
                udp.once("error", (error) => {
                    udp.close();
                    server.close(() => (["EACCES", "EADDRINUSE"].includes(error.code) ? resolve(0) : reject(error)));
                });
                udp.bind(port, "127.0.0.1", () => {
                    udp.close(() => server.close((error) => (error ? reject(error) : resolve(port))));
                });
            });
        });
        if (port) return port;
    }
    throw Error("Could not find an available loopback TCP/UDP port");
}

function request(port, method, pathname, payload) {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port,
                agent: loopbackAgent,
                path: pathname,
                method,
                headers: {
                    ...authHeaders(),
                    ...(body
                        ? {
                              "Content-Type": "application/json",
                              "Content-Length": Buffer.byteLength(body)
                          }
                        : {})
                }
            },
            (response) => {
                let data = "";
                response.setEncoding("utf8");
                response.on("data", (chunk) => {
                    data += chunk;
                });
                response.on("error", reject);
                response.on("end", () => resolve({ status: response.statusCode, data }));
            }
        );
        req.on("error", reject);
        req.setTimeout(1000, () => req.destroy(new Error("request timed out")));
        req.end(body);
    });
}

async function waitForApi(port, child, output) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`core exited early\n${output.value}`);
        try {
            const response = await request(port, "GET", "/version");
            if (response.status === 200) return response;
        } catch (_) {}
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`core API did not start\n${output.value}`);
}

async function stopChild(child) {
    if (child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await Promise.race([
        exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`core process ${child.pid} did not exit`)), 5000))
    ]);
}

async function queryDns(port) {
    const socket = dgram.createSocket("udp4");
    // A fake-IP query is answered locally, without contacting an external DNS server.
    const name = Buffer.concat([
        Buffer.from([8]),
        Buffer.from("rollback"),
        Buffer.from([7]),
        Buffer.from("invalid"),
        Buffer.from([0])
    ]);
    const query = Buffer.concat([
        Buffer.from([0x42, 0x10, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
        name,
        Buffer.from([0, 1, 0, 1])
    ]);
    return new Promise((resolve) => {
        let timer;
        const finish = (result) => {
            clearTimeout(timer);
            socket.close();
            resolve(result);
        };
        socket.once("error", () => finish(false));
        socket.once("message", (message) => finish(message.readUInt16BE(0) === 0x4210 && message.readUInt16BE(6) > 0));
        // Sending on an unbound UDP socket would first bind it on every interface.
        socket.bind(0, "127.0.0.1", () => {
            timer = setTimeout(() => finish(false), 250);
            socket.send(query, port, "127.0.0.1");
        });
    });
}

async function verifyTapRollback(api) {
    const dnsPort = await freePort();
    const sources = {
        "base.yaml": "dns: {enable: false}\nrules: ['MATCH,DIRECT']\n",
        "tap.yaml":
            "interface-name: Ethernet\ndns: {enable: true, listen: ':53', enhanced-mode: fake-ip, nameserver: ['127.0.0.1:9']}\nrules: ['MATCH,REJECT']\n"
    };
    let answered = false;
    const vm = {
        settings: { legacyTapMode: "enabled" },
        isTunEnable: false,
        isMixinEnable: false,
        profiles: { index: 0, files: [{ time: "base.yaml" }, { time: "tap.yaml" }] },
        profilesPath: "virtual",
        confData: {},
        menuItems: [],
        clashApi: {
            ...api,
            putConfig: ({ payload }, options) => {
                const content = yaml.parse(payload);
                // Only native DNS binding is redirected: application policy still sees :53.
                if (content.dns?.listen === ":53") content.dns.listen = `127.0.0.1:${dnsPort}`;
                return api.putConfig({ payload: yaml.stringify(content) }, options);
            }
        },
        setCurrentProfilePayload({ payload }) {
            this.currentProfilePayload = payload;
        },
        setMenuItems({ items }) {
            this.menuItems = items;
        },
        resetDNS() {},
        killSpawned() {},
        async spawnTun2socks() {
            for (let tries = 0; tries < 8 && !answered; tries++) answered = await queryDns(dnsPort);
            assert.equal(answered, true, "the real core must have applied DNS before the simulated TAP failure");
            throw Error("simulated TAP route failure after core apply");
        }
    };
    const deps = {
        yaml,
        platform: "win32",
        messages: {},
        readProfileSource: async (_directory, time) => sources[time],
        profileNetworkEffects: { hasTap: async () => true }
    };
    assert.equal((await refreshProfile(vm, deps)).success, true);
    const result = await refreshProfile(vm, { ...deps, candidate: { time: "tap.yaml", directory: vm.profilesPath } });
    assert.equal(result.success, false);
    assert.equal(answered, true, "the real DNS observation must precede the simulated failure");
    assert.match(result.message, /TAP could not start/);
    assert.doesNotMatch(result.message, /simulated TAP route failure/);
    assert.equal(result.rolledBack, true);
    assert.equal(result.restoredProfileTime, "base.yaml");
    assert.equal(vm.currentProfilePayload.dns.enable, false);
    assert.equal(
        await queryDns(dnsPort),
        false,
        "rollback must actually stop the real core's failed-attempt DNS listener"
    );
    const rules = await api.getRules();
    assert.equal(rules.data.rules.at(-1).proxy, "DIRECT");
}

async function verifyManualPortEdit(api, initialPort, home) {
    const file = path.join(home, "config.yaml");
    const persist = async (port) => {
        const config = yaml.parse(fs.readFileSync(file, "utf8"));
        config["mixed-port"] = port;
        fs.writeFileSync(file, yaml.stringify(config));
    };
    const options = {
        clashApi: api,
        persist,
        sleep: (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
        checkAvailable: async (port) => isMixedPortAvailable({ net, dgram, port, config: (await api.getConfig()).data })
    };
    for (const protocol of ["tcp", "udp"]) {
        const port = await freePort([initialPort]);
        const socket = protocol === "tcp" ? net.createServer() : dgram.createSocket("udp4");
        await new Promise((resolve, reject) => {
            socket.once("error", reject);
            if (protocol === "tcp") socket.listen(port, "127.0.0.1", resolve);
            else socket.bind(port, "127.0.0.1", resolve);
        });
        try {
            await assert.rejects(setManualMixedPort({ ...options, port }), { reason: "unavailable" });
            assert.equal((await api.getConfig()).data["mixed-port"], initialPort);
            assert.equal(yaml.parse(fs.readFileSync(file, "utf8"))["mixed-port"], initialPort);
        } finally {
            await new Promise((resolve) => socket.close(resolve));
        }
    }
    const candidate = await freePort([initialPort]);
    await assert.rejects(
        setManualMixedPort({
            ...options,
            port: candidate,
            persist: async () => {
                throw Error("simulated read-only profile");
            }
        }),
        { reason: "persist" }
    );
    assert.equal(
        (await api.getConfig()).data["mixed-port"],
        initialPort,
        "disk failures must restore the real listener"
    );
    assert.equal(await options.checkAvailable(candidate), true, "rollback must release the attempted port");
    const tcp = net.createServer(),
        udp = dgram.createSocket("udp4");
    try {
        // macOS normally has no 127.0.0.2 alias. Still exercise the real port edit.
        const alias = await new Promise((resolve, reject) => {
            tcp.once("error", (error) => (error.code === "EADDRNOTAVAIL" ? resolve(false) : reject(error)));
            tcp.listen(candidate, "127.0.0.2", () => resolve(true));
        });
        if (alias) {
            await new Promise((resolve, reject) => {
                udp.once("error", reject);
                udp.bind(candidate, "127.0.0.2", resolve);
            });
        }
        assert.equal(await setManualMixedPort({ ...options, port: candidate }), candidate);
        assert.equal((await api.getConfig()).data["mixed-port"], candidate);
        assert.equal(yaml.parse(fs.readFileSync(file, "utf8"))["mixed-port"], candidate);
        await setManualMixedPort({
            ...options,
            port: candidate,
            checkAvailable: () => {
                throw Error("same-port edit must not rebind");
            }
        });
        await setManualMixedPort({ ...options, port: initialPort });
    } finally {
        await Promise.all(
            [tcp, udp].map(
                (socket) =>
                    new Promise((resolve) => {
                        try {
                            socket.close(resolve);
                        } catch {
                            resolve();
                        }
                    })
            )
        );
    }
}

async function verifyFreshDefault(api, home, coreName) {
    const vm = {
        clashPath: home,
        profilesPath: path.join(home, "profiles"),
        clashApi: api,
        confData: yaml.parse(fs.readFileSync(path.join(home, "config.yaml"), "utf8")),
        settings: { proxyCore: coreName, legacyTapMode: "disabled", mixinText: "mixin:\n  rules: ['MATCH,REJECT']\n" },
        isMixinEnable: false,
        isTunEnable: false,
        menuItems: [],
        setCurrentProfilePayload() {},
        setMenuItems({ items }) {
            this.menuItems = items;
        },
        resetDNS() {},
        killSpawned() {}
    };
    await createRendererConfiguration(vm, { fs, path, yaml }).initializeProfiles();
    vm.profiles = await createProfilesRepository({ fs, path, yaml }).loadAsync(vm.profilesPath);
    assert.equal(vm.profiles.index, 0, "startup must select its default without mounting Profiles");
    const deps = {
        readProfileSource: (folder, name) => fs.promises.readFile(path.join(folder, name), "utf8"),
        path,
        yaml,
        platform: process.platform,
        messages: {},
        profileNetworkEffects: { hasTap: async () => false }
    };
    assert.equal((await refreshProfile(vm, deps)).success, true);
    vm.isMixinEnable = true;
    assert.equal((await refreshProfile(vm, deps)).success, true);
    assert.equal((await api.getRules()).data.rules.at(-1).proxy, "REJECT");
    vm.isMixinEnable = false;
    assert.equal((await refreshProfile(vm, deps)).success, true);
    assert.equal((await api.getRules()).data.rules.length, 0);
}

async function verifyCore(t, coreName, relativeBinary) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), `cfw-${coreName}-`));
    const binary = copyNativeBinary(path.join(root, relativeBinary), home);
    const controllerPort = await freePort();
    const initialMixedPort = await freePort([controllerPort]);
    const updatedMixedPort = await freePort([controllerPort, initialMixedPort]);
    fs.copyFileSync(
        path.join(root, "app/build/native/win-x64/static/files/default/Country.mmdb"),
        path.join(home, "Country.mmdb")
    );
    fs.writeFileSync(
        path.join(home, "config.yaml"),
        [
            `mixed-port: ${initialMixedPort}`,
            `external-controller: 127.0.0.1:${controllerPort}`,
            "secret: " + controllerKey,
            "mode: direct",
            "log-level: info",
            "proxies: []",
            "proxy-groups: []",
            "rules: []",
            ""
        ].join("\n")
    );

    const output = { value: "" };
    const child = spawn(binary, ["-d", home], {
        cwd: path.dirname(binary),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout.on("data", (chunk) => {
        output.value += chunk;
    });
    child.stderr.on("data", (chunk) => {
        output.value += chunk;
    });
    try {
        const version = await waitForApi(controllerPort, child, output);
        assert.match(version.data, /version/i);
        const apiCalls = [];
        const client = Object.fromEntries(
            ["get", "put", "patch", "delete", "post"].map((method) => [
                method,
                async (url, payload) => {
                    apiCalls.push([method, url]);
                    const query = method === "get" && payload?.params ? `?${new URLSearchParams(payload.params)}` : "";
                    const response = await request(
                        controllerPort,
                        method.toUpperCase(),
                        url + query,
                        ["get", "delete"].includes(method) ? undefined : payload
                    );
                    return { status: response.status, data: response.data ? JSON.parse(response.data) : "" };
                }
            ])
        );
        const api = createClashApi({ getClient: () => client });
        // /version responds before the initial YAML finishes applying. A mode
        // PATCH sent in that window can be overwritten by startup's Direct mode.
        await waitForInitialConfig({
            request: () => request(controllerPort, "GET", "/configs"),
            child,
            mixedPort: initialMixedPort
        });
        await verifyFreshDefault(api, home, coreName);
        await verifyManualPortEdit(api, initialMixedPort, home);
        // Confirm forwarding is running before changing any configuration.
        try {
            await verifyDisconnect(api, initialMixedPort);
        } catch (error) {
            const listenerLogs = output.value
                .split(/\r?\n/)
                .filter(
                    (line) => /listen|bind|mixed|warn|error/i.test(line) && !/secret|authorization|bearer/i.test(line)
                );
            throw new Error(`${error.message}\n${listenerLogs.join("\n")}`);
        }
        const scriptModeResponse = await request(controllerPort, "PATCH", "/configs", { mode: "script" });
        const modeAfterScriptRequest = JSON.parse((await request(controllerPort, "GET", "/configs")).data).mode;
        if (coreName === "clash") {
            assert.equal(scriptModeResponse.status, 204, scriptModeResponse.data || output.value);
            assert.equal(modeAfterScriptRequest, "script");
        } else {
            assert.notEqual(scriptModeResponse.status, 204, "Mihomo unexpectedly accepted legacy Script mode");
            assert.notEqual(modeAfterScriptRequest, "script");
        }
        const restoreMode = await request(controllerPort, "PATCH", "/configs", { mode: "direct" });
        assert.equal(restoreMode.status, 204, restoreMode.data || output.value);
        const patch = await request(controllerPort, "PATCH", "/configs", {
            "mixed-port": updatedMixedPort
        });
        assert.equal(patch.status, 204, patch.data || output.value);
        const config = await request(controllerPort, "GET", "/configs");
        assert.equal(config.status, 200, config.data);
        assert.equal(JSON.parse(config.data)["mixed-port"], updatedMixedPort);
        fs.writeFileSync(
            path.join(home, "application.yaml"),
            [
                "proxies: []",
                "proxy-groups:",
                "  - name: app-test",
                "    type: select",
                "    icon: 🍀",
                "    proxies: [DIRECT, REJECT]",
                'rules: ["MATCH,DIRECT"]'
            ].join("\n")
        );
        const subscriptionUrl = "https://subscription.test/active";
        fs.writeFileSync(
            path.join(home, "list.yml"),
            JSON.stringify({
                index: 0,
                files: [
                    {
                        time: "application.yaml",
                        url: subscriptionUrl,
                        mode: "rule",
                        selected: [
                            { name: "app-test", now: "REJECT" },
                            { name: "retired", now: "DIRECT" }
                        ]
                    }
                ]
            })
        );
        const { store } = buildStore({ home, controllerApi: api });
        store.commit("SET_SETTINGS_OBJECT", { obj: { ...store.state.app.settings, proxyCore: coreName } });
        await store.dispatch("LOAD_PROFILES");
        store.commit("SET_CONF_DATA", {
            data: { ipv6: false, "log-level": "warning", "external-controller": `127.0.0.1:${controllerPort}` }
        });
        const model = {
            profilesPath: home,
            get profiles() {
                return store.state.app.profiles;
            },
            get pfs() {
                return store.state.app.profiles;
            },
            get settings() {
                return store.state.app.settings;
            },
            get confData() {
                return store.state.app.confData;
            },
            get menuItems() {
                return store.state.app.menuItems;
            },
            get clashApi() {
                return store.getters.clashApi;
            },
            setCurrentProfilePayload: (payload) => store.commit("SET_CURRENT_PROFILE_PAYLOAD", payload),
            setMenuItems: (payload) => store.commit("SET_MENU_ITEMS", payload),
            resetDNS() {},
            killSpawned() {},
            changeProfile: (payload) => store.dispatch("CHANGE_PROFILE", payload),
            patchProfile: (payload) => store.dispatch("PATCH_PROFILE", payload),
            switchMode: (mode) => store.dispatch("setMode", { mode })
        };
        const onProfileApplied = () => store.commit("ADD_PROFILE_REFRESH_TIMES", { times: 1 });
        model.refreshProfile = bundledRefresh(process.platform, 1, onProfileApplied).bind(model);
        const dialogs = [];
        // Only the host download is simulated. Resolve the identity, commit
        // metadata and verify the file through the production renderer client.
        const { downloadProfile } = createProfileDownloadClient({
            store,
            getLanguage: () => 1,
            ipcRenderer: {
                async invoke(_channel, { time, url }) {
                    if (time !== "application.yaml" || url !== subscriptionUrl)
                        throw Error("Unexpected subscription target");
                    const content =
                        "proxy-groups:\n  - name: updated-subscription\n    type: select\n    proxies: [DIRECT, REJECT]\nrules: []\n";
                    fs.writeFileSync(path.join(home, time), content);
                    return {
                        result: { success: true, targetIndex: 0 },
                        sourceDigest: createHash("sha256").update(content).digest("hex"),
                        mutations: [
                            { type: "CHANGE_PROFILE", payload: { profile: { time, url, subInfo: { download: 1 } } } }
                        ]
                    };
                }
            }
        });
        let indexOnly = true;
        const profilesUi = profilePage({
            store,
            parent: model,
            dialogs,
            downloadProfile: async (request) => {
                if (!indexOnly) return downloadProfile(request);
                fs.writeFileSync(path.join(home, "application.yaml"), "rules: ['MATCH,REJECT']\n");
                return { success: true, targetIndex: 0 };
            }
        });
        await profilesUi.handleProfileClick(0);
        assert.equal(dialogs.length, 0);
        assert.equal(profilesUi.loadingProfileIndex.length, 0);
        const applied = await api.getConfig();
        assert.equal(applied.data.mode, "rule");
        assert.equal(applied.data["mixed-port"], updatedMixedPort);
        assert.equal(applied.data["log-level"], coreName === "clash" ? "warn" : "warning");
        const proxies = await api.getProxies();
        assert.equal(proxies.data.proxies["app-test"].now, "REJECT");
        assert.equal(store.state.app.currentProfilePayload["proxy-groups"][0].name, "app-test");
        assert.equal(store.state.app.mode, "rule");
        const { vm: proxiesUi, unmount: closeProxyPage } = proxiesPage(store, 1, true);
        await proxiesUi.fetchData();
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "app-test"),
            true
        );
        assert.equal(proxiesUi.proxyInMode.find((group) => group.name === "app-test").data.now, "REJECT");
        assert.equal(proxiesUi.groupIcons.get("app-test"), coreName === "mihomo" ? "🍀" : undefined);
        const persist = homePage({ saveProxyGroupSelection }).methods.persistSelectedProxy.bind(model);
        assert.equal((await api.selectProxy("app-test", "DIRECT")).status, 204);
        await persist("app-test", "DIRECT");
        assert.equal(
            store.state.app.profiles.files[0].selected.find((group) => group.name === "app-test").now,
            "DIRECT"
        );
        assert.equal((await api.selectProxy("app-test", "REJECT")).status, 204);
        await persist("app-test", "REJECT");
        const restarted = buildStore({ home }).store;
        await restarted.dispatch("LOAD_PROFILES");
        assert.equal(
            restarted.state.app.profiles.files[0].selected.find((group) => group.name === "app-test").now,
            "REJECT"
        );
        assert.equal(
            restarted.state.app.profiles.files[0].selected.find((group) => group.name === "retired").now,
            "DIRECT"
        );

        const mountedElement = proxiesUi.$el;
        assert.ok(mountedElement.isConnected);
        await store.dispatch("SAVE_SETTINGS_OBJECT", {
            obj: { ...store.state.app.settings, selectAfterUpdated: false }
        });
        const previousRevision = store.state.app.profileRefreshTimes;
        const prepare = t.mock.method(ProfilePreparation.prototype, "prepare");
        const writes = () => apiCalls.filter(([method, url]) => method === "put" && url === "/configs").length;
        const originalWrites = writes();
        assert.equal(await profilesUi.updateConfig({ url: subscriptionUrl, selectAfterUpdated: false }), true);
        assert.equal(prepare.mock.callCount(), 0, "no preparation for an unverified subscription");
        assert.equal(writes(), originalWrites, "no application request for an unverified subscription");
        assert.equal(
            store.state.app.profileRefreshTimes,
            previousRevision,
            "an index alone cannot identify a download"
        );
        assert.equal(store.state.app.currentProfilePayload["proxy-groups"][0].name, "app-test");
        indexOnly = false;
        const beforeUpdate = apiCalls.length;
        assert.equal(await profilesUi.updateConfig({ url: subscriptionUrl, selectAfterUpdated: false }), true);
        assert.equal(prepare.mock.callCount(), 1, "one preparation for a verified subscription");
        assert.equal(writes(), originalWrites + 1, "one application request for a verified subscription");
        prepare.mock.restore();
        assert.equal(store.state.app.profiles.files[0].subInfo.download, 1);
        assert.equal(
            store.state.app.profileRefreshTimes,
            previousRevision + 1,
            "the active subscription must produce one new application before the Proxies view refreshes"
        );
        const refreshDeadline = Date.now() + 3000;
        while (
            !proxiesUi.proxies.some((group) => group.name === "updated-subscription") &&
            Date.now() < refreshDeadline
        ) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(
            proxiesUi.proxies.some((group) => group.name === "updated-subscription"),
            true,
            "the refreshed group must reach the page data before the deadline"
        );
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "updated-subscription"),
            true,
            "the refreshed group must be visible in the active mode"
        );
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "app-test"),
            false
        );
        assert.equal(proxiesUi.groupIcons.has("app-test"), false);
        assert.equal(proxiesUi.$el, mountedElement);
        assert.ok(mountedElement.isConnected);
        assert.equal(store.state.app.profiles.index, 0);
        // The subscription removed the old group, but its target still exists.
        // Keep the saved preference without sending a selection to a missing group.
        assert.equal(store.state.app.profiles.files[0].selected.find(({ name }) => name === "app-test").now, "REJECT");
        assert.equal(
            apiCalls.slice(beforeUpdate).some(([method, url]) => method === "put" && url === "/proxies/app-test"),
            false
        );
        assert.equal(model.profileActivation.warnings?.length || 0, 0);
        const successfulRevision = store.state.app.profileRefreshTimes;

        // Exercise malformed YAML and core-level validation through the actual click handlers.
        fs.writeFileSync(path.join(home, "broken.yaml"), "proxy-groups: [\n");
        fs.writeFileSync(path.join(home, "invalid.yaml"), "proxy-groups:\n  - name: invalid\n    type: no-such-type\n");
        await store.dispatch("APPEND_PROFILE", { profile: { time: "broken.yaml" } });
        await store.dispatch("APPEND_PROFILE", { profile: { time: "invalid.yaml" } });
        const writesBeforeSyntaxError = apiCalls.filter(
            ([method, url]) => method === "put" && url === "/configs"
        ).length;
        await profilesUi.handleProfileClick(1);
        assert.equal(dialogs.length, 1);
        assert.equal(dialogs[0].type, "error");
        assert.match(dialogs[0].detail, /YAML.*\(line \d+, column \d+\)$/);
        assert.doesNotMatch(dialogs[0].detail, /^Error:/);
        assert.equal(store.state.app.profiles.index, 0);
        assert.equal(yaml.parse(fs.readFileSync(path.join(home, "list.yml"), "utf8")).index, 0);
        assert.equal(model.profileActivation.runningTime, "application.yaml");
        assert.equal(model.profileActivation.phase, "failed");
        assert.equal(
            apiCalls.filter(([method, url]) => method === "put" && url === "/configs").length,
            writesBeforeSyntaxError
        );
        await profilesUi.handleProfileClick(2);
        assert.equal(dialogs.length, 2);
        assert.ok(dialogs[1].detail.length > 0);
        assert.equal(store.state.app.profiles.index, 0);
        assert.equal(yaml.parse(fs.readFileSync(path.join(home, "list.yml"), "utf8")).index, 0);
        assert.equal(model.profileActivation.runningTime, "application.yaml");
        assert.equal(model.profileActivation.phase, "failed");
        assert.equal(profilesUi.loadingProfileIndex.length, 0);
        assert.equal(
            apiCalls.filter(([method, url]) => method === "put" && url === "/configs").length,
            writesBeforeSyntaxError + 1
        );
        await proxiesUi.fetchData();
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "updated-subscription"),
            true
        );
        assert.equal(store.state.app.profileRefreshTimes, successfulRevision);

        // A subsequent valid selection must replace the visible groups, including in Chinese.
        fs.writeFileSync(
            path.join(home, "second.yaml"),
            "proxy-groups:\n  - name: second-profile\n    type: select\n    proxies: [DIRECT, REJECT]\nrules: []\n"
        );
        await store.dispatch("APPEND_PROFILE", { profile: { time: "second.yaml", mode: "rule" } });
        model.refreshProfile = bundledRefresh(process.platform, 0, onProfileApplied).bind(model);
        await profilesUi.handleProfileClick(3);
        assert.equal(dialogs.length, 2);
        assert.equal(store.state.app.profiles.index, 3);
        await proxiesUi.fetchData();
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "second-profile"),
            true
        );
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "app-test"),
            false
        );
        assert.equal(
            proxiesUi.proxyInMode.some((group) => group.name === "GLOBAL"),
            false
        );
        // The implicit GLOBAL should stay out of Rule mode. A declared
        // GLOBAL is an ordinary policy group only on Mihomo.
        for (const hidden of [false, true]) {
            const explicit = {
                "proxy-groups": [{ name: "GLOBAL", type: "select", proxies: ["DIRECT", "REJECT"], hidden, icon: "🌎" }],
                rules: ["MATCH,GLOBAL"]
            };
            assert.equal((await api.putConfig({ payload: yaml.stringify(explicit) })).status, 204);
            store.commit("SET_CURRENT_PROFILE_PAYLOAD", { payload: explicit });
            await proxiesUi.fetchData();
            assert.equal(proxiesUi.currentMode, "rule");
            assert.equal(
                proxiesUi.proxyInMode.some((group) => group.name === "GLOBAL"),
                coreName === "mihomo" && !hidden
            );
            assert.equal(proxiesUi.groupIcons.get("GLOBAL"), coreName === "mihomo" && !hidden ? "🌎" : undefined);
            const members = proxiesUi.proxies.find((group) => group.name === "GLOBAL").data.all;
            assert.ok(!members.some((proxy) => proxy.name === "GLOBAL"));
        }
        closeProxyPage();
        await verifyTapRollback(api);
        const sample = require("../fixtures/profile-form-samples").profileFromForms(coreName);
        assert.equal((await api.putConfig({ payload: yaml.stringify(sample) })).status, 204);
        const table = (await api.getProxies()).data.proxies;
        assert.deepEqual(table["form-check"].all, sample["proxy-groups"][0].proxies);
        for (const { name } of sample.proxies) assert.ok(table[name], name);
        await verifyMeanDelay(coreName, api, store, home);
        await verifyHttpTextDraft(api, home, coreName);
        await verifyProfileCompatibility(api, coreName, home);
        if (coreName === "mihomo") {
            await verifyDnsSelector(api);
            await verifyDynamicRules(api, home, binary);
            await verifyMihomoRuntime(api, home);
            await verifyMemoryStream(controllerPort);
        }
    } finally {
        await stopChild(child);
        removeNativeFixture(home);
    }
}

async function verifyProfileCompatibility(api, core, home) {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const { lanForProfile } = require("../../main/src/shared/core/network/profile-lan-policy");
    const labels = createTranslator(1);
    const initial = (await api.getConfig()).data;
    const node = { type: "vmess", uuid: "00000000-0000-4000-8000-000000000000", server: "127.0.0.1", port: 9 };
    const file = path.join(home, "nodes.yaml");
    const text = yaml.stringify({
        proxies: [
            { ...node, name: "Local" },
            ...(core === "mihomo"
                ? [
                      { ...node, name: "Empty", alterId: "", cipher: "" },
                      { ...node, name: "Alias", "alter-id": "" }
                  ]
                : []),
            { ...node, name: "Explicit", alterID: 0, Cipher: "auto" },
            { type: "http", name: "Other", server: "127.0.0.1", port: 9 }
        ]
    });
    fs.writeFileSync(file, text);
    let version = 1;
    const server = http.createServer((_req, res) =>
        res.end(yaml.stringify({ proxies: [{ ...node, name: "Remote" + version, "alter-id": 0 }] }))
    );
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
        const modern = core === "mihomo";
        const lan = { "lan-allowed-ips": ["127.0.0.1/32", "2001:0db8::/64"], "lan-disallowed-ips": ["192.0.2.0/24"] };
        const config = {
            ...(modern ? lan : {}),
            "proxy-providers": {
                local: { type: "file", path: "./nodes.yaml", "health-check": { enable: false } },
                remote: {
                    type: "http",
                    proxy: "DIRECT",
                    path: "./remote.yaml",
                    url: "http://127.0.0.1:" + server.address().port + "/nodes",
                    ...(modern ? { override: { "override-expr": ['.name += "-custom"'] } } : {}),
                    "health-check": { enable: false },
                    interval: 3600
                }
            },
            "proxy-groups": [{ name: "Selection", type: "select", use: ["local", "remote"] }],
            rules: ["IP-CIDR,127.0.0.1/32,DIRECT,src,no-resolve", "IP-CIDR6,::1/128,DIRECT,src", "MATCH,REJECT"]
        };
        const reviewed = reviewCompatibility(config, core, process.platform, labels);
        assert.deepEqual(reviewed.errors, []);
        const response = await api.putConfig({
            payload: yaml.stringify(reviewed.config),
            ...lanForProfile(reviewed.config, core)
        });
        assert.equal(response.status, 204);
        assert.ok(!response.data?.lanUnconfirmed);
        const names = async (provider) =>
            (await api.getProxyProviders()).data.providers[provider].proxies.map((row) => row.name);
        assert.deepEqual(
            await names("local"),
            modern ? ["Local", "Empty", "Alias", "Explicit", "Other"] : ["Local", "Explicit", "Other"]
        );
        assert.deepEqual(await names("remote"), [modern ? "Remote1-custom" : "Remote1"]);
        assert.equal(fs.readFileSync(file, "utf8"), text);
        const rules = (await api.getRules()).data.rules;
        assert.equal(rules[0].type.toLowerCase(), "srcipcidr");
        assert.equal(rules[1].type.toLowerCase(), "srcipcidr");
        if (modern) {
            version++;
            assert.equal((await api.updateProxyProvider("remote")).status, 204);
            assert.deepEqual(await names("remote"), ["Remote2-custom"]);
            const active = (await api.getConfig()).data;
            assert.equal(active["mixed-port"], initial["mixed-port"]);
            assert.equal(active["allow-lan"], initial["allow-lan"]);
            assert.deepEqual(active["lan-allowed-ips"], ["127.0.0.1/32", "2001:db8::/64"]);
            assert.deepEqual(active["lan-disallowed-ips"], lan["lan-disallowed-ips"]);
            const origin = "127.0.0.1:" + server.address().port;
            const port = active["mixed-port"];
            assert.equal(await proxyResponse(port, origin), 200);
            const limited = { "lan-allowed-ips": ["192.0.2.0/24"], rules: ["MATCH,DIRECT"] };
            const applied = await api.putConfig({ payload: yaml.stringify(limited), ...lanForProfile(limited, core) });
            assert.equal(applied.status, 204);
            assert.ok(!applied.data?.lanUnconfirmed);
            await assert.rejects(proxyResponse(port, origin), { code: /^ECONNRESET$|^EPIPE$/ });
            assert.equal((await api.putConfig({ payload: yaml.stringify({ rules: ["MATCH,DIRECT"] }) })).status, 204);
            assert.equal(await proxyResponse(port, origin), 200);
            const restored = (await api.getConfig()).data;
            assert.deepEqual(restored["lan-allowed-ips"], initial["lan-allowed-ips"]);
            assert.deepEqual(restored["lan-disallowed-ips"] || [], initial["lan-disallowed-ips"] || []);
        }
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
}

async function verifyMemoryStream(port) {
    const WebSocket = require("../../main/node_modules/ws");
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/memory", { headers: authHeaders() });
    let timer;
    try {
        await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(Error("Missing nonzero memory sample")), 8000);
            socket.on("error", () => reject(Error("Memory stream failed")));
            socket.on("message", (data) => {
                try {
                    const { inuse } = JSON.parse(data.toString());
                    if (Number.isSafeInteger(inuse) && inuse > 0) resolve();
                } catch {
                    reject(Error("Invalid memory sample"));
                }
            });
        });
    } finally {
        clearTimeout(timer);
        socket.terminate();
    }
}

async function verifyMihomoRuntime(api, home) {
    const { buildTunConfig } = require("../../main/src/renderer/features/tun/build-tun-config");
    const { tun, dns } = buildTunConfig(
        {
            nameServers: ["127.0.0.1"],
            mihomoTun: {
                stackType: 2,
                strictRoute: true,
                mtu: "1400",
                device: "test-tun",
                excludeInterface: ["cfw-test"],
                fakeIpRange: "198.18.0.1/16",
                fakeIpRange6: "fdfe:dcba:9876::1/64",
                cacheAlgorithm: "arc",
                cacheMaxSize: "1024",
                routeAddress: ["10.0.0.0/8", "2001:db8::/32"],
                routeExcludeAddress: ["10.1.0.0/16"],
                filterMode: "rule",
                filterRules: ["DOMAIN-SUFFIX, lan, real-ip", "DOMAIN-REGEX,a{1,2},fake-ip", "MATCH,fake-ip"],
                proxyServerNameserver: ["127.0.0.1"],
                proxyServerNameserverPolicy: { "unit.test": ["127.0.0.1", "127.0.0.2"] },
                respectRules: true,
                directNameserver: ["127.0.0.1"]
            }
        },
        "win32",
        "mihomo"
    );
    // Exercise the core parser and routes, without creating a network adapter.
    const config = {
        tun: { ...tun, enable: false },
        dns,
        proxies: [
            {
                name: "SMUX test",
                type: "socks5",
                server: "127.0.0.1",
                port: 12345,
                smux: { enabled: true, protocol: "smux" }
            }
        ],
        rules: ["DOMAIN,one.example,REJECT", "MATCH,DIRECT"],
        "proxy-groups": [{ name: "observed", type: "select", proxies: ["DIRECT"] }]
    };
    assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
    assert.equal(
        (await api.getGroups()).data.proxies.some((group) => group.name === "observed"),
        true
    );
    assert.equal((await api.flushDnsCache()).status, 204);
    assert.equal((await api.flushFakeIpCache()).status, 204);
    const row = (await api.getRules()).data.rules[0];
    assert.equal(row.extra.disabled, false);
    assert.equal((await api.setRuleDisabled(row, true)).status, 204);
    assert.equal((await api.getRules()).data.rules[0].extra.disabled, true);
    assert.equal((await api.setRuleDisabled(row, false)).status, 204);
    assert.equal((await api.getRules()).data.rules[0].extra.disabled, false);
    const { MihomoRuntime } = require("../../main/src/renderer/features/clash-core/mihomo-runtime");
    const runtime = new MihomoRuntime(api);
    assert.equal((await runtime.load(config)).snifferReady, false);
    await assert.rejects(runtime.patch("sniffing", true), /sniffer/i);
    config.sniffer = { enable: true, sniff: { TLS: { ports: [443] } } };
    config.tun.stack = "mips";
    config.rules[0] = "DOMAIN,changed.example,DIRECT";
    assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
    assert.equal((await api.setRuleDisabled(row, true)).status, 409);
    assert.equal((await runtime.load(config)).snifferReady, true);
    for (const enabled of [false, true]) {
        await runtime.patch("sniffing", enabled);
        const state = await runtime.load(config);
        assert.equal(state.snifferReady, true);
        assert.equal(state.fields.find((field) => field.key === "sniffing").value, enabled);
    }
    runtime.retire();
    assert.equal((await api.getRules()).data.rules[0].extra.disabled, false);
    assert.equal((await api.patchConfig({ "tcp-concurrent": true, "find-process-mode": "off" })).status, 204);
    const live = (await api.getConfig()).data;
    assert.equal(live["tcp-concurrent"], true);
    assert.equal(live["find-process-mode"], "off");
    // Use the exact same local bytes so even a core with GeoIP enabled need
    // never replace a database or contact an external release server.
    const bytes = fs.readFileSync(path.join(home, "Country.mmdb"));
    let downloads = 0;
    const server = http.createServer((_request, response) => {
        downloads++;
        // The core forwards the request through its own inbound. Allow it to
        // drain the complete response before closing the loopback transport.
        response.writeHead(200, { "Content-Length": bytes.length, "Content-Type": "application/octet-stream" });
        response.end(bytes);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        const url = "http://127.0.0.1:" + server.address().port + "/local.mmdb";
        const geo = {
            "geox-url": { geoip: url, geosite: url, mmdb: url, asn: url },
            "geo-auto-update": false,
            "geodata-mode": false,
            rules: ["GEOIP,CN,DIRECT", "MATCH,DIRECT"]
        };
        assert.equal((await api.putConfig({ payload: yaml.stringify(geo) })).status, 204);
        const sources = Object.values((await api.getConfig()).data["geox-url"]);
        assert.ok(sources.length === 4 && sources.every((source) => source === url));
        const result = await api.updateGeoDatabases();
        const diagnostic = String(result.data?.message || "").match(
            /invalid MMDB|no data|updating, skip|timeout|loopback|refused|reset by peer|unexpected EOF|closed|not allowed|operation was canceled|dial tcp|not found|MMDB database file/gi
        );
        assert.equal(
            result.status,
            204,
            `MMDB refresh returned ${result.status} after ${downloads} loopback requests (${diagnostic || "unknown"})`
        );
        assert.ok(downloads > 0);
        assert.ok(bytes.equals(fs.readFileSync(path.join(home, "Country.mmdb"))));
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
}

function providerFileFixture(home, config, cache) {
    const { ProviderFileService } = require("../../main/src/main/features/providers/register-provider-file-ipc");
    const { createProviderFileClient } = require("../../main/src/renderer/core/native/provider-file-client");
    const { assertIpcMessage } = require("../../main/src/shared/core/ipc/contracts");
    const { EventEmitter } = require("node:events");
    const owner = Object.assign(new EventEmitter(), { mainFrame: {} });
    const files = new ProviderFileService({
        app: { getPath: (name) => (name === "home" ? home : path.join(home, "app.exe")) },
        fs,
        path,
        getMainWindow: () => ({ webContents: owner }),
        getProviders: () => config,
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [cache] }) }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    const client = createProviderFileClient({
        ipcRenderer: {
            invoke: (channel, operation, request) => {
                assertIpcMessage(channel, "invoke", [operation, request]);
                return files.execute(event, operation, request);
            }
        },
        getHome: () => path.join(home, "data")
    });
    return { client, files, event };
}

async function verifyHttpTextDraft(api, home, coreName) {
    const { md5 } = require("../../main/src/shared/core/crypto/md5");
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const initial = "one.example\ntwo.example\n",
        refreshed = initial + "three.example\n";
    let contents = initial;
    const server = http.createServer((_request, response) => {
        response.writeHead(200, { "Content-Type": "text/plain", "Content-Length": Buffer.byteLength(contents) });
        response.end(contents);
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
        const url = "http://127.0.0.1:" + server.address().port + "/rules.txt";
        const cache = path.join(home, "data", "providers", "rule", md5(url) + ".yaml");
        fs.mkdirSync(path.dirname(cache), { recursive: true });
        const config = {
            "rule-providers": {
                plain: {
                    type: "http",
                    url,
                    proxy: "DIRECT",
                    path: cache,
                    format: "text",
                    behavior: "domain",
                    interval: 86400
                }
            },
            rules: ["RULE-SET,plain,DIRECT", "MATCH,DIRECT"]
        };
        assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
        const { client } = providerFileFixture(home, config, cache);
        const editors = [],
            dialogs = [];
        const view = {
            currentProfilePayload: config,
            clashApi: api,
            settings: { proxyCore: coreName, editProfileWithCFWEditor: true },
            updateAbortCtl: new AbortController(),
            async $code(options) {
                editors.push(options);
                if (!options.readOnly) {
                    // An independent refresh publishes a new cache while the draft is open.
                    contents = refreshed;
                    await session.update("ruleProviders", 0);
                }
                return { code: "draft.example\n" };
            },
            async $select(options) {
                dialogs.push(options);
                return [0];
            }
        };
        const session = new ProviderSession(view, {
            path,
            providerFiles: client,
            getLanguage: () => createTranslator(1)
        });
        await session.fetch();
        assert.equal(view.ruleProviders[0].ruleCount, 2);
        await session.edit("rule", view.ruleProviders[0]);
        assert.equal(view.ruleProviders[0].ruleCount, 3);
        assert.equal(view.ruleProviders[0].message, "");
        assert.equal(fs.readFileSync(cache, "utf8"), refreshed);
        assert.equal(dialogs.length, 1);
        assert.equal(editors.length, 2);
        assert.equal(editors[0].code, initial);
        assert.equal(editors[0].language, "plaintext");
        assert.equal(editors[1].readOnly, true);
        assert.equal(editors[1].code, "draft.example\n");
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
}

async function verifyDynamicRules(api, home, binary) {
    const { removeReferences } = require("../../main/src/renderer/features/profiles/profile-references");
    const local = path.join(home, "data");
    fs.mkdirSync(local, { recursive: true });
    const source = path.join(local, "domains.txt");
    const cache = path.join(local, "rules.yaml");
    fs.writeFileSync(source, "one.example\ntwo.example\n");
    const conversion = require("node:child_process").spawnSync(
        binary,
        ["convert-ruleset", "domain", "text", source, cache],
        { cwd: home, windowsHide: true, timeout: 10000 }
    );
    assert.equal(conversion.status, 0);
    const before = fs.readFileSync(cache);
    const config = {
        "rule-providers": { sample: { type: "file", format: "mrs", behavior: "domain", path: cache } },
        "proxy-providers": { local: { type: "inline", payload: [{ name: "on-demand", type: "direct" }] } },
        hosts: { localhost: "127.0.0.1" },
        proxies: [
            { name: "alpha", type: "direct" },
            { name: "beta", type: "reject" }
        ],
        "proxy-groups": [
            { name: "pool", type: "select", "include-all-proxies": true },
            { name: "route", type: "select", proxies: ["pool"], "include-all-proxies": true },
            { name: "combined", type: "select", proxies: ["pool"], "include-all": true },
            { name: "provided", type: "select", proxies: ["pool"], "include-all-providers": true },
            { name: "listed", type: "select", proxies: ["pool"], use: ["local"] }
        ],
        "sub-rules": { alternate: ["DOMAIN,local.example,combined", "DOMAIN,other.example,provided", "MATCH,listed"] },
        rules: ["RULE-SET,sample,route", "MATCH,route"]
    };
    assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
    const { files, event } = providerFileFixture(home, config, cache);
    const request = { home: local, name: "sample", kind: "rule", source: "payload: []" };
    assert.equal((await files.execute(event, "read", request)).ok, false);
    assert.equal((await files.execute(event, "write", request)).ok, false);
    assert.deepEqual(fs.readFileSync(cache), before);
    assert.equal((await api.updateRuleProvider("sample")).status, 204);
    assert.equal((await api.getRuleProviders()).data.providers.sample.ruleCount, 2);

    config["proxy-groups"].shift();
    assert.deepEqual(removeReferences(config, "pool"), []);
    assert.deepEqual(config["sub-rules"].alternate, [
        "DOMAIN,local.example,combined",
        "DOMAIN,other.example,provided",
        "MATCH,listed"
    ]);
    assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
    const live = (await api.getProxies()).data.proxies;
    assert.deepEqual(live.route.all, ["alpha", "beta"]);
    assert.deepEqual(live.combined.all.slice().sort(), ["alpha", "beta", "on-demand"]);
    assert.deepEqual(live.provided.all, ["on-demand"]);
    assert.deepEqual(live.listed.all, ["on-demand"]);
    assert.deepEqual(
        (await api.getRules()).data.rules.map((rule) => rule.proxy),
        ["route", "route"]
    );
    const view = { clashApi: api, updateAbortCtl: new AbortController(), currentProfilePayload: config };
    const session = new ProviderSession(view, { getLanguage: () => ({ couldNotUpdateProvider: () => "failed" }) });
    await session.fetch();
    assert.ok(view.providers.some((item) => item.name === "local" && item.vehicleType === "Inline"));
    assert.equal(session.isBinaryRule(view.ruleProviders[0]), true);
    assert.equal(view.ruleProviders[0].ruleCount, 2);
    assert.equal((await api.patchConfig({ mode: "rule" })).status, 204);
    assert.equal((await api.selectProxy("route", "alpha")).status, 204);
    const port = (await api.getConfig()).data["mixed-port"];
    assert.ok(port > 0);
    await verifyRuleTraffic(api, port, [0, 1]);
    fs.writeFileSync(source, "one.example\ntwo.example\nlocalhost\n");
    const update = require("node:child_process").spawnSync(
        binary,
        ["convert-ruleset", "domain", "text", source, cache],
        { cwd: home, windowsHide: true, timeout: 10000 }
    );
    assert.equal(update.status, 0);
    await session.update("ruleProviders", 0);
    assert.equal(view.ruleProviders[0].ruleCount, 3);
    assert.equal(view.ruleProviders[0].message, "");
    await verifyRuleTraffic(api, port, [1, 1]);
    const { MihomoRuntime } = require("../../main/src/renderer/features/clash-core/mihomo-runtime");
    const runtime = new MihomoRuntime(api);
    const toggle = await runtime.toggle((await runtime.rules())[0]);
    assert.equal(toggle.matched, true);
    await verifyRuleTraffic(api, port, [1, 2]);
    assert.equal((await runtime.toggle(toggle.rules[0])).matched, true);
    await verifyRuleTraffic(api, port, [2, 2]);
    runtime.retire();
    await verifyHttpMrsCache(api, home, before, fs.readFileSync(cache));
}

async function verifyHttpMrsCache(api, home, initial, updated) {
    const { prepareProfile } = require("../../main/src/renderer/features/profiles/prepare-profile");
    const { md5 } = require("../../main/src/shared/core/crypto/md5");
    let body = initial;
    const server = http.createServer((_request, response) => {
        response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": body.length });
        response.end(body);
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
        const url = "http://127.0.0.1:" + server.address().port + "/domains.mrs";
        const definition = { format: "mrs", behavior: "domain" };
        // The catch-all rejects traffic. Give the loopback download its own explicit route.
        const remote = { ...definition, type: "http", proxy: "DIRECT", url, path: "./source/all.mrs", interval: 86400 };
        const alias = { ...definition, type: "file", path: "source/other/../all.mrs" };
        const load = async (providers) => {
            const source = yaml.stringify({
                "rule-providers": providers,
                rules: ["RULE-SET,remote,DIRECT", "MATCH,REJECT"]
            });
            const { config } = await prepareProfile(
                { source, settings: { proxyCore: "mihomo" }, profile: {} },
                { yaml, path, clashPath: home, hash: md5 }
            );
            assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
            return config;
        };
        // Download once before also opening the file as a second provider.
        await load({ remote });
        const cache = path.join(home, "providers", "rule", md5(url) + ".yaml");
        assert.deepEqual(fs.readFileSync(cache), initial);
        const config = await load({ remote, alias });
        assert.equal(config["rule-providers"].alias.path, config["rule-providers"].remote.path);
        const view = {
            clashApi: api,
            clashPath: home,
            updateAbortCtl: new AbortController(),
            currentProfilePayload: config
        };
        const session = new ProviderSession(view, {
            path,
            getLanguage: () => ({ couldNotUpdateProvider: () => "failed" })
        });
        await session.fetch();
        assert.equal(view.ruleProviders.find((row) => row.name === "alias").ruleCount, 2);
        body = updated;
        await session.update(
            "ruleProviders",
            view.ruleProviders.findIndex((row) => row.name === "remote")
        );
        assert.deepEqual(fs.readFileSync(cache), updated);
        for (const { ruleCount, message } of view.ruleProviders) {
            assert.equal(ruleCount, 3);
            assert.equal(message, "");
        }
        const result = (await api.getRuleProviders()).data.providers;
        assert.equal(result.remote.ruleCount, 3);
        assert.equal(result.alias.ruleCount, 3);
        assert.equal(fs.existsSync(path.join(home, "source", "all.mrs")), false);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
}

async function proxyResponse(port, host) {
    // Keep this request alive until the full response arrives on Windows.
    // Each check gets a new tunnel so the core makes a new routing decision.
    const agent = createLoopbackHttpAgent();
    try {
        return await new Promise((resolve, reject) => {
            const client = http.get(
                {
                    hostname: "127.0.0.1",
                    port,
                    path: `http://${host}/rule-check`,
                    headers: { Host: host, "Proxy-Connection": "keep-alive" },
                    agent
                },
                (response) => {
                    response.resume();
                    response.once("end", () => resolve(response.statusCode));
                    response.once("error", reject);
                }
            );
            client.on("error", reject);
            client.setTimeout(5000, () => client.destroy(Error("Local rule check timed out")));
        });
    } finally {
        agent.destroy();
    }
}

// Exercise real routing through the existing mixed listener. The origin,
// client and DNS override all stay on loopback.
async function verifyRuleTraffic(api, port, expectedHits) {
    const { liveRules } = require("../../main/src/renderer/features/clash-core/mihomo-runtime");
    const origin = http.createServer((_request, response) => response.writeHead(204).end());
    await new Promise((resolve, reject) => origin.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
        const host = "localhost:" + origin.address().port;
        const status = await proxyResponse(port, host);
        assert.equal(status, 204);
        const rows = liveRules((await api.getRules()).data.rules);
        assert.deepEqual(
            rows.map((rule) => rule.hits),
            expectedHits
        );
        for (const row of rows) {
            if (row.hits) assert.ok(row.hitAt > 0);
            if (row.misses) assert.ok(row.missAt > 0);
        }
    } finally {
        origin.closeAllConnections?.();
        await new Promise((resolve) => origin.close(resolve));
    }
}

async function verifyDnsSelector(api) {
    const { replaceReferences } = require("../../main/src/renderer/features/profiles/profile-references");
    const { loopbackDnsProxy } = require("../fixtures/loopback-dns-proxy");
    const proxy = await loopbackDnsProxy();
    try {
        const address = "127.0.0.1:" + (await freePort([proxy.port]));
        const config = {
            proxies: [{ name: "resolver", type: "http", server: "127.0.0.1", port: proxy.port }],
            "proxy-groups": [{ name: "Old", type: "select", proxies: ["resolver"] }],
            dns: { enable: true, "default-nameserver": ["127.0.0.1"], nameserver: ["tcp://" + address + "#Old"] },
            rules: ["MATCH,REJECT"]
        };
        replaceReferences(config, "Old", "DNS Group");
        config["proxy-groups"][0].name = "DNS Group";
        assert.equal((await api.putConfig({ payload: yaml.stringify(config) })).status, 204);
        const response = await api.queryDns("rename.test", "A");
        assert.equal(response.status, 200);
        assert.ok(proxy.targets.includes(address));
        assert.match(JSON.stringify(response.data.Answer), /192\.0\.2\.1/);
    } finally {
        await proxy.close();
    }
}

async function verifyMeanDelay(core, api, store, home) {
    let requests = 0;
    const server = http.createServer((_request, response) => {
        const delay = ++requests === 1 ? 20 : 80;
        setTimeout(() => {
            response.writeHead(204);
            response.end();
        }, delay);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        const policy = createLatencyPolicy(),
            samples = [];
        const url = `http://127.0.0.1:${server.address().port}/delay`;
        const mean = await policy.measure({
            name: "DIRECT",
            core,
            kind: "meanDelay",
            timeout: 2000,
            sample: async (timeout) => {
                const response = await api.testProxyDelay("DIRECT", { params: { timeout, url } });
                assert.equal(response.status, 200);
                samples.push(response.data);
                return response.data;
            }
        });
        assert.equal(requests, 2, `${core} mean mode must measure two actual HTTP requests`);
        assert.equal(samples.length, core === "mihomo" ? 2 : 1);
        assert.equal(
            mean,
            core === "mihomo" ? Math.round((samples[0].delay + samples[1].delay) / 2) : samples[0].meanDelay
        );
        const history = (await api.getProxies()).data.proxies.DIRECT.history;
        assert.equal(policy.read({ name: "DIRECT", kind: "meanDelay", history }), mean);
        await verifyProxyPageDelays(core, api, url, home);
        if (core === "mihomo") {
            const payload = yaml.stringify({
                "proxy-groups": [
                    { type: "select", name: "Manual Group", proxies: ["DIRECT", "REJECT"] },
                    ...["url-test", "fallback"].map((type) => ({
                        name: type,
                        type,
                        url,
                        interval: 600,
                        lazy: true,
                        proxies: ["REJECT", "DIRECT"]
                    }))
                ],
                rules: ["MATCH,DIRECT"]
            });
            assert.equal((await api.putConfig({ payload })).status, 204);
            const groupOptions = { params: { url, timeout: 2000 } };
            const delays = await api.testGroupDelay("Manual Group", groupOptions);
            assert.equal(delays.status, 200);
            assert.ok(delays.data.DIRECT > 0);
            assert.equal(delays.data.REJECT, undefined);
            const { ProfileApplication } = require("../../main/src/renderer/features/profiles/profile-application");
            const profiles = () => store.state.app.profiles;
            const time = profiles().files[profiles().index].time;
            const save = (name, now) =>
                saveProxyGroupSelection({
                    getProfiles: profiles,
                    clashApi: api,
                    choice: { name, now },
                    saveSelected: (selected) => store.dispatch("PATCH_PROFILE", { time, patch: { selected } })
                });
            for (const group of ["url-test", "fallback"]) {
                assert.equal((await api.selectProxy(group, "DIRECT")).status, 204);
                assert.equal((await api.testGroupDelay(group, groupOptions)).status, 409);
                assert.equal((await api.getProxies()).data.proxies[group].fixed, "DIRECT");
                assert.equal(await save(group, "DIRECT"), true);
                assert.equal((await api.unpinProxy(group)).status, 204);
                assert.equal((await api.getProxies()).data.proxies[group].fixed, "");
            }
            const restart = buildStore({ home }).store;
            await restart.dispatch("LOAD_PROFILES");
            const saved = restart.state.app.profiles.files
                .find((entry) => entry.time === time)
                .selected.filter((item) => item.fixed);
            assert.deepEqual(
                saved.map((item) => ({ ...item })).sort((a, b) => a.name.localeCompare(b.name)),
                ["fallback", "url-test"].map((name) => ({ name, now: "DIRECT", fixed: true }))
            );
            assert.equal(
                await ProfileApplication.restoreGroups(
                    api,
                    saved,
                    yaml.parse(payload),
                    () => true,
                    undefined,
                    "mihomo"
                ),
                true
            );
            const restarted = (await api.getProxies()).data.proxies;
            for (const { name } of saved) {
                assert.equal(restarted[name].fixed, "DIRECT");
                assert.equal((await api.unpinProxy(name)).status, 204);
                assert.equal(await save(name, ""), true);
            }
            assert.ok(!profiles().files[profiles().index].selected.some((item) => item.fixed));
            const inline = {
                "proxy-providers": {
                    local: {
                        type: "inline",
                        payload: [{ name: "probe", type: "direct" }],
                        "health-check": { enable: false, url }
                    }
                },
                "proxy-groups": [{ name: "inline", type: "select", use: ["local"] }],
                rules: ["MATCH,DIRECT"]
            };
            assert.equal((await api.putConfig({ payload: yaml.stringify(inline) })).status, 204);
            const view = { clashApi: api, healthCheckAbortCtl: new AbortController(), currentProfilePayload: inline };
            const session = new ProviderSession(view, {});
            await session.fetch();
            const index = view.providers.findIndex((provider) => provider.name === "local");
            assert.equal(view.providers[index]?.testUrl, url);
            const before = requests;
            await session.healthCheck(index);
            assert.ok(requests > before, "a manual inline health check reaches the configured loopback endpoint");
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

for (const coreName of ["clash", "mihomo"]) {
    test(
        `${coreName}: profile clicks validate YAML, apply configuration and update the Proxies page`,
        {
            skip: !platformTargets
        },
        async (t) => {
            await verifyCore(t, coreName, platformTargets[coreName]);
        }
    );
}
