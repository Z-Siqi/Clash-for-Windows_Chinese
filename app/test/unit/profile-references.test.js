"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountState, Vue } = require("../fixtures/vue-state");
const { mountComponent } = require("../fixtures/vue-dom");
const yaml = require("../../main/node_modules/yaml");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const {
    references,
    replacementTargets,
    replaceReferences,
    removeReferences,
    invalidReferences,
    circularReferences
} = require("../../main/src/renderer/features/profiles/profile-references");
const { builtinProxyTargets } = require("../../main/src/shared/core/clash-core/core-capabilities");
const { profileConfig } = require("../../main/src/renderer/features/profiles/profile-config-reader");

test("graphical profile reads preserve unknown fields and reject malformed reference sections", () => {
    const document = {
        proxies: [{ name: "A", custom: { value: 1 } }],
        "proxy-groups": [{ name: "G", proxies: ["A"] }],
        extra: true
    };
    assert.equal(profileConfig(document), document);
    for (const malformed of [
        { proxies: {} },
        { proxies: [{ type: "ss" }] },
        { "proxy-groups": [{ name: "G", proxies: "A" }] },
        { rules: [null] },
        { "sub-rules": { bad: "MATCH,A" } },
        { "proxy-providers": { bad: null } },
        { listeners: [null] }
    ])
        assert.throws(() => profileConfig(malformed), /Invalid profile/);
});

function config() {
    return {
        proxies: [
            { name: "A", type: "http", server: "localhost", port: 80 },
            { name: "B", "dialer-proxy": "A" }
        ],
        "proxy-groups": [{ name: "Group", type: "select", proxies: ["A", "DIRECT"] }],
        rules: ["AND,((NETWORK,UDP),(DST-PORT,443)),A", "IP-CIDR,10.0.0.0/8,A,no-resolve", "SUB-RULE,(NETWORK,TCP),A"],
        "sub-rules": { A: ["MATCH,A"] },
        "rule-providers": { local: { proxy: "A" } }
    };
}

function editor(document, choices = []) {
    let saved = yaml.stringify(document),
        writes = 0;
    const prompts = [],
        alerts = [];
    const Component = createProfileEditor({
        defineComponent,
        Vuex: { mapState: () => ({}) },
        yaml,
        getLanguage: () => createTranslator(1),
        profileFiles: {
            readProfile: async () => saved,
            writeProfile: async (_directory, _name, source) => {
                saved = source;
                writes++;
            }
        }
    });
    const { vm, unmount } = mountState({ ...Component, mounted: undefined }, { props: { profileName: "test.yaml" } });
    vm.$select = async (options) => {
        prompts.push(options);
        const value = choices.shift();
        if (value === undefined) throw Error("cancelled");
        return Array.isArray(value) ? value : [value];
    };
    vm.$alert = async (options) => {
        alerts.push(options);
    };
    return {
        vm,
        unmount,
        prompts,
        alerts,
        get writes() {
            return writes;
        },
        saved: () => yaml.parse(saved)
    };
}

test("replacement preserves logical rules, flags and SUB-RULE namespaces and updates every supported reference", () => {
    const document = config();
    assert.equal(references(document).filter((item) => item.target === "A").length, 6);
    replaceReferences(document, "A", "DIRECT");
    assert.deepEqual(document.rules, [
        "AND,((NETWORK,UDP),(DST-PORT,443)),DIRECT",
        "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
        "SUB-RULE,(NETWORK,TCP),A"
    ]);
    assert.deepEqual(document["proxy-groups"][0].proxies, ["DIRECT"]);
    assert.equal(document.proxies[1]["dialer-proxy"], "DIRECT");
    assert.deepEqual(document["sub-rules"].A, ["MATCH,DIRECT"]);
    assert.equal(document["rule-providers"].local.proxy, "DIRECT");
});

test("deletion defaults to cancellation and displays the concrete affected paths", async () => {
    const f = editor(config(), [0]);
    await f.vm.loadData();
    assert.equal(await f.vm.removeFromProxies({ stopPropagation() {} }, 0), false);
    assert.equal(f.vm.conf.proxies.length, 2);
    assert.match(f.prompts[0].message, /rules\[1\]/);
    assert.match(f.prompts[0].message, /dialer-proxy/);
    f.unmount();
});

