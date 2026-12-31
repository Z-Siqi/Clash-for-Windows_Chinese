"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const {
    createProfileApplication,
    dnsHijackAddresses
} = require("../../main/src/renderer/features/profiles/profile-application");
const { normalizeLegacyDnsFilters } = require("../../main/src/renderer/features/profiles/prepare-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function harness(overrides = {}) {
    const calls = [];
    const effects = Object.fromEntries(
        [
            "stopTap",
            "startTap",
            "setPayload",
            "setProvidersVisible",
            "setDns",
            "setDnsChanged",
            "resetDns",
            "renewDhcp",
            "switchMode"
        ].map((name) => [
            name,
            (value) => {
                calls.push([name, value]);
                if (name === "setDns" || name === "switchMode") return true;
            }
        ])
    );
    effects.detectInterface = () => "eth0";
    effects.hasTap = () => false;
    const deps = {
        readProfileSource: async () => "proxies: []\nrules: []",
        path,
        yaml,
        platform: "linux",
        hash: (value) => `hashed-${value}`,
        compileMixin: () => ({ parse: ({ content }) => content }),
        messages: { tunInterface: "missing TUN interface", tapInterface: "missing TAP interface" },
        clashApi: {
            putConfig: async (payload, options) => {
                calls.push(["put", yaml.parse(payload.payload), options]);
                return { status: 204, data: "" };
            },
            selectProxy: async (name, now) => {
                calls.push(["select", name, now]);
                if (name === "missing") throw Error("stale");
            }
        },
        effects,
        ...overrides
    };
    return {
        calls,
        deps,
        apply: createProfileApplication(deps),
        input: {
            profiles: { index: 0, files: [{ time: "one.yaml", name: "one" }] },
            profilesPath: "/temporary/profiles",
            settings: {},
            confData: { ipv6: false, "log-level": "warning" }
        }
    };
}

test("only intentional automatic choices restore on compatible Mihomo groups", async () => {
    for (const [core, type, currentType, expected] of [
        ["mihomo", "url-test", "URLTest", true],
        ["mihomo", "fallback", "Fallback", true],
        ["clash", "fallback", "Fallback", false],
        ["mihomo", "select", "Selector", false],
        ["mihomo", "load-balance", "LoadBalance", false]
    ]) {
        const h = harness();
        const selected = [{ name: "Auto", now: "manual", fixed: true }];
        h.input.settings.proxyCore = core;
        h.input.profiles.files[0].selected = selected;
        h.deps.readProfileSource = async () =>
            yaml.stringify({
                "proxy-groups": [{ name: "Auto", type, proxies: ["fast", "manual"] }]
            });
        h.deps.clashApi.getProxies = async () => ({
            status: 200,
            data: {
                proxies: {
                    GLOBAL: { type: "Selector", name: "GLOBAL" },
                    Auto: { type: currentType, name: "Auto", now: "fast", fixed: "", all: ["fast", "manual"] }
                }
            }
        });
        assert.equal((await h.apply(h.input)).success, true);
        assert.deepEqual(
            h.calls.filter(([op]) => op === "select"),
            expected ? [["select", "Auto", "manual"]] : []
        );
        assert.deepEqual(selected, [{ name: "Auto", now: "manual", fixed: true }]);
    }
});

test("manual pins stay pending without a matching live Mihomo automatic group", async () => {
    for (const live of [undefined, { type: "Selector" }, { type: "URLTest" }, { type: "Fallback", fixed: "" }]) {
        const h = harness();
        const choice = { name: "Auto", now: "manual", fixed: true };
        h.input.settings.proxyCore = "mihomo";
        h.input.profiles.files[0].selected = [choice];
        h.deps.readProfileSource = async () =>
            yaml.stringify({
                "proxy-groups": [{ name: "Auto", type: "url-test", proxies: ["fast", "manual"] }]
            });
        h.deps.clashApi.getProxies = async () => ({
            status: live ? 200 : 503,
            data: {
                proxies: {
                    GLOBAL: { name: "GLOBAL", type: "Selector" },
                    Auto: { name: "Auto", now: "fast", all: ["fast", "manual"], ...live }
                }
            }
        });
        const result = await h.apply(h.input);
        assert.deepEqual(result.warnings, [createTranslator(1).profileGroupWarning()]);
        assert.deepEqual(
            h.calls.filter(([op]) => op === "select"),
            []
        );
        assert.deepEqual(h.input.profiles.files[0].selected, [choice]);
    }
});

test("profile applies overrides, restores all groups then mode and stops TAP", async () => {
    const h = harness();
    h.input.profiles.files[0].selected = [
        { name: "missing", now: "bad" },
        { name: "ok", now: "DIRECT" }
    ];
    h.input.profiles.files[0].mode = "rule";
    assert.deepEqual(await h.apply(h.input), {
        success: true,
        coreState: "accepted",
        message: null,
        warnings: [createTranslator(1).profileGroupWarning()]
    });
    assert.deepEqual(
        h.calls.map((call) => call[0]),
        ["put", "setPayload", "setProvidersVisible", "select", "select", "switchMode", "resetDns", "stopTap"]
    );
    assert.equal(h.calls[0][1]["log-level"], "warning");
    assert.equal(h.calls[0][1].ipv6, false);
    assert.equal(h.calls[0][2].timeout, 60000);
    assert.equal(h.calls[1][1].ipv6, undefined);
});

test("a stale Script mode without script logic runs the declared rules on Mihomo without editing the source", async () => {
    const source = "mode: script\nrules: ['MATCH,DIRECT']";
    for (const proxyCore of ["clash", "mihomo"]) {
        const h = harness({ readProfileSource: async () => source });
        h.input.settings = { proxyCore };
        const result = await h.apply(h.input);
        assert.equal(result.success, true);
        assert.equal(h.calls[0][1].mode, proxyCore === "clash" ? "script" : "rule");
        assert.deepEqual(h.calls[0][1].rules, ["MATCH,DIRECT"]);
        assert.equal(result.warnings?.length ?? 0, proxyCore === "clash" ? 0 : 1);
        assert.equal(yaml.parse(source).mode, "script");
    }
});

test("compatibility checks the effective configuration before Core or system operations and reports only safe fields", async () => {
    for (const [proxyCore, config, expected] of [
        ["mihomo", { mode: "script", script: { code: "private-text" } }, /Script/],
        ["mihomo", { rules: ["SCRIPT,private-text,DIRECT"] }, /Script/],
        ["mihomo", { rules: ["script,private-text,DIRECT"] }, /Script/],
        ["mihomo", { "proxy-groups": [{ name: "private-text", type: "relay" }] }, /dialer-proxy/],
        ["mihomo", { rules: ["UID,1000,DIRECT"] }, /Linux/],
        ["mihomo", { proxies: [{ type: "ss", cipher: "dummy" }] }, /Shadowsocks/],
        ["clash", { proxies: [{ type: "ss", cipher: "2022-blake3-aes-128-gcm" }] }, /Shadowsocks/],
        ["clash", { proxies: [{ type: "ss", cipher: "chacha20" }] }, /Shadowsocks/],
        ["clash", { proxies: [{ type: "vmess", cipher: "aes-128-cfb" }] }, /VMess/],
        ["clash", { proxies: [{ type: "vless", network: "grpc", tls: false }] }, /TLS/],
        ["clash", { proxies: [{ type: "vmess", network: "h2" }] }, /TLS/],
        ["clash", { proxies: [{ type: "vless", uuid: "private-text" }] }, /UUID/],
        ["clash", { dns: { enable: true, nameserver: ["ts://private-text"] } }, /Tailscale/],
        ["clash", { dns: { "nameserver-policy": { "test.example": "et://private-text" } } }, /EasyTier/],
        ["mihomo", { "sub-rules": { branch: ["OR,((NETWORK,UDP),(UID,1000)),DIRECT"] } }, /Linux/],
        [
            "mihomo",
            { "proxy-groups": [{ name: "private-text", type: "select", "include-all-providers": true }] },
            /include-all-providers/
        ],
        ["clash", { proxies: [{ name: "private-text", type: "hysteria2" }] }, /hysteria2/],
        ["clash", { "rule-providers": { "private-text": { format: "mrs" } } }, /MRS/],
        ["clash", { rules: ["DOMAIN-WILDCARD,private-text,DIRECT"] }, /DOMAIN-WILDCARD/],
        ["clash", { rules: ["DOMAIN,private-text,PASS-RULE"] }, /PASS-RULE/],
        [
            "clash",
            { "proxy-groups": [{ name: "private-text", proxies: ["REJECT-DROP", "COMPATIBLE"] }] },
            /REJECT-DROP, COMPATIBLE/
        ],
        ["clash", { "proxy-groups": [{ "include-all": true }] }, /include-all/]
    ]) {
        const h = harness({ platform: "win32" });
        h.input.mixinEnabled = true;
        h.input.settings = { proxyCore, mixinText: yaml.stringify({ mixin: config }) };
        const result = await h.apply(h.input);
        assert.equal(result.coreState, "not-submitted");
        assert.match(result.message, expected);
        assert.doesNotMatch(result.message, /private-text/);
        assert.deepEqual(h.calls, []);
    }
});

