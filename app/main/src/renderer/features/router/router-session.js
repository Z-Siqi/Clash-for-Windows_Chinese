// @ts-check
"use strict";

/** @typedef {{chaddr:string,options:Record<number,string>,[key:string]:unknown}} Client */
/** @typedef {Record<string,{address:string}>} Bindings */
/** @typedef {import("../../core/native/dhcp-client").DhcpPolicy} DhcpPolicy */
/** @param {unknown} value @returns {value is Client} */
function isClient(value) {
    return !!value && typeof value === "object" && "chaddr" in value && typeof value.chaddr === "string";
}
/** @param {unknown} value @returns {value is Bindings} */
function isBindings(value) {
    return (
        !!value &&
        typeof value === "object" &&
        Object.values(value).every((binding) => typeof binding?.address === "string")
    );
}
/** @typedef {{start:(options:{config:Record<string,unknown>}&DhcpPolicy,receive:(type:string,value?:unknown)=>void)=>Promise<unknown>,stop:()=>Promise<unknown>,updatePolicy:(policy:DhcpPolicy)=>Promise<unknown>}} DhcpService */
/** @typedef {{server:unknown,serverRunning:boolean,starting:boolean,isShowConfigView:boolean,clients:Client[],boundState:Bindings,dhcpPolicy:()=>DhcpPolicy,$alert:(options:{title:string,content:string})=>Promise<unknown>}} RouterView */

class RouterSession {
    #view;
    #service;
    #getLanguage;
    /** @param {RouterView} view @param {{dhcpService:DhcpService,getLanguage:()=>{dhcpServiceUnavailable:()=>string}}} dependencies */
    constructor(view, { dhcpService, getLanguage }) {
        this.#view = view;
        this.#service = dhcpService;
        this.#getLanguage = getLanguage;
    }
    async toggle() {
        const view = this.#view;
        if (view.starting) return;
        if (!view.serverRunning) {
            view.isShowConfigView = true;
            return;
        }
        await this.#service.stop();
        this.#clear();
    }
    #clear() {
        this.#view.server = null;
        this.#view.clients = [];
        this.#view.boundState = {};
    }
    updatePolicy() {
        if (!this.#view.serverRunning) return;
        this.#service.updatePolicy(this.#view.dhcpPolicy()).catch(() => {
            // The service may have stopped while the policy update was in flight.
        });
    }
    /** @param {Record<string,unknown>} config */
    async start(config) {
        const view = this.#view;
        if (view.starting || view.server) return;
        view.isShowConfigView = false;
        view.starting = true;
        try {
            await this.#service.start({ config, ...view.dhcpPolicy() }, (type, value) => {
                if (type === "message" && isClient(value)) {
                    const client = value;
                    const index = view.clients.findIndex((item) => item.chaddr === client.chaddr);
                    view.clients =
                        index < 0
                            ? [...view.clients, client]
                            : view.clients.map((item, current) => (current === index ? client : item));
                }
                if (type === "bound" && isBindings(value)) view.boundState = value;
                if (type === "close") this.#clear();
            });
            view.server = true;
        } catch {
            view.server = null;
            await view.$alert({ title: "DHCP", content: this.#getLanguage().dhcpServiceUnavailable() });
        } finally {
            view.starting = false;
        }
    }
}

module.exports = { RouterSession };
