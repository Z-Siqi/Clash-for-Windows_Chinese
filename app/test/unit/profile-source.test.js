"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const yaml = require("../../main/node_modules/yaml");
const { parseProfileYaml } = require("../../main/src/shared/core/clash-core/profile-yaml");
const { editProfileSource } = require("../../main/src/renderer/features/profiles/profile-source");
const { ProfileDocumentSession } = require("../../main/src/renderer/features/profiles/profile-document-session");

function edit(source, change) {
    const draft = parseProfileYaml(yaml, source);
    change(draft);
    const saved = editProfileSource(yaml, source, draft);
    assert.deepEqual(parseProfileYaml(yaml, saved), draft);
    return saved;
}

test("replacing scalars preserves the BOM, document markers, original quotes, mixed line endings and all unrelated bytes", () => {
    const source =
        "\uFEFF# 配置\r\n---\r\n\r\nproxies:  # nodes\n" +
        "  - name: 'London #1'  # row\r\n    type: http\n    port: 80   # port\r\n" +
        "    server: \"old.test\"    # domain\r\n    headers: { X-Tag: 'a # b',  Custom: true }\r\n" +
        "\r\n# untouched\nrules: [ 'MATCH,London #1' ]  # last\n...";
    assert.equal(
        edit(source, () => {}),
        source
    );
    const saved = edit(source, (draft) => {
        const node = draft.proxies[0];
        node.server = "new.test";
        node.port = 8443;
        node.name = "O'Hare #2";
        node.headers["X-Tag"] = "001";
        draft.rules[0] = "MATCH,O'Hare #2";
    });
    assert.equal(
        saved,
        source
            .replaceAll("London #1", "O''Hare #2")
            .replace("old.test", "new.test")
            .replace("port: 80", "port: 8443")
            .replace("a # b", "001")
    );
});

test("new fields, block nodes and flow members are inserted locally without reformatting neighboring entries", () => {
    const source =
        "# first\r\nproxies:\r\n  - name: node # local\r\n    type: direct\r\n\r\n" +
        "proxy-groups:\r\n  - { name: pick, type: select, proxies: [ node ] } # group\r\n\r\nrules: # rules\r\n  - MATCH,pick";
    const saved = edit(source, (draft) => {
        draft.proxies[0].udp = false;
        draft.proxies.push({ name: "extra", type: "http", server: "example.test", port: 443 });
        draft["proxy-groups"][0].proxies.push("extra");
        draft["proxy-groups"][0].icon = "🌍";
    });
    assert.equal(
        saved,
        source
            .replace(
                "type: direct",
                "type: direct\r\n    udp: false\r\n  - name: extra\r\n    type: http\r\n    server: example.test\r\n    port: 443"
            )
            .replace("[ node ]", "[ node, extra ], icon: 🌍")
    );
});

test("merge changes stay local to the edited node and only a removed inherited key requires detaching the merge", () => {
    const source =
        "defaults: &base {type: http, server: old.test, port: 80}\n\nproxies:\n" +
        "  - <<: *base # one\n    name: one\n    username: old\n\n  - {<<: *base, name: two}\n";
    const saved = edit(source, (draft) => {
        delete draft.proxies[0].username;
        draft.proxies[1].port = 8080;
    });
    assert.equal(saved, source.replace("    username: old\n", "").replace("name: two", "name: two, port: 8080"));
    const detached = edit(source, (draft) => {
        delete draft.proxies[0].server;
    });
    assert.equal(detached, source.replace("<<: *base # one", "<<: {type: http, port: 80} # one"));
    assert.equal(
        edit(source, (draft) => {
            draft.proxies[0].server = "new.test";
        }),
        source.replace("username: old", "username: old\n    server: new.test")
    );
});

test("a shifted or renamed template keeps downstream merges and edits override only the changed field", () => {
    const source =
        "proxies:\n  - {name: old, type: direct}\n" +
        "  - &base {name: base, type: http, server: one, port: 80}\n" +
        "  - {<<: *base, name: other} # independent\n";
    assert.equal(
        edit(source, (draft) => draft.proxies.shift()),
        source.replace("  - {name: old, type: direct}\n", "")
    );
    assert.equal(
        edit(source, (draft) => {
            draft.proxies[1].name = "first";
        }),
        source.replace("name: base", "name: first")
    );
    assert.equal(
        edit(source, (draft) => {
            draft.proxies[1].server = "two";
        }),
        source.replace("server: one", "server: two").replace("name: other", "name: other, server: one")
    );
});

