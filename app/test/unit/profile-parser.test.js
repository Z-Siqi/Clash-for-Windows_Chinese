"use strict";

const { ProfileDownloadPlanner } = require("../../main/src/workers/utility/features/profiles/profile-download-plan");
const { ProfileRequests } = require("../../main/src/workers/utility/features/profiles/profile-requests");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const lodash = require("../../main/node_modules/lodash");
const releaseConfig = require("../../main/src/shared/core/release/release-config.json");
const { parseProfileYaml } = require("../../main/src/shared/core/clash-core/profile-yaml");
const {
    mergeProfileYaml,
    parseCommand,
    parseHeaderString,
    parseSubscriptionInfo
} = require("../../main/src/workers/utility/features/profiles/profile-document-policy");

const mergeDependencies = {
    yaml,
    cloneDeep: lodash.cloneDeep,
    reduce: lodash.reduce,
    shuffle: (values) => values.slice().reverse()
};

test("Parser deletion ignores missing names, resolves numeric-prefix names, and retains numeric index syntax", () => {
    const source = { proxies: [{ name: "first" }, { name: "01-US" }, { name: "last" }] };
    const run = (key) =>
        yaml
            .parse(mergeProfileYaml(yaml.stringify(source), { commands: [`proxies.(${key})-`] }, mergeDependencies))
            .proxies.map((item) => item.name);
    assert.deepEqual(run("absent"), ["first", "01-US", "last"]);
    assert.deepEqual(run("01-US"), ["first", "last"]);
    for (const key of ["1", "01", "0x1", "1e0", "1.5"]) assert.deepEqual(run(key), ["first", "last"], key);
    assert.deepEqual(run("999"), ["first", "01-US", "last"]);
});

test("Profile header values preserve colons and blank lines without relaxing malformed-header handling", () => {
    assert.deepEqual(parseHeaderString("\r\nReferer: https://example.test/path\r\nX-Time: 12:34:56\n\n"), {
        Referer: "https://example.test/path",
        "X-Time": "12:34:56"
    });
    assert.deepEqual(parseHeaderString("X-Empty:\n"), { "X-Empty": "" });
    assert.deepEqual(parseHeaderString("malformed"), {});
});

test("subscription header policy tracks overrides and rejects nested Axios header maps", () => {
    const settings = {
        headersText: yaml.stringify({
            headers: {
                " USER-AGENT ": "global-client",
                "X-Global": "global",
                common: { "X-Hidden": "nested" },
                get: { "X-Other": "nested" }
            }
        })
    };
    const requests = new ProfileRequests({ store: { state: { app: { settings } } }, yaml });
    const options = requests.subscriptionHeaderOptions({ "User-Agent": "profile-client", "X-Profile": "profile" });
    assert.deepEqual(options.headers, {
        pragma: "no-cache",
        "user-agent": "global-client",
        "X-Profile": "profile",
        "X-Global": "global"
    });
    assert.deepEqual(options.sensitiveHeaders.sort(), ["user-agent", "x-global", "x-profile"]);
    settings.headersText = "headers: [";
    assert.deepEqual(requests.subscriptionHeaderOptions(), {
        headers: { pragma: "no-cache", "user-agent": releaseConfig.subscriptionUserAgent },
        sensitiveHeaders: []
    });
});