test("delete and recreate preserves group membership; saving unresolved deletions never overwrites the original file", async () => {
    const document = config();
    const f = editor(document, [3]);
    await f.vm.loadData();
    assert.equal(await f.vm.removeFromProxies({ stopPropagation() {} }, 0), true);
    assert.deepEqual(Array.from(f.vm.conf["proxy-groups"][0].proxies), ["A", "DIRECT"]);
    assert.equal(await f.vm.saveData(), false);
    assert.equal(f.writes, 0);
    assert.equal(f.alerts.length, 1);
    f.vm.conf.proxies.push(document.proxies[0]);
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    assert.deepEqual(f.saved()["proxy-groups"][0].proxies, ["A", "DIRECT"]);
    f.unmount();
});

test("replace then delete leaves a saveable document and cancelling target selection leaves every field intact", async () => {
    const f = editor(config(), [1, [0, 0]]);
    await f.vm.loadData();
    const before = JSON.stringify(f.vm.conf);
    assert.equal(await f.vm.removeFromProxies({ stopPropagation() {} }, 0), false);
    assert.equal(JSON.stringify(f.vm.conf), before);
    f.unmount();
    const g = editor(config(), [1, [1, 0]]);
    await g.vm.loadData();
    assert.equal(await g.vm.removeFromProxies({ stopPropagation() {} }, 0), true);
    await g.vm.saveData();
    assert.equal(g.writes, 1);
    assert.equal(g.saved().proxies[0]["dialer-proxy"], "DIRECT");
    g.unmount();
});

test("provider node names and built-in targets are valid; deleted local targets still need repair", () => {
    const document = {
        "proxy-providers": { local: {} },
        "proxy-groups": [{ name: "G", use: ["local"] }],
        rules: ["MATCH,provider-node", "DOMAIN,example.test,REJECT-DROP", "DOMAIN,example.org,PASS"]
    };
    assert.deepEqual(invalidReferences(document), []);
    assert.deepEqual(
        invalidReferences(document, ["provider-node"]).map((item) => item.target),
        ["provider-node"]
    );
});

test("Mihomo empty-fallback accepts static nodes and built-ins, never groups or provider-only nodes", async () => {
    const document = config();
    document["proxy-providers"] = { feed: { type: "inline", payload: [{ name: "dynamic", type: "direct" }] } };
    const group = document["proxy-groups"][0];
    for (const name of ["GLOBAL", "Group", "dynamic"]) {
        group["empty-fallback"] = name;
        assert.deepEqual(
            invalidReferences(document, [], "mihomo").map((item) => item.path),
            ["proxy-groups[1].empty-fallback"]
        );
        assert.deepEqual(invalidReferences(document, [], "clash"), []);
    }
    for (const name of ["DIRECT", "COMPATIBLE", "A"]) {
        group["empty-fallback"] = name;
        assert.deepEqual(invalidReferences(document), []);
    }
    const f = editor(document, [1, [1, 0]]);
    await f.vm.loadData();
    assert.equal(await f.vm.removeObject("proxies", 0), true);
    assert.ok(!f.prompts[1].choiceItems.includes("Group"));
    assert.ok(!f.prompts[1].choiceItems.includes("GLOBAL"));
    assert.equal(f.vm.conf["proxy-groups"][0]["empty-fallback"], "DIRECT");
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    f.unmount();
});

test("replacement targets follow the selected core instead of offering Mihomo-only policies on Clash", () => {
    assert.deepEqual(builtinProxyTargets("clash"), ["DIRECT", "REJECT", "GLOBAL"]);
    assert.ok(builtinProxyTargets("mihomo").includes("PASS"));
    assert.equal(invalidReferences({ rules: ["MATCH,PASS"] }, [], "clash").length, 1);
    assert.equal(invalidReferences({ rules: ["MATCH,PASS"] }, [], "mihomo").length, 0);
});

