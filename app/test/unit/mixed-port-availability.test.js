"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const dgram = require("node:dgram");
const { wildcardRestriction } = require("../fixtures/wildcard-restriction");
const { EventEmitter } = require("node:events");
const { randomInt } = require("node:crypto");
const { isMixedPortAvailable, mixedPortHost } = require("../../main/src/main/core/network/mixed-port-availability");

const available = (port, config = {}) => isMixedPortAvailable({ net, dgram, port, config });
async function freePort() {
    for (let attempt = 0; attempt < 100; attempt++) {
        const port = randomInt(20000, 60000);
        if (await available(port)) return port;
    }
    throw Error("No available test port");
}
const close = (socket) => new Promise((resolve) => socket.close(resolve));

test("native wildcard coverage requires explicit guest confirmation and loopback-only addresses", () => {
    const guest = { CFW_LOOPBACK_ONLY_GUEST: "1", npm_lifecycle_event: "test:wildcard" };
    const loopback = () => ({
        lo: [
            { internal: true, address: "127.0.0.1" },
            { internal: true, address: "::1" }
        ]
    });
    assert.match(wildcardRestriction({}, loopback), /npm run test:wildcard/);
    assert.match(
        wildcardRestriction({ CFW_LOOPBACK_ONLY_GUEST: "1", npm_lifecycle_event: "test" }, loopback),
        /npm run test:wildcard/
    );
    assert.throws(
        () => wildcardRestriction({ npm_lifecycle_event: "test:wildcard" }, loopback),
        /CFW_LOOPBACK_ONLY_GUEST/
    );
    assert.throws(() => wildcardRestriction({ CFW_LOOPBACK_ONLY_GUEST: "0" }, loopback), /CFW_LOOPBACK_ONLY_GUEST/);
    assert.equal(wildcardRestriction(guest, loopback), false);
    for (const addresses of [
        {},
        { lo: [] },
        { lo: [{ internal: true, address: "192.0.2.1" }] },
        { ...loopback(), other: [{ internal: false, address: "127.0.0.1" }] }
    ]) {
        assert.throws(() => wildcardRestriction(guest, () => addresses), /loopback-only/);
    }
    assert.throws(
        () =>
            wildcardRestriction(guest, () => {
                throw Error("enumeration failed");
            }),
        /enumeration failed/
    );
});

// A specific IPv4 listener may coexist with a wildcard on some kernels.
// Measure the host's bind policy independently for TCP and UDP.
async function wildcardCanBind(protocol, port) {
    const socket = protocol === "tcp" ? net.createServer() : dgram.createSocket("udp6");
    try {
        await new Promise((resolve, reject) => {
            socket.once("error", reject);
            if (protocol === "tcp") socket.listen(port, "::", resolve);
            else socket.bind(port, "::", resolve);
        });
    } catch (error) {
        try {
            socket.close();
        } catch {}
        if (error.code === "EADDRINUSE") return false;
        throw error;
    }
    await close(socket);
    return true;
}

test("mixed-port scope preserves loopback, distinct addresses, brackets and custom hostname semantics", () => {
    for (const [config, expected] of [
        [{ "allow-lan": false, "bind-address": "[::]" }, "127.0.0.1"],
        [{ "allow-lan": true }, "::"],
        [{ "allow-lan": true, "bind-address": "0.0.0.0", ipv6: false }, "::"],
        [{ "allow-lan": true, "bind-address": "127.0.0.2" }, "127.0.0.2"],
        [{ "allow-lan": true, "bind-address": "[::1]" }, "::1"],
        [{ "allow-lan": true, "bind-address": "localhost" }, "127.0.0.1"],
        [{ "allow-lan": true, "bind-address": "custom-host" }, null],
        [{ "allow-lan": true, "bind-address": "::1" }, null],
        [{ "allow-lan": true, "bind-address": true }, null],
        [{ "allow-lan": true, "bind-address": {} }, null]
    ])
        assert.equal(mixedPortHost(config, net.isIP), expected);
});

test("mixed-port preflight rejects TCP and UDP collisions while preserving same-port different-IP users", async (t) => {
    for (const protocol of ["tcp", "udp"]) {
        const port = await freePort();
        const socket = protocol === "tcp" ? net.createServer() : dgram.createSocket("udp4");
        let host = "127.0.0.2";
        const bind = () =>
            new Promise((resolve, reject) => {
                socket.once("error", reject);
                if (protocol === "tcp") socket.listen(port, host, resolve);
                else socket.bind(port, host, resolve);
            });
        try {
            await bind();
        } catch (error) {
            if (error.code !== "EADDRNOTAVAIL") throw error;
            t.diagnostic("No secondary IPv4 loopback alias, testing collisions on 127.0.0.1");
            host = "127.0.0.1";
            await bind();
        }
        try {
            assert.equal(await available(port), host !== "127.0.0.1", `${protocol}: loopback scope`);
            assert.equal(await available(port, { "allow-lan": true, "bind-address": host }), false);
            await t.test(
                `${protocol} wildcard versus a specific listener`,
                { skip: wildcardRestriction() },
                async () => {
                    const wildcardAvailable = await wildcardCanBind(protocol, port);
                    assert.equal(
                        await available(port, { "allow-lan": true, "bind-address": "*" }),
                        wildcardAvailable,
                        `${protocol} wildcard scope`
                    );
                    assert.equal(
                        await available(port, { "allow-lan": true, "bind-address": "0.0.0.0", ipv6: false }),
                        wildcardAvailable
                    );
                }
            );
        } finally {
            await close(socket);
        }
        assert.equal(await available(port), true, "both temporary probes must be released");
    }
    assert.equal(await available(0), false);
    assert.equal(await available(12345, { "allow-lan": true, "bind-address": "custom-host" }), null);
});

