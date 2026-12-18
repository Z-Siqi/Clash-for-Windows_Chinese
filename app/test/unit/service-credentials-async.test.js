"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { ServiceCredentialStore } = require("../../main/src/main/core/network/service-credentials");
const { createClashServiceApi } = require("../../main/src/main/core/network/clash-service-api");

function rejectSync() {
    throw Error("synchronous filesystem access on credential request path");
}

test("application credentials use asynchronous IO, await file protection and authenticate through an async provider", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-async-credentials-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    let protectedFile = false,
        authorized = false;
    const files = {
        ...fs,
        realpathSync: rejectSync,
        readFileSync: rejectSync,
        writeFileSync: rejectSync,
        renameSync: rejectSync
    };
    const store = new ServiceCredentialStore({
        fs: files,
        path,
        crypto,
        protectFile: async (file) => {
            await Promise.resolve();
            assert.equal(path.basename(file), ".cfw-service-client.json");
            protectedFile = true;
        }
    });
    const created = await store.create(home);
    assert.equal(protectedFile, true);
    const loaded = await store.read(home);
    assert.equal(loaded.token === created.credentials.token, true);
    assert.equal(/^[a-f0-9]{64}$/.test(loaded.token), true);
    const api = createClashServiceApi({
        getCredentials: async () => store.read(home),
        client: {
            get: async (_url, options) => {
                authorized = options.headers.Authorization === `Bearer ${loaded.token}`;
                return { status: 200, headers: { "x-cfw-service-protocol": "2" } };
            }
        }
    });
    assert.equal((await api.ping()).status, 200);
    assert.equal(authorized, true);
});

test("asynchronous credential identity checks reject redirection before reading its contents", async () => {
    let read = false;
    const store = new ServiceCredentialStore({
        fs: {
            realpath: (value, callback) => callback(null, value === "/fixture" ? value : "/redirected/credentials"),
            promises: {
                readFile: async () => {
                    read = true;
                    throw Error("unreachable credential read");
                }
            }
        },
        path: path.posix
    });
    await assert.rejects(store.read("/fixture"), /Redirected service credentials/);
    assert.equal(read, false);
});

test("asynchronous credential failures expose only a safe error code", async () => {
    const api = createClashServiceApi({
        getCredentials: async () => {
            throw Error("synthetic-file-content");
        },
        client: {
            get: async () => {
                throw Error("HTTP must not be dispatched");
            }
        }
    });
    await assert.rejects(
        api.ping(),
        (error) => error.code === "CFW_SERVICE_CREDENTIALS_MISSING" && !error.message.includes("synthetic-file-content")
    );
});

test("asynchronous credential reads reject an oversized private file before parsing", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-credential-size-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.writeFileSync(path.join(home, ".cfw-service-client.json"), Buffer.alloc(65537));
    const store = new ServiceCredentialStore({ fs, path });
    await assert.rejects(store.read(home), /oversized/);
});

test("credential-bearing transport failures are replaced with safe diagnostics", async () => {
    const api = createClashServiceApi({
        getCredentials: () => ({ dataDirectory: "/fixture", token: "a".repeat(64) }),
        client: {
            get: async () => {
                throw Object.assign(Error("synthetic private request"), {
                    code: "ECONNABORTED",
                    config: { headers: { Authorization: "synthetic-private-header" } },
                    request: { body: "synthetic private request" }
                });
            }
        }
    });
    await assert.rejects(
        api.ping(),
        (error) =>
            error.code === "CFW_SERVICE_REQUEST_TIMEOUT" &&
            !("config" in error) &&
            !("request" in error) &&
            !JSON.stringify(error).includes("synthetic-private-header") &&
            !error.message.includes("synthetic private request")
    );
});

test(
    "async application reads preserve existing Windows 8.3 credential directory bindings",
    { skip: process.platform !== "win32" },
    async (t) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-credential-alias-"));
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        const alias = require("node:child_process")
            .execFileSync("cmd.exe", ["/d", "/c", 'for %I in ("%CFW_CREDENTIAL_TEST_HOME%") do @echo %~sI'], {
                env: { ...process.env, CFW_CREDENTIAL_TEST_HOME: home },
                windowsHide: true,
                windowsVerbatimArguments: true,
                encoding: "utf8"
            })
            .trim();
        if (!/~[0-9]/.test(alias)) return t.skip("8.3 names are unavailable on this volume");
        const legacy =
            await require("../../main/src/main/core/network/service-credentials").createServiceCredentialsAsync({
                fs,
                path,
                crypto,
                home: alias
            });
        const loaded = await new ServiceCredentialStore({ fs, path }).read(alias);
        assert.equal(loaded.token === legacy.credentials.token, true);
        assert.equal(loaded.dataDirectory, legacy.credentials.dataDirectory);
    }
);

test("connection reset remains recognizable without exposing authenticated transport metadata", async () => {
    const api = createClashServiceApi({
        getCredentials: () => ({ dataDirectory: "/fixture", token: "a".repeat(64) }),
        client: {
            get: async () => {
                throw Object.assign(Error("synthetic reset"), { code: "ECONNRESET", config: { private: true } });
            }
        }
    });
    await assert.rejects(api.ping(), (error) => error.code === "ECONNRESET" && !("config" in error));
});
