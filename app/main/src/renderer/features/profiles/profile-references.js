// @ts-check
"use strict";

/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {import("./profile-policy-types").ProfileObject} ProfileObject */
/** @typedef {import("./profile-policy-types").Reference} Reference */

const { parseRule, renameRuleTarget } = require("./rule-syntax");
const { hasDynamicMembers } = require("./profile-config-reader");
const { dnsReferences, validResolverName } = require("./dns-references");
const {
    builtinProxyTargets,
    builtinGroupMembers,
    isMihomo
} = require("../../../shared/core/clash-core/core-capabilities");

/** @param {Reference} reference */
function isEmptyFallback(reference) {
    return reference.path.startsWith("proxy-groups[") && reference.path.endsWith(".empty-fallback");
}

/** @param {Reference[]} affected */
function referenceNameFilter(affected) {
    const comma = affected.some((item) => item.syntax === "comma");
    const dns = affected.some((item) => item.syntax === "dns");
    const overlay = affected.some((item) => item.resolver);
    return (/** @type {string} */ name) =>
        (!comma || (name === name.trim() && !/[,\r\n]/.test(name))) &&
        (!dns || (name !== "RULES" && !/[&=\r\n]/.test(name))) &&
        (!overlay || validResolverName(name));
}

class ProfileReferences {
    /** @param {ProfileConfig} config @param {string} [coreType] @param {boolean} [groupMember] */
    proxyNames(config, coreType, groupMember = false) {
        return [
            ...new Set([
                ...(groupMember ? builtinGroupMembers(coreType) : builtinProxyTargets(coreType)),
                ...(config.proxies || []).map((item) => item.name),
                ...(config["proxy-groups"] || []).map((item) => item.name)
            ])
        ].filter((name) => typeof name === "string" && name);
    }

    /** @param {ProfileConfig} config @param {Reference[]} affected @param {string} [coreType] */
    replacementTargets(config, affected, coreType) {
        const resolvers = affected.filter((item) => item.resolver);
        if (resolvers.length) {
            return (config.proxies || [])
                .filter((node) => resolvers.every((item) => item.resolver === node.type))
                .map((node) => node.name)
                .filter(referenceNameFilter(affected));
        }
        const staticOnly = isMihomo(coreType) && affected.some(isEmptyFallback);
        const names = this.proxyNames(
            staticOnly ? { proxies: config.proxies } : config,
            coreType,
            affected.some((item) => item.path.startsWith("proxy-groups["))
        );
        return names.filter(referenceNameFilter(affected));
    }

    /** @param {ProfileConfig} config @returns {Reference[]} */
    references(config) {
        /** @type {Reference[]} */
        const found = [];
        /** @param {ProfileObject | undefined} object @param {string} key @param {string} path */
        const field = (object, key, path) => {
            const target = object?.[key];
            if (object && typeof target === "string" && target)
                found.push({
                    target,
                    path,
                    set: (value) => {
                        object[key] = value;
                    },
                    remove: () => {
                        delete object[key];
                    }
                });
        };
        /** @param {string[] | undefined} items @param {string} prefix */
        const rules = (items, prefix) =>
            (items || []).forEach((rule, index) => {
                if (typeof rule !== "string") return;
                const { type, proxy: target } = parseRule(rule);
                if (type === "SUB-RULE") return;
                if (target)
                    found.push({
                        target,
                        path: `${prefix}[${index + 1}]`,
                        syntax: "comma",
                        set: (value) => {
                            const renamed = renameRuleTarget(rule, target, value);
                            if (items && typeof renamed === "string") items[index] = renamed;
                        },
                        remove: () => {
                            if (items && items[index] === rule) items.splice(index, 1);
                        }
                    });
            });
        rules(config.rules, "rules");
        for (const [name, items] of Object.entries(config["sub-rules"] || {})) rules(items, `sub-rules.${name}`);
        for (const [index, group] of (config["proxy-groups"] || []).entries()) {
            field(group, "empty-fallback", `proxy-groups[${index + 1}].empty-fallback`);
            const members = group.proxies || [];
            members.forEach((target, member) => {
                if (typeof target === "string" && target)
                    found.push({
                        target,
                        path: `proxy-groups[${index + 1}].proxies[${member + 1}]`,
                        set: (value) => {
                            members[member] = value;
                        },
                        // YAML aliases can expose the same array more than once.
                        remove: () => {
                            if (members[member] === target) members.splice(member, 1);
                        }
                    });
            });
        }
        for (const [index, proxy] of (config.proxies || []).entries())
            field(proxy, "dialer-proxy", `proxies[${index + 1}].dialer-proxy`);
        for (const kind of ["proxy-providers", "rule-providers"]) {
            for (const [name, provider] of Object.entries(config[kind] || {})) {
                field(provider, "proxy", `${kind}.${name}.proxy`);
                if (kind === "proxy-providers") {
                    field(provider, "dialer-proxy", `${kind}.${name}.dialer-proxy`);
                    field(provider.override, "dialer-proxy", `${kind}.${name}.override.dialer-proxy`);
                    if (Array.isArray(provider.payload))
                        for (const [index, node] of provider.payload.entries())
                            if (node && typeof node === "object" && !Array.isArray(node))
                                field(node, "dialer-proxy", `${kind}.${name}.payload[${index + 1}].dialer-proxy`);
                }
            }
        }
        for (const kind of /** @type {const} */ (["listeners", "tunnels"])) {
            for (const [index, item] of (config[kind] || []).entries()) {
                const path = `${kind}[${index + 1}].proxy`;
                if (typeof item !== "string") {
                    field(item, "proxy", path);
                    continue;
                }
                // Shorthand is network,address,target[,proxy]. Keep the original spacing.
                const parts = item.split(",");
                const target = parts[3]?.trim();
                const tunnels = config.tunnels;
                if (target && tunnels)
                    found.push({
                        target,
                        path,
                        syntax: "comma",
                        set: (value) => {
                            tunnels[index] = parts.slice(0, 3).join(",") + "," + parts[3].replace(target, () => value);
                        },
                        remove: () => {
                            tunnels[index] = parts.slice(0, 3).join(",");
                        }
                    });
            }
        }
        return found.concat(dnsReferences(config.dns));
    }

