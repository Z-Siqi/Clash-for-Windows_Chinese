// @ts-check
"use strict";

const { isMihomo } = require("../../../shared/core/clash-core/core-capabilities");
const { parsePort } = require("../../../shared/core/network/tcp-port");
const { incompatibleCipher, requiresLegacyTls, legacyUuidInvalid } = require("./profile-node-policy");
const { parseProfileYaml } = require("../../../shared/core/clash-core/profile-yaml");

/** @typedef {Record<string,unknown>} Options */
/** @typedef {typeof import("yaml")} Yaml */
/** @typedef {"text"|"integer"|"boolean"|"list"|"mapping"|"sequence"|"multiline"|"port"} FieldType */
/** @typedef {{name:string, kind:FieldType}} OptionField */

// Plain option names match the pinned core. Nested transports stay as YAML so
// a change to one transport never flattens extension keys or peer settings.
const tls = "sni alpn skip-cert-verify name-cert-verify fingerprint ech-opts";
const address = "ip ipv6 mtu udp dns remote-dns-resolve";
const credentials = "username password";
const quic = "congestion-controller cwnd bbr-profile";
/** @type {Record<string,string>} */
const protocols = {
    ss: "udp udp-over-tcp",
    ssr: "cipher password protocol protocol-param obfs obfs-param udp",
    snell: "psk version udp reuse obfs-opts client-fingerprint",
    http: "sni headers fingerprint",
    socks5: "udp fingerprint",
    vmess: "udp servername alpn client-fingerprint reality-opts grpc-opts http-opts h2-opts packet-encoding ech-opts mkcp-opts mekya-opts",
    vless: "uuid flow encryption udp tls servername client-fingerprint alpn skip-cert-verify network reality-opts ws-opts grpc-opts http-opts h2-opts xhttp-opts packet-encoding ech-opts",
    trojan: `password udp network client-fingerprint ${tls} ws-opts grpc-opts reality-opts ss-opts`,
    anytls: "disable-reuse client-metadata fingerprint name-cert-verify ech-opts shadow-tls-opts restls-opts jls-opts",
    hysteria: `auth-str auth up down protocol ports hop-interval obfs ${tls}`,
    hysteria2: `password up down ports hop-interval obfs obfs-password ${tls} bbr-profile udp-mtu realm-opts`,
    tuic: `uuid password token ${tls} ${quic} udp-relay-mode udp-over-stream reduce-rtt disable-sni heartbeat-interval`,
    wireguard: `private-key public-key pre-shared-key ${address} allowed-ips reserved persistent-keepalive peers amnezia-wg-option`,
    ssh: `${credentials} private-key private-key-passphrase host-key host-key-algorithms`,
    shadowquic: `${credentials} sni alpn udp-over-stream zero-rtt ${quic} up down`,
    "gost-relay": `${credentials} forward udp tls mux sni skip-cert-verify client-fingerprint`,
    direct: "",
    dns: "",
    reject: "",
    rematch: "target-rematch-name target-sub-rule",
    mieru: `${credentials} port-range transport udp multiplexing handshake-mode traffic-pattern`,
    sudoku: "key aead-method padding-min padding-max table-type httpmask custom-table",
    masque: `private-key public-key uri sni network ${address} ${quic} skip-cert-verify`,
    trusttunnel: `${credentials} ${tls} udp quic client-fingerprint health-check ${quic}`,
    openvpn: `${credentials} proto dev cipher data-ciphers auth ca cert key tls-auth tls-crypt mtu udp dns remote-dns-resolve`,
    tailscale:
        "hostname auth-key control-url state-dir ephemeral udp accept-routes exit-node exit-node-allow-lan-access",
    zerotier: "network identity-secret state-dir planet primary-port secondary-port mtu udp dns remote-dns-resolve",
    easytier: "network-name network-secret hostname ipv4 dhcp peers listeners exit-nodes state-dir udp accept-dns mtu"
};

// The legacy decoder silently ignores many newer options. Preserve existing
// unknown keys during edits, but don't offer them as working controls.
/** @type {Record<string,string>} */
const legacyProtocols = {
    ss: "udp",
    ssr: protocols.ssr,
    snell: "psk version udp obfs-opts",
    http: "sni headers",
    socks5: "udp",
    vmess: "udp servername grpc-opts http-opts h2-opts",
    vless: "uuid udp tls servername skip-cert-verify network ws-opts grpc-opts http-opts h2-opts",
    trojan: "password udp network sni alpn skip-cert-verify ws-opts grpc-opts",
    wireguard: `private-key public-key ${address}`
};

