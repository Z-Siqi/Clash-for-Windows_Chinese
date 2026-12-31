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
const { dialogBindings } = require("../../core/ui/dialog-focus");

const {
    parseRule,
    serializeRule,
    sourceParam,
    addCondition,
    validLogic,
    validRuleBranches,
    referencedBranches,
    mergeEditedRules,
    ruleExample
} = require("./rule-syntax");
const { ruleTypes, isMihomo, builtinProxyTargets } = require("../../../shared/core/clash-core/core-capabilities");
/** @typedef {ReturnType<typeof parseRule>} ParsedRule */

/** @param {ParsedRule} rule */
function ruleText(rule) {
    const text = serializeRule(rule);
    if (typeof text !== "string") throw Error("Invalid rule");
    return text;
}

/** @param {import("./profile-view-contracts").RuleEditorDependencies} dependencies */
function createRuleEditor({
    platform,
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
            props: {
                profileName: { type: String, required: true },
                branchNames: { type: /** @type {import("vue").PropType<string[]>} */ (Array), default: () => [] },
                selectedRule: { type: /** @type {import("vue").PropType<ParsedRule | null>} */ (Object), default: null }
            },
            data() {
                return {
                    selectedType: this.selectedRule?.type || "DOMAIN-SUFFIX",
                    targets: /** @type {string[]} */ ([]),
                    ruleSets: /** @type {string[]} */ ([]),
                    selectedGroup: this.selectedRule?.proxy || "",
                    content: this.selectedRule?.payload || "",
                    params: this.selectedRule?.params?.slice(1) || "",
                    conditionType: "NETWORK",
                    conditionValue: "",
                    invalid: false
                };
            },
            computed: {
                coreType() {
                    return this.$store?.state.app.settings?.proxyCore;
                },
                ruleTypes() {
                    return ruleTypes(this.coreType, platform);
                },
                logical() {
                    return ["AND", "OR", "NOT", "SUB-RULE"].includes(this.selectedType);
                },
                conditionTypes() {
                    return this.ruleTypes.filter((kind) => !["AND", "OR", "NOT", "SUB-RULE", "MATCH"].includes(kind));
                },
                proxyGroups() {
                    if (this.selectedType === "SUB-RULE") return this.branchNames;
                    return [...new Set([...builtinProxyTargets(this.coreType), ...this.targets])];
                },
                preview() {
                    return [
                        this.selectedType,
                        ...(this.selectedType === "MATCH" ? [] : [this.content.trim()]),
                        this.selectedGroup,
                        ...(this.params.trim() ? [this.params.trim()] : [])
                    ].join(",");
                },
                hasParams() {
                    return ["RULE-SET", "GEOIP", "IP-CIDR", "IP-CIDR6", "IP-ASN", "IP-SUFFIX"].includes(
                        this.selectedType
                    );
                },
                supportsSourceParam() {
                    return isMihomo(this.coreType) && this.hasParams;
                },
                labels() {
                    return getLanguage();
                },
                profilesPath() {
                    return this.$store?.state.app.profilesPath ?? "";
                },
                ...Vuex.mapGetters(["clashAxiosClient"])
            },
            methods: {
                dialogBindings,
                ruleExample,
                addCondition() {
                    const value = addCondition(
                        this.selectedType,
                        this.content,
                        this.conditionType,
                        this.conditionValue
                    );
                    this.invalid = value === this.content;
                    if (!this.invalid) {
                        this.content = value;
                        this.conditionValue = "";
                    }
                },
                /** @param {string} kind */
                chooseType(kind) {
                    if (kind === this.selectedType) return;
                    if (kind === "SUB-RULE" || this.selectedType === "SUB-RULE") this.selectedGroup = "";
                    this.selectedType = kind;
                    this.content = this.params = "";
                    this.invalid = false;
                },
                inputDone() {
                    const type = this.selectedType;
                    const payload = type === "MATCH" ? "" : this.content.trim();
                    const proxy = this.selectedGroup.trim();
                    const params = this.params.trim();
                    const parsed = parseRule(this.preview);
                    this.invalid =
                        !this.ruleTypes.includes(type) ||
                        !proxy ||
                        (type !== "MATCH" && !payload) ||
                        parsed.payload !== payload ||
                        parsed.proxy !== proxy ||
                        /[\r\n]/.test(this.preview) ||
                        (type === "SUB-RULE" && !this.branchNames.includes(proxy)) ||
                        (this.logical && !validLogic(type, payload, this.ruleTypes)) ||
                        (!this.supportsSourceParam && sourceParam(params)) ||
                        (params !== "" && params.split(",").some((value) => !value.trim()));
                    if (!this.invalid)
                        this.$emit("done", { type, payload, proxy, ...(params ? { params: "," + params } : {}) });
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
                    this.ruleSets = Object.keys(config["rule-providers"] || {});
                    this.targets = [...groups.map((group) => group.name), ...proxies.map((proxy) => proxy.name)];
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
                    editingRule: /** @type {ParsedRule | null} */ (null),
                    branch: "",
                    newBranch: "",
                    branchData: /** @type {Record<string, ParsedRule[]>} */ ({}),
                    originalBranches: /** @type {Record<string, string[]>} */ ({}),
                    originalRules: /** @type {string[]} */ ([]),
                    referencedRules: /** @type {string[]} */ ([]),
                    branchError: false,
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
                modernRules() {
                    return isMihomo(this.$store?.state.app.settings?.proxyCore);
                },
                currentRules() {
                    return this.branch && Object.hasOwn(this.branchData, this.branch)
                        ? this.branchData[this.branch]
                        : this.memoryData;
                },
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
                /** @param {ParsedRule|null} item */
                editRule(item) {
                    if (this.loading || this.loadFailed || this.saving) return;
                    this.editingRule = item;
                    this.showAlterModel = true;
                },
                addBranch() {
                    const name = this.newBranch.trim();
                    this.branchError = !name || /[,\r\n]/.test(name) || Object.hasOwn(this.branchData, name);
                    if (this.branchError) return;
                    this.branchData = { ...this.branchData, [name]: [] };
                    this.branch = name;
                    this.newBranch = "";
                    this.refreshFilteredRules();
                },
                removeEmptyBranch() {
                    if (!this.branch || this.currentRules.length) return;
                    const copy = { ...this.branchData };
                    delete copy[this.branch];
                    this.branchError =
                        this.referencedRules.includes(this.branch) || !validRuleBranches(this.memoryData, copy);
                    if (this.branchError) return;
                    this.branchData = copy;
                    this.branch = "";
                    this.refreshFilteredRules();
                },
                /** @param {ReturnType<typeof parseRule>} rule */
                async handleRuleClick(rule) {
                    if (rule.type !== "RULE-SET" || this.providerOfPayload(rule.payload)?.vehicleType === "Inline")
                        return;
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
                    if (top) this.currentRules.unshift(item);
                    else this.currentRules.push(item);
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
                        const rule = parseRule(serializeRule(value));
                        const index = this.editingRule ? this.currentRules.indexOf(this.editingRule) : -1;
                        if (index >= 0) this.currentRules.splice(index, 1, rule);
                        else this.currentRules.unshift(rule);
                        this.editingRule = null;
                        this.branchError = false;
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
                    this.listData = this.currentRules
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
                    this.branchError = !validRuleBranches(this.memoryData, this.branchData);
                    if (this.branchError) return false;
                    const operation = documents.capture(this);
                    this.saving = true;
                    try {
                        const rules = cloneJson(this.memoryData).map(ruleText);
                        const edits = Object.entries(this.branchData).map(([name, entries]) => [
                            name,
                            entries.map(ruleText)
                        ]);
                        const branches = Object.fromEntries(edits);
                        const original = { rules: this.originalRules, branches: this.originalBranches };
                        if (
                            !(await documents.update(this, (config) => {
                                mergeEditedRules(profileConfig(config), original, { rules, branches });
                            }))
                        )
                            return false;
                        this.originalRules = rules;
                        this.originalBranches = branches;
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
                    const memoryIndex = this.currentRules.indexOf(item);
                    if (memoryIndex > -1) {
                        this.currentRules.splice(memoryIndex, 1);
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
                    this.branchError = this.showAlterModel = false;
                    this.branch = this.newBranch = "";
                    this.editingRule = null;
                    try {
                        const document = await documents.read(this);
                        if (!document) return;
                        const config = profileConfig(document);
                        this.originalRules = config.rules || [];
                        this.memoryData = this.originalRules.map(parseRule);
                        this.referencedRules = referencedBranches(config);
                        this.originalBranches = config["sub-rules"] || {};
                        this.branchData = Object.fromEntries(
                            Object.entries(this.originalBranches).map(([name, entries]) => [
                                name,
                                entries.map(parseRule)
                            ])
                        );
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