test("Mihomo checks domain filters and Linux route sets against providers in the final Mixin", async () => {
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const rules = {
        office: { type: "inline", behavior: "ipcidr", payload: ["10.0.0.0/8"] },
        site: { type: "inline", behavior: "domain", payload: ["example.test"] }
    };
    const tun = { enable: true, "auto-redirect": true, "auto-route": true, "route-address-set": ["office"] };
    const dns = {
        enable: true,
        "enhanced-mode": "fake-ip",
        "fake-ip-filter-mode": "rule",
        "fake-ip-filter": ["RULE-SET,site, real-ip", "MATCH,fake-ip"]
    };
    const review = (extra = {}, platform = "linux") =>
        reviewCompatibility({ tun, dns, "rule-providers": rules, ...extra }, "mihomo", platform, createTranslator(1));
    assert.deepEqual(review().errors, []);
    assert.match(review({ tun: { ...tun, "auto-route": false } }).errors.join(" "), /auto-route/i);
    assert.match(review({ tun: { ...tun, "auto-route": undefined } }).errors.join(" "), /auto-route/i);
    assert.match(
        review({ tun: { ...tun, "route-exclude-address-set": ["site"] } }).errors.join(" "),
        /route-address-set/
    );
    assert.match(
        review({ dns: { ...dns, "fake-ip-filter": ["RULE-SET,office,real-ip"] } }).errors.join(" "),
        /Fake-IP/
    );
    assert.deepEqual(review({ tun: { ...tun, "route-address-set": ["missing"] } }, "win32").errors, []);
    assert.deepEqual(review({ tun: { ...tun, enable: false, "route-address-set": ["missing"] } }).errors, []);
    const h = harness({ readProfileSource: async () => yaml.stringify({ tun, dns, "rule-providers": rules }) });
    h.input.mixinEnabled = true;
    h.input.settings = {
        proxyCore: "mihomo",
        mixinText: yaml.stringify({ mixin: { "rule-providers": { site: rules.site } } })
    };
    const denied = await h.apply(h.input);
    assert.equal(denied.coreState, "not-submitted");
    assert.match(denied.message, /route-address-set/);
    assert.deepEqual(h.calls, []);
});

test("legacy profile loading preserves source CIDRs, blocks unsupported source matches and warns about extra listeners", async () => {
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const labels = createTranslator(1);
    const original = {
        rules: ["IP-CIDR,10.0.0.0/8,src, src,no-resolve", "IP-CIDR6,::1/128,REJECT,src", "DOMAIN,src,src", "MATCH,src"],
        listeners: [{ type: "http", name: "private-test" }]
    };
    const snapshot = structuredClone(original);
    const result = reviewCompatibility(original, "clash", "linux", labels);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.config.rules, [
        "SRC-IP-CIDR,10.0.0.0/8,src,no-resolve",
        "SRC-IP-CIDR,::1/128,REJECT",
        "DOMAIN,src,src",
        "MATCH,src"
    ]);
    assert.deepEqual(result.warnings, [labels.profileLegacyListeners(), labels.profileLegacySourceConverted()]);
    assert.deepEqual(original, snapshot);
    assert.equal(reviewCompatibility(original, "mihomo", "linux", labels).config, original);
    for (const type of ["GEOIP", "RULE-SET"]) {
        const h = harness();
        h.input.settings = {
            proxyCore: "clash",
            mixinText: yaml.stringify({ mixin: { rules: [type + ",private-test,DIRECT,no-resolve,src"] } })
        };
        h.input.mixinEnabled = true;
        assert.equal((await h.apply(h.input)).message, labels.profileLegacySourceUnsupported());
        assert.deepEqual(h.calls, []);
    }
});

test("external VMess defaults respect existing overrides, apply once, and reveal empty providers after 204", async () => {
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const labels = createTranslator(1);
    const original = {
        "proxy-providers": {
            "private-provider": {
                type: "file",
                path: "private.yaml",
                override: { "override-expr": [".udp = true"], tfo: true }
            }
        }
    };
    const raw = yaml.stringify(original);
    const { config } = reviewCompatibility(original, "mihomo", "linux", labels);
    const override = config["proxy-providers"]["private-provider"].override;
    assert.equal(override.tfo, true);
    assert.equal(override["override-expr"].length, 3);
    assert.equal(override["override-expr"][0], ".udp = true");
    assert.equal(reviewCompatibility(config, "mihomo", "linux", labels).config, config);
    assert.equal(reviewCompatibility(original, "clash", "linux", labels).config, original);
    assert.equal(yaml.stringify(original), raw);
    for (const [proxies, warning] of [
        [[], labels.providerNodesMissing({ total: 1 })],
        [null, labels.providerReadbackFailed()],
        [[{ name: "One" }], undefined]
    ]) {
        const h = harness({ readProfileSource: async () => raw });
        h.deps.clashApi.getProxyProviders = async () => {
            if (!proxies) throw Error("private-provider");
            return { status: 200, data: { providers: { "private-provider": { name: "private-provider", proxies } } } };
        };
        const result = await h.apply(h.input);
        assert.equal(result.coreState, "accepted");
        assert.equal(result.warnings?.[0], warning);
        assert.equal(h.calls.filter(([op]) => op === "put").length, 1);
    }
});

test("LAN readback failure marks the profile partial without retrying an accepted PUT", async () => {
    const h = harness({ readProfileSource: async () => "lan-allowed-ips: [127.0.0.1/32]" });
    let puts = 0;
    h.deps.clashApi.putConfig = async (body) => {
        puts++;
        assert.deepEqual(body.lan["lan-allowed-ips"], ["127.0.0.1/32"]);
        return { status: 204, data: { lanUnconfirmed: true } };
    };
    const result = await h.apply(h.input);
    assert.equal(puts, 1);
    assert.equal(result.coreState, "accepted");
    assert.equal(result.success, false);
    assert.deepEqual(result.failedEffects, ["lan"]);
    assert.ok(result.message.includes(createTranslator(1).profileLanFailed()));
});

test("advanced DNS and TUN displacement reports known fields only and handles in-place script Mixins", async () => {
    const source = yaml.stringify({
        tun: { mtu: 1400, device: "private-id", "exclude-interface": ["private-if"], "private-option": 3 },
        dns: {
            "fake-ip-range": "198.19.0.1/16",
            "cache-algorithm": "arc",
            "nameserver-policy": { "private-name": ["private-resolver"] }
        }
    });
    const network = { tun: { enable: true }, dns: { "nameserver-policy": { "private-name": ["private-resolver"] } } };
    for (const script of [true, false]) {
        const h = harness({
            readProfileSource: async () => source,
            runMixin: ({ content }) => {
                for (const key of Object.keys(content.tun)) delete content.tun[key];
                content.dns = network.dns;
                return content;
            }
        });
        if (script) {
            h.input.settings = { mixinType: 1, mixinCode: "local" };
            h.input.mixinEnabled = true;
        } else h.input.tunConfig = network;
        const text = (await h.apply(h.input)).warnings.join(" ");
        for (const key of [
            "tun.mtu",
            "tun.device",
            "tun.exclude-interface",
            "dns.fake-ip-range",
            "dns.cache-algorithm"
        ])
            assert.ok(text.includes(key));
        assert.doesNotMatch(text, /private|nameserver-policy/);
    }
});

