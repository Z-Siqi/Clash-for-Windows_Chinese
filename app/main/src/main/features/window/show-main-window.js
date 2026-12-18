// @ts-check
"use strict";
/** @typedef {{isMinimized:()=>boolean,restore:()=>void,show:()=>void,setVisibleOnAllWorkspaces:(visible:boolean)=>void,isDestroyed?:()=>boolean}} PresentedWindow */
/** @typedef {{getMainWindow:()=>PresentedWindow|null|undefined,platform?:NodeJS.Platform,setTimeoutFn?:(callback:()=>void,delay:number)=>unknown,clearTimeoutFn?:(timer:unknown)=>void}} WindowPresentationDependencies */

/** Owns the short workspace reveal and fences delayed callbacks to their window. */
class WindowPresentation {
    #dependencies;
    #generation = 0;
    #disposed = false;
    /** @type {{window:PresentedWindow,timer?:unknown}|undefined} */
    #pending;
    /** @param {WindowPresentationDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    show() {
        if (this.#disposed) return;
        const { getMainWindow, platform = process.platform, setTimeoutFn = setTimeout } = this.#dependencies;
        const window = getMainWindow();
        if (!window || window.isDestroyed?.()) return;
        if (platform === "win32") {
            if (window.isMinimized()) window.restore();
            else window.show();
            return;
        }
        if (this.#pending?.window === window) return;
        this.#cancel();
        const generation = ++this.#generation;
        const pending = { window, timer: /** @type {unknown} */ (undefined) };
        this.#pending = pending;
        window.setVisibleOnAllWorkspaces(true);
        pending.timer = setTimeoutFn(() => {
            if (this.#pending !== pending || generation !== this.#generation) return;
            this.#pending = undefined;
            if (window.isDestroyed?.()) return;
            try {
                if (!this.#disposed && getMainWindow() === window) window.show();
            } finally {
                window.setVisibleOnAllWorkspaces(false);
            }
        }, 1);
    }
    #cancel() {
        const pending = this.#pending;
        this.#pending = undefined;
        this.#generation++;
        if (!pending) return;
        if (pending.timer !== undefined) {
            if (this.#dependencies.clearTimeoutFn) this.#dependencies.clearTimeoutFn(pending.timer);
            else clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (pending.timer));
        }
        if (!pending.window.isDestroyed?.()) pending.window.setVisibleOnAllWorkspaces(false);
    }
    dispose() {
        this.#disposed = true;
        this.#cancel();
    }
}
/** @param {WindowPresentationDependencies} dependencies */
function createShowMainWindow(dependencies) {
    const presentation = new WindowPresentation(dependencies);
    return Object.assign(presentation.show.bind(presentation), { dispose: () => presentation.dispose() });
}
module.exports = { createShowMainWindow, WindowPresentation };
