// @ts-check
"use strict";

const {
    isMrsProvider,
    mrsProviderPaths,
    profileField,
    providerPathKey
} = require("../../../shared/core/clash-core/profile-fields");

/** @typedef {{name:string,vehicleType:string,isChecking?:boolean,isUpdating?:boolean,message?:unknown,proxies?:unknown[],updatedAt?:string,[key:string]:unknown}} Provider */
/** @typedef {"providers"|"ruleProviders"} Collection */
/** @typedef {import("../../core/native/provider-file-client").ProviderKind} ProviderKind */
/** @typedef {import("../../../shared/core/clash-core/profile-fields").ProviderPath} ProviderPath */
/** @typedef {{status:number,data:{message?:string,providers?:Record<string,Provider>}}} Response */
/**
 * @typedef {{
 *     getProxyProviders: () => Promise<Response>;
 *     getRuleProviders: (options?: object) => Promise<Response>;
 *     getProvider: (
 *         type: string,
 *         name: string,
 *         options: object,
 *     ) => Promise<{ status: number; data: Record<string, unknown> }>;
 *     updateProxyProvider: (name: string, options: object) => Promise<Response>;
 *     updateRuleProvider: (name: string, options: object) => Promise<Response>;
 *     healthCheckProxyProvider: (name: string, options: object) => Promise<unknown>;
 * }} ProviderApi
 */
/**
 * @typedef {{
 *     providers: Provider[];
 *     ruleProviders: Provider[];
 *     updateAbortCtl: AbortController;
 *     healthCheckAbortCtl: AbortController;
 *     clashApi: ProviderApi;
 *     currentProfilePayload?: Record<string,unknown>;
 *     clashPath?: string;
 *     settings: { proxyCore?:string; editProfileWithCFWEditor?: boolean; editorFontSize?: number };
 *     $code: (options: { code: string; fontSize?: number; language?:string;readOnly?:boolean }) => Promise<{ code?: string }>;
 *     $select: (options:{title:string;message:string;items:string[]})=>Promise<[number,unknown?]>;
 * }} ProviderView
 */

/** @param {Provider} provider */
function canHealthCheck(provider) {
    return (
        provider.vehicleType !== "Inline" || (typeof provider.testUrl === "string" && provider.testUrl.trim() !== "")
    );
}