test("Clash converts only singleton DNS policies for submission and warns about ignored network fields", async () => {
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const config = {
        tun: { enable: true, "strict-route": true },
        dns: {
            enable: true,
            nameserver: ["127.0.0.1"],
            "respect-rules": true,
            "proxy-server-nameserver": ["ts://private-text"],
            "direct-nameserver": ["easytier://private-text"],
            "proxy-server-nameserver-policy": { "private.test": "et://private-text" },
            "nameserver-policy": { "private.example": ["127.0.0.2"], "plain.example": "127.0.0.1" }
        }
    };
    const original = structuredClone(config);
    const result = reviewCompatibility(config, "clash", "win32", createTranslator(1));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.config.dns["nameserver-policy"], {
        "private.example": "127.0.0.2",
        "plain.example": "127.0.0.1"
    });
    assert.match(result.warnings.join(" "), /respect-rules/);
    assert.match(result.warnings.join(" "), /strict-route/);
    assert.doesNotMatch(result.warnings.join(" "), /private\.|private-text|127\.0\.0/);
    assert.deepEqual(config, original);
    config.dns["nameserver-policy"]["private.example"].push("127.0.0.3");
    const h = harness({ readProfileSource: async () => yaml.stringify(config) });
    h.input.settings.proxyCore = "clash";
    const resultOld = await h.apply(h.input);
    assert.equal(resultOld.coreState, "not-submitted");
    assert.match(resultOld.message, /nameserver-policy/);
    assert.deepEqual(h.calls, []);
    assert.equal(reviewCompatibility(config, "mihomo", "win32", createTranslator(1)).config, config);
});

test("Mihomo supplies missing VMess defaults after Mixin without modifying the original or explicit values", async () => {
    const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
    const first = { name: "node", type: "vmess", uuid: "custom" };
    const second = { ...first, name: "explicit", alterId: 42, cipher: "aes-128-gcm" };
    const lower = { ...first, name: "lower", alterid: 8, cipher: "auto" };
    const blank = { ...first, name: "blank", alterID: 7, Cipher: null };
    const upper = { ...first, name: "upper", AlterID: 3, CIPHER: "NONE" };
    const original = {
        proxies: [first, second, lower, blank, upper, { ...first, name: "empty", alterId: "", "alter-id": 5 }],
        "proxy-providers": { local: { type: "inline", payload: [{ ...first, "alter-id": 3, cipher: "" }] } }
    };
    const snapshot = structuredClone(original);
    const { config, warnings } = reviewCompatibility(original, "mihomo", "win32", createTranslator(1));
    assert.deepEqual(original, snapshot);
    assert.deepEqual(config.proxies, [
        { ...first, alterId: 0, cipher: "auto" },
        second,
        lower,
        { ...blank, cipher: "auto" },
        upper,
        { ...first, name: "empty", alterId: 5, "alter-id": 5, cipher: "auto" }
    ]);
    const legacy = reviewCompatibility(
        { proxies: [{ ...upper, uuid: "00000000-0000-4000-8000-000000000000" }] },
        "clash",
        "win32",
        createTranslator(1)
    );
    assert.deepEqual(legacy.errors, []);
    assert.match(legacy.warnings.join(" "), /AlterID/);
    assert.match(legacy.warnings.join(" "), /CIPHER/);
    assert.doesNotMatch(legacy.warnings.join(" "), /NONE|upper/);
    assert.deepEqual(config["proxy-providers"].local.payload, [
        { ...first, "alter-id": 3, alterId: 3, cipher: "auto" }
    ]);
    assert.match(warnings[0], /VMess/);
    assert.deepEqual(reviewCompatibility(config, "mihomo", "win32", createTranslator(1)).warnings, []);
    const h = harness();
    h.input.mixinEnabled = true;
    h.input.settings = { proxyCore: "mihomo", mixinText: yaml.stringify({ mixin: { proxies: [first] } }) };
    const result = await h.apply(h.input);
    assert.equal(result.success, true);
    assert.equal(h.calls[0][1].proxies[0].alterId, 0);
});

test("legacy Clash keeps working transports, reports ignored options and never logs node details", async () => {
    const node = {
        type: "vmess",
        name: "private-node",
        uuid: "00000000000040008000000000000000",
        network: "grpc",
        tls: true,
        "dialer-proxy": "private-proxy",
        "reality-opts": { value: "private-data" }
    };
    const h = harness({ readProfileSource: async () => yaml.stringify({ proxies: [node] }) });
    h.input.settings.proxyCore = "clash";
    const result = await h.apply(h.input);
    assert.equal(result.success, true);
    assert.deepEqual(h.calls[0][1].proxies, [node]);
    assert.match(result.warnings.join(" "), /dialer-proxy/);
    assert.doesNotMatch(result.warnings.join(" "), /private-/);
});

test("legacy profiles can retain inactive sub-rules and explicit members alongside include-all options", async () => {
    for (const flag of ["include-all", "include-all-proxies", "include-all-providers"]) {
        for (const explicit of [{ proxies: ["DIRECT"] }, { use: ["local"] }, { proxies: [], use: [] }]) {
            const config = {
                "proxy-providers": { local: { type: "file", path: "local.yaml" } },
                "proxy-groups": [{ name: "route", type: "select", [flag]: true, ...explicit }],
                rules: ["MATCH,route"],
                "sub-rules": { unused: ["NETWORK,TCP,PASS-RULE"] }
            };
            const h = harness({ readProfileSource: async () => yaml.stringify(config) });
            h.input.settings.proxyCore = "clash";
            const result = await h.apply(h.input);
            if (!explicit.use?.length && !explicit.proxies?.length) {
                assert.equal(result.coreState, "not-submitted");
                assert.match(result.message, /include-all/);
                assert.deepEqual(h.calls, []);
                continue;
            }
            assert.equal(result.success, true);
            assert.match(result.warnings.join(" "), /include-all/);
            assert.match(result.warnings.join(" "), /sub-rules/);
            assert.deepEqual(h.calls[0][1]["proxy-groups"], config["proxy-groups"]);
        }
    }
});

test("Clash accepts its own definitions of modern target names and explains the generated GLOBAL", async () => {
    const config = {
        proxies: [{ name: "PASS", type: "http", server: "127.0.0.1", port: 9000 }],
        "proxy-groups": [
            { name: "COMPATIBLE", type: "select", proxies: ["PASS"] },
            { name: "GLOBAL", type: "select", proxies: ["COMPATIBLE"] }
        ],
        rules: ["MATCH,PASS"]
    };
    const h = harness({ readProfileSource: async () => yaml.stringify(config) });
    h.input.settings.proxyCore = "clash";
    const result = await h.apply(h.input);
    assert.equal(result.success, true);
    assert.match(result.warnings[0], /GLOBAL/);
    assert.deepEqual(h.calls[0][1].rules, config.rules);
});