// Keep less common transport and tuning options out of the initial form.
// These are the option names accepted by the bundled Mihomo adapters.
const clientAuth = "certificate private-key";
const tlsTransports = "shadow-tls-opts restls-opts jls-opts";
const receiveWindow = "recv-window-conn recv-window disable-mtu-discovery";
/** @type {Record<string,string>} */
const extraOptions = {
    ss: "udp-over-tcp-version client-fingerprint",
    http: `name-cert-verify ${clientAuth}`,
    socks5: `name-cert-verify ${clientAuth}`,
    vmess: `name-cert-verify fingerprint ${clientAuth} ${tlsTransports} tlsmirror-opts packet-addr xudp global-padding authenticated-length`,
    vless: `name-cert-verify fingerprint ${clientAuth} ${tlsTransports} packet-addr xudp ws-headers`,
    trojan: `${clientAuth} ${tlsTransports}`,
    anytls: clientAuth,
    wireguard: "workers ip-stack refresh-server-ip-interval",
    hysteria: `obfs-protocol up-speed down-speed ${clientAuth} ${receiveWindow} fast-open`,
    hysteria2: `${clientAuth} obfs-min-packet-size obfs-max-packet-size cwnd handshake-timeout initial-stream-receive-window max-stream-receive-window initial-connection-receive-window max-connection-receive-window`,
    tuic: `ip request-timeout max-udp-relay-packet-size fast-open max-open-streams ${clientAuth} ${receiveWindow} max-datagram-frame-size udp-over-stream-version`,
    shadowquic: `quic-versions keep-alive-interval ${receiveWindow} max-datagram-frame-size max-open-streams`,
    "gost-relay": `name-cert-verify fingerprint ${clientAuth}`,
    sudoku: "enable-pure-downlink http-mask http-mask-mode http-mask-tls http-mask-host path-root multiplex http-mask-multiplex custom-tables",
    masque: "handshake-timeout name-cert-verify ip-stack",
    trusttunnel: `${clientAuth} max-connections min-streams max-streams`,
    openvpn:
        "data-ciphers-fallback comp-lzo key-direction tls-crypt-v2 peer-info ping ping-restart tran-window handshake-timeout ip-stack",
    zerotier:
        "ip-stack physical-mtu low-bandwidth encrypted-hello tcp-fallback-mode tcp-fallback-relay orbit remote-trace-target remote-trace-level",
    easytier:
        "no-listener mapped-listeners proxy-networks instance-name enable-exit-node enable-encryption encryption-algorithm private-mode latency-first disable-p2p enable-kcp-proxy disable-kcp-input enable-quic-proxy disable-quic-input tld-dns-zone secure-mode local-private-key local-public-key"
};

const endpointless = new Set(["direct", "reject", "dns", "rematch", "tailscale", "zerotier", "easytier"]);
const booleanFields = new Set([
    "packet-addr",
    "xudp",
    "global-padding",
    "authenticated-length",
    "disable-mtu-discovery",
    "fast-open",
    "enable-pure-downlink",
    "http-mask",
    "http-mask-tls",
    "low-bandwidth",
    "encrypted-hello",
    "no-listener",
    "enable-exit-node",
    "enable-encryption",
    "private-mode",
    "latency-first",
    "disable-p2p",
    "enable-kcp-proxy",
    "disable-kcp-input",
    "enable-quic-proxy",
    "disable-quic-input",
    "secure-mode",
    "udp",
    "udp-over-tcp",
    "tls",
    "skip-cert-verify",
    "remote-dns-resolve",
    "udp-over-stream",
    "reduce-rtt",
    "disable-sni",
    "zero-rtt",
    "disable-reuse",
    "reuse",
    "tfo",
    "mptcp",
    "forward",
    "mux",
    "quic",
    "health-check",
    "ephemeral",
    "accept-routes",
    "exit-node-allow-lan-access",
    "dhcp",
    "accept-dns",
    "include-all",
    "include-all-proxies",
    "include-all-providers",
    "hidden",
    "lazy",
    "disable-udp"
]);
const listFields = new Set([
    "quic-versions",
    "custom-tables",
    "mapped-listeners",
    "proxy-networks",
    "alpn",
    "allowed-ips",
    "dns",
    "host-key",
    "host-key-algorithms",
    "data-ciphers",
    "listeners",
    "exit-nodes",
    "use"
]);
const integerFields = new Set([
    "udp-over-tcp-version",
    "workers",
    "refresh-server-ip-interval",
    "up-speed",
    "down-speed",
    "recv-window-conn",
    "recv-window",
    "obfs-min-packet-size",
    "obfs-max-packet-size",
    "handshake-timeout",
    "initial-stream-receive-window",
    "max-stream-receive-window",
    "initial-connection-receive-window",
    "max-connection-receive-window",
    "request-timeout",
    "max-udp-relay-packet-size",
    "max-open-streams",
    "max-datagram-frame-size",
    "udp-over-stream-version",
    "keep-alive-interval",
    "max-connections",
    "min-streams",
    "max-streams",
    "ping",
    "ping-restart",
    "tran-window",
    "physical-mtu",
    "remote-trace-level",
    "version",
    "mtu",
    "udp-mtu",
    "persistent-keepalive",
    "routing-mark",
    "cwnd",
    "heartbeat-interval",
    "padding-min",
    "padding-max",
    "tolerance",
    "interval",
    "timeout",
    "max-failed-times"
]);

