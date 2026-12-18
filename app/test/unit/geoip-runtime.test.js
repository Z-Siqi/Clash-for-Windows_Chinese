"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const zlib = require("node:zlib");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const tarStream = require("../../main/node_modules/tar-stream");
const { createGeoipRuntime } = require("../../main/src/main/features/clash-core/geoip-runtime");
const { NodeHttpAgents } = require("../../main/src/shared/core/network/node-http-agents");

function temporaryHome(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-geoip-test-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return home;
}
const database = Buffer.concat([Buffer.alloc(256), Buffer.from([171, 205, 239]), Buffer.from("MaxMind.com")]);

test("GeoIP update downloads from loopback and atomically replaces only the fixed database", async (t) => {
    const home = temporaryHome(t),
        progress = [];
    fs.writeFileSync(path.join(home, "Country.mmdb"), "old");
    let requests = 0,
        finished = false;
    const server = http.createServer((request, response) => {
        requests++;
        assert.equal(request.headers.connection, "keep-alive");
        response.once("finish", () => {
            finished = true;
        });
        response.write(database.subarray(0, 128));
        setImmediate(() => response.end(database.subarray(128)));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const runtime = createGeoipRuntime({
        fs: { promises: fs.promises },
        path,
        axios,
        zlib: { gunzip: zlib.gunzip },
        tarStream
    });
    const modified = await runtime.update({
        home,
        url: `http://127.0.0.1:${server.address().port}/fixture`,
        onProgress: (value) => progress.push(value)
    });
    assert.ok(modified > 0);
    assert.equal(requests, 1, "a read failure must not be hidden by an automatic retry");
    assert.equal(finished, true, "the complete response drains before committing the database");
    assert.deepEqual(fs.readFileSync(path.join(home, "Country.mmdb")), database);
    assert.equal(progress.at(-1), 1);
    assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
});

test("GeoIP rejects invalid payloads and failed atomic replacement preserves the previous database", async (t) => {
    const home = temporaryHome(t),
        target = path.join(home, "Country.mmdb");
    fs.writeFileSync(target, "previous");
    const runtime = (body) =>
        createGeoipRuntime({ fs, path, axios: { get: async () => ({ data: body }) }, zlib, tarStream });
    await assert.rejects(runtime(Buffer.from("bad")).update({ home, url: "https://fixture.invalid" }), /signature/);
    await assert.rejects(runtime(database).update({ home, url: "file:///untrusted" }), /Unsupported/);
    const failingFs = Object.assign({}, fs, {
        promises: {
            ...fs.promises,
            async rename() {
                throw new Error("fixture rename failure");
            }
        }
    });
    await assert.rejects(
        createGeoipRuntime({
            fs: failingFs,
            path,
            axios: { get: async () => ({ data: database }) },
            zlib,
            tarStream
        }).update({ home, url: "https://fixture.invalid" })
    );
    assert.equal(fs.readFileSync(target, "utf8"), "previous");
    assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
});

test("GeoIP rejects oversized downloads and archives with duplicate databases", async (t) => {
    const home = temporaryHome(t);
    fs.writeFileSync(path.join(home, "Country.mmdb"), "preserved");
    const runtime = (body) =>
        createGeoipRuntime({ fs, path, axios: { get: async () => ({ data: body }) }, zlib, tarStream });
    await assert.rejects(runtime(Buffer.alloc(33554433)).update({ home, url: "https://fixture.invalid" }), /too large/);
    const archive = tarStream.pack(),
        chunks = [];
    archive.on("data", (chunk) => chunks.push(chunk));
    const ended = new Promise((resolve) => archive.on("end", resolve));
    archive.entry({ name: "one/GeoLite2-Country.mmdb" }, database);
    archive.entry({ name: "two/GeoLite2-Country.mmdb" }, database);
    archive.finalize();
    await ended;
    await assert.rejects(
        runtime(zlib.gzipSync(Buffer.concat(chunks))).update({ home, token: "fixture-token" }),
        /Invalid/
    );
    assert.equal(fs.readFileSync(path.join(home, "Country.mmdb"), "utf8"), "preserved");
});

test("GeoIP archive entry names cannot select filesystem destinations", async (t) => {
    const home = temporaryHome(t),
        archive = tarStream.pack(),
        chunks = [];
    archive.on("data", (chunk) => chunks.push(chunk));
    const ended = new Promise((resolve) => archive.on("end", resolve));
    archive.entry({ name: "../../outside/GeoLite2-Country.mmdb" }, database);
    archive.finalize();
    await ended;
    const runtime = createGeoipRuntime({
        fs,
        path,
        axios: { get: async () => ({ data: zlib.gzipSync(Buffer.concat(chunks)) }) },
        zlib,
        tarStream
    });
    await runtime.update({ home, token: "fixture-token" });
    assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
    assert.deepEqual(fs.readFileSync(path.join(home, "Country.mmdb")), database);
});

test("GeoIP rejects a real decompressed response over the limit without replacing the database", async (t) => {
    const home = temporaryHome(t),
        target = path.join(home, "Country.mmdb");
    fs.writeFileSync(target, "preserved");
    const compressed = zlib.gzipSync(Buffer.alloc(33554433));
    const server = http.createServer((_request, response) => {
        response.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": compressed.length });
        response.end(compressed);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections?.();
            })
    );
    const runtime = createGeoipRuntime({ fs, path, axios, zlib, tarStream });
    await assert.rejects(
        runtime.update({ home, url: `http://127.0.0.1:${server.address().port}/oversized` }),
        /too large/
    );
    assert.equal(fs.readFileSync(target, "utf8"), "preserved");
    assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
});

test("an interrupted real response is not retried and cannot commit partial GeoIP bytes", async (t) => {
    const home = temporaryHome(t),
        target = path.join(home, "Country.mmdb");
    fs.writeFileSync(target, "preserved");
    let requests = 0;
    const server = http.createServer((_request, response) => {
        requests++;
        response.writeHead(200, { "Content-Length": database.length });
        response.write(database.subarray(0, 100));
        setImmediate(() => response.destroy());
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections?.();
            })
    );
    const runtime = createGeoipRuntime({ fs, path, axios, zlib, tarStream });
    await assert.rejects(runtime.update({ home, url: `http://127.0.0.1:${server.address().port}/interrupted` }));
    assert.equal(requests, 1);
    assert.equal(fs.readFileSync(target, "utf8"), "preserved");
    assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
});