test("a saved group absent from both the applied profile and the live Core is skipped without rewriting preferences", async () => {
    const h = harness();
    const groups = Array.from({ length: 13 }, (_, i) => ({ name: `group-${i}`, type: "select" }));
    const names = ["GLOBAL", ...groups.map(({ name }) => name)];
    const saved = [...names, "missing"].map((name) => ({ name, now: "DIRECT" }));
    const profile = h.input.profiles.files[0];
    profile.selected = structuredClone(saved);
    profile.mode = "rule";
    h.deps.readProfileSource = async () => yaml.stringify({ "proxy-groups": groups });
    h.deps.clashApi.getProxies = async () => {
        h.calls.push(["get"]);
        const proxies = Object.fromEntries(names.map((name) => [name, { name, type: "Selector" }]));
        proxies.DIRECT = { name: "DIRECT", type: "Direct" };
        return { status: 200, data: { proxies } };
    };
    const result = await h.apply(h.input);
    assert.equal(result.success, true);
    assert.equal(result.warnings, undefined);
    assert.deepEqual(
        h.calls
            .filter(([op]) => ["put", "get", "select", "switchMode"].includes(op))
            .map(([op, name]) => (op === "select" ? name : op)),
        ["put", "get", ...names, "switchMode"]
    );
    assert.deepEqual(profile.selected, saved);

    groups.push({ name: "missing", type: "select" });
    h.calls.length = 0;
    assert.deepEqual((await h.apply(h.input)).warnings, [createTranslator(1).profileGroupWarning()]);
    assert.equal(
        h.calls.some(([op]) => op === "get"),
        false
    );
    assert.equal(h.calls.filter(([op]) => op === "select").length, 15);
});

function changedGroup({ group = {}, live = {}, global = {}, config = {}, status = 200, saved = "Primary" } = {}) {
    const h = harness();
    const choice = { name: saved, now: "Old" };
    h.input.profiles.files[0].selected = [choice, { name: "Other", now: "New" }];
    h.deps.readProfileSource = async () =>
        yaml.stringify({
            proxies: [{ name: "New" }],
            "proxy-groups": [
                { name: "Primary", type: "select", proxies: ["New"], ...group },
                { name: "Other", type: "select", proxies: ["New"] }
            ],
            ...config
        });
    h.deps.clashApi.getProxies = async () => {
        h.calls.push(["get"]);
        const selector = { type: "Selector", all: ["New"], now: "New" };
        return {
            status,
            data: {
                proxies: {
                    GLOBAL: { name: "GLOBAL", ...selector, ...global },
                    Primary: { name: "Primary", ...selector, ...live },
                    Other: { name: "Other", ...selector },
                    New: { name: "New", type: "Direct" },
                    ...(saved === "Primary" && { Old: { name: "Old", type: "Direct" } })
                }
            }
        };
    };
    h.deps.clashApi.selectProxy = async (name, now) => {
        h.calls.push(["select", name, now]);
        return { status: name === "Other" ? 204 : 400 };
    };
    return h;
}

test("a former selector cannot silently pin a Mihomo automatic group even without a usable snapshot", async () => {
    for (const type of ["url-test", "fallback"]) {
        for (const status of [200, 503]) {
            const h = changedGroup({
                group: { type, proxies: ["New", "Old"] },
                live: { type: type === "url-test" ? "URLTest" : "Fallback", fixed: "" },
                status
            });
            h.input.settings.proxyCore = "mihomo";
            const selected = structuredClone(h.input.profiles.files[0].selected);
            const result = await h.apply(h.input);
            assert.equal(result.success, true);
            assert.deepEqual(result.warnings, status === 200 ? undefined : [createTranslator(1).profileGroupWarning()]);
            assert.deepEqual(
                h.calls.filter(([op]) => op === "select"),
                [["select", "Other", "New"]]
            );
            assert.deepEqual(h.input.profiles.files[0].selected, selected);
        }
    }
});

test("only a confirmed obsolete choice is skipped without selecting a replacement or changing saved preferences", async () => {
    for (const setup of [
        {},
        { saved: "GLOBAL" },
        { saved: "GLOBAL", config: { "proxy-providers": {} } },
        { group: { type: "url-test" }, live: { type: "URLTest" }, core: "clash" },
        { group: { type: "load-balance" }, live: { type: "LoadBalance" } }
    ]) {
        const h = changedGroup(setup);
        h.input.settings.proxyCore = setup.core ?? "mihomo";
        const saved = structuredClone(h.input.profiles.files[0].selected);
        const result = await h.apply(h.input);
        assert.equal(result.success, true);
        assert.equal(result.warnings, undefined);
        assert.deepEqual(
            h.calls.filter(([op]) => op === "get" || op === "select"),
            [["get"], ["select", "Other", "New"]]
        );
        assert.deepEqual(h.input.profiles.files[0].selected, saved);
    }
});

test("providers, incomplete snapshots and a still selectable choice retain the real refusal", async () => {
    for (const setup of [
        { group: { use: ["feed"] } },
        { group: { use: {} } },
        { group: { "include-all": true } },
        { group: { "include-all-proxies": true } },
        { group: { "include-all-providers": true } },
        { saved: "GLOBAL", config: { "proxy-providers": { feed: {} } } },
        { saved: "GLOBAL", global: { all: ["Old", "New"] } },
        { group: { proxies: ["New", "Old"] } },
        { group: { type: "url-test" }, core: "clash" },
        { group: { type: "load-balance" } },
        { live: { all: ["New", "Old"] } },
        { live: { all: [] } },
        { live: { all: ["Other"], now: "Other" } },
        { live: { now: "" } },
        { live: { name: "Different" } },
        { status: 503 }
    ]) {
        const h = changedGroup(setup);
        h.input.settings.proxyCore = setup.core ?? "mihomo";
        const result = await h.apply(h.input);
        assert.deepEqual(result.warnings, [createTranslator(1).profileGroupWarning()], JSON.stringify(setup));
        assert.deepEqual(
            h.calls.filter(([op]) => op === "select"),
            [
                ["select", setup.saved || "Primary", "Old"],
                ["select", "Other", "New"]
            ]
        );
    }
});

test("incomplete evidence, live groups and other failed choices still report their restoration failures", async () => {
    const GLOBAL = { name: "GLOBAL", type: "Selector" };
    const active = { name: "active", type: "Selector" };
    const complete = { GLOBAL, active };
    for (const [reason, proxies] of [
        ["offline", null],
        ["error status", complete],
        ["empty", {}],
        ["incomplete", { GLOBAL }],
        ["malformed", { GLOBAL, active: {} }],
        ["still in Core", { ...complete, missing: { name: "missing", type: "Selector" } }],
        ["other failure", complete]
    ]) {
        const h = harness();
        h.deps.readProfileSource = async () => "proxy-groups: [{ name: active, type: select }]";
        h.input.profiles.files[0].selected = [
            { name: "missing", now: "DIRECT" },
            { name: "active", now: "removed" }
        ];
        h.deps.clashApi.getProxies = async () => {
            if (reason === "offline") throw Error("offline");
            return { status: reason === "error status" ? 500 : 200, data: { proxies } };
        };
        const calls = [];
        h.deps.clashApi.selectProxy = async (name) => {
            calls.push(name);
            return { status: name === "missing" ? 404 : reason === "other failure" ? 400 : 204 };
        };
        const result = await h.apply(h.input);
        assert.deepEqual(result.warnings, [createTranslator(1).profileGroupWarning()], reason);
        assert.deepEqual(calls, reason === "other failure" ? ["active"] : ["missing", "active"], reason);
    }
});

test("a group replaced by a plain node requires the same recognized type on disk and in the live table", async () => {
    for (const [configured, actual, skip] of [
        ["socks5", "Socks5", true],
        ["http", "Http", true],
        ["anytls", "AnyTLS", true],
        ["hysteria2", "Hysteria2", true],
        ["wireguard", "WireGuard", true],
        ["wireguard", "Wireguard", true],
        ["tuic", "Tuic", true],
        ["gost-relay", "GostRelay", true],
        ["ss", "Shadowsocks", true],
        ["anytls", "AnyTls", false],
        ["gostrelay", "GostRelay", false],
        ["wireguard", "URLTest", false],
        ["socks5", "Http", false],
        ["socks5", "Selector", false],
        ["unknown", "Unknown", false],
        ["select", "Selector", false]
    ]) {
        const h = harness();
        h.input.profiles.files[0].selected = [{ name: "former-group", now: "old" }];
        h.deps.readProfileSource = async () =>
            yaml.stringify({ proxies: [{ name: "former-group", type: configured }] });
        h.deps.clashApi.getProxies = async () => ({
            status: 200,
            data: {
                proxies: {
                    GLOBAL: { name: "GLOBAL", type: "Selector" },
                    "former-group": { name: "former-group", type: actual }
                }
            }
        });
        let writes = 0;
        h.deps.clashApi.selectProxy = async () => {
            writes++;
            return { status: 400 };
        };
        const result = await h.apply(h.input);
        assert.equal(writes, skip ? 0 : 1);
        assert.deepEqual(result.warnings, skip ? undefined : [createTranslator(1).profileGroupWarning()]);
    }
});

