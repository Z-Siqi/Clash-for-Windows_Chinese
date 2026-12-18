// @ts-check
"use strict";

const { sleep: delay } = require("../../core/time/delay");

const { execFileAsync } = require("../../core/process/commands");

/** @typedef {{childProcess:Pick<typeof import("node:child_process"),"execFile">,getPort?:(options:{port:number,host:string})=>Promise<number>,setInterval?:typeof setInterval,clearInterval?:typeof clearInterval,sleep?:(ms:number)=>Promise<unknown>}} NetworkEffectsDependencies */
class ProfileNetworkEffects {
    /** @type {Promise<boolean|null>|null|undefined} */
    #tapLookup;
    #tapRevision;

    /** @param {NetworkEffectsDependencies} dependencies */
    constructor({
        childProcess,
        getPort,
        setInterval: schedule = setInterval,
        clearInterval: cancel = clearInterval,
        sleep = delay
    }) {
        this.childProcess = childProcess;
        this.getPort = getPort;
        this.schedule = schedule;
        this.cancel = cancel;
        this.sleep = sleep;
        this.#tapLookup = undefined;
        this.#tapRevision = 0;
    }
    hasTap() {
        if (!this.#tapLookup) {
            const revision = this.#tapRevision;
            const query = () =>
                execFileAsync(this.childProcess, "netsh", ["interface", "show", "interface"], { timeout: 2000 }).then(
                    (output) => {
                        // A failed named lookup cannot distinguish absence from a
                        // transient OS failure. Only a complete table proves absence.
                        const lines = String(output).split(/\r?\n/);
                        const separator = lines.findIndex((line) => /^\s*-{3,}\s*$/.test(line));
                        if (revision !== this.#tapRevision || separator < 0) return null;
                        const rows = lines
                            .slice(separator + 1)
                            .map((line) => line.trim())
                            .filter(Boolean)
                            .map((line) => line.split(/\s{2,}/));
                        if (rows.some((columns) => columns.length < 4)) return null;
                        return rows.some((columns) => columns.length === 4 && columns[3].toLowerCase() === "cfw-tap");
                    },
                    () => null
                );
            const lookup = query()
                .then(async (installed) => {
                    if (installed !== false) return installed;
                    // PnP can omit an existing adapter for one enumeration.
                    // Confirm removal before publishing a negative observation.
                    await this.sleep(150);
                    if (revision !== this.#tapRevision) return null;
                    return query();
                })
                .then((installed) => (revision === this.#tapRevision ? installed : null))
                .finally(() => {
                    if (this.#tapLookup === lookup) this.#tapLookup = null;
                });
            this.#tapLookup = lookup;
        }
        return this.#tapLookup;
    }
    invalidateTap() {
        this.#tapRevision++;
        this.#tapLookup = null;
    }
    renewDhcp() {
        let attempts = 0;
        const timer = this.schedule(async () => {
            try {
                if (this.getPort && (await this.getPort({ port: 7777, host: "127.0.0.1" })) !== 7777)
                    this.childProcess.execFile("ipconfig", ["/renew"], { windowsHide: true }, () => {
                        /* Background DHCP renewal must not alter the completed profile apply result. */
                    });
            } catch (_error) {
                // DHCP probing is best effort; failure must not reject a completed profile apply.
            } finally {
                if (++attempts === 5) this.cancel(timer);
            }
        }, 2000);
        return () => this.cancel(timer);
    }
}

/** @param {NetworkEffectsDependencies} dependencies */
function createProfileNetworkEffects(dependencies) {
    return new ProfileNetworkEffects(dependencies);
}

module.exports = { ProfileNetworkEffects, createProfileNetworkEffects };
