// @ts-check
"use strict";

const { applyOptions, displayOption } = require("./profile-option-fields");
const { invalidLanField } = require("../../../shared/core/network/profile-lan-policy");

/** @typedef {import("./profile-policy-types").ProfileConfig} Profile */
/** @typedef {import("./profile-policy-types").ProfileObject} Mapping */
/** @typedef {typeof import("yaml")} Yaml */
/** @typedef {import("./profile-option-fields").OptionField & {choices?:string[],example?:string}} Field */
/** @typedef {"sniffer"|"geodata"|"lan"|"proxy-providers"|"rule-providers"|"listeners"} Section */
/** @typedef {{key:Section,collection:boolean,fields:Field[]}} Definition */

/** @param {string} name @param {Field["kind"]} [kind] @param {string} [example] @returns {Field} */
function field(name, kind = "text", example) {
    return { name, kind, example, choices: kind === "boolean" ? ["true", "false"] : undefined };
}

/** @param {string} name @param {string[]} choices @returns {Field} */
function select(name, choices) {
    return { name, kind: "text", choices };
}

const providerType = select("type", ["http", "file", "inline"]);
const providerFields = [
    field("url"),
    field("path"),
    field("interval", "integer"),
    field("proxy"),
    field("size-limit", "integer"),
    field("header", "mapping", "User-Agent: [Mihomo]"),
    field("payload", "sequence")
];

/** @type {Definition[]} */
const sections = [
    {
        key: "sniffer",
        collection: false,
        fields: [
            field("enable", "boolean"),
            field("override-destination", "boolean"),
            field("force-dns-mapping", "boolean"),
            field("parse-pure-ip", "boolean"),
            field("sniff", "mapping", "HTTP: {ports: [80, 8080]}\nTLS: {ports: [443]}\nQUIC: {ports: [443]}"),
            field("force-domain", "sequence"),
            field("skip-domain", "sequence"),
            field("skip-src-address", "sequence"),
            field("skip-dst-address", "sequence"),
            field("sniffing", "sequence"),
            field("port-whitelist", "sequence")
        ]
    },
    {
        key: "geodata",
        collection: false,
        fields: [
            field("geodata-mode", "boolean"),
            field("geo-auto-update", "boolean"),
            field("geo-update-interval", "integer", "24"),
            select("geodata-loader", ["memconservative", "standard"]),
            field("geosite-matcher"),
            ...["geoip", "geosite", "mmdb", "asn"].map((key) => field("geox-url." + key))
        ]
    },
    {
        key: "lan",
        collection: false,
        fields: [
            field("lan-allowed-ips", "sequence", "- 192.168.1.0/24"),
            field("lan-disallowed-ips", "sequence", "- 192.168.1.10/32")
        ]
    },
    {
        key: "proxy-providers",
        collection: true,
        fields: [
            providerType,
            ...providerFields,
            field("filter"),
            field("exclude-filter"),
            field("exclude-type"),
            field("dialer-proxy"),
            field("health-check", "mapping"),
            field("override", "mapping")
        ]
    },
    {
        key: "rule-providers",
        collection: true,
        fields: [
            providerType,
            select("behavior", ["domain", "ipcidr", "classical"]),
            select("format", ["yaml", "text", "mrs"]),
            ...providerFields,
            field("path-in-bundle")
        ]
    },
    {
        key: "listeners",
        collection: true,
        fields: [
            select("type", [
                "mixed",
                "socks",
                "http",
                "tproxy",
                "redir",
                "tunnel",
                "tun",
                "shadowsocks",
                "snell",
                "vmess",
                "vless",
                "trojan",
                "hysteria2",
                "hysteria2-realm",
                "tuic",
                "shadowquic",
                "anytls",
                "mieru",
                "sudoku",
                "trusttunnel"
            ]),
            field("listen"),
            field("port", "port"),
            field("rule"),
            field("proxy"),
            field("routing-mark", "integer"),
            field("options", "mapping", "udp: true")
        ]
    }
];

/** @param {Field[]} fields */
function listenerKeys(fields) {
    return new Set(["name", ...fields.filter((field) => field.name !== "options").map((field) => field.name)]);
}

