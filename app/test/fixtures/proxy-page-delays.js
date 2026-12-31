"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const yaml = require("../../main/node_modules/yaml");
const { CancelToken } = require("../../main/node_modules/axios");
const { ProxySession } = require("../../main/src/renderer/features/proxies/proxy-session");

// Terminate CONNECT locally. Neither a failed nor a successful probe forwards traffic.
async function loopbackProxy(url, available) {
    const sockets = new Set();
    const target = new URL(url).host;
    const server = http.createServer();
    server.on("connect", (request, socket) => {
        socket.once("error", () => socket.destroy());
        if (request.url !== target || !available) return socket.destroy();
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.once("end", () => socket.destroy());
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        socket.on("data", async () => {
            await wait(30);
            if (!socket.destroyed) socket.write("HTTP/1.1 204 No Content\r\n\r\n");
        });
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return {
        node: (name) => ({ name, type: "http", server: "127.0.0.1", port: server.address().port }),
        recover() {
            available = true;
        },
        async close() {
            for (const socket of sockets) socket.destroy();
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

async function verifyProxyPageDelays(core, api, url, home) {
    const working = await loopbackProxy(url, true);
    const offline = await loopbackProxy(url, false);
    const file = "delay-provider.yaml";
    const payload = {
        proxies: [working.node("Local"), offline.node("Offline")],
        "proxy-providers": {
            source: { type: "file", path: "./" + file, "health-check": { enable: false, url, interval: 600 } }
        },
        "proxy-groups": [
            { name: "Parent", type: "select", proxies: ["Inner", "Local", "Offline", "DIRECT", "REJECT"] },
            { name: "Other", type: "select", proxies: ["DIRECT", "Local", "Offline"] },
            { name: "Inner", type: "select", proxies: ["REJECT", "DIRECT"] },
            { name: "Provider", type: "select", use: ["source"] }
        ],
        rules: ["MATCH,Parent"]
    };
    const view = {
        settings: { proxyCore: core, latencyUrl: url, latencyTimeout: 2000 },
        currentProfilePayload: payload,
        homeState: { proxyBusy: false },
        clashApi: api,
        delayKeyName: "delay",
        proxies: [],
        testingProxyNames: [],
        axiosCancelTokens: [],
        get proxyInMode() {
            return this.proxies.filter((group) => group.data.type === "Selector" && group.name !== "GLOBAL");
        }
    };
    const session = new ProxySession(view, { CancelToken });
    const group = (name) => view.proxyInMode.find((item) => item.name === name);
    const row = (parent, name) => group(parent).data.all.find((item) => item.name === name);
    try {
        fs.writeFileSync(path.join(home, file), yaml.stringify({ proxies: [working.node("Provided")] }));
        assert.equal((await api.putConfig({ payload: yaml.stringify(payload) })).status, 204);
        assert.equal((await api.selectProxy("Inner", "REJECT")).status, 204);
        assert.ok((await api.testProxyDelay("Inner", { params: { timeout: 2000, url } })).status >= 400);
        assert.equal((await api.selectProxy("Inner", "DIRECT")).status, 204);
        const before = (await api.getProxies()).data.proxies;
        assert.equal(before.Inner.history.at(-1).delay, 0);
        assert.equal(before.Inner.alive, false);
        assert.equal(before.DIRECT.history.length, 0);
        session.activate();
        await session.fetchData();
        const deadline = Date.now() + 5000;
        while (view.testingProxyNames.length && Date.now() < deadline) await wait(10);
        assert.deepEqual(view.testingProxyNames, []);
        const after = (await api.getProxies()).data.proxies;
        for (const name of ["Inner", "Local", "DIRECT"]) {
            assert.ok(after[name].history.at(-1).delay > 0, core + " must test " + name);
            assert.equal(after[name].alive, true);
            assert.equal(after[name].history.length, before[name].history.length + 1);
        }
        assert.equal(after.Offline.history.at(-1).delay, 0);
        assert.equal(after.Offline.alive, false);
        assert.equal(after.REJECT.history.length, before.REJECT.history.length);
        const provided = (await api.getProxyProviders()).data.providers.source.proxies[0];
        assert.ok(provided.history.at(-1).delay > 0);
        for (const periodic of [false, true]) {
            if (periodic) await session.fetchData(true);
            assert.deepEqual(view.testingProxyNames, []);
            for (const name of ["Inner", "Local", "DIRECT"]) {
                const member = row("Parent", name);
                assert.equal(member.latency, after[name].history.at(-1).delay + " ms");
                assert.equal(member.alive, true);
            }
            assert.equal(row("Provider", "Provided").latency, provided.history.at(-1).delay + " ms");
            assert.equal(row("Other", "Offline").latency, 0);
            assert.equal(group("Inner").data.now, "DIRECT");
            assert.equal(group("Parent").data.now, "Inner");
        }
        offline.recover();
        await session.handleSingleSpeedtest(group("Parent"), row("Parent", "Offline"));
        assert.equal(row("Other", "Offline").alive, true);
        assert.ok(row("Other", "Offline").delay < Number.MAX_SAFE_INTEGER);
        view.settings.latencyTimeout = 5;
        await session.handleSingleSpeedtest(group("Parent"), row("Parent", "DIRECT"));
        assert.equal(row("Other", "DIRECT").latency, 0);
        assert.equal(row("Other", "DIRECT").alive, false);
        view.settings.latencyTimeout = 2000;
        await session.handleSingleSpeedtest(group("Parent"), row("Parent", "DIRECT"));
        await session.fetchData(true);
        assert.equal(row("Other", "DIRECT").alive, true);
        assert.equal(row("Parent", "Offline").alive, true);
    } finally {
        session.retire();
        await Promise.all([working.close(), offline.close()]);
    }
}

module.exports = { verifyProxyPageDelays };
