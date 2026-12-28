// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
/** @typedef {{crop:(bounds:{x:number,y:number,width:number,height:number})=>IndicatorImage,resize:(size:{height:number})=>IndicatorImage,getSize:()=>{width:number,height:number},toDataURL:()=>string,setTemplateImage:(value:boolean)=>void}} IndicatorImage */
/** @typedef {{webContents:import('../../core/native/ipc-sender').RendererTarget & {mainFrame:unknown},loadFile:(file:string)=>void|Promise<void>,show:()=>void,destroy:()=>void,setBounds:(bounds:{height:number,width:number})=>void,isDestroyed?:()=>boolean}} IndicatorWindow */
/**
 * @typedef {{show:boolean,alwaysOnTop:boolean,closable:boolean,focusable:boolean,frame:boolean,
 * useContentSize:boolean,maximizable:boolean,transparent:boolean,minimizable:boolean,resizable:boolean,
 * webPreferences:{nodeIntegration:boolean,nodeIntegrationInWorker:boolean,contextIsolation:boolean,sandbox:boolean,
 * webSecurity:boolean,preload:string}}} IndicatorWindowOptions
 */
/**
 * @typedef {{BrowserWindow:new(options:IndicatorWindowOptions)=>IndicatorWindow,
 * nativeImage:{createFromDataURL:(url:string)=>IndicatorImage,createFromPath:(file:string)=>IndicatorImage},
 * app:Partial<Pick<import("electron").App,"once"|"on"|"removeListener">> & {isQuiting?:boolean},
 * path:Pick<typeof import("node:path"),"join">,
 * staticRoot:string,preloadPath:string,getTray:()=>{setImage:(image:IndicatorImage)=>void}|null|undefined,
 * platform?:NodeJS.Platform}} SpeedIndicatorDependencies
 */
/** @typedef {{image:string,width:number,size:{width:number,height:number},backgroundColor:string}} IndicatorFrame */