class ProviderSession {
    #view;
    #dependencies;
    #generation;
    /** @type {ProviderView["currentProfilePayload"]} */
    #lastPayload;
    /** @param {ProviderView} view @param {{path?:ProviderPath,onProxyProviderUpdated:()=>void,getLanguage:()=>Pick<import("../../../shared/core/i18n/language").TranslationClient,"couldNotUpdateProvider"|"providerRefreshFailed"|"providerNodesMissing"|"providerSaveUnconfirmed"|"providers"|"profileViewDraft"|"close">,providerFiles:Pick<import("../../core/native/provider-file-client").ProviderFileClient,"open"|"read"|"write"|"reveal">}} dependencies */
    constructor(view, dependencies) {
        this.#view = view;
        this.#dependencies = dependencies;
        this.#generation = this.#controller();
    }
    retire() {
        this.#generation = { ...this.#generation };
    }
    #controller() {
        return { api: this.#view.clashApi, core: this.#view.settings?.proxyCore };
    }
    #sameController() {
        return this.#generation.api === this.#view.clashApi && this.#generation.core === this.#view.settings?.proxyCore;
    }
    /** @param {object} generation @param {ProviderView["currentProfilePayload"]} payload */
    #current(generation, payload) {
        if (generation !== this.#generation) return false;
        if (payload === this.#view.currentProfilePayload && this.#sameController()) return true;
        // A profile can change before Vue schedules the next list refresh.
        this.retire();
        this.#view.providers = [];
        this.#view.ruleProviders = [];
        return false;
    }
    /** @param {Collection} collection @param {string} name @param {object} generation @param {Partial<Provider>} patch */
    #patch(collection, name, generation, patch) {
        if (this.#generation !== generation) return;
        const list = this.#view[collection];
        const index = list.findIndex((provider) => provider.name === name);
        if (index !== -1) list[index] = { ...list[index], ...patch };
    }
    /** @param {string|number} index */
    async healthCheck(index) {
        const view = this.#view,
            provider = view.providers[Number(index)],
            payload = view.currentProfilePayload,
            generation = this.#generation;
        if (!provider?.name || provider.isChecking || !canHealthCheck(provider) || !this.#current(generation, payload))
            return;
        view.providers[Number(index)] = { ...provider, isChecking: true };
        try {
            await view.clashApi.healthCheckProxyProvider(provider.name, {
                timeout: 0,
                signal: view.healthCheckAbortCtl.signal
            });
        } catch (_error) {
            // Offline and aborted checks still clear their progress state.
        }
        if (this.#current(generation, payload))
            this.#patch("providers", provider.name, generation, { isChecking: false });
    }
    /** @param {string} type @param {string} name @returns {Promise<Provider|null>} */
    async fetchSingle(type, name) {
        const view = this.#view;
        if (type === "rules") {
            const rules = await this.#ruleSnapshot(view.updateAbortCtl.signal);
            return rules.get(name) || null;
        }
        const { status, data } = await view.clashApi.getProvider(type, name, {
            validateStatus: () => true,
            timeout: 0,
            signal: view.updateAbortCtl.signal
        });
        if (status !== 200 || !data || data.name !== name || typeof data.vehicleType !== "string") return null;
        return { ...data, name, vehicleType: data.vehicleType };
    }
    /** @param {AbortSignal} signal */
    async #ruleSnapshot(signal) {
        // Both cores expose the list. Mihomo only permits PUT on the single-rule route.
        const response = await this.#view.clashApi.getRuleProviders({ signal, validateStatus: () => true });
        const rows = this.#rows(response, false);
        return new Map(rows.map((provider) => [provider.name, provider]));
    }
    /** @param {Collection} collection @param {(number|string)[]} indexes @param {object} generation */
    #scheduleUpdates(collection, indexes, generation) {
        const view = this.#view,
            rows = view[collection];
        const definitions =
            view.currentProfilePayload?.[collection === "providers" ? "proxy-providers" : "rule-providers"];
        /** @param {Provider} row */
        const cache = (row) => {
            const path = profileField(profileField(definitions, row.name), "path");
            return typeof path === "string" && path ? this.#pathKey(path) : undefined;
        };
        const selected = new Set(indexes.map(Number)),
            jobs = [];
        /** @type {Map<string,Promise<string|undefined>[]>} */
        const downloads = new Map();
        for (const index of selected) {
            const row = rows[index];
            if (row?.vehicleType !== "HTTP" || row.isUpdating) continue;
            const job = this.#submit(collection, index, generation);
            jobs.push(job);
            const file = cache(row);
            if (!file) continue;
            const pending = downloads.get(file) || [];
            pending.push(job);
            downloads.set(file, pending);
        }
        // File watchers can lag behind a successful HTTP PUT. Reload only the
        // aliases of that cache after it is written, before reading the list.
        for (const [index, row] of rows.entries()) {
            if (row.vehicleType !== "File" || row.isUpdating) continue;
            const pending = downloads.get(cache(row) || "");
            const explicit = selected.has(index);
            if (!pending && !explicit) continue;
            const ready = pending && Promise.all(pending).then((names) => explicit || names.some(Boolean));
            jobs.push(this.#submit(collection, index, generation, ready));
        }
        return jobs;
    }
    /** @param {Collection} collection @param {(number|string)[]} indexes */
    async updateMany(collection, indexes) {
        const generation = this.#generation;
        const payload = this.#view.currentProfilePayload;
        if (!this.#current(generation, payload)) return;
        const signal = this.#view.updateAbortCtl.signal;
        const names = await Promise.all(this.#scheduleUpdates(collection, indexes, generation));
        if (collection !== "ruleProviders" || !this.#current(generation, payload) || !names.some(Boolean)) return;
        let snapshot;
        try {
            if (!signal.aborted) snapshot = await this.#ruleSnapshot(signal);
        } catch (_offline) {
            // The PUTs were accepted. A failed readback must not report a failed update.
        }
        if (!this.#current(generation, payload)) return;
        for (const name of names) {
            if (!name) continue;
            const refreshed = snapshot?.get(name);
            this.#patch(collection, name, generation, {
                ...refreshed,
                isUpdating: false,
                message: refreshed || signal.aborted ? "" : this.#refreshFailed()
            });
        }
    }
    #refreshFailed() {
        const labels = this.#dependencies.getLanguage();
        return labels.providerRefreshFailed?.() ?? labels.couldNotUpdateProvider();
    }
    /** @param {Collection} collection @param {string|number} index */
    update(collection, index) {
        return this.updateMany(collection, [index]);
    }
    /** @param {Collection} collection @param {number} index @param {object} generation @param {Promise<boolean>} [ready] */
    async #submit(collection, index, generation, ready) {
        const view = this.#view,
            provider = view[collection][index],
            payload = view.currentProfilePayload;
        if (!provider) return;
        const { name, vehicleType, isUpdating } = provider;
        if (!["File", "HTTP"].includes(vehicleType) || !name || isUpdating) return;
        view[collection][index] = { ...provider, isUpdating: true, message: "" };
        const signal = view.updateAbortCtl.signal;
        let accepted = false;
        try {
            if (ready && (!(await ready) || signal.aborted || !this.#current(generation, payload))) {
                this.#patch(collection, name, generation, { isUpdating: false, message: provider.message });
                return;
            }
            const options = { validateStatus: () => true, timeout: 0, signal };
            const { status, data } = await (collection === "providers"
                ? view.clashApi.updateProxyProvider(name, options)
                : view.clashApi.updateRuleProvider(name, options));
            if (!this.#current(generation, payload)) return;
            if (status !== 204) {
                this.#patch(collection, name, generation, {
                    isUpdating: false,
                    message: signal.aborted
                        ? ""
                        : (data?.message ?? this.#dependencies.getLanguage().couldNotUpdateProvider())
                });
                return;
            }
            if (collection === "ruleProviders") return name;
            accepted = true;
            this.#dependencies.onProxyProviderUpdated();
            const refreshed = signal.aborted ? null : await this.fetchSingle("proxies", name);
            if (!this.#current(generation, payload)) return;
            const { isChecking: _checking, isUpdating: _updating, message: _message, ...metadata } = refreshed ?? {};
            this.#patch(collection, name, generation, {
                ...metadata,
                isUpdating: false,
                message: refreshed ? this.#nodeWarning(refreshed) : signal.aborted ? "" : this.#refreshFailed()
            });
            return name;
        } catch (_error) {
            if (!this.#current(generation, payload)) return;
            this.#patch(collection, name, generation, {
                isUpdating: false,
                message: signal.aborted
                    ? ""
                    : accepted
                      ? this.#refreshFailed()
                      : this.#dependencies.getLanguage().couldNotUpdateProvider()
            });
            if (accepted) return name;
        }
    }
    /** @param {Provider} provider */
    #nodeWarning(provider) {
        return provider.vehicleType !== "Inline" && Array.isArray(provider.proxies) && !provider.proxies.length
            ? this.#dependencies.getLanguage().providerNodesMissing({ total: 1 })
            : "";
    }
    /** @param {(Response)} response @param {boolean} proxy */
    #rows(response, proxy) {
        if (response.status !== 200) return [];
        return Object.entries(response.data?.providers || {})
            .filter(
                ([name, provider]) =>
                    name && provider?.name === name && ["HTTP", "File", "Inline"].includes(provider.vehicleType)
            )
            .map(([, provider]) => ({
                ...provider,
                ...(proxy ? { isChecking: false } : {}),
                isUpdating: false,
                message: proxy ? this.#nodeWarning(provider) : ""
            }));
    }
    async fetch() {
        const view = this.#view;
        if (view.currentProfilePayload !== this.#lastPayload || !this.#sameController()) {
            this.#lastPayload = view.currentProfilePayload;
            view.providers = [];
            view.ruleProviders = [];
        }
        const generation = this.#controller();
        this.#generation = generation;
        await Promise.all([
            this.#fetchCollection("providers", generation),
            this.#fetchCollection("ruleProviders", generation)
        ]);
    }
    /** @param {Collection} collection @param {object} generation */
    async #fetchCollection(collection, generation) {
        const view = this.#view;
        const proxy = collection === "providers";
        try {
            const response = await (proxy ? view.clashApi.getProxyProviders() : view.clashApi.getRuleProviders());
            if (!this.#current(generation, this.#lastPayload)) return;
            if (response.status === 200 && response.data?.providers) {
                view[collection] = this.#rows(response, proxy);
                return;
            }
        } catch (_offline) {
            // Either endpoint can be unavailable independently of the other.
        }
        if (!this.#current(generation, this.#lastPayload)) return;
        view[collection] = view[collection].map((provider) => ({ ...provider, isUpdating: false, isChecking: false }));
    }
    /** @param {string} file */
    #pathKey(file) {
        return providerPathKey(this.#dependencies.path, this.#view.clashPath, file);
    }
    binaryPaths() {
        return mrsProviderPaths(this.#view.currentProfilePayload?.["rule-providers"], (file) => this.#pathKey(file));
    }
    /** @param {ProviderKind} kind @param {Provider} provider @param {Set<string>} [paths] */
    isBinaryFile(kind, provider, paths = this.binaryPaths()) {
        const definitions = this.#view.currentProfilePayload?.[`${kind}-providers`];
        const definition = profileField(definitions, provider.name);
        if (kind === "rule" && (isMrsProvider(provider) || isMrsProvider(definition))) return true;
        const file = profileField(definition, "path");
        return typeof file === "string" && paths.has(this.#pathKey(file));
    }
    /** @param {Provider} provider */
    isBinaryRule(provider) {
        return this.isBinaryFile("rule", provider);
    }
    /** @param {ProviderKind} kind @param {Provider} provider */
    async reveal(kind, provider) {
        try {
            await this.#dependencies.providerFiles.reveal(kind, provider.name);
        } catch (_cancelled) {
            // A local file still requires native confirmation.
        }
    }
    /** @param {import("../../core/native/provider-file-client").ProviderKind} type @param {Provider} provider */
    async edit(type, provider) {
        const view = this.#view;
        const providerFiles = this.#dependencies.providerFiles;
        const generation = this.#generation;
        const payload = view.currentProfilePayload;
        const editable = () =>
            this.#current(generation, payload) &&
            provider.vehicleType !== "Inline" &&
            !this.isBinaryFile(type, provider);
        if (!editable()) return;
        try {
            if (!view.settings.editProfileWithCFWEditor) {
                await providerFiles.open(type, provider.name);
                return;
            }
            const original = await providerFiles.read(type, provider.name);
            if (!editable()) return;
            const definition = profileField(payload?.["rule-providers"], provider.name);
            const format = profileField(definition, "format") ?? provider.format;
            const options = {
                ...(type === "rule" && typeof format === "string" && format.trim().toLowerCase() === "text"
                    ? { language: "plaintext" }
                    : {}),
                fontSize: view.settings.editorFontSize
            };
            const { code } = await view.$code({ ...options, code: original });
            if (typeof code !== "string" || code === original || !editable()) return;
            try {
                await providerFiles.write(type, provider.name, code, original, editable);
            } catch {
                if (!editable()) return;
                const labels = this.#dependencies.getLanguage();
                const [choice] = await view.$select({
                    title: labels.providers(),
                    message: labels.providerSaveUnconfirmed(),
                    items: [labels.profileViewDraft(), labels.close()]
                });
                if (choice === 0 && editable()) await view.$code({ ...options, code, readOnly: true });
            }
        } catch (_error) {
            // Dismissed editors leave the loaded provider unchanged.
        }
    }
}

module.exports = { ProviderSession, canHealthCheck };
