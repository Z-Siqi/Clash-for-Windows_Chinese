// @ts-check
"use strict";

const { readStableProfileState } = require("../../../shared/core/network/profile-refresh-state");
const { createLatencyPolicy } = require("./latency-policy");
const {
    canPinGroup,
    selectableGroup,
    selectableMember,
    builtinGroupMembers
} = require("../../../shared/core/clash-core/core-capabilities");

/** @typedef {import("./latency-policy").DelaySample} DelayHistory */
/** @typedef {{name?:string,type?:string,now?:string,fixed?:string,hidden?:boolean,icon?:string,all?:string[],history?:DelayHistory[],udp?:boolean,alive?:boolean}} CoreProxy */
/** @typedef {{name:string,proxies?:CoreProxy[]}} ProxyProvider */
/** @typedef {{name:string,type?:string,provider?:ProxyProvider|null,latency:string|number|null,previousLatency?:string|number|null,delay:number,udp?:boolean,alive?:boolean}} ProxyNode */
/** @typedef {{name:string,data:{type?:string,now?:string,fixed?:string,hidden?:boolean,icon?:string,all:ProxyNode[]}}} ProxyGroup */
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
 *     unpinProxy: (group: string) => Promise<{ status: number }>;
 *     testGroupDelay?: (name:string,options:RequestOptions)=>Promise<{status:number,data:Record<string,unknown>}>;
 *     testProxyDelay: (
 *         name: string,
 *         options: RequestOptions,
 *         provider?: ProxyProvider,
 *     ) => Promise<{ status?:number, data: { delay?: number; meanDelay?: number } }>;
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
const AUTOMATIC_TEST_CONCURRENCY = 4;
const NON_DIALING_TYPES = new Set(["reject", "rejectdrop", "pass", "passrule", "compatible", "dns"]);

/** @param {ProxyNode} proxy */
function markTesting(proxy) {
    if (proxy.latency !== -1) proxy.previousLatency = proxy.latency;
    proxy.latency = -1;
}

/** @param {ProxyNode} proxy @param {number} [latency] */
function finishTesting(proxy, latency) {
    if (latency !== undefined) {
        proxy.latency = latency > 0 ? `${latency} ms` : TIMEOUT_LATENCY;
        proxy.delay = latency > 0 ? latency : Number.MAX_SAFE_INTEGER;
        proxy.alive = latency > 0;
    } else if (proxy.latency === -1) {
        proxy.latency = proxy.previousLatency === undefined ? "" : proxy.previousLatency;
    }
    delete proxy.previousLatency;
}

/** @param {readonly ProxyGroup[]} groups */
function groupSelections(groups) {
    /** @type {Map<string, string|undefined>} */
    const choices = new Map();
    for (const { name, data } of groups) if (data.all.length) choices.set(name, data.now);
    // A nested selector can keep its name while a downstream choice changes.
    // Stop on repeats even if a legacy controller returns a cyclic group list.
    const selections = new Map();
    for (const name of choices.keys()) {
        const path = new Set([name]);
        let next = choices.get(name);
        while (next && !path.has(next)) {
            path.add(next);
            next = choices.get(next);
        }
        selections.set(name, JSON.stringify([...path]));
    }
    return selections;
}

/** @param {readonly ProxyGroup[]} groups @param {Set<string>} names */
function latencyRows(groups, names) {
    /** @type {Map<string, {group:ProxyGroup, proxy:ProxyNode}[]>} */
    const rows = new Map();
    for (const group of groups) {
        for (const proxy of group.data.all) {
            if (!names.has(proxy.name)) continue;
            const entries = rows.get(proxy.name) || [];
            entries.push({ group, proxy });
            rows.set(proxy.name, entries);
        }
    }
    return rows;
}

