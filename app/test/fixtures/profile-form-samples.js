"use strict";

const { mountComponent } = require("./vue-dom");
const assert = require("node:assert/strict");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { buildProxyConfig } = require("../../main/src/renderer/features/profiles/proxy-editor-config");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const yaml = require("../../main/node_modules/yaml");

// Exercise the same form submission as the desktop editor. These endpoints
// exist only for configuration loading and never receive connection tests.
function profileFromForms(coreType) {
    const { components } = createProfileEditor({
        defineComponent,
        yaml,
        buildProxyConfig,
        profileFiles: {},
        getLanguage: () => createTranslator(1)
    });
    const uuid = "00000000-0000-4000-8000-000000000000";
    const password = "fixture-only";
    const options = {
        ss: { proxyChipher: "aes-128-gcm", proxyPassword: password },
        vmess: { proxyChipher: "auto", proxyAlterid: 0, proxyUuid: uuid },
        socks5: {},
        http: {},
        ssr: { optionChanges: { cipher: "aes-128-cfb", password, obfs: "plain", protocol: "origin" } },
        trojan: { optionChanges: { password } },
        snell: { optionChanges: { psk: password, version: "2" } },
        vless: { optionChanges: { uuid } },
        wireguard: {
            optionChanges: {
                ip: "10.0.0.2",
                "private-key": Buffer.alloc(32, 1).toString("base64"),
                "public-key": Buffer.alloc(32, 2).toString("base64"),
                "allowed-ips": "0.0.0.0/0"
            }
        }
    };
    if (coreType === "mihomo") {
        const fs = require("node:fs"),
            path = require("node:path");
        const { privateKey, publicKey } = require("node:crypto").generateKeyPairSync("ec", {
            namedCurve: "prime256v1"
        });
        Object.assign(options, {
            anytls: { proxyPassword: password },
            hysteria: { optionChanges: { "auth-str": password, up: "10 Mbps", down: "10 Mbps" } },
            hysteria2: { optionChanges: { password } },
            tuic: { optionChanges: { uuid, password } },
            ssh: { optionChanges: { username: "fixture", password } },
            shadowquic: { optionChanges: { username: "fixture", password } },
            "gost-relay": { optionChanges: { username: "fixture", password } },
            mieru: {
                proxyPort: "",
                optionChanges: { username: "fixture", password, "port-range": "18440-18443", transport: "TCP" }
            },
            rematch: { optionChanges: { "target-rematch-name": "secondary" } },
            trusttunnel: { optionChanges: { username: "fixture", password } },
            sudoku: { optionChanges: { key: "fixture-only" } },
            masque: {
                optionChanges: {
                    "private-key": privateKey.export({ type: "sec1", format: "der" }).toString("base64"),
                    "public-key": publicKey.export({ type: "spki", format: "der" }).toString("base64"),
                    ip: "10.0.0.2"
                }
            },
            openvpn: {
                optionChanges: {
                    username: "fixture",
                    password,
                    ca: fs.readFileSync(path.join(__dirname, "loopback-tls/cert.pem"), "utf8")
                }
            },
            // Overlay networks are lazy. No test ever dials any of these nodes.
            tailscale: {
                optionChanges: { "state-dir": "./ts", "control-url": "http://127.0.0.1:18440", ephemeral: "true" }
            },
            zerotier: { optionChanges: { "state-dir": "./zt", network: "abcdef1234567890" } },
            easytier: {
                optionChanges: {
                    "state-dir": "./et",
                    "network-name": "fixture-only",
                    "network-secret": "fixture-only",
                    peers: "tcp://127.0.0.1:18440"
                }
            },
            direct: {},
            reject: {},
            dns: {}
        });
    }
    const { proxyTypes } = require("../../main/src/shared/core/clash-core/core-capabilities");
    assert.deepEqual(Object.keys(options).sort(), proxyTypes(coreType).sort());
    const proxies = [];
    for (const [type, changes] of Object.entries(options)) {
        const panel = mountComponent(components.AppendProxyView, {
            props: { type: 1, coreType, onInputDone: ({ content }) => proxies.push(content) }
        });
        try {
            Object.assign(
                panel.vm,
                { proxyType: type, proxyName: "form-" + type, proxyServer: "127.0.0.1", proxyPort: "18440" },
                changes
            );
            panel.vm.confirmInput();
            assert.equal(panel.vm.validationError, "", type);
            assert.equal(proxies.at(-1).type, type);
        } finally {
            panel.unmount();
        }
    }
    return {
        proxies,
        "proxy-groups": [{ name: "form-check", type: "select", proxies: proxies.map(({ name }) => name) }],
        rules: ["MATCH,form-check"]
    };
}

module.exports = { profileFromForms };