test("a subscription rule update preserves merged nodes, dynamic groups and MRS definitions", () => {
    const input = [
        "node: &node { name: alpha, type: http, server: 127.0.0.1, port: 18768 }",
        "base: &base",
        "  proxies: [{ <<: *node }]",
        "  proxy-groups: [{ name: route, type: select, include-all-proxies: true }]",
        "  rule-providers: { local: { type: file, behavior: domain, format: mrs, path: ./local.mrs } }",
        "  rules: ['RULE-SET,local,route', 'MATCH,route']",
        "<<: *base"
    ].join("\n");
    const original = parseProfileYaml(yaml, input);
    const saved = mergeProfileYaml(
        input,
        {
            "prepend-rules": ["DOMAIN,new.example,DIRECT"],
            commands: ["proxy-groups.route.proxies=[]proxyNames"]
        },
        mergeDependencies
    );
    const updated = parseProfileYaml(yaml, saved);
    assert.deepEqual(updated.proxies, original.proxies);
    assert.deepEqual(updated["rule-providers"], original["rule-providers"]);
    assert.deepEqual(updated["proxy-groups"], [{ ...original["proxy-groups"][0], proxies: ["alpha"] }]);
    assert.deepEqual(updated.rules, ["DOMAIN,new.example,DIRECT", ...original.rules]);
});

test("large sets of simple YAML defaults have bounded retries without relaxing nested alias limits", () => {
    const repeat = (count, defaults) =>
        [
            "default: &item " + defaults,
            "proxies:",
            ...Array.from({ length: count }, (_, index) => "  - { <<: *item, name: p" + index + " }")
        ].join("\n");
    const large = repeat(1000, "{type: http, server: 127.0.0.1, port: 18987}");
    const parsed = parseProfileYaml(yaml, large);
    assert.equal(parsed.proxies.length, 1000);
    assert.equal(parsed.proxies[999].port, 18987);
    assert.equal(parseProfileYaml(yaml, large, { merge: false }).proxies.length, 1000);
    for (const unbounded of [
        repeat(4096, "{a: b}"),
        repeat(110, "{a: " + "x".repeat(24000) + "}"),
        "other: &base {a: b}\n" + repeat(150, "{nested: *base}"),
        "recursive: &list [*list]\n" + repeat(150, "{nested: *list}")
    ])
        assert.throws(() => parseProfileYaml(yaml, unbounded), /alias count/);
    assert.throws(() => parseProfileYaml(yaml, "value: *missing"), /Unresolved alias/);
});

test("profile parser commands retain nested names, generated proxy lists and scalar types", () => {
    assert.deepEqual(parseCommand("proxy-groups.(Group.One).proxies=[]proxyNames|^A$"), {
        path: ["proxy-groups", "Group.One", "proxies"],
        operation: parseCommand("value=x").operation,
        value: "[]proxyNames|^A$"
    });
    const result = yaml.parse(
        mergeProfileYaml(
            yaml.stringify({
                port: 7890,
                enabled: false,
                rules: ["MATCH,DIRECT"],
                proxies: [{ name: "A" }, { name: "B" }],
                "proxy-groups": [{ name: "Group.One", proxies: [] }]
            }),
            {
                "prepend-rules": ["DOMAIN,example.com,DIRECT"],
                "append-rules": ["MATCH,A"],
                "mix-proxy-providers": { remote: { type: "http" } },
                commands: ["proxy-groups.(Group.One).proxies=[]proxyNames|^A$", "port=9000", "enabled=true"]
            },
            mergeDependencies
        )
    );
    assert.deepEqual(result.rules, ["DOMAIN,example.com,DIRECT", "MATCH,DIRECT", "MATCH,A"]);
    assert.deepEqual(result["proxy-groups"][0].proxies, ["A"]);
    assert.equal(result.port, 9000);
    assert.equal(result.enabled, true);
    assert.equal(result["proxy-providers"].remote.type, "http");
});

test("profile parser preserves omitted sections when a mixin explicitly disables them", () => {
    const result = yaml.parse(
        mergeProfileYaml(
            "mode: rule\n",
            {
                "prepend-rules": null,
                "append-rules": null,
                "prepend-proxies": null,
                "append-proxies": null,
                "prepend-proxy-groups": null,
                "append-proxy-groups": null,
                "mix-proxy-providers": null,
                "mix-rule-providers": null
            },
            mergeDependencies
        )
    );
    assert.deepEqual(result, { mode: "rule" });
});