class ProxySession {
    #view;
    #CancelToken;
    /** @type {object | undefined} */
    #latestFetch;
    /** @type {Map<string,SelectionRequest> | undefined} */
    #selections;
    /** @type {object | undefined} */
    #latencyRequest;
    /** @type {Map<string, string|undefined> | undefined} */
    #checkedMembers;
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
        this.#checkedMembers = new Map();
        if (!this.#active) {
            this.#active = true;
            this.#generation++;
        }
    }
    retire() {
        this.#active = false;
        this.#checkedMembers = undefined;
        this.#deferredWakePoll = false;
        this.#generation++;
        this.#latestFetch = {};
        this.#selections = undefined;
        this.cancelLatencyTest();
    }
    #latencyScope() {
        const view = this.#view;
        return [
            view.clashApi,
            view.homeState.coreRunRevision,
            view.homeState.profileApplyRevision,
            view.settings.proxyCore,
            view.currentProfilePayload,
            view.profileRefreshTimes,
            view.proxyRefreshTimes,
            view.delayKeyName
        ];
    }
    #policyFor() {
        if (this.#policy.setScope(this.#latencyScope())) {
            if (this.#latencyRequest) this.cancelLatencyTest();
            this.#checkedMembers?.clear();
        }
        return this.#policy;
    }
    /** @param {object|undefined} request */
    #currentTest(request) {
        return this.#active && this.#latencyRequest === request && this.#policy.matchesScope(this.#latencyScope());
    }
    // Selector-only members (including DIRECT) may never get a core health
    // check. A group used as a node also has its own independent history.
    #checkMemberDelays() {
        const view = this.#view;
        const checked = this.#checkedMembers;
        if (
            !checked ||
            this.#latencyRequest ||
            this.#selections?.size ||
            view.homeState.proxyBusy ||
            view.homeState.coreWakePending ||
            view.proxyReadFailed ||
            !this.#policy.matchesScope(this.#latencyScope())
        )
            return;
        const selections = groupSelections(view.proxies);
        const skipped = new Set(builtinGroupMembers(view.settings.proxyCore));
        skipped.delete("DIRECT");
        /** @type {Map<string,ProxyNode>} */
        const pending = new Map();
        const visible = view.proxyInMode || [];
        for (const group of visible) {
            for (const proxy of group.data.all) {
                const { name } = proxy;
                if (name === group.name || pending.has(name) || skipped.has(name)) continue;
                if (!proxy.provider && name !== "DIRECT" && !Object.hasOwn(view.viewData || {}, name)) continue;
                if (NON_DIALING_TYPES.has(proxy.type?.toLowerCase() || "")) continue;
                const target = proxy.provider?.name ?? selections.get(name);
                if (checked.has(name)) {
                    if (checked.get(name) === target) continue;
                } else if (proxy.alive && proxy.delay < Number.MAX_SAFE_INTEGER) {
                    if (selections.has(name)) checked.set(name, target);
                    continue;
                }
                pending.set(name, proxy);
            }
        }
        if (!pending.size) return;
        const selected = new Set(visible.map((group) => group.data.now));
        // A long list of unavailable nodes should not delay the active route.
        /** @param {ProxyNode} proxy */
        const priority = (proxy) =>
            proxy.name === "DIRECT" ? 0 : selected.has(proxy.name) ? 1 : proxy.latency === TIMEOUT_LATENCY ? 3 : 2;
        const ordered = [...pending.values()].sort((left, right) => priority(left) - priority(right));
        void this.#testMembers(ordered, selections);
    }
    /** @param {ProxyGroup} _group @param {ProxyNode} proxy */
    async handleSingleSpeedtest(_group, proxy) {
        if (!this.#active) return;
        this.cancelLatencyTest();
        return this.#testMembers([proxy]);
    }
    cancelLatencyTest() {
        const view = this.#view;
        this.#latencyRequest = undefined;
        view.axiosCancelTokens.forEach((cancel) => cancel());
        view.axiosCancelTokens = [];
        view.testingProxyNames = [];
        for (const group of view.proxies || [])
            for (const proxy of group.data?.all || []) if (proxy.latency === -1) finishTesting(proxy);
    }
    /** @param {string} groupName @param {string|null} proxyName @param {boolean} [isUnselectable] @param {()=>void} [onFailure] */
    async switchProxy(groupName, proxyName, isUnselectable = false, onFailure) {
        const view = this.#view;
        if (!this.#active || isUnselectable || view.homeState.proxyBusy || !selectableMember(groupName, proxyName))
            return false;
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
            const data = view.proxies.find((item) => item.name === groupName)?.data;
            if (data?.type && !selectableGroup(core, data)) return false;
            const pinnable = data && canPinGroup(core, data);
            if (proxyName === null && !pinnable) return false;
            let response;
            try {
                response =
                    proxyName === null
                        ? await view.clashApi.unpinProxy(groupName)
                        : await view.clashApi.selectProxy(groupName, proxyName);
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
            if (group) {
                if (pinnable) group.data.fixed = proxyName ?? "";
                // Mihomo may keep using a healthy fallback while the pinned node is down.
                else if (proxyName !== null) group.data.now = proxyName;
            }
            view.proxies = proxies.length > 500 ? Object.freeze(proxies) : proxies;
            view.homeOperations.persistSelectedProxy(groupName, proxyName ?? "");
            view.homeOperations.breakConnections(groupName);
            if (pinnable && groups.get(groupName) === request) await this.fetchData();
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
            if (groups.get(groupName) === request) {
                groups.delete(groupName);
                if (currentProfile()) this.#checkMemberDelays();
            }
        }
    }
    /** @param {string} groupName @param {number} groupIndex */
    async startLatencyTest(groupName, groupIndex) {
        if (!this.#active) return;
        const view = this.#view;
        this.cancelLatencyTest();
        if (!view.showSecIdxs.includes(groupIndex)) view.showSecIdxs.push(groupIndex);
        const group = view.proxies.find((item) => item.name === groupName);
        if (!group) return;
        const proxies = group.data.all;
        const ordered =
            groupIndex === view.topItemIndex
                ? [...proxies.slice(view.topProxyIndex), ...proxies.slice(0, view.topProxyIndex).reverse()]
                : [...proxies];
        // A group can list the same node explicitly and through a provider.
        const unique = [...new Map(ordered.map((proxy) => [proxy.name, proxy])).values()];
        const native =
            view.settings.proxyCore === "mihomo" &&
            view.delayKeyName === "delay" &&
            group.data.type === "Selector" &&
            unique.length === ordered.length &&
            !ordered.some((item) => item.provider) &&
            view.clashApi.testGroupDelay;
        return this.#testMembers(unique, undefined, native ? groupName : undefined);
    }
    /** @param {string} name @returns {Promise<Map<string,number>|undefined>} */
    async #groupDelays(name) {
        const view = this.#view;
        const timeout = Number(view.settings.latencyTimeout || 3000);
        const url = view.settings.latencyUrl || "https://www.gstatic.com/generate_204";
        if (!view.clashApi.testGroupDelay || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000) return;
        const cancelToken = new this.#CancelToken((cancel) => view.axiosCancelTokens.push(cancel));
        try {
            const response = await view.clashApi.testGroupDelay(name, {
                params: { timeout, url },
                timeout: timeout + 1000,
                cancelToken,
                validateStatus: () => true
            });
            // A 504 means no member succeeded. A 200 contains only successful
            // members. Missing endpoints and unsupported groups use individual checks.
            if (response.status === 504) return new Map();
            if (
                response.status !== 200 ||
                !response.data ||
                Array.isArray(response.data) ||
                typeof response.data !== "object"
            )
                return;
            /** @type {Map<string,number>} */
            const delays = new Map();
            for (const [node, value] of Object.entries(response.data)) {
                if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 65535) return;
                delays.set(node, value);
            }
            return delays.size ? delays : undefined;
        } catch {
            // Only the current request may fall back to member probes.
        }
    }
    /** @param {ProxyNode[]} ordered @param {Map<string,string|undefined>} [automaticSelections] @param {string} [selector] */
    async #testMembers(ordered, automaticSelections, selector) {
        const view = this.#view;
        this.#policyFor();
        const request = {};
        this.#latencyRequest = request;
        this.#latestFetch = {};
        const { latencyTimeout, latencyUrl } = view.settings;
        const selections = automaticSelections ?? groupSelections(view.proxies);
        const names = new Set(ordered.map((proxy) => proxy.name));
        /** @type {Set<string>} */
        const testing = new Set();
        let displayed = view.proxies;
        let rows = latencyRows(displayed, names);
        /** @param {string} name */
        const rowsFor = (name) => {
            // A poll can replace the whole list while the test is in flight.
            if (displayed !== view.proxies) {
                displayed = view.proxies;
                rows = latencyRows(displayed, names);
            }
            return rows.get(name) || [];
        };
        const publish = () => {
            if (Object.isFrozen(displayed)) view.proxies = displayed = Object.freeze([...displayed]);
            view.testingProxyNames = [...testing];
        };
        if (selector && ordered.length) {
            for (const name of names) {
                testing.add(name);
                for (const { proxy } of rowsFor(name)) markTesting(proxy);
            }
            publish();
            const batch = await this.#groupDelays(selector);
            if (!this.#currentTest(request)) {
                if (this.#latencyRequest === request) this.cancelLatencyTest();
                return;
            }
            if (batch) {
                this.#latestFetch = {};
                /** @type {Set<ProxyGroup>} */
                const sorted = new Set();
                for (const { name } of ordered) {
                    for (const { group, proxy } of rowsFor(name)) {
                        finishTesting(proxy, batch.get(name) ?? 0);
                        if (view.settings.proxyOrder === 1 && group.data.type !== "Fallback") sorted.add(group);
                    }
                    this.#checkedMembers?.set(name, selections.get(name));
                }
                for (const group of sorted) group.data.all.sort((left, right) => left.delay - right.delay);
                this.#latencyRequest = undefined;
                view.axiosCancelTokens = [];
                testing.clear();
                publish();
                return;
            }
        }
        let next = 0;
        const worker = async () => {
            while (next < ordered.length && this.#currentTest(request)) {
                if (
                    automaticSelections &&
                    (!view.clashApi.isReady() ||
                        view.proxyReadFailed ||
                        view.homeState.proxyBusy ||
                        view.homeState.coreWakePending)
                )
                    return;
                const { name, provider } = ordered[next++];
                const entries = rowsFor(name);
                if (!entries.length) {
                    names.delete(name);
                    continue;
                }
                // Leave queued rows available for a manual test until their turn.
                testing.add(name);
                for (const { proxy } of entries) markTesting(proxy);
                publish();
                let latency;
                try {
                    latency = await this.speedtest(
                        name,
                        latencyTimeout || 3000,
                        latencyUrl || "https://www.gstatic.com/generate_204",
                        provider
                    );
                } catch (_error) {
                    // Cancellation and controller failures provide no node measurement.
                }
                if (!this.#currentTest(request)) return;
                this.#latestFetch = {};
                for (const { group, proxy } of rowsFor(name)) {
                    finishTesting(proxy, latency);
                    if (latency !== undefined && view.settings.proxyOrder === 1 && group.data.type !== "Fallback")
                        group.data.all.sort((left, right) => left.delay - right.delay);
                }
                this.#checkedMembers?.set(name, provider?.name ?? selections.get(name));
                testing.delete(name);
                names.delete(name);
                publish();
            }
        };
        const concurrency = automaticSelections ? Math.min(ordered.length, AUTOMATIC_TEST_CONCURRENCY) : ordered.length;
        await Promise.allSettled(Array.from({ length: concurrency }, worker));
        if (this.#latencyRequest === request) {
            if (names.size) return this.cancelLatencyTest();
            this.#latencyRequest = undefined;
            view.axiosCancelTokens = [];
            view.testingProxyNames = [];
        }
    }
    /** @param {string} proxyName @param {number} [timeout] @param {string} [url] @param {ProxyProvider|null} [provider] */
    async speedtest(proxyName, timeout = 1000, url = "https://www.gstatic.com/generate_204", provider) {
        const view = this.#view;
        const policy = this.#policyFor();
        const request = this.#latencyRequest,
            core = view.settings.proxyCore,
            kind = view.delayKeyName;
        /** @type {(() => void)|undefined} */
        let cancelRequest;
        const cancelToken = new this.#CancelToken((cancel) => {
            cancelRequest = cancel;
            view.axiosCancelTokens.push(cancel);
        });
        try {
            return await policy.measure({
                name: proxyName,
                provider,
                core,
                kind,
                timeout: Number(timeout),
                current: () => !cancelToken.reason && this.#currentTest(request),
                sample: async (remaining) => {
                    /** @type {{status?:number,data?:DelayHistory}|undefined} */
                    let response;
                    try {
                        response = await view.clashApi.testProxyDelay(
                            proxyName,
                            {
                                params: { timeout: remaining, url },
                                cancelToken,
                                timeout: remaining + 1000
                            },
                            provider ?? undefined
                        );
                    } catch (error) {
                        const detail = /** @type {{response?:{status?:number}}|null} */ (error);
                        response = detail?.response;
                    }
                    // Both cores report an unreachable node as 503 and an elapsed
                    // test budget as 504. A missing endpoint or controller is distinct.
                    if (response?.status === 503 || response?.status === 504) return { delay: 0, meanDelay: 0 };
                    if (response && (response.status === undefined || response.status === 200)) return response.data;
                }
            });
        } finally {
            const index = cancelRequest ? view.axiosCancelTokens.indexOf(cancelRequest) : -1;
            if (index !== -1) view.axiosCancelTokens.splice(index, 1);
        }
    }
    /** @param {string} mode */
    async handleModeSwitch(mode) {
        if (!this.#active) return;
        const view = this.#view;
        this.cancelLatencyTest();
        try {
            await view.homeOperations.requestRoutingMode(mode);
            this.#checkMemberDelays();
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
    /** @param {boolean} periodic */
    #unconfirmed(periodic) {
        // A pin can outlive the last usable node. Invalidate both fields
        // independently while keeping cached members available for display.
        const view = this.#view;
        if (this.#latencyRequest) this.cancelLatencyTest();
        const cached = view.proxies.map((group) =>
            group.data.now !== undefined || group.data.fixed !== undefined
                ? { ...group, data: { ...group.data, now: undefined, fixed: undefined } }
                : group
        );
        view.proxies = cached.length > 500 ? Object.freeze(cached) : cached;
        // One missed poll can be deferred while Home checks the wake transition.
        if (!periodic || !this.#deferWakePoll()) view.proxyReadFailed = true;
    }
    async fetchData(periodic = false) {
        if (!this.#active) return;
        const view = this.#view;
        const request = {};
        this.#latestFetch = request;
        const api = view.clashApi;
        if (!api.isReady()) {
            if (view.proxies.length) this.#unconfirmed(periodic);
            return;
        }
        const { coreRunRevision, profileApplyRevision } = view.homeState;
        let payload = view.currentProfilePayload;
        const revision = view.profileRefreshTimes;
        const core = view.settings.proxyCore;
        const maximumDelay = Number.MAX_SAFE_INTEGER;
        const snapshot = await readStableProfileState(api, () => {
            payload = view.currentProfilePayload;
            return Promise.all([api.getProxies(), api.getProxyProviders({ validateStatus: () => true })]);
        }).catch(() => undefined);
        // A provider update can finish while an older controller read is still in flight.
        if (
            this.#latestFetch !== request ||
            api !== view.clashApi ||
            coreRunRevision !== view.homeState.coreRunRevision ||
            profileApplyRevision !== view.homeState.profileApplyRevision ||
            payload !== view.currentProfilePayload ||
            revision !== view.profileRefreshTimes ||
            core !== view.settings.proxyCore
        )
            return;
        const proxyData = snapshot?.[0]?.data?.proxies;
        if (!snapshot || !proxyData) return this.#unconfirmed(periodic);
        const providers = snapshot[1]?.data?.providers || {};
        const latencyPolicy = this.#policyFor();
        const globalOrder = proxyData.GLOBAL?.all || Object.keys(proxyData);
        const testing = new Set(view.testingProxyNames);
        view.viewData = proxyData;

        const groups = Object.keys(proxyData)
            .map((groupName) => {
                const group = proxyData[groupName];
                const names = group.all || (group.now ? [group.now] : []);
                const all = names
                    .filter((proxyName) => selectableMember(groupName, proxyName))
                    .map((proxyName) => {
                        const directProxy = proxyData[proxyName];
                        const [provider, source] = directProxy
                            ? [null, directProxy]
                            : ProxySession.findProvider(providers, proxyName);
                        const delay = latencyPolicy.read({
                            name: proxyName,
                            provider,
                            history: source.history,
                            kind: view.delayKeyName
                        });
                        const proxy = {
                            name: proxyName,
                            type: source.type,
                            provider,
                            latency:
                                delay === undefined
                                    ? directProxy
                                        ? null
                                        : ""
                                    : delay === 0
                                      ? TIMEOUT_LATENCY
                                      : `${delay} ms`,
                            delay: delay || maximumDelay,
                            udp: source.udp || false,
                            alive: source.alive !== false
                        };
                        if (testing.has(proxyName)) markTesting(proxy);
                        return proxy;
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
        this.#checkMemberDelays();
    }
}

module.exports = { ProxySession, TIMEOUT_LATENCY };
