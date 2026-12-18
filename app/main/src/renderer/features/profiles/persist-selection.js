// @ts-check
"use strict";

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileEntry} ProfileEntry */
/** @typedef {{getProxies: () => Promise<{data: {proxies?: Record<string, {type?: string, name?: string, now?: string}>}}>}} SelectionApi */

class SelectionPersistence {
    #latestRequests = new WeakMap();
    /** @param {{getProfiles: () => ProfileList, clashApi: SelectionApi, changeProfile: (payload: {index: number, profile: ProfileEntry}) => Promise<unknown>}} dependencies */
    async persistSelection({ getProfiles, clashApi, changeProfile }) {
        const profiles = getProfiles();
        const profile = profiles.files && profiles.files[profiles.index];
        if (!(profiles.index >= 0) || !profile) return;
        const request = {};
        // The API is stable across calls; getProfiles is a fresh closure each time.
        this.#latestRequests.set(clashApi, request);
        try {
            const response = await clashApi.getProxies();
            if (this.#latestRequests.get(clashApi) !== request) return;
            const selected = Object.values(response.data.proxies || {})
                .filter((proxy) => proxy.type === "Selector")
                .map(({ name, now }) => ({ name, now }));
            // A profile may be deleted or switched while the controller request is in flight.
            const current = getProfiles();
            if (
                current.index !== profiles.index ||
                !current.files[current.index] ||
                current.files[current.index].time !== profile.time
            )
                return;
            await changeProfile({ index: current.index, profile: { ...current.files[current.index], selected } });
        } catch (_error) {
            // Selection persistence is best effort when a core is shutting down.
        }
    }
}

const persistence = new SelectionPersistence();
module.exports = { SelectionPersistence, persistSelection: persistence.persistSelection.bind(persistence) };
