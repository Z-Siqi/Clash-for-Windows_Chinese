// @ts-check
"use strict";

const { defineComponent: defineOptions } = require("vue");
const { MihomoRuntime, PROCESS_MODES, LIVE_FLAGS } = require("./mihomo-runtime");
const { render } = require("./mihomo-runtime-view.template.html");
const PAGE_SIZE = 40;

/** @typedef {import("./mihomo-runtime").LiveRule} LiveRule */
/** @typedef {Awaited<ReturnType<MihomoRuntime["load"]>>} Snapshot */

/** @param {Pick<import("./general-page-types").PageInputs,"defineComponent"|"getLanguage"> & {EscCapture:import("vue").Component,showMessageBox:import("./general-page-types").GeneralDependencies["utilities"]["showMessageBox"]}} inputs */
function createMihomoRuntimeView({ defineComponent, EscCapture, getLanguage, showMessageBox }) {
    /** @type {WeakMap<object,MihomoRuntime>} */
    const sessions = new WeakMap();
    /** @param {{api:import("./mihomo-runtime").RuntimeApi}} view */
    function runtimeFor(view) {
        let runtime = sessions.get(view);
        if (!runtime) {
            runtime = new MihomoRuntime(view.api);
            sessions.set(view, runtime);
        }
        return runtime;
    }
    return defineComponent(
        defineOptions({
            name: "MihomoRuntimeView",
            emits: ["close"],
            components: { EscCapture },
            props: {
                openStream: /** @type {import("vue").PropType<import("./mihomo-runtime").OpenStream>} */ (Function),
                api: {
                    type: /** @type {import("vue").PropType<import("./mihomo-runtime").RuntimeApi>} */ (Object),
                    required: true
                },
                profile: {
                    type: /** @type {import("vue").PropType<Record<string,unknown>>} */ (Object),
                    default: () => ({})
                }
            },
            data() {
                return {
                    pending: false,
                    message: "",
                    memory: /** @type {number|null} */ (null),
                    snapshot: /** @type {Snapshot|null} */ (null),
                    rules: /** @type {readonly LiveRule[]} */ ([]),
                    showRules: false,
                    query: "",
                    page: 0,
                    modes: PROCESS_MODES,
                    flags: LIVE_FLAGS
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                filtered() {
                    const needle = this.query.trim().toLowerCase();
                    return !needle
                        ? this.rules
                        : this.rules.filter((row) =>
                              [row.type, row.payload, row.proxy].some((field) => field.toLowerCase().includes(needle))
                          );
                },
                pages() {
                    return Math.max(1, Math.ceil(this.filtered.length / PAGE_SIZE));
                },
                rows() {
                    return this.filtered.slice(this.page * PAGE_SIZE, (this.page + 1) * PAGE_SIZE);
                }
            },
            watch: {
                query() {
                    this.page = 0;
                },
                pages() {
                    this.page = Math.min(this.pages - 1, this.page);
                }
            },
            methods: {
                /** @param {()=>Promise<string>} action */
                async perform(action) {
                    if (this.pending || runtimeFor(this).retired) return;
                    this.pending = true;
                    this.message = "";
                    try {
                        const result = await action();
                        if (!runtimeFor(this).retired) this.message = result;
                    } catch {
                        if (!runtimeFor(this).retired) this.message = this.labels.runtimeFailed();
                    } finally {
                        this.pending = false;
                    }
                },
                refresh() {
                    return this.perform(async () => {
                        if (this.showRules) {
                            this.rules = [];
                            this.rules = Object.freeze(await runtimeFor(this).rules());
                        } else {
                            this.snapshot = null;
                            this.snapshot = await runtimeFor(this).load(this.profile);
                            runtimeFor(this).watchMemory(this.openStream, (bytes) => {
                                this.memory = bytes;
                            });
                        }
                        return "";
                    });
                },
                changeTab() {
                    if (this.pending || !this.snapshot) return;
                    this.showRules = !this.showRules;
                    return this.refresh();
                },
                /** @param {string} key @param {unknown} value */
                patch(key, value) {
                    return this.perform(async () => {
                        if (key === "sniffing" && !this.snapshot?.snifferReady)
                            return this.labels.runtimeSnifferNeeded();
                        await runtimeFor(this).patch(key, value);
                        const current = await runtimeFor(this).load(this.profile);
                        this.snapshot = current;
                        return current.fields.some((field) => field.key === key && field.value === value)
                            ? this.labels.runtimeApplied()
                            : key === "sniffing"
                              ? this.labels.runtimeSnifferNeeded()
                              : this.labels.runtimeFailed();
                    });
                },
                /** @param {LiveRule} rule */
                toggle(rule) {
                    return this.perform(async () => {
                        const result = await runtimeFor(this).toggle(rule);
                        this.rules = Object.freeze(result.rules);
                        return result.matched ? this.labels.runtimeApplied() : this.labels.runtimeStale();
                    });
                },
                /** @param {"dns"|"fakeip"} cache */
                flush(cache) {
                    return this.perform(async () => {
                        await runtimeFor(this).flush(cache);
                        return cache === "dns" ? this.labels.dnsCacheCleared() : this.labels.fakeIPCacheCleared();
                    });
                },
                updateGeo() {
                    return this.perform(async () => {
                        const previous = this.snapshot;
                        if (!previous) return "";
                        const choice = await showMessageBox({
                            type: "question",
                            message: this.labels.runtimeGeoConfirm(),
                            buttons: [this.labels.update(), this.labels.cancel()],
                            defaultId: 1,
                            cancelId: 1
                        });
                        if (choice.response !== 0 || runtimeFor(this).retired) return "";
                        if (!(await runtimeFor(this).updateGeo(previous))) {
                            this.snapshot = await runtimeFor(this).load(this.profile);
                            return this.labels.runtimeStale();
                        }
                        return this.labels.runtimeGeoDone();
                    });
                },
                /** @param {unknown} value */
                display(value) {
                    return typeof value === "boolean"
                        ? value
                            ? this.labels.networkEnabled()
                            : this.labels.networkDisabled()
                        : String(value ?? "—");
                },
                close() {
                    runtimeFor(this).retire();
                    this.$emit("close");
                }
            },
            mounted() {
                void this.refresh();
            },
            deactivated() {
                this.close();
            },
            beforeUnmount() {
                runtimeFor(this).retire();
            }
        }),
        render,
        "91e5a802"
    );
}

module.exports = { createMihomoRuntimeView };