test("graphical saves accept merged names and preserve tunnel shorthand when renaming or removing targets", async () => {
    const short = "tcp/udp, [::1]:9999, 127.0.0.1:88";
    const f = editor({
        proxies: [{ "<<": { name: "merged", type: "http" }, port: 80, server: "localhost" }],
        tunnels: [short, short + ", merged ", { proxy: "merged" }],
        rules: ["DOMAIN,one.example,PASS-RULE", "MATCH,merged"]
    });
    await f.vm.loadData();
    assert.equal(f.vm.loadFailed, false);
    assert.equal(f.vm.conf.proxies[0].name, "merged");
    f.vm.handleInputDone({ type: 1, content: { ...f.vm.conf.proxies[0], name: "new" }, index: 0 });
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    const document = f.saved();
    assert.deepEqual(document.tunnels, [short, short + ", new ", { proxy: "new" }]);
    assert.deepEqual(document.rules, ["DOMAIN,one.example,PASS-RULE", "MATCH,new"]);
    removeReferences(document, "new");
    assert.deepEqual(document.tunnels, [short, short, {}]);
    assert.throws(() => profileConfig({ tunnels: ["invalid"] }), /Invalid profile/);
    f.unmount();
});

test("renaming an outbound updates provider dialers and DNS selectors without disturbing interfaces and parameters", async () => {
    const base = "https://127.0.0.1/dns-query";
    const f = editor({
        proxies: [{ name: "Old Node", type: "direct" }],
        "proxy-providers": {
            feed: {
                type: "inline",
                "dialer-proxy": "Old Node",
                override: { "dialer-proxy": "Old Node" },
                payload: [{ name: "local", type: "http", server: "127.0.0.1", port: 7777, "dialer-proxy": "Old Node" }]
            }
        },
        dns: {
            nameserver: [base + "#Old%20Node&h3=true", base + "#eth0", base + "#RULES", base + "#extra=Old Node"],
            fallback: [base + "#h3=true&Old Node"],
            "default-nameserver": ["127.0.0.1#Old Node"],
            "direct-nameserver": [base + "#Old Node"],
            "proxy-server-nameserver": [base + "#Old Node"],
            "nameserver-policy": { "example.test": base + "#Old Node" },
            "proxy-server-nameserver-policy": { "fixture.test": [base + "#Old Node&ecs=192.0.2.0/24"] },
            "fake-ip-filter": ["#Old Node"]
        }
    });
    await f.vm.loadData();
    f.vm.handleInputDone({ type: 1, index: 0, content: { name: "New", type: "direct" } });
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    const config = f.saved(),
        dns = config.dns,
        feed = config["proxy-providers"].feed;
    for (const provider of [feed, feed.override, feed.payload[0]]) assert.equal(provider["dialer-proxy"], "New");
    assert.deepEqual(dns.nameserver, [
        base + "#New&h3=true",
        base + "#eth0",
        base + "#RULES",
        base + "#extra=Old Node"
    ]);
    assert.equal(dns.fallback[0], base + "#h3=true&New");
    assert.equal(dns["nameserver-policy"]["example.test"], base + "#New");
    assert.equal(dns["proxy-server-nameserver-policy"]["fixture.test"][0], base + "#New&ecs=192.0.2.0/24");
    assert.deepEqual(dns["fake-ip-filter"], ["#Old Node"]);
    for (const key of ["default-nameserver", "direct-nameserver", "proxy-server-nameserver"])
        assert.ok(dns[key][0].endsWith("#New"));
    assert.equal(references(config).filter((item) => item.target === "New").length, 10);
    config.proxies = [];
    assert.equal(invalidReferences(config, ["New"]).length, 10);
    removeReferences(config, "New");
    assert.equal(dns.nameserver[0], base + "#h3=true");
    assert.equal(dns.fallback[0], base + "#h3=true");
    assert.equal(dns["nameserver-policy"]["example.test"], base);
    for (const provider of [feed, feed.override, feed.payload[0]])
        assert.equal(Object.hasOwn(provider, "dialer-proxy"), false);
    assert.deepEqual(invalidReferences(config, ["New"]), []);
    f.unmount();
});