/** @param {string} type */
function usesEndpoint(type) {
    return !endpointless.has(type);
}

/** @param {string} type @param {string} name @returns {FieldType} */
function fieldKind(type, name) {
    if (booleanFields.has(name)) return "boolean";
    if (integerFields.has(name) || (type === "hysteria" && name === "hop-interval")) return "integer";
    if (listFields.has(name) || (type === "easytier" && name === "peers")) return "list";
    if (["reserved", "peers", "orbit"].includes(name)) return "sequence";
    if (name === "primary-port" || name === "secondary-port") return "port";
    if (
        name.endsWith("-opts") ||
        ["headers", "ws-headers", "peer-info", "ip-stack", "httpmask", "amnezia-wg-option", "smux"].includes(name)
    )
        return "mapping";
    if (name === "private-key" && ["masque", "wireguard"].includes(type)) return "text";
    if (["ca", "cert", "certificate", "key", "tls-auth", "tls-crypt", "tls-crypt-v2", "private-key"].includes(name))
        return "multiline";
    return "text";
}

/** @param {string} type @param {boolean} group @param {unknown} core @returns {OptionField[]} */
function optionFields(type, group, core) {
    const modern = isMihomo(core);
    let fields = "";
    if (group) {
        fields = "use filter disable-udp";
        if (type === "url-test") fields += " tolerance";
        if (type === "load-balance") fields += " strategy";
        if (type !== "select" && type !== "relay") fields += " lazy";
        if (modern && type === "select") fields += " lazy";
        if (modern)
            fields +=
                " include-all include-all-proxies include-all-providers exclude-filter exclude-type hidden icon empty-fallback expected-status timeout max-failed-times";
    } else {
        const options = modern ? protocols : legacyProtocols;
        fields = Object.hasOwn(options, type) ? options[type] : "";
        if (!modern && Object.hasOwn(options, type)) fields += " interface-name routing-mark";
        if (modern && type === "ss") fields += " plugin plugin-opts";
        if (modern && !["dns", "reject", "rematch"].includes(type))
            fields += " dialer-proxy interface-name ip-version routing-mark tfo mptcp";
        // Mihomo wraps the outbound after parsing its protocol-specific fields.
        if (modern && !endpointless.has(type) && Object.hasOwn(protocols, type)) fields += " smux";
    }
    return fields
        .split(" ")
        .filter(Boolean)
        .map((name) => ({ name, kind: fieldKind(type, name) }));
}

/** @param {string} type @param {unknown} core @returns {OptionField[]} */
function advancedNodeFields(type, core) {
    if (!isMihomo(core) || !Object.hasOwn(extraOptions, type)) return [];
    return extraOptions[type].split(" ").map((name) => ({ name, kind: fieldKind(type, name) }));
}

/** @param {string} type @param {unknown} value */
function validPortRange(type, value) {
    if (typeof value !== "string" && typeof value !== "number") return false;
    const parts = String(value).split(/[,/]/);
    if ((type === "mieru" && parts.length !== 1) || (type === "hysteria2" && parts.length > 28)) return false;
    return parts.every((part) => {
        const match = /^(\d+)(?:-(\d+))?$/.exec(part);
        if (!match || (type === "mieru" && !match[2])) return false;
        const start = parsePort(match[1]),
            end = parsePort(match[2] ?? match[1]);
        return start !== null && end !== null && start <= end;
    });
}

