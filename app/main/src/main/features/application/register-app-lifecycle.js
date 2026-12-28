// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { applicationConsole } = require("../../core/native/application-console");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { createTranslator } = require("../../../shared/core/i18n/language");
/** @typedef {{preventDefault:()=>void}} CertificateEvent */
/** @typedef {(event:CertificateEvent,webContents:unknown,url:string,error:unknown,certificate:unknown,callback:(trusted:boolean)=>void)=>Promise<void>} CertificateListener */
/** @typedef {{'open-url':(event:unknown,url:string)=>unknown,'second-instance':(event:unknown,commandLine:string[])=>unknown,ready:()=>unknown,activate:()=>unknown,'before-quit':()=>unknown,'will-quit':()=>unknown,'certificate-error':CertificateListener}} ApplicationEvents */
/**
 * @typedef {{setAppUserModelId:(id:string)=>unknown,setAsDefaultProtocolClient:(protocol:string)=>unknown,
 * setName:(name:string)=>unknown,setAboutPanelOptions:(options:{version:string})=>unknown,
 * requestSingleInstanceLock:()=>boolean,quit:()=>unknown,isReady?:()=>boolean,
 * on:<K extends keyof ApplicationEvents>(name:K,listener:ApplicationEvents[K])=>unknown}} LifecycleApp
 */
/**
 * @typedef {{webContents:import('../../core/native/ipc-sender').RendererTarget & {mainFrame:unknown,
 * isLoadingMainFrame?:()=>boolean,once?:(event:'did-finish-load',listener:()=>void)=>unknown,on?:(event:string,
 * listener:(...args:unknown[])=>void)=>unknown},isMinimized:()=>boolean,restore:()=>unknown,
 * isDestroyed?:()=>boolean}} ApplicationWindow
 */
/** @typedef {{trustCertificate:()=>string,cancel:()=>string,certificateErrorTitle:()=>string,certificateErrorMessage:(options:{url:string})=>string,certificateTrustMessage:()=>string}} CertificateLabels */
/**
 * @typedef {{app:LifecycleApp,dialog:{showMessageBox:(options:Record<string,unknown>)=>Promise<{response:number}>,
 * showCertificateTrustDialog:(window:ApplicationWindow,options:{certificate:unknown,
 * message:string})=>Promise<unknown>},getMainWindow:()=>ApplicationWindow|null|undefined,
 * createMainWindow:()=>unknown,showMainWindow:()=>unknown,initializeLogging:()=>unknown,
 * registerShutdown:()=>unknown,unsafeUrlPolicy:{allowsCertificate:(url:string,webContents:unknown)=>boolean},
 * getLanguage?:()=>CertificateLabels,dashboardReadyRequired?:boolean,
 * onStartupError?:(error:unknown)=>void}} ApplicationLifecycleDependencies
 */

