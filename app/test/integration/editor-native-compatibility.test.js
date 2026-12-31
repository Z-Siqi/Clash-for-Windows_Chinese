"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { copyNativeBinary, removeNativeFixture } = require("../fixtures/copy-native-binary");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const draggable = require("vuedraggable");
const yaml = require("../../main/node_modules/yaml");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { createRuleEditor } = require("../../main/src/renderer/features/profiles/rule-editor-page");
const { buildProxyConfig } = require("../../main/src/renderer/features/profiles/proxy-editor-config");
const { parseRule, serializeRule, ruleExample } = require("../../main/src/renderer/features/profiles/rule-syntax");
const { replaceReferences, removeReferences } = require("../../main/src/renderer/features/profiles/profile-references");
const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
const { ProfileDocumentSession } = require("../../main/src/renderer/features/profiles/profile-document-session");
const { builtinProxyTargets } = require("../../main/src/shared/core/clash-core/core-capabilities");
const { resolveCoreBinaryPath } = require("../../main/src/shared/core/clash-core/core-selection");

const directories = {
    "win32:x64": "win-x64",
    "win32:arm64": "win-arm64",
    "linux:x64": "linux-x64",
    "linux:arm64": "linux-arm64",
    "darwin:x64": "darwin-x64",
    "darwin:arm64": "darwin-arm64"
};
const directory = directories[`${process.platform}:${process.arch}`];
const root = path.resolve(__dirname, "../../..");

function validateMihomoSections(validate) {
    const {
        sections,
        openSection,
        applySection
    } = require("../../main/src/renderer/features/profiles/profile-section-policy");
    let config = {
        "proxy-groups": [{ name: "Auto", type: "select", use: ["nodes"] }],
        rules: ["RULE-SET,sites,Auto", "MATCH,DIRECT"]
    };
    for (const [key, name, edits] of [
        ["sniffer", "", { enable: "true", sniff: "TLS: {ports: [443]}\nHTTP: {ports: [80]}\nQUIC: {ports: [443]}" }],
        [
            "geodata",
            "",
            { "geo-auto-update": "false", "geox-url.mmdb": "http://127.0.0.1:1/unused", "geo-update-interval": "48" }
        ],
        ["lan", "", { "lan-allowed-ips": "[127.0.0.1/32]", "lan-disallowed-ips": "[192.0.2.0/24]" }],
        [
            "proxy-providers",
            "nodes",
            {
                type: "inline",
                payload: "- {name: Local, type: http, server: 127.0.0.1, port: 1234}",
                "health-check": "enable: false",
                override: "tfo: true"
            }
        ],
        ["rule-providers", "sites", { type: "inline", payload: "- example.test" }],
        ["listeners", "incoming", { port: "18345", proxy: "Auto", options: "udp: true" }]
    ]) {
        const draft = openSection(
            config,
            sections.find((section) => section.key === key),
            null,
            yaml
        );
        draft.name = name;
        Object.assign(draft.inputs, edits);
        const result = applySection(config, draft, yaml);
        assert.ok(result.config, result.invalid);
        config = result.config;
    }
    validate(config);
}

