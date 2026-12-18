// @ts-check
"use strict";

/**
 * Electron exposes individual event overloads. The dashboard services subscribe
 * through EventEmitter's runtime interface while retaining the native window
 * and WebContents identities used for authorization.
 * @typedef {Pick<import("node:events").EventEmitter,"on"|"once"|"removeListener">} DashboardEvents
 * @typedef {import("electron").BrowserWindow & DashboardEvents &
 * {webContents:import("electron").WebContents & DashboardEvents &
 * {session:import("electron").Session & Pick<DashboardEvents,"on"|"removeListener">}}} DashboardWindow
 */
/** @param {()=>import("electron").BrowserWindow|undefined} getWindow @returns {()=>DashboardWindow|undefined} */
function dashboardWindows(getWindow) {
    return () => /** @type {DashboardWindow|undefined} */ (/** @type {unknown} */ (getWindow()));
}

/** @param {import("electron").Dialog} dialog */
function nativeDialogs(dialog) {
    return {
        /** @param {unknown} window @param {Record<string,unknown>} options */
        showMessageBox(window, options) {
            return dialog.showMessageBox(
                /** @type {import("electron").BrowserWindow} */ (window),
                /** @type {import("electron").MessageBoxOptions} */ (/** @type {unknown} */ (options))
            );
        },
        /** @param {unknown} window @param {object} options */
        showOpenDialog(window, options) {
            return dialog.showOpenDialog(
                /** @type {import("electron").BrowserWindow} */ (window),
                /** @type {import("electron").OpenDialogOptions} */ (options)
            );
        }
    };
}

/** @param {import("electron").UtilityProcess} worker */
function utilityWorker(worker) {
    return {
        /** @param {string} event @param {(message:unknown)=>void} listener */
        on(event, listener) {
            if (event === "exit") worker.on("exit", (code) => listener(code));
            else if (event === "message") worker.on("message", (message) => listener(message));
            else throw Error("Unsupported utility worker event");
        },
        /** @param {unknown} message */
        postMessage(message) {
            worker.postMessage(message);
        },
        kill() {
            return worker.kill();
        }
    };
}

/** @param {typeof import("electron").Notification} Notification */
function scriptNotification(Notification) {
    return class {
        /** @param {Record<string,unknown>} options */
        constructor(options) {
            this.notification = new Notification(
                /** @type {import("electron").NotificationConstructorOptions} */ (options)
            );
        }
        /** @param {"close"|"click"} event @param {()=>void} listener */
        on(event, listener) {
            if (event === "close") this.notification.on("close", listener);
            else this.notification.on("click", listener);
        }
        show() {
            this.notification.show();
        }
        close() {
            this.notification.close();
        }
    };
}

/** @param {import("electron").Dialog} dialog */
function applicationDialogs(dialog) {
    return {
        /** @param {Record<string,unknown>} options */
        showMessageBox(options) {
            return dialog.showMessageBox(
                /** @type {import("electron").MessageBoxOptions} */ (/** @type {unknown} */ (options))
            );
        },
        /** @param {unknown} window @param {{certificate:unknown,message:string}} options */
        showCertificateTrustDialog(window, options) {
            return dialog.showCertificateTrustDialog(/** @type {import("electron").BrowserWindow} */ (window), {
                certificate: /** @type {import("electron").Certificate} */ (options.certificate),
                message: options.message
            });
        }
    };
}

module.exports = { dashboardWindows, nativeDialogs, utilityWorker, scriptNotification, applicationDialogs };
