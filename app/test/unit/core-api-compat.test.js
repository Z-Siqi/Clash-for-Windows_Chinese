"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const { test } = require("node:test");
const { createGeneralPageOptions } = require("../../main/src/renderer/features/clash-core/general-page-options");
const { normalizeCoreVersion, normalizeStructuredLog, parseCoreLogLine, normalizeConnectionsSnapshot } = require(
    path.join(root, "app/main/src/shared/features/clash-core/core-api-compat")
);

assert.equal(normalizeCoreVersion({ meta: true, version: "v1.19.31" }, "mihomo"), "Mihomo v1.19.31");
assert.equal(normalizeCoreVersion({ premium: true, version: "2023.08.17" }, "clash"), "2023.08.17 Premium");
assert.equal(normalizeCoreVersion({}, "mihomo"), "Unknown");

test("Mihomo TCP and UDP text records provide copyable endpoints without overriding structured values", () => {
    const message =
        "[TCP] 127.0.0.1:12001(app, uid=0) --> site.example:443 match Domain(site.example) using Group[Node]";
    assert.deepEqual(normalizeStructuredLog({ type: "info", payload: message }).fields, [
        { key: "rAddr", value: "site.example:443" },
        { key: "network", value: "tcp" },
        { key: "lAddr", value: "127.0.0.1:12001" },
        { key: "rule", value: "Domain(site.example)" }
    ]);
    assert.deepEqual(normalizeStructuredLog({ message, fields: { rAddr: "alias:443" } }).fields, [
        { key: "rAddr", value: "alias:443" }
    ]);
    const line = 'time="2026-09-22T13:29:14+08:00" level=info msg="[UDP] [::1]:5353 --> [2001:db8::1]:53 using DIRECT"';
    assert.equal(parseCoreLogLine(line).fields[0].value, "[2001:db8::1]:53");
    for (const record of [
        "[TCP] x --> user@example.org:443 using DIRECT",
        "[UDP] x --> host:65536 using DIRECT",
        "[DNS] x --> 1.2.3.4:53 using DIRECT",
        "[TCP] x --> host:80 unrelated",
        "[TCP] x --> https://example.org:443 using DIRECT"
    ])
        assert.deepEqual(normalizeStructuredLog({ message: record }).fields, []);
});

assert.deepEqual(
    normalizeStructuredLog({
        time: "13:29:14",
        level: "debug",
        message: "request",
        fields: { network: "tcp", destination: "example.com" }
    }),
    {
        time: "13:29:14",
        level: "debug",
        message: "request",
        fields: [
            { key: "network", value: "tcp" },
            { key: "destination", value: "example.com" }
        ]
    }
);

assert.deepEqual(
    parseCoreLogLine('time="2026-09-22T13:29:14.330153600+08:00" level=info msg="[TCP] example.com" network=tcp'),
    {
        time: "13:29:14",
        level: "info",
        message: "[TCP] example.com",
        fields: [{ key: "network", value: "tcp" }]
    }
);
assert.deepEqual(parseCoreLogLine("13:29:14 INF [TCP] example.com"), {
    time: "13:29:14",
    level: "info",
    message: "[TCP] example.com",
    fields: []
});

test("quoted log fields close only after an even run of backslashes", () => {
    const prefix = 'time="today" level=info msg=';
    for (const count of [0, 1, 2, 3, 1000, 1001]) {
        const slashes = "\\".repeat(count);
        const suffix = count % 2 ? '"tail"' : '"';
        const parsed = parseCoreLogLine(prefix + '"' + slashes + suffix + ' key="a\\tb"');
        assert.equal(parsed.message, "\\".repeat(Math.floor(count / 2)) + (count % 2 ? '"tail' : ""));
        assert.deepEqual(parsed.fields, [{ key: "key", value: "a\\tb" }]);
    }
    for (const bad of [
        '"unclosed\\"',
        '"closed"trailing',
        "ok bad key=value",
        "ok bad\tkey=value",
        "ok =x",
        "ok " + "k".repeat(100000)
    ]) {
        assert.equal(parseCoreLogLine(prefix + bad), null);
    }
    assert.deepEqual(parseCoreLogLine(prefix + "ok\tkey=x=y").fields, [{ key: "key", value: "x=y" }]);
});

assert.deepEqual(
    normalizeConnectionsSnapshot({
        uploadTotal: 0,
        downloadTotal: 0,
        connections: null,
        memory: 0
    }),
    {
        uploadTotal: 0,
        downloadTotal: 0,
        connections: [],
        memory: 0
    }
);

const normalizedConnection = normalizeConnectionsSnapshot({
    connections: [{ id: "1", chains: null, metadata: null }]
});
assert.deepEqual(normalizedConnection.connections[0].chains, []);
assert.deepEqual(normalizedConnection.connections[0].metadata, {});

for (const [core, data, display] of [
    ["clash", { premium: true, version: "2023.08.17" }, "2023.08.17 Premium"],
    ["mihomo", { meta: true, version: "v1.19.31" }, "Mihomo v1.19.31"],
    ["mihomo", {}, "Unknown"]
]) {
    test(`General displays the semantic version response for ${core}: ${display}`, async () => {
        const workflow = createGeneralPageOptions({
            cache: { get: () => undefined },
            keys: {},
            connectedStatus: "connected"
        });
        const view = {
            ...workflow.data(),
            ...workflow.methods,
            settings: { proxyCore: core },
            clashStatus: "connected",
            clashApi: { isReady: () => true, getVersion: async () => ({ status: 200, data }) }
        };
        await view.fetchCoreVersion();
        assert.equal(view.clashCoreVersion, display);
    });
}
test("the production Connections worker normalizes empty and legacy snapshots before exposing views", () => {
    const file = path.join(root, "app/main/src/workers/browser/connections-worker.js"),
        responses = [];
    const self = { postMessage: (value) => responses.push(value) };
    require("node:vm").runInNewContext(fs.readFileSync(file, "utf8"), {
        self,
        require: require("node:module").createRequire(file)
    });
    self.onmessage({
        origin: "",
        data: {
            id: 1,
            payload: JSON.stringify({ connections: null, uploadTotal: 0, downloadTotal: 0 }),
            query: { height: 200 }
        }
    });
    assert.equal(responses[0].view.total, 0);
    assert.deepEqual(responses[0].view.rows, []);
    self.onmessage({
        origin: "",
        data: {
            id: 2,
            payload: JSON.stringify({
                connections: [{ id: "1", chains: null, metadata: null, upload: 0, download: 0 }]
            }),
            query: { height: 200, detailId: "1" }
        }
    });
    assert.deepEqual(responses[1].view.detail.chains, []);
    assert.deepEqual(responses[1].view.detail.metadata, {});
});
