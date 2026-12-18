// @ts-check
"use strict";

const { TrafficSession } = require("./traffic-session");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { markRaw } = require("vue");
const { render: renderClashTraffic } = require("./traffic-view.template.html");
const { render: renderRunTime } = require("./run-time-view.template.html");

/** @typedef {Pick<import("./page-components").HomeWidgetDependencies, "defineComponent"|"Vuex"|"lodash"|"connectedStatus"|"electron"|"path"|"runTrayScript"|"scheduler">} TrafficComponentDependencies */
/** @param {TrafficComponentDependencies} dependencies */
function createTrafficComponents({
    defineComponent,
    Vuex,
    lodash,
    connectedStatus,
    electron,
    path,
    runTrayScript,
    scheduler
}) {
    /** @type {WeakMap<import("./traffic-session").TrafficView, TrafficSession>} */
    const trafficSessions = new WeakMap();
    /** @param {import("./traffic-session").TrafficView} view */
    const trafficFor = (view) => {
        if (!trafficSessions.has(view))
            trafficSessions.set(
                view,
                new TrafficSession(view, {
                    iconPath: (resources) => path.join(resources, "static/imgs/logo_64_eyes.png"),
                    runScript: runTrayScript,
                    raw: markRaw
                })
            );
        return /** @type {TrafficSession} */ (trafficSessions.get(view));
    };
    const ClashTrafficView = defineComponent(
        {
            /** @this {import("./page-views").WidgetView} */
            data() {
                return {
                    speed: { up: 0, down: 0 },
                    client: null,
                    retryTimer: null,
                    scriptResult: "",
                    intervalID: null,
                    trayIconImg: null,
                    canvas: null,
                    renderedData: null
                };
            },
            watch: {
                /** @this {import("./page-views").WidgetView} */
                clashStatus(value) {
                    if (value === connectedStatus) {
                        this.setupRequest();
                        this.updateInterval();
                    } else this.stopRequest();
                },
                /** @this {import("./page-views").WidgetView} */
                isWindowShow() {
                    this.setupRequest();
                },
                /** @this {import("./page-views").WidgetView} */
                isAppSuspend(value) {
                    if (!value) this.setupRequest();
                },
                /** @this {import("./page-views").WidgetView} */
                "settings.trayText"() {
                    this.updateInterval();
                },
                /** @this {import("./page-views").WidgetView} */
                "settings.trayScriptPath"() {
                    this.updateInterval();
                },
                /** @this {import("./page-views").WidgetView} */
                "settings.trayScriptInterval"() {
                    this.updateInterval();
                },
                /** @this {import("./page-views").WidgetView} */
                "settings.trayScriptManualRunTime"() {
                    this.updateInterval();
                },
                "settings.trayOrders": {
                    deep: true,
                    /** @this {import("./page-views").WidgetView} */
                    handler(value, previousValue) {
                        if (!lodash.isEqual(value, previousValue)) {
                            this.renderedData = null;
                            this.setupRequest();
                            this.updateInterval();
                        }
                    }
                },
                /** @this {import("./page-views").WidgetView} */
                theme() {
                    this.renderedData = null;
                }
            },
            computed: {
                ...Vuex.mapState({
                    confData: (state) => state.app.confData,
                    clashStatus: (state) => state.app.clashStatus,
                    status: (state) => state.app.status,
                    shouldUseDarkTheme: (state) => state.app.shouldUseDarkTheme,
                    isWindowShow: (state) => state.app.isWindowShow,
                    isAppSuspend: (state) => state.app.isAppSuspend,
                    isSystemProxyOn: (state) => state.app.isSystemProxyOn,
                    mode: (state) => state.app.mode
                }),
                ...Vuex.mapGetters(["resourcesPath", "clashWSClient"]),
                /** @this {import("./page-views").WidgetView} */
                trayDisabled() {
                    const orders = this.settings.trayOrders || [[], []];
                    return orders[0].length === 0 || (orders[0].length === 1 && orders[0][0] === "icon");
                },
                /** @this {import("./page-views").WidgetView} */
                finalText() {
                    return this.settings.trayText || "" || this.scriptResult;
                },
                /** @this {import("./page-views").WidgetView} */
                colors() {
                    return (
                        {
                            light: ["#fff", "#000"],
                            dark: ["#2c2a38", "rgb(255, 255, 255)"],
                            red: ["#303030", "#ffffff"],
                            2077: ["#136377", "#fcec0c"]
                        }[this.theme] || ["#2c2a38", "#ffffff"]
                    );
                }
            },
            methods: {
                /** @this {import("./page-views").WidgetView} @param {string} source */
                iconImage(source) {
                    const image = new Image(69, 69);
                    image.onload = () => {
                        this.renderedData = null;
                    };
                    image.src = source;
                    return image;
                },
                /** @this {import("./page-views").WidgetView} @param {number} value */
                withUnit(value, precision = 2, promoteLargeValue = false) {
                    const units = ["B/s", "KB/s", "MB/s", "GB/s", "TB/s"];
                    let unitIndex = 0;
                    while (Math.trunc(value / 1024) && unitIndex < units.length - 1) {
                        value /= 1024;
                        unitIndex++;
                    }
                    if (promoteLargeValue && value > 999 && unitIndex < units.length - 1) {
                        unitIndex++;
                        value /= 1024;
                    }
                    return { speed: unitIndex === 0 ? value : value.toFixed(precision), unit: units[unitIndex] };
                },
                /** @this {import("./page-views").WidgetView} */
                stopRequest() {
                    trafficFor(this).stop();
                },
                /** @this {import("./page-views").WidgetView} @param {string[][]} orders @param {boolean | undefined} transparent @param {string} foreground */
                trayRenderData(orders, transparent, foreground) {
                    /** @type {{trayColorTransparent: boolean | undefined, trayColorForeground: string, icon?: HTMLImageElement | null, speed?: import("./traffic-session").Traffic, mode?: string, isSystemProxyOn?: boolean, text?: string | string[]}} */
                    const data = { trayColorTransparent: transparent, trayColorForeground: foreground };
                    for (const item of orders[0]) {
                        if (item === "icon") data.icon = this.trayIconImg;
                        else if (item === "traffic") data.speed = this.speed;
                        else if (item === "status") {
                            data.mode = this.mode[0].toUpperCase();
                            data.isSystemProxyOn = this.isSystemProxyOn;
                        } else if (item === "text") data.text = this.finalText;
                    }
                    return data;
                },
                /** @this {import("./page-views").WidgetView} */
                setupRequest() {
                    trafficFor(this).open();
                },
                /** @this {import("./page-views").WidgetView} @param {import("./traffic-session").Traffic} speed */
                renderTrafficFrame(speed) {
                    const canvas = this.canvas;
                    const context = canvas?.getContext("2d");
                    if (!canvas || !context) return;

                    this.speed = speed;
                    const { trayOrders = [[], []], trayColorTransparent, trayColorForeground = "#fff" } = this.settings;
                    const renderData = this.trayRenderData(trayOrders, trayColorTransparent, trayColorForeground);
                    if (lodash.isEqual(this.renderedData, renderData)) return;
                    if (this.trayDisabled) {
                        electron.ipcRenderer.send(IPC_CHANNELS.SPEED_UPDATE, "", 60, "");
                    } else {
                        let offset = 0;
                        const upload = this.withUnit(this.speed.up, 0, true);
                        const download = this.withUnit(this.speed.down, 0, true);
                        const foreground = trayColorTransparent ? trayColorForeground : this.colors[1];
                        const drawIcon = () => {
                            if (!this.trayIconImg) return;
                            context.drawImage(this.trayIconImg, offset, 0, 69, 69);
                            offset += 69;
                        };
                        const drawTraffic = () => {
                            context.textAlign = "right";
                            context.fillStyle = foreground;
                            context.font = "26px sans-serif";
                            context.lineWidth = 2;
                            context.strokeStyle = foreground;
                            context.fillText(`${upload.speed} ${upload.unit}`, offset + 145, 30);
                            context.fillText(`${download.speed} ${download.unit}`, offset + 145, 58);
                            context.textAlign = "left";
                            context.beginPath();
                            context.moveTo(offset + 5, 31);
                            context.lineTo(offset + 12, 22);
                            context.lineTo(offset + 19, 31);
                            if (this.speed.up > this.speed.down) context.fill();
                            context.stroke();
                            context.beginPath();
                            context.moveTo(offset + 19, 38);
                            context.lineTo(offset + 12, 47);
                            context.lineTo(offset + 5, 38);
                            if (this.speed.up < this.speed.down) context.fill();
                            context.stroke();
                            offset += 150;
                        };
                        const drawStatus = () => {
                            context.font = "26px sans-serif";
                            context.fillStyle = foreground;
                            context.fillText(this.mode[0].toUpperCase(), offset + 5, 58);
                            if (this.isSystemProxyOn) context.fillText("S", offset + 5, 30);
                            offset += 30;
                        };
                        const drawText = () => {
                            context.fillStyle = foreground;
                            const left = offset + 10;
                            const text = this.finalText;
                            let width;
                            if (Array.isArray(text) && text.length >= 2) {
                                context.font = "26px sans-serif";
                                width = Math.max(
                                    context.measureText(text[0]).width,
                                    context.measureText(text[1]).width
                                );
                                context.fillText(text[0], left, 30);
                                context.fillText(text[1], left, 58);
                            } else {
                                context.font = "40px sans-serif";
                                width = context.measureText(String(text)).width;
                                context.fillText(String(text), left, 50);
                            }
                            offset += Math.trunc(width) + 20;
                        };
                        const drawers = { icon: drawIcon, traffic: drawTraffic, status: drawStatus, text: drawText };
                        trayOrders[0].forEach((/** @type {string} */ item) =>
                            drawers[/** @type {keyof typeof drawers} */ (item)]?.()
                        );
                        if (trayOrders[0].length === 0) drawIcon();
                        electron.ipcRenderer.send(
                            IPC_CHANNELS.SPEED_UPDATE,
                            canvas.toDataURL(),
                            this.trayDisabled ? 60 : offset,
                            trayColorTransparent ? "" : this.colors[0]
                        );
                        context.clearRect(0, 0, canvas.width, canvas.height);
                    }
                    this.renderedData = this.trayRenderData(trayOrders, trayColorTransparent, trayColorForeground);
                },
                /** @this {import("./page-views").WidgetView} */
                updateInterval() {
                    trafficFor(this).refreshScript();
                    return null;
                }
            },
            /** @this {import("./page-views").WidgetView} */
            mounted() {
                this.canvas = document.createElement("canvas");
                this.canvas.width = 10000;
                this.setupRequest();
                this.updateInterval();
            },
            /** @this {import("./page-views").WidgetView} */
            beforeUnmount() {
                this.stopRequest();
                if (this.intervalID) clearInterval(this.intervalID);
            }
        },
        renderClashTraffic,
        "4f5120b9"
    );

    const RunTimeView = defineComponent(
        {
            props: ["startTime"],
            /** @this {import("./page-views").WidgetView} */
            data() {
                return { runningTime: "00 : 00 : 00", intervalId: null };
            },
            methods: {
                /** @this {import("./page-views").WidgetView} */
                calcRunTime(format = "hh : mm : ss") {
                    const includesHours = format.includes("hh");
                    const includesMinutes = format.includes("mm");
                    const elapsed = Math.floor((Date.now() - this.startTime) / 1000);
                    const seconds = includesHours || includesMinutes ? elapsed % 60 : elapsed;
                    const minutes = includesHours ? Math.floor(elapsed / 60) % 60 : Math.floor(elapsed / 60);
                    const hours = Math.floor(elapsed / 3600);
                    /** @param {number} value */
                    const pad = (value) => (value < 10 ? `0${value}` : `${value}`);
                    return format.replace("hh", pad(hours)).replace("mm", pad(minutes)).replace("ss", pad(seconds));
                },
                /** @this {import("./page-views").WidgetView} */
                refreshTimeTicking() {
                    this.intervalId = scheduler.add(() => {
                        this.runningTime = this.calcRunTime(this.settings.runTimeFormat || "hh : mm : ss");
                    }, 1000);
                }
            },
            /** @this {import("./page-views").WidgetView} */
            mounted() {
                this.refreshTimeTicking();
            },
            /** @this {import("./page-views").WidgetView} */
            beforeUnmount() {
                if (this.intervalId !== null) scheduler.stop(this.intervalId);
            }
        },
        renderRunTime,
        "05e7144a"
    );

    return { ClashTrafficView, RunTimeView };
}

module.exports = { createTrafficComponents };