test("large declarative parser templates apply without inheriting executable parser actions", async () => {
    const { ProfileProcessing } = require("../../main/src/workers/utility/features/profiles/profile-processing");
    const profileParsersText = [
        "options: &group {type: select, include-all-proxies: true}",
        "ignored: &ignored {code: ignored}",
        "rules: &rules {prepend-rules: ['DOMAIN,unit.test,DIRECT']}",
        "parsers:",
        "  - <<: *ignored",
        "    reg: example",
        "    yaml:",
        "      <<: *rules",
        "      append-proxy-groups:",
        ...Array.from({ length: 150 }, (_, i) => "        - {<<: *group, name: g" + i + "}")
    ].join("\n");
    const processor = new ProfileProcessing(
        {
            ...mergeDependencies,
            store: {
                state: { app: { profiles: { files: [] }, settings: { profileParsersText } } },
                dispatch: async () => ""
            },
            fs: { createWriteStream: () => ({}) },
            Console: class {},
            compileScript: () => assert.fail("inherited script")
        },
        {}
    );
    const content = await processor.parseProfile("https://example.test", "rules: ['MATCH,DIRECT']");
    const config = parseProfileYaml(yaml, content);
    assert.deepEqual(config.rules, ["DOMAIN,unit.test,DIRECT", "MATCH,DIRECT"]);
    assert.equal(config["proxy-groups"].length, 150);
    assert.equal(config["proxy-groups"][149]["include-all-proxies"], true);
});

test("profile parser applies inline, YAML file, declarative and remote parsers in order", async () => {
    const calls = [];
    const fakeFs = {
        createWriteStream: (value) => ({ value }),
        promises: {
            async readFile(file) {
                return file.endsWith(".yaml") ? "append-rules:\n  - DOMAIN,file,DIRECT\n" : "file-script";
            }
        }
    };
    const store = {
        state: {
            app: {
                clashPath: "C:/cfw",
                profiles: { files: [{ time: "saved.yml", url: "https://example/profile", name: "saved" }] },
                settings: {
                    allowRemoteProfileParsers: true,
                    profileDownloadExceptionsText: yaml.stringify({
                        exceptions: [{ url: "https://example/parser.js", maxSizeMiB: 64, timeoutSeconds: 180 }]
                    }),
                    profileParsersText: yaml.stringify({
                        parsers: [
                            {
                                reg: "example",
                                code: "inline-script",
                                file: "parser.yaml",
                                yaml: { "append-rules": ["DOMAIN,declarative,DIRECT"] },
                                remote: { url: "https://example/parser.js", cache: true }
                            }
                        ]
                    })
                }
            }
        },
        dispatch: async (action) => {
            assert.equal(action, "getParserLogPath");
            return "parser.log";
        }
    };
    const parser = new ProfileDownloadPlanner({
        store,
        axios: {
            get: async (url, options) => {
                calls.push([url, options]);
                return { status: 200, data: "remote-script" };
            }
        },
        got() {},
        fs: fakeFs,
        path,
        yaml,
        cloneDeep: lodash.cloneDeep,
        reduce: lodash.reduce,
        shuffle: lodash.shuffle,
        compileScript: (source) => ({
            parse: async (value, context, profile) => {
                assert.equal(context.homeDir, "C:/cfw");
                assert.equal(profile.name, "saved");
                const data = yaml.parse(value);
                data[source.includes("remote-script") ? "remoteApplied" : "inlineApplied"] = true;
                return yaml.stringify(data);
            }
        }),
        Console: class {
            constructor(stream) {
                this.stream = stream;
            }
        },
        notify() {},
        diff3Merge() {},
        parseContentDisposition() {},
        HttpsProxyAgent: class {},
        getLanguage() {
            return {};
        }
    });
    const result = await parser.processing.parseProfile(
        "https://example/profile",
        "rules:\n  - MATCH,DIRECT\n",
        true,
        "saved.yml"
    );
    assert.match(result, /DOMAIN,file,DIRECT/);
    assert.match(result, /DOMAIN,declarative,DIRECT/);
    assert.equal(yaml.parse(result).inlineApplied, true);
    assert.equal(yaml.parse(result).remoteApplied, true);
    assert.equal(calls[0][1].headers["cache-control"], "max-age=3600");
    assert.equal(calls[0][1].maxContentLength, 64 * 1024 * 1024);
    assert.equal(calls[0][1].timeout, 180000);
});

