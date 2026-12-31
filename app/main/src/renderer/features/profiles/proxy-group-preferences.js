// @ts-check
"use strict";

const { hasDynamicMembers } = require("./profile-config-reader");
const { hasPinState, selectableMember } = require("../../../shared/core/clash-core/core-capabilities");

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {{getProxies: () => Promise<{status?:number,data: {proxies?: ProxyTable}}>}} SelectionApi */
/** @typedef {{name:string,now:string,fixed?:boolean}} Choice */
/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileActivation} ProfileActivation */
/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {Record<string,{name?:string,type?:string,all?:string[],now?:string,fixed?:string}>} ProxyTable */

// Match an explicitly configured node to its core API type. Keep unknown
// adapters out of this list rather than guessing from capitalization.
const ordinaryNodes = new Map([
    ["ss", "Shadowsocks"],
    ["ssr", "ShadowsocksR"],
    ["gost-relay", "GostRelay"]
]);
for (const type of [
    "Socks5",
    "Http",
    "Vmess",
    "Vless",
    "Trojan",
    "Snell",
    "Hysteria",
    "Hysteria2",
    "WireGuard",
    "Tuic",
    "ShadowQuic",
    "Direct",
    "Dns",
    "Reject",
    "Rematch",
    "Ssh",
    "Mieru",
    "AnyTLS",
    "Sudoku",
    "Masque",
    "TrustTunnel",
    "OpenVPN",
    "Tailscale",
    "ZeroTier",
    "EasyTier"
])
    ordinaryNodes.set(type.toLowerCase(), type);
const automaticGroups = new Map([
    ["url-test", "URLTest"],
    ["fallback", "Fallback"],
    ["load-balance", "LoadBalance"],
    ["relay", "Relay"]
]);

/** @param {import("./profile-policy-types").ProxyGroup | undefined} group
 * @param {unknown} table */
function matchingPinMembers(group, table) {
    if (!group) return;
    const live = /** @type {ProxyTable | undefined} */ (table)?.[group.name];
    if (!live || live.name !== group.name || live.type !== automaticGroups.get(group.type || "") || !hasPinState(live))
        return;
    if (Array.isArray(live.all) && live.all.every((item) => typeof item === "string" && item)) return live.all;
}

/**
 * Only ask Core for evidence when the applied configuration itself rules out a saved choice.
 * A provider can add nodes later, so its current list cannot prove removal.
 * @param {ProfileConfig} config
 * @param {import("./profile-policy-types").ProxyGroup | undefined} group
 * @param {string} name
 * @param {string} now
 * @returns {((table:ProxyTable)=>boolean) | undefined}
 */
function obsoleteChoiceCheck(config, group, name, now) {
    if (!group && name !== "GLOBAL") {
        // An old group name can now belong to an ordinary node. Never rely
        // on the name alone or on an unfamiliar response type.
        const nodes = Array.isArray(config.proxies) ? config.proxies.filter((node) => node?.name === name) : [];
        const plain = nodes.length === 1 ? ordinaryNodes.get(nodes[0].type || "") : undefined;
        return (table) =>
            !Object.hasOwn(table, name) ||
            (!!plain &&
                (table[name].type === plain || (plain === "WireGuard" && table[name].type === "Wireguard")) &&
                table[name].all === undefined &&
                table[name].now === undefined);
    }
    if (group && group.type !== "select") {
        const type = automaticGroups.get(group.type || "");
        return type ? (table) => table[name]?.type === type : undefined;
    }
    const members = group?.proxies;
    if (group) {
        if (
            hasDynamicMembers(group) ||
            !Array.isArray(members) ||
            !members.length ||
            !members.every((item) => typeof item === "string" && item) ||
            members.includes(now)
        )
            return;
    } else {
        // The implicit GLOBAL group also contains built-ins and other groups.
        const nodes = config.proxies ?? [];
        if (
            now === "DIRECT" ||
            now === "REJECT" ||
            (config["proxy-providers"] && Object.keys(config["proxy-providers"]).length) ||
            config["proxy-groups"]?.some((item) => item.name === now) ||
            !Array.isArray(nodes) ||
            nodes.some((item) => !item?.name || item.name === now)
        )
            return;
    }
    return (table) => {
        const live = table[name];
        const all = live?.all;
        if (live?.type !== "Selector" || !Array.isArray(all) || !live.now) return false;
        const available = new Set(all);
        return (
            all.every((item) => typeof item === "string" && item) &&
            available.has(live.now) &&
            !available.has(now) &&
            (members ? members.every((item) => available.has(item)) : !Object.hasOwn(table, now))
        );
    };
}