    /** @param {ProfileConfig} config @param {string} from @param {string} to */
    replaceReferences(config, from, to) {
        if (from === to) return;
        const affectedGroups = (config["proxy-groups"] || []).filter(
            (group) => Array.isArray(group.proxies) && group.proxies.includes(from)
        );
        for (const reference of this.references(config)) if (reference.target === from) reference.set(to);
        // Replacing a member with an existing member should not duplicate it.
        for (const group of affectedGroups) group.proxies = [...new Set(group.proxies)];
    }

    /** @param {ProfileConfig} config @param {string} target */
    removeReferences(config, target) {
        const pending = [target],
            removedGroups = [];
        for (const name of pending) {
            const affected = (config["proxy-groups"] || []).filter((group) => group.proxies?.includes(name));
            // Remove array entries from the end so adjacent matching rules/members
            // keep their original indices until their own removal is processed.
            for (const reference of this.references(config)
                .filter((item) => item.target === name)
                .reverse())
                reference.remove();
            for (const group of affected) {
                if (group.proxies?.length || hasDynamicMembers(group)) continue;
                config["proxy-groups"]?.splice(config["proxy-groups"].indexOf(group), 1);
                removedGroups.push(group.name);
                pending.push(group.name);
            }
        }
        return removedGroups;
    }

    /** @param {ProfileConfig} config @param {string[]} [removedNames] @param {string} [coreType] */
    invalidReferences(config, removedNames = [], coreType) {
        const known = new Set(this.proxyNames(config, coreType));
        const members = new Set(this.proxyNames(config, coreType, true));
        // Empty fallback is resolved against static outbound adapters before
        // the group has any provider nodes. A group cannot be its fallback.
        const fallbacks = isMihomo(coreType)
            ? new Set(this.proxyNames({ proxies: config.proxies }, coreType, true))
            : null;
        const removed = new Set(removedNames);
        const adapters = new Map((config.proxies || []).map((node) => [node.name, node.type]));
        // Provider node names are resolved by the core at load time. Do not reject
        // their names simply because they are absent from this local document.
        const dynamic = Object.keys(config["proxy-providers"] || {}).length > 0;
        return this.references(config).filter((item) => {
            // Unknown DNS selectors can be network interfaces. Only flag a
            // dangling reference to a node this editor actually removed.
            if (item.syntax === "dns") return removed.has(item.target) && !known.has(item.target);
            if (item.resolver)
                return known.has(item.target)
                    ? adapters.get(item.target) !== item.resolver
                    : !dynamic || removed.has(item.target);
            if (isEmptyFallback(item)) return fallbacks !== null && !fallbacks.has(item.target);
            const group = item.path.startsWith("proxy-groups[");
            return (
                !(group ? members : known).has(item.target) &&
                (!dynamic || removed.has(item.target) || (group && item.target === "GLOBAL"))
            );
        });
    }

    /** @param {ProfileConfig} config */
    circularReferences(config) {
        /** @type {Map<string, string[]>} */
        const graph = new Map();
        for (const group of config["proxy-groups"] || []) graph.set(group.name, group.proxies || []);
        for (const proxy of config.proxies || [])
            graph.set(proxy.name, proxy["dialer-proxy"] ? [proxy["dialer-proxy"]] : []);
        /** @type {string[]} */
        const cycles = [];
        const complete = new Set(),
            active = new Set();
        /** @param {string} name @param {string[]} chain */
        function visit(name, chain) {
            if (active.has(name)) {
                cycles.push([...chain.slice(chain.indexOf(name)), name].join(" → "));
                return;
            }
            if (complete.has(name) || !graph.has(name)) return;
            active.add(name);
            for (const target of graph.get(name) || []) visit(target, [...chain, name]);
            active.delete(name);
            complete.add(name);
        }
        for (const name of graph.keys()) visit(name, []);
        return cycles;
    }
}

const policy = new ProfileReferences();

module.exports = {
    ProfileReferences,
    referenceNameFilter,
    proxyNames: policy.proxyNames.bind(policy),
    replacementTargets: policy.replacementTargets.bind(policy),
    references: policy.references.bind(policy),
    replaceReferences: policy.replaceReferences.bind(policy),
    removeReferences: policy.removeReferences.bind(policy),
    invalidReferences: policy.invalidReferences.bind(policy),
    circularReferences: policy.circularReferences.bind(policy)
};