/** Owns one indicator window, its private shell and the latest pending frame. */
class SpeedIndicator {
    #dependencies;
    /** @type {IndicatorWindow|null} */
    #window = null;
    /** @type {IndicatorFrame|null} */
    #latest = null;
    /** @type {Promise<"ready"|"retired"|"failed">|undefined} */
    #opening = undefined;
    #generation = 0;
    #previousWidth = 0;
    /** @type {IndicatorFrame|null} */
    #painted = null;
    #closed = false;
    /** @param {SpeedIndicatorDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    getWindow() {
        return this.#window;
    }
    /** @param {string} dataUrl @param {number} width @param {string} backgroundColor */
    async update(dataUrl, width, backgroundColor = "#fff") {
        if (this.#closed) return;
        try {
            const { getTray, nativeImage, path, staticRoot, platform = process.platform } = this.#dependencies;
            const tray = getTray();
            if (!tray) {
                await this.#close();
                return;
            }
            if (platform === "win32" && width === 60) {
                await this.#close();
                return;
            }
            const image = nativeImage.createFromDataURL(dataUrl);
            if (platform === "darwin") {
                const trayImage = (
                    dataUrl === ""
                        ? nativeImage.createFromPath(path.join(staticRoot, "imgs", "logo_64_eyes.png"))
                        : image.crop({ x: 0, y: 0, width, height: 69 })
                ).resize({ height: 23 });
                trayImage.setTemplateImage(true);
                tray.setImage(trayImage);
                return;
            }
            if (platform !== "win32") return;
            const cropped = image.crop({ x: 0, y: 0, width: width + 8, height: 69 });
            this.#latest = { image: cropped.toDataURL(), size: cropped.getSize(), width, backgroundColor };
            await this.#ensureWindow();
            if (this.#window && this.#latest) this.#paint(this.#window, this.#latest);
        } catch (_error) {
            // An optional indicator failure must not interrupt core or tray actions.
        }
    }
    async #ensureWindow() {
        if (this.#window?.isDestroyed?.() && !this.#opening) {
            this.#window = null;
            this.#painted = null;
            this.#previousWidth = 0;
        }
        while (!this.#closed && this.#latest && this.#dependencies.getTray() && (!this.#window || this.#opening)) {
            const opening = this.#opening || (this.#opening = this.#open(this.#generation));
            let outcome;
            try {
                outcome = await opening;
            } finally {
                if (this.#opening === opening) this.#opening = undefined;
            }
            if (outcome !== "retired") return;
        }
    }
    /** @param {number} generation @returns {Promise<"ready"|"retired"|"failed">} */
    async #open(generation) {
        const { path, staticRoot, BrowserWindow, preloadPath } = this.#dependencies;
        /** @type {IndicatorWindow|undefined} */
        let window;
        let retained = false;
        try {
            if (this.#closed || generation !== this.#generation || !this.#latest || !this.#dependencies.getTray())
                return "retired";
            window = new BrowserWindow({
                show: true,
                alwaysOnTop: true,
                closable: false,
                focusable: false,
                frame: false,
                useContentSize: true,
                maximizable: false,
                transparent: true,
                minimizable: false,
                resizable: false,
                webPreferences: {
                    nodeIntegration: false,
                    nodeIntegrationInWorker: false,
                    contextIsolation: true,
                    sandbox: true,
                    webSecurity: true,
                    preload: preloadPath
                }
            });
            this.#window = window;
            await window.loadFile(path.join(staticRoot, "indicator.html"));
            if (
                this.#closed ||
                generation !== this.#generation ||
                this.#window !== window ||
                window.isDestroyed?.() ||
                !this.#dependencies.getTray()
            )
                return "retired";
            retained = true;
            return "ready";
        } catch (_error) {
            return generation !== this.#generation || this.#closed ? "retired" : "failed";
        } finally {
            if (!retained) {
                if (window && this.#window === window) {
                    this.#window = null;
                    if (!window.isDestroyed?.()) window.destroy();
                }
            }
        }
    }
    /** @param {IndicatorWindow} window @param {IndicatorFrame} frame */
    #paint(window, frame) {
        if (window.isDestroyed?.() || this.#painted === frame) return;
        window.show();
        sendToRenderer(window.webContents, IPC_CHANNELS.SPEED_UPDATE_WIN, frame.image, frame.backgroundColor);
        if (this.#previousWidth !== frame.width)
            window.setBounds({ height: Math.ceil(frame.size.height / 2.8), width: Math.ceil(frame.size.width / 2.8) });
        this.#previousWidth = frame.width;
        this.#painted = frame;
    }
    async #close() {
        this.#generation++;
        this.#latest = null;
        this.#previousWidth = 0;
        this.#painted = null;
        const window = this.#window;
        this.#window = null;
        if (window && !window.isDestroyed?.()) window.destroy();
    }
    async dispose() {
        if (this.#closed) return;
        this.#closed = true;
        await this.#close();
        await this.#opening;
    }
}

/** @param {SpeedIndicatorDependencies & {ipcMain:import('../../core/native/authorized-ipc').MainIpcTransport}} dependencies */
function registerSpeedIndicator(dependencies) {
    const indicator = new SpeedIndicator(dependencies);
    dependencies.ipcMain.on(IPC_CHANNELS.SPEED_UPDATE, (_event, dataUrl, width, backgroundColor = "#fff") => {
        if (typeof dataUrl !== "string" || typeof width !== "number" || typeof backgroundColor !== "string") return;
        return indicator.update(dataUrl, width, backgroundColor);
    });
    const { app, platform = process.platform } = dependencies;
    function dispose() {
        void indicator.dispose().catch(() => {
            // Electron may already have destroyed native windows during quit.
        });
    }
    // Electron cannot reach will-quit while the non-closable window is open.
    // The core's earlier before-quit handler can still defer an explicit quit.
    /** @param {Electron.Event} event */
    function beforeQuit(event) {
        if (app.isQuiting && !event.defaultPrevented) dispose();
    }
    if (platform === "win32") app.on?.("before-quit", beforeQuit);
    if (app.once)
        registerQuitCleanup(app, () => {
            if (platform === "win32") app.removeListener?.("before-quit", beforeQuit);
            dispose();
        });
    return indicator;
}
module.exports = { SpeedIndicator, registerSpeedIndicator };
