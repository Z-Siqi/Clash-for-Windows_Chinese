// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">,getBinaryPath:()=>string,getClashPath:()=>string,getFilesPath:()=>string}} NativeAdminDependencies */
/** @typedef {{status:()=>Promise<boolean>,add:()=>Promise<unknown>,remove:()=>Promise<unknown>}} FirewallOperations */
/** @typedef {{set:(options:{enabled:boolean,mixedPort?:number,innerServerPort?:number})=>Promise<boolean>,getStatus:()=>Promise<boolean>}} SystemProxyOperations */
/** @typedef {{success:boolean,output:string}} DnsResult */
/** @typedef {{success:boolean,changed:boolean}} DnsWrite */
/** @typedef {{
 * query:()=>Promise<DnsResult>,reset:()=>Promise<DnsResult>,set:(addresses:string[])=>Promise<DnsResult>,
 * inspect:()=>Promise<DnsWrite & {addresses?:string[]}>,
 * prepare:(previous?:string)=>Promise<{changed:boolean,prepared?:string}>,
 * apply:(addresses:string[],prepared:string)=>Promise<DnsWrite>,
 * restore:(custom?:string[])=>Promise<DnsWrite>
 * }} DnsOperations */
class NativeAdminClient {
    #deps;
    /** @type {FirewallOperations} */ firewall;
    /** @type {SystemProxyOperations} */ systemProxy;
    /** @type {DnsOperations} */ dns;
    /** @type {{hasTap:()=>Promise<boolean|null>,renewDhcp:()=>Promise<unknown>}} */ profileNetworkEffects;
    /** @type {{open:(selection:number,elevated:boolean,port:number)=>Promise<unknown>,loopback:()=>Promise<unknown>}} */ terminal;
    /** @type {import("./tun-client").TunOperations} */ tun;
    /** @type {import("./service-mode-client").ServiceOperations} */ service;
    /** @param {NativeAdminDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        this.firewall = {
            status: () => this.#invoke("firewall", "status", { binaryPath: this.#deps.getBinaryPath() }),
            add: () => this.#invoke("firewall", "add", { binaryPath: this.#deps.getBinaryPath() }),
            remove: () => this.#invoke("firewall", "remove", { binaryPath: this.#deps.getBinaryPath() })
        };
        this.systemProxy = {
            set: ({ enabled, mixedPort, innerServerPort }) =>
                this.#invoke("system-proxy", "set", { enabled, mixedPort, innerServerPort }),
            getStatus: () => this.#invoke("system-proxy", "status")
        };
        this.dns = {
            query: () => this.#invoke("dns", "query"),
            reset: () => this.#invoke("dns", "reset"),
            set: (addresses) => this.#invoke("dns", "set", { addresses }),
            inspect: () => this.#invoke("dns", "query", { purpose: "inspect" }),
            prepare: (previous) =>
                this.#invoke("dns", "query", {
                    purpose: "prepare",
                    ...(previous === undefined ? {} : { prepared: previous })
                }),
            apply: (addresses, prepared) => this.#invoke("dns", "set", { addresses, prepared }),
            restore: async (custom) => {
                if (custom === undefined) return this.#invoke("dns", "reset", { purpose: "restore" });
                // Only an empty server list can request DHCP. A malformed
                // setting must not discard the application's saved baseline.
                if (!Array.isArray(custom)) throw Error("Invalid DNS server list");
                return custom.length
                    ? this.#invoke("dns", "set", { addresses: custom, purpose: "custom" })
                    : this.#invoke("dns", "reset", { purpose: "custom" });
            }
        };
        this.profileNetworkEffects = {
            hasTap: () => this.#invoke("profile-network", "has-tap"),
            renewDhcp: () => this.#invoke("profile-network", "renew-dhcp")
        };
        this.terminal = {
            open: (selection, elevated, port) => this.#invoke("terminal", "open", { selection, elevated, port }),
            loopback: () => this.#invoke("terminal", "loopback")
        };
        this.tun = {
            setup: (install, tapInfo) => this.#invoke("tun", "setup", { install, tapInfo }),
            start: (mixedPort, tapInfo, requestId, allowMulticast = false) =>
                this.#invoke("tun", "start", { mixedPort, tapInfo, requestId, allowMulticast }),
            cancel: (requestId) => this.#invoke("tun", "cancel", { requestId }),
            stop: () => this.#invoke("tun", "stop")
        };
        this.service = {
            status: () => this.#invoke("service", "status"),
            inspect: () => this.#invoke("service", "inspect"),
            needUpdate: () => this.#invoke("service", "need-update"),
            install: (method) => this.#invoke("service", "install", { method }),
            uninstall: () => this.#invoke("service", "uninstall"),
            update: () => this.#invoke("service", "update")
        };
    }
    /** @template Result @param {string} scope @param {string} action @param {Record<string,unknown>} [extra] @returns {Promise<Result>} */
    #invoke(scope, action, extra = {}) {
        return /** @type {Promise<Result>} */ (
            this.#deps.ipcRenderer.invoke(IPC_CHANNELS.NATIVE_ADMIN, scope, action, {
                ...extra,
                clashPath: this.#deps.getClashPath(),
                filesPath: this.#deps.getFilesPath()
            })
        );
    }
}
/** @param {NativeAdminDependencies} dependencies */
function createNativeAdminClient(dependencies) {
    return new NativeAdminClient(dependencies);
}
module.exports = { NativeAdminClient, createNativeAdminClient };