test("Tailscale and EasyTier DNS addresses follow only matching adapters, including resolver policies", async () => {
    for (const [type, alias] of [
        ["tailscale", "ts"],
        ["easytier", "et"]
    ]) {
        const f = editor({
            proxies: [
                { name: "Old", type },
                { name: "New", type },
                { name: "wrong", type: "http" },
                { name: "Invalid Name", type }
            ],
            dns: {
                enable: true,
                nameserver: [alias + "://Old#option=true", "127.0.0.1"],
                fallback: [type + "://Old/"],
                "nameserver-policy": { "one.test": type + "://Old", "two.test": [alias + "://Old"] }
            },
            rules: ["MATCH,Old"]
        });
        await f.vm.loadData();
        const doc = f.vm.conf;
        const affected = references(doc).filter((r) => r.target === "Old");
        assert.equal(affected.length, 5);
        assert.deepEqual([...replacementTargets(doc, affected, "mihomo")], ["Old", "New"]);
        for (const name of ["bad name", "bad:port", "bad/name", "bad#host", "bad%20name", "bad|name"]) {
            assert.equal(f.vm.handleInputDone({ type: 1, index: 0, content: { name, type } }), false);
            assert.equal(doc.proxies[0].name, "Old");
        }
        f.vm.handleInputDone({ type: 1, index: 0, content: { name: "新节点", type } });
        assert.deepEqual([...doc.dns.nameserver], [alias + "://新节点#option=true", "127.0.0.1"]);
        assert.equal(doc.dns.fallback[0], type + "://新节点/");
        assert.equal(doc.dns["nameserver-policy"]["one.test"], type + "://新节点");
        await f.vm.saveData();
        assert.equal(f.writes, 1);
        doc.proxies[0].type = "http";
        assert.equal(invalidReferences(doc, [], "mihomo").length, 4);
        removeReferences(doc, "新节点");
        assert.deepEqual([...doc.dns.nameserver], ["127.0.0.1"]);
        assert.deepEqual(Object.keys(doc.dns["nameserver-policy"]), []);
        f.unmount();
    }
});

test("cleaning a sole overlay resolver cannot silently remove required DNS", async () => {
    const base = { proxies: [{ name: "sole", type: "tailscale" }], dns: { enable: true, nameserver: ["ts://sole"] } };
    for (const choice of [1, 2]) {
        const f = editor(base, [choice]);
        await f.vm.loadData();
        assert.equal(await f.vm.removeObject("proxies", 0), false);
        assert.equal(f.vm.conf.proxies[0].name, "sole");
        assert.equal(f.alerts.length, 1);
        assert.equal(f.writes, 0);
        f.unmount();
    }
});

test("reference separators cannot turn a group rename or replacement into a different routing policy", async () => {
    const names = ["A", "a,b", "A&B", "A=B", "RULES", "good"];
    const f = editor({
        proxies: names.map((name) => ({ name, type: "direct" })),
        rules: ["MATCH,A"],
        dns: { nameserver: ["127.0.0.1#A", "127.0.0.1#RULES", "127.0.0.1#eth0"] }
    });
    await f.vm.loadData();
    const config = f.vm.conf;
    const choices = replacementTargets(
        config,
        references(config).filter((item) => item.target === "A"),
        "mihomo"
    );
    assert.deepEqual(
        names.filter((name) => choices.includes(name)),
        ["A", "good"]
    );
    assert.deepEqual(invalidReferences(config), []);
    for (const name of ["ex,tra", "X&Y", "x=y", " leading"]) {
        assert.equal(f.vm.handleInputDone({ type: 1, index: 0, content: { name, type: "direct" } }), false);
        assert.equal(config.proxies[0].name, "A");
    }
    assert.deepEqual(config.rules, ["MATCH,A"]);
    replaceReferences(config, "RULES", "other");
    assert.equal(config.dns.nameserver[1], "127.0.0.1#RULES");
    f.unmount();
});

test("Mihomo permits defining GLOBAL explicitly while reserving PASS-RULE", async () => {
    const f = editor({
        "proxy-groups": [{ name: "route", type: "select", proxies: ["GLOBAL"] }],
        rules: ["MATCH,GLOBAL"]
    });
    await f.vm.loadData();
    assert.equal(invalidReferences(f.vm.conf).length, 1);
    const add = (name) =>
        f.vm.handleInputDone({ type: 0, content: { name, type: "select", proxies: ["DIRECT"] }, index: -1 });
    assert.equal(add("PASS-RULE"), false);
    add("GLOBAL");
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    assert.equal(f.saved()["proxy-groups"][1].name, "GLOBAL");
    f.unmount();
});

