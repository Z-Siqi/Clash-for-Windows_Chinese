"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const electron = require("electron");
const { app, ipcMain, BrowserWindow, shell, dialog, clipboard } = electron;
// Production loads synchronously before ready. This host awaits package inspection
// before loading the entry, so apply its startup GPU policy while Electron permits it.
app.disableHardwareAcceleration();
const nativeBoundaries = require("./native-boundaries");
let finished = false;
const applicationEffects = nativeBoundaries.installApplicationEffects(app);
const acceptance = require("./acceptance-evidence").createAcceptanceEvidence({
    app,
    screen: { getPrimaryDisplay: () => electron.screen.getPrimaryDisplay() },
    directory: process.env.CFW_ACCEPTANCE_EVIDENCE,
    launchedAt: Number(process.env.CFW_SECURITY_SMOKE_LAUNCHED_AT)
});
require("./pin-request-audit").installPinRequestAudit(ipcMain);
// Exhaustive interaction checks must not write the host clipboard, autostart
// preference, or launch Explorer/file dialogs.
clipboard.writeText = () => {};
clipboard.readText = () => "";
shell.openPath = async () => "";
const dashboard = require("./dashboard-navigation").dashboardNavigation();
shell.openExternal = dashboard.openExternal;
shell.showItemInFolder = () => {};
dialog.showOpenDialogSync = () => undefined;
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
dialog.showSaveDialog = async () => ({ canceled: true });
dialog.showCertificateTrustDialog = async () => {};
dialog.showMessageBoxSync = () => 1;
dialog.showErrorBox = () => {};
process.on("uncaughtException", (error) => {
    if (finished) return;
    const resultFile = process.env.CFW_SECURITY_SMOKE_RESULT;
    if (resultFile && path.resolve(resultFile).startsWith(path.resolve(os.tmpdir(), "cfw-electron-smoke-result-"))) {
        fs.writeFileSync(
            resultFile,
            JSON.stringify({ ok: false, error: `Fixture native exception: ${error.stack || error.message}` })
        );
    }
    app.exit(1);
});
const { verifyLanguageHotload } = require("./language-hotload");
const { verifyEditorDigits } = require("./editor-digits");
const { verifyKeyboardNavigation } = require("./keyboard-navigation");
const { verifyDocumentIsolation } = require("./document-isolation");

const root = path.resolve(__dirname, "../../../..");
const applicationRoot = process.env.CFW_SECURITY_SMOKE_APP_ROOT || path.join(root, "app", "main");
const { resolveFixtureHost, nativeFixtureFiles, fixtureWindowRole } = require("./runtime-resources");
const fixtureHost = resolveFixtureHost({ resourcesPath: path.dirname(applicationRoot) });
if (applicationRoot.endsWith(".asar")) {
    // The stock runtime remains the launcher so fakes install before production
    // loads. Give production the actual package identity and resource topology.
    const resources = path.dirname(applicationRoot);
    const originalGetPath = app.getPath.bind(app);
    Object.defineProperty(app, "isPackaged", { value: true });
    Object.defineProperty(process, "resourcesPath", { value: resources });
    app.getPath = (name) => (name === "exe" ? fixtureHost.executable : originalGetPath(name));
    app.getAppPath = () => applicationRoot;
}
let runtimeResources;
const suppliedTemporaryRoot = process.env.CFW_SECURITY_SMOKE_PROFILE_ROOT;
if (
    suppliedTemporaryRoot &&
    !path.resolve(suppliedTemporaryRoot).startsWith(path.resolve(os.tmpdir(), "cfw-electron-smoke-result-"))
) {
    throw Error("GUI smoke requires a launcher-owned temporary profile");
}
const temporaryRoot = suppliedTemporaryRoot || fs.mkdtempSync(path.join(os.tmpdir(), "cfw-security-smoke-"));
// The compatibility controls persist only to the fixture's temporary profile.
// No configured remote parser exists and HTTP navigation remains faked below.
let securityConfirmations = 0;
dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    if (options.message?.includes("https://yacd.haishan.me/"))
        return dashboard.confirm(options, controllerServer.address().port);
    if (/remote JavaScript parsers|远程 JavaScript|HTTP links to open|HTTP 链接/.test(options.message || "")) {
        securityConfirmations++;
        return { response: 1 };
    }
    return { response: 1 };
};
async function verifyScriptWorker() {
    const output = path.join(temporaryRoot, "utility-script-result.txt");
    const worker = fixturePolicy.utilityProcess.fork(
        path.join(applicationRoot, "src/workers/utility/script-worker.js"),
        [],
        { stdio: "ignore" }
    );
    const run = (message) =>
        new Promise((resolve, reject) => {
            const receive = (result) => {
                if (result.type !== "result" || result.job !== message.job) return;
                worker.removeListener("message", receive);
                result.ok ? resolve(result.value) : reject(new Error("Utility script failed"));
            };
            worker.on("message", receive);
            worker.on("exit", (code) => {
                if (code !== 0) reject(new Error("Utility script worker exited"));
            });
            allowedWorkerMessages.add(message);
            worker.postMessage(message);
        });
    const first = run({
        type: "run",
        job: 1,
        home: temporaryRoot,
        scriptType: "proxy",
        payload: { output },
        logPath: path.join(temporaryRoot, "utility-script.log"),
        scriptsText: JSON.stringify({
            scripts: {
                proxy: {
                    code: [
                        "module.exports.run = payload => {",
                        "  if (process.type !== 'utility' || require('electron').app) throw new Error('Unexpected script process');",
                        "  require('fs').writeFileSync(payload.output, 'utility-ok');",
                        "};"
                    ].join("\n")
                }
            }
        })
    });
    try {
        await first;
        const mixin = await run({
            type: "run",
            job: 2,
            scriptType: "mixin",
            payload: { content: { rules: [] } },
            mixinCode:
                "module.exports.parse = async ({ content }) => { if (process.type !== 'utility' || require('electron').app) throw new Error('Unexpected Mixin process'); return { ...content, utilityVerified: true }; }"
        });
        return fs.readFileSync(output, "utf8") === "utility-ok" && mixin.utilityVerified === true;
    } finally {
        worker.kill();
    }
}
for (const name of ["home", "userData", "sessionData", "temp", "logs", "appData", "documents", "downloads"]) {
    const directory = path.join(temporaryRoot, name);
    fs.mkdirSync(directory, { recursive: true });
    app.setPath(name, directory);
}

