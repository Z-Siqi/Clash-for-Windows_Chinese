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
const { createProfileSections } = require("./profile-sections-view");
const { requiresResolver } = require("./dns-references");
const { vmessFormValues } = require("./profile-node-policy");
const { formInputs } = require("./profile-form-inputs");
const { describeGroupIcon } = require("../../core/ui/group-icon");
const { dialogBindings } = require("../../core/ui/dialog-focus");
const { reorderByKey } = require("../../core/ui/keyboard-navigation");
const { profileConfig, emptyStaticGroup, GROUP_TYPES } = require("./profile-config-reader");

const { parsePort } = require("../../../shared/core/network/tcp-port");
const {
    usesEndpoint,
    usesPeers,
    missingOption,
    optionFields,
    advancedNodeFields,
    applyOptions,
    displayOption,
    fieldRequirements,
    invalidNodeOption
} = require("./profile-option-fields");
const {
    isMihomo,
    proxyTypes,
    builtinGroupMembers,
    reservedProxyName
} = require("../../../shared/core/clash-core/core-capabilities");
const {
    references,
    referenceNameFilter,
    replacementTargets,
    replaceReferences,
    removeReferences,
    invalidReferences,
    circularReferences
} = require("./profile-references");

const GROUPS = "proxy-groups";
const PROXIES = "proxies";

