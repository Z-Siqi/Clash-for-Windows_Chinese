// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {{get:(key:string)=>unknown,put:(key:string,value:unknown)=>unknown}} Cache */
/** @typedef {Record<string,string>} Keys */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { useRouteScroll } = require("../../core/ui/use-route-scroll");

/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderProxiesPage } = require("./page.template.html");
const { render: renderProxyModeSwitcher } = require("./mode-switcher.template.html");
const { render: renderGroupIcon } = require("./group-icon.template.html");
const { describeGroupIcon } = require("../../core/ui/group-icon");

const { homeWorkflowInjection } = require("../../../shared/core/runtime/home-workflow-contract");

const {
    isMihomo,
    supportsScriptMode,
    canPinGroup,
    selectableGroup
} = require("../../../shared/core/clash-core/core-capabilities");
const { ProxySession, TIMEOUT_LATENCY } = require("./proxy-session");

/** @param {import("./proxy-session").ProxyNode} proxy */
function isProxyOffline(proxy) {
    return proxy.latency !== -1 && proxy.alive === false;
}

/**
 * @param {PageBase & {
 *     Hint: Component;
 *     Vuex: typeof import("vuex");
 *     Navigator: Component;
 *     CancelToken: ConstructorParameters<
 *         typeof import("./proxy-session").ProxySession
 *     >[1]["CancelToken"];
 *     cache: Cache;
 *     keys: Keys;
 *     lodash: typeof import("lodash");
 *     runUserScript: (value: unknown, type: symbol) => unknown;
 *     cloneJson: (value: unknown) => unknown;
 *     proxyScriptType: symbol;
 *     connectedStatus: symbol;
 *     scheduler: {
 *         add: (callback: () => unknown, delay: number) => string;
 *         stop: (handle: string) => void;
 *     };
 * }} dependencies
 */
