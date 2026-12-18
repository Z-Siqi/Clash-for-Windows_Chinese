// @ts-check
"use strict";

/** @typedef {{name:string,vehicleType:string,isChecking?:boolean,isUpdating?:boolean,message?:unknown,proxies?:unknown[],updatedAt?:string,[key:string]:unknown}} Provider */
/** @typedef {"providers"|"ruleProviders"} Collection */
/** @typedef {{status:number,data:{message?:string,providers?:Record<string,Provider>}}} Response */
/**
 * @typedef {{
 *     getProxyProviders: () => Promise<Response>;
 *     getRuleProviders: () => Promise<Response>;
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
 *     settings: { editProfileWithCFWEditor?: boolean; editorFontSize?: number };
 *     $code: (options: { code: string; fontSize?: number }) => Promise<{ code?: string }>;
 * }} ProviderView
 */

class ProviderSession {
    #view;
    #dependencies;
    #generation = {};
    /** @param {ProviderView} view @param {{onProxyProviderUpdated:()=>void,getLanguage:()=>{couldNotUpdateProvider:()=>string},providerFiles:Pick<import("../../core/native/provider-file-client").ProviderFileClient,"open"|"read"|"write">}} dependencies */
    constructor(view, dependencies) {
        this.#view = view;
        this.#dependencies = dependencies;
    }
    retire() {
        this.#generation = {};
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
            generation = this.#generation;
        if (!provider?.name || provider.isChecking) return;
        view.providers[Number(index)] = { ...provider, isChecking: true };
        try {
            await view.clashApi.healthCheckProxyProvider(provider.name, {
                timeout: 0,
                signal: view.healthCheckAbortCtl.signal
            });
        } catch (_error) {
            // Offline and aborted checks still clear their progress state.
        }
        this.#patch("providers", provider.name, generation, { isChecking: false });
    }
    /** @param {string} type @param {string} name @returns {Promise<Provider|null>} */
    async fetchSingle(type, name) {
        const view = this.#view;
        const { status, data } = await view.clashApi.getProvider(type, name, {
            validateStatus: () => true,
            timeout: 0,
            signal: view.updateAbortCtl.signal
        });
        if (status !== 200 || !data || data.name !== name || typeof data.vehicleType !== "string") return null;
        return { ...data, name, vehicleType: data.vehicleType };
    }
    /** @param {Collection} collection @param {string|number} index */
    async update(collection, index) {
        const view = this.#view,
            provider = view[collection][Number(index)],
            generation = this.#generation;
        if (!provider) return;
        const { name, vehicleType, isUpdating } = provider;
        if (!["File", "HTTP"].includes(vehicleType) || !name || isUpdating) return;
        view[collection][Number(index)] = { ...provider, isUpdating: true, message: "" };
        try {
            const options = { validateStatus: () => true, timeout: 0, signal: view.updateAbortCtl.signal };
            const { status, data } = await (collection === "providers"
                ? view.clashApi.updateProxyProvider(name, options)
                : view.clashApi.updateRuleProvider(name, options));
            if (this.#generation !== generation) return;
            if (status !== 204) {
                this.#patch(collection, name, generation, {
                    isUpdating: false,
                    message: data.message ?? this.#dependencies.getLanguage().couldNotUpdateProvider()
                });
                return;
            }
            if (collection === "providers") this.#dependencies.onProxyProviderUpdated();
            const refreshed =
                (await this.fetchSingle(collection === "providers" ? "proxies" : "rules", name)) ?? provider;
            const { isChecking: _checking, isUpdating: _updating, message: _message, ...metadata } = refreshed;
            this.#patch(collection, name, generation, { ...metadata, isUpdating: false, message: "" });
        } catch (error) {
            this.#patch(collection, name, generation, { isUpdating: false, message: error });
        }
    }
    /** @param {(Response)} response @param {boolean} proxy */
    #rows(response, proxy) {
        if (response.status !== 200) return [];
        return Object.values(response.data?.providers || {})
            .filter((provider) => ["HTTP", "File"].includes(provider.vehicleType))
            .map((provider) => ({
                ...provider,
                ...(proxy ? { isChecking: false } : {}),
                isUpdating: false,
                message: ""
            }));
    }
    async fetch() {
        const generation = {};
        this.#generation = generation;
        const view = this.#view;
        try {
            const [proxies, rules] = await Promise.all([
                view.clashApi.getProxyProviders(),
                view.clashApi.getRuleProviders()
            ]);
            if (generation !== this.#generation) return;
            view.providers = this.#rows(proxies, true);
            view.ruleProviders = this.#rows(rules, false);
        } catch (_offline) {
            if (generation !== this.#generation) return;
            for (const collection of /** @type {Collection[]} */ (["providers", "ruleProviders"]))
                view[collection] = view[collection].map((provider) => ({
                    ...provider,
                    isUpdating: false,
                    isChecking: false
                }));
        }
    }
    /** @param {import("../../core/native/provider-file-client").ProviderKind} type @param {Provider} provider */
    async edit(type, provider) {
        const view = this.#view;
        const providerFiles = this.#dependencies.providerFiles;
        try {
            if (!view.settings.editProfileWithCFWEditor) {
                await providerFiles.open(type, provider.name);
                return;
            }
            const { code = "" } = await view.$code({
                code: await providerFiles.read(type, provider.name),
                fontSize: view.settings.editorFontSize
            });
            await providerFiles.write(type, provider.name, code);
        } catch (_error) {
            // Dismissed editors leave the loaded provider unchanged.
        }
    }
}

module.exports = { ProviderSession };
