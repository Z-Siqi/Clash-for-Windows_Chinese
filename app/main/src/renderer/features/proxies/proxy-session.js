// @ts-check
"use strict";

const { readStableProfileState } = require("../../../shared/core/network/profile-refresh-state");
const { createLatencyPolicy } = require("./latency-policy");

/** @typedef {import("./latency-policy").DelaySample} DelayHistory */
/** @typedef {{name?:string,type?:string,now?:string,all?:string[],history?:DelayHistory[],udp?:boolean,alive?:boolean}} CoreProxy */
/** @typedef {{name:string,proxies?:CoreProxy[]}} ProxyProvider */
/** @typedef {{name:string,provider?:ProxyProvider|null,latency:string|number|null,delay:number,udp?:boolean,alive?:boolean}} ProxyNode */
/** @typedef {{name:string,data:{type?:string,now?:string,all:ProxyNode[]}}} ProxyGroup */
/** @typedef {{payload:unknown,revision:number,core:string|undefined}} LatencyRequest */
/** @typedef {{promise?:Promise<boolean|void>}} SelectionRequest */
/** @typedef {import("axios").AxiosRequestConfig} RequestOptions */
/**
 * @typedef {{
 *     isReady: () => boolean;
 *     getProxies: () => Promise<{ data: { proxies?: Record<string, CoreProxy> } }>;
 *     getProxyProviders: (
 *         options: RequestOptions,
 *     ) => Promise<{ data: { providers?: Record<string, ProxyProvider> } }>;
 *     selectProxy: (group: string, proxy: string) => Promise<{ status: number }>;
 *     testProxyDelay: (
 *         name: string,
 *         options: RequestOptions,
 *         provider?: ProxyProvider,
 *     ) => Promise<{ data: { delay?: number; meanDelay?: number } }>;
 * }} ProxyApi
 */
/**
 * @typedef {{
 *     settings: {
 *         proxyCore?: string;
 *         proxyOrder?: number;
 *         latencyTimeout?: number;
 *         latencyUrl?: string;
 *     };
 *     currentProfilePayload: unknown;
 *     profileRefreshTimes: number;
 *     proxyRefreshTimes: number;
 *     proxyReadFailed: boolean;
 *     proxyInMode: ProxyGroup[];
 *     proxies: readonly ProxyGroup[];
 *     testingProxyNames: string[];
 *     axiosCancelTokens: (() => void)[];
 *     homeState: { proxyBusy: boolean, coreWakePending: boolean, coreRunRevision?:number, profileApplyRevision?:number, profileActivation?:{directory?:string}|null };
 *     getMode: () => Promise<unknown>;
 *     homeOperations: {
 *         persistSelectedProxy: (group:string, node:string) => unknown;
 *         breakConnections: (group: string) => unknown;
 *         requestRoutingMode: (mode: string) => unknown;
 *     };
 *     clashApi: ProxyApi;
 *     showSecIdxs: number[];
 *     topItemIndex: number;
 *     topProxyIndex: number;
 *     delayKeyName: string;
 *     viewData?: Record<string, CoreProxy>;
 * }} ProxyView
 */
/** @typedef {new (executor:(cancel:()=>void)=>void) => NonNullable<RequestOptions["cancelToken"]>} CancelTokenConstructor */

// Store the core's zero-delay outcome, so translated text never becomes node state.
const TIMEOUT_LATENCY = 0;

