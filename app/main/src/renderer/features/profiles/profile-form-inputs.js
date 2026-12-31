// @ts-check
"use strict";

/** @typedef {import("./profile-view-contracts").ProxyEditorState} ProxyEditorState */
/** @typedef {keyof ProxyEditorState | "groupName" | "groupType" | "groupUrl" | "groupInterval"} Model */
/**
 * @typedef {{
 *   name: string, model: Model, label: string, placeholder?: string,
 *   choices?: string[], kind?: "number"|"checkbox", readonly?: boolean
 * }} FormInput
 */

/**
 * Keep the keys used for labels, validation and focus identical to the
 * profile option names, even where the existing editor uses a different model.
 * @param {{type:number,proxyType:string,groupType:string,proxyNetwork:string,modernOptions:boolean,
 *   hasEndpoint:boolean,proxyTypes:string[],ciphers:string[],gType:string[],vmessType:string[],
 *   data?:Record<string,unknown>,labels:import("./profiles-page-options").Labels}} view
 * @returns {FormInput[]}
 */
function formInputs(view) {
    const { labels, proxyType } = view;
    /** @type {FormInput[]} */
    const fields = [];
    if (view.type === 0) {
        fields.push(
            { name: "name", model: "groupName", label: labels.proxyGroupName() },
            { name: "type", model: "groupType", label: labels.type(), choices: view.gType }
        );
        if (view.groupType !== "relay" && (view.modernOptions || view.groupType !== "select"))
            fields.push(
                { name: "url", model: "groupUrl", label: "URL" },
                { name: "interval", model: "groupInterval", label: labels.intervalSeconds() }
            );
        return fields;
    }

    fields.push(
        { name: "name", model: "proxyName", label: labels.profileNodeName() },
        { name: "type", model: "proxyType", label: labels.type(), choices: view.proxyTypes }
    );
    if (view.hasEndpoint)
        fields.push(
            { name: "server", model: "proxyServer", label: labels.server() },
            { name: "port", model: "proxyPort", label: labels.port() }
        );
    if (proxyType === "ss" || proxyType === "vmess")
        fields.push({
            name: "cipher",
            model: "proxyChipher",
            label: labels.profileCipher(),
            choices: view.ciphers,
            placeholder: labels.profileChooseCipher()
        });
    if (proxyType === "ss" || proxyType === "anytls")
        fields.push({ name: "password", model: "proxyPassword", label: labels.password() });
    if (proxyType === "anytls")
        fields.push(
            {
                name: "client-fingerprint",
                model: "proxyClientFingerprint",
                label: labels.clientFingerprintPlaceholder()
            },
            { name: "sni", model: "proxySni", label: "SNI" },
            { name: "alpn", model: "proxyAlpn", label: labels.alpnPlaceholder() },
            {
                name: "idle-session-check-interval",
                model: "proxyIdleSessionCheckInterval",
                label: labels.idleSessionCheckInterval(),
                kind: "number"
            },
            {
                name: "idle-session-timeout",
                model: "proxyIdleSessionTimeout",
                label: labels.idleSessionTimeout(),
                kind: "number"
            },
            {
                name: "min-idle-session",
                model: "proxyMinIdleSession",
                label: labels.minimumIdleSessions(),
                kind: "number"
            },
            { name: "udp", model: "proxyUdp", label: "UDP", kind: "checkbox" }
        );
    if (proxyType === "ss" && !view.modernOptions) {
        const readonly = !!view.data?.plugin && view.data.plugin !== "obfs";
        fields.push(
            { name: "obfs", model: "proxyObfs", label: labels.obfsPlaceholder(), readonly },
            { name: "obfs-host", model: "proxyObfshost", label: labels.obfsHostPlaceholder(), readonly }
        );
    }
    if (proxyType === "vmess") {
        fields.push(
            { name: "uuid", model: "proxyUuid", label: "UUID" },
            { name: "alterId", model: "proxyAlterid", label: "AlterId" },
            { name: "network", model: "proxyNetwork", label: labels.network(), choices: view.vmessType }
        );
        if (view.proxyNetwork === "ws")
            fields.push(
                { name: "ws-path", model: "proxyWsPath", label: labels.webSocketPath() },
                { name: "ws-headers", model: "proxyWsHeaders", label: labels.webSocketHeaders() }
            );
    }
    if (proxyType === "http" || proxyType === "socks5")
        fields.push(
            { name: "username", model: "proxyUsername", label: labels.optionalUsername() },
            { name: "password", model: "proxyPassword", label: labels.optionalPassword() }
        );
    if (["vmess", "socks5", "http"].includes(proxyType))
        fields.push({ name: "tls", model: "proxyTls", kind: "checkbox", label: "TLS" });
    if (["vmess", "socks5", "http", "anytls"].includes(proxyType))
        fields.push({
            name: "skip-cert-verify",
            model: "proxySkipCertVerify",
            kind: "checkbox",
            label: labels.skipCertVerify()
        });
    return fields;
}

module.exports = { formInputs };