let startupProfileReloaded = false;
const documentIsolation = [];
let profileUrl = "";
const allowedWorkerMessages = new WeakSet();
const fixturePolicy = require("./fixture-policy").createFixturePolicy({
    electron,
    fs,
    path,
    yaml: require(path.join(root, "app/main/node_modules/yaml")),
    temporaryRoot,
    applicationRoot,
    allowedWorkerMessages,
    getProfileUrl: () => profileUrl
});
fixturePolicy.installIpcPolicy();
nativeBoundaries.setProductionElectronAdapter(fixturePolicy.adapter);
const controller = require("./loopback-controller").createLoopbackController();
const { controllerServer, controllerRequests } = controller;
const { snapshotCount, extraTimeoutMs } = require("./connection-sampling").samplingOptions(process.env);
const consoleMessages = [];
let enhancedTrayFrames = 0;
let enhancedTrayRendered = false;
ipcMain.on("speed-update", (_event, image) => {
    if (typeof image === "string" && image.startsWith("data:image/png;")) {
        enhancedTrayFrames++;
    }
});
let phase = "fixture setup";
let lastUiState = null;
const timeout = setTimeout(
    () =>
        finish({
            ok: false,
            error: `Electron verification timed out during ${phase}${lastUiState ? `; state=${JSON.stringify(lastUiState)}` : ""}`
        }),
    120000 + extraTimeoutMs
);
app.on("browser-window-created", (_event, window) => {
    // Opening an indicator must not replace a later dashboard diagnostic.
    if (phase === "native application startup") phase = "window load";
    const rendererLifecycle = { mainNavigations: 0, loadFailures: 0, gone: "", unresponsive: false };
    const navigationVerified = require("./navigation-events").observeNavigationEvents(window.webContents);
    window.webContents.on("did-start-navigation", (_event, _url, _sameDocument, isMainFrame) => {
        if (isMainFrame) rendererLifecycle.mainNavigations++;
    });
    window.on("unresponsive", () => {
        rendererLifecycle.unresponsive = true;
    });
    // CSS transition assertions need compositor frames even if the test window
    // is covered by the desktop app that launched it.
    window.webContents.setBackgroundThrottling(false);
    window.webContents.on("console-message", (_consoleEvent, ...details) => {
        consoleMessages.push(
            details
                .map((detail) => (typeof detail === "object" ? detail.message : String(detail)))
                .filter(Boolean)
                .join(" | ")
        );
    });
    window.webContents.on("did-fail-load", (_loadEvent, code, description) => {
        rendererLifecycle.loadFailures++;
        finish({ ok: false, error: `did-fail-load ${code}: ${description}` });
    });
    window.webContents.on("render-process-gone", (_goneEvent, details) => {
        rendererLifecycle.gone = [
            "clean-exit",
            "abnormal-exit",
            "killed",
            "crashed",
            "oom",
            "launch-failed",
            "integrity-failure"
        ].includes(details.reason)
            ? details.reason
            : "unknown";
        finish({ ok: false, error: `render-process-gone: ${details.reason}` });
    });
    window.webContents.on("did-finish-load", async () => {
        const windowRole = fixtureWindowRole(window, runtimeResources, fixturePolicy.getWindowPreload);
        if (windowRole === "indicator") {
            enhancedTrayRendered = await window.webContents.executeJavaScript(
                `Boolean(document.querySelector("#img")?.src.startsWith("data:image/png;"))`
            );
            return;
        }
        if (windowRole !== "dashboard") throw Error("Unexpected application window role in guarded UI fixture");
        phase = "isolated renderer startup";
        documentIsolation.push(await verifyDocumentIsolation(window.webContents));
        const { installProbeAccess } = require("./probe-access");
        await window.webContents.executeJavaScriptInIsolatedWorld(999, [
            { code: `(${installProbeAccess.toString()})()` }
        ]);
        phase = "initial dashboard paint";
        await acceptance.initial(window);
        phase = "profile startup";
        if (process.env.CFW_ACCEPTANCE_DAMAGED_INDEX === "1") {
            const deadline = Date.now() + 15000;
            let recovered;
            while (Date.now() < deadline) {
                recovered = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                    {
                        code: `(() => {
                        const home = globalThis.__CFW_PROBE__.components().find(vm => vm.$options.name === 'landing-page');
                        return home && !home.isInitializing ? { index: home.profiles.index, count: home.profiles.files.length,
                            recovered: !!home.profilesRecovery, connected: /Connected|已连接/.test(document.querySelector('.clash-status-hint')?.textContent || '') } : null;
                    })()`
                    }
                ]);
                if (recovered) break;
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
            assert.deepEqual(recovered, { index: -1, count: 2, recovered: true, connected: true });
            const folder = path.join(app.getPath("home"), ".config", "clash", "profiles");
            const quarantine = fs.readdirSync(folder).find((name) => /^list\.corrupt-.*\.yml$/.test(name));
            assert.ok(quarantine);
            assert.deepEqual(fs.readFileSync(path.join(folder, quarantine)), Buffer.alloc(2752));
            acceptance.report.visualMatrix = await require("./visual-matrix").captureVisualMatrix(window, acceptance);
            await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                { code: `globalThis.__CFW_PROBE__.root().$router.push('/home/server')` }
            ]);
            await new Promise((resolve) => setTimeout(resolve, 250));
            const retry = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(async () => {
                    const notice = document.querySelector('.cfw-profile-recovery');
                    if (!notice || /CFW_[A-Z_]+/.test(notice.textContent)) return false;
                    const home = globalThis.__CFW_PROBE__.components().find(vm => vm.$options.name === 'landing-page');
                    await home.retryProfiles();
                    return home.profiles.index === -1 && document.querySelectorAll('.cfw-profile-recovery-actions button').length === 2;
                })()`
                }
            ]);
            assert.equal(retry, true);
            await acceptance.capture(window, "damaged-index-after-retry");
            finish({ ok: true, visualMatrixOnly: true, profileRecovery: recovered });
            return;
        }
        if (process.env.CFW_ACCEPTANCE_BOOT_ONLY === "1") {
            await acceptance.routes(window);
            finish({ ok: true, bootOnly: true });
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
        try {
            // Restore Profiles on a fresh renderer, before Home has initialized
            // its data paths. Keep the fixture's real file timestamp authoritative.
            if (!startupProfileReloaded) {
                startupProfileReloaded = true;
                const folder = path.join(app.getPath("home"), ".config", "clash", "profiles");
                // A loaded document can precede the asynchronous Home bootstrap,
                // especially while another build is using the CPU. Prepare the
                // reload fixture only after its real temporary profile is ready.
                const deadline = Date.now() + 10000;
                let profileReady = false;
                while (Date.now() < deadline) {
                    profileReady = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                        {
                            code: `(() => {
                        const root = globalThis.__CFW_PROBE__.root();
                        const findHome = vm => vm?.$options.name === "landing-page" ? vm
                            : globalThis.__CFW_PROBE__.children(vm).map(findHome).find(Boolean);
                        return findHome(root)?.isInitializing === false
                            && root.$store.state.app.profilesPath === ${JSON.stringify(folder)}
                            && Array.isArray(root.$store.state.app.profiles?.files);
                    })()`
                        }
                    ]);
                    if (profileReady) break;
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
                if (!profileReady) throw Error("Initial Home profile directory did not become ready");
                const file = path.join(folder, "startup-time.yml");
                fs.writeFileSync(file, "rules: ['MATCH,DIRECT']\n");
                const modified = new Date(Date.now() - 5 * 60000);
                fs.utimesSync(file, modified, modified);
                await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                    {
                        code: `(async () => {
                    const store = globalThis.__CFW_PROBE__.root().$store;
                    await store.dispatch("APPEND_PROFILE", { profile: { name: "Startup timestamp", time: "startup-time.yml", url: "" } });
                    store.commit("SET_CURRENT_ROUTE_PATH", { path: "/home/server" });
                })()`
                    }
                ]);
                window.webContents.reload();
                return;
            }
            const profileStartupTime = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(() => {
                const root = globalThis.__CFW_PROBE__.root();
                const card = [...document.querySelectorAll(".list-view .list-item")].find(element => element.textContent.includes("Startup timestamp"));
                return root.$route.path === "/home/server" && /5\\s*(?:分钟前|minutes ago)/.test(card?.querySelector(".item-time")?.textContent || "");
            })()`
                }
            ]);
            if (!profileStartupTime)
                throw Error("Restoring Profiles at startup did not load the existing file's actual modification time");
            const result = await window.webContents.executeJavaScript(`({
                processType: typeof process,
                requireType: typeof require,
                staticType: typeof window.__static,
                monacoType: typeof window.__CFW_MONACO__,
                hostType: typeof window.__CFW_HOST__,
                appChildren: document.querySelector("#app").childElementCount,
                menuItems: Array.from(document.querySelectorAll(".main-main-menu li.item")).map(item => item.innerText.trim()),
                route: location.hash
            })`);
            phase = "script isolation";
            const scriptWorkerIsolated = await verifyScriptWorker();
            const isolation = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(() => {
                let nodeModulesBlocked = false;
                try { require('fs'); } catch { nodeModulesBlocked = true; }
                return { rendererSandboxed: globalThis.__CFW_HOST__?.rendererSandboxed === true, nodeModulesBlocked };
            })()`
                }
            ]);
            isolation.rendererSandboxed =
                isolation.rendererSandboxed && window.webContents.getLastWebPreferences().sandbox === true;
            const monacoEditingVerified = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(async () => {
                const container = document.createElement('div');
                container.style.cssText = 'position:fixed;width:400px;height:200px;left:-1000px;top:0';
                document.body.appendChild(container);
                const monaco = globalThis.__CFW_MONACO__;
                const original = monaco.editor.createModel('rules:\\n- MATCH,DIRECT', 'yaml');
                const modified = monaco.editor.createModel('rules:\\n- MATCH,REJECT', 'yaml');
                const editor = monaco.editor.createDiffEditor(container, { renderSideBySide: false, automaticLayout: false, links: false, minimap: { enabled: false } });
                try {
                    const updated = new Promise(resolve => {
                        const timer = setTimeout(() => resolve(false), 5000);
                        const listener = editor.onDidUpdateDiff(() => { clearTimeout(timer); listener.dispose(); resolve(true); });
                    });
                    editor.setModel({ original, modified });
                    return await updated && editor.getLineChanges()?.length > 0 && editor.getModifiedEditor().getValue().includes('REJECT');
                } finally { editor.dispose(); original.dispose(); modified.dispose(); container.remove(); }
            })()`
                }
            ]);
            const isolatedEvalBlocked = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: "(() => { try { Function('return 1')(); return false; } catch (_error) { return true; } })()"
                }
            ]);
            const settingsClick = await window.webContents.executeJavaScript(`(() => {
                const item = Array.from(document.querySelectorAll(".main-main-menu li.item"))
                    .find(candidate => /Settings|设置/i.test(candidate.innerText));
                if (!item) return false;
                item.click();
                return true;
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 750));
            const settings = await window.webContents.executeJavaScript(`({
                route: location.hash,
                visible: Boolean(document.querySelector(".main-setting-view")),
                rightText: document.querySelector(".right-side").innerText.slice(0, 300)
            })`);
            // Fresh profiles now use Mihomo. Select legacy Clash explicitly for
            // the Script-mode checks, which remain a supported legacy capability.
            phase = "language and editor controls";
            const languageHotload = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                { code: `(${verifyLanguageHotload.toString()})()` }
            ]);
            const keyboardNavigation = await verifyKeyboardNavigation(window);
            const editorDigits = await verifyEditorDigits(window);
            const defaultMihomo = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(async () => {
                const root = globalThis.__CFW_PROBE__.root();
                const selected = root.$store.state.app.settings.proxyCore;
                await root.$store.dispatch("SAVE_SETTINGS_OBJECT", { obj: { proxyCore: "clash" } });
                return selected === "mihomo";
            })()`
                }
            ]);
            await new Promise((resolve) => setTimeout(resolve, 250));
            const proxiesClick = await window.webContents.executeJavaScript(`(() => {
                const item = Array.from(document.querySelectorAll(".main-main-menu li.item"))
                    .find(candidate => /Proxies|代理/i.test(candidate.innerText));
                if (!item) return false;
                item.click();
                return true;
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 750));
            const scriptClick = await window.webContents.executeJavaScript(`(() => {
                const button = Array.from(document.querySelectorAll("#main-mode-switcher .btn"))
                    .find(candidate => /Script|脚本/i.test(candidate.innerText));
                if (!button) return false;
                button.click();
                return true;
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 750));
            const proxies = await window.webContents.executeJavaScript(`({
                route: location.hash,
                scriptSelected: Boolean(Array.from(document.querySelectorAll("#main-mode-switcher .btn.selected"))
                    .find(candidate => /Script|脚本/i.test(candidate.innerText))),
                modeButtons: Array.from(document.querySelectorAll("#main-mode-switcher .btn"))
                    .map(button => ({ text: button.innerText.trim(), className: button.className }))
            })`);
            const profilesClick = await window.webContents.executeJavaScript(`(() => {
                const item = Array.from(document.querySelectorAll(".main-main-menu li.item"))
                    .find(candidate => /Profiles|配置/i.test(candidate.innerText));
                if (!item) return false;
                item.click();
                return true;
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 750));
            phase = "profile download";
            const yaml = require(path.join(root, "app/main/node_modules/yaml"));
            const directory = path.join(app.getPath("home"), ".config", "clash", "profiles");
            const readList = () => yaml.parse(fs.readFileSync(path.join(directory, "list.yml"), "utf8"));
            let downloadClick, updateAllClick, profiles;
            const subscription = await require("./profile-subscription")({
                controllerRequests,
                async click(version) {
                    if (version === 1) {
                        downloadClick = await window.webContents.executeJavaScript(`(() => {
                            const input = document.querySelector(".remote-view input");
                            const button = document.querySelector(".remote-view .btns-container > div");
                            if (!input || !button?.getClientRects().length) return false;
                            input.value = ${JSON.stringify(profileUrl)};
                            input.dispatchEvent(new Event("input", { bubbles: true }));
                            button.click();
                            return true;
                        })()`);
                        return downloadClick;
                    }
                    phase = "profile update all";
                    profiles = await window.webContents.executeJavaScript(`(() => {
                        const button = document.querySelector(".update-all-btn");
                        if (!button?.getClientRects().length) return null;
                        const before = {
                            route: location.hash,
                            profileItems: document.querySelectorAll(".list-view .list-item").length
                        };
                        button.click();
                        return before;
                    })()`);
                    updateAllClick = !!profiles;
                    return updateAllClick;
                },
                inspect: () =>
                    window.webContents.executeJavaScriptInIsolatedWorld(999, [
                        {
                            code: `(() => {
                        const components = globalThis.__CFW_PROBE__.components();
                        const home = components.find(vm => vm.$options.name === "landing-page");
                        const page = components.find(vm => vm.$options.methods?.handleUpdateAllProfiles);
                        const { files, index } = home.profiles;
                        const file = files[index];
                        const card = document.querySelectorAll(".list-view .list-item")[index];
                        const status = home.profileActivation;
                        return {
                            time: file?.url === ${JSON.stringify(profileUrl)} ? file.time : null,
                            busy: !!home.proxyBusy || !page || page.btnType === 3 || !!page.profileCancellations[file?.time],
                            applied: status?.phase === "applied",
                            assigned: status?.runningTime === file?.time,
                            highlighted: card?.classList.contains("item-cur") && card.getAttribute("aria-busy") === "false",
                            alert: !!document.querySelector(".main-alert-view-plugin") || !!page?.downloadNotice
                        };
                    })()`
                        }
                    ]),
                readSaved() {
                    const list = readList();
                    const selected = list.files[list.index];
                    if (selected?.url !== profileUrl || path.basename(selected.time) !== selected.time) return;
                    const content = yaml.parse(fs.readFileSync(path.join(directory, selected.time), "utf8"));
                    return { time: selected.time, version: content?.["profile-version"] };
                }
            });
            const profileRequestCount = controllerRequests.filter((request) => request.url === "/profile.yaml").length;
            const profileRequestSeen = profileRequestCount > 0;
            const profileUpdatePersisted = subscription.version === profileRequestCount;
            phase = "profile activation";
            const verifiedProfileSelection =
                !!subscription.time &&
                (await require("./profile-selection")({
                    window,
                    controllerRequests,
                    readList,
                    downloadedTime: subscription.time
                }));
            if (!verifiedProfileSelection) throw Error("Could not verify both profile selections");
            const pageResults = await window.webContents.executeJavaScript(`(async () => {
                const pages = [
                    [/General|主页/i, "#/home/general"],
                    [/Proxies|代理/i, "#/home/proxy"],
                    [/Profiles|配置/i, "#/home/server"],
                    [/Logs|日志/i, "#/home/log"],
                    [/Connections|连接/i, "#/home/connection"],
                    [/Settings|设置/i, "#/home/setting"],
                    [/Feedback|About|关于/i, "#/home/about"]
                ];
                const results = [];
                for (const [label, expectedRoute] of pages) {
                    const item = Array.from(document.querySelectorAll(".main-main-menu li.item"))
                        .find(candidate => label.test(candidate.innerText));
                    if (!item) {
                        results.push({ expectedRoute, clicked: false });
                        continue;
                    }
                    item.click();
                    await new Promise(resolve => setTimeout(resolve, 300));
                    results.push({
                        expectedRoute,
                        clicked: true,
                        route: location.hash,
                        rightChildren: document.querySelector(".right-side")?.childElementCount || 0
                    });
                }
                return results;
            })()`);
            const allPagesRendered = pageResults.every(
                (page) => page.clicked && page.route === page.expectedRoute && page.rightChildren > 0
            );
            await acceptance.routes(window);
            let connectionsPerformance;
            if (process.env.CFW_ACCEPTANCE_VISUAL_MATRIX === "1") {
                phase = "locale and theme visual matrix";
                acceptance.report.visualMatrix = await require("./visual-matrix").captureVisualMatrix(
                    window,
                    acceptance
                );
                finish({
                    ok:
                        allPagesRendered &&
                        monacoEditingVerified &&
                        isolation.rendererSandboxed &&
                        isolation.nodeModulesBlocked,
                    visualMatrixOnly: true,
                    isolation,
                    monacoEditingVerified,
                    navigation: { allPagesRendered }
                });
                return;
            }
            if (process.env.CFW_CONNECTIONS_PERF === "1") {
                phase = "100,000 live connections";
                const payloadBytes = controller.startLoad(require("../large-connections").largeConnections());
                try {
                    const { verifyLargeConnections } = require("./large-connections");
                    connectionsPerformance = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                        { code: `(${verifyLargeConnections.toString()})(${acceptance.enabled},${snapshotCount})` }
                    ]);
                    if (acceptance.enabled) {
                        connectionsPerformance.payloadBytes = payloadBytes;
                        acceptance.report.connectionsMemory = await acceptance.memory(
                            window,
                            "100k connections processed"
                        );
                        await window.webContents.executeJavaScript(
                            `document.querySelectorAll('.main-main-menu li.item')[4].click()`
                        );
                        await new Promise((resolve) => setTimeout(resolve, 400));
                        await acceptance.capture(window, "connections-100k-complete");
                    }
                } finally {
                    controller.stopLoad();
                }
            }
            if (process.env.CFW_ACCEPTANCE_METRICS_ONLY === "1") {
                finish({
                    ok:
                        allPagesRendered &&
                        monacoEditingVerified &&
                        scriptWorkerIsolated &&
                        isolatedEvalBlocked &&
                        isolation.rendererSandboxed &&
                        isolation.nodeModulesBlocked,
                    measurementOnly: true,
                    connectionsPerformance,
                    isolation,
                    monacoEditingVerified,
                    navigation: { allPagesRendered }
                });
                return;
            }
            phase = "page UI regressions";
            const { verifyUiRegressions } = require("./ui-regressions");
            const { captureViewportStage } = require("./viewport-screenshot");
            const screenshots = new Map();
            const screenshotDirectory = process.env.CFW_SECURITY_SMOKE_SCREENSHOTS;
            if (screenshotDirectory) fs.mkdirSync(screenshotDirectory, { recursive: true });
            const screenshotTimer =
                screenshotDirectory &&
                setInterval(async () => {
                    try {
                        const { stage, operation, state } = await window.webContents.executeJavaScriptInIsolatedWorld(
                            999,
                            [
                                {
                                    code: `(() => {
                        const home = globalThis.__CFW_PROBE__.components().find(vm => vm.$options.name === 'landing-page');
                        const alert = document.querySelector('.main-alert-view-plugin');
                        return {stage: globalThis.__cfwScreenshotStage, operation: globalThis.__cfwUiOperation, state: {
                            busy: home?.proxyBusy === true, mixin: home?.isMixinEnable === true, tun: home?.isTunEnable === true,
                            applying: Number(home?.profileApplyCount) || 0, selected: home?.profiles?.index >= 0,
                            alert: !!alert
                        }};
                    })()`
                                }
                            ]
                        );
                        lastUiState = state;
                        if (typeof operation === "string" && /^[a-z-]{1,64}$/.test(operation))
                            phase = `page UI regressions (${operation})`;
                        if (
                            ![
                                "replacement-list",
                                "tap-scroll",
                                "editor-light-expanded",
                                "editor-dark-expanded",
                                "diff-side-by-side",
                                "tun-preview"
                            ].includes(stage) ||
                            screenshots.has(stage)
                        )
                            return;
                        screenshots.set(
                            stage,
                            window.webContents.capturePage().then(async (image) => {
                                fs.writeFileSync(path.join(screenshotDirectory, `${stage}.png`), image.toPNG());
                                await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                                    {
                                        code: `globalThis.__cfwScreenshotCaptured = ${JSON.stringify(stage)}`
                                    }
                                ]);
                            })
                        );
                    } catch (_closing) {}
                }, 50);
            let uiRegressions;
            const { runUiProbe } = require("./probe-error-boundary");
            const { installUiFailureSignals } = require("./probe-failure-signals");
            await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(${installUiFailureSignals.toString()})(${runUiProbe.toString()})`
                }
            ]);
            const probeUrl = window.webContents.getURL();
            const navigationsBeforeProbe = rendererLifecycle.mainNavigations;
            try {
                let probe;
                try {
                    probe = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                        {
                            code: `(${runUiProbe.toString()})(() => (${verifyUiRegressions.toString()})(${JSON.stringify(process.platform)}, (${captureViewportStage.toString()}), ${Boolean(screenshotDirectory)}), () => globalThis.__cfwUiOperation)`
                        }
                    ]);
                } catch (_contextFailure) {
                    const signals = await window.webContents
                        .executeJavaScriptInIsolatedWorld(999, [
                            {
                                code: "globalThis.__cfwUiFailureSignals?.snapshot() || {installed: false}"
                            }
                        ])
                        .catch(() => ({ installed: false, contextUnavailable: true }));
                    const diagnostic = {
                        signals,
                        mainNavigations: rendererLifecycle.mainNavigations - navigationsBeforeProbe,
                        sameDocument: !window.webContents.isDestroyed() && window.webContents.getURL() === probeUrl,
                        loadFailures: rendererLifecycle.loadFailures,
                        rendererGone: rendererLifecycle.gone,
                        unresponsive: rendererLifecycle.unresponsive
                    };
                    throw Error(`UI_PROBE_CONTEXT_FAILURE ${JSON.stringify(diagnostic)}`);
                }
                if (!probe.ok) {
                    phase = `page UI regressions (${probe.failure.stage})`;
                    const fade = probe.failure.fade ? `; fade=${JSON.stringify(probe.failure.fade)}` : "";
                    throw Error(
                        `UI probe failed: ${probe.failure.kind}; ${probe.failure.code}; ${probe.failure.location || "no anonymous location"}${fade}`
                    );
                }
                uiRegressions = probe.value;
            } finally {
                clearInterval(screenshotTimer);
                await Promise.all(screenshots.values());
            }
            uiRegressions.trayProxyProgress = require("./tray-progress").verifyTrayProgress(require("electron"));
            uiRegressions.trayNodeMetadata = await require("./tray-node-metadata").verifyTrayNodeMetadata(
                require("electron")
            );
            uiRegressions.mihomoVersionNavigation = dashboard.verified();
            uiRegressions.languageHotload = languageHotload;
            uiRegressions.profileStartupTime = profileStartupTime;
            uiRegressions.verifiedProfileSelection = verifiedProfileSelection;
            uiRegressions.navigationEvents = navigationVerified();
            uiRegressions.editorDigits = editorDigits;
            uiRegressions.keyboardNavigation = keyboardNavigation;
            const indicatorWindow = BrowserWindow.getAllWindows().find(
                (candidate) =>
                    fixtureWindowRole(candidate, runtimeResources, fixturePolicy.getWindowPreload) === "indicator"
            );
            let indicatorUpdates = false;
            if (indicatorWindow) {
                const initialFrame = await indicatorWindow.webContents.executeJavaScript(
                    `document.querySelector("#img").src`
                );
                const frameDeadline = Date.now() + 1500;
                while (Date.now() < frameDeadline && !indicatorUpdates) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    indicatorUpdates =
                        initialFrame !==
                        (await indicatorWindow.webContents.executeJavaScript(`document.querySelector("#img").src`));
                }
                if (process.platform === "win32") {
                    phase = "indicator restores the hidden dashboard";
                    window.hide();
                    if (window.isVisible()) throw Error("Dashboard did not hide before the indicator check");
                    const clicked = await indicatorWindow.webContents.executeJavaScript(`(() => {
                        const target = document.getElementById("click-target");
                        const bounds = target.getBoundingClientRect();
                        if (Math.abs(bounds.left - innerWidth / 2) > 1 || Math.abs(bounds.right - innerWidth) > 1)
                            return false;
                        target.click();
                        return true;
                    })()`);
                    const deadline = Date.now() + 3000;
                    while (!window.isVisible() && Date.now() < deadline)
                        await new Promise((resolve) => setTimeout(resolve, 25));
                    uiRegressions.indicatorShowsDashboard = clicked && window.isVisible();
                }
            }
            if (process.platform === "linux") {
                // The shared renderer still emits frames; Linux deliberately does
                // not render them or create the Windows indicator window.
                uiRegressions.linuxEnhancedTrayUnavailable = !enhancedTrayRendered && !indicatorWindow;
            } else {
                uiRegressions.enhancedTray = enhancedTrayFrames > 0 && enhancedTrayRendered && indicatorUpdates;
            }
            phase = "recursive page interaction audit";
            dialog.showMessageBox = async () => ({ response: 0 });
            const {
                verifyInteractionAudit,
                waitForAuditCondition,
                waitForConnectionCopy
            } = require("./interaction-audit");
            const { verifyProxyNodeSelection } = require("./proxy-selection-proof");
            const interactionAudit = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(${verifyInteractionAudit.toString()})(${JSON.stringify(process.platform)}, ${verifyProxyNodeSelection.toString()}, ${waitForAuditCondition.toString()}, ${waitForConnectionCopy.toString()})`
                }
            ]);
            finish({
                ok:
                    documentIsolation.length === 2 &&
                    result.processType === "undefined" &&
                    result.requireType === "undefined" &&
                    result.staticType === "undefined" &&
                    result.monacoType === "undefined" &&
                    result.hostType === "undefined" &&
                    isolation.rendererSandboxed &&
                    isolation.nodeModulesBlocked &&
                    monacoEditingVerified &&
                    result.appChildren > 0 &&
                    settingsClick &&
                    settings.visible &&
                    defaultMihomo &&
                    proxiesClick &&
                    scriptClick &&
                    proxies.scriptSelected &&
                    profilesClick &&
                    downloadClick &&
                    profiles.profileItems > 0 &&
                    profileRequestSeen &&
                    updateAllClick &&
                    profileRequestCount > 1 &&
                    profileUpdatePersisted &&
                    allPagesRendered &&
                    scriptWorkerIsolated &&
                    isolatedEvalBlocked &&
                    Object.values(uiRegressions).every(Boolean) &&
                    securityConfirmations === 2,
                uiRegressions,
                connectionsPerformance,
                interactionAudit,
                error: Object.values(uiRegressions).every(Boolean)
                    ? undefined
                    : `UI regressions failed: ${Object.entries(uiRegressions)
                          .filter(([_name, passed]) => !passed)
                          .map(([name]) => name)
                          .join(", ")}`,
                result,
                scriptWorkerIsolated,
                isolatedEvalBlocked,
                documentIsolation,
                isolation,
                monacoEditingVerified,
                navigation: {
                    settingsClick,
                    settings,
                    defaultMihomo,
                    proxiesClick,
                    scriptClick,
                    proxies,
                    profilesClick,
                    downloadClick,
                    profiles,
                    profileRequestSeen,
                    updateAllClick,
                    profileRequestCount,
                    profileUpdatePersisted,
                    subscriptionSamples: subscription.observations,
                    pageResults,
                    allPagesRendered
                },
                controllerRequests,
                consoleMessages
            });
        } catch (error) {
            const stage =
                !window.webContents.isDestroyed() &&
                (await window.webContents
                    .executeJavaScriptInIsolatedWorld(999, [{ code: "globalThis.__cfwAuditStage || ''" }])
                    .catch(() => ""));
            finish({
                ok: false,
                error: `${phase}${stage ? ` (${stage})` : ""}: ${error.stack || error.message}`,
                consoleMessages
            });
        }
    });
});

function finish(result) {
    if (acceptance.enabled) result.acceptance = acceptance.report;
    result.runtimeResources = runtimeResources?.report;
    result.protocolRegistrationIntercepted = applicationEffects.protocolRegistrations.includes("clash");
    if (result.ok && !result.protocolRegistrationIntercepted) {
        result.ok = false;
        result.error = "ordinary startup did not hit the protocol mock";
    }
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    controller.close();
    if (process.env.CFW_SECURITY_SMOKE_RESULT) {
        fs.writeFileSync(process.env.CFW_SECURITY_SMOKE_RESULT, JSON.stringify(result));
    }
    process.stdout.write(`CFW_SECURITY_SMOKE ${JSON.stringify(result)}\n`);
    const exitCode = result.ok ? 0 : 1;
    app.exit(exitCode);
    setTimeout(() => process.exit(exitCode), 1000).unref();
}

process.on("unhandledRejection", (error) => finish({ ok: false, error: error?.message || String(error) }));

process.on("exit", () => {
    process.chdir(root);
    const resolved = path.resolve(temporaryRoot);
    const expectedPrefix = path.resolve(os.tmpdir(), "cfw-security-smoke-");
    if (resolved.startsWith(expectedPrefix)) fs.rmSync(resolved, { recursive: true, force: true });
});

controllerServer.on("error", (error) => finish({ ok: false, error: error.message, consoleMessages }));
controllerServer.listen(0, "127.0.0.1", async () => {
    const { port } = controllerServer.address();
    profileUrl = `http://127.0.0.1:${port}/profile.yaml`;
    const clashDirectory = path.join(app.getPath("home"), ".config", "clash");
    fs.mkdirSync(clashDirectory, { recursive: true });
    if (process.env.CFW_ACCEPTANCE_DAMAGED_INDEX === "1") {
        const folder = path.join(clashDirectory, "profiles");
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, "list.yml"), Buffer.alloc(2752));
        for (const name of ["recovered-local.yml", "another-local.yml"])
            fs.writeFileSync(path.join(folder, name), "proxies: []\nproxy-groups: []\nrules: ['MATCH,DIRECT']\n");
    }
    if (applicationRoot.endsWith(".asar")) {
        // A real core would follow randomized ports. This fixture's loopback
        // controller is fixed; preserve the explicit saved port preference.
        fs.writeFileSync(
            path.join(clashDirectory, "cfw-settings.yaml"),
            "randomControllerPort: false\nrandomMixedPort: false\n"
        );
    }
    const fixtureWorkingDirectory = path.join(temporaryRoot, "working-directory");
    const fixtureFiles = path.join(fixtureWorkingDirectory, "static", "files");
    runtimeResources = await require("./runtime-resources").inspectRuntimeResources(applicationRoot);
    const packagedFiles =
        runtimeResources.nativeFiles ||
        path.join(root, "app", "build/native", fixtureHost.sourceTarget, "static", "files");
    const { CORE_TYPES, resolveCoreBinaryPath } = require(
        path.join(applicationRoot, "src/shared/core/clash-core/core-selection")
    );
    for (const relative of nativeFixtureFiles({ resolveCoreBinaryPath, coreTypes: Object.values(CORE_TYPES) })) {
        const destination = path.join(fixtureFiles, relative);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(packagedFiles, relative), destination);
    }
    fs.writeFileSync(
        path.join(fixtureWorkingDirectory, "package.json"),
        JSON.stringify({
            name: "cfw-electron-security-smoke",
            version: "1.0.0"
        })
    );
    process.chdir(fixtureWorkingDirectory);
    fs.writeFileSync(
        path.join(clashDirectory, "config.yml"),
        [
            `mixed-port: ${await require(path.join(root, "app/main/node_modules/get-port"))({ host: "127.0.0.1" })}`,
            `external-controller: 127.0.0.1:${port}`,
            "secret: ''",
            "mode: rule",
            "proxies: []",
            "proxy-groups: []",
            "rules:",
            "  - MATCH,DIRECT",
            ""
        ].join("\n")
    );
    assert.equal(
        app.setAsDefaultProtocolClient,
        applicationEffects.registerProtocol,
        "protocol mock must be installed before ordinary startup"
    );
    assert.equal(app.relaunch, applicationEffects.relaunch, "relaunch mock must be installed before ordinary startup");
    assert.equal(
        require("node:module").createRequire(runtimeResources.mainEntry)("electron"),
        fixturePolicy.adapter,
        "ordinary entry must load the isolated native adapter"
    );
    phase = "native application startup";
    require(runtimeResources.mainEntry);
});
