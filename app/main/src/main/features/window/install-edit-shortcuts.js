// @ts-check
"use strict";
/** @typedef {{preventDefault:()=>void}} InputEvent */
/** @typedef {{type:string,key:string,alt?:boolean,shift?:boolean,isAutoRepeat?:boolean,meta?:boolean,control?:boolean}} EditInput */
/** @typedef {{on:(name:'before-input-event',listener:(event:InputEvent,input:EditInput)=>void)=>unknown,removeListener?:(name:'before-input-event',listener:(event:InputEvent,input:EditInput)=>void)=>unknown,paste:()=>void}} EditableWebContents */

/** Supplies the platform paste accelerator for embedded editors. */
class EditShortcutPolicy {
    /** @param {NodeJS.Platform} platform */
    constructor(platform) {
        this.platform = platform;
    }
    /** @param {EditInput} input */
    pastes(input) {
        if (input.type !== "keyDown" || input.alt || input.shift || input.isAutoRepeat) return false;
        return (
            Boolean(this.platform === "darwin" ? input.meta : input.control) && String(input.key).toLowerCase() === "v"
        );
    }
}
/** Owns one web contents accelerator binding and its removal. */
class EditShortcuts {
    #webContents;
    #policy;
    #disposed = false;
    /** @param {EditableWebContents} webContents @param {NodeJS.Platform} [platform] */
    constructor(webContents, platform = process.platform) {
        this.#webContents = webContents;
        this.#policy = new EditShortcutPolicy(platform);
        webContents.on("before-input-event", this.input);
    }
    /** @param {InputEvent} event @param {EditInput} input */
    input = (event, input) => {
        if (this.#disposed || !this.#policy.pastes(input)) return;
        // Electron 44 can miss the regular paste accelerator in embedded editors.
        event.preventDefault();
        this.#webContents.paste();
    };
    dispose() {
        this.#disposed = true;
        this.#webContents.removeListener?.("before-input-event", this.input);
    }
}
/** @param {EditableWebContents} webContents @param {NodeJS.Platform} [platform] */
function installEditShortcuts(webContents, platform) {
    return new EditShortcuts(webContents, platform);
}
module.exports = { installEditShortcuts, EditShortcuts, EditShortcutPolicy };
