// @ts-check
"use strict";

/** @typedef {{raw?:unknown,type?:string,payload?:string,proxy?:string,params?:string}} RuleFields */

const { ruleTypes } = require("../../../shared/core/clash-core/core-capabilities");
const regexTypes = new Set(["DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX"]);
const logicTypes = new Set(["AND", "OR", "NOT", "SUB-RULE"]);
const allTypes = ruleTypes("mihomo", "linux");

/** Preserves the source representation of rules the editor cannot fully express. */
class RuleCodec {
    /** @param {string} text */
    #split(text) {
        const first = text.indexOf(",");
        const type = text.slice(0, first).trim().toUpperCase();
        // Mihomo reads the final field of regex and logical rules as the
        // target. Counting parentheses would misread literals inside regex
        // character classes or escaped characters in a nested expression.
        if (regexTypes.has(type) || logicTypes.has(type)) {
            const last = text.lastIndexOf(",");
            const payload = text.slice(first + 1, last);
            if (last > first && (regexTypes.has(type) || payload.trimEnd().endsWith(")")))
                return [text.slice(0, first), payload, text.slice(last + 1)];
        }
        if (!logicTypes.has(type)) return text.split(",");
        // Preserve older inputs that also stored trailing parameters.
        const fields = [];
        let depth = 0,
            start = 0;
        for (let index = 0; index < text.length; index++) {
            if (text[index] === "\\") {
                index++;
                continue;
            }
            if (text[index] === "(") depth++;
            else if (text[index] === ")") depth--;
            else if (text[index] === "," && depth === 0) {
                fields.push(text.slice(start, index));
                start = index + 1;
            }
        }
        fields.push(text.slice(start));
        return fields;
    }
    /** @param {unknown} raw */
    parse(raw) {
        const fields = typeof raw === "string" ? this.#split(raw) : [];
        const type = fields[0]?.trim().toUpperCase() || "";
        const short = ["MATCH", "FINAL"].includes(type);
        return {
            raw,
            type,
            payload: short ? "" : fields[1]?.trim() || "",
            proxy: fields[short ? 1 : 2]?.trim() || "",
            params: fields.length > (short ? 2 : 3) ? `,${fields.slice(short ? 2 : 3).join(",")}` : ""
        };
    }
    /** @param {RuleFields} rule */
    serialize(rule) {
        if (Object.prototype.hasOwnProperty.call(rule, "raw")) return rule.raw;
        return [rule.type, ...(rule.payload ? [rule.payload] : []), rule.proxy].join(",") + (rule.params || "");
    }
    /** @param {unknown} rule @param {string} from @param {string} to */
    renameTarget(rule, from, to) {
        if (typeof rule !== "string" || from === to) return rule;
        const fields = this.#split(rule);
        // SUB-RULE targets a separate rule namespace.
        const type = fields[0]?.trim().toUpperCase();
        if (type === "SUB-RULE") return rule;
        const index = ["MATCH", "FINAL"].includes(type) ? 1 : 2;
        if (fields[index]?.trim() !== from) return rule;
        fields[index] = fields[index].replace(
            /^(\s*).*?(\s*)$/,
            (_match, leading, trailing) => `${leading}${to}${trailing}`
        );
        return fields.join(",");
    }
}
const codec = new RuleCodec();

/** @param {string} params */
function sourceParam(params) {
    return params.split(",").some((token) => token.trim() === "src");
}

// Legacy accepts src without changing the match address. Only a CIDR
// has an equivalent source rule on that core (including IPv6).
/** @param {string} line */
function legacySourceRule(line) {
    if (!line.includes("src")) return line;
    const { type, payload, proxy, params } = codec.parse(line);
    if (!["IP-CIDR", "IP-CIDR6", "RULE-SET", "GEOIP"].includes(type) || !sourceParam(params)) return line;
    if (type === "GEOIP" || type === "RULE-SET") return null;
    const rest = params
        .split(",")
        .slice(1)
        .filter((token) => token.trim() !== "src");
    return ["SRC-IP-CIDR", payload, proxy, ...rest].join(",");
}

/** @param {string} text */
function clauses(text) {
    if (!text.startsWith("(") || !text.endsWith(")")) return [];
    const result = [];
    let depth = 0,
        start = 0;
    for (let index = 0; index < text.length; index++) {
        if (text[index] === "(") {
            if (depth++ === 0) start = index + 1;
        } else if (text[index] === ")") {
            if (--depth < 0) return [];
            if (depth === 0) result.push(text.slice(start, index).trim());
        } else if (depth === 0 && !/[,\s]/.test(text[index])) return [];
    }
    return depth === 0 ? result : [];
}

/** Mihomo unwraps a surrounding list for logic operators. A SUB-RULE
 * supplies the single condition directly. Validate nested operators too.
 * @param {string} type @param {string} value */
function conditionKinds(type, value) {
    if (!logicTypes.has(type)) return;
    /** @type {Set<string>} */
    const kinds = new Set();
    const pending = [{ type, value }];
    for (const expression of pending) {
        let items = clauses(expression.value);
        if (items.length === 1 && expression.type !== "SUB-RULE") items = clauses(items[0]);
        if (!items.length || (["NOT", "SUB-RULE"].includes(expression.type) && items.length !== 1)) return;
        for (const item of items) {
            const comma = item.indexOf(",");
            const kind = item.slice(0, comma).trim().toUpperCase();
            const payload = item.slice(comma + 1).trim();
            if (comma < 1 || !kind || ["MATCH", "SUB-RULE"].includes(kind) || !payload) return;
            kinds.add(kind);
            if (logicTypes.has(kind)) pending.push({ type: kind, value: payload });
        }
    }
    return kinds;
}

