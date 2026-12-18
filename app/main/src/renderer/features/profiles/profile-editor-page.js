// @ts-check
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */
/**
 * @typedef {{
 *     name: string;
 *     type: string;
 *     _index?: number;
 *     url?: string;
 *     interval?: number;
 *     port?: string | number;
 *     server?: string;
 *     password?: string;
 *     "plugin-opts"?: { mode?: string; host?: string };
 *     "obfs-host"?: string;
 *     tls?: boolean;
 *     cipher?: string;
 *     uuid?: string;
 *     alterId?: string | number;
 *     "skip-cert-verify"?: boolean;
 *     network?: string;
 *     "ws-opts"?: { path?: string; headers?: unknown };
 *     username?: string;
 *     "client-fingerprint"?: string;
 *     udp?: boolean;
 *     sni?: string;
 *     alpn?: string | string[];
 *     "idle-session-check-interval"?: number;
 *     "idle-session-timeout"?: number;
 *     "min-idle-session"?: number;
 * } & Record<string, unknown>} EditorSource
 */

/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderAppendProxyView } = require("./append-proxy-view.template.html");
const { render: renderProfileEditor } = require("./profile-editor-page.template.html");

const { ProfileDocumentSession } = require("./profile-document-session");
const { profileConfig } = require("./profile-config-reader");

const { parsePort } = require("../../../shared/core/network/tcp-port");
const { supportsAnyTls } = require("../../../shared/core/clash-core/core-capabilities");
const {
    proxyNames,
    references,
    replaceReferences,
    removeReferences,
    invalidReferences,
    circularReferences
} = require("./profile-references");

const GROUPS = "proxy-groups";
const PROXIES = "proxies";

