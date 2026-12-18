// @ts-check
"use strict";

/** @typedef {{up: number, down: number}} Traffic */
/** @typedef {{on: (event: "message", receive: (payload: string) => void) => unknown, terminate: () => void}} TrafficClient */
/**
 * @typedef {{retryTimer: ReturnType<typeof setTimeout> | null, intervalID: ReturnType<typeof setInterval> |
 * null, client: TrafficClient | null, trayIconImg: unknown, isWindowShow: boolean, trayDisabled: boolean,
 * resourcesPath: string, scriptResult: string | string[], settings: {trayText?: string,
 * trayScriptInterval?: number, trayScriptPath?: string, trayOrders?: string[][]}, clashWSClient: (stream:
 * string) => TrafficClient | null, iconImage: (source: string) => unknown, renderTrafficFrame: (speed:
 * Traffic) => void}} TrafficView
 */
/** @typedef {{iconPath: (resources: string) => string, runScript: () => Promise<unknown>, raw: (client: TrafficClient) => TrafficClient}} TrafficDependencies */

// One dashboard lifetime owns traffic retries and tray-script continuations.
// Native callbacks can still arrive while a stream or script is being retired.
class TrafficSession {
    #view;
    #dependencies;
    #closed = false;
    #scriptGeneration = 0;
    #scriptRead = 0;
    /** @param {TrafficView} view @param {TrafficDependencies} dependencies */
    constructor(view, dependencies) {
        this.#view = view;
        this.#dependencies = dependencies;
    }
    stop() {
        const view = this.#view;
        if (view.retryTimer) clearTimeout(view.retryTimer);
        view.retryTimer = null;
        const client = view.client;
        view.client = null;
        client?.terminate();
        view.trayIconImg = null;
    }
    open() {
        if (this.#closed) return;
        this.stop();
        const view = this.#view;
        if (!view.isWindowShow && view.trayDisabled) return;
        const client = view.clashWSClient("traffic");
        if (!view.trayIconImg) view.trayIconImg = view.iconImage(this.#dependencies.iconPath(view.resourcesPath));
        if (!client) {
            view.retryTimer = setTimeout(() => this.open(), 2000);
            return;
        }
        client.on("message", (payload) => {
            if (this.#closed || view.client !== client) return;
            let speed;
            try {
                speed = JSON.parse(payload);
            } catch (_malformed) {
                // A malformed optional traffic sample leaves the last frame intact.
                return;
            }
            if (typeof speed?.up !== "number" || typeof speed?.down !== "number") return;
            view.renderTrafficFrame(speed);
        });
        view.client = this.#dependencies.raw(client);
    }
    refreshScript() {
        if (this.#closed) return;
        const view = this.#view;
        const generation = ++this.#scriptGeneration;
        if (view.intervalID) clearInterval(view.intervalID);
        view.intervalID = null;
        view.scriptResult = "";
        const { trayText = "", trayScriptInterval, trayScriptPath, trayOrders = [[], []] } = view.settings;
        if (this.#closed || trayText !== "" || !trayScriptPath || !trayOrders[0].includes("text")) return;
        const run = async () => {
            const read = ++this.#scriptRead;
            let text;
            try {
                const result = await this.#dependencies.runScript();
                text =
                    typeof result === "string"
                        ? result
                        : Array.isArray(result)
                          ? result.filter((line) => typeof line === "string")
                          : "";
            } catch (_unavailable) {
                text = "";
            }
            if (!this.#closed && generation === this.#scriptGeneration && read === this.#scriptRead)
                view.scriptResult = text;
        };
        void run();
        if (trayScriptInterval && trayScriptInterval > 0) view.intervalID = setInterval(run, 1000 * trayScriptInterval);
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#scriptGeneration++;
        this.stop();
        if (this.#view.intervalID) clearInterval(this.#view.intervalID);
        this.#view.intervalID = null;
    }
}

module.exports = { TrafficSession };