/** @param {string} type @param {string} value @param {string[]} [allowed] */
function validLogic(type, value, allowed = allTypes) {
    const kinds = conditionKinds(type, value);
    return !!kinds && [...kinds].every((kind) => allowed.includes(kind));
}

/** @param {string} type @param {string} current @param {string} kind @param {string} value */
function addCondition(type, current, kind, value) {
    if (!kind || !value.trim() || /[\r\n]/.test(value) || (value.includes(",") && !regexTypes.has(kind)))
        return current;
    const clause = `(${kind},${value.trim()})`;
    if (!validLogic("SUB-RULE", clause)) return current;
    if (type === "SUB-RULE") return clause;
    if (type === "NOT" || !current) return `(${clause})`;
    if (!current.startsWith("((") || !current.endsWith("))")) {
        const combined = current + "," + clause;
        return validLogic(type, combined) ? combined : current;
    }
    return `${current.slice(0, -1)},${clause})`;
}

/** @param {RuleFields[]} main @param {Record<string,RuleFields[]>} branches */
function validRuleBranches(main, branches) {
    const complete = new Set();
    const visiting = new Set();
    /** @param {RuleFields[]} items @returns {boolean} */
    function valid(items) {
        for (const item of items) {
            if (item.type !== "SUB-RULE") continue;
            const name = item.proxy;
            if (!name || !Object.hasOwn(branches, name) || visiting.has(name)) return false;
            if (complete.has(name)) continue;
            visiting.add(name);
            if (!valid(branches[name])) return false;
            visiting.delete(name);
            complete.add(name);
        }
        return true;
    }
    return valid(main) && Object.values(branches).every(valid);
}

/** @param {import("./profile-policy-types").ProfileConfig} config */
function referencedBranches(config) {
    const branches = config["sub-rules"] || {};
    const targets = (config.listeners || []).map(({ rule }) => rule);
    /** @param {import("./profile-policy-types").ProfileObject} node */
    function includeRematch(node) {
        if (node?.type === "rematch") targets.push(node["target-sub-rule"]);
    }
    config.proxies?.forEach(includeRematch);
    for (const provider of Object.values(config["proxy-providers"] || {}))
        if (Array.isArray(provider?.payload)) provider.payload.forEach(includeRematch);
    return targets.filter((target) => typeof target === "string" && Object.hasOwn(branches, target)).map(String);
}

/** Merge only the edited rule sections into a fresh profile. A current
 * subscription may already contain new rules or newly referenced branches.
 * @param {import("./profile-policy-types").ProfileConfig} config
 * @param {{rules:string[], branches:Record<string,string[]>}} original
 * @param {{rules:string[], branches:Record<string,string[]>}} edited */
function mergeEditedRules(config, original, edited) {
    const changedMain = JSON.stringify(edited.rules) !== JSON.stringify(original.rules);
    const changedBranches = JSON.stringify(edited.branches) !== JSON.stringify(original.branches);
    if (!changedMain && !changedBranches) return;
    if (changedMain && JSON.stringify(config.rules || []) !== JSON.stringify(original.rules))
        throw Error("Routing rules changed during editing");
    if (
        changedBranches &&
        (JSON.stringify(config["sub-rules"] || {}) !== JSON.stringify(original.branches) ||
            referencedBranches(config).some((name) => !Object.hasOwn(edited.branches, name)))
    )
        throw Error("Sub-rules changed during editing");
    const rules = changedMain ? edited.rules : config.rules || [];
    const branches = changedBranches ? edited.branches : config["sub-rules"] || {};
    if (
        !validRuleBranches(
            rules.map((rule) => codec.parse(rule)),
            Object.fromEntries(
                Object.entries(branches).map(([name, values]) => [name, values.map((rule) => codec.parse(rule))])
            )
        )
    )
        throw Error("Invalid sub-rule references");
    if (changedMain) config.rules = rules;
    if (changedBranches) {
        if (Object.keys(branches).length) config["sub-rules"] = branches;
        else delete config["sub-rules"];
    }
}

/** @param {string} type */
function ruleExample(type) {
    const examples = new Map([
        ["AND", "((NETWORK,TCP),(DST-PORT,443))"],
        ["OR", "((DST-PORT,80),(DST-PORT,443))"],
        ["NOT", "((NETWORK,UDP))"],
        ["SUB-RULE", "(NETWORK,TCP)"],
        ["NETWORK", "TCP"],
        ["IN-TYPE", "HTTP"],
        ["IP-CIDR6", "::1/128"],
        ["DOMAIN-WILDCARD", "*.example.org"],
        ["DOMAIN-REGEX", "^www[.]example[.]org$"],
        ["DSCP", "1"],
        ["UID", "1000"],
        ["RULE-SET", "local"],
        ["GEOSITE", "cn"],
        ["SCRIPT", "shortcut"]
    ]);
    if (examples.has(type)) return examples.get(type);
    if (type.endsWith("-PORT")) return "443";
    if (type.endsWith("GEOIP")) return "CN";
    if (type.endsWith("-ASN")) return "13335";
    if (type.includes("IP-CIDR") || type.includes("IP-SUFFIX")) return "10.0.0.0/8";
    if (type.startsWith("PROCESS-")) return type.includes("PATH") ? "C:/app.exe" : "app.exe";
    return "example.org";
}
module.exports = {
    sourceParam,
    legacySourceRule,
    addCondition,
    validLogic,
    conditionKinds,
    validRuleBranches,
    referencedBranches,
    mergeEditedRules,
    ruleExample,
    RuleCodec,
    parseRule: codec.parse.bind(codec),
    serializeRule: codec.serialize.bind(codec),
    renameRuleTarget: codec.renameTarget.bind(codec)
};