/** Build the same checks for initial restoration and a subsequent read-only review.
 * @param {ProfileConfig} config @param {Choice[]} choices
 * @returns {((snapshot: {status?:number, data:Record<string,unknown>})=>Choice[])|undefined} */
function buildChoiceReview(config, choices) {
    const groups = config["proxy-groups"] ?? [];
    if (!Array.isArray(groups) || !groups.every((group) => typeof group?.name === "string" && group.name)) return;
    const declared = new Map(groups.map((group) => [group.name, group]));
    if (declared.size !== groups.length) return;
    const checks = choices.map(({ name, now, fixed }) => {
        const group = declared.get(name);
        if (!fixed) return obsoleteChoiceCheck(config, group, name, now);
        return (/** @type {ProxyTable} */ table) => {
            const live = table[name];
            const members = matchingPinMembers(group, table);
            if (!group || !members || !live.now || !members.includes(live.now)) return false;
            return (
                !hasDynamicMembers(group) &&
                Array.isArray(group.proxies) &&
                group.proxies.length > 0 &&
                !group.proxies.includes(now) &&
                group.proxies.every((item) => members.includes(item)) &&
                !members.includes(now)
            );
        };
    });
    if (!checks.some(Boolean)) return;
    return ({ status, data }) => {
        const table = /** @type {ProxyTable} */ (data?.proxies);
        if (
            status !== 200 ||
            (!declared.has("GLOBAL") && table?.GLOBAL?.type !== "Selector") ||
            !table ||
            Array.isArray(table) ||
            ![...declared.keys()].every((name) => Object.hasOwn(table, name)) ||
            !Object.entries(table).every(([name, proxy]) => proxy?.name === name && typeof proxy.type === "string")
        )
            return choices;
        return choices.filter((_choice, index) => !checks[index]?.(table));
    };
}

/** @param {Awaited<ReturnType<SelectionApi["getProxies"]>>} response @param {string} name @param {string} now */
function confirmsChoice(response, name, now) {
    const live = response.data?.proxies?.[name];
    if (response.status !== 200 || live?.name !== name || !Array.isArray(live.all)) return false;
    // The currently fastest node is not evidence of a manual pin. An empty
    // fixed field confirms a release even if the same node is still fastest.
    if (hasPinState(live)) return live.fixed === now && (now === "" || live.all.includes(now));
    return live.type === "Selector" && !!now && live.now === now && live.all.includes(now);
}

/** @param {unknown} selected @returns {Choice[]} */
function savedProxyChoices(selected) {
    if (!Array.isArray(selected)) return [];
    return selected
        .filter(
            (item) =>
                item &&
                typeof item.name === "string" &&
                typeof item.now === "string" &&
                selectableMember(item.name, item.now)
        )
        .map(({ name, now, fixed }) => ({ name, now, ...(fixed === true ? { fixed: true } : {}) }));
}

/** @param {unknown} selected @param {ReadonlyMap<string,string>|undefined} changes */
function unsavedProxyGroups(selected, changes) {
    if (!changes?.size) return [];
    const saved = new Map(savedProxyChoices(selected).map(({ name, now }) => [name, now]));
    return [...changes]
        .filter(([name, now]) => (now === "" ? saved.has(name) : saved.get(name) !== now))
        .map(([name]) => name);
}

/** Only settle outstanding groups on their owner's verified read, never based on translated text.
 * @param {ProfileActivation|null|undefined} status @param {Awaited<ReturnType<SelectionApi["getProxies"]>>} response
 * @param {Map<string,string>} [changes] @param {ProfileConfig} [config] */
function confirmProxyChoices(status, response, changes, config) {
    if (!status?.unrestored?.length) return;
    const review = config && buildChoiceReview(config, status.unrestored);
    const pending = (review ? review(response) : status.unrestored).filter(({ name, now, fixed }) => {
        if (changes?.has(name)) return !confirmsChoice(response, name, changes.get(name) ?? now);
        const live = response.data?.proxies?.[name];
        if (!live || !!fixed !== hasPinState(live)) return true;
        if (
            fixed &&
            config &&
            !matchingPinMembers(
                config["proxy-groups"]?.find((group) => group.name === name),
                response.data.proxies
            )
        )
            return true;
        return !confirmsChoice(response, name, now);
    });
    if (pending.length !== status.unrestored.length) status.unrestored = pending;
}

