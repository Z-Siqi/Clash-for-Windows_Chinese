// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");

/** @typedef {{x:number,y:number,width:number,height:number}} Rectangle */
/** @typedef {Rectangle & {isMaximized:boolean,isFullScreen:boolean}} SavedBounds */
/**
 * @typedef {{getNormalBounds:()=>Rectangle,setBounds:(bounds:Rectangle)=>void,isMaximized:()=>boolean,
 * isFullScreen:()=>boolean,maximize:()=>void,setFullScreen:(value:boolean)=>void,isDestroyed:()=>boolean,
 * on:(name:string,listener:()=>void)=>unknown,removeListener:(name:string,listener:()=>void)=>unknown}} BoundsWindow
 */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),file:string,screen:{getAllDisplays:()=>{bounds:Rectangle,workArea?:Rectangle}[]},onError?:(error:unknown)=>void}} BoundsDependencies */

/** Only restore rectangles with a reachable title bar on a connected display.
 * @param {unknown} value @param {{bounds:Rectangle,workArea?:Rectangle}[]} displays
 * @returns {SavedBounds|undefined} */
function validBounds(value, displays) {
    if (!value || typeof value !== "object") return undefined;
    const candidate = /** @type {Partial<SavedBounds>} */ (value);
    const { x: left, y: top, width, height } = candidate;
    if (left === undefined || top === undefined || width === undefined || height === undefined) return undefined;
    if (![left, top, width, height].every(Number.isSafeInteger) || width < 850 || height < 603) return undefined;
    if (width > 32767 || height > 32767 || Math.abs(left) > 1000000 || Math.abs(top) > 1000000) return undefined;
    const reachable = displays.some(({ bounds, workArea }) => {
        const area = workArea || bounds;
        return (
            Math.min(left + width, area.x + area.width) - Math.max(left, area.x) >= 64 &&
            Math.min(top + 32, area.y + area.height) - Math.max(top, area.y) >= 32
        );
    });
    if (!reachable) return undefined;
    return {
        x: left,
        y: top,
        width,
        height,
        isMaximized: candidate.isMaximized === true,
        isFullScreen: candidate.isFullScreen === true
    };
}

/** Owns the dashboard's legacy bounds file and its ordered asynchronous writes. */
class DashboardWindowBounds {
    #dependencies;
    /** @type {Record<string,unknown>} */
    #entries = {};
    /** @type {SavedBounds|undefined} */
    #saved;
    /** @type {Promise<void>|undefined} */
    #loading;
    /** @type {Promise<void>} */
    #writes = Promise.resolve();
    /** @type {string|undefined} */
    #pending;
    #writing = false;
    /** @type {BoundsWindow|undefined} */
    #window;
    /** @type {(()=>void)|undefined} */
    #detach;
    #writable = false;
    /** @param {BoundsDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    load() {
        return (this.#loading ||= this.#load());
    }
    async #load() {
        const { fs, file, screen, onError } = this.#dependencies;
        try {
            const parsed = JSON.parse(await fs.promises.readFile(file, "utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                throw Error("Invalid window bounds file");
            this.#entries = parsed;
            // The former dependency keyed records by BrowserWindow id. The first
            // dashboard normally owns id 1. Other windows' records stay intact.
            this.#saved = validBounds(parsed["1"], screen.getAllDisplays());
            this.#writable = true;
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                this.#writable = true;
            } else {
                // Preserve an unreadable or malformed file for recovery.
                onError?.(error);
            }
        }
    }
    /** Restore after native construction, before the hidden dashboard is shown.
     * @param {BoundsWindow} window */
    attach(window) {
        this.#detach?.();
        this.#window = window;
        const saved = validBounds(this.#saved, this.#dependencies.screen.getAllDisplays());
        if (saved) {
            const { width, height } = saved;
            window.setBounds({ x: saved.x, y: saved.y, width, height });
            if (saved.isFullScreen) window.setFullScreen(true);
            else if (saved.isMaximized) window.maximize();
        }
        const update = () => {
            if (this.#window !== window || window.isDestroyed()) return;
            const bounds = window.getNormalBounds();
            const next = validBounds(
                { ...bounds, isMaximized: window.isMaximized(), isFullScreen: window.isFullScreen() },
                this.#dependencies.screen.getAllDisplays()
            );
            if (!next) return;
            this.#saved = next;
            this.#entries["1"] = next;
            if (!this.#writable) return;
            this.#pending = JSON.stringify(this.#entries, null, 2);
            if (!this.#writing) {
                this.#writing = true;
                this.#writes = Promise.resolve().then(async () => {
                    const { fs, path, file, onError } = this.#dependencies;
                    try {
                        while (this.#pending !== undefined) {
                            const content = this.#pending;
                            this.#pending = undefined;
                            try {
                                await writeAtomicAsync({ fs, path, file, content });
                            } catch (error) {
                                onError?.(error);
                            }
                        }
                    } finally {
                        this.#writing = false;
                    }
                });
            }
        };
        const names = ["resize", "move", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"];
        for (const name of names) window.on(name, update);
        const detach = () => {
            for (const name of names) window.removeListener(name, update);
            window.removeListener("closed", detach);
            if (this.#window === window) {
                this.#window = undefined;
                this.#detach = undefined;
            }
        };
        window.on("closed", detach);
        this.#detach = detach;
        if (!saved) update();
    }
    flush() {
        return this.#writes;
    }
    dispose() {
        this.#detach?.();
    }
}

module.exports = { DashboardWindowBounds, validBounds };