test("profile parser rejects remote JavaScript unless the unsafe compatibility switch is explicit", async () => {
    let requested = false;
    const store = {
        state: {
            app: {
                clashPath: "C:/cfw",
                profiles: { files: [] },
                settings: {
                    profileParsersText: yaml.stringify({
                        parsers: [
                            {
                                reg: "example",
                                remote: { url: "https://example/parser.js" }
                            }
                        ]
                    })
                }
            }
        },
        dispatch: async () => "parser.log"
    };
    const parser = new ProfileDownloadPlanner({
        store,
        axios: {
            get: async () => {
                requested = true;
                return { status: 200, data: "" };
            }
        },
        got() {},
        fs: { createWriteStream: () => ({}) },
        path,
        yaml,
        cloneDeep: lodash.cloneDeep,
        reduce: lodash.reduce,
        shuffle: lodash.shuffle,
        compileScript() {},
        Console: class {},
        notify() {},
        diff3Merge() {},
        parseContentDisposition() {},
        HttpsProxyAgent: class {},
        getLanguage: () => ({})
    });
    await assert.rejects(parser.processing.parseProfile("https://example/profile", "mode: rule\n", true), (error) =>
        /disabled for security/.test(error.message)
    );
    assert.equal(requested, false);
});

test("profile download preserves request headers and appends a parsed profile", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-parser-"));
    const logPath = path.join(directory, "parser.log");
    const profileFs = {
        createWriteStream: () => ({}),
        existsSync: fs.existsSync,
        readFileSync: fs.readFileSync,
        promises: fs.promises,
        writeFileSync: fs.writeFileSync,
        renameSync: fs.renameSync,
        unlinkSync: fs.unlinkSync
    };
    const store = {
        state: {
            app: {
                clashPath: directory,
                profilesPath: directory,
                confData: { "mixed-port": 7890 },
                profiles: { files: [] },
                settings: {
                    headersText: "headers:\n  X-Global: global\n",
                    profileParsersText: "",
                    updateProfileThroughClashProxy: false
                }
            }
        },
        dispatch: async () => logPath
    };
    let request;
    const parser = new ProfileDownloadPlanner({
        store,
        axios: {
            get: async (url, options) => {
                request = { url, options };
                return {
                    status: 200,
                    data: "mode: rule\n",
                    headers: {
                        "content-disposition": "attachment",
                        "profile-update-interval": "12",
                        "subscription-userinfo": "upload=1; download=2; total=3; expire=4"
                    }
                };
            }
        },
        got() {},
        fs: profileFs,
        path,
        yaml,
        cloneDeep: lodash.cloneDeep,
        reduce: lodash.reduce,
        shuffle: lodash.shuffle,
        compileScript() {},
        Console: class {},
        notify() {},
        diff3Merge() {},
        parseContentDisposition: () => ({ parameters: { filename: "named.yml" } }),
        HttpsProxyAgent: class {},
        getLanguage: () => ({
            downloadProfile: () => "download",
            failedErrorHTTP: () => "http",
            failedWithError: () => "error",
            unknowErr: () => "unknown",
            diffChangeContainConflict: () => "conflict",
            failMergeProfile: () => "merge"
        })
    });
    try {
        const result = await parser.downloadProfile({
            url: "https://example/profile.yaml",
            headersString: "X-Request: request"
        });
        assert.deepEqual(result.result, { success: true, targetIndex: 0 });
        assert.equal(request.options.headers["X-Request"], "request");
        assert.equal(request.options.headers["X-Global"], "global");
        assert.equal(request.options.headers["user-agent"], releaseConfig.subscriptionUserAgent);
        await parser.downloadProfile({
            url: "https://example/custom.yaml",
            headersString: "User-Agent: custom-client"
        });
        assert.equal(request.options.headers["user-agent"], "custom-client");
        store.state.app.settings.headersText = "headers:\n  USER-AGENT: global-client\n";
        await parser.downloadProfile({
            url: "https://example/global.yaml",
            headersString: "user-agent: custom-client"
        });
        assert.equal(request.options.headers["user-agent"], "global-client");
        assert.equal(
            Object.keys(request.options.headers).filter((name) => name.toLowerCase() === "user-agent").length,
            1
        );
        assert.equal(result.mutations[0].type, "APPEND_PROFILE");
        assert.equal(result.mutations[0].payload.profile.name, "named.yml");
        assert.equal(result.mutations[0].payload.profile.interval, 12);
        assert.deepEqual(result.mutations[0].payload.profile.subInfo, { upload: 1, download: 2, total: 3, expire: 4 });
        assert.equal(result.writes[0].content, "mode: rule\n");
        assert.equal(fs.existsSync(result.writes[0].file), false);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("profile download through Clash uses Axios with an authenticated loopback proxy", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-proxy-"));
    const requests = [];
    const profileFs = {
        createWriteStream: () => ({}),
        existsSync: fs.existsSync,
        readFileSync: fs.readFileSync,
        promises: fs.promises,
        writeFileSync: fs.writeFileSync,
        renameSync: fs.renameSync,
        unlinkSync: fs.unlinkSync
    };
    class FakeHttpsProxyAgent {
        constructor(options) {
            this.options = options;
        }
        destroy() {}
    }
    const store = {
        state: {
            app: {
                clashPath: directory,
                profilesPath: directory,
                confData: { "mixed-port": 7890, authentication: ["user:pass"] },
                profiles: { files: [] },
                settings: { profileParsersText: "", updateProfileThroughClashProxy: true }
            }
        },
        dispatch: async () => path.join(directory, "parser.log"),
        commit() {}
    };
    const parser = new ProfileDownloadPlanner({
        store,
        axios: {
            get: async (url, options) => {
                requests.push({ url, options });
                return { status: 200, data: "mode: rule\n", headers: {} };
            }
        },
        got() {
            throw new Error("legacy Got transport must not be used");
        },
        fs: profileFs,
        path,
        yaml,
        cloneDeep: lodash.cloneDeep,
        reduce: lodash.reduce,
        shuffle: lodash.shuffle,
        compileScript() {},
        Console: class {},
        notify() {},
        diff3Merge() {},
        parseContentDisposition() {},
        HttpsProxyAgent: FakeHttpsProxyAgent,
        getLanguage: () => ({
            downloadProfile: () => "download",
            failedErrorHTTP: () => "http",
            failedWithError: () => "error",
            unknowErr: () => "unknown",
            diffChangeContainConflict: () => "conflict",
            failMergeProfile: () => "merge"
        })
    });
    try {
        assert.deepEqual((await parser.downloadProfile({ url: "https://example/profile.yaml" })).result, {
            success: true,
            targetIndex: 0
        });
        assert.equal(requests[0].options.proxy, false);
        assert.equal(requests[0].options.httpsAgent.options.proxy, "http://user:pass@127.0.0.1:7890");
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("subscription HTTP failures expose only a numeric status and never parse or commit the body", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const marker = require("node:crypto").randomUUID();
    const url = `https://example.invalid/${marker}?key=${marker}`;
    for (const proxy of [true, false]) {
        const planner = new ProfileDownloadPlanner({
            store: { state: { app: { profiles: { files: [] }, settings: { updateProfileThroughClashProxy: proxy } } } },
            getLanguage: () => createTranslator(proxy ? 1 : 0)
        });
        let parsed = false;
        planner.processing.parseProfile = () => {
            parsed = true;
        };
        for (const status of [404, marker, 999]) {
            const request = async () => {
                throw Object.assign(Error(url), {
                    response: { status, data: marker, headers: { "X-Private": marker } }
                });
            };
            if (proxy) planner.requests.proxiedRequest = request;
            else planner.requests.directRequest = request;
            const failure = await planner.downloadProfile({ url });
            assert.ok(!JSON.stringify(failure).includes(marker));
            assert.equal(failure.result.httpStatus, status === 404 ? 404 : undefined);
            assert.deepEqual([failure.mutations, failure.writes, failure.checks], [[], [], []]);
        }
        for (const status of [401, 404, 500, 99, 600, 200.1, marker, null]) {
            const request = async () => ({ status, data: `proxies: []\n# ${marker}`, headers: { "X-Debug": marker } });
            if (proxy) planner.requests.proxiedRequest = request;
            else planner.requests.directRequest = request;
            const failure = await planner.downloadProfile({ url, headersString: `X-Private: ${marker}` });
            assert.equal(failure.result.success, false);
            assert.ok(!JSON.stringify(failure).includes(marker));
            if (Number.isInteger(status) && status >= 100 && status <= 599) {
                assert.equal(failure.result.httpStatus, status);
                assert.ok(failure.result.message.includes(String(status)));
            } else assert.equal(failure.result.httpStatus, undefined);
            assert.equal(parsed, false);
            assert.deepEqual([failure.mutations, failure.writes, failure.checks], [[], [], []]);
        }
    }
});

test("profile metadata parsers keep legacy fallbacks", () => {
    assert.deepEqual(parseHeaderString("A: one\nB: two"), { A: "one", B: "two" });
    assert.deepEqual(parseHeaderString("broken"), {});
    assert.deepEqual(parseSubscriptionInfo("upload=5; total=9"), { upload: 5, total: 9 });
});

test("a plan captures only the selected identity and never writes profile content", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-plan-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const url = "https://example.test/shared";
    const files = [
        { time: "a.yml", url, name: "first" },
        { time: "b.yml", url, name: "second" }
    ];
    fs.writeFileSync(path.join(directory, "a.yml"), "first");
    fs.writeFileSync(path.join(directory, "b.yml"), "second");
    let requests = 0;
    const planner = new ProfileDownloadPlanner({
        store: {
            state: {
                app: {
                    clashPath: directory,
                    profilesPath: directory,
                    profiles: { files },
                    confData: {},
                    settings: { profileParsersText: yaml.stringify({ parsers: [{ url, code: "inspect" }] }) }
                }
            },
            dispatch: async () => path.join(directory, "parser.log")
        },
        axios: {
            get: async () => {
                requests++;
                return { status: 200, data: "new content", headers: {} };
            }
        },
        fs,
        path,
        yaml,
        Console: class {},
        compileScript: () => ({
            parse: async (content, _context, profile) => {
                assert.equal(profile.name, "second");
                return content;
            }
        }),
        notify() {},
        getLanguage: () => ({
            selectedProfileMissing: () => "missing",
            localFileAlreadyExist: () => "exists",
            downloadProfile: () => "download",
            failedWithError: () => " failed"
        }),
        parseContentDisposition: () => null
    });
    const plan = await planner.downloadProfile({ url, targetTime: "b.yml" });
    assert.equal(plan.result.success, true);
    assert.equal(plan.mutations[0].payload.profile.time, "b.yml");
    assert.equal(plan.writes[0].file, path.join(directory, "b.yml"));
    assert.equal(fs.readFileSync(path.join(directory, "b.yml"), "utf8"), "second");
    assert.equal(fs.readFileSync(path.join(directory, "a.yml"), "utf8"), "first");
    const missing = await planner.downloadProfile({ url, targetTime: "missing.yml" });
    assert.equal(missing.result.success, false);
    assert.equal(requests, 1);
});