/** Owns explicit certificate decisions; ordinary failures always settle denied. */
class CertificateDecisions {
    #dependencies;
    #closed = false;
    /** @param {ApplicationLifecycleDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @type {CertificateListener} */
    decide = async (event, webContents, url, _error, certificate, callback) => {
        let permitted = false;
        try {
            permitted =
                !this.#closed && this.#dependencies.unsafeUrlPolicy.allowsCertificate(url, webContents) === true;
        } catch (_failure) {
            /* An unavailable exception policy cannot grant trust. */
        }
        if (permitted) {
            event.preventDefault();
            callback(true);
            return;
        }
        // Deny this request before optional native UI, including rejected dialogs.
        callback(false);
        if (this.#closed) return;
        const { getMainWindow, getLanguage, dialog } = this.#dependencies;
        const window = getMainWindow();
        if (!window || window.isDestroyed?.()) return;
        const fallback = createTranslator(1);
        const labels = getLanguage
            ? getLanguage()
            : {
                  trustCertificate: () => String(fallback.t("trustCertificate", {})),
                  cancel: () => String(fallback.t("cancel", {})),
                  certificateErrorTitle: () => String(fallback.t("certificateErrorTitle", {})),
                  certificateErrorMessage: (/** @type {{url:string}} */ options) =>
                      String(fallback.t("certificateErrorMessage", options)),
                  certificateTrustMessage: () => String(fallback.t("certificateTrustMessage", {}))
              };
        let retired = false;
        const document = new DashboardDocumentLifetime(window.webContents, () => {
            retired = true;
        });
        try {
            const result = await dialog.showMessageBox({
                type: "warning",
                buttons: [labels.trustCertificate(), labels.cancel()],
                title: labels.certificateErrorTitle(),
                message: labels.certificateErrorMessage({ url })
            });
            if (
                result.response !== 0 ||
                retired ||
                this.#closed ||
                getMainWindow() !== window ||
                window.isDestroyed?.()
            )
                return;
            await dialog.showCertificateTrustDialog(window, { certificate, message: labels.certificateTrustMessage() });
        } catch (_failure) {
            // A closed/cancelled native dialog grants no trust. Native error objects
            // can include request details and must not be printed to the log.
        } finally {
            document.dispose();
        }
    };
    close() {
        this.#closed = true;
    }
}

/** Owns single-instance startup and bounded delivery of OS protocol messages. */
class ApplicationLifecycle {
    #dependencies;
    #certificates;
    #installed = false;
    #ready = false;
    #closed = false;
    #opening = false;
    #showAfterOpening = false;
    /** @type {{arguments:string[],show:boolean}[]} */
    #pending = [];
    /** @type {WeakSet<ApplicationWindow['webContents']>} */
    #waiting = new WeakSet();
    /** @type {WeakSet<ApplicationWindow['webContents']>} */
    #observed = new WeakSet();
    /** @type {WeakMap<ApplicationWindow['webContents'],unknown>} */
    #readyFrames = new WeakMap();
    /** @param {ApplicationLifecycleDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#certificates = new CertificateDecisions(dependencies);
    }
    get closed() {
        return this.#closed;
    }
    install() {
        if (this.#installed) return this;
        this.#installed = true;
        const { app } = this.#dependencies;
        app.setAppUserModelId("com.lbyczf.clashwin");
        app.setName("Clash for Windows");
        app.setAboutPanelOptions({ version: "" });
        if (!app.requestSingleInstanceLock()) {
            this.close();
            app.quit();
            return this;
        }
        app.setAsDefaultProtocolClient("clash");
        app.on("open-url", this.openUrl);
        app.on("second-instance", this.secondInstance);
        app.on("ready", this.ready);
        app.on("activate", this.activate);
        app.on("certificate-error", this.#certificates.decide);
        app.on("before-quit", () => {
            const window = this.#dependencies.getMainWindow();
            // A live window may cancel quitting through its close-to-tray handler.
            if (!window || window.isDestroyed?.()) this.close();
        });
        app.on("will-quit", () => this.close());
        // Asynchronous startup path discovery may finish after Electron emits ready.
        if (app.isReady?.()) this.ready();
        return this;
    }
    /** @param {unknown} event @param {string} url */
    openUrl = (event, url) => {
        if (
            event &&
            typeof event === "object" &&
            "preventDefault" in event &&
            typeof event.preventDefault === "function"
        )
            event.preventDefault();
        this.#enqueue([url], false);
    };
    /** @param {unknown} _event @param {string[]} commandLine */
    secondInstance = (_event, commandLine) => this.#enqueue(commandLine, true);
    ready = () => {
        if (this.#ready || this.#closed) return;
        this.#ready = true;
        const { initializeLogging, registerShutdown } = this.#dependencies;
        try {
            initializeLogging();
            registerShutdown();
            this.#open();
        } catch (error) {
            this.#fail(error);
        }
    };
    activate = () => {
        if (!this.#ready || this.#closed) return;
        const { getMainWindow, showMainWindow } = this.#dependencies;
        if (this.#opening) {
            this.#showAfterOpening = true;
            return;
        }
        const window = getMainWindow();
        if (!window || window.isDestroyed?.()) {
            this.#showAfterOpening = true;
            this.#open();
        } else showMainWindow();
        this.#flush();
    };
    #open() {
        if (this.#opening || this.#closed) return;
        this.#opening = true;
        try {
            const result = this.#dependencies.createMainWindow();
            if (result && typeof result === "object" && "then" in result) {
                Promise.resolve(result)
                    .then(() => {
                        this.#opening = false;
                        if (this.#closed) return;
                        if (this.#showAfterOpening) {
                            this.#showAfterOpening = false;
                            this.#dependencies.showMainWindow();
                        }
                        this.#flush();
                    })
                    .catch((error) => {
                        this.#opening = false;
                        this.#fail(error);
                    });
            } else {
                this.#opening = false;
                if (this.#showAfterOpening) {
                    this.#showAfterOpening = false;
                    this.#dependencies.showMainWindow();
                }
                this.#flush();
            }
        } catch (error) {
            this.#opening = false;
            this.#fail(error);
        }
    }
    /** @param {unknown} error */
    #fail(error) {
        if (this.#closed) return;
        this.close();
        if (this.#dependencies.onStartupError) this.#dependencies.onStartupError(error);
        else {
            applicationConsole.error("Application window startup failed", error);
            this.#dependencies.app.quit();
        }
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event */
    dashboardReady(event) {
        if (this.#closed) return;
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame) return;
        this.#observe(owner);
        this.#readyFrames.set(owner, owner.mainFrame);
        this.#flush();
    }
    /** @param {ApplicationWindow['webContents']} contents */
    #observe(contents) {
        if (this.#observed.has(contents)) return;
        this.#observed.add(contents);
        new DashboardDocumentLifetime(contents, () => this.#readyFrames.delete(contents));
    }
    /** @param {string[]} args @param {boolean} show */
    #enqueue(args, show) {
        if (this.#closed || !Array.isArray(args) || !args.every((value) => typeof value === "string")) return;
        this.#pending.push({ arguments: args.slice(), show });
        // Retain recent protocol launches while startup is waiting for a dashboard.
        if (this.#pending.length > 16) this.#pending.shift();
        this.#flush();
    }
    #flush() {
        if (this.#closed) return;
        const { getMainWindow, showMainWindow } = this.#dependencies;
        const window = getMainWindow();
        if (!window || window.isDestroyed?.()) return;
        const contents = window.webContents;
        this.#observe(contents);
        if (contents.isLoadingMainFrame?.()) {
            if (!this.#waiting.has(contents)) {
                this.#waiting.add(contents);
                contents.once?.("did-finish-load", () => {
                    this.#waiting.delete(contents);
                    this.#flush();
                });
            }
            return;
        }
        if (
            this.#dependencies.dashboardReadyRequired &&
            (!this.#readyFrames.has(contents) || this.#readyFrames.get(contents) !== contents.mainFrame)
        )
            return;
        for (const item of this.#pending.splice(0)) {
            sendToRenderer(contents, IPC_CHANNELS.APP_OPEN, item.arguments);
            if (item.show) {
                if (window.isMinimized()) window.restore();
                showMainWindow();
            }
        }
    }
    close() {
        this.#closed = true;
        this.#pending = [];
        this.#certificates.close();
    }
}
/** @param {ApplicationLifecycleDependencies & {ipcMain?:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'on'>}} dependencies */
function registerAppLifecycle(dependencies) {
    const lifecycle = new ApplicationLifecycle({
        ...dependencies,
        dashboardReadyRequired: Boolean(dependencies.ipcMain) || dependencies.dashboardReadyRequired === true
    });
    dependencies.ipcMain?.on(IPC_CHANNELS.APPLICATION_READY, (event) => lifecycle.dashboardReady(event));
    return lifecycle.install();
}
module.exports = { registerAppLifecycle, ApplicationLifecycle, CertificateDecisions };