test("a changed anchor does not change another group's selection, even when the defining row is moved or deleted", () => {
    const source =
        "proxy-groups:\n  - name: primary\n    proxies: &members [DIRECT, REJECT] # p\n\n  - name: second\n    proxies: *members  # s";
    const saved = edit(source, (draft) => {
        draft["proxy-groups"][0].proxies = ["REJECT"];
    });
    assert.equal(saved, source.replace("[DIRECT, REJECT]", "[REJECT]").replace("*members", "[DIRECT, REJECT]"));
    const linked = edit(source, (draft) => {
        draft["proxy-groups"][0].proxies[0] = "PASS";
    });
    assert.equal(linked, source.replace("DIRECT", "PASS"));
    for (const change of [(groups) => groups.shift(), (groups) => groups.reverse()]) {
        const changed = edit(source, (draft) => change(draft["proxy-groups"]));
        assert.match(changed, /proxies: \[DIRECT, REJECT\]  # s/);
        assert.equal(changed.endsWith("\n"), false);
    }
});

test("reordering a block list moves inline notes with each entry and retains gaps", () => {
    const source = "rules:\n  - 'DOMAIN,one.test,A' # one\n\n  - \"DOMAIN,two.test,B\" # two\n  - MATCH,DIRECT # end";
    assert.equal(
        edit(source, (draft) => {
            const [first, second, third] = draft.rules;
            draft.rules = [second, first, third];
        }),
        "rules:\n  - \"DOMAIN,two.test,B\" # two\n\n  - 'DOMAIN,one.test,A' # one\n  - MATCH,DIRECT # end"
    );
});

test("empty values, empty lists, block strings and trailing comments remain valid on consecutive changes", () => {
    const source = "proxies:    # add here\nnotes: |- # header\n  old\n\nrules:\n- MATCH,DIRECT # only\n\n# end";
    const changed = edit(source, (draft) => {
        draft.proxies = [{ name: "001", type: "direct" }];
        draft.notes = "new\n# literal";
        draft.rules = [];
    });
    assert.equal(
        changed,
        'proxies: [{name: "001", type: direct}]    # add here\nnotes: |- # header\n  new\n  # literal\n\nrules:\n  []\n\n# end'
    );
    const again = edit(changed, (draft) => {
        draft.rules.push("MATCH,001");
    });
    assert.equal(again, changed.replace("  []", '  ["MATCH,001"]'));
});

test("flow collection notes follow their values and the closing bracket retains its spacing", () => {
    const source = "rules: [\n  abc, # a\n  def, # b\n  ghi # c\n\n  # end note\n]\n";
    assert.equal(
        edit(source, (draft) => draft.rules.push("jkl")),
        source.replace("ghi # c", "ghi, # c\n  jkl")
    );
    assert.equal(
        edit(source, (draft) => draft.rules.reverse()),
        source.replace("abc, # a", "ghi, # c").replace("ghi # c", "abc # a")
    );
    const compact = "proxies: [{name: one, type: http, port: 80, # setting\n   server: old.test # site\n   }]\n";
    assert.equal(
        edit(compact, (draft) => {
            draft.proxies[0].username = "on";
        }),
        compact.replace("old.test # site", 'old.test, # site\n   username: "on"')
    );
    assert.equal(
        edit("rules: [ # note\n] # tail\n", (draft) => draft.rules.push("MATCH,DIRECT")),
        'rules: [ # note\n  "MATCH,DIRECT"\n] # tail\n'
    );
});

test("block and multi-line flow lists stay editable across structural edits and newline styles", () => {
    for (const input of [
        "rules: [abc, # first\n  def, # second\n  ghi]",
        "rules: [\n  abc,\n  def,\n  ghi\n]",
        "rules: [\n  abc, # 1\n  def, # 2\n  ghi # 3\n\n  # end\n]",
        "rules:\n  - abc\n\n  - def\n  - ghi",
        "rules:\n- abc\n- def\n- ghi"
    ])
        for (const newline of ["\n", "\r\n"])
            for (const suffix of ["", "\n\n# last\n"]) {
                const source = (input + suffix).replace(/\n/g, newline);
                for (const change of [
                    (rules) => rules.splice(1, 1),
                    (rules) => rules.reverse(),
                    (rules) => rules.push("off"),
                    (rules) => rules.unshift(" # value"),
                    (rules) => rules.splice(0)
                ]) {
                    const saved = edit(source, (draft) => change(draft.rules));
                    assert.equal(saved.endsWith("\n"), source.endsWith("\n"));
                    if (suffix) assert.ok(saved.endsWith(suffix.replace(/\n/g, newline)));
                    if (newline === "\r\n") assert.doesNotMatch(saved, /(?<!\r)\n/);
                }
            }
    const nested = "proxies:\n  - name: first\n    type: direct\n    # note\n  - name: other\n    type: reject\n";
    assert.equal(
        edit(nested, (draft) => {
            draft.proxies[0].name = "changed";
        }),
        nested.replace("first", "changed")
    );
});

test("edits through either graphical session reuse the exact last source for the conflict check and rule merge", async () => {
    let source =
        "# local\nproxies: [{ name: a, type: http, server: host, port: 80 }]\n\nrules:\n  - MATCH,a # default\n";
    const initial = source;
    const session = new ProfileDocumentSession({
        codec: yaml,
        repository: {
            readProfile: () => source,
            writeProfile: (_folder, _name, next, origin, expected) => {
                assert.equal(origin, "editor");
                assert.equal(expected, source);
                source = next;
            }
        }
    });
    const view = { profilesPath: "virtual", profileName: "sample.yml" };
    const config = await session.read(view);
    config.proxies[0].port = 8888;
    await session.write(view, config);
    config.proxies[0].server = "edge";
    await session.write(view, config);
    source = "# external note\n" + source;
    await session.update(view, (draft) => {
        draft.rules[0] = "MATCH,DIRECT";
    });
    assert.equal(
        source,
        "# external note\n" +
            initial
                .replace("port: 80", "port: 8888")
                .replace("server: host", "server: edge")
                .replace("MATCH,a", "MATCH,DIRECT")
    );
});

test("a draft that cannot round-trip never reaches the repository or falls back to rewriting the file", async () => {
    const source = "rules: [MATCH] # retained\n";
    const writes = [];
    const session = new ProfileDocumentSession({
        codec: yaml,
        repository: { readProfile: () => source, writeProfile: (_folder, _name, output) => writes.push(output) }
    });
    const view = { profilesPath: "virtual", profileName: "sample.yml" };
    const draft = await session.read(view);
    draft.rules[0] = undefined;
    await assert.rejects(session.write(view, draft));
    assert.deepEqual(writes, []);
    draft.rules[0] = "MATCH,DIRECT";
    await session.write(view, draft);
    assert.deepEqual(writes, ['rules: ["MATCH,DIRECT"] # retained\n']);
});