/** @param {Profile} config @param {Section} key */
function sectionNames(config, key) {
    if (key === "listeners") return (config.listeners || []).map((entry) => String(entry.name ?? ""));
    if (key === "proxy-providers" || key === "rule-providers") return Object.keys(config[key] || {});
    return [];
}

/** @param {unknown} value @returns {Mapping} */
function mapping(value) {
    if (value == null) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw Error("Invalid mapping");
    return /** @type {Mapping} */ (value);
}

/** @param {Profile} config @param {Section} key @param {string|null} existing @returns {Mapping} */
function source(config, key, existing) {
    if (key === "sniffer") return mapping(config.sniffer);
    if (key === "geodata" || key === "lan") return config;
    if (key === "listeners") {
        if (existing === null) return { type: "mixed", listen: "127.0.0.1" };
        const entries = config.listeners?.filter((entry) => entry.name === existing);
        if (!existing || entries?.length !== 1) throw Error("Missing or ambiguous listener");
        return entries[0];
    }
    if (existing !== null) return mapping(config[key]?.[existing]);
    return key === "rule-providers" ? { type: "http", behavior: "domain" } : { type: "http" };
}

/** @param {Profile} config @param {Definition} section @param {string|null} existing @param {Yaml} yaml */
function openSection(config, section, existing, yaml) {
    const values = source(config, section.key, existing);
    const inputs = Object.fromEntries(
        section.fields.map((field) => {
            let value = values[field.name];
            if (field.name.startsWith("geox-url.")) value = mapping(values["geox-url"])[field.name.slice(9)];
            // Only the extra options of this listener are editable as free-form YAML.
            // Never serialize the full root profile into the form.
            if (field.name === "options") {
                const known = listenerKeys(section.fields);
                const extras = Object.entries(values).filter(([name]) => !known.has(name));
                value = extras.length ? Object.fromEntries(extras) : undefined;
            }
            return [field.name, displayOption(field, value, yaml)];
        })
    );
    return { section, existing, name: existing ?? "", inputs, initial: { ...inputs } };
}

/** @typedef {ReturnType<typeof openSection>} Draft */

/** @param {unknown} value */
function webAddress(value) {
    try {
        return typeof value === "string" && ["https:", "http:"].includes(new URL(value).protocol);
    } catch {
        return false;
    }
}

/** @param {Section} key @param {Mapping} values @param {Mapping} changes */
function invalidValue(key, values, changes) {
    if (key === "lan") return invalidLanField(values);
    if (key === "listeners") {
        if (!values.type) return "type";
        if (!["tun", "hysteria2-realm"].includes(String(values.type)) && !values.port) return "port";
    }
    if (key === "proxy-providers" || key === "rule-providers") {
        if (!values.type) return "type";
        if (values.type === "http" && !webAddress(values.url)) return "url";
        if (values.type === "file" && !String(values.path ?? "").trim()) return "path";
        if (values.type === "inline" && (!Array.isArray(values.payload) || !values.payload.length)) return "payload";
        if (
            Array.isArray(values.payload) &&
            values.payload.some((item) =>
                key === "rule-providers"
                    ? typeof item !== "string"
                    : !item || typeof item !== "object" || !item.type || !item.name
            )
        )
            return "payload";
        if (key === "rule-providers") {
            if (!values.behavior) return "behavior";
            if (values.behavior === "classical" && values.format === "mrs") return "format";
        }
    }
    for (const [name, value] of Object.entries(changes)) {
        if (name.startsWith("geox-url.") && value && !webAddress(value)) return name;
        if (name === "geo-update-interval" && value === 0) return name;
    }
}

/** @param {Mapping} object @param {string} name @param {unknown} value */
function assign(object, name, value) {
    if (value === undefined) delete object[name];
    else object[name] = value;
}