test("a failed or retired configuration cannot use a new group's snapshot to send choices", async () => {
    const h = harness();
    h.deps.readProfileSource = async () => "proxy-groups: [{ name: active, type: select }]";
    h.input.profiles.files[0].selected = [
        { name: "missing", now: "DIRECT" },
        { name: "active", now: "DIRECT" }
    ];
    let reads = 0;
    h.input.isCurrent = () => !reads;
    h.deps.clashApi.getProxies = async () => {
        reads++;
        throw Error("retired during lookup");
    };
    const put = h.deps.clashApi.putConfig;
    h.deps.clashApi.putConfig = async () => ({ status: 400 });
    assert.equal((await h.apply(h.input)).coreState, "rejected");
    assert.equal(reads, 0);
    h.deps.clashApi.putConfig = put;
    assert.equal((await h.apply(h.input)).superseded, true);
    assert.equal(reads, 1);
    assert.equal(
        h.calls.some(([op]) => op === "select"),
        false
    );
});

test("TUN creation and teardown share the bounded full-configuration deadline", async () => {
    for (const enabling of [true, false]) {
        const h = harness();
        h.input.tunConfig = enabling ? { tun: { enable: true, "auto-detect-interface": true } } : null;
        assert.equal((await h.apply(h.input)).success, true);
        assert.equal(h.calls.find((call) => call[0] === "put")[2].timeout, 60000);
    }
});

test("YAML and JavaScript Mixin activation and removal retain the full-configuration deadline without TUN or Providers", async () => {
    for (const mixinType of [0, 1]) {
        const h = harness({ runMixin: async ({ content }) => ({ ...content, dns: { enable: true } }) });
        h.input.settings = { mixinType, mixinText: "mixin:\n  dns: {enable: true}", mixinCode: "saved code" };
        for (const enabled of [true, false]) {
            h.input.mixinEnabled = enabled;
            assert.equal((await h.apply(h.input)).success, true);
            const [, config, options] = h.calls.filter((call) => call[0] === "put").at(-1);
            assert.equal(config.dns?.enable === true, enabled);
            assert.equal(config.tun, undefined);
            assert.equal(options.timeout, 60000);
        }
    }
});

test("unknown TAP installation status cannot silently disable an eligible TAP policy", async () => {
    const h = harness({
        platform: "win32",
        readProfileSource: async () => "interface-name: Ethernet\ndns: {enable: true, listen: ':53'}\nrules: []"
    });
    h.input.settings.legacyTapMode = "enabled";
    h.deps.effects.hasTap = async () => null;
    const result = await h.apply(h.input);
    assert.equal(result.success, false);
    assert.match(result.message, /TAP/);
    assert.deepEqual(h.calls, []);
});

test("TUN then async code mixin, secured HTTP providers and file aliases", async () => {
    const h = harness({
        platform: "darwin",
        compileMixin: () => ({
            async parse({ content, url, name }) {
                assert.equal(content.tun.enable, true);
                assert.equal(url, "");
                assert.equal(name, "one");
                return {
                    ...content,
                    "proxy-providers": {
                        http: { type: "http", url: "proxy", path: "original" },
                        alias: { type: "file", path: "original" }
                    },
                    "rule-providers": { rules: { "<<": { type: "http", url: "rules" }, path: "old" } }
                };
            }
        })
    });
    h.input.mixinEnabled = true;
    h.input.settings = { mixinType: 1, mixinCode: "code" };
    h.input.tunConfig = { tun: { enable: true, "dns-hijack": ["any:53"] } };
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(h.calls[0][2].timeout, 0);
    assert.equal(h.calls[0][1]["proxy-providers"].alias.path, "./providers/proxy/hashed-proxy.yaml");
    assert.equal(h.calls[0][1]["rule-providers"].rules.path, "./providers/rule/hashed-rules.yaml");
    assert.deepEqual(h.calls.find((c) => c[0] === "setDns")[1], ["8.8.8.8"]);
});

test("provider file aliases follow the right HTTP cache across path spellings and YAML anchors", async () => {
    const { createBrowserPath } = require("../../main/src/shared/core/runtime/browser-path");
    for (const platform of ["win32", "linux"]) {
        const win = platform === "win32",
            clashPath = win ? "D:/temp/data" : "/temp/data";
        const source = [
            "rule-template: &rules {type: http, url: list, behavior: domain, format: mrs, path: ./lists/all.mrs}",
            "proxy-providers:",
            "  local: {type: http, url: nodes, path: ./lists/all.mrs}",
            "  alias: {type: file, path: lists/all.mrs}",
            "rule-providers:",
            "  remote: *rules",
            "  alias: {type: file, path: lists/../lists/all.mrs, format: mrs, behavior: domain}",
            "  abs: {type: file, path: '" + clashPath + "/lists/all.mrs'}",
            "  case: {type: file, path: 'LISTS\\ALL.mrs'}",
            "  other: {type: file, path: ../lists/all.mrs}"
        ].join("\n");
        const h = harness({
            platform,
            clashPath,
            path: createBrowserPath({ platform, cwd: clashPath }),
            readProfileSource: async () => source
        });
        assert.equal((await h.apply(h.input)).success, true);
        const payload = h.calls[0][1],
            rules = payload["rule-providers"];
        assert.equal(payload["rule-template"].path, "./lists/all.mrs");
        assert.equal(payload["proxy-providers"].alias.path, "./providers/proxy/hashed-nodes.yaml");
        assert.equal(rules.remote.path, "./providers/rule/hashed-list.yaml");
        assert.equal(rules.alias.path, rules.remote.path);
        assert.equal(rules.abs.path, rules.remote.path);
        assert.equal(rules.case.path, win ? rules.remote.path : "LISTS\\ALL.mrs");
        assert.equal(rules.other.path, "../lists/all.mrs");
    }
});

test("YAML mixin overrides TUN; malformed optional mixin retains profile", async () => {
    const h = harness();
    h.input.mixinEnabled = true;
    h.input.tunConfig = { tun: { enable: true } };
    h.input.settings.mixinText = "mixin:\n  tun:\n    enable: false";
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(h.calls[0][1].tun.enable, false);
    h.input.settings.mixinText = "[invalid";
    assert.equal((await h.apply(h.input)).success, true);
});

test("saved legacy Mixin DNS filters are repaired in the applied payload without changing saved text", async () => {
    const h = harness();
    h.input.mixinEnabled = true;
    const text =
        'mixin:\n  dns:\n    enable: true\n    fake-ip-filter:\n      - " *.n.n.srv.nintendo.net"\n      - "custom.example"\n';
    h.input.settings.mixinText = text;
    assert.equal((await h.apply(h.input)).success, true);
    assert.deepEqual(h.calls[0][1].dns["fake-ip-filter"], ["*.n.n.srv.nintendo.net", "custom.example"]);
    assert.equal(h.input.settings.mixinText, text);
});

