"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Optional measurements share the audited smoke fixture's native boundaries.
// Reports contain numeric metrics and fixed scene names, never app state/URLs.
function createAcceptanceEvidence({ app, screen, directory, launchedAt }) {
    if (!Number.isFinite(launchedAt)) launchedAt = Date.now();
    const enabled = Boolean(directory);
    const report = {
        launchedAt: new Date(launchedAt).toISOString(),
        versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
        coldStartDefinition:
            "spawn to production-visible window with populated DOM and non-flat captured application frame, fresh process and empty profile; OS filesystem caches are not flushed",
        memoryUnit: "KiB",
        scenes: []
    };
    if (enabled) fs.mkdirSync(directory, { recursive: true });
    async function memory(window, stage) {
        const heap = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
            {
                code: "({ usedJSHeapSize: performance.memory?.usedJSHeapSize, totalJSHeapSize: performance.memory?.totalJSHeapSize })"
            }
        ]);
        const processes = app
            .getAppMetrics()
            .map((item) => ({ type: item.type, cpuPercent: item.cpu.percentCPUUsage, ...item.memory }));
        return {
            stage,
            heapBytes: heap,
            processes,
            workingSetSizeKiB: processes.reduce((sum, item) => sum + item.workingSetSize, 0)
        };
    }
    async function capture(window, name) {
        if (!enabled) return;
        const alert = await window.webContents.executeJavaScript(`(() => {
            const modal = document.querySelector('.main-alert-view-plugin');
            return modal ? { code: modal.textContent.match(/CFW_[A-Z_]+/)?.[0] || 'UNCLASSIFIED' } : null;
        })()`);
        if (alert) throw Error(`Unexpected alert before acceptance scene ${name} (${alert.code})`);
        if (process.env.CFW_ACCEPTANCE_DAMAGED_INDEX !== "1") {
            const recoveryControls = await window.webContents.executeJavaScript(
                "Boolean(document.querySelector('.cfw-profile-recovery-actions'))"
            );
            if (recoveryControls) throw Error(`Healthy acceptance scene unexpectedly shows recovery actions: ${name}`);
        }
        await window.webContents.executeJavaScript(
            "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
        );
        const image = await window.webContents.capturePage();
        fs.writeFileSync(path.join(directory, `${name}.png`), image.toPNG());
        report.scenes.push({ name, ...image.getSize() });
    }
    async function initial(window) {
        if (!enabled || report.coldStartMs !== undefined) return;
        await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const deadline = performance.now() + 15000;
            const tick = () => {
                if (document.querySelectorAll('.main-main-menu li.item').length >= 7 && document.querySelector('.right-side')?.children.length)
                    requestAnimationFrame(() => requestAnimationFrame(resolve));
                else if (performance.now() > deadline) reject(Error('Initial application paint timed out'));
                else setTimeout(tick, 10);
            }; tick();
        })`);
        // Hidden windows can have populated DOM while capturePage still returns
        // a flat background. Wait for production to show and verify real pixels.
        const deadline = Date.now() + 15000;
        let initialImage, lastFrame;
        while (Date.now() < deadline) {
            if (window.isVisible()) {
                const candidate = await window.webContents.capturePage();
                const { width, height } = candidate.getSize(),
                    bitmap = candidate.toBitmap(),
                    colors = new Set();
                lastFrame = { width, height, bitmapBytes: bitmap.length };
                for (let y = 100; y < height; y += Math.max(1, Math.floor(height / 30))) {
                    for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 40))) {
                        const offset = (y * width + x) * 4;
                        colors.add(`${bitmap[offset]},${bitmap[offset + 1]},${bitmap[offset + 2]}`);
                    }
                }
                lastFrame.sampledColors = colors.size;
                if (colors.size >= 16) {
                    initialImage = candidate;
                    report.initialFrame = { visible: true, sampledColors: colors.size, minimumColors: 16 };
                    break;
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!initialImage) {
            const startup = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
                {
                    code: `(() => { const home = globalThis.__CFW_PROBE__.components().find(vm => vm.$options.name === 'landing-page'); return { home: !!home, initializing: home?.isInitializing, launching: home?.isLaunching, hideAfterStartup: home?.settings?.hideAfterStartup, configured: !!home?.clashPath, profilesConfigured: !!home?.$store.state.app.profilesPath }; })()`
                }
            ]);
            throw Error(
                `Initial application frame remained hidden or flat: ${JSON.stringify({ visible: window.isVisible(), ...lastFrame, startup })}`
            );
        }
        report.firstPaintAt = new Date().toISOString();
        report.coldStartMs = Date.now() - launchedAt;
        report.window = {
            contentSize: window.getContentSize(),
            deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor
        };
        report.idleMemory = await memory(window, "first application paint");
        fs.writeFileSync(path.join(directory, "initial-general.png"), initialImage.toPNG());
        report.scenes.push({ name: "initial-general", ...initialImage.getSize() });
    }
    async function routes(window) {
        if (!enabled) return;
        const pages = [
            ["general", "General|主页"],
            ["proxies", "Proxies|代理"],
            ["profiles", "Profiles|配置"],
            ["logs", "Logs|日志"],
            ["connections", "Connections|连接"],
            ["settings", "Settings|设置"],
            ["about", "Feedback|About|关于"]
        ];
        for (const [name, label] of pages) {
            await window.webContents.executeJavaScript(`(() => {
                const item = [...document.querySelectorAll('.main-main-menu li.item')].find(item => new RegExp(${JSON.stringify(label)}, 'i').test(item.innerText));
                if (!item) throw Error('Missing acceptance route'); item.click();
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 400));
            await capture(window, name);
        }
        report.navigationMemory = await memory(window, "seven routes visited");
    }
    return { enabled, report, initial, routes, capture, memory };
}

module.exports = { createAcceptanceEvidence };
