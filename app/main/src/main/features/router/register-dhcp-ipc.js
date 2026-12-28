// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { DhcpConfigurationPolicy, DhcpRoutingPolicy, DhcpClientLedger } = require("./dhcp-policy");
/** @typedef {import('../../core/native/authorized-ipc').WebContentsIdentity & import('../../core/native/ipc-sender').RendererTarget & {isDestroyed:()=>boolean,on:(event:string,listener:(...args:unknown[])=>void)=>unknown,once:(event:'destroyed',listener:()=>void)=>unknown}} DhcpOwner */
/** @typedef {{on:(name:string,listener:(value:unknown)=>unknown)=>unknown,once:(name:'listening',listener:()=>void)=>unknown,listen:(port:67)=>unknown,close:()=>unknown}} DhcpServer */
/**
 * @typedef {import('./dhcp-policy').DhcpPolicyDependencies & {app:import('../../core/native/quit-cleanup').QuitOwner,
 * getMainWindow:()=>{webContents:DhcpOwner}|null|undefined,
 * dhcp:{createServer:(options:Record<string,unknown>)=>DhcpServer},
 * powerSaveBlocker:{start:(type:'prevent-app-suspension')=>number,stop:(id:number)=>unknown},
 * setTimeoutFn?:(listener:()=>void,delay:number)=>ReturnType<typeof setTimeout>,
 * clearTimeoutFn?:(timer:ReturnType<typeof setTimeout>)=>void}} DhcpDependencies
 */

/** Owns one DHCP socket, startup promise, client ledger and sleep blocker. */
class DhcpSession {
    #dependencies;
    #server;
    #ledger;
    #closed = false;
    /** @type {(()=>void)|undefined} */
    #stopped;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    #timer;
    /** @type {number|undefined} */
    #blocker;
    /** @type {((error:Error)=>void)|undefined} */
    #reject;
    /** @param {DhcpDependencies} dependencies @param {DhcpOwner} owner @param {import('./dhcp-policy').DhcpConfiguration} config @param {DhcpRoutingPolicy} policy */
    constructor(dependencies, owner, config, policy) {
        this.#dependencies = dependencies;
        this.owner = owner;
        this.policy = policy;
        this.#ledger = new DhcpClientLedger(dependencies.isIPv4);
        // Broadcasts require port 67; no caller can choose a socket/native command.
        this.#server = dependencies.dhcp.createServer({
            range: [config.rangeFrom, config.rangeTo],
            forceOptions: ["hostname"],
            randomIP: true,
            static: {},
            netmask: config.netmask,
            broadcast: config.broadAddress,
            server: config.localAddress,
            router: (/** @type {unknown} */ client) => [
                this.policy.hijacks(client) ? config.localAddress : config.defaultRouter
            ],
            dns: (/** @type {unknown} */ client) =>
                this.policy.hijacks(client)
                    ? this.policy.dns.length
                        ? this.policy.dns
                        : [config.localAddress]
                    : [config.primaryDns, config.secondlyDns].filter(Boolean),
            maxMessageSize: 1500,
            leaseTime: 86400,
            renewalTime: 60,
            rebindingTime: 120,
            bootFile: "",
            hostname: "cfw"
        });
    }
    /** @param {()=>void} stopped */
    start(stopped) {
        this.#stopped = stopped;
        const server = this.#server;
        server.on("message", (input) => {
            if (!this.#closed) {
                const value = this.#ledger.message(input);
                if (value) this.#send("message", value);
            }
        });
        server.on("bound", (input) => {
            if (!this.#closed) this.#send("bound", this.#ledger.bound(input));
        });
        server.on("close", () => {
            if (!this.#closed) stopped();
        });
        return new Promise((resolve, reject) => {
            this.#reject = reject;
            server.on("error", () => {
                if (this.#closed) return;
                this.#send("error", "DHCP service is unavailable");
                stopped();
            });
            server.once("listening", () => {
                if (this.#closed) return;
                try {
                    this.#blocker = this.#dependencies.powerSaveBlocker.start("prevent-app-suspension");
                    this.#clearTimer();
                    this.#reject = undefined;
                    resolve(undefined);
                } catch (_error) {
                    this.#send("error", "DHCP service is unavailable");
                    stopped();
                }
            });
            this.#timer = (this.#dependencies.setTimeoutFn || setTimeout)(stopped, 10000);
            try {
                server.listen(67);
            } catch (_error) {
                stopped();
            }
        });
    }
    /** @param {string} type @param {unknown} [value] */
    #send(type, value) {
        try {
            if (!this.owner.isDestroyed()) {
                sendToRenderer(this.owner, IPC_CHANNELS.DHCP_EVENT, { type, value });
                return;
            }
        } catch (_error) {
            /* Navigation can retire the renderer between the native event and IPC delivery. */
        }
        if (!this.#closed) this.#stopped?.();
    }
    #clearTimer() {
        if (this.#timer !== undefined) (this.#dependencies.clearTimeoutFn || clearTimeout)(this.#timer);
        this.#timer = undefined;
    }
    stop() {
        if (this.#closed) return;
        this.#closed = true;
        this.#clearTimer();
        try {
            if (this.#blocker !== undefined) this.#dependencies.powerSaveBlocker.stop(this.#blocker);
        } finally {
            this.#blocker = undefined;
            try {
                this.#server.close();
            } catch (_error) {
                /* A failed bind may already have closed the socket. */
            }
            this.#reject?.(Error("DHCP startup was cancelled"));
            this.#reject = undefined;
            this.#send("close");
        }
    }
}

/** Authorizes dashboard requests and retires only its current owned session. */
class DhcpService {
    #dependencies;
    #configuration;
    #closed = false;
    /** @type {DhcpSession|undefined} */
    #active;
    /** @type {WeakSet<DhcpOwner>} */
    #observed = new WeakSet();
    /** @param {DhcpDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#configuration = new DhcpConfigurationPolicy(dependencies);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} [input] */
    async execute(event, operation, input) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || owner !== event.sender || owner.mainFrame !== event.senderFrame)
            throw Error("Unauthorized DHCP request");
        if (this.#closed) throw Error("DHCP service is closed");
        if (operation === "stop") {
            this.stop();
            return;
        }
        const request = DhcpConfigurationPolicy.record(input);
        if (operation === "policy") {
            const next = new DhcpRoutingPolicy(request, this.#dependencies.isIPv4);
            if (this.#active) this.#active.policy = next;
            return;
        }
        if (operation !== "start" || this.#active) throw Error("DHCP operation is unavailable");
        const config = this.#configuration.configuration(request.config),
            policy = new DhcpRoutingPolicy(request, this.#dependencies.isIPv4);
        if (!this.#observed.has(owner)) {
            this.#observed.add(owner);
            const stopOwned = () => {
                if (this.#active?.owner === owner) this.stop();
            };
            new DashboardDocumentLifetime(owner, stopOwned);
        }
        const session = new DhcpSession(this.#dependencies, owner, config, policy);
        this.#active = session;
        return session.start(() => {
            if (this.#active === session) this.stop();
        });
    }
    stop() {
        const previous = this.#active;
        this.#active = undefined;
        previous?.stop();
    }
    close() {
        this.#closed = true;
        this.stop();
    }
}
/** @param {DhcpDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerDhcpIpc(dependencies) {
    const service = new DhcpService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.DHCP, (event, operation, request) =>
        service.execute(event, operation, request)
    );
    // The show/hide shortcut may request quit and then close only to the tray.
    registerQuitCleanup(dependencies.app, () => service.close());
    return service;
}
module.exports = { registerDhcpIpc, DhcpService, DhcpSession };