function createProxiesPage({
    defineComponent,
    Hint,
    Vuex,
    Navigator,
    CancelToken,
    cache,
    keys,
    lodash,
    runUserScript,
    cloneJson,
    proxyScriptType,
    connectedStatus,
    scheduler,
    getLanguage
}) {
    /** @typedef {Omit<import("./proxy-session").ProxyView,"homeState"|"homeOperations"> & {homeState?:unknown,homeOperations?:unknown}} InjectedProxyView */
    /** @type {WeakMap<InjectedProxyView,ProxySession>} */
    const owners = new WeakMap();
    /** @param {InjectedProxyView} view */
    const ownerFor = (view) => {
        if (!owners.has(view)) {
            const state = view.homeState,
                operations = view.homeOperations;
            if (
                !state ||
                typeof state !== "object" ||
                !("proxyBusy" in state) ||
                typeof state.proxyBusy !== "boolean" ||
                !operations ||
                typeof operations !== "object" ||
                !("persistSelectedProxy" in operations) ||
                typeof operations.persistSelectedProxy !== "function" ||
                !("breakConnections" in operations) ||
                typeof operations.breakConnections !== "function" ||
                !("requestRoutingMode" in operations) ||
                typeof operations.requestRoutingMode !== "function"
            )
                throw new Error("Proxy page requires Home operations");
            // Vue's Options API infers injected values as unknown.
            owners.set(
                view,
                new ProxySession(/** @type {import("./proxy-session").ProxyView} */ (view), { CancelToken })
            );
        }
        const owner = owners.get(view);
        if (!owner) throw new Error("Proxy session was not initialized");
        return owner;
    };
    const ProxyModeSwitcher = defineComponent(
        vueComponent({
            emits: ["switch"],
            components: { Hint },
            props: ["mode", "scriptModeVisible", "disabled"],
            computed: {
                modeButtons() {
                    const labels = getLanguage();
                    const buttons = [
                        {
                            mode: "global",
                            title: labels.global(),
                            hint: labels.routedThroughSelectedProxy(),
                            icon: "merge"
                        },
                        { mode: "rule", title: labels.rule(), hint: labels.routedAccordingRule(), icon: "alt_route" },
                        { mode: "direct", title: labels.direct(), hint: labels.goDirectly(), icon: "straight" }
                    ];
                    if (this.scriptModeVisible)
                        buttons.push({
                            mode: "script",
                            title: labels.script(),
                            hint: labels.routedAccordingScript(),
                            icon: "alt_route"
                        });
                    return buttons;
                }
            },
            methods: {
                btnTheme(/** @type {string} */ mode) {
                    return ["btn", this.mode === mode.toLowerCase() ? "selected" : "normal"];
                },
                async switchMode(/** @type {string} */ mode) {
                    if (this.disabled) return;
                    this.$emit("switch", mode);
                }
            }
        }),
        renderProxyModeSwitcher,
        "357c3e79"
    );

    const GroupIcon = defineComponent(
        vueComponent({
            props: { value: String, remote: Boolean },
            data: () => ({ failed: false }),
            computed: {
                icon() {
                    return describeGroupIcon(this.value, this.remote);
                },
                hint() {
                    const labels = getLanguage();
                    return this.failed ? labels.profileIconFailure() : labels.profileIconUnsupported();
                }
            },
            watch: {
                icon() {
                    this.failed = false;
                }
            }
        }),
        renderGroupIcon,
        "0729f95b"
    );

    const pageOptions = vueComponent({
        inject: homeWorkflowInjection,
        setup: useRouteScroll,
        components: { ProxyModeSwitcher, Navigator, Hint, GroupIcon },
        data() {
            return {
                proxies: /** @type {import("./proxy-session").ProxyGroup[]} */ ([]),
                proxyReadFailed: false,
                axiosCancelTokens: /** @type {(()=>void)[]} */ ([]),
                showSecIdxs: /** @type {number[]} */ ([]),
                hideTimeoutSecNames: /** @type {string[]} */ ([]),
                intervalID: /** @type {string|null} */ (null),
                filterKeyword: "",
                filterKeywordReg: /.*/,
                isShowFilter: false,
                isScrolling: false,
                topItemIndex: -1,
                topProxyIndex: -1,
                proxyBlinkIndex: -1,
                groupBlinkIndex: -1,
                testingProxyNames: /** @type {string[]} */ ([])
            };
        },
        watch: {
            clashStatus(value) {
                if (value === connectedStatus) this.fetchData();
                else if (this.testingProxyNames.length) this.cancelLatencyTest();
            },
            filterKeyword: {
                handler: lodash.debounce(function updateFilter(value) {
                    cache.put(keys.PROXY_FILTER_KEYWORD, value);
                    try {
                        this.filterKeywordReg = value ? new RegExp(value, "i") : /.*/;
                    } catch (_error) {
                        this.filterKeywordReg = /.*/;
                    }
                }, 500)
            },
            profileRefreshTimes() {
                this.cancelLatencyTest();
                this.fetchData();
            },
            proxyRefreshTimes() {
                this.cancelLatencyTest();
                this.fetchData();
            },
            delayKeyName() {
                this.cancelLatencyTest();
                this.fetchData();
            },
            proxyBlinkIndex() {
                setTimeout(() => {
                    this.proxyBlinkIndex = -1;
                }, 300);
            },
            groupBlinkIndex() {
                setTimeout(() => {
                    this.groupBlinkIndex = -1;
                }, 300);
            },
            hideTimeoutSecNames(value) {
                cache.put(keys.PROXY_HIDE_TIMEOUT_SEC_NAMES, value);
            }
        },
        computed: {
            labels() {
                return getLanguage();
            },
            pfs() {
                return this.$store.state.app.profiles;
            },
            clashStatus() {
                return this.$store.state.app.clashStatus;
            },
            confData() {
                return this.$store.state.app.confData;
            },
            clashAxiosFlyingRequestCount() {
                return this.$store.state.app.clashAxiosFlyingRequestCount;
            },
            profileRefreshTimes() {
                return this.$store.state.app.profileRefreshTimes;
            },
            proxyRefreshTimes() {
                return this.$store.state.app.proxyRefreshTimes;
            },
            currentMode() {
                return this.$store.state.app.mode;
            },
            currentProfilePayload() {
                return this.$store.state.app.currentProfilePayload;
            },
            scriptModeVisible() {
                return supportsScriptMode(this.$store.state.app.settings.proxyCore);
            },
            delayKeyName() {
                return ["delay", "meanDelay"][this.settings.proxyDelayType ?? 0] || "delay";
            },
            navigatorWidth() {
                return this.settings.proxyMiniListWidth;
            },
            proxyItemWidth() {
                const width = this.settings.proxyItemWidth;
                return parseInt(width ?? "", 10) >= 150 ? `${width}px` : "290px";
            },
            errorIndexes() {
                return this.proxyInMode.reduce((indexes, group, index) => {
                    const selected = group.data.now
                        ? group.data.all.find((proxy) => proxy.name === group.data.now)
                        : null;
                    if (selected && isProxyOffline(selected)) indexes.push(index);
                    return indexes;
                }, /** @type {number[]} */ ([]));
            },
            groupIcons() {
                // In Global mode the configured groups appear as members of GLOBAL.
                const icons = new Map();
                for (const group of this.proxies) {
                    const value = group.data.icon;
                    if (typeof value === "string" && value && !group.data.hidden) icons.set(group.name, value);
                }
                return icons;
            },
            proxyInMode() {
                if (this.currentMode === "global")
                    return this.proxies.filter((group) => group.name === "GLOBAL" && !group.data.hidden);
                if (this.currentMode === "direct") return [];
                const groups = this.currentProfilePayload?.["proxy-groups"];
                const explicitGlobal =
                    isMihomo(this.settings.proxyCore) &&
                    Array.isArray(groups) &&
                    groups.some((group) => group?.name === "GLOBAL");
                return this.proxies.filter(
                    (group) =>
                        (group.name !== "GLOBAL" || explicitGlobal) &&
                        !group.data.hidden &&
                        (selectableGroup(this.settings.proxyCore, group.data) ||
                            (!this.settings.hideUnselectableGroup &&
                                ["Fallback", "URLTest", "LoadBalance", "Relay"].includes(group.data.type || "")))
                );
            },
            isShowNavigator() {
                return parseInt(this.settings.proxyMiniListWidth ?? "", 10) !== 0;
            }
        },
        methods: {
            ...Vuex.mapActions({ changeProfile: "CHANGE_PROFILE" }),
            ...Vuex.mapActions(["getMode", "setMode"]),
            isProxyOffline,
            debounceScroll: lodash.debounce(
                /** @this {{isScrolling:boolean}} */ function finishScrolling() {
                    this.isScrolling = false;
                },
                1000
            ),
            handleListScroll() {
                this.isScrolling = true;
                const scrollContainer = /** @type {HTMLElement|null|undefined} */ (this.$refs["mixin-scroll-content"]);
                if (!scrollContainer) return;
                const sections = /** @type {NodeListOf<HTMLElement>} */ (
                    scrollContainer.querySelectorAll(":scope > [data-proxy-group]")
                );
                this.topItemIndex =
                    [...sections, { offsetTop: Infinity }].findIndex(
                        (section) => section.offsetTop - 120 > scrollContainer.scrollTop
                    ) - 1;
                const activeSection = sections[this.topItemIndex];
                this.topProxyIndex = activeSection
                    ? [
                          .../** @type {NodeListOf<HTMLElement>} */ (activeSection.querySelectorAll(".proxy-item"))
                      ].findIndex((proxy) => proxy.offsetTop - 100 > scrollContainer.scrollTop)
                    : -1;
                this.debounceScroll();
            },
            async handleProxyRightClick(/** @type {MouseEvent} */ event, /** @type {string} */ proxyName) {
                const groupIndex = this.proxyInMode.findIndex((group) => group.name === proxyName);
                const menuItems = [
                    {
                        text: getLanguage().showConnections(),
                        icon: "list",
                        click: () => {
                            this.$router
                                .replace({
                                    path: "/home/connection",
                                    query: { searchText: proxyName }
                                })
                                .catch(() => {
                                    /* Duplicate navigation leaves the current connections filter intact. */
                                });
                        }
                    },
                    {
                        text: getLanguage().runScript(),
                        icon: "code",
                        hide: this.settings?.actionScriptsEnabled === false,
                        click: () => {
                            const proxies = this.currentProfilePayload.proxies;
                            const proxy = (Array.isArray(proxies) ? proxies : []).find(
                                (item) => item && typeof item === "object" && item.name === proxyName
                            ) || { name: proxyName };
                            runUserScript(cloneJson(proxy), proxyScriptType);
                        }
                    }
                ];
                if (groupIndex > -1) {
                    menuItems.unshift({
                        text: getLanguage().scrollGroup(),
                        icon: "travel_explore",
                        click: () => this.handleNavigateToGroup(groupIndex)
                    });
                }
                this.$menu(menuItems, event);
            },
            handleFilterIconClick() {
                this.isShowFilter = !this.isShowFilter;
                if (!this.isShowFilter) this.filterKeyword = "";
                this.$nextTick(() => /** @type {HTMLInputElement|undefined} */ (this.$refs.filterKeyword)?.focus());
            },
            checkBtnText(/** @type {import("./proxy-session").ProxyNode} */ proxy) {
                if (proxy.latency === -1) return "-- ms";
                if (proxy.latency === TIMEOUT_LATENCY) return getLanguage().timeout();
                return proxy.latency || getLanguage().check();
            },
            async handleSingleSpeedtest(
                /** @type {import("./proxy-session").ProxyGroup} */ group,
                /** @type {import("./proxy-session").ProxyNode} */ proxy
            ) {
                return ownerFor(this).handleSingleSpeedtest(group, proxy);
            },
            saveShowSecIdxs() {
                cache.put(keys.PROXY_SHOW_SEC_IDXS, this.showSecIdxs);
            },
            handleNavigateToGroup(/** @type {number} */ index) {
                if (!this.showSecIdxs.includes(index)) this.showSecIdxs.push(index);
                this.groupBlinkIndex = index;
                const scrollContainer = /** @type {HTMLElement|null|undefined} */ (this.$refs["mixin-scroll-content"]);
                if (!scrollContainer) return;
                const sections = /** @type {NodeListOf<HTMLElement>} */ (
                    scrollContainer.querySelectorAll(":scope > [data-proxy-group]")
                );
                this.$nextTick(() => {
                    if (sections[index]) scrollContainer.scrollTop = sections[index].offsetTop - 120;
                });
            },
            scrollToSelected(/** @type {number} */ index) {
                this.proxyBlinkIndex = index;
                const selectedRef = this.$refs[`selected${index}`];
                const selectedProxy = Array.isArray(selectedRef) ? selectedRef[0] : selectedRef;
                if (!(selectedProxy instanceof HTMLElement)) return;
                const scrollContainer = /** @type {HTMLElement|null|undefined} */ (this.$refs["mixin-scroll-content"]);
                if (!scrollContainer) return;
                const targetTop = selectedProxy.offsetTop - 160;
                if (
                    targetTop < scrollContainer.scrollTop ||
                    targetTop > scrollContainer.scrollTop + scrollContainer.clientHeight - 200
                ) {
                    this.$nextTick(() => {
                        scrollContainer.scrollTop = targetTop;
                    });
                }
            },
            async switchHideTimeout(/** @type {string} */ groupName) {
                if (this.hideTimeoutSecNames.includes(groupName)) {
                    this.hideTimeoutSecNames = this.hideTimeoutSecNames.filter((name) => name !== groupName);
                } else {
                    this.hideTimeoutSecNames.push(groupName);
                }
            },
            async switchVisible(/** @type {number} */ index) {
                const scrollContainer = /** @type {HTMLElement|null|undefined} */ (this.$refs["mixin-scroll-content"]);
                if (!scrollContainer) return;
                const sections = /** @type {NodeListOf<HTMLElement>} */ (
                    scrollContainer.querySelectorAll(":scope > [data-proxy-group]")
                );
                const section = sections[index]?.childNodes[0];
                const sectionHeader = section?.childNodes[0];
                const sectionItems = section?.childNodes[2];
                if (this.showSecIdxs.includes(index)) {
                    this.showSecIdxs = this.showSecIdxs.filter((value) => value !== index);
                    this.$nextTick(() => {
                        if (
                            section instanceof HTMLElement &&
                            sectionHeader instanceof HTMLElement &&
                            sectionItems instanceof HTMLElement &&
                            sectionHeader.offsetTop > sectionItems.offsetTop
                        ) {
                            scrollContainer.scrollTop = section.offsetTop - 112;
                        }
                    });
                } else {
                    this.showSecIdxs.push(index);
                }
                this.saveShowSecIdxs();
            },
            nodeHint(/** @type {import("./proxy-session").ProxyNode} */ proxy) {
                const group = this.proxies.find((item) => item.name === proxy.name);
                if (!group) return "";
                const type = group.data.type;
                if (group.data.now && ["Selector", "Fallback", "URLTest"].includes(type || ""))
                    return `${type} - ${group.data.now}`;
                if (type === "LoadBalance") {
                    return `${type} - ${group.data.all.length} server${group.data.all.length > 1 ? "s" : ""}`;
                }
                return type;
            },
            cancelLatencyTest() {
                return ownerFor(this).cancelLatencyTest();
            },
            /** @param {import("./proxy-session").ProxyGroup} group */
            canPin(group) {
                return canPinGroup(this.settings.proxyCore, group.data);
            },
            /** @param {import("./proxy-session").ProxyGroup} group */
            canSelect(group) {
                return selectableGroup(this.settings.proxyCore, group.data);
            },
            async switchProxy(
                /** @type {string} */ groupName,
                /** @type {string|null} */ proxyName,
                isUnselectable = false,
                /** @type {(() => void) | undefined} */ onFailure = undefined
            ) {
                return ownerFor(this).switchProxy(groupName, proxyName, isUnselectable, onFailure);
            },
            async reportProxySelectionFailure() {
                const labels = getLanguage();
                try {
                    await this.$alert({ title: labels.proxies(), content: labels.proxySelectionUnconfirmed() });
                } catch {
                    // Dismissing this alert does not change the user's selection.
                }
            },
            async startLatencyTest(/** @type {string} */ groupName, /** @type {number} */ groupIndex) {
                return ownerFor(this).startLatencyTest(groupName, groupIndex);
            },
            async speedtest(
                /** @type {string} */ proxyName,
                timeout = 1000,
                url = "https://www.gstatic.com/generate_204",
                /** @type {import("./proxy-session").ProxyProvider|null|undefined} */ provider = undefined
            ) {
                return ownerFor(this).speedtest(proxyName, timeout, url, provider);
            },
            async handleModeSwitch(/** @type {string} */ mode) {
                return ownerFor(this).handleModeSwitch(mode);
            },
            findProvider(
                /** @type {Record<string,import("./proxy-session").ProxyProvider>} */ providers,
                /** @type {string} */ proxyName
            ) {
                return ProxySession.findProvider(providers, proxyName);
            },
            async fetchData() {
                return ownerFor(this).fetchData();
            }
        },
        beforeRouteEnter(_route, _previousRoute, next) {
            next(async (instance) => {
                const viewModel = /** @type {InstanceType<typeof pageOptions>} */ (/** @type {unknown} */ (instance));
                ownerFor(viewModel).activate();
                const mode = viewModel.getMode();
                const sections = cache.get(keys.PROXY_SHOW_SEC_IDXS);
                viewModel.showSecIdxs = Array.isArray(sections)
                    ? sections.filter((value) => typeof value === "number")
                    : [];
                const hidden = cache.get(keys.PROXY_HIDE_TIMEOUT_SEC_NAMES);
                viewModel.hideTimeoutSecNames = Array.isArray(hidden)
                    ? hidden.filter((value) => typeof value === "string")
                    : [];
                const keyword = cache.get(keys.PROXY_FILTER_KEYWORD);
                viewModel.filterKeyword = typeof keyword === "string" ? keyword : "";
                viewModel.isShowFilter = viewModel.filterKeyword !== "";
                viewModel.intervalID = scheduler.add(async () => {
                    if (!viewModel.isScrolling && viewModel.clashAxiosFlyingRequestCount < 5) {
                        await ownerFor(viewModel).poll();
                    }
                }, 5000);
                await mode;
                await viewModel.fetchData().catch(() => {
                    /* Fetch is opportunistic when the page mounts before the core is available. */
                });
            });
        },
        beforeRouteLeave(_route, _previousRoute, next) {
            if (this.intervalID) scheduler.stop(this.intervalID);
            ownerFor(this).retire();
            next();
        },
        beforeUnmount() {
            if (this.intervalID) scheduler.stop(this.intervalID);
            ownerFor(this).retire();
        }
    });
    const ProxiesPage = defineComponent(pageOptions, renderProxiesPage, "0729f95b");

    return ProxiesPage;
}

module.exports = { createProxiesPage };
