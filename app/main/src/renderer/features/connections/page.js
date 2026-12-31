// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {{get:(key:string)=>unknown,put:(key:string,value:unknown)=>unknown}} Cache */
/** @typedef {Record<string,string>} Keys */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { markRaw } = require("vue");
const { composing, consume, releaseInput } = require("../../core/ui/keyboard-navigation");
/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderConnectionsPage } = require("./page.template.html");
const { render: renderConnectionInfo } = require("./info-view.template.html");

const { ConnectionSession } = require("./connection-session");
const { createConnectionPipeline } = require("./connection-pipeline");
const { windowRange, ROW_HEIGHT, LABEL_HEIGHT } = require("../../../shared/features/connections/connection-model");
/** @typedef {import("./connection-view-types").ConnectionInfo} ConnectionInfo */
// Native Worker handles and the full dataset stay outside Vue's observer graph.
/** @type {WeakMap<import("./connection-session").ConnectionView,ReturnType<typeof createConnectionPipeline>>} */
const pipelines = new WeakMap();
/** @type {WeakMap<object,ResizeObserver>} */
const observers = new WeakMap();

/** @param {string|undefined} host @param {string|undefined} port */
function address(host, port) {
    const name = host || "";
    if (!name || !port) return name;
    return (name.includes(":") && !name.startsWith("[") ? "[" + name + "]" : name) + ":" + port;
}
/** @param {ConnectionInfo} connection */
function connectionAddress({ metadata }) {
    return (
        address(metadata.host || metadata.sniffHost || metadata.destinationIP, metadata.destinationPort) ||
        metadata.remoteDestination ||
        ""
    );
}

/** @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
function extendedFields(labels) {
    return [
        { key: "sniffHost", title: labels.sniffHost() },
        { key: "providerChains", title: labels.providerChain() },
        { key: "inboundName", title: labels.inboundName() },
        { key: "inboundIP", title: labels.inboundIP() },
        { key: "inboundPort", title: labels.inboundPort() },
        { key: "process", title: labels.process() },
        { key: "uid", title: "UID" },
        { key: "remoteDestination", title: labels.remoteDestination() },
        { key: "sourceGeoIP", title: labels.sourceGeoIP() },
        { key: "destinationGeoIP", title: labels.destinationGeoIP() },
        { key: "sourceIPASN", title: labels.sourceASN() },
        { key: "destinationIPASN", title: labels.destinationASN() },
        { key: "dscp", title: "DSCP" },
        { key: "specialProxy", title: labels.specialProxy() },
        { key: "specialRules", title: labels.specialRules() },
        { key: "rematchName", title: labels.rematchName() }
    ];
}

// A cached page can outlive a change from Mihomo to Clash. Preserve
// shared choices and the user's search text across the switch.
/** @this {{filterTypeIndex:number}} @param {{key:string}[]} fields */
function retainConnectionFilter(fields) {
    if (!fields[this.filterTypeIndex]) this.filterTypeIndex = 0;
}

/** @param {ConnectionInfo} connection @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
function extraDetails(connection, labels) {
    /** @type {Record<string,string>} */
    const details = {};
    const metadata = /** @type {Record<string,unknown>} */ (connection.metadata);
    for (const { key, title } of extendedFields(labels)) {
        const value = key === "providerChains" ? connection.providerChains : metadata[key];
        if (Array.isArray(value)) {
            const items = value.filter((item) => typeof item === "string" && item);
            if (items.length)
                details[title] = key === "providerChains" ? items.reverse().join(" → ") : items.join(", ");
        } else if ((typeof value === "string" && value) || typeof value === "number") details[title] = String(value);
    }
    return details;
}

/**
 * @param {PageBase & {
 *     Hint: Component;
 *     cache: Cache;
 *     keys: Keys;
 *     moment: typeof import("../../core/i18n/moment");
 *     Vuex: typeof import("vuex");
 *     connectedStatus: symbol;
 *     path: Pick<typeof import("node:path"), "basename">;
 *     EscCapture: Component;
 *     formatBytes: (value: number) => string;
 *     notify: (title: string, message: string, silent: boolean) => void;
 *     clipboard: { writeText: (text: string) => void };
 *     getLanguageIndex: () => number;
 *     createWorker?: () => Worker;
 * }} dependencies
 */
