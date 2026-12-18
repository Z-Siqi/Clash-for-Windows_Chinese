// @ts-check
"use strict";

const { ipcRenderer } = require("electron");

// Sandboxed preloads may require only Electron. These two fixed names and the
// local event guard are checked against the shared IPC manifest by architecture tests.
const IPC_CHANNELS = Object.freeze({
    ENHANCED_TRAY_CLICK: "enhanced-tray-click",
    SPEED_UPDATE_WIN: "speed-update-win"
});

document.addEventListener(
    "DOMContentLoaded",
    () => {
        ipcRenderer.on(IPC_CHANNELS.SPEED_UPDATE_WIN, (_event, ...args) => {
            if (
                args.length < 1 ||
                args.length > 2 ||
                typeof args[0] !== "string" ||
                (args[1] !== undefined && typeof args[1] !== "string")
            )
                return;
            const [imageUrl, backgroundColor = ""] = args;
            const image = document.getElementById("img");
            if (!(image instanceof HTMLImageElement)) return;
            image.src = imageUrl;
            document.body.style.backgroundColor = backgroundColor;
        });
        document.getElementById("click-target")?.addEventListener("click", () => {
            ipcRenderer.send(IPC_CHANNELS.ENHANCED_TRAY_CLICK);
        });
    },
    { once: true }
);
