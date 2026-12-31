// @ts-check
"use strict";

const { parseProfileYaml } = require("../../../../shared/core/clash-core/profile-yaml");

/** @typedef {import("./profile-parser-types").DocumentObject} DocumentObject */
/** @typedef {import("./profile-parser-types").NamedItem} NamedItem */
/** @typedef {import("./profile-parser-types").ProfileDocument} ProfileDocument */
/** @typedef {import("./profile-parser-types").CollectionTools} CollectionTools */
/** @typedef {import("./profile-parser-types").DocumentTools} DocumentTools */

const SET = Symbol("set");
const INSERT = Symbol("insert");
const DELETE = Symbol("delete");

class ProfileDocumentPolicy {
    /** @param {string} command */
    parseCommand(command) {
        const path = [];
        let operation = SET;
        let value = "";
        let quoted = false;
        let segment = "";
        for (let index = 0; index < command.length; index++) {
            const character = command[index];
            if (character === "-" && index === command.length - 1) {
                operation = DELETE;
                path.push(segment);
                break;
            }
            if (character === "(") quoted = true;
            else if (character === ")") quoted = false;
            else if (quoted) segment += character;
            else if (character === ".") {
                path.push(segment);
                segment = "";
            } else if (character === "+" || character === "=") {
                if (character === "+") operation = INSERT;
                path.push(segment);
                value = command.slice(index + 1);
                break;
            } else segment += character;
        }
        return { path, operation, value };
    }

    /** @param {unknown} value @param {NamedItem[]} proxies @param {NamedItem[]} groups @param {CollectionTools["shuffle"]} shuffle */
    #generatedNames(value, proxies, groups, shuffle) {
        const match = /^\[\](shuffledProxyNames|proxyNames|groupNames)\|?(.+)?$/.exec(String(value));
        if (!match) return null;
        const source =
            match[1] === "groupNames" ? groups : match[1] === "shuffledProxyNames" ? shuffle(proxies) : proxies;
        const filter = match[2] || "";
        return source.map((item) => item.name).filter((name) => new RegExp(filter).test(name));
    }

    /** @param {ProfileDocument} config @param {string} command @param {CollectionTools} tools */
    applyCommand(config, command, { reduce, shuffle }) {
        const { path, operation, value } = this.parseCommand(command);
        const proxies = config.proxies || [];
        const groups = config["proxy-groups"] || [];
        const parentPath = path.slice(0, -1);
        const key = path[path.length - 1];
        /** @type {unknown} */
        let parsedValue = value;
        try {
            parsedValue = JSON.parse(value);
        } catch (_error) {
            /* A non-JSON parser replacement is intentionally treated as a literal string. */
        }
        const parent = reduce(
            parentPath,
            (current, part, index) => {
                const existing = Reflect.get(current, part);
                if (existing !== undefined) return /** @type {DocumentObject} */ (existing);
                if (Array.isArray(current)) {
                    const named = current.find((item) => item.name === part);
                    if (named) return named;
                }
                const next = path.length > index + 1 && parseInt(path[index + 1]) >= 0 ? [] : {};
                Reflect.set(current, part, next);
                return /** @type {DocumentObject} */ (next);
            },
            /** @type {DocumentObject} */ (config)
        );
        const names = this.#generatedNames(parsedValue, proxies, groups, shuffle);
        if (operation === SET) {
            if (names) parent[key] = names;
            else {
                const existingType = typeof parent[key];
                parent[key] =
                    existingType === "number"
                        ? Number(parsedValue)
                        : existingType === "boolean"
                          ? typeof parsedValue === "boolean"
                              ? parsedValue
                              : parsedValue === "true"
                          : parsedValue;
            }
        } else if (operation === INSERT) {
            if (Array.isArray(parent)) parent.splice(Number(key), 0, ...(names || [parsedValue]));
            else parent[key] = names || parsedValue;
        } else if (Array.isArray(parent)) {
            const index =
                parseInt(key) > -1 && Number.isFinite(Number(key))
                    ? Math.trunc(Number(key))
                    : parent.findIndex((item) => item?.name === key);
            if (index >= 0) parent.splice(index, 1);
        } else delete parent[key];
    }

    /** @param {string} value */
    parseSubscriptionInfo(value) {
        /** @type {Record<string,number>} */
        const result = {};
        for (const key of ["upload", "download", "total", "expire"]) {
            const match = new RegExp(`${key}=(.+?)(;|$)`).exec(value || "");
            if (match) result[key] = parseInt(match[1].trim());
        }
        return result;
    }

    /** @param {string} value */
    parseHeaderString(value) {
        try {
            return value.split("\n").reduce(
                /** @param {Record<string,string>} headers */ (headers, line) => {
                    if (!line.trim()) return headers;
                    const separator = line.indexOf(":");
                    if (separator < 1) throw new Error("Invalid header");
                    headers[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
                    return headers;
                },
                {}
            );
        } catch (_error) {
            return {};
        }
    }

    /** @param {string} source @param {Record<string,unknown>} mixin @param {DocumentTools} tools */
    mergeProfileYaml(source, mixin, { yaml, cloneDeep, reduce, shuffle }) {
        const {
            "append-rules": appendRules = [],
            "prepend-rules": prependRules = [],
            "append-proxies": appendProxies = [],
            "prepend-proxies": prependProxies = [],
            "append-proxy-groups": appendGroups = [],
            "prepend-proxy-groups": prependGroups = [],
            "mix-proxy-providers": proxyProviders = {},
            "mix-rule-providers": ruleProviders = {},
            "mix-object": mixedObject = {},
            commands = [],
            "key-orders": keyOrders = []
        } = /** @type {import("./profile-parser-types").ProfileMixin} */ (mixin);
        const original = parseProfileYaml(yaml, source);
        const result = cloneDeep(original);
        if (prependRules || appendRules) result.rules = prependRules.concat(original.rules || []).concat(appendRules);
        if (prependProxies || appendProxies)
            result.proxies = prependProxies.concat(original.proxies || []).concat(appendProxies);
        if (prependGroups || appendGroups) {
            result["proxy-groups"] = prependGroups.concat(original["proxy-groups"] || []).concat(appendGroups);
        }
        if (proxyProviders) result["proxy-providers"] = { ...(original["proxy-providers"] || {}), ...proxyProviders };
        if (ruleProviders) result["rule-providers"] = { ...(original["rule-providers"] || {}), ...ruleProviders };
        for (const command of commands) this.applyCommand(result, command, { reduce, shuffle });
        /** @type {import("yaml").ToStringOptions & import("yaml").CreateNodeOptions & {sortMapEntries?:(left:import("yaml").Pair,right:import("yaml").Pair)=>number}} */
        const options = {};
        if (keyOrders.length)
            options.sortMapEntries = (left, right) => {
                const leftIndex = keyOrders.indexOf(String(left.key));
                const rightIndex = keyOrders.indexOf(String(right.key));
                return (leftIndex === -1 ? Infinity : leftIndex) - (rightIndex === -1 ? Infinity : rightIndex);
            };
        return yaml.stringify({ ...result, ...mixedObject }, options);
    }
}

const policy = new ProfileDocumentPolicy();

module.exports = {
    ProfileDocumentPolicy,
    parseCommand: policy.parseCommand.bind(policy),
    applyCommand: policy.applyCommand.bind(policy),
    mergeProfileYaml: policy.mergeProfileYaml.bind(policy),
    parseHeaderString: policy.parseHeaderString.bind(policy),
    parseSubscriptionInfo: policy.parseSubscriptionInfo.bind(policy)
};
