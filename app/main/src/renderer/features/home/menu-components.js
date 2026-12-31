// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { reorderByKey } = require("../../core/ui/keyboard-navigation");
const { render: renderMainMenu } = require("./main-menu.template.html");
const { render: renderStatusBar } = require("./status-bar.template.html");

/** @typedef {Pick<import("./page-components").HomeWidgetDependencies, "defineComponent"|"Vuex"|"lodash"|"draggable"|"cache"|"keys"|"electron"|"Hint"|"getLanguage"> & {ClashTrafficView:import("vue").Component,RunTimeView:import("vue").Component}} MenuComponentDependencies */
/** @param {MenuComponentDependencies} dependencies */
function createMenuComponents({
    defineComponent,
    Vuex,
    lodash,
    draggable,
    cache,
    keys,
    electron,
    Hint,
    getLanguage,
    ClashTrafficView,
    RunTimeView
}) {
    const MainMenu = defineComponent(
        {
            props: ["startTime", "failedProfileTimes", "keyboardClickTimes"],
            /** @this {import("./page-views").WidgetView} */
            beforeUnmount() {
                if (this.keyboardShortcutsIntervalID !== null) clearInterval(this.keyboardShortcutsIntervalID);
            },
            /** @this {import("./page-views").WidgetView} */
            data() {
                return { isAllowSort: false, isShowKeyboardShortcuts: false, keyboardShortcutsIntervalID: null };
            },
            components: { ClashTrafficView, RunTimeView, draggable, Hint },
            watch: {
                /** @this {import("./page-views").WidgetView} */
                keyboardClickTimes() {
                    this.isShowKeyboardShortcuts = true;
                    if (this.keyboardShortcutsIntervalID) clearInterval(this.keyboardShortcutsIntervalID);
                    this.keyboardShortcutsIntervalID = setInterval(() => {
                        this.isShowKeyboardShortcuts = false;
                        if (this.keyboardShortcutsIntervalID !== null) clearInterval(this.keyboardShortcutsIntervalID);
                    }, 5000);
                }
            },
            computed: {
                ...Vuex.mapGetters(["menuItemsWithOrder", "clashGotClient"]),
                /** @this {import("./page-views").WidgetView} */
                labels() {
                    return getLanguage();
                },
                /** @this {import("./page-views").WidgetView} */
                selectedIdx() {
                    return this.tabs.findIndex((tab) => tab.path === this.$route.path);
                },
                tabs: {
                    /** @returns {Array<{path: string}>} @this {import("./page-views").WidgetView} */
                    get() {
                        return this.menuItemsWithOrder;
                    },
                    /** @this {import("./page-views").WidgetView} @param {Array<{path: string}>} value */
                    set(value) {
                        cache.put(
                            keys.MENU_ITEM_ORDER,
                            value.map((tab) => tab.path)
                        );
                        this.setMenuItems({ items: value });
                    }
                }
            },
            methods: {
                ...Vuex.mapMutations({ setMenuItems: "SET_MENU_ITEMS" }),
                /** @this {import("./page-views").WidgetView} @param {KeyboardEvent} event @param {number} index */
                reorderTab(event, index) {
                    reorderByKey(event, this.tabs, index, (items) => {
                        this.tabs = items;
                    });
                },
                /** @this {import("./page-views").WidgetView} @param {{clientX: number, clientY: number}} event */
                async handleRightClick(event) {
                    this.$menu(
                        [
                            {
                                text: getLanguage().reorder(),
                                icon: "reorder",
                                click: () => {
                                    this.isAllowSort = true;
                                }
                            }
                        ],
                        event
                    );
                },
                /** @this {import("./page-views").WidgetView} @param {number} index */
                itemStyle(index) {
                    const classes = [];
                    if (this.isAllowSort) classes.push(`shaking${(index % 3) + 1}`);
                    if (this.selectedIdx === index) classes.push("selected");
                    else classes.push("selected-none", "item-none");
                    if (this.selectedIdx === index + 1) classes.push("selected-top");
                    if (this.selectedIdx === index - 1) classes.push("selected-bottom");
                    return classes;
                },
                /** @this {import("./page-views").WidgetView} @param {{path: string}} tab */
                itemClick(tab) {
                    this.$router.replace({ path: tab.path }).catch(() => {
                        /* Duplicate or interrupted navigation does not change the selected dashboard state. */
                    });
                }
            }
        },
        renderMainMenu,
        "149ea1bd"
    );

    const StatusBar = defineComponent(
        {
            /** @this {import("./page-views").WidgetView} */
            data() {
                return {
                    isWinMax: false,
                    isPinned: false,
                    isFullScreen: false,
                    pinSupported: false,
                    pinPending: false
                };
            },
            computed: {
                labels: () => getLanguage(),
                ...Vuex.mapState({
                    mode: (state) => state.app.mode,
                    isSystemProxyOn: (state) => state.app.isSystemProxyOn,
                    isMixinEnable: (state) => state.app.isMixinEnable,
                    isTunEnable: (state) => state.app.isTunEnable
                }),
                /** @this {import("./page-views").WidgetView} */
                capMode() {
                    return lodash.capitalize(this.mode);
                },
                /** @this {import("./page-views").WidgetView} */
                titleText() {
                    if (!this.settings?.titleBarText) return "";
                    return this.settings.titleBarText
                        .replace("%mode%", this.mode)
                        .replace("%Mode%", this.capMode)
                        .replace("%tun%", this.isTunEnable ? "On" : "Off")
                        .replace("%systemProxy%", this.isSystemProxyOn ? "On" : "Off")
                        .replace("%mixin%", this.isMixinEnable ? "On" : "Off")
                        .replace(/%tun\?(.+?)\:(.+?)%/, this.isTunEnable ? "$1" : "$2")
                        .replace(/%systemProxy\?(.+?)\:(.+?)%/, this.isSystemProxyOn ? "$1" : "$2")
                        .replace(/%mixin\?(.+?)\:(.+?)%/, this.isMixinEnable ? "$1" : "$2");
                }
            },
            methods: {
                /** @this {import("./page-views").WidgetView} */
                closeApp() {
                    return electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "close");
                },
                /** @this {import("./page-views").WidgetView} */
                miniApp() {
                    electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "minimize");
                },
                /** @this {import("./page-views").WidgetView} */
                maxApp() {
                    if (this.isFullScreen) electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "setFullScreen", false);
                    else electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, this.isWinMax ? "unmaximize" : "maximize");
                },
                /** @this {import("./page-views").WidgetView} */
                async pinApp() {
                    if (!this.pinSupported || this.pinPending) return;
                    this.pinPending = true;
                    try {
                        this.isPinned =
                            (await electron.ipcRenderer.invoke(
                                IPC_CHANNELS.WINDOW,
                                "setAlwaysOnTop",
                                !this.isPinned
                            )) === true;
                        cache.put(keys.IS_PIN_ENABLED, this.isPinned);
                    } catch (_error) {
                        // Keep the last confirmed state if the window is closing.
                    } finally {
                        this.pinPending = false;
                    }
                }
            },
            /** @this {import("./page-views").WidgetView} */
            async mounted() {
                const updateMaximized = async () => {
                    this.isWinMax = (await electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "isMaximized")) === true;
                };
                this.onWindowEvent = (_event, ...args) => {
                    const [name] = args;
                    if (name === "maximize") this.isWinMax = true;
                    else if (name === "unmaximize") this.isWinMax = false;
                    else if (name === "enter-full-screen") this.isFullScreen = true;
                    else if (name === "leave-full-screen") this.isFullScreen = false;
                    if (name === "show")
                        void updateMaximized().catch(() => {
                            /* Window may be closing. */
                        });
                };
                electron.ipcRenderer.on(IPC_CHANNELS.WINDOW_EVENT, this.onWindowEvent);
                try {
                    const pinState = await electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW, "getPinState");
                    this.pinSupported =
                        !!pinState &&
                        typeof pinState === "object" &&
                        "supported" in pinState &&
                        pinState.supported === true;
                    if (this.pinSupported) {
                        this.isPinned =
                            (await electron.ipcRenderer.invoke(
                                IPC_CHANNELS.WINDOW,
                                "setAlwaysOnTop",
                                cache.get(keys.IS_PIN_ENABLED) === true
                            )) === true;
                    }
                } catch (_error) {
                    this.pinSupported = false;
                }
                await updateMaximized();
            },
            /** @this {import("./page-views").WidgetView} */
            beforeUnmount() {
                electron.ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_EVENT, this.onWindowEvent);
            }
        },
        renderStatusBar,
        "65878d23"
    );

    return { MainMenu, StatusBar };
}

module.exports = { createMenuComponents };
