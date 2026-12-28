// @ts-check
"use strict";
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");
const { resolveTapMode } = require("../../../shared/core/network/legacy-tap-policy");

/** @typedef {import("../../../shared/core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate} Candidate */
/** @typedef {{profiles:ProfileList,profilesPath:string,clashApi:object,coreRunRevision?:number}} Owner */
/** @typedef {(directory:string,time:string)=>Promise<string>} ReadSource */
/** @typedef {import("./profile-application-types").RefreshView} View */

/** @param {View} view */
function profileInputs(view) {
    const { settings, confData } = view;
    return JSON.stringify([
        view.controllerPort,
        settings.proxyCore,
        settings.ssidStrategyText,
        view.tunSettings,
        view.isMixinEnable,
        view.isMixinEnable && settings.mixinType,
        view.isMixinEnable && settings.mixinText,
        resolveTapMode(settings),
        settings.tapAllowMulticast,
        confData?.ipv6,
        confData?.["log-level"]
    ]);
}

// A position can move when another download or reorder finishes. Keep the
// actual input private to this request, never in Vue state or operation results.
class ProfileTarget {
    #api;
    #revision;
    #url;
    /** @type {string|undefined} */
    #source;
    /** @param {Owner} view @param {Candidate} [candidate] */
    constructor(view, candidate) {
        const list = view.profiles;
        this.directory = candidate?.directory ?? view.profilesPath;
        this.#api = view.clashApi;
        this.#revision = view.coreRunRevision;
        const index = candidate ? list.files.findIndex((item) => item.time === candidate.time) : list.index;
        const entry = list.files[index];
        this.time = candidate?.time ?? entry?.time;
        this.#url = candidate ? candidate.url : entry?.url;
        /** @type {ProfileList["files"]} */
        const files = [];
        if (entry) {
            const selected = entry.selected;
            files.push({
                ...entry,
                ...(Array.isArray(selected)
                    ? { selected: selected.map((item) => (item && typeof item === "object" ? { ...item } : item)) }
                    : {})
            });
        }
        this.profiles = { index: entry ? 0 : index, files };
    }
    /** @param {Owner} view */
    sameSession(view) {
        return (
            view.profilesPath === this.directory &&
            view.clashApi === this.#api &&
            view.coreRunRevision === this.#revision
        );
    }
    /** @param {Owner} view */
    matches(view, checkPreferences = false) {
        if (!this.sameSession(view)) return false;
        if (!this.time) return view.profiles.index === this.profiles.index;
        const entry = view.profiles.files.find((item) => item.time === this.time);
        return this.#matchesEntry(entry, checkPreferences);
    }
    /** @param {ProfileList} list */
    matchesStartup(list) {
        const entry = list.files[list.index];
        return !!this.time && entry?.time === this.time && this.#matchesEntry(entry, true);
    }
    /** @param {ProfileList["files"][number]|undefined} entry @param {boolean} checkPreferences */
    #matchesEntry(entry, checkPreferences) {
        const source = this.profiles.files[0];
        // Editing a local entry serializes its previously absent URL as "".
        if (!entry || (entry.url ?? "") !== (this.#url ?? "") || (source?.headers ?? "") !== (entry.headers ?? ""))
            return false;
        if (!checkPreferences) return true;
        return (
            !!source &&
            source.mode === entry.mode &&
            source.name === entry.name &&
            JSON.stringify(source.selected) === JSON.stringify(entry.selected)
        );
    }
    /** @param {ReadSource} read */
    async read(read) {
        this.#source = await read(this.directory, this.time);
        return this.#source;
    }
    get hasSource() {
        return this.#source !== undefined;
    }
    /** @param {string} text */
    matchesText(text) {
        return this.#source === text;
    }
    digest() {
        if (this.#source === undefined) throw Error("Profile not read");
        return profileSourceDigest(this.#source);
    }
    /** @param {ProfileTarget} other */
    sameSource(other) {
        return this.time === other.time && this.#source !== undefined && this.#source === other.#source;
    }
    /** @param {Owner} view @param {ReadSource} read */
    async unchanged(view, read) {
        if (!this.matches(view) || !this.hasSource) return false;
        try {
            return this.matchesText(await read(this.directory, this.time)) && this.matches(view);
        } catch {
            return false;
        }
    }

    // The recovery button applies the saved entry. Never use its index to
    // switch away from a different running profile or repeat a user script.
    /** @param {View} view
     * @param {import("./profile-application-types").SavedProfileRetry} retry
     * @param {ReadSource} read */
    savedRetry(view, retry, read) {
        const scripted = view.isMixinEnable && Number(view.settings.mixinType) === 1;
        const code = scripted ? view.settings.mixinCode : undefined;
        const initial = profileInputs(view);
        const tun = view.isTunEnable;
        const current = () =>
            retry.current() &&
            !view.isAppSuspend &&
            !view.profileSelectionUnconfirmed &&
            this.sameSession(view) &&
            this.matchesStartup(view.profiles) &&
            (!scripted || code === view.settings.mixinCode) &&
            tun === view.isTunEnable &&
            initial === profileInputs(view);
        const verify = async () => {
            try {
                return (
                    current() &&
                    this.matchesStartup(await retry.load(this.directory)) &&
                    (!code || (await retry.verifyMixin(code))) &&
                    (await this.unchanged(view, read)) &&
                    current()
                );
            } catch {
                return false;
            }
        };
        return { current, verify, sleep: retry.sleep };
    }
}

module.exports = { ProfileTarget, profileInputs };