test("legacy DNS normalization preserves original objects and unrelated custom filters", () => {
    const input = { dns: { "fake-ip-filter": [" *.n.n.srv.nintendo.net", " custom.example", "/regex/", null] } };
    const normalized = normalizeLegacyDnsFilters(input);
    assert.deepEqual(normalized.dns["fake-ip-filter"], ["*.n.n.srv.nintendo.net", " custom.example", "/regex/", null]);
    assert.equal(input.dns["fake-ip-filter"][0], " *.n.n.srv.nintendo.net");
    assert.equal(normalizeLegacyDnsFilters(normalized), normalized);
});

test("rejected config cannot trigger DNS, TAP, menus or selection side effects", async () => {
    const h = harness({ clashApi: { putConfig: async () => ({ status: 400, data: { message: "invalid config" } }) } });
    assert.deepEqual(await h.apply(h.input), {
        success: false,
        coreState: "rejected",
        status: 400,
        message: createTranslator(1).profileSwitchStatus({ status: 400 })
    });
    assert.deepEqual(h.calls, []);
});

test("a missing or invalid reply leaves the submitted state unknown without publishing payload or diagnostics", async () => {
    for (const reply of [
        null,
        {},
        { status: "204" },
        { status: 0 },
        { status: 999 },
        { status: 204.5 },
        Error("private failure")
    ]) {
        let writes = 0;
        const h = harness({
            clashApi: {
                putConfig: async () => {
                    writes++;
                    if (reply instanceof Error) throw reply;
                    return reply;
                }
            }
        });
        const result = await h.apply(h.input);
        assert.equal(result.success, false);
        assert.equal(result.coreState, "unknown");
        assert.ok(result.message.includes(createTranslator(1).profileCoreUnknown()));
        assert.doesNotMatch(result.message, /private failure/);
        assert.equal(writes, 1);
        assert.deepEqual(h.calls, []);
    }
});

test("the empty YAML map reaches Core but whitespace, comments, scalars and lists never reach it", async () => {
    for (const source of ["", "   \n", "# comment\n", "null", "~", "5", "false", "plain", "[]", "- rule"]) {
        const h = harness({ readProfileSource: async () => source });
        const result = await h.apply(h.input);
        assert.equal(result.success, false);
        assert.equal(result.coreState, "not-submitted");
        assert.ok(result.message.includes(createTranslator(1).profileNotMapping()));
        assert.deepEqual(h.calls, []);
    }
    const valid = harness({ readProfileSource: async () => "{}" });
    assert.equal((await valid.apply(valid.input)).success, true);
    assert.equal(valid.calls.filter(([name]) => name === "put").length, 1);
});

test("an obsolete 204 acknowledges the original request without publishing into the new session", async () => {
    let current = true;
    const h = harness({
        clashApi: {
            putConfig: async () => {
                current = false;
                return { status: 204 };
            }
        }
    });
    h.input.isCurrent = () => current;
    const result = await h.apply(h.input);
    assert.equal(result.success, false);
    assert.equal(result.superseded, true);
    assert.equal(result.coreState, "accepted");
    assert.deepEqual(h.calls, []);
});

test("read, parse, mixin and transport failures return errors without applying side effects", async () => {
    const labels = createTranslator(1);
    const expected = [
        labels.profilePreparationFailed(),
        labels.profileInvalidYaml(),
        labels.profileNotMapping(),
        labels.mixinNotMapping(),
        labels.profileCoreUnknown()
    ];
    for (const [index, overrides] of [
        {
            readProfileSource: async () => {
                throw Error("missing file");
            }
        },
        { readProfileSource: async () => "[broken" },
        { readProfileSource: async () => "null" },
        { compileMixin: () => ({ parse: async () => null }) },
        {
            clashApi: {
                putConfig: async () => {
                    throw Error("offline");
                }
            }
        }
    ].entries()) {
        const h = harness(overrides);
        h.input.mixinEnabled = true;
        h.input.settings = { mixinType: 1, mixinCode: "code" };
        const result = await h.apply(h.input);
        assert.equal(result.success, false);
        assert.ok(result.message.startsWith(expected[index]), String(index));
        assert.doesNotMatch(result.message, /^Error:|missing file|offline/);
        assert.deepEqual(h.calls, []);
    }
});

test("invalid profile values, Mixin results and owned apply errors follow the current language", async () => {
    let language = 0,
        source;
    const labels = createTranslator(() => language);
    const h = harness({ getLanguage: () => labels, readProfileSource: async () => source });
    for (language of [0, 1, 0]) {
        for (source of ["invalid configuration", "null", "", "[]", "42"]) {
            assert.deepEqual(await h.apply(h.input), {
                success: false,
                coreState: "not-submitted",
                message: labels.profileApplyError({ reason: labels.profileNotMapping(), location: "" })
            });
            assert.deepEqual(h.calls, []);
        }
        source = "rules: []";
        h.input.profiles.index = 9;
        assert.equal(
            (await h.apply(h.input)).message,
            labels.profileApplyError({ reason: labels.selectedProfileMissing(), location: "" })
        );
        h.input.profiles.index = 0;
        h.input.mixinEnabled = true;
        h.input.settings = { mixinType: 1, mixinCode: "invalid mixin" };
        const mixin = harness({ getLanguage: () => labels, compileMixin: () => ({ parse: () => null }) });
        assert.equal(
            (await mixin.apply(h.input)).message,
            labels.profileApplyError({ reason: labels.mixinNotMapping(), location: "" })
        );
        h.input.mixinEnabled = false;
        const rejected = harness({
            getLanguage: () => labels,
            clashApi: { putConfig: async () => ({ status: 400, data: {} }) }
        });
        assert.equal((await rejected.apply(rejected.input)).message, labels.profileSwitchStatus({ status: 400 }));
    }
});

test("YAML errors preserve position, and private parser and core diagnostics stay out of the UI", async () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language);
        const parse = harness({ getLanguage: () => labels, readProfileSource: async () => "rules: [\n" });
        const error = (() => {
            try {
                yaml.parse("rules: [\n", { prettyErrors: true, strict: false });
            } catch (error) {
                return error;
            }
        })();
        const result = await parse.apply(parse.input);
        assert.ok(result.message.includes(labels.profileInvalidYaml()));
        assert.equal(result.coreState, "not-submitted");
        assert.equal(result.message.includes(error.message), false);
        assert.doesNotMatch(result.message, /rules: \[/);
        assert.ok(
            result.message.includes(
                labels.profileErrorLocation({ line: error.linePos[0].line, column: error.linePos[0].col })
            )
        );
        assert.deepEqual(parse.calls, []);
        const raw = "core-specific validation diagnostic";
        const core = harness({
            getLanguage: () => labels,
            clashApi: { putConfig: async () => ({ status: 400, data: { message: raw } }) }
        });
        assert.deepEqual(await core.apply(core.input), {
            success: false,
            coreState: "rejected",
            status: 400,
            message: labels.profileSwitchStatus({ status: 400 })
        });
        assert.deepEqual(core.calls, []);
    }
});

test("no selection stops old TAP; missing selected entry is reported", async () => {
    const h = harness();
    h.input.profiles.index = -1;
    assert.deepEqual(await h.apply(h.input), { success: false, coreState: "not-submitted", message: null });
    assert.deepEqual(h.calls, [["stopTap", undefined]]);
    h.input.profiles.index = 9;
    assert.match((await h.apply(h.input)).message, /does not exist/);
});

test("Windows TUN requires an interface unless automatic detection is enabled", async () => {
    const h = harness({ platform: "win32" });
    h.deps.effects.detectInterface = () => "";
    h.input.tunConfig = { tun: { enable: true } };
    assert.equal((await h.apply(h.input)).message, "missing TUN interface");
    assert.deepEqual(h.calls, []);
    h.input.tunConfig.tun["auto-detect-interface"] = true;
    assert.equal((await h.apply(h.input)).success, true);
});

test("Windows TAP DNS listener activates TAP after a successful apply", async () => {
    const h = harness({
        platform: "win32",
        readProfileSource: async () => "dns:\n  enable: true\n  listen: 0.0.0.0:53"
    });
    h.deps.effects.hasTap = () => true;
    h.input.settings.legacyTapMode = "enabled";
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(h.calls[0][1]["interface-name"], "eth0");
    assert.equal(h.calls.at(-1)[0], "startTap");
});