function validateMihomoRules(home, validate) {
    // GeoSiteList with a single CN entry for fixture.test. A local MMDB
    // suffices for parsing ASN rules. No address lookup is performed here.
    fs.writeFileSync(
        path.join(home, "GeoSite.dat"),
        Buffer.from("\x0a\x16\x0a\x02CN\x12\x10\x08\x02\x12\x0cfixture.test", "ascii")
    );
    fs.copyFileSync(path.join(home, "Country.mmdb"), path.join(home, "ASN.mmdb"));
    fs.writeFileSync(path.join(home, "domains.txt"), "fixture.test\n");
    const noDownload = "http://127.0.0.1:0/unused";
    const config = {
        "geox-url": { mmdb: noDownload, geoip: noDownload, geosite: noDownload, asn: noDownload },
        "rule-providers": { local: { type: "file", behavior: "domain", format: "text", path: "./domains.txt" } },
        "sub-rules": { branch: ["MATCH,Auto"] },
        "proxy-groups": [{ name: "Auto", type: "select", proxies: ["DIRECT"] }],
        rules: []
    };
    const editor = createRuleEditor({
        platform: process.platform,
        defineComponent,
        Vuex: { mapGetters: () => ({}) },
        getLanguage: () => createTranslator(1),
        yaml,
        profileFiles: { readProfile: async () => yaml.stringify(config) }
    });
    const modal = mountView(editor.components.RuleAlterView, {
        props: { profileName: "config.yaml", branchNames: ["branch"] },
        globals: { $store: { state: { app: { profilesPath: home, settings: { proxyCore: "mihomo" } } } } }
    });
    const form = modal.vm;
    try {
        assert.equal(form.ruleTypes.length, process.platform === "linux" ? 37 : 36);
        for (const kind of form.ruleTypes) {
            form.chooseType(kind);
            form.content = kind.endsWith("-REGEX") ? "^a{1,3}$" : ruleExample(kind);
            form.selectedGroup = kind === "SUB-RULE" ? "branch" : "Auto";
            if (kind === "IP-CIDR") form.params = "no-resolve";
            if (kind === "RULE-SET") form.params = "src";
            form.inputDone();
            assert.equal(form.invalid, false, kind);
            const rule = serializeRule(modal.emitted("done").at(-1)[0]);
            assert.equal(rule, form.preview);
            config.rules.push(rule);
        }
        for (const kind of ["AND", "OR"]) {
            form.chooseType(kind);
            form.content = "(NETWORK,TCP),(DST-PORT,443)";
            form.selectedGroup = "Auto";
            form.inputDone();
            assert.equal(form.invalid, false);
            config.rules.push(serializeRule(modal.emitted("done").at(-1)[0]));
        }
        for (const kind of ["AND", "OR", "NOT", "SUB-RULE"]) {
            for (const pattern of ["foo\\([)]", "foo[(]\\)"]) {
                form.chooseType(kind);
                const condition = "(DOMAIN-REGEX," + pattern + ")";
                form.content =
                    kind === "SUB-RULE"
                        ? condition
                        : kind === "NOT"
                          ? "(" + condition + ")"
                          : "(" + condition + ",(NETWORK,TCP))";
                form.selectedGroup = kind === "SUB-RULE" ? "branch" : "Auto";
                form.inputDone();
                assert.equal(form.invalid, false, kind);
                config.rules.push(serializeRule(modal.emitted("done").at(-1)[0]));
            }
        }
    } finally {
        modal.unmount();
    }
    validate(config);
    replaceReferences(config, "Auto", "Renamed");
    config["proxy-groups"][0].name = "Renamed";
    assert.ok(config.rules.every((rule) => !rule.includes("Auto")));
    assert.deepEqual(config["sub-rules"].branch, ["MATCH,Renamed"]);
    validate(config);
    const retained = config.rules.filter((line) => line.startsWith("SUB-RULE,"));
    assert.equal(retained.length, 3);
    assert.ok(retained.every((rule) => rule.endsWith(",branch")));
    removeReferences(config, "Renamed");
    assert.deepEqual(config.rules, retained);
    assert.deepEqual(config["sub-rules"].branch, []);
}