/** @param {PageBase & {buildProxyConfig:typeof import("./proxy-editor-config").buildProxyConfig,profileFiles:import("./profile-document-session").DocumentRepository,yaml:typeof import("yaml"),draggable:Component}} dependencies */
function createProfileEditor({ defineComponent, getLanguage, buildProxyConfig, profileFiles, yaml, draggable }) {
    const documents = new ProfileDocumentSession({
        repository: profileFiles,
        codec: yaml
    });
    const AppendProxyView = defineComponent(
        vueComponent({
            emits: ["inputDone", "inputCancel"],
            props: {
                type: { type: Number, required: true },
                data: { type: /** @type {import("vue").PropType<EditorSource>} */ (Object) },
                coreType: String
            },
            data() {
                return {
                    ssCipher: [
                        "aes-128-gcm",
                        "aes-192-gcm",
                        "aes-256-gcm",
                        "chacha20-ietf-poly1305",
                        "aes-128-ctr",
                        "aes-192-ctr",
                        "aes-256-ctr",
                        "aes-128-cfb",
                        "aes-192-cfb",
                        "aes-256-cfb",
                        "chacha20-ietf",
                        "xchacha20",
                        "rc4-md5",
                        "xchacha20-ietf-poly1305"
                    ],
                    vmessCipher: ["none", "auto", "aes-128-gcm", "chacha20-poly1305"],
                    pType: ["ss", "vmess", "socks5", "http", "anytls"],
                    gType: ["url-test", "fallback", "select", "load-balance"],
                    vmessType: ["tcp", "ws"],
                    groupName: "",
                    groupType: "select",
                    groupUrl: "https://www.gstatic.com/generate_204",
                    groupInterval: 600,
                    proxyType: "ss",
                    proxyName: "",
                    proxyServer: "",
                    proxyPort: /** @type {string|number} */ (""),
                    proxyChipher: "",
                    proxyPassword: "",
                    proxyUuid: "",
                    proxyAlterid: /** @type {string|number} */ (""),
                    proxyObfs: "",
                    proxyObfshost: "",
                    proxyTls: false,
                    proxyUsername: "",
                    alterIdx: -1,
                    proxySkipCertVerify: false,
                    proxyNetwork: "tcp",
                    proxyWsPath: "",
                    proxyWsHeaders: "",
                    proxyClientFingerprint: "chrome",
                    proxyUdp: true,
                    proxySni: "",
                    proxyAlpn: "h2,http/1.1",
                    proxyIdleSessionCheckInterval: 30,
                    proxyIdleSessionTimeout: 30,
                    proxyMinIdleSession: 0,
                    initialValues: /** @type {Record<string,unknown>|undefined} */ (undefined),
                    validationError: ""
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                proxyTypes() {
                    return this.pType.filter((type) => type !== "anytls" || supportsAnyTls(this.coreType));
                },
                protocolUnavailable() {
                    return this.type === 1 && this.proxyType === "anytls" && !supportsAnyTls(this.coreType);
                }
            },
            methods: {
                checkboxChecked(/** @type {"proxyTls"|"proxySkipCertVerify"} */ field) {
                    return Array.isArray(this[field]) ? this[field].includes(null) : this[field];
                },
                changeCheckbox(/** @type {"proxyTls"|"proxySkipCertVerify"} */ field, /** @type {Event} */ event) {
                    if (event.target instanceof HTMLInputElement) this[field] = event.target.checked;
                },
                confirmInput() {
                    this.validationError = "";
                    if (this.protocolUnavailable) {
                        this.validationError = getLanguage().anyTlsRequiresMihomo();
                        return;
                    }
                    if (!String(this.type === 0 ? this.groupName : this.proxyName).trim()) {
                        this.validationError = getLanguage().requiredFieldMissing();
                        return;
                    }
                    if (this.type === 1 && parsePort(this.proxyPort) === null) {
                        this.validationError = getLanguage().invalidPort();
                        return;
                    }
                    if (
                        this.type === 1 &&
                        this.proxyType === "vmess" &&
                        this.proxyNetwork === "ws" &&
                        this.proxyWsHeaders.trim()
                    ) {
                        try {
                            const headers = JSON.parse(this.proxyWsHeaders);
                            if (!headers || typeof headers !== "object" || Array.isArray(headers))
                                throw new Error("Invalid headers");
                        } catch (_invalidJson) {
                            this.validationError = getLanguage().invalidWebSocketHeaders();
                            return;
                        }
                    }
                    if (this.type === 0) {
                        /** @type {EditorSource} */
                        const content = {
                            ...(this.data || { proxies: [] }),
                            name: this.groupName,
                            type: this.groupType
                        };
                        delete content._index;
                        if (["url-test", "fallback", "load-balance"].includes(this.groupType)) {
                            content.url = this.groupUrl;
                            content.interval = this.groupInterval;
                        }
                        this.$emit("inputDone", { type: 0, content, index: this.alterIdx });
                    } else if (this.type === 1) {
                        const content = buildProxyConfig({
                            original: this.data,
                            initialValues: this.initialValues,
                            proxyType: this.proxyType,
                            proxyName: this.proxyName,
                            proxyServer: this.proxyServer,
                            proxyPort: this.proxyPort,
                            proxyChipher: this.proxyChipher,
                            proxyPassword: this.proxyPassword,
                            proxyUuid: this.proxyUuid,
                            proxyAlterid: this.proxyAlterid,
                            proxyObfs: this.proxyObfs,
                            proxyObfshost: this.proxyObfshost,
                            proxyTls: this.proxyTls,
                            proxyUsername: this.proxyUsername,
                            proxySkipCertVerify: this.proxySkipCertVerify,
                            proxyNetwork: this.proxyNetwork,
                            proxyWsPath: this.proxyWsPath,
                            proxyWsHeaders: this.proxyWsHeaders,
                            proxyClientFingerprint: this.proxyClientFingerprint,
                            proxyUdp: this.proxyUdp,
                            proxySni: this.proxySni,
                            proxyAlpn: this.proxyAlpn,
                            proxyIdleSessionCheckInterval: this.proxyIdleSessionCheckInterval,
                            proxyIdleSessionTimeout: this.proxyIdleSessionTimeout,
                            proxyMinIdleSession: this.proxyMinIdleSession
                        });
                        this.$emit("inputDone", { type: 1, content, index: this.alterIdx });
                    }
                }
            },
            mounted() {
                if (!this.data) return;
                if (this.type === 0) {
                    this.groupName = this.data.name;
                    this.groupType = this.data.type;
                    if ("url" in this.data) this.groupUrl = this.data.url ?? this.groupUrl;
                    if ("interval" in this.data) this.groupInterval = this.data.interval ?? this.groupInterval;
                } else if (this.type === 1) {
                    this.proxyName = this.data.name;
                    this.proxyPort = this.data.port ?? this.proxyPort;
                    this.proxyServer = this.data.server ?? this.proxyServer;
                    this.proxyType = this.data.type;
                    if ("password" in this.data) this.proxyPassword = this.data.password ?? this.proxyPassword;
                    if ("plugin" in this.data) {
                        const { mode, host } = this.data["plugin-opts"] || {};
                        this.proxyObfs = mode ?? this.proxyObfs;
                        this.proxyObfshost = host ?? this.proxyObfshost;
                    }
                    if ("obfs-host" in this.data) this.proxyObfshost = this.data["obfs-host"] ?? this.proxyObfshost;
                    if ("tls" in this.data) this.proxyTls = this.data.tls ?? this.proxyTls;
                    if ("cipher" in this.data) this.proxyChipher = this.data.cipher ?? this.proxyChipher;
                    if ("uuid" in this.data) this.proxyUuid = this.data.uuid ?? this.proxyUuid;
                    if ("alterId" in this.data) this.proxyAlterid = this.data.alterId ?? this.proxyAlterid;
                    if ("skip-cert-verify" in this.data)
                        this.proxySkipCertVerify = this.data["skip-cert-verify"] ?? this.proxySkipCertVerify;
                    if ("network" in this.data) this.proxyNetwork = this.data.network ?? this.proxyNetwork;
                    const ws = this.data["ws-opts"];
                    if (ws) {
                        if ("path" in ws) this.proxyWsPath = ws.path ?? this.proxyWsPath;
                        try {
                            if ("headers" in ws) this.proxyWsHeaders = JSON.stringify(ws.headers);
                        } catch (_error) {
                            /* Non-serializable optional headers leave the editable header field unchanged. */
                        }
                    }
                    if ("username" in this.data) this.proxyUsername = this.data.username ?? this.proxyUsername;
                    if ("client-fingerprint" in this.data)
                        this.proxyClientFingerprint = this.data["client-fingerprint"] ?? this.proxyClientFingerprint;
                    if ("udp" in this.data) this.proxyUdp = this.data.udp ?? this.proxyUdp;
                    if ("sni" in this.data) this.proxySni = this.data.sni ?? this.proxySni;
                    if ("alpn" in this.data)
                        this.proxyAlpn = Array.isArray(this.data.alpn)
                            ? this.data.alpn.join(",")
                            : (this.data.alpn ?? this.proxyAlpn);
                    if ("idle-session-check-interval" in this.data)
                        this.proxyIdleSessionCheckInterval =
                            this.data["idle-session-check-interval"] ?? this.proxyIdleSessionCheckInterval;
                    if ("idle-session-timeout" in this.data)
                        this.proxyIdleSessionTimeout =
                            this.data["idle-session-timeout"] ?? this.proxyIdleSessionTimeout;
                    if ("min-idle-session" in this.data)
                        this.proxyMinIdleSession = this.data["min-idle-session"] ?? this.proxyMinIdleSession;
                }
                this.alterIdx = this.data._index ?? -1;
                this.initialValues = { ...this.$data };
            }
        }),
        renderAppendProxyView,
        "f638b328"
    );

    const ProfileEditor = defineComponent(
        vueComponent({
            emits: ["done", "error", "cancel"],
            props: { profileName: { type: String, required: true } },
            components: { draggable, AppendProxyView },
            data() {
                return {
                    conf: /** @type {import("./profile-policy-types").ProfileConfig|null} */ (null),
                    specialProxies: [{ name: "DIRECT" }, { name: "REJECT" }],
                    addType: -1,
                    addData: /** @type {Record<string,unknown>|null} */ (null),
                    removedNames: /** @type {string[]} */ ([]),
                    referenceBusy: false,
                    loading: true,
                    loadFailed: false,
                    saving: false
                };
            },
            computed: {
                proxyCore() {
                    return this.$store?.state.app.settings?.proxyCore;
                },
                saveDisabled() {
                    return (
                        this.loading ||
                        this.loadFailed ||
                        this.saving ||
                        !this.conf ||
                        this.referenceBusy ||
                        !documents.isLoaded(this)
                    );
                },
                labels() {
                    return getLanguage();
                },
                sourceDragProps() {
                    return {
                        class: "dragArea",
                        clone: this.proxy2group,
                        group: { name: "people", pull: "clone", put: false, revertClone: true },
                        delay: 300,
                        animation: 200,
                        delayOnTouchOnly: true
                    };
                },
                saveBtn() {
                    return getLanguage().save();
                },
                /** @returns {string} */
                profilesPath() {
                    return this.$store?.state.app.profilesPath ?? "";
                }
            },
            methods: {
                /** @param {{name:string}} proxy */
                proxy2group(proxy) {
                    return proxy.name;
                },
                /** @param {number} group @param {number} index */
                removeFromGroup(group, index) {
                    this.conf?.[GROUPS]?.[group]?.proxies?.splice(index, 1);
                },
                /** @param {Event} event @param {number} index */
                removeFromProxies(event, index) {
                    event.stopPropagation();
                    return this.removeObject(PROXIES, index);
                },
                /** @param {Event} event @param {number} index */
                removeGroup(event, index) {
                    event.stopPropagation();
                    return this.removeObject(GROUPS, index);
                },
                /** @param {"proxies"|"proxy-groups"} kind @param {number} index */
                async removeObject(kind, index) {
                    const config = this.conf;
                    if (!config) return false;
                    if (this.referenceBusy) return false;
                    const object = config[kind]?.[index];
                    if (!object) return false;
                    const affected = references(config).filter((item) => item.target === object.name);
                    this.referenceBusy = true;
                    try {
                        let cleanReferences = false;
                        if (affected.length) {
                            const labels = getLanguage();
                            const message = `${labels.profileDeleteReferences({ name: object.name })}\n${affected.map((item) => item.path).join("\n")}`;
                            const [choice] = await this.$select({
                                title: labels.delete(),
                                message,
                                bounded: true,
                                items: [
                                    labels.cancel(),
                                    labels.profileReplaceAndDelete(),
                                    labels.profileDeleteWithReferences(),
                                    labels.profileDeleteKeepReferences()
                                ]
                            });
                            if (choice === 1) {
                                const targets = proxyNames(config, this.proxyCore).filter(
                                    (name) => name !== object.name
                                );
                                const [action, target] = await this.$select({
                                    title: labels.profileReplacementTarget(),
                                    choiceTitle: labels.profileReplacementTarget(),
                                    choiceItems: targets,
                                    items: [labels.cancel(), labels.profileReplaceAndDelete()]
                                });
                                if (action !== 1 || !Number.isInteger(target) || !targets[target]) return false;
                                const preview = profileConfig(JSON.parse(JSON.stringify(config)));
                                replaceReferences(preview, object.name, targets[target]);
                                preview[kind]?.splice(index, 1);
                                const cycles = circularReferences(preview);
                                if (cycles.length) {
                                    await this.$alert({
                                        content: `${labels.profileReferenceCycle()}\n${cycles.join("\n")}`
                                    });
                                    return false;
                                }
                                replaceReferences(config, object.name, targets[target]);
                            } else if (choice === 2) cleanReferences = true;
                            else if (choice !== 3) return false;
                        }
                        this.removedNames.push(object.name);
                        const items = config[kind];
                        const position = items?.indexOf(object);
                        if (items && position !== undefined && position >= 0) items.splice(position, 1);
                        if (cleanReferences) {
                            this.removedNames.push(...removeReferences(config, object.name));
                            this.conf = { ...config };
                        }
                        return true;
                    } catch (_cancelled) {
                        return false;
                    } finally {
                        this.referenceBusy = false;
                    }
                },
                /** @param {string} from @param {string} to */
                renameGroup(from, to) {
                    if (this.conf) replaceReferences(this.conf, from, to);
                },
                /** @param {string} from @param {string} to */
                renameRule(from, to) {
                    if (this.conf) replaceReferences(this.conf, from, to);
                },
                /** @param {{type:number,content:import("./profile-policy-types").ProxyNode & import("./profile-policy-types").ProxyGroup,index:number}} result */
                handleInputDone(result) {
                    const config = this.conf;
                    if (!config || !result?.content) return false;
                    const collection = result.type === 0 ? GROUPS : PROXIES;
                    const names = [...(config[GROUPS] || []), ...(config[PROXIES] || [])];
                    const old = config[collection]?.[result.index];
                    if (
                        names.some((item) => item !== old && item.name === result.content.name) ||
                        ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"].includes(
                            result.content.name
                        )
                    ) {
                        this.$alert({
                            content: getLanguage().profileDuplicateName({ name: result.content.name })
                        }).catch(() => {
                            /* The duplicate-name warning has been displayed; dismissal needs no action. */
                        });
                        return false;
                    }
                    this.addType = -1;
                    if (result.type === 0) {
                        if (result.index === -1) {
                            if (!config[GROUPS]) config[GROUPS] = [];
                            config[GROUPS].push(result.content);
                        } else {
                            const old = config[GROUPS]?.[result.index];
                            if (!old) return false;
                            const proxies = old.proxies;
                            const oldName = old.name;
                            if (proxies) result.content.proxies = proxies;
                            config[GROUPS]?.splice(result.index, 1, result.content);
                            this.renameGroup(oldName, result.content.name);
                        }
                    } else if (result.type === 1) {
                        if (result.index === -1) {
                            if (!config[PROXIES]) config[PROXIES] = [];
                            config[PROXIES].push(result.content);
                        } else {
                            const old = config[PROXIES]?.[result.index];
                            if (!old) return false;
                            const oldName = old.name;
                            config[PROXIES]?.splice(result.index, 1, result.content);
                            this.renameGroup(oldName, result.content.name);
                        }
                    }
                },
                newGroup() {
                    this.addType = 0;
                    this.addData = null;
                },
                /** @param {import("./profile-policy-types").ProxyGroup} group @param {number} index */
                editGroup(group, index) {
                    if (["url-test", "fallback", "select", "load-balance"].includes(group.type || "")) {
                        this.addType = 0;
                        this.addData = { ...group, _index: index };
                    } else this.$alert({ content: `${getLanguage().couldNotEditProxyGroupType()} [${group.type}].` });
                },
                newProxy() {
                    this.addType = 1;
                    this.addData = null;
                },
                /** @param {import("./profile-policy-types").ProxyNode} proxy @param {number} index */
                editProxy(proxy, index) {
                    if (["ss", "vmess", "http", "socks5", "anytls"].includes(proxy.type || "")) {
                        this.addType = 1;
                        this.addData = { ...proxy, _index: index };
                    } else this.$alert({ content: `${getLanguage().cannotEditProxyType()} [${proxy.type}].` });
                },
                async loadData() {
                    const operation = documents.capture(this);
                    this.loading = true;
                    this.loadFailed = false;
                    this.saving = false;
                    this.conf = null;
                    this.removedNames = [];
                    this.referenceBusy = false;
                    this.addType = -1;
                    try {
                        const config = await documents.read(this);
                        if (!config) return;
                        this.conf = profileConfig(config);
                        this.loading = false;
                    } catch (_error) {
                        // A failed replacement read cannot make the prior file's
                        // content saveable under this new profile identity.
                        if (operation.current()) {
                            this.loadFailed = true;
                            this.loading = false;
                        }
                    }
                },
                async saveData() {
                    if (
                        this.loading ||
                        this.loadFailed ||
                        this.saving ||
                        !this.conf ||
                        this.referenceBusy ||
                        !documents.isLoaded(this)
                    )
                        return false;
                    const missing = invalidReferences(this.conf, this.removedNames, this.proxyCore);
                    if (missing.length) {
                        await this.$alert({
                            title: getLanguage().failed(),
                            content: `${getLanguage().profileUnresolvedReferences()}\n${missing.map((item) => `${item.path}: ${item.target}`).join("\n")}`
                        });
                        return false;
                    }
                    const cycles = circularReferences(this.conf);
                    if (cycles.length) {
                        await this.$alert({
                            content: `${getLanguage().profileReferenceCycle()}\n${cycles.join("\n")}`
                        });
                        return false;
                    }
                    const operation = documents.capture(this);
                    this.saving = true;
                    try {
                        if (await documents.write(this, this.conf)) this.$emit("done");
                    } catch (_error) {
                        if (operation.current()) this.$emit("error");
                    } finally {
                        if (operation.current()) this.saving = false;
                    }
                }
            },
            watch: {
                profileName() {
                    this.loadData();
                },
                profilesPath() {
                    this.loadData();
                }
            },
            mounted() {
                documents.activate(this);
                this.loadData();
            },
            beforeUnmount() {
                documents.retire(this);
            }
        }),
        renderProfileEditor,
        "9e0b3cf4"
    );

    return ProfileEditor;
}

module.exports = { createProfileEditor };