/** @param {Profile} config @param {Draft} draft @param {Yaml} yaml */
function applySection(config, draft, yaml) {
    const { section, existing, inputs, initial } = draft;
    const { key, fields } = section;
    const name = existing ?? draft.name.trim();
    if (
        section.collection &&
        existing === null &&
        (!name ||
            /[,\r\n]/.test(name) ||
            Object.hasOwn(Object.prototype, name) ||
            sectionNames(config, key).includes(name))
    )
        return { invalid: "name" };
    const edited = Object.fromEntries(
        fields
            .filter((field) => inputs[field.name] !== initial[field.name])
            .map((field) => [field.name, inputs[field.name]])
    );
    /** @type {Mapping} */
    const parsed = {};
    const invalid = applyOptions(parsed, fields, edited, yaml);
    if (invalid) return { invalid };
    if (key === "listeners" && Object.hasOwn(edited, "listen") && !edited.listen.trim()) return { invalid: "listen" };
    const values = { ...source(config, key, existing) };
    if (key === "listeners" && Object.hasOwn(edited, "options")) {
        const extras = mapping(parsed.options);
        const known = listenerKeys(fields);
        if (Object.keys(extras).some((key) => known.has(key.toLowerCase()) || Object.hasOwn(Object.prototype, key)))
            return { invalid: "options" };
        for (const key of Object.keys(values)) if (!known.has(key)) delete values[key];
        Object.assign(values, extras);
    }
    for (const field of Object.keys(edited)) {
        if (field === "options") continue;
        if (field.startsWith("geox-url.")) {
            const urls = { ...mapping(values["geox-url"]) };
            assign(urls, field.slice(9), parsed[field]);
            assign(values, "geox-url", Object.keys(urls).length ? urls : undefined);
        } else assign(values, field, parsed[field]);
    }
    const error = invalidValue(key, values, parsed);
    if (error) return { invalid: error };
    const result = { ...config };
    if (key === "geodata" || key === "lan") return { config: values };
    if (key === "sniffer") assign(result, key, Object.keys(values).length ? values : undefined);
    else if (key === "listeners") {
        const item = { ...values, name };
        const entries = config.listeners || [];
        result.listeners =
            existing === null ? [...entries, item] : entries.map((entry) => (entry.name === existing ? item : entry));
    } else result[key] = { ...config[key], [name]: values };
    return { config: result };
}

/** @param {Profile} config @param {Section} key @param {string} name */
function referenced(config, key, name) {
    if (key === "proxy-providers") return config["proxy-groups"]?.some((group) => group.use?.includes(name));
    const rules = [...(config.rules || []), ...Object.values(config["sub-rules"] || {}).flat()];
    if (key === "rule-providers") {
        for (const field of ["route-address-set", "route-exclude-address-set"]) {
            const entries = config.tun?.[field];
            if (Array.isArray(entries) && entries.includes(name)) return true;
        }
        const dns = config.dns;
        if (Array.isArray(dns?.["fake-ip-filter"])) rules.push(...dns["fake-ip-filter"]);
        for (const field of ["nameserver-policy", "proxy-server-nameserver-policy", "fake-ip-filter"]) {
            const entries = dns?.[field];
            const keys = Array.isArray(entries) ? entries : Object.keys(entries || {});
            if (
                keys.some(
                    (key) =>
                        typeof key === "string" &&
                        /^rule-set:/i.test(key) &&
                        key
                            .slice(9)
                            .split(",")
                            .some((value) => value.trim() === name)
                )
            )
                return true;
        }
    }
    const pattern =
        key === "rule-providers" ? /(?:^|\()\s*RULE-SET\s*,\s*([^,()]+)/gi : /(?:^|\()\s*IN-NAME\s*,\s*([^,()]+)/gi;
    return rules.some(
        (rule) =>
            typeof rule === "string" &&
            Array.from(rule.matchAll(pattern)).some(
                (match) =>
                    match[1].trim() === name ||
                    (key === "listeners" && match[1].split("/").some((token) => token.trim() === name))
            )
    );
}

/** @param {Profile} config @param {Section} key @param {string} name */
function removeSection(config, key, name) {
    if (referenced(config, key, name)) return;
    const result = { ...config };
    if (key === "listeners") result.listeners = config.listeners?.filter((entry) => entry.name !== name);
    else if (key === "proxy-providers" || key === "rule-providers") {
        const providers = { ...config[key] };
        delete providers[name];
        result[key] = providers;
    } else return;
    return result;
}

module.exports = { sections, sectionNames, openSection, applySection, removeSection };