for (const coreType of ["clash", "mihomo"]) {
    test(
        `${coreType}: graphical edits preserve native-valid plugins, providers and rule semantics`,
        {
            skip: !directory && `unsupported host ${process.platform}/${process.arch}`
        },
        async (t) => {
            const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-editor-native-"));
            t.after(() => removeNativeFixture(home));
            const binary = copyNativeBinary(
                resolveCoreBinaryPath({
                    path,
                    filesPath: path.join(root, "app/build/native", directory, "static/files"),
                    coreType
                }),
                home
            );
            fs.copyFileSync(
                path.join(root, "app/build/native/win-x64/static/files/default/Country.mmdb"),
                path.join(home, "Country.mmdb")
            );
            fs.writeFileSync(
                path.join(home, "provider.yaml"),
                yaml.stringify({ proxies: [{ name: "provider-node", type: "http", server: "127.0.0.1", port: 1234 }] })
            );
            function validate(config) {
                const file = path.join(home, "config.yaml");
                fs.writeFileSync(file, typeof config === "string" ? config : yaml.stringify(config));
                const result = spawnSync(binary, ["-t", "-d", home, "-f", file], {
                    encoding: "utf8",
                    windowsHide: true,
                    timeout: 15000
                });
                assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
            }
            let saved;
            const merged = [
                "base: &defaults {type: http, server: 127.0.0.1, port: 19756}  # shared",
                "",
                "proxies:",
                ...Array.from({ length: 150 }, (_, index) => "  - {<<: *defaults, name: node-" + index + "}"),
                "rules: ['MATCH,node-149']"
            ].join("\n");
            const docs = new ProfileDocumentSession({
                codec: yaml,
                repository: {
                    readProfile: () => merged,
                    writeProfile: (_dir, _file, source) => {
                        saved = source;
                    }
                }
            });
            const view = { profilesPath: home, profileName: "many.yaml" };
            const many = await docs.read(view);
            assert.equal(many.proxies.length, 150);
            assert.equal(await docs.write(view, many), true);
            assert.equal(saved, merged);
            validate(saved);
            many.proxies[14].port = 5432;
            many.proxies[149].name = "edited";
            many.rules[0] = "MATCH,edited";
            assert.equal(await docs.write(view, many), true);
            assert.equal(saved, merged.replace("node-14}", "node-14, port: 5432}").replaceAll("node-149", "edited"));
            validate(saved);
            const { profileConfig } = require("../../main/src/renderer/features/profiles/profile-config-reader");
            const empty = {
                proxies: null,
                "proxy-groups": [{ name: "Empty", type: "select", proxies: ["DIRECT"], use: null }],
                rules: null,
                "sub-rules": { branch: null },
                "proxy-providers": null,
                "rule-providers": null,
                listeners: null,
                tunnels: null
            };
            validate(empty);
            validate(profileConfig(empty));
            const dnsPolicy = {
                dns: { enable: true, nameserver: ["127.0.0.1"], "nameserver-policy": { "example.test": ["127.0.0.2"] } }
            };
            const network = reviewCompatibility(dnsPolicy, coreType, process.platform, createTranslator(1));
            assert.deepEqual(network.errors, []);
            assert.equal(Array.isArray(network.config.dns["nameserver-policy"]["example.test"]), coreType === "mihomo");
            validate(network.config);
            dnsPolicy.dns["nameserver-policy"]["example.test"].push("127.0.0.3");
            const multiple = reviewCompatibility(dnsPolicy, coreType, process.platform, createTranslator(1));
            if (coreType === "mihomo") validate(multiple.config);
            else assert.match(multiple.errors.join(" "), /nameserver-policy/);
            for (const scheme of ["ts", "tailscale", "et", "easytier"]) {
                const overlay = { dns: { enable: true, nameserver: [scheme + "://from"] } };
                replaceReferences(overlay, "from", "新节点");
                assert.deepEqual(overlay.dns.nameserver, [scheme + "://新节点"]);
                const review = reviewCompatibility(overlay, coreType, process.platform, createTranslator(1));
                if (coreType === "mihomo") {
                    assert.deepEqual(review.errors, []);
                    validate(review.config);
                } else assert.match(review.errors.join(" "), /Tailscale/);
            }
            validate({
                dns: {
                    enable: true,
                    nameserver: ["127.0.0.1"],
                    "direct-nameserver": ["et://local"],
                    "proxy-server-nameserver": ["ts://local"]
                }
            });
            const legacyVmess = {
                proxies: [
                    {
                        name: "old",
                        type: "vmess",
                        server: "127.0.0.1",
                        port: 23456,
                        uuid: "00000000-0000-4000-8000-000000000000"
                    }
                ],
                rules: ["MATCH,old"]
            };
            const normalized = reviewCompatibility(legacyVmess, coreType, process.platform, createTranslator(1));
            assert.deepEqual(normalized.errors, []);
            assert.equal(normalized.config.proxies[0].alterId, coreType === "mihomo" ? 0 : undefined);
            assert.equal(normalized.config.proxies[0].cipher, coreType === "mihomo" ? "auto" : undefined);
            validate(normalized.config);
            assert.ok(!("alterId" in legacyVmess.proxies[0]));
            const aliases = {
                proxies: [
                    { ...legacyVmess.proxies[0], alterID: 3, Cipher: null },
                    { ...legacyVmess.proxies[0], name: "variant", alterid: 1, CIPHER: "AES-128-GCM" }
                ]
            };
            const prepared = reviewCompatibility(aliases, coreType, process.platform, createTranslator(1));
            assert.deepEqual(prepared.errors, []);
            assert.equal(prepared.config.proxies[0].cipher, coreType === "mihomo" ? "auto" : undefined);
            assert.equal(prepared.config.proxies[1].cipher, undefined);
            validate(prepared.config);
            validate({
                proxies: [
                    {
                        name: "placeholder",
                        type: "ss",
                        port: 23456,
                        server: "127.0.0.1",
                        cipher: coreType === "mihomo" ? "none" : "dummy",
                        password: ""
                    }
                ]
            });
            saved = undefined;
            const Profile = createProfileEditor({
                defineComponent,
                Vuex: { mapState: () => ({}) },
                buildProxyConfig,
                draggable,
                yaml,
                getLanguage: () => createTranslator(1),
                profileFiles: {
                    readProfile: async () => "{}",
                    writeProfile: async (_directory, _name, text) => {
                        saved = text;
                    }
                }
            });
            function edit(node, type, changes) {
                let content;
                const wrapper = mountView(Profile.components.AppendProxyView, {
                    props: {
                        type,
                        data: { ...node, _index: 0 },
                        onInputDone(result) {
                            content = result.content;
                        }
                    }
                });
                Object.assign(wrapper.vm, changes);
                wrapper.vm.confirmInput();
                wrapper.unmount();
                return content;
            }
            const node = {
                name: "node",
                type: "ss",
                server: "127.0.0.1",
                port: 1234,
                cipher: "aes-128-gcm",
                password: "fixture",
                plugin: "v2ray-plugin",
                "plugin-opts": { mode: "websocket", host: "example.test", path: "/ws", tls: true }
            };
            const group = {
                name: "Auto",
                type: "select",
                use: ["local"],
                proxies: ["node"],
                lazy: false,
                tolerance: 100
            };
            const config = {
                proxies: [node],
                "proxy-providers": { local: { type: "file", path: "./provider.yaml" } },
                "proxy-groups": [group],
                rules: ["IP-CIDR,10.0.0.0/8,Auto,no-resolve", "MATCH,Auto"]
            };
            if (coreType === "mihomo") config.rules.unshift("AND,((NETWORK,UDP),(DST-PORT,443)),Auto");
            if (coreType === "clash") {
                const mixed = {
                    ...config,
                    "proxy-groups": [
                        { name: "Auto", type: "select", proxies: ["node"], "include-all": true },
                        { name: "Other", type: "select", use: ["local"], "include-all-providers": true }
                    ],
                    "sub-rules": { inactive: ["NETWORK,TCP,Auto"] }
                };
                const review = reviewCompatibility(mixed, coreType, process.platform, createTranslator(1));
                assert.deepEqual(review.errors, []);
                assert.equal(review.warnings.length, 2);
                validate(review.config);
            }
            validate(config);
            config.proxies[0] = edit(node, 1, { proxyName: "renamed" });
            config["proxy-groups"][0] = edit(group, 0, {});
            config["proxy-groups"][0].proxies = ["renamed"];
            config.rules = config.rules.map(parseRule).map(serializeRule);
            validate(config);
            assert.equal(config.proxies[0].plugin, "v2ray-plugin");
            assert.equal(
                config.rules.some((rule) => rule.endsWith(",no-resolve")),
                true
            );
            assert.deepEqual(config["proxy-groups"][0].use, ["local"]);
            const target = { name: "Drag Test", type: "select", proxies: [] };
            config["proxy-groups"].push(target);
            const wrapper = mountView(Profile, {
                globals: { proxyCore: coreType, profilesPath: home },
                props: { profileName: "config.yaml" }
            });
            const editor = wrapper.vm;
            await editor.loadData();
            editor.conf = config;
            await Vue.nextTick();
            const sources = wrapper
                .findAllComponents(draggable)
                .filter((widget) => widget.vm.$attrs.group.pull === "clone");
            assert.equal(sources.length, 3);
            for (const source of sources) target.proxies.push(source.props("clone")(source.props("modelValue")[0]));
            await editor.saveData();
            assert.equal(typeof saved, "string");
            const dragged = yaml.parse(saved);
            assert.deepEqual(dragged["proxy-groups"][1].proxies, ["DIRECT", "Auto", "renamed"]);
            validate(dragged);
            wrapper.unmount();
            replaceReferences(config, "Auto", "DIRECT");
            config["proxy-groups"] = [];
            validate(config);
            replaceReferences(config, "renamed", "DIRECT");
            config.proxies = [];
            validate(config);
            for (const target of builtinProxyTargets(coreType)) validate({ ...config, rules: [`MATCH,${target}`] });
            const deleted = {
                proxies: [],
                "proxy-groups": [
                    { name: "EmptyAfterDelete", type: "select", proxies: ["deleted-node"] },
                    { name: "Keep", type: "select", proxies: ["deleted-node", "DIRECT"] }
                ],
                rules: ["DOMAIN,removed.example,deleted-node", "DOMAIN,empty.example,EmptyAfterDelete", "MATCH,Keep"]
            };
            removeReferences(deleted, "deleted-node");
            validate(deleted);
            assert.deepEqual(deleted.rules, ["MATCH,Keep"]);
            if (coreType === "mihomo") {
                validateMihomoRules(home, validate);
                validateMihomoSections(validate);
                const fixture = (file) =>
                    fs.readFileSync(path.join(__dirname, "../fixtures/loopback-tls", file), "utf8");
                validate({
                    proxies: [
                        {
                            type: "openvpn",
                            name: "cert-only",
                            server: "127.0.0.1",
                            port: 18440,
                            ca: fixture("cert.pem"),
                            cert: fixture("cert.pem"),
                            key: fixture("key.pem")
                        },
                        {
                            type: "easytier",
                            name: "listener-only",
                            "network-name": "fixture",
                            "state-dir": "./et",
                            listeners: ["tcp://127.0.0.1:18440"]
                        }
                    ]
                });
            }
        }
    );
}
