// @ts-check
"use strict";

const { installEditShortcuts } = require("./install-edit-shortcuts");
const { createTranslator } = require("../../../shared/core/i18n/language");
/** @typedef {import('./install-edit-shortcuts').InputEvent} InputEvent */
/** @typedef {{reason:string}} RendererExitDetails */
/** @typedef {import('./install-edit-shortcuts').EditableWebContents & {on(name:'will-navigate',listener:(event:InputEvent)=>void):unknown,on(name:'render-process-gone',listener:(event:unknown,details:RendererExitDetails)=>unknown):unknown}} ShellWebContents */
/** @typedef {{webContents:ShellWebContents,setMenu:(value:null)=>void,loadURL:(url:string,options:{userAgent:string})=>unknown,on?:(name:'closed',listener:()=>void)=>unknown,isDestroyed?:()=>boolean}} ShellWindow */
/**
 * @typedef {{BrowserWindow:new(options:Record<string,unknown>)=>ShellWindow,
 * nativeTheme:{shouldUseDarkColors:boolean},path:Pick<typeof import('node:path'),'resolve'|'join'>,
 * preloadPath:string,staticRoot:string,isLinux:()=>boolean,app:{getVersion:()=>string,quit:()=>unknown,isQuiting?:boolean},
 * dialog:{showMessageBox:(window:ShellWindow,options:Record<string,unknown>)=>Promise<{response:number}>},
 * platform?:NodeJS.Platform,url:string,getLanguage?:()=>{dashboardCrashed:()=>string,reloadDashboard:()=>string,
 * dashboardIsolationFailed:()=>string,retryDashboard:()=>string,exitApplication:()=>string,
 * checkSystemProxyOnExit:()=>string,checkDnsOnExit:()=>string},onRelaunch:()=>void,
 * cleanupBlockedExit:()=>Promise<{proxy:boolean,dns:boolean}>,
 * showStartupNotice:(options:Record<string,unknown>)=>Promise<{response:number}>,
 * initializeRenderer?:(window:ShellWindow,onIsolationFailure:(current:()=>boolean)=>Promise<void>)=>void}} MainWindowDependencies
 */

/** Owns one secured dashboard shell and the lifetime of its crash prompt. */
class MainWindowShell {
    #dependencies;
    #retired = false;
    /** @type {ShellWindow|undefined} */
    #window;
    /** @type {import('./install-edit-shortcuts').EditShortcuts|undefined} */
    #editShortcuts;
    /** @type {Promise<void>|undefined} */
    #crashPrompt;
    /** @param {MainWindowDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    create() {
        if (this.#retired) throw Error("Dashboard window shell is closed");
        if (this.#window) return this.#window;
        const {
            BrowserWindow,
            nativeTheme,
            path,
            preloadPath,
            staticRoot,
            isLinux,
            platform = process.platform,
            initializeRenderer
        } = this.#dependencies;
        /** @type {Record<string,unknown>} */
        const options = {
            height: 603,
            width: 850,
            minWidth: 850,
            minHeight: 603,
            backgroundColor: nativeTheme.shouldUseDarkColors ? "#272531" : "#f5f5f5",
            useContentSize: true,
            show: false,
            minimizable: true,
            frame: false,
            titleBarStyle: "hidden",
            webPreferences: {
                // Dashboard code lives in the private world of a sandboxed preload.
                nodeIntegration: false,
                webSecurity: true,
                nodeIntegrationInWorker: false,
                contextIsolation: true,
                sandbox: true,
                preload: path.resolve(preloadPath)
            }
        };
        if (isLinux()) options.icon = path.join(staticRoot, "imgs", "icon_512.png");
        const window = new BrowserWindow(options);
        this.#window = window;
        initializeRenderer?.(window, this.#isolationFailure);
        window.setMenu(null);
        this.#editShortcuts = installEditShortcuts(window.webContents, platform);
        window.webContents.on("will-navigate", (event) => event.preventDefault());
        window.webContents.on("render-process-gone", (_event, details) => this.rendererGone(details));
        window.on?.("closed", () => this.dispose());
        this.#load(window);
        return window;
    }
    /** @param {ShellWindow} window */
    #load(window) {
        const { url, app } = this.#dependencies;
        return window.loadURL(url, { userAgent: `ClashforWindows/${app.getVersion()}` });
    }
    /** @param {()=>boolean} current */
    #isolationFailure = async (current) => {
        const window = this.#window;
        const { app, showStartupNotice, getLanguage } = this.#dependencies;
        const active = () => !this.#retired && !app.isQuiting && current();
        if (!window || !active()) return;
        const labels = getLanguage?.() ?? createTranslator(1);
        try {
            // The dashboard may still be hidden and has no working IPC.
            const result = await showStartupNotice({
                type: "error",
                title: "Clash for Windows",
                message: labels.dashboardIsolationFailed(),
                buttons: [labels.retryDashboard(), labels.exitApplication()],
                defaultId: 0,
                cancelId: 1
            });
            if (!active()) return;
            if (result.response === 0) {
                await this.#load(window);
                return;
            }
        } catch {
            if (!active()) return;
        }
        const result = await this.#dependencies.cleanupBlockedExit().catch(() => ({ proxy: false, dns: false }));
        if (!result.proxy || !result.dns) {
            const message = [!result.proxy && labels.checkSystemProxyOnExit(), !result.dns && labels.checkDnsOnExit()]
                .filter(Boolean)
                .join("\n");
            try {
                await showStartupNotice({
                    type: "warning",
                    title: "Clash for Windows",
                    message,
                    buttons: [labels.exitApplication()]
                });
            } catch {
                // A native dialog failure must not prevent an explicit exit.
            }
        }
        app.isQuiting = true;
        app.quit();
    };
    /** @param {RendererExitDetails} details */
    rendererGone(details) {
        if (
            this.#retired ||
            (this.#dependencies.platform || process.platform) === "darwin" ||
            details.reason !== "crashed"
        )
            return Promise.resolve();
        // Repeated renderer-exit events share one decision for this window.
        return (this.#crashPrompt ||= Promise.resolve()
            .then(() => this.#prompt())
            .finally(() => {
                this.#crashPrompt = undefined;
            }));
    }
    async #prompt() {
        const window = this.#window;
        if (this.#retired || !window || window.isDestroyed?.()) return;
        const { getLanguage, dialog, app, onRelaunch } = this.#dependencies;
        const fallback = createTranslator(1);
        const labels = getLanguage
            ? getLanguage()
            : {
                  dashboardCrashed: () => String(fallback.t("dashboardCrashed", {})),
                  reloadDashboard: () => String(fallback.t("reloadDashboard", {})),
                  exitApplication: () => String(fallback.t("exitApplication", {}))
              };
        let result;
        try {
            result = await dialog.showMessageBox(window, {
                type: "error",
                title: "Clash for Windows",
                message: labels.dashboardCrashed(),
                buttons: [labels.reloadDashboard(), labels.exitApplication()]
            });
        } catch (_error) {
            // Closing the owning native window can reject an outstanding dialog.
            return;
        }
        if (this.#retired || window.isDestroyed?.()) return;
        if (result.response === 0) onRelaunch();
        else app.quit();
    }
    dispose() {
        this.#retired = true;
        this.#editShortcuts?.dispose();
    }
}
/** @param {MainWindowDependencies} dependencies */
function createMainWindow(dependencies) {
    return new MainWindowShell(dependencies).create();
}
module.exports = { createMainWindow, MainWindowShell };