test(
    "the whole-request deadline aborts a real partially drained body without a partial commit",
    { timeout: 10000 },
    async (t) => {
        const home = temporaryHome(t),
            target = path.join(home, "Country.mmdb");
        fs.writeFileSync(target, "preserved");
        const server = http.createServer((_request, response) => {
            response.writeHead(200, { "Content-Length": database.length });
            response.write(database.subarray(0, 128));
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        t.after(
            () =>
                new Promise((resolve) => {
                    server.close(resolve);
                    server.closeAllConnections?.();
                })
        );
        let expire, observedBody;
        const partial = new Promise((resolve) => {
            observedBody = resolve;
        });
        const runtime = createGeoipRuntime({
            fs,
            path,
            axios,
            zlib,
            tarStream,
            scheduleTimeout(callback, milliseconds) {
                assert.equal(milliseconds, 120000);
                expire = callback;
                const timer = setTimeout(callback, 30000);
                timer.unref();
                return timer;
            }
        });
        t.after(() => runtime.dispose());
        const updating = runtime.update({
            home,
            url: `http://127.0.0.1:${server.address().port}/stalled`,
            onProgress(value) {
                if (value > 0 && value < 1) observedBody();
            }
        });
        await partial;
        expire();
        await assert.rejects(updating, { code: "ERR_CANCELED" });
        assert.equal(fs.readFileSync(target, "utf8"), "preserved");
        assert.deepEqual(fs.readdirSync(home), ["Country.mmdb"]);
    }
);

for (const reason of ["deadline", "dispose"])
    test(`GeoIP ${reason} aborts the body and releases only owned agents once`, async (t) => {
        const home = temporaryHome(t),
            target = path.join(home, "Country.mmdb");
        fs.writeFileSync(target, "preserved");
        let started,
            signal,
            httpClosed = 0,
            httpsClosed = 0;
        const ready = new Promise((resolve) => {
            started = resolve;
        });
        const client = {
            get(_url, options) {
                signal = options.signal;
                started();
                return new Promise((_resolve, reject) =>
                    signal.addEventListener(
                        "abort",
                        () => {
                            reject(Object.assign(Error("Request cancelled"), { code: "ERR_CANCELED" }));
                        },
                        { once: true }
                    )
                );
            }
        };
        const runtime = createGeoipRuntime({
            fs,
            path,
            axios: client,
            zlib,
            tarStream,
            timeoutMs: 25,
            createAgents: () =>
                new NodeHttpAgents({
                    httpAgent: {
                        destroy() {
                            httpClosed++;
                        }
                    },
                    httpsAgent: {
                        destroy() {
                            httpsClosed++;
                        }
                    }
                })
        });
        const updating = runtime.update({ home, url: "https://fixture.invalid/pending" });
        await ready;
        if (reason === "dispose") {
            runtime.dispose();
            runtime.dispose();
        }
        await assert.rejects(updating, { code: "ERR_CANCELED" });
        assert.equal(signal.aborted, true);
        assert.equal(httpClosed, 1);
        assert.equal(httpsClosed, 1);
        assert.equal(fs.readFileSync(target, "utf8"), "preserved");
        if (reason === "dispose")
            await assert.rejects(runtime.update({ home, url: "https://fixture.invalid/closed" }), /closed/);
    });