test("explicit legacy TAP opt-out skips adapter detection and stops TAP without changing DNS", async () => {
    const h = harness({ platform: "win32", readProfileSource: async () => "dns:\n  enable: true\n  listen: :53" });
    h.input.settings.legacyTapMode = "disabled";
    h.deps.effects.hasTap = () => assert.fail("opt-out must not query installed adapters");
    h.deps.effects.detectInterface = () => assert.fail("opt-out must not detect a route");
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(h.calls[0][1].dns.listen, ":53");
    assert.equal(h.calls.at(-1)[0], "stopTap");
});

test("DNS hijacks preserve supported IPv4 and any forms", () => {
    assert.deepEqual(dnsHijackAddresses(["any:53", "1.1.1.1", "2.2.2.2:53", "3.3.3.3:54", "example:53"]), [
        "8.8.8.8",
        "1.1.1.1",
        "2.2.2.2"
    ]);
});

test("DNS sync accepts protocol prefixes and IPv6 but rejects malformed, non-DNS and duplicate targets", async () => {
    const listeners = [
        "udp://any:53",
        "tcp://0.0.0.0:53",
        "tcp://[::1]:53",
        "[0:0:0:0:0:0:0:1]:53",
        "2001:db8::1",
        "udp://[::1]:5353",
        "[::]:53",
        "ftp://1.2.3.4:53",
        "1.1.1.1.foo",
        "x1.2.3.4",
        "300.9.9.9:53",
        "1.2.3.4:53:81",
        "[::1]/x:53",
        null
    ];
    assert.deepEqual(dnsHijackAddresses(listeners), ["8.8.8.8", "::1", "2001:db8::1"]);
    assert.deepEqual(dnsHijackAddresses(listeners, true), ["8.8.8.8"]);
    const h = harness({
        platform: "darwin",
        readProfileSource: async () =>
            yaml.stringify({ tun: { enable: true, "auto-detect-interface": true, "dns-hijack": listeners } })
    });
    assert.equal((await h.apply(h.input)).success, true);
    assert.deepEqual(h.calls.find(([key]) => key === "setDns")[1], ["8.8.8.8", "::1", "2001:db8::1"]);
});

test("Mihomo reports displaced network settings by key and checks DNS dependencies after Mixin", async () => {
    const h = harness({
        readProfileSource: async () =>
            yaml.stringify({
                tun: { stack: "mixed", "strict-route": true },
                dns: { "respect-rules": true, "proxy-server-nameserver": ["private.resolver.test"] }
            })
    });
    h.input.tunConfig = {
        tun: { enable: true, stack: "gvisor", "auto-detect-interface": true },
        dns: { enable: true }
    };
    h.input.mixinEnabled = true;
    h.input.settings.mixinText =
        "mixin: {tun: {enable: true, stack: mixed, auto-detect-interface: true}, dns: {respect-rules: true}}";
    const denied = await h.apply(h.input);
    assert.equal(denied.success, false);
    assert.match(denied.message, /proxy-server-nameserver/);
    assert.deepEqual(h.calls, []);
    h.input.settings.mixinText = "mixin: {tun: {enable: true, stack: mixed, auto-detect-interface: true}}";
    const applied = await h.apply(h.input);
    assert.equal(applied.success, true);
    const warning = applied.warnings.join(" ");
    assert.match(warning, /tun.strict-route/);
    assert.match(warning, /dns.proxy-server-nameserver/);
    assert.doesNotMatch(warning, /private|tun.stack/);
    assert.equal(h.calls.find(([key]) => key === "put")[1].tun.stack, "mixed");
});

test("absent TAP prepares the authorized physical interface but never starts an absent adapter", async () => {
    const h = harness({
        platform: "win32",
        readProfileSource: async () => "dns:\n  enable: true\n  listen: 0.0.0.0:53"
    });
    h.input.settings.legacyTapMode = "enabled";
    h.deps.effects.hasTap = async () => false;
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(h.calls.at(-1)[0], "stopTap");
    assert.equal(h.calls[0][1]["interface-name"], "eth0");
    assert.equal(
        h.calls.some((call) => call[0] === "startTap"),
        false
    );
});

test("an authorized profile still loads offline when TAP is absent and there is no upstream interface", async () => {
    const h = harness({ platform: "win32", readProfileSource: async () => "dns:\n  enable: true\n  listen: ':53'" });
    h.input.settings.legacyTapMode = "enabled";
    h.deps.effects.hasTap = async () => false;
    h.deps.effects.detectInterface = async () => null;
    assert.equal((await h.apply(h.input)).success, true);
    assert.equal(
        h.calls.some((call) => call[0] === "startTap"),
        false
    );
    assert.equal(h.calls[0][1]["interface-name"], undefined);
});

test("macOS DNS set and reset failures preserve any previous ownership and keep accepted Core distinct", async () => {
    for (const operation of ["setDns", "resetDns"]) {
        for (const failure of [false, Error("private DNS failure")]) {
            const h = harness({ platform: "darwin" });
            if (operation === "setDns") h.input.tunConfig = { tun: { enable: true, "dns-hijack": ["any:53"] } };
            h.deps.effects[operation] = async () => {
                if (failure instanceof Error) throw failure;
                return failure;
            };
            const result = await h.apply(h.input);
            assert.equal(result.success, false);
            assert.equal(result.coreState, "accepted");
            assert.equal(result.coreApplied, true);
            assert.deepEqual(result.failedEffects, ["dns"]);
            assert.ok(result.message.includes(createTranslator(1).profileDnsFailed()));
            assert.doesNotMatch(result.message, /private DNS/);
            assert.ok(!h.calls.some(([name]) => name === "setDnsChanged"));
            assert.equal(h.calls.at(-1)[0], "stopTap");
        }
    }
    const h = harness({ platform: "darwin" });
    h.input.tunConfig = { tun: { enable: true, "dns-hijack": ["any:53"] } };
    assert.equal((await h.apply(h.input)).success, true);
    assert.deepEqual(
        h.calls.find(([name]) => name === "setDnsChanged"),
        ["setDnsChanged", true]
    );
});

test("macOS DNS ownership is never claimed on Linux or Windows and DHCP dispatch is best effort", async () => {
    for (const platform of ["linux", "win32"]) {
        for (const dispatch of [true, false, Error("private DHCP")]) {
            const h = harness({ platform });
            h.input.tunConfig = { tun: { enable: true, stack: "system", "dns-hijack": ["any:53"] } };
            let requests = 0;
            h.deps.effects.renewDhcp = async () => {
                requests++;
                if (dispatch instanceof Error) throw dispatch;
                return dispatch;
            };
            const result = await h.apply(h.input);
            assert.equal(result.success, true);
            assert.equal(requests, platform === "win32" ? 1 : 0);
            assert.ok(!h.calls.some(([name]) => name === "setDns" || name === "setDnsChanged"));
            const warnings =
                platform === "win32" && dispatch !== true ? [createTranslator(1).profileDhcpWarning()] : [];
            assert.deepEqual(result.warnings || [], warnings);
        }
    }
});

test("saved groups are optional, but a failed mode PATCH cannot become a completed apply", async () => {
    for (const mode of [true, false, Error("private mode failure")]) {
        const h = harness();
        const groups = [];
        h.input.profiles.files[0].mode = "rule";
        h.input.profiles.files[0].selected = ["missing", "rejected", "good"].map((name) => ({ name, now: "DIRECT" }));
        h.deps.clashApi.selectProxy = (name) => {
            groups.push(name);
            if (name === "rejected") throw Error("private group");
            return { status: name === "good" ? 204 : 404 };
        };
        h.deps.effects.switchMode = async () => {
            if (mode instanceof Error) throw mode;
            return mode;
        };
        const result = await h.apply(h.input);
        assert.deepEqual(groups, ["missing", "rejected", "good"]);
        assert.equal(result.success, mode === true);
        assert.equal(result.coreState, "accepted");
        assert.deepEqual(result.warnings, [createTranslator(1).profileGroupWarning()]);
        assert.equal(h.calls.at(-1)[0], "stopTap");
        if (mode !== true) {
            assert.deepEqual(result.failedEffects, ["mode"]);
            assert.ok(result.message.includes(createTranslator(1).profileModeFailed()));
            assert.doesNotMatch(result.message, /private/);
        }
    }
});

