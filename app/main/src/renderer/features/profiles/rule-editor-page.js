// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderRuleAlterView } = require("./rule-alter-view.template.html");
const { render: renderRuleEditor } = require("./rule-editor-page.template.html");

const { ProfileDocumentSession } = require("./profile-document-session");
const { profileConfig } = require("./profile-config-reader");

const { parseRule, serializeRule } = require("./rule-syntax");

/** @param {import("./profile-view-contracts").RuleEditorDependencies} dependencies */
function createRuleEditor({
    defineComponent,
    Vuex,
    getLanguage,
    moment,
    yaml,
    profileFiles,
    lodash,
    notify,
    cloneJson,
    schedule = setTimeout
}) {
    /** @type {{type:string,r:number,g:number,b:number}[]} */
    const colors = [];
    /** @type {WeakMap<object,ReturnType<typeof setTimeout>>} */
    const saveTimers = new WeakMap();
    const documents = new ProfileDocumentSession({
        repository: profileFiles,
        codec: yaml
    });

    const RuleAlterView = defineComponent(
        vueComponent({
            emits: ["done", "close"],
            props: { profileName: { type: String, required: true } },
            data() {
                return {
                    ruleTypes: [
                        "DOMAIN-SUFFIX",
                        "DOMAIN",
                        "DOMAIN-KEYWORD",
                        "IP-CIDR",
                        "SRC-IP-CIDR",
                        "GEOIP",
                        "PROCESS-NAME",
                        "DST-PORT",
                        "SRC-PORT",
                        "MATCH"
                    ],
                    selectedType: "",
                    proxyGroups: /** @type {string[]} */ ([]),
                    selectedGroup: "",
                    content: ""
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                profilesPath() {
                    return this.$store?.state.app.profilesPath ?? "";
                },
                ...Vuex.mapGetters(["clashAxiosClient"])
            },
            methods: {
                inputDone() {
                    let value = null;
                    if (this.selectedType === "MATCH" && this.selectedGroup) {
                        value = { type: this.selectedType, payload: "", proxy: this.selectedGroup };
                    } else if (this.content && this.selectedType && this.selectedGroup) {
                        value = { type: this.selectedType, payload: this.content, proxy: this.selectedGroup };
                    }
                    this.$emit("done", value);
                },
                handleMaskClick() {
                    this.$emit("close");
                }
            },
            beforeUnmount() {
                documents.retire(this);
            },
            async mounted() {
                documents.activate(this);
                try {
                    const document = await documents.read(this);
                    if (!document) return;
                    const config = profileConfig(document);
                    const proxies = config.proxies || [];
                    const groups = config["proxy-groups"] || [];
                    this.proxyGroups = [
                        "DIRECT",
                        "REJECT",
                        ...groups.map((group) => group.name),
                        ...proxies.map((proxy) => proxy.name)
                    ];
                } catch (_error) {
                    /* An unavailable core leaves the rule target list at its defaults. */
                }
            }
        }),
        renderRuleAlterView,
        "eea841c4"
    );

    const RuleEditor = defineComponent(
        vueComponent({
            emits: ["done", "error", "cancel"],
            props: { profileName: { type: String, required: true } },
            data() {
                return {
                    listData: /** @type {ReturnType<typeof import("./rule-syntax").parseRule>[]} */ ([]),
                    memoryData: /** @type {ReturnType<typeof import("./rule-syntax").parseRule>[]} */ ([]),
                    showAlterModel: false,
                    saveBtnText: /** @type {string|null} */ (null),
                    axiosSource: /** @type {AbortController|null} */ (null),
                    filterKeywords: "",
                    providers: /** @type {Record<string,Record<string,unknown>>} */ ({}),
                    loading: true,
                    loadFailed: false,
                    saving: false,
                    queueFilter: /** @type {import("lodash").DebouncedFunc<()=>void>|null} */ (null)
                };
            },
            components: { RuleAlterView },
            computed: {
                labels() {
                    return getLanguage();
                },
                profiles() {
                    return this.$store.state.app.profiles;
                },
                profilesPath() {
                    return this.$store?.state.app.profilesPath ?? "";
                },
                ...Vuex.mapGetters(["clashAxiosClient"])
            },
            methods: {
                /** @param {ReturnType<typeof parseRule>} rule */
                async handleRuleClick(rule) {
                    if (rule.type !== "RULE-SET") return;
                    const operation = documents.capture(this);
                    try {
                        const response = await this.clashApi.updateRuleProvider(rule.payload);
                        if (!operation.current()) return;
                        if (response.status === 204) {
                            await this.refreshProviders();
                            if (!operation.current()) return;
                            notify("Success", `RULE-SET [${rule.payload}] has been updated!`);
                        } else notify("Failed", `RULE-SET [${rule.payload}] update failed(Server Error)!`);
                    } catch (_error) {
                        if (!operation.current()) return;
                        notify("Failed", `RULE-SET [${rule.payload}] ${getLanguage().updateFailedNetErr()}`);
                    }
                },
                /** @param {string|number|Date} value */
                fromNow(value) {
                    return moment(value).locale(getLanguage().locale()).fromNow();
                },
                /** @param {string} payload */
                providerOfPayload(payload) {
                    return this.providers[payload] || null;
                },
                /** @param {boolean} top @param {ReturnType<typeof parseRule>} item @param {number} index */
                moveItem(top, item, index) {
                    if (!this.removeItem(item, index)) return;
                    if (top) this.memoryData.unshift(item);
                    else this.memoryData.push(item);
                    this.refreshFilteredRules();
                },
                /** @param {string} type */
                randomBGC(type) {
                    const existing = colors.find((value) => value.type === type);
                    if (existing) return { "background-color": `rgb(${existing.r},${existing.g},${existing.b})` };
                    const value = {
                        type,
                        r: Math.floor(100 * Math.random() + 10),
                        g: Math.floor(100 * Math.random() + 10),
                        b: Math.floor(100 * Math.random() + 10)
                    };
                    colors.push(value);
                    return { "background-color": `rgb(${value.r},${value.g},${value.b})` };
                },
                /** @param {ReturnType<typeof parseRule>|null} value */
                inputDone(value) {
                    this.showAlterModel = false;
                    if (value) {
                        this.memoryData.unshift(value);
                        this.refreshFilteredRules();
                    }
                },
                /** @param {Event} event */
                handleFilterKeywordInput(event) {
                    const target = event.target;
                    if (
                        !target ||
                        !("value" in target) ||
                        typeof target.value !== "string" ||
                        ("composing" in target && target.composing)
                    )
                        return;
                    this.filterKeywords = target.value;
                    this.queueFilter?.();
                },
                refreshFilteredRules() {
                    const text = this.filterKeywords.trim();
                    let expression;
                    try {
                        expression = new RegExp(text.split(/\s+/).join("|"), "i");
                    } catch (_invalidRegex) {
                        expression = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
                    }
                    this.listData = this.memoryData
                        .filter(
                            (rule) =>
                                expression.test(rule.proxy) ||
                                expression.test(rule.payload) ||
                                expression.test(rule.type)
                        )
                        .slice(0, 100);
                },
                async applyRules() {
                    if (this.loading || this.loadFailed || this.saving || !documents.isLoaded(this)) return false;
                    const operation = documents.capture(this);
                    this.saving = true;
                    try {
                        const rules = cloneJson(this.memoryData).map(serializeRule);
                        if (
                            !(await documents.update(this, (config) => {
                                config.rules = rules;
                            }))
                        )
                            return false;
                        this.$emit("done");
                        this.saveBtnText = "Done";
                    } catch (_error) {
                        if (!operation.current()) return false;
                        this.$emit("error");
                        this.saveBtnText = "Fail";
                    } finally {
                        if (operation.current()) this.saving = false;
                    }
                    if (!operation.current()) return;
                    const timer = saveTimers.get(this);
                    if (timer !== undefined) clearTimeout(timer);
                    saveTimers.set(
                        this,
                        schedule(() => {
                            if (operation.current()) this.saveBtnText = null;
                        }, 3000)
                    );
                },
                /** @param {ReturnType<typeof parseRule>} item @param {number} index */
                removeItem(item, index) {
                    const memoryIndex = this.memoryData.indexOf(item);
                    if (memoryIndex > -1) {
                        this.memoryData.splice(memoryIndex, 1);
                        this.refreshFilteredRules();
                        return true;
                    }
                    return false;
                },
                async refreshProviders() {
                    const operation = documents.capture(this);
                    try {
                        const providerResponse = await this.clashApi.getRuleProviders();
                        if (operation.current()) {
                            const providers = providerResponse.data?.providers;
                            this.providers =
                                providers && typeof providers === "object" && !Array.isArray(providers)
                                    ? Object.fromEntries(
                                          Object.entries(providers).filter(
                                              ([, provider]) => provider && typeof provider === "object"
                                          )
                                      )
                                    : {};
                        }
                    } catch (_offline) {
                        /* Provider metadata is optional when the core is offline. */
                    }
                },
                async loadData() {
                    const operation = documents.capture(this);
                    this.loading = true;
                    this.loadFailed = false;
                    this.saving = false;
                    try {
                        const document = await documents.read(this);
                        if (!document) return;
                        const config = profileConfig(document);
                        this.memoryData = (config.rules || []).map(parseRule);
                        this.refreshFilteredRules();
                        this.loading = false;
                    } catch (_error) {
                        if (operation.current()) {
                            this.loadFailed = true;
                            this.saveBtnText = "Fail";
                            this.loading = false;
                        }
                    }
                    if (operation.current()) await this.refreshProviders();
                }
            },
            created() {
                this.queueFilter = lodash.debounce(() => this.refreshFilteredRules(), 500);
            },
            watch: {
                profileName() {
                    this.loadData();
                },
                profilesPath() {
                    this.loadData();
                }
            },
            beforeUnmount() {
                documents.retire(this);
                this.queueFilter?.cancel?.();
                const timer = saveTimers.get(this);
                if (timer !== undefined) clearTimeout(timer);
                saveTimers.delete(this);
            },
            mounted() {
                documents.activate(this);
                this.loadData();
            }
        }),
        renderRuleEditor,
        "459dde1e"
    );

    return RuleEditor;
}

module.exports = { createRuleEditor };
