// @ts-check
"use strict";
/** @typedef {{homeState:{proxyBusy?:boolean},homeOperations:{setServiceOperation:(operation:string)=>void},devMode?:boolean,$nextTick:()=>Promise<unknown>,reloadElectron:()=>Promise<unknown>}} GeneralServiceView */
/** Owns one native service mutation and holds its blocker until relaunch. */
class GeneralServiceController {
    #pending = false;
    /** @param {GeneralServiceView} view @param {Record<string,(method?:unknown)=>Promise<unknown>>} service */
    constructor(view, service) {
        this.view = view;
        this.service = service;
    }
    /** @param {string} action @param {unknown} [method] */
    async apply(action, method) {
        if (this.#pending || this.view.homeState.proxyBusy) return false;
        if (!["install", "update", "uninstall"].includes(action) || typeof this.service[action] !== "function")
            throw Error("Unsupported service change");
        this.#pending = true;
        const home = this.view.homeOperations;
        home.setServiceOperation("applying");
        try {
            await this.view.$nextTick();
            await this.service[action](method);
            if (this.view.devMode) {
                home.setServiceOperation("");
                this.#pending = false;
            } else {
                home.setServiceOperation("restarting");
                await this.view.$nextTick();
                await this.view.reloadElectron();
            }
            return true;
        } catch (error) {
            this.#pending = false;
            home.setServiceOperation("");
            throw error;
        }
    }
}
module.exports = { GeneralServiceController };