class ProxySession {
    #view;
    #CancelToken;
    /** @type {object | undefined} */
    #latestFetch;
    /** @type {Map<string,SelectionRequest> | undefined} */
    #selections;
    /** @type {LatencyRequest | undefined} */
    #latencyRequest;
    #policy = createLatencyPolicy();
    #active = true;
    #deferredWakePoll = false;
    #generation = 0;
    /** @param {ProxyView} view @param {{CancelToken:CancelTokenConstructor}} dependencies */
    constructor(view, { CancelToken }) {
        this.#view = view;
        this.#CancelToken = CancelToken;
    }
    activate() {
        if (!this.#active) {
            this.#active = true;
            this.#generation++;
        }
    }
    retire() {
        this.#active = false;
        this.#deferredWakePoll = false;
        this.#generation++;
        this.#latestFetch = {};
        this.#selections = undefined;
        this.cancelLatencyTest();
    }
    #policyFor() {
        const view = this.#view;
        this.#policy.setScope([
            view.settings.proxyCore,
            view.currentProfilePayload,
            view.profileRefreshTimes,
            view.proxyRefreshTimes
        ]);
        return this.#policy;
    }
    /** @param {ProxyGroup} group @param {ProxyNode} proxy */
    async handleSingleSpeedtest(group, proxy) {
        if (!this.#active) return;
        const view = this.#view;
        const groupName = group.name;
        const proxyName = proxy.name;
        /** @type {LatencyRequest | undefined} */
        let request;
        /** @param {number|string} latency */
        const updateLatency = (latency) => {
            if (
                !request ||
                this.#latencyRequest !== request ||
                request.payload !== view.currentProfilePayload ||
                request.revision !== view.profileRefreshTimes ||
                request.core !== view.settings.proxyCore
            )
                return;
            const currentGroup = view.proxyInMode.find((item) => item.name === groupName);
            const currentProxy = currentGroup?.data.all.find((item) => item.name === proxyName);
            if (currentGroup && currentProxy) {
                currentProxy.latency = latency === -1 ? -1 : Number(latency) > 0 ? `${latency} ms` : TIMEOUT_LATENCY;
                currentProxy.delay = Number(latency) > 0 ? Number(latency) : Number.MAX_SAFE_INTEGER;
                if (latency !== -1 && view.settings.proxyOrder === 1 && currentGroup.data.type !== "Fallback")
                    currentGroup.data.all.sort((left, right) => left.delay - right.delay);
            }
        };

        this.cancelLatencyTest();
        request = {
            payload: view.currentProfilePayload,
            revision: view.profileRefreshTimes,
            core: view.settings.proxyCore
        };
        this.#latencyRequest = request;
        this.#latestFetch = {};
        view.testingProxyNames = [...view.testingProxyNames, proxyName];
        updateLatency(-1);
        /** @type {number|string} */
        let latency = "";
        try {
            const { latencyTimeout, latencyUrl } = view.settings;
            latency = await this.speedtest(
                proxyName,
                latencyTimeout || 3000,
                latencyUrl || "https://www.gstatic.com/generate_204",
                proxy.provider
            );
        } catch (_error) {
            /* Aborted or offline probes leave individual latency updates at their last confirmed values. */
        }
        if (this.#latencyRequest !== request) return;
        this.#latestFetch = {};
        view.testingProxyNames = view.testingProxyNames.filter((name) => name !== proxyName);
        updateLatency(latency);
    }
    cancelLatencyTest() {
        const view = this.#view;
        this.#latencyRequest = undefined;
        view.axiosCancelTokens.forEach((cancel) => cancel());
        view.axiosCancelTokens = [];
        view.testingProxyNames = [];
        for (const group of view.proxies || [])
            for (const proxy of group.data?.all || []) if (proxy.latency === -1) proxy.latency = "";
    }
    /** @param {string} groupName @param {string} proxyName @param {boolean} [isUnselectable] @param {()=>void} [onFailure] */
    async switchProxy(groupName, proxyName, isUnselectable = false, onFailure) {
        const view = this.#view;
        if (!this.#active || isUnselectable || view.homeState.proxyBusy) return false;
        const { coreRunRevision, profileApplyRevision, profileActivation } = view.homeState;
        const generation = this.#generation;
        const payload = view.currentProfilePayload,
            revision = view.profileRefreshTimes,
            core = view.settings.proxyCore;
        this.cancelLatencyTest();
        let groups = this.#selections;
        if (!groups) {
            groups = new Map();
            this.#selections = groups;
        }
        const previous = groups.get(groupName);
        /** @type {SelectionRequest} */
        const request = {};
        groups.set(groupName, request);
        const currentProfile = () =>
            this.#active &&
            generation === this.#generation &&
            !view.homeState.proxyBusy &&
            coreRunRevision === view.homeState.coreRunRevision &&
            profileApplyRevision === view.homeState.profileApplyRevision &&
            profileActivation?.directory === view.homeState.profileActivation?.directory &&
            payload === view.currentProfilePayload &&
            revision === view.profileRefreshTimes &&
            core === view.settings.proxyCore;
        const unconfirmed = () => {
            if (groups.get(groupName) === request && currentProfile()) onFailure?.();
            return false;
        };
        const select = async () => {
            if (!currentProfile()) return false;
            let response;
            try {
                response = await view.clashApi.selectProxy(groupName, proxyName);
            } catch (error) {
                // The click handler owns feedback. Direct callers still receive the rejection.
                if (!onFailure) throw error;
                const detail = /** @type {{code?:unknown,__CANCEL__?:unknown}|null} */ (error);
                if (detail?.code === "ERR_CANCELED" || detail?.__CANCEL__) return false;
                return unconfirmed();
            }
            if (response.status !== 204) return unconfirmed();
            if (!currentProfile()) return false;
            this.#latestFetch = {};
            const proxies = [...view.proxies];
            const group = proxies.find((item) => item.name === groupName);
            if (group) group.data.now = proxyName;
            view.proxies = proxies.length > 500 ? Object.freeze(proxies) : proxies;
            view.homeOperations.persistSelectedProxy(groupName, proxyName);
            view.homeOperations.breakConnections(groupName);
        };
        // Publish every successful ordered write: the next choice may
        // fail, in which case view remains the core's actual selection.
        request.promise = previous?.promise
            ? previous.promise
                  .catch(() => {
                      /* The replacement request owns reporting; the previous probe was superseded. */
                  })
                  .then(select)
            : select();
        try {
            return await request.promise;
        } finally {
            if (groups.get(groupName) === request) groups.delete(groupName);
        }
    }
    /** @param {string} groupName @param {number} groupIndex */
    async startLatencyTest(groupName, groupIndex) {
        if (!this.#active) return;
        const view = this.#view;
        this.cancelLatencyTest();
        const request = {
            payload: view.currentProfilePayload,
            revision: view.profileRefreshTimes,
            core: view.settings.proxyCore
        };
        this.#latencyRequest = request;
        this.#latestFetch = {};
        const current = () =>
            this.#latencyRequest === request &&
            request.payload === view.currentProfilePayload &&
            request.revision === view.profileRefreshTimes &&
            request.core === view.settings.proxyCore;
        if (!view.showSecIdxs.includes(groupIndex)) view.showSecIdxs.push(groupIndex);
        const group = view.proxies.find((item) => item.name === groupName);
        if (!group) return;
        const { latencyTimeout, latencyUrl } = view.settings;
        const proxies = group.data.all;
        const ordered =
            groupIndex === view.topItemIndex
                ? [...proxies.slice(view.topProxyIndex), ...proxies.slice(0, view.topProxyIndex).reverse()]
                : proxies;
        view.testingProxyNames = ordered.map((proxy) => proxy.name);
        /** @param {string} name @param {number} latency */
        const update = (name, latency) => {
            if (!current()) return;
            this.#latestFetch = {};
            const visibleGroup = view.proxies.find((item) => item.name === groupName);
            const visible = visibleGroup?.data.all.find((item) => item.name === name);
            if (visibleGroup && visible) {
                visible.latency = latency > 0 ? `${latency} ms` : TIMEOUT_LATENCY;
                visible.delay = latency > 0 ? latency : Number.MAX_SAFE_INTEGER;
                if (view.settings.proxyOrder === 1 && visibleGroup.data.type !== "Fallback")
                    visibleGroup.data.all.sort((left, right) => left.delay - right.delay);
            }
            view.testingProxyNames = view.testingProxyNames.filter((item) => item !== name);
        };
        ordered.forEach((proxy) => {
            proxy.latency = -1;
        });
        await Promise.allSettled(
            ordered.map(async (proxy) => {
                try {
                    const latency = await this.speedtest(
                        proxy.name,
                        latencyTimeout || 3000,
                        latencyUrl || "https://www.gstatic.com/generate_204",
                        proxy.provider
                    );
                    update(proxy.name, latency);
                } catch (_error) {
                    update(proxy.name, TIMEOUT_LATENCY);
                }
            })
        );
        if (current()) this.#latestFetch = {};
    }
    /** @param {string} proxyName @param {number} [timeout] @param {string} [url] @param {ProxyProvider|null} [provider] */
    async speedtest(proxyName, timeout = 1000, url = "https://www.gstatic.com/generate_204", provider) {
        const view = this.#view;
        const request = this.#latencyRequest,
            payload = view.currentProfilePayload,
            revision = view.profileRefreshTimes,
            core = view.settings.proxyCore,
            kind = view.delayKeyName;
        let cancelled = false;
        const cancelToken = new this.#CancelToken((cancel) => {
            view.axiosCancelTokens.push(() => {
                cancelled = true;
                cancel();
            });
        });
        return this.#policyFor().measure({
            name: proxyName,
            provider,
            core,
            kind,
            timeout: Number(timeout),
            current: () =>
                !cancelled &&
                this.#latencyRequest === request &&
                view.currentProfilePayload === payload &&
                view.profileRefreshTimes === revision &&
                view.settings.proxyCore === core &&
                view.delayKeyName === kind,
            sample: async (/** @type {number} */ remaining) => {
                const response = await view.clashApi.testProxyDelay(
                    proxyName,
                    {
                        params: { timeout: remaining, url },
                        cancelToken,
                        timeout: remaining + 1000
                    },
                    provider ?? undefined
                );
                return response.data || {};
            }
        });
    }
    /** @param {string} mode */
    async handleModeSwitch(mode) {
        if (!this.#active) return;
        const view = this.#view;
        this.cancelLatencyTest();
        try {
            await view.homeOperations.requestRoutingMode(mode);
        } catch (_error) {
            /* The Home operation owner reports the routing-mode failure. */
        }
    }
    /** @param {Record<string,ProxyProvider>} providers @param {string} proxyName @returns {[ProxyProvider|null,CoreProxy]} */
    static findProvider(providers, proxyName) {
        for (const provider of Object.values(providers)) {
            const proxy = (provider.proxies || []).find((item) => item.name === proxyName);
            if (proxy) return [provider, proxy];
        }
        return [null, {}];
    }
    // A timer can expire during sleep or before Home confirms the controller.
    // Defer at most one poll until a successful read. A second miss must be visible.
    #deferWakePoll() {
        if (this.#deferredWakePoll || !this.#view.homeState.coreWakePending) return false;
        this.#deferredWakePoll = true;
        return true;
    }
    async poll() {
        if (!this.#active || this.#deferWakePoll()) return;
        await Promise.allSettled([this.#view.getMode(), this.fetchData(true)]);
    }
    async fetchData(periodic = false) {
        if (!this.#active) return;
        const view = this.#view;
        const request = {};
        this.#latestFetch = request;
        const api = view.clashApi;
        if (!api.isReady()) return;
        const payload = view.currentProfilePayload;
        const revision = view.profileRefreshTimes;
        const core = view.settings.proxyCore;
        const maximumDelay = Number.MAX_SAFE_INTEGER;
        const snapshot = await readStableProfileState(api, () =>
            Promise.all([api.getProxies(), api.getProxyProviders({ validateStatus: () => true })])
        ).catch(() => undefined);
        // A provider update can finish while an older controller read is still in flight.
        if (
            this.#latestFetch !== request ||
            api !== view.clashApi ||
            revision !== view.profileRefreshTimes ||
            core !== view.settings.proxyCore
        )
            return;
        const proxyData = snapshot?.[0]?.data?.proxies;
        if (!snapshot || !proxyData) {
            if (payload !== view.currentProfilePayload) return;
            // Keep the cached nodes usable, but do not mark a pre-rollback
            // selection as current after an unconfirmed controller read.
            const cached = view.proxies.map((group) =>
                group.data.now ? { ...group, data: { ...group.data, now: undefined } } : group
            );
            view.proxies = cached.length > 500 ? Object.freeze(cached) : cached;
            // A read already in flight before suspend may fail on wake. Its
            // selection is untrusted even when we defer the periodic warning.
            if (!periodic || !this.#deferWakePoll()) view.proxyReadFailed = true;
            return;
        }
        const providers = snapshot[1]?.data?.providers || {};
        const latencyPolicy = this.#policyFor();
        const globalOrder = proxyData.GLOBAL?.all || Object.keys(proxyData);
        view.viewData = proxyData;

        const groups = Object.keys(proxyData)
            .map((groupName) => {
                const group = proxyData[groupName];
                const names = group.all || (group.now ? [group.now] : []);
                const all = names
                    .map((proxyName) => {
                        const directProxy = proxyData[proxyName];
                        if (!directProxy) {
                            const [provider, providerProxy] = ProxySession.findProvider(providers, proxyName);
                            const history = providerProxy.history || [];
                            const delay = latencyPolicy.read({
                                name: proxyName,
                                provider,
                                history,
                                kind: view.delayKeyName
                            });
                            return {
                                name: proxyName,
                                provider,
                                latency: view.testingProxyNames.includes(proxyName)
                                    ? -1
                                    : delay === undefined
                                      ? ""
                                      : delay === 0
                                        ? TIMEOUT_LATENCY
                                        : `${delay} ms`,
                                delay: delay || maximumDelay,
                                udp: providerProxy.udp || false,
                                alive: providerProxy.alive === undefined || providerProxy.alive
                            };
                        }
                        const history = directProxy.history || [];
                        const delay = latencyPolicy.read({ name: proxyName, history, kind: view.delayKeyName });
                        return {
                            name: proxyName,
                            provider: null,
                            latency: view.testingProxyNames.includes(proxyName)
                                ? -1
                                : delay === undefined
                                  ? null
                                  : delay === 0
                                    ? TIMEOUT_LATENCY
                                    : `${delay} ms`,
                            delay: delay || maximumDelay,
                            udp: directProxy.udp || false,
                            alive: directProxy.alive === undefined || directProxy.alive
                        };
                    })
                    .sort((left, right) => {
                        const order = view.settings.proxyOrder ?? 0;
                        if (order === 1 && group.type !== "Fallback") return left.delay - right.delay;
                        if (order === 2) return left.name.localeCompare(right.name);
                        return 0;
                    });
                return { name: groupName, data: { ...group, all } };
            })
            .sort((left, right) => globalOrder.indexOf(left.name) - globalOrder.indexOf(right.name));

        view.proxies = groups.length > 500 ? Object.freeze(groups) : groups;
        this.#deferredWakePoll = false;
        view.proxyReadFailed = false;
    }
}

module.exports = { ProxySession, TIMEOUT_LATENCY };