test("AnyTLS creation is available only for Mihomo and existing AnyTLS data is not silently rewritten on Clash", async () => {
    const Component = createProfileEditor({
        defineComponent,
        Vuex: { mapState: () => ({}) },
        profileFiles: { readProfile: async () => "", writeProfile: async () => {} },
        yaml,
        getLanguage: () => createTranslator(1)
    }).components.AppendProxyView;
    const core = Vue.ref("clash");
    const Form = { ...Component, mounted: undefined, render: () => null };
    let emitted = false;
    const { vm: root, unmount } = mountComponent({
        render: () =>
            Vue.h(Form, {
                ref: "form",
                type: 1,
                coreType: core.value,
                onInputDone: () => {
                    emitted = true;
                }
            })
    });
    const vm = root.$refs.form;
    assert.equal(vm.proxyTypes.includes("anytls"), false);
    vm.proxyName = "A";
    vm.proxyPort = 443;
    vm.proxyType = "anytls";
    vm.confirmInput();
    assert.equal(emitted, false);
    assert.match(vm.validationError, /Mihomo/);
    assert.equal(vm.proxyType, "anytls");
    core.value = "mihomo";
    await Vue.nextTick();
    assert.equal(vm.proxyTypes.includes("anytls"), true);
    unmount();
});

test("circular groups and dialer chains cannot be saved or introduced by replacement", async () => {
    assert.deepEqual(
        circularReferences({
            proxies: [
                { name: "A", "dialer-proxy": "B" },
                { name: "B", "dialer-proxy": "A" }
            ]
        }),
        ["A → B → A"]
    );
    const document = { proxies: [{ name: "A" }], "proxy-groups": [{ name: "G", proxies: ["A"] }], rules: ["MATCH,A"] };
    // The bounded choice list has built-ins, then G after excluding A.
    const f = editor(document, [1, [1, 6]]);
    await f.vm.loadData();
    assert.equal(await f.vm.removeObject("proxies", 0), false);
    assert.equal(f.vm.conf.proxies.length, 1);
    assert.equal(f.alerts.length, 1);
    f.vm.conf["proxy-groups"][0].proxies = ["G"];
    assert.equal(await f.vm.saveData(), false);
    assert.equal(f.writes, 0);
    f.unmount();
});

test("a manual last-member removal requires repair for a static group and preserves its rules", async () => {
    const group = { name: "Choice", type: "select", proxies: ["DIRECT"] };
    const f = editor({ "proxy-groups": [group], rules: ["MATCH,Choice"] });
    await f.vm.loadData();
    f.vm.removeFromGroup(0, 0);
    assert.equal(await f.vm.saveData(), false);
    assert.equal(f.writes, 0);
    assert.match(f.alerts[0].content, /Choice/);
    assert.deepEqual(f.saved()["proxy-groups"], [group]);
    f.vm.conf["proxy-groups"][0].proxies.push("REJECT");
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    assert.deepEqual(f.saved().rules, ["MATCH,Choice"]);
    f.unmount();
});

test("duplicate or reserved names keep the graphical form open", async () => {
    const f = editor(config());
    await f.vm.loadData();
    f.vm.addType = 1;
    assert.equal(f.vm.handleInputDone({ type: 1, index: -1, content: { name: "A" } }), false);
    assert.equal(f.vm.addType, 1);
    assert.equal(f.vm.conf.proxies.length, 2);
    assert.equal(f.vm.handleInputDone({ type: 1, index: -1, content: { name: "DIRECT" } }), false);
    f.unmount();
});

test("hundreds of replacement targets are list choices with two actions, and an explicit confirmation selects the last target", async () => {
    const document = config();
    for (let index = 0; index < 500; index++) document.proxies.push({ name: `node-${index}` });
    const f = editor(document, [1, [1, 507]]);
    await f.vm.loadData();
    // Choose by the actual list index, including core-specific built-ins.
    f.vm.$select = async (options) => {
        f.prompts.push(options);
        return options.choiceItems ? [1, options.choiceItems.indexOf("node-499")] : [1];
    };
    assert.equal(await f.vm.removeObject("proxies", 0), true);
    const prompt = f.prompts[1];
    assert.equal(prompt.items.length, 2);
    assert.ok(prompt.choiceItems.length > 500);
    assert.equal(prompt.choiceItems.includes("A"), false);
    assert.equal(f.vm.conf.rules[0], "AND,((NETWORK,UDP),(DST-PORT,443)),node-499");
    f.unmount();
});

