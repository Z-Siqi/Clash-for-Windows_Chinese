"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const yaml = require("../../main/node_modules/yaml");
const {
    sections,
    openSection,
    applySection,
    removeSection
} = require("../../main/src/renderer/features/profiles/profile-section-policy");
const { reviewCompatibility } = require("../../main/src/renderer/features/profiles/profile-compatibility");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function edit(config, key, changes, existing = null, name = "New") {
    const draft = openSection(
        config,
        sections.find((section) => section.key === key),
        existing,
        yaml
    );
    draft.name = name;
    Object.assign(draft.inputs, changes);
    return applySection(config, draft, yaml);
}

test("section edits preserve aliases and extensions, ignore unrelated input and never expose other profile fields", () => {
    const original = yaml.parse(
        "base: &default {type: http, url: 'https://example.test', override: {tfo: true}, custom: true}\nproxy-providers: {a: *default, b: *default}\nother: private-value"
    );
    const updated = edit(original, "proxy-providers", { filter: "Asia", override: "udp: true" }, "a").config;
    const providers = updated["proxy-providers"];
    assert.equal(providers.b, original.base);
    assert.deepEqual(original.base.override, { tfo: true });
    assert.deepEqual(providers.a.override, { udp: true });
    assert.equal(providers.a.custom, true);
    assert.equal(providers.a.filter, "Asia");
    assert.deepEqual(Object.keys(providers), ["a", "b"]);
    for (const section of sections) {
        const draft = openSection(original, section, null, yaml);
        assert.doesNotMatch(JSON.stringify(draft), /private-value/);
    }
    const geo = edit({ "geox-url": { mmdb: "https://example.test/mmdb", other: true } }, "geodata", {
        "geox-url.mmdb": "",
        "geox-url.asn": "http://127.0.0.1/asn",
        "geo-auto-update": "false",
        other: "ignored"
    }).config;
    assert.deepEqual(geo, { "geox-url": { asn: "http://127.0.0.1/asn", other: true }, "geo-auto-update": false });
    const source = { sniffer: { enable: false, unknown: 1 } };
    const config = edit(source, "sniffer", { enable: "true", sniff: "TLS: {ports: [443]}" }).config;
    assert.deepEqual(config.sniffer, { enable: true, unknown: 1, sniff: { TLS: { ports: [443] } } });
    const review = reviewCompatibility({ ...geo, ...config }, "clash", "win32", createTranslator(1));
    assert.match(review.warnings.join(), /geox-url.*sniffer/);
    assert.doesNotMatch(review.warnings.join(), /127.0.0.1/);
});

test("new listeners use loopback, keep additional options separate and enforce the manual port policy", () => {
    for (const port of ["", "-5", "1.2", "0", "65536", "80,81", "1e3"])
        assert.equal(edit({}, "listeners", { port }).invalid, "port");
    for (const options of ["port: 80", "Name: other", "[1]", "listen: 0.0.0.0", "__proto__: {x: 1}"])
        assert.equal(edit({}, "listeners", { port: "81", options }).invalid, "options");
    assert.equal(edit({}, "listeners", { port: "81", listen: "" }).invalid, "listen");
    const config = edit({}, "listeners", { port: "65535", options: "udp: true" }).config;
    assert.deepEqual(config.listeners, [{ name: "New", type: "mixed", port: 65535, listen: "127.0.0.1", udp: true }]);
    assert.equal(edit(config, "listeners", { port: "1" }).invalid, "name");
    const changed = edit(config, "listeners", { port: "1" }, "New", "Renamed").config;
    assert.equal(changed.listeners[0].name, "New");
    assert.equal(changed.listeners[0].port, 1);
    assert.equal(changed.listeners[0].udp, true);
    assert.deepEqual(removeSection(changed, "listeners", "New").listeners, []);
});

test("invalid settings report only field names and reject empty or mismatched provider data", () => {
    for (const [key, changes, invalid] of [
        ["sniffer", { sniff: "[]" }, "sniff"],
        ["geodata", { "geox-url.geoip": "file:///invalid" }, "geox-url.geoip"],
        ["geodata", { "geo-update-interval": "0" }, "geo-update-interval"],
        ["lan", { "lan-allowed-ips": "[192.0.2.0/33]" }, "lan-allowed-ips"],
        ["lan", { "lan-disallowed-ips": "- ::1" }, "lan-disallowed-ips"],
        ["proxy-providers", { url: "bad" }, "url"],
        ["proxy-providers", { type: "file" }, "path"],
        ["proxy-providers", { type: "inline", payload: "[not-a-node]" }, "payload"],
        ["proxy-providers", { type: "file", path: "local.yaml", override: "[not-a-map]" }, "override"],
        ["rule-providers", { type: "file", path: "./rules.mrs", behavior: "classical", format: "mrs" }, "format"],
        ["rule-providers", { type: "inline", payload: "- {}" }, "payload"],
        ["rule-providers", { type: "inline" }, "payload"]
    ])
        assert.deepEqual(edit({}, key, changes), { invalid });
    const rule = edit({}, "rule-providers", { type: "file", path: "./domains.mrs", format: "mrs" }).config;
    assert.equal(rule["rule-providers"].New.behavior, "domain");
    assert.equal(edit(rule, "rule-providers", { type: "file" }).invalid, "name");
    assert.equal(edit({}, "proxy-providers", {}, null, "__proto__").invalid, "name");
});

test("provider and inbound deletion checks group, rule, sub-rule, DNS and TUN references", () => {
    for (const [key, config] of [
        ["proxy-providers", { "proxy-groups": [{ use: ["used"] }] }],
        ["rule-providers", { rules: ["RULE-SET,used,DIRECT"] }],
        ["rule-providers", { "sub-rules": { branch: ["AND,((RULE-SET,used),(NETWORK,TCP)),DIRECT"] } }],
        ["rule-providers", { tun: { "route-exclude-address-set": ["used"] } }],
        ["rule-providers", { dns: { "fake-ip-filter": ["RULE-SET,used,real-ip"] } }],
        ["rule-providers", { dns: { "nameserver-policy": { "rule-set:another,used": "system" } } }],
        ["listeners", { rules: ["IN-NAME,other/used,DIRECT"] }]
    ])
        assert.equal(removeSection(config, key, "used"), undefined);
    const data = { "rule-providers": { unused: {}, keep: {} }, rules: ["RULE-SET,keep,unused"] };
    assert.deepEqual(Object.keys(removeSection(data, "rule-providers", "unused")["rule-providers"]), ["keep"]);
    assert.ok(data["rule-providers"].unused);
});