/** @type {Record<string,string[]>} */
const requiredOptions = {
    ss: ["cipher", "password"],
    vmess: ["uuid", "cipher"],
    anytls: ["password"],
    vless: ["uuid"],
    trojan: ["password"],
    snell: ["psk"],
    ssr: ["password", "cipher", "protocol", "obfs"],
    hysteria: ["up", "down"],
    ssh: ["username"],
    sudoku: ["key"],
    openvpn: ["ca"],
    easytier: ["network-name"],
    mieru: ["username", "password", "transport"],
    zerotier: ["network"],
    masque: ["private-key", "public-key"],
    wireguard: ["private-key"]
};

/** @param {unknown} value */
function missing(value) {
    return value == null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
}

/** @param {Options} values */
function listenersDisabled(values) {
    return values["no-listener"] === true || values["no-listener"] === "true";
}

/** @param {Options} values @param {unknown} core */
function usesPeers(values, core) {
    return isMihomo(core) && Array.isArray(values.peers) && values.peers.length > 0;
}

/** @param {string} type @param {Options} values @param {unknown} core */
function requiredNodeFields(type, values, core) {
    const fields = new Set(Object.hasOwn(requiredOptions, type) ? requiredOptions[type] : []);
    // The SS builder still writes the empty password key for these methods.
    if (type === "ss" && values.cipher === (isMihomo(core) ? "none" : "dummy")) fields.delete("password");
    if (type === "vmess" && !isMihomo(core)) fields.delete("cipher");
    if (type === "hysteria2" && values.obfs) fields.add("obfs-password");
    if (type === "easytier" && listenersDisabled(values)) fields.add("peers");
    if (type === "openvpn" && (!missing(values.cert) || !missing(values.key))) {
        fields.add("cert");
        fields.add("key");
    }
    if (!isMihomo(core) && requiresLegacyTls({ type, network: values.network })) fields.add("tls");
    if (type === "wireguard" && !usesPeers(values, core)) fields.add("public-key");
    return fields;
}

/** @param {string} type @param {Options} values */
function alternatives(type, values) {
    switch (type) {
        case "openvpn":
            return missing(values.cert) && missing(values.key) ? ["username", "cert", "key"] : [];
        case "easytier":
            return listenersDisabled(values) ? [] : ["peers", "listeners"];
        case "wireguard":
        case "masque":
            return ["ip", "ipv6"];
        case "rematch":
            return ["target-rematch-name", "target-sub-rule"];
        case "tuic":
            return ["uuid", "token"];
        default:
            return [];
    }
}

/** @param {string} type @param {boolean} group @param {Options} values @param {unknown} core */
function fieldRequirements(type, group, values, core) {
    const required = new Set(["name", "type"]);
    if (group) {
        // Clash permits a provider-only group to inherit its health checks.
        const providers = Array.isArray(values.use) && values.use.length > 0;
        const explicit = Array.isArray(values.proxies) && values.proxies.length > 0;
        if (!isMihomo(core) && !["select", "relay"].includes(type) && (!providers || explicit)) {
            required.add("url");
            required.add("interval");
        }
        return { required, either: [], exclusive: false };
    }
    for (const name of requiredNodeFields(type, values, core)) required.add(name);
    const either = alternatives(type, values);
    if (usesEndpoint(type) && (type !== "wireguard" || required.has("public-key"))) {
        required.add("server");
        if (["hysteria", "hysteria2", "mieru"].includes(type))
            either.push("port", type === "mieru" ? "port-range" : "ports");
        else required.add("port");
    }
    return { required, either, exclusive: type === "mieru" };
}