function createConnectionsPage({
    defineComponent,
    Hint,
    cache,
    keys,
    moment,
    Vuex,
    connectedStatus,
    path,
    EscCapture,
    formatBytes,
    notify,
    clipboard,
    getLanguage,
    getLanguageIndex,
    createWorker = () =>
        new Worker(
            /** @type {typeof globalThis & {__CFW_BOOTSTRAP__:{connectionsWorker:string}}} */ (globalThis)
                .__CFW_BOOTSTRAP__.connectionsWorker
        )
}) {
    /** @type {WeakMap<import("./connection-session").ConnectionView,ConnectionSession>} */
    const sessions = new WeakMap();
    /** @param {import("./connection-session").ConnectionView} view */
    const session = (view) => {
        if (!sessions.has(view))
            sessions.set(view, new ConnectionSession(view, { raw: markRaw, pipeline: () => pipelines.get(view) }));
        const owner = sessions.get(view);
        if (!owner) throw new Error("Connection session was not initialized");
        return owner;
    };
    const ConnectionInfoView = defineComponent(
        vueComponent({
            emits: ["close"],
            name: "ConnectionInfoView",
            props: {
                connection: { type: /** @type {import("vue").PropType<ConnectionInfo>} */ (Object) },
                formatSpeed: {
                    type: /** @type {import("vue").PropType<(connection:ConnectionInfo)=>string>} */ (Function),
                    required: true
                }
            },
            components: { EscCapture },
            data() {
                return { data: { speedStr: "" }, speedStr: "" };
            },
            watch: {
                infoData: {
                    immediate: true,
                    handler(value) {
                        if (Object.keys(value).length) this.data = value;
                    }
                },
                connection: {
                    immediate: true,
                    handler(connection) {
                        this.speedStr = connection ? this.formatSpeed(connection) : "";
                    }
                }
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                ...Vuex.mapGetters(["theme"]),
                isConnectionClosed() {
                    return Object.keys(this.infoData).length === 0;
                },
                infoData() {
                    const connection = this.connection;
                    if (!connection) return {};

                    const metadata = connection.metadata;
                    const isDirect = connection.chains[0] === "DIRECT";
                    const destination =
                        isDirect && metadata.destinationIP
                            ? address(metadata.destinationIP, metadata.destinationPort)
                            : connectionAddress(connection);
                    const flow = `↑${formatBytes(connection.upload)} ↓${formatBytes(connection.download)}`;
                    const source = [
                        address(metadata.sourceIP, metadata.sourcePort),
                        metadata.type ? "(" + metadata.type + ")" : ""
                    ]
                        .filter(Boolean)
                        .join(" ");
                    const rule = [connection.rule, connection.rulePayload ? "(" + connection.rulePayload + ")" : ""]
                        .filter(Boolean)
                        .join(" ");
                    const details = extraDetails(connection, getLanguage());
                    const mode = connection.chains.slice().reverse().join(" - ");
                    const startedAt = moment(connection.start).format("MM-DD HH:mm:ss");

                    if (getLanguageIndex() === 0) {
                        return {
                            主机: metadata.host,
                            网络: metadata.network?.toUpperCase(),
                            流量: flow,
                            来源: source,
                            目的地: destination,
                            规则: rule,
                            进程路径: metadata.processPath,
                            模式: mode,
                            "DNS 模式": metadata.dnsMode,
                            开始时间: startedAt,
                            ...details
                        };
                    }
                    return {
                        Host: metadata.host,
                        Network: metadata.network?.toUpperCase(),
                        Flow: flow,
                        Source: source,
                        Destination: destination,
                        Rule: rule,
                        "Process Path": metadata.processPath,
                        Mode: mode,
                        "DNS Mode": metadata.dnsMode,
                        "Start Time": startedAt,
                        ...details
                    };
                }
            },
            methods: {
                handleCopyVal(/** @type {string} */ value) {
                    clipboard.writeText(value);
                    notify("Copied to Clipboard!", value, true);
                }
            }
        }),
        renderConnectionInfo,
        "947c6bac"
    );

    const pageOptions = vueComponent({
        components: { Hint, ConnectionInfoView, EscCapture },
        data() {
            return {
                isPause: false,
                isActive: false,
                searchText: "",
                client: /** @type {import("./connection-session").ConnectionClient|null} */ (null),
                data: /** @type {import("./connection-view-types").ConnectionSnapshot} */ (
                    Object.freeze({
                        revision: 0,
                        total: 0,
                        uploadTotal: 0,
                        downloadTotal: 0,
                        rows: [],
                        labels: [],
                        count: 0,
                        range: windowRange(0),
                        labelRange: windowRange(0),
                        detail: null
                    })
                ),
                scrollTop: 0,
                viewportHeight: 600,
                labelScrollTop: 0,
                labelViewportHeight: 400,
                closingConnections: false,
                labelSelected: 4,
                reverseTags: /** @type {boolean[]} */ ([]),
                detailConnectionId: "",
                filterTypeIndex: 0,
                isShowTypeFilter: false
            };
        },
        watch: {
            searchText(value) {
                cache.put(keys.CONNECTION_MODULE_SEARCH_TEXT, value);
                this.resetViewport();
            },
            labelSelected() {
                this.resetViewport();
            },
            detailConnectionId() {
                this.updateView();
            },
            filterTypes: retainConnectionFilter,
            filterTypeIndex() {
                this.labelScrollTop = 0;
                const viewport = /** @type {HTMLElement|undefined} */ (this.$refs.labelsViewport);
                if (viewport) viewport.scrollTop = 0;
                this.updateView();
            },
            isShowTypeFilter() {
                this.labelScrollTop = 0;
                this.updateView();
                this.$nextTick(() => this.observeViewport());
            },
            clashStatus(value) {
                this.closeStream();
                if (value === connectedStatus && this.isActive) this.setupComponent();
            }
        },
        computed: {
            labels() {
                return getLanguage();
            },
            rowHeight() {
                return ROW_HEIGHT;
            },
            labelHeight() {
                return LABEL_HEIGHT;
            },
            sortControls() {
                const labels = getLanguage();
                return [
                    { hint: labels.uploadSpeed(), icons: ["upload", "speed"] },
                    { hint: labels.downloadSpeed(), icons: ["download", "speed"] },
                    { hint: labels.uploadTraffic(), icons: ["upload", "signal_cellular_alt"] },
                    { hint: labels.downloadTraffic(), icons: ["download", "signal_cellular_alt"] },
                    { hint: labels.startTime(), icons: ["schedule"] },
                    { hint: labels.destination(), icons: ["computer"] }
                ];
            },
            clashStatus() {
                return this.$store.state.app.clashStatus;
            },
            ...Vuex.mapGetters(["clashAxiosClient", "clashWSClient"]),
            filterTypes() {
                const labels = getLanguage();
                return [
                    { title: labels.sourceIP(), key: "sourceIP" },
                    { title: labels.destinationIP(), key: "destinationIP" },
                    { title: labels.domain(), key: "host" },
                    { title: labels.processPath(), key: "processPath" },
                    { title: labels.network(), key: "network" },
                    { title: labels.type(), key: "type" },
                    { title: labels.sourcePort(), key: "sourcePort" },
                    { title: labels.destinationPort(), key: "destinationPort" },
                    { title: labels.modeDNS(), key: "dnsMode" },
                    { title: labels.rule(), key: "rule" },
                    { title: labels.rulePayload(), key: "rulePayload" },
                    { title: labels.proxyChain(), key: "chains" },
                    ...(this.settings?.proxyCore === "clash" ? [] : extendedFields(labels))
                ];
            },
            detailConnection() {
                return this.data.detail;
            },
            orderedConnections() {
                return this.data.rows;
            },
            connTypeLabels() {
                return this.data.labels;
            }
        },
        methods: {
            connectionAddress,
            handleViewportScroll(/** @type {Event} */ event, labels = false) {
                if (!this.isActive) return;
                if (!(event.target instanceof HTMLElement)) return;
                this[labels ? "labelScrollTop" : "scrollTop"] = event.target.scrollTop;
                this.updateView();
            },
            selectMetadataLabel(/** @type {string} */ value) {
                const field = this.filterTypes[this.filterTypeIndex];
                if (field) this.searchText = `${field.key}=${value}`;
                this.isShowTypeFilter = false;
            },
            searchKeyDown(/** @type {KeyboardEvent} */ event) {
                if (event.defaultPrevented || composing(event)) return;
                if (event.key === "Escape") {
                    if (!this.isShowTypeFilter) return releaseInput(event);
                    // A mouse click can keep the input active beside its popup.
                    // Unmount first so dialog cleanup cannot restore the focus being released.
                    consume(event);
                    this.isShowTypeFilter = false;
                    const input = /** @type {HTMLInputElement} */ (event.currentTarget);
                    this.$nextTick(() => input.blur());
                } else if (event.key === "Tab") {
                    this.isShowTypeFilter = false;
                } else if (event.key === "ArrowDown" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                    consume(event);
                    if (!event.repeat) this.showSearchFilter(false, true);
                }
            },
            showSearchFilter(clear = false, enter = false) {
                if (clear) this.searchText = "";
                const input = /** @type {HTMLElement|undefined} */ (this.$refs["search-text-input"]);
                input?.focus();
                this.isShowTypeFilter = true;
                this.$nextTick(() => {
                    const popup = /** @type {{$el:HTMLElement}|undefined} */ (this.$refs.searchFilter)?.$el;
                    if (enter) popup?.focus();
                    else if (popup && popup.ownerDocument.activeElement === popup) input?.focus();
                });
            },
            viewQuery() {
                return {
                    sort: this.labelSelected,
                    reverse: !!this.reverseTags[this.labelSelected],
                    search: this.searchText,
                    top: this.scrollTop,
                    height: this.viewportHeight,
                    detailId: this.detailConnectionId,
                    showLabels: this.isShowTypeFilter,
                    field: this.filterTypes[this.filterTypeIndex]?.key || "sourceIP",
                    labelTop: this.labelScrollTop,
                    labelHeight: this.labelViewportHeight
                };
            },
            /** @param {unknown} [payload] */
            updateView(payload) {
                let pipeline = pipelines.get(this);
                if (!this.isActive && !pipeline) return;
                if (!pipeline) {
                    // Keep the cached viewport until a real snapshot arrives. An
                    // empty new worker would collapse its spacer and clamp scrolling.
                    if (payload === undefined) return;
                    pipeline = createConnectionPipeline({
                        worker: createWorker(),
                        onView: (view) => {
                            this.data = view;
                        },
                        onError: () =>
                            notify(getLanguage().failed(), getLanguage().connectionsProcessingFailed(), false)
                    });
                    pipelines.set(this, pipeline);
                }
                pipeline.update(this.viewQuery(), payload, Date.now());
            },
            resetViewport() {
                this.scrollTop = 0;
                const viewport = /** @type {HTMLElement|undefined} */ (this.$refs.connectionsViewport);
                if (viewport) viewport.scrollTop = 0;
                this.updateView();
            },
            restoreViewport() {
                if (!this.isActive) return;
                let changed = false;
                for (const [
                    ref,
                    key
                ] of /** @type {["connectionsViewport"|"labelsViewport","scrollTop"|"labelScrollTop"][]} */ ([
                    ["connectionsViewport", "scrollTop"],
                    ["labelsViewport", "labelScrollTop"]
                ])) {
                    const element = /** @type {HTMLElement|undefined} */ (this.$refs[ref]);
                    if (!element) continue;
                    element.scrollTop = this[key];
                    if (element.scrollTop !== this[key]) {
                        this[key] = element.scrollTop;
                        changed = true;
                    }
                }
                if (changed) this.updateView();
            },
            observeViewport(restore = false) {
                observers.get(this)?.disconnect();
                const measure = () => {
                    this.viewportHeight =
                        /** @type {HTMLElement|undefined} */ (this.$refs.connectionsViewport)?.clientHeight || 600;
                    this.labelViewportHeight =
                        /** @type {HTMLElement|undefined} */ (this.$refs.labelsViewport)?.clientHeight || 400;
                    // Restore only when the cached route returns. Normal worker
                    // replies must not overwrite a scroll awaiting its DOM event.
                    if (restore) {
                        this.restoreViewport();
                        restore = false;
                    }
                    this.updateView();
                };
                if (typeof ResizeObserver !== "undefined") {
                    const observer = new ResizeObserver(measure);
                    for (const element of [
                        /** @type {HTMLElement|undefined} */ (this.$refs.connectionsViewport),
                        /** @type {HTMLElement|undefined} */ (this.$refs.labelsViewport)
                    ]) {
                        if (element) observer.observe(element);
                    }
                    observers.set(this, observer);
                }
                measure();
            },
            disposeConnections() {
                this.closeStream();
                pipelines.get(this)?.dispose();
                pipelines.delete(this);
                observers.get(this)?.disconnect();
                observers.delete(this);
            },
            itemStyle(/** @type {number} */ index) {
                const classes = [];
                if (this.filterTypeIndex === index) classes.push("selected");
                if (this.filterTypeIndex !== index) classes.push("item-none");
                if (this.filterTypeIndex === index + 1) classes.push("selected-top");
                if (this.filterTypeIndex === index - 1) classes.push("selected-bottom");
                return classes;
            },
            connectionEndpoint(/** @type {ConnectionInfo} */ connection) {
                const chains = connection.chains || [];
                const chainType = this.settings.connChainType ?? 0;
                return [0, 2].includes(chainType) && chains.length >= 1 ? chains[0] : "";
            },
            connectionProcess(/** @type {ConnectionInfo} */ connection) {
                const processPath = connection.metadata?.processPath || "";
                try {
                    return processPath ? path.basename(processPath) : connection.metadata?.process || "";
                } catch (_error) {
                    return "";
                }
            },
            connectionGroup(/** @type {ConnectionInfo} */ connection) {
                const chains = connection.chains || [];
                const chainType = this.settings.connChainType ?? 0;
                if (chainType === 2 && chains.length === 1) return "";
                return [1, 2].includes(chainType) && chains.length >= 1 ? chains[chains.length - 1] : "";
            },
            handleLabelSelect(/** @type {number} */ index) {
                if (this.labelSelected === index) this.reverseTags[index] = !this.reverseTags?.[index];
                else this.labelSelected = index;
                cache.put(keys.CONNECTION_ORDER_INDEX, index);
                cache.put(keys.CONNECTION_ORDER_REVERSE_TAGS, this.reverseTags);
                this.resetViewport();
            },
            calcLabelClasses(/** @type {number} */ index) {
                const classes = ["label"];
                if (this.labelSelected === index) {
                    classes.push(this.reverseTags[index] ? "label-selected-reverse" : "label-selected");
                }
                return classes;
            },
            calcSpeedText(/** @type {ConnectionInfo} */ connection) {
                if (!connection.speed) return "";
                const output = [];
                const { upload = 0, download = 0 } = connection.speed;
                if (upload !== 0) output.push(`↑${this.traffic(upload)}/s`);
                if (download !== 0) output.push(`↓${this.traffic(download)}/s`);
                return output.join(" ");
            },
            fromNow(/** @type {string|number} */ value) {
                return moment(value).locale(getLanguage().locale()).fromNow();
            },
            traffic(/** @type {number} */ value, precision = 2) {
                const units = ["B", "KB", "MB", "GB", "TB"];
                let unitIndex = 0;
                while (Math.trunc(value / 1024) && unitIndex < units.length - 1) {
                    value /= 1024;
                    unitIndex++;
                }
                return `${unitIndex === 0 ? Math.round(value) : value.toFixed(precision)} ${units[unitIndex]}`;
            },
            upperCaseFirst(/** @type {string} */ value) {
                return value.charAt(0).toUpperCase() + value.slice(1);
            },
            handleCloseConnection(/** @type {string} */ id) {
                return session(this).closeConnection(id);
            },
            handleCloseAllConnections() {
                return session(this).closeAll();
            },
            handleItemSelected(/** @type {ConnectionInfo} */ connection) {
                this.detailConnectionId = connection.id;
            },
            handleSwitchPauseStatus() {
                this.isPause = !this.isPause;
                if (this.isPause) this.closeStream();
                else this.openStream();
            },
            closeStream() {
                session(this).close();
            },
            openStream() {
                session(this).open();
            },
            setupComponent() {
                const index = cache.get(keys.CONNECTION_ORDER_INDEX);
                const reverse = cache.get(keys.CONNECTION_ORDER_REVERSE_TAGS);
                this.labelSelected = typeof index === "number" ? index : 4;
                this.reverseTags = Array.isArray(reverse) ? reverse.map((value) => value === true) : [];
                if (!this.isPause) this.openStream();
                this.$nextTick(() => this.observeViewport(true));
            }
        },
        beforeRouteEnter(route, _previousRoute, next) {
            next((instance) => {
                const viewModel = /** @type {InstanceType<typeof pageOptions>} */ (/** @type {unknown} */ (instance));
                viewModel.isActive = true;
                viewModel.setupComponent();
                const query = route.query.searchText;
                const searchText = typeof query === "string" ? query : "";
                viewModel.searchText = searchText
                    ? searchText.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&").replace(/=/g, "\\x3d")
                    : String(cache.get(keys.CONNECTION_MODULE_SEARCH_TEXT) ?? "");
            });
        },
        beforeRouteLeave(_route, _previousRoute, next) {
            const connections = /** @type {HTMLElement|undefined} */ (this.$refs.connectionsViewport);
            if (connections) this.scrollTop = connections.scrollTop;
            const labels = /** @type {HTMLElement|undefined} */ (this.$refs.labelsViewport);
            if (labels) this.labelScrollTop = labels.scrollTop;
            this.isActive = false;
            // A paused, cached page retains its snapshot for search on return.
            if (this.isPause) {
                this.closeStream();
                observers.get(this)?.disconnect();
            } else this.disposeConnections();
            next();
        },
        beforeUnmount() {
            this.disposeConnections();
        }
    });
    const ConnectionsPage = defineComponent(pageOptions, renderConnectionsPage, "39b270f2");

    return ConnectionsPage;
}

module.exports = { createConnectionsPage };