test("IPv6 mixed-port probes cover UDP collisions on a bracketed loopback address", async (t) => {
    const socket = dgram.createSocket("udp6");
    try {
        await new Promise((resolve, reject) => {
            socket.once("error", reject);
            socket.bind(0, "::1", resolve);
        });
    } catch (error) {
        try {
            socket.close();
        } catch {}
        if (["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"].includes(error.code))
            return t.skip("IPv6 loopback is unavailable");
        throw error;
    }
    try {
        assert.equal(await available(socket.address().port, { "allow-lan": true, "bind-address": "[::1]" }), false);
    } finally {
        await close(socket);
    }
});

test("mixed-port preflight rejects actual wildcard collisions on both protocols", async (t) => {
    const restriction = wildcardRestriction();
    if (restriction) return t.skip(restriction);
    for (const protocol of ["tcp", "udp"]) {
        const socket = protocol === "tcp" ? net.createServer() : dgram.createSocket("udp6");
        try {
            await new Promise((resolve, reject) => {
                socket.once("error", reject);
                if (protocol === "tcp") socket.listen({ host: "::", port: 0, ipv6Only: false }, resolve);
                else socket.bind({ address: "::", port: 0 }, resolve);
            });
        } catch (error) {
            try {
                socket.close();
            } catch {}
            // In the explicit guest gate, missing IPv6 cannot count as a verified wildcard collision.
            throw error;
        }
        try {
            assert.equal(
                await available(socket.address().port, { "allow-lan": true, "bind-address": "*" }),
                false,
                protocol
            );
        } finally {
            await close(socket);
        }
    }
});

test("wildcard spellings check exclusive dual-stack TCP and UDP and respect either kernel collision", async () => {
    for (const address of ["*", "0.0.0.0", "[::]"]) {
        for (const conflict of ["tcp", "udp", null]) {
            const calls = [];
            const closed = [];
            const socket = (protocol) => {
                const probe = new EventEmitter();
                probe[protocol === "tcp" ? "listen" : "bind"] = (options, callback) => {
                    calls.push([protocol, options]);
                    if (conflict === protocol) probe.emit("error", { code: "EADDRINUSE" });
                    else callback();
                };
                probe.close = (callback) => {
                    closed.push(protocol);
                    callback();
                };
                return probe;
            };
            const result = await isMixedPortAvailable({
                net: { isIP: net.isIP, createServer: () => socket("tcp") },
                dgram: {
                    createSocket(options) {
                        assert.deepEqual(options, { type: "udp6", reuseAddr: false, ipv6Only: false });
                        return socket("udp");
                    }
                },
                port: 24001,
                config: { "allow-lan": true, "bind-address": address, ipv6: false }
            });
            assert.equal(result, conflict === null);
            const expected = [["tcp", { host: "::", port: 24001, exclusive: true, ipv6Only: false }]];
            if (conflict !== "tcp") expected.push(["udp", { address: "::", port: 24001, exclusive: true }]);
            assert.deepEqual(calls, expected);
            assert.deepEqual(
                closed,
                expected.map(([protocol]) => protocol)
            );
        }
    }
});

test("wildcard fallback is limited to unsupported IPv6 and never hides collision or permission errors", async () => {
    for (const [code, permissionMayDiffer, expected, hosts] of [
        ["EAFNOSUPPORT", false, true, ["::", "0.0.0.0"]],
        ["EADDRINUSE", false, false, ["::"]],
        ["EACCES", false, false, ["::"]],
        ["EACCES", true, null, ["::"]],
        ["EADDRINUSE", true, false, ["::"]]
    ]) {
        const listened = [];
        const fakeNet = {
            isIP: net.isIP,
            createServer() {
                const socket = new EventEmitter();
                socket.listen = (options, callback) => {
                    listened.push(options.host);
                    queueMicrotask(() => (options.host === "::" ? socket.emit("error", { code }) : callback()));
                };
                socket.close = (callback) => callback();
                return socket;
            }
        };
        const fakeDgram = {
            createSocket() {
                const socket = new EventEmitter();
                socket.bind = (_options, callback) => queueMicrotask(callback);
                socket.close = (callback) => callback();
                return socket;
            }
        };
        assert.equal(
            await isMixedPortAvailable({
                net: fakeNet,
                dgram: fakeDgram,
                port: 12345,
                config: { "allow-lan": true },
                permissionMayDiffer
            }),
            expected
        );
        assert.deepEqual(listened, hosts);
    }
});