/** @param {string} type @param {Options} node @param {Options|null|undefined} original @param {unknown} [core] */
function invalidNodeOption(type, node, original, core) {
    const existing = original?.type === type ? original : undefined;
    /** @param {string} key */
    const changed = (key) => !existing || existing[key] !== node[key];
    if (changed("cipher") && incompatibleCipher(node, core)) return "cipher";
    if (!isMihomo(core)) {
        if (changed("uuid") && legacyUuidInvalid(node)) return "uuid";
        if ((changed("network") || changed("tls")) && requiresLegacyTls(node)) return "tls";
    }
    if (
        type === "vmess" &&
        changed("alterId") &&
        (typeof node.alterId !== "number" || !Number.isSafeInteger(node.alterId) || node.alterId < 0)
    )
        return "alterId";
    const rangeKey = type === "mieru" ? "port-range" : "ports";
    if (
        ["hysteria", "hysteria2", "mieru"].includes(type) &&
        node[rangeKey] !== undefined &&
        (changed(rangeKey) || changed("port"))
    ) {
        if (type === "mieru" && node.port !== undefined) return "port / port-range";
        if (!validPortRange(type, node[rangeKey])) return rangeKey;
    }
    // A rename must preserve profiles that rely on older defaults. Check new
    // nodes and deliberately changed inputs, leaving unrelated fields alone.
    if (
        type === "easytier" &&
        (changed("listeners") || changed("no-listener")) &&
        listenersDisabled(node) &&
        !missing(node.listeners)
    )
        return "listeners / no-listener";
    const required = requiredNodeFields(type, node, core);
    for (const key of required) {
        const dependent =
            (key === "password" && type === "ss" && changed("cipher")) ||
            (key === "obfs-password" && changed("obfs")) ||
            (type === "openvpn" && (key === "cert" || key === "key") && (changed("cert") || changed("key"))) ||
            (type === "easytier" && key === "peers" && changed("no-listener")) ||
            (key === "public-key" && type === "wireguard" && changed("peers"));
        if ((changed(key) || dependent) && missing(node[key])) return key;
    }
    if (type === "ss" && (changed("password") || changed("cipher")) && node.password == null) return "password";
    if (type === "mieru" && changed("transport") && !["TCP", "UDP"].includes(String(node.transport)))
        return "transport";
    if (type === "hysteria2" && changed("obfs") && node.obfs && !["salamander", "gecko"].includes(String(node.obfs)))
        return "obfs";
    const either = alternatives(type, node);
    if (
        either.length &&
        (either.some(changed) || (type === "easytier" && changed("no-listener"))) &&
        either.every((key) => missing(node[key]))
    )
        return either.join(" / ");
    if (type === "wireguard" && (changed("peers") || changed("public-key"))) {
        if (Array.isArray(node.peers) && node.peers.length) {
            if (
                node.peers.some(
                    (peer) =>
                        missing(peer?.server) ||
                        missing(peer?.["public-key"]) ||
                        !Array.isArray(peer?.["allowed-ips"]) ||
                        !peer["allowed-ips"].length
                )
            )
                return "peers";
        }
    }
}

/** @param {OptionField} field @param {unknown} value @param {Yaml} yaml */
function displayOption(field, value, yaml) {
    if (value === undefined || value === null) return "";
    if (field.kind === "list" && Array.isArray(value)) return value.join(", ");
    return typeof value === "object" ? yaml.stringify(value).trimEnd() : String(value);
}

/** @param {OptionField} field @param {string} input @param {Yaml} yaml @returns {unknown} */
function parseOption({ kind, name }, input, yaml) {
    if (!input) return undefined;
    if (kind === "text" || kind === "multiline") return input;
    if (kind === "boolean" && (input === "true" || input === "false")) return input === "true";
    if (kind === "list")
        return input
            .split(/[,\n]/)
            .map((value) => value.trim())
            .filter(Boolean);
    if (kind === "integer" && /^\d+$/.test(input) && Number.isSafeInteger(Number(input))) return Number(input);
    if (kind === "port" && parsePort(input) !== null) return Number(input);
    if (kind === "sequence" || kind === "mapping") {
        const data = /** @type {unknown} */ (parseProfileYaml(yaml, input));
        if (kind === "mapping" && data && typeof data === "object" && !Array.isArray(data)) return data;
        if (kind === "sequence" && Array.isArray(data)) {
            if (
                name === "peers" &&
                data.some((peer) => !peer || typeof peer !== "object" || parsePort(peer.port) === null)
            )
                throw Error("Invalid peer");
            if (
                name === "reserved" &&
                (data.length !== 3 || !data.every((value) => Number.isInteger(value) && value >= 0 && value <= 255))
            )
                throw Error("Invalid reserved bytes");
            return data;
        }
    }
    throw Error("Invalid option");
}

/** @param {Options} result @param {OptionField[]} fields @param {Record<string,string>} changes @param {Yaml} yaml */
function applyOptions(result, fields, changes, yaml) {
    for (const field of fields) {
        if (!Object.hasOwn(changes, field.name)) continue;
        try {
            const value = parseOption(field, changes[field.name], yaml);
            if (value === undefined) delete result[field.name];
            else result[field.name] = value;
        } catch {
            return field.name;
        }
    }
}

module.exports = {
    usesEndpoint,
    usesPeers,
    missingOption: missing,
    optionFields,
    advancedNodeFields,
    displayOption,
    applyOptions,
    invalidNodeOption,
    fieldRequirements
};
