// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

/** @typedef {import("vue").Component} Component */
/** @typedef {{get:(key:string)=>unknown,put:(key:string,value:unknown)=>unknown}} Cache */
/** @typedef {Record<string,string>} Keys */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { markRaw } = require("vue");
const { render } = require("./page.template.html");

const { LogSession } = require("./log-session");

/**
 * @param {PageBase & {
 *     Vuex: typeof import("vuex");
 *     moment: () => { format: (pattern: string) => string };
 *     flattenValues: (value: unknown) => string;
 *     notify: (title: string, message: string) => void;
 *     uniqueId: () => string;
 *     connectedStatus: symbol;
 *     clipboard: { writeText: (text: string) => void };
 *     readCoreLog: (lines: number) => Promise<string>;
 *     cache: Cache;
 *     keys: Keys;
 *     SelectView: Component;
 *     normalizeStructuredLog: ConstructorParameters<
 *         typeof import("./log-session").LogSession
 *     >[0]["normalize"];
 *     parseCoreLogLine: ConstructorParameters<
 *         typeof import("./log-session").LogSession
 *     >[0]["parseLine"];
 * }} dependencies
 */
function createLogsPage({
    defineComponent,
    Vuex,
    getLanguage,
    moment,
    flattenValues,
    notify,
    uniqueId,
    connectedStatus,
    clipboard,
    readCoreLog,
    cache,
    keys,
    SelectView,
    normalizeStructuredLog,
    parseCoreLogLine
}) {
    const session = new LogSession({
        connectedStatus,
        timestamp: () => moment().format("HH:mm:ss"),
        uniqueId,
        raw: markRaw,
        normalize: normalizeStructuredLog,
        parseLine: parseCoreLogLine,
        read: readCoreLog
    });
    return defineComponent(
        vueComponent({
            components: { SelectView },
            data() {
                return {
                    listData: /** @type {import("./log-session").LogEntry[]} */ ([]),
                    randomColor: /** @type {{type:string,r:number,g:number,b:number}[]} */ ([]),
                    client: /** @type {import("./log-session").LogClient|null} */ (null),
                    isActive: false,
                    isPaused: false,
                    isAutoScroll: true,
                    dnsRecords: /** @type {Record<string,unknown>} */ ({}),
                    logLevel: parseInt(String(cache.get(keys.LOG_MOUDLE_LEVEL) ?? "")) || 0,
                    logTypeEmoji: { info: "✅", debug: "🪲", warn: "‼️", error: "❌" },
                    searchText: "",
                    showDetailItemIDs: /** @type {string[]} */ ([]),
                    logStyle: parseInt(String(cache.get(keys.LOG_MODULE_STYLE) ?? "")) || 0
                };
            },
            watch: {
                searchText(value) {
                    cache.put(keys.LOG_MODULE_SEARCH_TEXT, value);
                },
                isWindowShow(value) {
                    this.handleWindowEvent(value);
                },
                clashStatus(value) {
                    this.closeLogStream();
                    if (value === connectedStatus) this.openLogStream();
                },
                logStyle(value) {
                    cache.put(keys.LOG_MODULE_STYLE, value);
                },
                logLevel(value) {
                    this.closeLogStream();
                    this.openLogStream();
                    cache.put(keys.LOG_MOUDLE_LEVEL, value);
                }
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                selectedModeLabel() {
                    const labels = this.labels;
                    return (
                        {
                            global: labels.global(),
                            rule: labels.rule(),
                            direct: labels.direct(),
                            script: labels.script()
                        }[String(this.mode)] || String(this.mode)
                    );
                },
                isWindowShow() {
                    return this.$store.state.app.isWindowShow;
                },
                clashStatus() {
                    return this.$store.state.app.clashStatus;
                },
                mode() {
                    return this.$store.state.app.mode;
                },
                logFilePath() {
                    return this.$store.state.app.logFilePath;
                },
                /** @returns {import("./log-session").LogView["clashWSClient"]} */
                clashWSClient() {
                    return this.$store.getters.clashWSClient;
                },
                logList() {
                    const expression = this.searchTextReg;
                    return this.searchText && expression
                        ? this.listData.filter((item) => expression.test(flattenValues(item))).slice(-200)
                        : this.listData.slice(-200);
                },
                searchTextReg() {
                    try {
                        return new RegExp(this.searchText, "i");
                    } catch (_error) {
                        return null;
                    }
                },
                buttonText() {
                    return this.client?.readyState === 1 ? getLanguage().pause() : getLanguage().start();
                },
                buttonStyle() {
                    return ["button", this.client?.readyState === 1 ? "button-off" : "button-on"];
                }
            },
            filters: {
                msgFilter(/** @type {string} */ value) {
                    const match = /(TCP|UDP)/.exec(value);
                    return match ? match[1].trim().toUpperCase() : value;
                }
            },
            methods: {
                clearSearch() {
                    this.searchText = "";
                    /** @type {HTMLElement|undefined} */ (this.$refs["search-text-input"])?.focus();
                },
                ...Vuex.mapActions(["getMode"]),
                isShowDetails(/** @type {import("./log-session").LogEntry} */ item) {
                    return this.logStyle === 1 || this.searchText !== "" || this.showDetailItemIDs.includes(item.id);
                },
                addrFieldStr(/** @type {import("./log-session").LogEntry} */ item) {
                    const field = (item?.fields || []).find((value) => value.key === "rAddr");
                    return field ? `${field.value}` : "";
                },
                copyPayload(/** @type {import("./log-session").LogEntry} */ item) {
                    const field = (item.fields || []).find((value) => value.key === "rAddr");
                    const text = field?.value || item.msg;
                    if (text) {
                        clipboard.writeText(String(text));
                        notify(getLanguage().copiedToClipboard(), String(text));
                    }
                },
                logItemClasses(/** @type {import("./log-session").LogEntry} */ item) {
                    const dark = ["dark", "2077"].includes(this.theme);
                    return {
                        debugdark: item.type === "debug" && !dark,
                        debug: item.type === "debug" && dark,
                        info: item.type === "info",
                        warn: item.type === "warn",
                        error: item.type === "error"
                    };
                },
                randomBGC(/** @type {string} */ type) {
                    if (this.theme !== "light") return undefined;
                    const existing = this.randomColor.find((value) => value.type === type);
                    if (existing) return { color: `rgb(${existing.r},${existing.g},${existing.b})` };
                    const color = {
                        type,
                        r: Math.floor(150 * Math.random() + 10),
                        g: Math.floor(150 * Math.random() + 10),
                        b: Math.floor(150 * Math.random() + 10)
                    };
                    this.randomColor.push(color);
                    return { color: `rgb(${color.r},${color.g},${color.b})` };
                },
                parseLog(/** @type {import("./log-session").CoreLog} */ log) {
                    session.append(this, log);
                },
                openLogStream() {
                    session.open(this);
                },
                closeLogStream() {
                    session.close(this);
                },
                handleItemClick(/** @type {import("./log-session").LogEntry} */ item) {
                    const index = this.showDetailItemIDs.indexOf(item.id);
                    if (index > -1) this.showDetailItemIDs.splice(index, 1);
                    else this.showDetailItemIDs.push(item.id);
                },
                handleItemRightClick(
                    /** @type {MouseEvent} */ event,
                    /** @type {import("./log-session").LogEntry} */ item
                ) {
                    this.isAutoScroll = false;
                    const remoteAddress = (item.fields || []).find((field) => field.key === "rAddr");
                    this.$menu(
                        [
                            {
                                text: String(remoteAddress?.value || item.msg || getLanguage().text()).slice(0, 160),
                                disabled: true,
                                icon: "title"
                            },
                            {
                                text: getLanguage().copy(),
                                disabled: !remoteAddress?.value && !item.msg,
                                icon: "content_copy",
                                click: () => this.copyPayload(item)
                            }
                        ],
                        event
                    );
                },
                handleBtnClick() {
                    this.isPaused = !this.isPaused;
                    if (this.isPaused) this.closeLogStream();
                    else this.openLogStream();
                },
                handleClear() {
                    this.listData = [];
                    this.showDetailItemIDs = [];
                },
                handleWindowEvent(/** @type {boolean} */ visible) {
                    visible ? this.openLogStream() : this.closeLogStream();
                },
                handleScroll(/** @type {Event} */ event) {
                    const target = event.target;
                    if (target instanceof HTMLElement)
                        this.isAutoScroll = Math.abs(target.scrollHeight - target.scrollTop - target.clientHeight) < 1;
                },
                parseStringLog(/** @type {{payload:string,type:string,time?:string}} */ log) {
                    return session.parseString(this, log);
                }
            },
            beforeRouteEnter(_to, _from, next) {
                next(async (instance) => {
                    const vm =
                        /** @type {import("./log-session").LogView & {searchText:string,$refs:Record<string,unknown>,handleScroll:(event:Event)=>void}} */ (
                            /** @type {unknown} */ (instance)
                        );
                    const search = cache.get(keys.LOG_MODULE_SEARCH_TEXT);
                    vm.searchText = typeof search === "string" ? search : "";
                    if (await session.enter(vm))
                        /** @type {HTMLElement|undefined} */ (vm.$refs.list)?.addEventListener(
                            "scroll",
                            vm.handleScroll
                        );
                });
            },
            beforeRouteLeave(_to, _from, next) {
                session.leave(this);
                /** @type {HTMLElement|undefined} */ (this.$refs.list)?.removeEventListener(
                    "scroll",
                    this.handleScroll
                );
                next();
            },
            beforeUnmount() {
                session.leave(this);
                /** @type {HTMLElement|undefined} */ (this.$refs.list)?.removeEventListener(
                    "scroll",
                    this.handleScroll
                );
            },
            updated() {
                this.$nextTick(() => {
                    const list = /** @type {HTMLElement|undefined} */ (this.$refs.list);
                    if (list && this.isAutoScroll) list.scrollTop = list.scrollHeight;
                });
            }
        }),
        render,
        "6acd51f2"
    );
}

module.exports = { createLogsPage };