test("plain deletion removes associated rules, duplicate members and optional references while preserving unrelated rules and rule namespaces", async () => {
    const document = config();
    document.rules.push("DOMAIN,deleted.example,A", "DOMAIN,retained.example,DIRECT");
    document["proxy-groups"][0].proxies = ["A", "A", "DIRECT"];
    document["proxy-providers"] = { local: { proxy: "A", override: { "dialer-proxy": "A" } } };
    document.listeners = [{ name: "entry", proxy: "A" }];
    document.tunnels = [{ proxy: "A" }];
    const f = editor(document, [2]);
    await f.vm.loadData();
    assert.equal(await f.vm.removeObject("proxies", 0), true);
    assert.deepEqual(Array.from(f.vm.conf.rules), ["SUB-RULE,(NETWORK,TCP),A", "DOMAIN,retained.example,DIRECT"]);
    assert.deepEqual(Array.from(f.vm.conf["sub-rules"].A), []);
    assert.deepEqual(Array.from(f.vm.conf["proxy-groups"][0].proxies), ["DIRECT"]);
    assert.equal(Object.hasOwn(f.vm.conf.proxies[0], "dialer-proxy"), false);
    assert.deepEqual(
        references(f.vm.conf).filter((item) => item.target === "A"),
        []
    );
    await f.vm.saveData();
    assert.equal(f.writes, 1);
    f.unmount();
});

test("deleting the only group member also cleans dependent empty groups and their rules, preserving provider-backed groups", () => {
    const document = {
        "proxy-groups": [
            { name: "G1", proxies: ["A"] },
            { name: "G2", proxies: ["G1"] },
            { name: "Provider", proxies: ["A"], use: ["local"] },
            { name: "Keep", proxies: ["A", "DIRECT"] }
        ],
        rules: ["DOMAIN,one.example,G1", "MATCH,G2", "DOMAIN,two.example,Keep"]
    };
    assert.deepEqual(removeReferences(document, "A"), ["G1", "G2"]);
    assert.deepEqual(
        document["proxy-groups"].map((group) => group.name),
        ["Provider", "Keep"]
    );
    assert.deepEqual(document.rules, ["DOMAIN,two.example,Keep"]);
});

test("plain deletion preserves unrelated entries when YAML aliases share member and rule arrays", () => {
    const members = ["A", "DIRECT"],
        rules = ["DOMAIN,removed.example,A", "MATCH,DIRECT"];
    const document = {
        "proxy-groups": [
            { name: "One", proxies: members },
            { name: "Two", proxies: members }
        ],
        rules,
        "sub-rules": { Branch: rules }
    };
    assert.deepEqual(removeReferences(document, "A"), []);
    assert.deepEqual(members, ["DIRECT"]);
    assert.deepEqual(rules, ["MATCH,DIRECT"]);
    assert.equal(document["proxy-groups"].length, 2);
});

for (const source of [
    { "include-all": true },
    { "include-all-proxies": true },
    { "include-all-providers": true },
    { use: ["local"] },
    { "<<": { "include-all-providers": true } }
])
    test(`deleting a group retains dynamic members and their transitive rules via ${JSON.stringify(source)}`, async () => {
        const original = {
            proxies: [{ name: "other", type: "http", server: "localhost", port: 80 }],
            "proxy-providers": { local: { type: "file", path: "local.yaml" } },
            "proxy-groups": [
                { name: "pool", type: "select", proxies: ["other"] },
                { name: "static", type: "select", proxies: ["pool"], "include-all": false },
                { name: "route", type: "select", proxies: ["static", "pool"], ...source },
                { name: "top", type: "select", proxies: ["route"] }
            ],
            rules: ["DOMAIN,old.example,static", "DOMAIN,active.example,route", "MATCH,top"],
            "sub-rules": { sub: ["MATCH,route"] }
        };
        const f = editor(original, [2]);
        try {
            await f.vm.loadData();
            assert.equal(await f.vm.removeObject("proxy-groups", 0), true);
            await f.vm.saveData();
            assert.equal(f.writes, 1);
            const saved = f.saved();
            assert.deepEqual(
                saved["proxy-groups"].map((group) => group.name),
                ["route", "top"]
            );
            assert.deepEqual(saved["proxy-groups"][0].proxies, []);
            assert.deepEqual(saved.rules, original.rules.slice(1));
            assert.deepEqual(saved["sub-rules"], original["sub-rules"]);
        } finally {
            f.unmount();
        }
    });