/** @param {string} type */
function protocolDefaults(type) {
    return {
        proxyChipher: type === "vmess" ? "auto" : "",
        proxyPassword: "",
        proxyUuid: "",
        proxyAlterid: /** @type {string|number} */ (type === "vmess" ? 0 : ""),
        proxyObfs: "",
        proxyObfshost: "",
        proxyTls: false,
        proxyUsername: "",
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
        proxyMinIdleSession: 0
    };
}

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
                coreType: String,
                remoteIcons: Boolean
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
                    vmessCipher: ["none", "auto", "zero", "aes-128-gcm", "chacha20-poly1305"],
                    optionChanges: /** @type {Record<string,string>} */ ({}),
                    expandedOptions: false,
                    groupName: "",
                    groupType: "select",
                    groupUrl: "",
                    groupInterval: "",
                    proxyType: "ss",
                    proxyName: "",
                    proxyServer: "",
                    proxyPort: /** @type {string|number} */ (""),
                    alterIdx: -1,
                    ...protocolDefaults("ss"),
                    initialValues: /** @type {Record<string,unknown>|undefined} */ (undefined),
                    submitted: false
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                proxyTypes() {
                    return proxyTypes(this.coreType);
                },
                modernOptions() {
                    return isMihomo(this.coreType);
                },
                ciphers() {
                    if (this.proxyType === "vmess")
                        return this.modernOptions ? [...this.vmessCipher, "aes-128-cfb"] : this.vmessCipher;
                    if (!this.modernOptions) return [...this.ssCipher, "dummy"];
                    return [
                        "2022-blake3-aes-128-gcm",
                        "2022-blake3-aes-256-gcm",
                        "2022-blake3-chacha20-poly1305",
                        ...this.ssCipher,
                        "chacha20",
                        "none"
                    ];
                },
                gType() {
                    return GROUP_TYPES.filter((type) => type !== "relay" || !isMihomo(this.coreType));
                },
                vmessType() {
                    return ["tcp", "ws", "http", "h2", "grpc", ...(isMihomo(this.coreType) ? ["mkcp", "mekya"] : [])];
                },
                hasEndpoint() {
                    return usesEndpoint(this.proxyType);
                },
                basicFields() {
                    return formInputs(this);
                },
                inputValues() {
                    // The input descriptors bind only to fields declared by this form.
                    return /** @type {Record<string,unknown>} */ (this.$data);
                },
                draftValues() {
                    const same = this.type === 0 || this.data?.type === this.proxyType;
                    const changes = { ...this.optionChanges };
                    const values = { ...(same ? this.data : {}), ...changes };
                    // An empty YAML list or a comma-only provider list supplies no endpoints.
                    const lists = this.fields.filter(({ name }) => ["use", "peers", "listeners"].includes(name));
                    applyOptions(values, lists, changes, yaml);
                    return {
                        ...values,
                        ...Object.fromEntries(
                            this.basicFields.map((field) => [field.name, this.inputValues[field.model]])
                        )
                    };
                },
                requirements() {
                    const group = this.type === 0;
                    return fieldRequirements(
                        group ? this.groupType : this.proxyType,
                        group,
                        this.draftValues,
                        this.coreType
                    );
                },
                choiceLabel() {
                    if (this.proxyType === "openvpn") return this.labels.profileAuthentication();
                    return this.requirements.exclusive ? this.labels.profileExactlyOne() : this.labels.profileOneOf();
                },
                checked() {
                    return this.submitted ? this.checkInput() : undefined;
                },
                validationError() {
                    return this.checked?.message || "";
                },
                invalidFields() {
                    const invalid = new Set(this.checked?.field ? this.checked.field.split(" / ") : []);
                    if (!this.validationError) return invalid;
                    const { required, either } = this.requirements;
                    const empty = (/** @type {string} */ name) => {
                        const value = this.draftValues[name];
                        return missingOption(value) || (name === "tls" && value !== true && value !== "true");
                    };
                    for (const name of required) if (empty(name)) invalid.add(name);
                    if (either.every(empty)) for (const name of either) invalid.add(name);
                    return invalid;
                },
                iconPreview() {
                    // Editing a URL must never issue requests for partially typed addresses.
                    return describeGroupIcon(this.draftValues.icon);
                },
                iconHint() {
                    if (this.draftValues.hidden === true || this.draftValues.hidden === "true")
                        return getLanguage().profileGroupHidden();
                    if (this.iconPreview?.issue === "unsupported") return getLanguage().profileIconUnsupported();
                    if (this.iconPreview?.issue === "disabled" && !this.remoteIcons)
                        return getLanguage().profileIconRemoteOff();
                    return getLanguage().profileIconHint();
                },
                fields() {
                    return optionFields(
                        this.type === 0 ? this.groupType : this.proxyType,
                        this.type === 0,
                        this.coreType
                    );
                },
                advancedFields() {
                    return this.type === 1 ? advancedNodeFields(this.proxyType, this.coreType) : [];
                },
                protocolUnavailable() {
                    return this.type === 1
                        ? !this.proxyTypes.includes(this.proxyType)
                        : !this.gType.includes(this.groupType);
                }
            },
            methods: {
                dialogBindings,
                /** @param {string} name */
                inputAttributes(name) {
                    const required = this.requirements.required.has(name);
                    const invalid = this.invalidFields.has(name);
                    return {
                        name,
                        required,
                        "aria-required": String(required),
                        "aria-invalid": String(invalid),
                        "aria-describedby": invalid ? "proxy-input-error" : undefined
                    };
                },
                changeType() {
                    this.submitted = false;
                    if (this.type === 1) this.changeProtocol();
                    else if (
                        !this.data &&
                        !["select", "relay"].includes(this.groupType) &&
                        !this.groupUrl &&
                        !this.groupInterval &&
                        !(Array.isArray(this.draftValues.use) && this.draftValues.use.length)
                    ) {
                        this.groupUrl = "https://www.gstatic.com/generate_204";
                        this.groupInterval = "600";
                    }
                },
                changeProtocol() {
                    // Only the name and endpoint are shared across protocols.
                    const defaults = protocolDefaults(this.proxyType);
                    const original = this.data?.type === this.proxyType ? this.initialValues : undefined;
                    Object.assign(
                        this,
                        original
                            ? Object.fromEntries(Object.keys(defaults).map((key) => [key, original[key]]))
                            : defaults
                    );
                    this.optionChanges = {};
                    this.expandedOptions = false;
                    this.submitted = false;
                },
                /** @param {import("./profile-option-fields").OptionField} field */
                optionValue(field) {
                    if (Object.hasOwn(this.optionChanges, field.name)) return this.optionChanges[field.name];
                    const same = this.type === 0 || this.data?.type === this.proxyType;
                    return displayOption(field, same ? this.data?.[field.name] : undefined, yaml);
                },
                /** @param {string} name @param {Event} event */
                setOption(name, event) {
                    const input = event.target;
                    if (
                        input instanceof HTMLInputElement ||
                        input instanceof HTMLSelectElement ||
                        input instanceof HTMLTextAreaElement
                    )
                        this.optionChanges[name] = input.value;
                },
                /** @param {Record<string,unknown>} content */
                validateContent(content) {
                    const invalid = applyOptions(
                        content,
                        [...this.fields, ...this.advancedFields],
                        // Track new option keys as well as changes to existing ones.
                        { ...this.optionChanges },
                        yaml
                    );
                    if (invalid) return this.invalid(invalid);
                    if (this.type === 0 && !["select", "relay"].includes(this.groupType)) {
                        const { required } = fieldRequirements(this.groupType, true, content, this.coreType);
                        if (required.has("url") && !String(content.url ?? "").trim()) return this.invalid("url");
                        if (required.has("interval") && !(Number(content.interval) > 0))
                            return this.invalid("interval");
                    }
                    if (this.type === 1 && this.hasEndpoint) {
                        if (this.proxyType === "ss" && this.optionChanges.plugin === "") delete content["plugin-opts"];
                        const peers = this.proxyType === "wireguard" && usesPeers(content, this.coreType);
                        const range =
                            (this.proxyType === "mieru" && content["port-range"]) ||
                            (["hysteria", "hysteria2"].includes(this.proxyType) && content.ports);
                        if (parsePort(this.proxyPort) === null && (this.proxyPort !== "" || !(peers || range))) {
                            return this.invalid("port", getLanguage().invalidPort());
                        }
                        if (
                            !peers &&
                            !String(this.proxyServer).trim() &&
                            (this.data?.type !== this.proxyType || this.data.server)
                        ) {
                            return this.invalid("server");
                        }
                    }
                    const issue =
                        this.type === 1 && invalidNodeOption(this.proxyType, content, this.data, this.coreType);
                    if (issue) return this.invalid(issue);
                    return { content, field: "", message: "" };
                },
                /** @param {string} field @param {string} [message] */
                invalid(field, message) {
                    return {
                        field,
                        message: message || getLanguage().invalidProfileOption({ field }),
                        content: undefined
                    };
                },
                confirmInput() {
                    this.submitted = true;
                    const checked = this.checked;
                    if (!checked) return;
                    if (checked.content) {
                        this.$emit("inputDone", { type: this.type, content: checked.content, index: this.alterIdx });
                        return;
                    }
                    if (this.advancedFields.some((field) => this.invalidFields.has(field.name)))
                        this.expandedOptions = true;
                    this.$nextTick(() => {
                        const form = this.$refs.form;
                        if (!(form instanceof HTMLElement)) return;
                        const control = form.querySelector('[aria-invalid="true"]');
                        if (control instanceof HTMLElement) {
                            control.focus({ preventScroll: true });
                            control.scrollIntoView?.({ block: "center" });
                        }
                    });
                },
                checkboxChecked(/** @type {"proxyTls"|"proxySkipCertVerify"|"proxyUdp"} */ field) {
                    return Array.isArray(this[field]) ? this[field].includes(null) : this[field];
                },
                changeCheckbox(
                    /** @type {"proxyTls"|"proxySkipCertVerify"|"proxyUdp"} */ field,
                    /** @type {Event} */ event
                ) {
                    if (event.target instanceof HTMLInputElement) this[field] = event.target.checked;
                },
                checkInput() {
                    if (this.protocolUnavailable) {
                        return this.invalid(
                            "type",
                            this.type === 0
                                ? getLanguage().profileRelayUnsupported()
                                : this.proxyType === "anytls"
                                  ? getLanguage().anyTlsRequiresMihomo()
                                  : getLanguage().profileModernNodes({ types: this.proxyType })
                        );
                    }
                    if (!String(this.type === 0 ? this.groupName : this.proxyName).trim()) {
                        return this.invalid("name", getLanguage().requiredFieldMissing());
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
                            return this.invalid("ws-headers", getLanguage().invalidWebSocketHeaders());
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
                        if (this.basicFields.some((field) => field.name === "interval")) {
                            if (this.groupInterval !== this.initialValues?.groupInterval) {
                                if (String(this.groupInterval).trim() === "") delete content.interval;
                                else {
                                    if (
                                        !/^\d+$/.test(String(this.groupInterval)) ||
                                        !Number.isSafeInteger(Number(this.groupInterval))
                                    )
                                        return this.invalid("interval");
                                    content.interval = Number(this.groupInterval);
                                }
                            }
                            if (this.groupUrl !== this.initialValues?.groupUrl) {
                                if (this.groupUrl.trim()) content.url = this.groupUrl;
                                else delete content.url;
                            }
                        }
                        return this.validateContent(content);
                    } else {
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
                        return this.validateContent(content);
                    }
                }
            },
            mounted() {
                if (!this.data) return;
                if (this.type === 0) {
                    this.groupName = this.data.name;
                    this.groupType = this.data.type;
                    this.groupUrl = String(this.data.url ?? "");
                    this.groupInterval = String(this.data.interval ?? "");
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
                    if (this.proxyType === "vmess") Object.assign(this, vmessFormValues(this.data, this.coreType));
                    else if ("cipher" in this.data) this.proxyChipher = this.data.cipher ?? this.proxyChipher;
                    if ("uuid" in this.data) this.proxyUuid = this.data.uuid ?? this.proxyUuid;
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
            components: {
                draggable,
                AppendProxyView,
                ProfileSections: createProfileSections({ defineComponent, getLanguage, yaml })
            },
            data() {
                return {
                    conf: /** @type {import("./profile-policy-types").ProfileConfig|null} */ (null),
                    addType: -1,
                    showSections: false,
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
                supportsSections() {
                    return isMihomo(this.proxyCore);
                },
                remoteIcons() {
                    return this.$store?.state.app.settings?.allowRemoteGroupIcons === true;
                },
                specialProxies() {
                    return builtinGroupMembers(this.proxyCore).map((name) => ({ name }));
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
                        disabled: this.saving || this.referenceBusy,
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
                /** @param {KeyboardEvent} event @param {"proxies"|"proxy-groups"} list @param {number} index @param {number} [group] */
                reorder(event, list, index, group) {
                    const config = this.conf;
                    if (!config || this.saveDisabled || event.currentTarget !== event.target) return;
                    if (group !== undefined) {
                        const target = config[GROUPS]?.[group];
                        if (target?.proxies)
                            reorderByKey(event, target.proxies, index, (items) => {
                                target.proxies = items;
                            });
                    } else if (list === "proxies" && config.proxies)
                        reorderByKey(event, config.proxies, index, (items) => {
                            config.proxies = items;
                        });
                    else if (list === GROUPS && config[GROUPS])
                        reorderByKey(event, config[GROUPS], index, (items) => {
                            config[GROUPS] = items;
                        });
                },
                /** @param {number} index */
                async addMember(index) {
                    const config = this.conf;
                    const group = config?.[GROUPS]?.[index];
                    if (!group || !config || this.saveDisabled) return;
                    const labels = getLanguage();
                    const names = [...this.specialProxies, ...(config[GROUPS] || []), ...(config.proxies || [])]
                        .map((item) => item.name)
                        .filter((name) => name !== group.name && !group.proxies?.includes(name));
                    if (!names.length) return;
                    const operation = documents.capture(this);
                    this.referenceBusy = true;
                    try {
                        const [action, choice] = await this.$select({
                            title: labels.addGroupMember({ name: group.name }),
                            choiceTitle: labels.proxies(),
                            choiceItems: names,
                            items: [labels.cancel(), labels.add()]
                        });
                        if (
                            action === 1 &&
                            Number.isInteger(choice) &&
                            names[choice] &&
                            operation.current() &&
                            group === this.conf?.[GROUPS]?.[index]
                        ) {
                            group.proxies = [...(group.proxies || []), names[choice]];
                        }
                    } catch (_cancelled) {
                        // Closing the choice dialog leaves the group untouched.
                    } finally {
                        if (operation.current()) this.referenceBusy = false;
                    }
                },
                /** @param {{name:string}} proxy */
                proxy2group(proxy) {
                    return proxy.name;
                },
                /** @param {number} group @param {number} index */
                removeFromGroup(group, index) {
                    if (this.saving || this.referenceBusy) return;
                    const target = this.conf?.[GROUPS]?.[group];
                    // Other groups can share this array through a YAML anchor.
                    if (target?.proxies)
                        target.proxies = target.proxies.filter((_member, position) => position !== index);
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
                                const targets = replacementTargets(config, affected, this.proxyCore).filter(
                                    (name) => name !== object.name
                                );
                                if (!targets.length && affected.some((item) => item.resolver)) {
                                    await this.$alert({ content: labels.profileDnsResolverInUse() });
                                    return false;
                                }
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
                            } else if (choice === 2) {
                                if (requiresResolver(config.dns, object.name)) {
                                    await this.$alert({ content: labels.profileDnsResolverInUse() });
                                    return false;
                                }
                                cleanReferences = true;
                            } else if (choice !== 3) return false;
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
                    const affected =
                        old && old.name !== result.content.name
                            ? references(config).filter((item) => item.target === old.name)
                            : [];
                    if (!referenceNameFilter(affected)(result.content.name)) {
                        const labels = getLanguage();
                        this.$alert({
                            content: affected.some((item) => item.resolver)
                                ? labels.profileResolverNameInvalid()
                                : labels.profileInvalidReferenceName()
                        }).catch(() => {
                            // A dismissed warning keeps the edit open.
                        });
                        return false;
                    }
                    if (
                        names.some((item) => item !== old && item.name === result.content.name) ||
                        (old?.name !== result.content.name &&
                            reservedProxyName(this.proxyCore, result.content.name, result.type === 0))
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
                    if (GROUP_TYPES.includes(group.type || "")) {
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
                    if (proxyTypes("mihomo").includes(proxy.type || "")) {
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
                    this.showSections = false;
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
                    const empty = this.conf[GROUPS]?.filter(emptyStaticGroup) || [];
                    if (empty.length) {
                        await this.$alert({
                            content: [getLanguage().profileEmptyGroup(), ...empty.map((group) => group.name)].join("\n")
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
