// @ts-check
"use strict";

// Sandboxed preloads may require Electron, but cannot load Node or application modules.
const electron = require("electron");
const { webFrame } = electron;

webFrame.setIsolatedWorldInfo(999, {
    securityOrigin: "cfw-preload://renderer",
    csp: "default-src 'self' file: data: blob: http: https: ws:; script-src 'self' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' data: file: https:; font-src 'self' data: file:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob: file:; object-src 'none'; base-uri 'none'",
    name: "CFW sandboxed renderer"
});

const rendererSandboxed = "sandboxed" in process && process.sandboxed === true;
let retired = false;
/** @type {{ipcRenderer:typeof electron.ipcRenderer}|undefined} */
let host;
addEventListener(
    "pagehide",
    () => {
        retired = true;
        host = undefined;
    },
    { once: true }
);

async function verifyDocument() {
    if (!rendererSandboxed || process.contextIsolated !== true || "require" in globalThis) return false;
    // In Electron 44, registering policy alone did not always block dynamic
    // code at DOM readiness. Let the document process an inert style under the
    // declared policy, then require actual denial before granting any access.
    const style = document.createElement("style");
    style.textContent = ":root {}";
    document.head.appendChild(style);
    style.remove();
    try {
        Function("return 1")();
        return false;
    } catch (error) {
        if (!(error instanceof EvalError)) return false;
    }
    const hidden = await webFrame.executeJavaScript(
        "typeof process === 'undefined' && typeof require === 'undefined' && typeof __CFW_HOST__ === 'undefined' && typeof __static === 'undefined' && typeof __CFW_MONACO__ === 'undefined'"
    );
    if (hidden !== true || retired) return false;
    host = Object.freeze({ ipcRenderer: electron.ipcRenderer });
    return true;
}

const verified = new Promise((resolve) => {
    document.addEventListener("DOMContentLoaded", () => verifyDocument().then(resolve, () => resolve(false)), {
        once: true
    });
});

// Only the preload owns the decision. No function or IPC bridge is given to the page.
Object.defineProperty(globalThis, "__CFW_HOST__", {
    value: Object.freeze({
        get electron() {
            return host;
        },
        rendererSandboxed,
        verified
    }),
    configurable: false,
    writable: false
});
