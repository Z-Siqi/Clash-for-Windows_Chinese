// @ts-check
"use strict";

/**
 * @typedef {{
 *     proxyBusy: boolean;
 *     proxyCore: string;
 *     isLinux: boolean;
 *     mihomoAutoRedirect: boolean | null;
 *     mihomoTun: import("../../core/network/mihomo-tun").MihomoTunOptions;
 *     tunError: string;
 *     tunSettings?: import("./general-page-types").TunFields;
 *     isAutoRedir: boolean;
 *     isAutoRedirAutoRoute: boolean;
 *     $data: Record<string, unknown>;
 *     $select: (options: { title: string; message: string; items: string[] }) => Promise<number[]>;
 *     setTunSettings: (request: { settings: Record<string, unknown> }) => void;
 *     $emit: (event: string) => void;
 *     setupComponent: (settings?: import("./general-page-types").TunFields) => void;
 * }} TunView
 */
/** @typedef {{getLanguage:()=>{autoRedirectConfirm:()=>string,enable:()=>string,cancel:()=>string}}} TunDependencies */

/** Owns admission and lifetime of the TUN settings confirmation. */
class TunSettingsWorkflow {
    #pending = false;
    #retired = false;
    /** @param {TunView} view @param {TunDependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    retire() {
        this.#retired = true;
    }
    async save() {
        const view = this.view;
        if (view.proxyBusy || view.tunError || this.#pending || this.#retired) return false;
        this.#pending = true;
        try {
            const core = view.proxyCore;
            if (
                view.isLinux &&
                core === "mihomo" &&
                view.mihomoAutoRedirect === true &&
                view.tunSettings?.mihomoAutoRedirect !== true
            ) {
                const labels = this.dependencies.getLanguage();
                let selection;
                try {
                    [selection] = await view.$select({
                        title: "Auto Redir",
                        message: labels.autoRedirectConfirm(),
                        items: [labels.enable(), labels.cancel()]
                    });
                } catch {
                    return false;
                }
                if (selection !== 0 || view.proxyBusy || view.tunError || view.proxyCore !== core || this.#retired)
                    return false;
            }
            view.setTunSettings({ settings: { ...view.$data } });
            view.$emit("close");
            return true;
        } finally {
            this.#pending = false;
        }
    }
    reset() {
        const view = this.view;
        const otherCore =
            view.proxyCore === "clash"
                ? { mihomoAutoRedirect: view.mihomoAutoRedirect, mihomoTun: view.mihomoTun }
                : { isAutoRedir: view.isAutoRedir, isAutoRedirAutoRoute: view.isAutoRedirAutoRoute };
        view.setupComponent(otherCore);
    }
}
module.exports = { TunSettingsWorkflow };