test("a non-success group reply alone is a warning and a late mode cannot complete the request", async () => {
    const h = harness();
    h.input.profiles.files[0].selected = [{ name: "group", now: "DIRECT" }];
    h.deps.clashApi.selectProxy = async () => ({ status: 400 });
    const applied = await h.apply(h.input);
    assert.equal(applied.success, true);
    assert.deepEqual(applied.warnings, [createTranslator(1).profileGroupWarning()]);
    let current = true;
    h.input.isCurrent = () => current;
    h.input.profiles.files[0].mode = "global";
    h.deps.effects.switchMode = async () => {
        current = false;
        return true;
    };
    h.calls.length = 0;
    const retired = await h.apply(h.input);
    assert.equal(retired.success, false);
    assert.equal(retired.superseded, true);
    assert.equal(retired.coreState, "accepted");
    assert.ok(!h.calls.some(([name]) => name === "stopTap" || name === "resetDns"));
});

test("a late DNS reply cannot change a newer session's ownership flag", async () => {
    for (const operation of ["setDns", "resetDns"]) {
        const h = harness({ platform: "darwin" });
        let current = true;
        h.input.isCurrent = () => current;
        if (operation === "setDns") h.input.tunConfig = { tun: { enable: true, "dns-hijack": ["any:53"] } };
        h.deps.effects[operation] = async () => {
            current = false;
            return true;
        };
        const result = await h.apply(h.input);
        assert.equal(result.superseded, true);
        assert.equal(result.coreState, "accepted");
        assert.ok(!h.calls.some(([name]) => name === "setDnsChanged" || name === "stopTap"));
    }
});

test("a refused TAP start or stop cannot report a completed apply", async () => {
    for (const operation of ["startTap", "stopTap"]) {
        for (const response of [false, Error("private adapter diagnostic"), null]) {
            const h = harness({
                platform: "win32",
                readProfileSource: async () => "interface-name: Ethernet\ndns: {enable: true, listen: ':53'}"
            });
            h.input.settings.legacyTapMode = "enabled";
            h.deps.effects.hasTap = async () => operation === "startTap";
            h.deps.effects[operation] = async () => {
                if (response instanceof Error) throw response;
                return response;
            };
            const result = await h.apply(h.input);
            assert.equal(result.coreState, "accepted");
            if (operation === "stopTap" && response === null) {
                assert.equal(result.success, true);
                continue;
            }
            assert.equal(result.success, false);
            assert.equal(result.coreApplied, true);
            assert.equal(!!result.tapFailed, operation === "startTap");
            assert.deepEqual(result.failedEffects, [operation === "startTap" ? "tap-start" : "tap-stop"]);
            assert.match(result.message, operation === "startTap" ? /TAP could not start/ : /TAP could not stop/);
            assert.doesNotMatch(result.message, /private adapter/);
        }
    }
});

test("missing General configuration does not prevent applying a valid profile", async () => {
    const h = harness();
    h.input.confData = null;
    assert.equal((await h.apply(h.input)).success, true);
});

test("Windows profiles without a DNS listener skip synchronous TAP discovery", async () => {
    const h = harness({ platform: "win32" });
    h.deps.effects.hasTap = () => {
        throw Error("must not query adapters");
    };
    assert.equal((await h.apply(h.input)).success, true);
});

test("profile timing separates preparation, core application and network effects without configuration data", async () => {
    const timings = [];
    const h = harness({ onTiming: (...args) => timings.push(args) });
    assert.equal((await h.apply(h.input)).success, true);
    assert.deepEqual(
        timings.map(([name]) => name),
        ["prepare", "core-config", "network-effects", "total"]
    );
    assert.ok(timings.every(([, ms]) => Number.isFinite(ms) && ms >= 0));
});

test("a failed timing sink cannot change a successful apply", async () => {
    const h = harness({
        onTiming: () => {
            throw Error("logger unavailable");
        }
    });
    assert.equal((await h.apply(h.input)).success, true);
});

test("renderer interface discovery suppresses only its own watcher flush and releases on failure", async () => {
    const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
    for (const fail of [false, true]) {
        const model = {
            profilesPath: "temporary",
            profiles: { index: 0, files: [{ time: "one" }] },
            settings: {},
            confData: {},
            menuItems: [],
            clashApi: { putConfig: async () => ({ status: 204 }) },
            async detectInterfaceName() {
                assert.equal(this.isDetectingProfileInterface, true);
                if (fail) throw Error("discovery failed");
                this.finalInterfaceName = "test-adapter";
            },
            async $nextTick() {
                assert.equal(this.isDetectingProfileInterface, true);
            },
            setCurrentProfilePayload() {},
            setMenuItems() {},
            killSpawned() {}
        };
        const result = await refreshProfile(model, {
            platform: "win32",
            path,
            yaml,
            readProfileSource: async () => "tun:\n  enable: true\n",
            profileNetworkEffects: {},
            messages: {}
        });
        assert.equal(result.success, !fail);
        assert.equal(model.isDetectingProfileInterface, false);
    }
});

test("renderer refreshes retire obsolete async mixins and recover after the latest apply fails", async () => {
    const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
    let release;
    let started;
    const entered = new Promise((resolve) => {
        started = resolve;
    });
    let count = 0;
    const payloads = [];
    const model = {
        profilesPath: "temporary",
        profiles: { index: 0, files: [{ time: "one" }] },
        settings: { mixinType: 1, mixinCode: "mixin" },
        isMixinEnable: true,
        menuItems: [],
        confData: {},
        clashApi: {
            async putConfig(body) {
                payloads.push(yaml.parse(body.payload));
                return { status: 204 };
            }
        },
        setCurrentProfilePayload() {},
        setMenuItems() {},
        resetDNS() {},
        killSpawned() {}
    };
    const dependencies = {
        platform: "linux",
        readProfileSource: async () => "rules: []",
        path,
        yaml,
        messages: { providers: "Providers" },
        compileMixin: () => ({
            async parse({ content }) {
                const number = ++count;
                if (number === 1) {
                    started();
                    await new Promise((resolve) => {
                        release = resolve;
                    });
                }
                if (number === 2) throw Error("mixin failed");
                return { ...content, number };
            }
        })
    };
    const first = refreshProfile(model, dependencies);
    await entered;
    const second = refreshProfile(model, dependencies);
    const third = refreshProfile(model, dependencies);
    const { readStableProfileState } = require("../../main/src/shared/core/network/profile-refresh-state");
    let selectionRead = false;
    const reading = readStableProfileState(model.clashApi, async () => {
        selectionRead = true;
        return payloads.at(-1)?.number || 0;
    });
    await Promise.resolve();
    assert.equal(selectionRead, false);
    assert.equal(count, 1);
    release();
    const results = await Promise.all([first, second, third]);
    assert.deepEqual(
        results.map((value) => value.success),
        [false, false, false]
    );
    assert.deepEqual(
        results.map((value) => value.superseded === true),
        [true, true, false]
    );
    assert.equal(results[2].coreState, "not-submitted");
    assert.ok(results[2].message.includes(createTranslator(1).profilePreparationFailed()));
    assert.doesNotMatch(results[2].message, /mixin failed/);
    assert.deepEqual(payloads, []);
    assert.equal(await reading, 0);
    assert.equal((await refreshProfile(model, dependencies)).success, true);
    assert.deepEqual(
        payloads.map((value) => value.number),
        [3]
    );
});
