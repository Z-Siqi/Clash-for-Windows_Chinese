// @ts-check
"use strict";
const { defineComponent: defineOptions } = require("vue");
const { TunSettingsWorkflow } = require("./tun-settings-workflow");
const {
    TUN_STACKS,
    FILTER_MODES,
    CACHE_ALGORITHMS,
    mihomoTunOptions,
    tunSettingsError
} = require("../../core/network/mihomo-tun");

const { render: renderErrorView } = require("./error-view.template.html");
const { render: renderEditList } = require("./edit-list.template.html");
const { render: renderEditObject } = require("./edit-object.template.html");
const { render: renderTunSettingsView } = require("./tun-settings-view.template.html");
const { render: renderResetDNSSettingsView } = require("./reset-dns-settings-view.template.html");
const { render: renderInterfacesView } = require("./interfaces-view.template.html");
const { render: renderGeneralPage } = require("./general-page.template.html");

const { homeWorkflowInjection } = require("../../../shared/core/runtime/home-workflow-contract");

const { createGeneralPageOptions } = require("./general-page-options");
const { createTapViews } = require("./tap-management-view");
const { createMihomoRuntimeView } = require("./mihomo-runtime-view");

/** @param {import("./general-page-types").PageInputs} inputs */
function createGeneralPage({
    defineComponent,
    Vuex,
    version,
    components,
    readCoreLog,
    scheduler,
    getNetworkAddresses,
    ...inputs
}) {
    const { getLanguage, electron, platform, utilities, yaml, openHome } = inputs;
    const options = createGeneralPageOptions(inputs);
    const { SelectView, SwitchView, SimpleInput, EscCapture, InfoIcon, Hint } = components;
    const { TapManagementView, TapStatusIcon } = createTapViews({ defineComponent, EscCapture, Hint, getLanguage });
    const MihomoRuntimeView = createMihomoRuntimeView({
        defineComponent,
        EscCapture,
        getLanguage,
        showMessageBox: utilities?.showMessageBox
    });
    const tunOwners = new WeakMap();
    /** @param {import("./tun-settings-workflow").TunView} view @returns {TunSettingsWorkflow} */
    function tunFor(view) {
        let owner = tunOwners.get(view);
        if (!owner) {
            owner = new TunSettingsWorkflow(view, { getLanguage });
            tunOwners.set(view, owner);
        }
        return owner;
    }

    const ErrorView = defineComponent(
        defineOptions({
            emits: ["repair"],
            inject: homeWorkflowInjection,
            data() {
                return { retries: 0, logs: "", intervalID: /** @type {string|null} */ (null) };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                ...Vuex.mapState({
                    clashPath: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.clashPath,
                    logFilePath: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.logFilePath,
                    errors: (/** @type {{app:import("./general-page-types").PageState}} */ state) => state.app.errors
                })
            },
            methods: {
                openLogsFolder() {
                    /** @type {{showLogsFolder:(folder:boolean)=>void}} */ (this.homeOperations).showLogsFolder(true);
                },
                openErrorHomeDirectory() {
                    if (this.clashPath) return openHome(this.clashPath);
                },
                async autoFix() {
                    const labels = getLanguage();
                    const result = await utilities.showMessageBox({
                        title: "Clash for Windows",
                        type: "warning",
                        message: labels.pleaseConfirm(),
                        detail: labels.cfgWillBeRemoved(),
                        buttons: [labels.no(), labels.yes()]
                    });
                    if (result.response === 1) this.$emit("repair");
                }
            },
            mounted() {
                const refresh = async () => {
                    const labels = getLanguage();
                    this.retries += 1;
                    if (this.clashPath && this.logFilePath) {
                        try {
                            const content = await readCoreLog(1000);
                            const fatal = content
                                .toString()
                                .split("\n")
                                .filter((line) => /level=fatal/.test(line))
                                .join("\n\n");
                            if (fatal) this.logs = fatal;
                            else if (this.errors.length > 0) this.logs = this.errors.join("\n");
                        } catch (_error) {
                            /* A missing or rotated log falls back to the collected errors and retry message. */
                        }
                    }
                    if (this.retries > 3 && this.logs === "") this.logs = labels.failedConnectCore();
                };
                this.intervalID = scheduler.add(refresh, 2000);
                refresh();
            },
            beforeUnmount() {
                if (this.intervalID) {
                    scheduler.stop(this.intervalID);
                    this.intervalID = null;
                }
            }
        }),
        renderErrorView,
        "9ba71ad8"
    );

    const EditList = defineComponent(
        defineOptions({
            name: "EditListView",
            computed: { labels: () => getLanguage() },

            emits: ["changed"],
            props: {
                list: { type: Array, default: () => [] },
                disabled: { type: Boolean, default: false },
                placeHolder: { type: String, default: "" }
            },
            methods: {
                handleAddItem() {
                    this.$emit("changed", [...this.list, ""]);
                },
                /** @param {number} index */
                handleRemoveItem(index) {
                    this.$emit("changed", [...this.list.slice(0, index), ...this.list.slice(index + 1)]);
                },
                /** @param {{target:{value:string}}} event @param {number} index */
                handleChangeItem(event, index) {
                    this.$emit("changed", [
                        ...this.list.slice(0, index),
                        event.target.value,
                        ...this.list.slice(index + 1)
                    ]);
                }
            }
        }),
        renderEditList,
        "3ea6d831"
    );

    const EditObject = defineComponent(
        defineOptions({
            name: "EditObjectView",
            computed: { labels: () => getLanguage() },
            components: { EditList },

            emits: ["changed"],
            props: {
                object: { type: Object, default: () => ({}) },
                multiple: Boolean,
                disabled: { type: Boolean, default: false },
                valuePlaceHolder: { type: String, default: "" },
                keyPlaceHolder: { type: String, default: "" }
            },
            data() {
                return { addKey: "" };
            },
            methods: {
                handleAddItem() {
                    if (this.addKey === "" || this.addKey in this.object) return;
                    this.$emit("changed", { ...this.object, [this.addKey]: this.multiple ? [""] : "" });
                    this.addKey = "";
                },
                /** @param {string} key */
                handleRemoveItem(key) {
                    const next = { ...this.object };
                    delete next[key];
                    this.$emit("changed", next);
                },
                /** @param {string|string[]} value @param {string} key */
                handleChangeValue(value, key) {
                    this.$emit("changed", { ...this.object, [key]: value });
                }
            }
        }),
        renderEditObject,
        "352b843a"
    );

    const TunSettingsView = defineComponent(
        defineOptions({
            emits: ["close"],
            inject: homeWorkflowInjection,
            name: "TunSettingsView",
            components: { SelectView, SwitchView, SimpleInput, EditList, EscCapture, EditObject },
            data() {
                return {
                    ipv6: false,
                    stackType: 0,
                    mihomoTun: mihomoTunOptions(),
                    nameServers: /** @type {string[]} */ ([]),
                    fallbackServers: /** @type {string[]} */ ([]),
                    defaultNameservers: /** @type {string[]} */ ([]),
                    fakeIPFilters: /** @type {string[]} */ ([]),
                    nameserverPolicy: {},
                    isAutoDetectInterface: true,
                    interfaceName: "",
                    dnsHijacks: /** @type {string[]} */ ([]),
                    isAutoRedir: false,
                    isAutoRedirAutoRoute: false,
                    mihomoAutoRedirect: /** @type {boolean|null} */ (null)
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                ...Vuex.mapState({
                    tunSettings: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.tunSettings
                }),
                proxyCore() {
                    return this.$store.state.app.settings?.proxyCore === "clash" ? "clash" : "mihomo";
                },
                modernTun() {
                    return this.proxyCore === "mihomo";
                },
                stackChoices() {
                    return this.modernTun ? TUN_STACKS : TUN_STACKS.slice(0, 2);
                },
                stackIndex() {
                    return this.modernTun ? (this.mihomoTun.stackType ?? this.stackType) : this.stackType;
                },
                filterModes() {
                    return FILTER_MODES;
                },
                cacheAlgorithms() {
                    return CACHE_ALGORITHMS;
                },
                tunError() {
                    if (
                        !this.nameServers.length ||
                        this.nameServers.some((value) => typeof value !== "string" || !value.trim())
                    )
                        return getLanguage().tunNameserverRequired();
                    return this.modernTun
                        ? tunSettingsError(
                              this.mihomoTun,
                              this.isLinux && this.mihomoAutoRedirect === true,
                              getLanguage()
                          )
                        : "";
                },
                autoRedirEnabled: {
                    get() {
                        return this.proxyCore === "clash" ? this.isAutoRedir : this.mihomoAutoRedirect === true;
                    },
                    /** @param {boolean} value */
                    set(value) {
                        if (this.proxyCore === "clash") this.isAutoRedir = value;
                        else this.mihomoAutoRedirect = value === true;
                    }
                },
                proxyBusy() {
                    return !!(/** @type {{proxyBusy:boolean}} */ (this.homeState).proxyBusy);
                },
                obj() {
                    return utilities.buildTunConfig(this.$data, this.proxyCore);
                },
                text() {
                    return yaml.stringify(this.obj);
                }
            },
            methods: {
                /** @param {keyof import("./general-page-types").TunFields|"autoRedirEnabled"} name @param {unknown} value */
                setTunField(name, value) {
                    if (!this.proxyBusy) Reflect.set(this, name, value);
                },
                /** @param {keyof import("../../core/network/mihomo-tun").MihomoTunOptions} name @param {unknown} value */
                setModernField(name, value) {
                    if (this.modernTun && !this.proxyBusy)
                        this.mihomoTun = mihomoTunOptions({ ...this.mihomoTun, [name]: value });
                },
                /** @param {number} index */
                setStack(index) {
                    if (this.modernTun) this.setModernField("stackType", index);
                    else this.setTunField("stackType", index);
                },
                ...Vuex.mapMutations({ setTunSettings: "SET_TUN_SETTINGS" }),
                handleSave() {
                    return tunFor(this).save();
                },
                handleReset() {
                    return tunFor(this).reset();
                },
                handleOpenDocument() {
                    electron.shell.openExternal(
                        this.modernTun
                            ? "https://wiki.metacubex.one/config/inbound/tun/"
                            : "https://web.archive.org/web/20231001060822/dreamacro.github.io/clash/configuration/configuration-reference.html"
                    );
                },
                /** @param {import("./general-page-types").TunFields} [settings] */
                setupComponent(settings = {}) {
                    const {
                        ipv6,
                        nameServers,
                        fallbackServers,
                        defaultNameservers,
                        fakeIPFilters,
                        nameserverPolicy,
                        stackType,
                        isAutoDetectInterface,
                        interfaceName,
                        dnsHijacks,
                        isAutoRedir,
                        isAutoRedirAutoRoute,
                        mihomoAutoRedirect
                    } = settings;
                    this.ipv6 = ipv6 !== undefined && ipv6;
                    this.stackType = stackType === 1 ? 1 : 0;
                    this.mihomoTun = mihomoTunOptions(settings.mihomoTun);
                    this.nameServers = nameServers || ["8.8.8.8", "1.1.1.1", "94.140.14.14"];
                    this.fallbackServers = fallbackServers || [];
                    this.defaultNameservers = defaultNameservers || [];
                    this.fakeIPFilters = fakeIPFilters || [
                        "+.stun.*.*",
                        "+.stun.*.*.*",
                        "+.stun.*.*.*.*",
                        "+.stun.*.*.*.*.*",
                        "*.n.n.srv.nintendo.net",
                        "+.stun.playstation.net",
                        "xbox.*.*.microsoft.com",
                        "*.*.xboxlive.com",
                        ...(platform.isWindows()
                            ? ["*.msftncsi.com", "*.msftconnecttest.com", "WORKGROUP"]
                            : platform.isMacOS()
                              ? ["apps.apple.com"]
                              : [])
                    ];
                    this.nameserverPolicy = nameserverPolicy || {};
                    this.isAutoDetectInterface = isAutoDetectInterface === undefined || isAutoDetectInterface;
                    this.interfaceName = interfaceName || "";
                    // Match the runtime default; opening and saving must not enable
                    // DNS interception for users who never selected it.
                    this.dnsHijacks = dnsHijacks || [];
                    this.isAutoRedir = isAutoRedir !== undefined && isAutoRedir;
                    this.isAutoRedirAutoRoute = isAutoRedirAutoRoute !== undefined && isAutoRedirAutoRoute;
                    this.mihomoAutoRedirect = typeof mihomoAutoRedirect === "boolean" ? mihomoAutoRedirect : null;
                }
            },
            beforeUnmount() {
                tunFor(this).retire();
            },
            mounted() {
                this.setupComponent(this.tunSettings || {});
            }
        }),
        renderTunSettingsView,
        "b6dface2"
    );

    const ResetDNSSettingsView = defineComponent(
        defineOptions({
            emits: ["close"],
            name: "ResetDNSSettingsView",
            components: { SelectView, SwitchView, SimpleInput, EditList, EscCapture },
            data() {
                return { servers: /** @type {string[]} */ ([]), isUsingCustom: false };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                ...Vuex.mapState({
                    userDNS: (/** @type {{app:import("./general-page-types").PageState}} */ state) => state.app.userDNS
                })
            },
            methods: {
                handleSave() {
                    this.settings.isUsingResetDNSServers = this.isUsingCustom;
                    this.settings.resetDNSServers = this.servers;
                    this.$emit("close");
                },
                setupComponent() {
                    this.isUsingCustom = this.settings.isUsingResetDNSServers ?? false;
                    this.servers = this.settings.resetDNSServers ?? [];
                }
            },
            mounted() {
                this.setupComponent();
            }
        }),
        renderResetDNSSettingsView,
        "47896be6"
    );

    const InterfacesView = defineComponent(
        defineOptions({
            emits: ["close"],
            name: "InterfacesView",
            components: { EscCapture, SelectView },
            data() {
                return { interfaces: /** @type {import("./general-page-types").Adapter[]} */ ([]), ipvIndex: 0 };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                ifs() {
                    return this.interfaces.reduce((result, item) => {
                        const addrs = item.addrs.filter(
                            (address) => address.family === ["IPv4", "IPv6"][this.ipvIndex]
                        );
                        if (addrs.length > 0) result.push({ name: item.name, addrs });
                        return result;
                    }, /** @type {import("./general-page-types").Adapter[]} */ ([]));
                }
            },
            async mounted() {
                this.interfaces = Object.entries(await getNetworkAddresses()).map(([name, addrs]) => ({
                    name,
                    addrs: addrs ?? []
                }));
            }
        }),
        renderInterfacesView,
        "d9b850ea"
    );

    const GeneralPage = defineComponent(
        defineOptions({
            inject: homeWorkflowInjection,
            components: {
                ErrorView,
                MihomoRuntimeView,
                TunSettingsView,
                ResetDNSSettingsView,
                InterfacesView,
                TapManagementView,
                TapStatusIcon,
                SwitchView,
                SelectView,
                InfoIcon,
                Hint
            },
            data: options.data,
            watch: options.watch,
            computed: {
                labels() {
                    return getLanguage();
                },
                versionText() {
                    return version;
                },
                logLevelLabel() {
                    const labels = getLanguage();
                    return (
                        {
                            silent: labels.silent(),
                            error: labels.errorS(),
                            warn: labels.warning(),
                            warning: labels.warn(),
                            info: labels.info(),
                            debug: labels.debug()
                        }[String(this.logLevel)] || String(this.logLevel)
                    );
                },
                ...Vuex.mapState({
                    devMode: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isDevMode,
                    clashPath: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.clashPath,
                    clashStatus: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.clashStatus,
                    confData: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.confData,
                    isMixinEnable: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isMixinEnable,
                    isTunEnable: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isTunEnable,
                    status: (/** @type {{app:import("./general-page-types").PageState}} */ state) => state.app.status,
                    isWindowShow: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isWindowShow,
                    isLocalMode: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isLocalMode,
                    isLaunching: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isLaunching,
                    isSystemProxyOn: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isSystemProxyOn,
                    isSilentUpgraded: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isSilentUpgraded,
                    isFirewallRuleExist: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.isFirewallRuleExist,
                    currentProfilePayload: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.currentProfilePayload,
                    matchedSSID: (/** @type {{app:import("./general-page-types").PageState}} */ state) =>
                        state.app.matchedSSID
                }),
                ...Vuex.mapGetters([
                    "resourcesPath",
                    "filesPath",
                    "mixedPort",
                    "clashAxiosClient",
                    "clashWSClient",
                    "controllerPort",
                    "secret"
                ]),
                ...options.computed
            },
            methods: {
                /** @param {boolean} enabled */
                switchBindings(enabled, loading = false) {
                    return {
                        on: enabled,
                        loading,
                        pendingOn: loading
                            ? (/** @type {{proxyTarget?:boolean}} */ (this.homeState).proxyTarget ?? enabled)
                            : undefined,
                        disabled: this.proxyBusy || loading
                    };
                },
                ...Vuex.mapMutations({
                    changeIsMixinEnable: "CHANGE_IS_MIXIN_ENABLE",
                    changeIsTunEnable: "CHANGE_IS_TUN_ENABLE",
                    setIsLocalMode: "SET_IS_LOCAL_MODE",
                    setConfData: "SET_CONF_DATA",
                    setIsSystemProxyOn: "SET_IS_SYSTEM_PROXY_ON",
                    setIsFirewallRuleExist: "SET_IS_FIREWALL_RULE_EXIST"
                }),
                ...options.methods
            },
            beforeUnmount: options.beforeUnmount,
            beforeRouteEnter: options.beforeRouteEnter,
            beforeRouteLeave: options.beforeRouteLeave
        }),
        renderGeneralPage,
        "357ec510"
    );

    return GeneralPage;
}

module.exports = { createGeneralPage };