class ProxyGroupPreferences {
    /** @type {WeakMap<object, {time: string,current?:()=>boolean,changes:Map<string,string>}>} */
    #latestRequests = new WeakMap();
    /** @param {object} api @param {(changes:ReadonlyMap<string,string>)=>void} [capture] */
    pendingTimeFor(api, capture) {
        const request = this.#latestRequests.get(api);
        if (!request?.current?.()) return;
        capture?.(request.changes);
        return request.time;
    }
    /** @param {{getProfiles: () => ProfileList, clashApi: SelectionApi, current?:()=>boolean, choice?:Choice, activation?:()=>ProfileActivation|null|undefined, saveSelected: (selected: {name?:string,now?:string}[]) => Promise<unknown>}} dependencies */
    async saveProxyGroupSelection({ getProfiles, clashApi, saveSelected, current, choice, activation }) {
        const profiles = getProfiles();
        const profile = profiles.files && profiles.files[profiles.index];
        if (!(profiles.index >= 0) || !profile) return;
        // The newer read takes over earlier confirmed clicks in this same application.
        const prior = this.#latestRequests.get(clashApi);
        const changes = new Map(prior?.time === profile.time && prior.current?.() ? prior.changes : undefined);
        if (choice) changes.set(choice.name, choice.now);
        const request = { time: profile.time, current, changes };
        // The API is stable across calls; getProfiles is a fresh closure each time.
        this.#latestRequests.set(clashApi, request);
        try {
            const response = await clashApi.getProxies();
            if (this.#latestRequests.get(clashApi) !== request) return;
            // Dragging a card changes its index. Home verifies the directory,
            // subscription and active core before we follow it to the new slot.
            const latest = getProfiles();
            const target = latest.files[latest.index];
            if (!target || target.time !== request.time) return;
            if (current ? !current() : latest.index !== profiles.index) return;
            const table = response.data.proxies || {};
            const existing = changes.size ? savedProxyChoices(target.selected) : [];
            const retained = new Map(existing.map((item) => [item.name, item]));
            /** @type {Map<string, Choice>} */
            const selected = new Map();
            for (const [name, group] of Object.entries(table)) {
                if (changes.size && !changes.has(name)) {
                    // Keep table order without importing defaults or another client's pins.
                    const saved = retained.get(name);
                    if (saved) selected.set(name, saved);
                    continue;
                }
                if (group.type === "Selector" && group.now && selectableMember(name, group.now))
                    selected.set(name, { name, now: group.now });
                if (
                    hasPinState(group) &&
                    group.fixed &&
                    selectableMember(name, group.fixed) &&
                    group.all?.includes(group.fixed)
                )
                    selected.set(name, { name, now: group.fixed, fixed: true });
            }
            if (changes.size) {
                for (const [name, now] of changes) if (!confirmsChoice(response, name, now)) return false;
                // Disk confirmation is separate. Home reports a failed save even when the live selection is correct.
                confirmProxyChoices(activation?.(), response, changes);
                // An unselected group's current value may just be Core's fallback after an update.
                for (const item of existing) if (!changes.has(item.name)) selected.set(item.name, item);
            }
            const saved = await saveSelected([...selected.values()]);
            if (this.#latestRequests.get(clashApi) !== request) return;
            const status = activation?.();
            if (saved !== false && status?.unsavedProxyGroups?.length && changes.size && current?.()) {
                // A readback confirms the running choice. Only a matching
                // preference published by this save can retire its warning.
                const list = getProfiles();
                const published = list.files[list.index];
                if (published?.time === request.time) {
                    const missing = unsavedProxyGroups(published.selected, changes);
                    status.unsavedProxyGroups = status.unsavedProxyGroups.filter(
                        (name) => !changes.has(name) || missing.includes(name)
                    );
                }
            }
            return saved !== false;
        } catch (_error) {
            if (this.#latestRequests.get(clashApi) === request) return false;
        } finally {
            if (this.#latestRequests.get(clashApi) === request) this.#latestRequests.delete(clashApi);
        }
    }
}

const persistence = new ProxyGroupPreferences();
module.exports = {
    ProxyGroupPreferences,
    buildChoiceReview,
    matchingPinMembers,
    confirmProxyChoices,
    savedProxyChoices,
    unsavedProxyGroups,
    saveProxyGroupSelection: persistence.saveProxyGroupSelection.bind(persistence),
    pendingProxySelectionTime: persistence.pendingTimeFor.bind(persistence)
};
