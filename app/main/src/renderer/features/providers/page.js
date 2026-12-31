// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

/** @typedef {import("vue").Component} Component */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { useRouteScroll } = require("../../core/ui/use-route-scroll");

const { h, toDisplayString, resolveComponent, renderList } = require("vue");
const { ProviderSession, canHealthCheck } = require("./provider-session");

/**
 * @param {PageBase & {
 *     Vuex: typeof import("vuex");
 *     moment: typeof import("../../core/i18n/moment");
 *     connectedStatus: symbol;
 *     path?: import("./provider-session").ProviderPath;
 *     providerFiles: ConstructorParameters<
 *         typeof import("./provider-session").ProviderSession
 *     >[1]["providerFiles"];
 *     onProxyProviderUpdated?: () => void;
 *     Hint: Component;
 *     AbortController?: typeof globalThis.AbortController;
 * }} dependencies
 */
function createProvidersPage({
    defineComponent,
    Vuex,
    getLanguage,
    moment,
    connectedStatus,
    path,
    providerFiles,
    onProxyProviderUpdated = () => {
        /* Consumers may omit post-update notifications. */
    },
    Hint,
    AbortController = globalThis.AbortController
}) {
    /** @type {WeakMap<import("./provider-session").ProviderView, ProviderSession>} */
    const sessions = new WeakMap();
    /** @param {import("./provider-session").ProviderView} view */
    const session = (view) => {
        if (!sessions.has(view))
            sessions.set(view, new ProviderSession(view, { path, onProxyProviderUpdated, getLanguage, providerFiles }));
        const owner = sessions.get(view);
        if (!owner) throw new Error("Provider session was not initialized");
        return owner;
    };
    const Button = defineComponent(
        vueComponent({
            emits: ["click"],
            props: { text: String, size: String, isLoading: Boolean },
            methods: {
                handleClick() {
                    if (!this.isLoading) this.$emit("click");
                }
            }
        }),
        /** @this {{size?:string,text?:string,isLoading?:boolean,handleClick:()=>void}} */ function renderButton() {
            const viewModel = this;
            const loadingBox = (/** @type {string} */ delayClass) =>
                h("div", {
                    class: ["box", delayClass, viewModel.size === "large" ? "large" : "small"]
                });
            return h(
                "div",
                {
                    class: "main-button-view",
                    role: "button",
                    tabindex: viewModel.isLoading ? -1 : 0,
                    "aria-disabled": String(!!viewModel.isLoading),
                    onClick: viewModel.handleClick
                },
                [
                    viewModel.isLoading
                        ? h("div", { class: "line" }, [
                              loadingBox("animation-delay1"),
                              " ",
                              loadingBox("animation-delay2"),
                              " ",
                              loadingBox("animation-delay3"),
                              " ",
                              loadingBox("animation-delay4"),
                              " ",
                              loadingBox("animation-delay5")
                          ])
                        : h("div", [toDisplayString(viewModel.text)])
                ]
            );
        },
        "f3b3ccf8"
    );

    const providerOptions = vueComponent({
        components: { Button, Hint },
        setup: useRouteScroll,
        data() {
            return {
                providers: /** @type {import("./provider-session").Provider[]} */ ([]),
                ruleProviders: /** @type {import("./provider-session").Provider[]} */ ([]),
                updateAbortCtl: new AbortController(),
                healthCheckAbortCtl: new AbortController(),
                errorProviderIndexes: /** @type {number[]} */ ([])
            };
        },
        watch: {
            clashStatus(value) {
                if (value === connectedStatus) this.fetchData();
            },
            profileRefreshTimes() {
                this.fetchData();
            },
            allProviders(/** @type {import("./provider-session").Provider[]} */ value) {
                this.errorProviderIndexes = value.reduce((result, provider, index) => {
                    if (provider.message !== "") result.push(index);
                    return result;
                }, /** @type {number[]} */ ([]));
            }
        },
        computed: {
            clashStatus() {
                return this.$store.state.app.clashStatus;
            },
            profileRefreshTimes() {
                return this.$store.state.app.profileRefreshTimes;
            },
            currentProfilePayload() {
                return this.$store.state.app.currentProfilePayload;
            },
            updatingProvidersCount() {
                return (
                    this.providers.filter((provider) => provider.isUpdating).length +
                    this.ruleProviders.filter((provider) => provider.isUpdating).length
                );
            },
            failedProvidersCount() {
                return this.allProviders.filter((provider) => provider.message !== "").length;
            },
            checkingProvidersCount() {
                return this.providers.filter((provider) => provider.isChecking).length;
            },
            allProviders() {
                return [...this.providers, ...this.ruleProviders];
            }
        },
        methods: {
            fromNowString(/** @type {string|number|undefined} */ value) {
                return moment(value).locale(getLanguage().locale()).fromNow();
            },
            handleLocateFailedProvider() {
                if (this.errorProviderIndexes.length === 0 || this.updatingProvidersCount !== 0) return;
                const index = this.errorProviderIndexes[0];
                /** @type {HTMLElement|undefined} */ (this.$refs[`provider-${index}`])?.scrollIntoView();
                this.errorProviderIndexes = [...this.errorProviderIndexes.slice(1), index];
            },
            handleAllProvidersUpdate() {
                if (this.updatingProvidersCount > 0) {
                    this.updateAbortCtl.abort();
                    this.updateAbortCtl = new AbortController();
                    return;
                }
                return Promise.all([
                    session(this).updateMany("providers", Object.keys(this.providers)),
                    session(this).updateMany("ruleProviders", Object.keys(this.ruleProviders))
                ]);
            },
            handleAllProvidersHealthCheck() {
                if (this.checkingProvidersCount > 0) {
                    this.healthCheckAbortCtl.abort();
                    this.healthCheckAbortCtl = new AbortController();
                    return;
                }
                for (const index in this.providers) this.handleHealthCheck(index);
            },

            handleHealthCheck(/** @type {string|number} */ index) {
                return session(this).healthCheck(index);
            },
            handleProviderUpdate(/** @type {string|number} */ index) {
                return session(this).update("providers", index);
            },
            handleRuleProviderUpdate(/** @type {string|number} */ index) {
                return session(this).update("ruleProviders", index);
            },
            handleEditProviderFile(
                /** @type {import("../../core/native/provider-file-client").ProviderKind} */ type,
                /** @type {import("./provider-session").Provider} */ provider
            ) {
                return session(this).edit(type, provider);
            },
            fetchSingleData(/** @type {string} */ type, /** @type {string} */ name) {
                return session(this).fetchSingle(type, name);
            },
            fetchData() {
                return session(this).fetch();
            }
        },
        beforeRouteEnter(_to, _from, next) {
            next((instance) => {
                const vm = /** @type {InstanceType<typeof providerOptions>} */ (/** @type {unknown} */ (instance));
                vm.fetchData();
                vm.updateAbortCtl = new AbortController();
                vm.healthCheckAbortCtl = new AbortController();
            });
        },
        beforeRouteLeave(_to, _from, next) {
            session(this).retire();
            this.updateAbortCtl.abort();
            this.healthCheckAbortCtl.abort();
            next();
        }
    });
    const ProvidersPage = defineComponent(
        providerOptions,
        /** @this {InstanceType<typeof providerOptions>} */
        function renderProvidersPage() {
            const viewModel = this;
            const labels = getLanguage();
            const pluralSuffix = (/** @type {number} */ count) => (count === 1 ? "" : "s");
            /** @param {import("./provider-session").Provider} provider */
            const sourceInfo = (provider) =>
                provider.vehicleType === "Inline"
                    ? labels.inlineProviderHint()
                    : `${provider.vehicleType} · ${viewModel.fromNowString(provider.updatedAt)}`;
            const renderIconButton = (
                /** @type {{hint:string,icon:string,onClick:()=>unknown,rotating?:boolean}} */ {
                    hint,
                    icon,
                    onClick,
                    rotating = false
                }
            ) =>
                h(
                    resolveComponent("Hint"),
                    {
                        class: "icon-btn",
                        hint,
                        onClick: onClick
                    },
                    {
                        default: () => [
                            h(
                                "span",
                                {
                                    class: ["icon", { rotating }]
                                },
                                [icon]
                            )
                        ]
                    }
                );
            const owner = session(viewModel);
            const binaryPaths = owner.binaryPaths();
            /** @param {import("./provider-session").ProviderKind} kind @param {import("./provider-session").Provider} provider */
            const renderFileAction = (kind, provider) => {
                if (provider.vehicleType === "Inline") return null;
                return owner.isBinaryFile(kind, provider, binaryPaths)
                    ? renderIconButton({
                          hint: `MRS · ${labels.showInFolder()}`,
                          icon: "folder_open",
                          onClick: () => owner.reveal(kind, provider)
                      })
                    : renderIconButton({
                          hint: labels.edit(),
                          icon: "code",
                          onClick: () => viewModel.handleEditProviderFile(kind, provider)
                      });
            };
            const renderProxyProvider = (
                /** @type {import("./provider-session").Provider} */ provider,
                /** @type {number} */ index
            ) =>
                h(
                    "div",
                    {
                        key: provider.name,
                        ref: `provider-${index}`,
                        class: "provider-item"
                    },
                    [
                        h("div", { class: "provider-item-main" }, [
                            h("div", [
                                h("div", { class: "name-type" }, [
                                    h("div", { class: "name" }, [toDisplayString(provider.name)])
                                ]),
                                " ",
                                h("div", { class: "update-hint" }, [
                                    h("div", { class: "type" }, [
                                        `${sourceInfo(provider)} (${provider.proxies?.length || 0} ${labels.proxies()})`
                                    ])
                                ]),
                                " ",
                                h("div", { class: "error-hint" }, [toDisplayString(provider.message)])
                            ]),
                            " ",
                            h("div", { class: "empty" }),
                            " ",
                            canHealthCheck(provider) &&
                                renderIconButton({
                                    hint: labels.providerHealthCheck(),
                                    icon: "network_check",
                                    onClick: () => viewModel.handleHealthCheck(index)
                                }),
                            " ",
                            renderFileAction("proxy", provider),
                            " ",
                            provider.vehicleType !== "Inline"
                                ? renderIconButton({
                                      hint: labels.updateProvider(),
                                      icon: "refresh",
                                      onClick: () => viewModel.handleProviderUpdate(index),
                                      rotating: provider.isUpdating
                                  })
                                : null
                        ])
                    ]
                );
            const renderRuleProvider = (
                /** @type {import("./provider-session").Provider} */ provider,
                /** @type {number} */ index
            ) =>
                h(
                    "div",
                    {
                        key: provider.name,
                        ref: `provider-${index + viewModel.providers.length}`,
                        class: "provider-item"
                    },
                    [
                        h("div", { class: "provider-item-main" }, [
                            h("div", [
                                h("div", { class: "name-type" }, [
                                    h("div", { class: "name" }, [
                                        `\n                    ${toDisplayString(provider.name)}\n                  `
                                    ])
                                ]),
                                " ",
                                h("div", { class: "update-hint" }, [
                                    h("div", { class: "type" }, [
                                        `${sourceInfo(provider)} ${provider.behavior || ""} ${owner.isBinaryFile("rule", provider, binaryPaths) ? "MRS" : ""} (${provider.ruleCount ?? 0})`
                                    ])
                                ]),
                                " ",
                                h("div", { class: "error-hint" }, [toDisplayString(provider.message)])
                            ]),
                            " ",
                            h("div", { class: "empty" }),
                            " ",
                            renderFileAction("rule", provider),
                            " ",
                            provider.vehicleType !== "Inline" &&
                                renderIconButton({
                                    hint: labels.updateProvider(),
                                    icon: "refresh",
                                    onClick: () => viewModel.handleRuleProviderUpdate(index),
                                    rotating: provider.isUpdating
                                })
                        ])
                    ]
                );

            return h("div", { class: "main-provider-view" }, [
                h("div", { class: ["card"] }, [
                    h("div", { class: "header" }, [
                        h("div", { class: "buttons" }, [
                            viewModel.allProviders.some((item) => item.vehicleType !== "Inline") &&
                                h(resolveComponent("Button"), {
                                    class: "btn",
                                    style: { backgroundColor: viewModel.updatingProvidersCount > 0 ? "#FF5F57" : "" },
                                    text:
                                        viewModel.updatingProvidersCount > 0
                                            ? `Cancel ${viewModel.updatingProvidersCount} Update${pluralSuffix(viewModel.updatingProvidersCount)}`
                                            : labels.updateAll(),
                                    isLoading: false,
                                    onClick: viewModel.handleAllProvidersUpdate
                                }),
                            " ",
                            viewModel.providers.some(canHealthCheck)
                                ? h(resolveComponent("Button"), {
                                      class: "btn",
                                      style: { backgroundColor: viewModel.checkingProvidersCount > 0 ? "#FF5F57" : "" },
                                      text:
                                          viewModel.checkingProvidersCount > 0
                                              ? `Cancel ${viewModel.checkingProvidersCount} Check${pluralSuffix(viewModel.checkingProvidersCount)}`
                                              : labels.healthCheckAll(),
                                      isLoading: false,
                                      onClick: viewModel.handleAllProvidersHealthCheck
                                  })
                                : null
                        ])
                    ]),
                    " ",
                    h(
                        "div",
                        {
                            ref: "mixin-scroll-content",
                            class: "content"
                        },
                        [
                            viewModel.providers.length > 0
                                ? [
                                      h("div", { class: "title" }, [labels.proxyProviders()]),
                                      " ",
                                      h("div", { class: "items" }, renderList(viewModel.providers, renderProxyProvider))
                                  ]
                                : null,
                            " ",
                            viewModel.ruleProviders.length > 0
                                ? [
                                      h("div", { class: "title" }, [labels.ruleProviders()]),
                                      " ",
                                      h(
                                          "div",
                                          { class: "items" },
                                          renderList(viewModel.ruleProviders, renderRuleProvider)
                                      )
                                  ]
                                : null
                        ]
                    ),
                    " ",
                    viewModel.failedProvidersCount > 0
                        ? h(
                              "div",
                              {
                                  class: "fixed top-8 bg-opacity-80 right-2 bg-black px-3 py-1 text-white flex items-center gap-2 rounded text-sm clickable",
                                  role: "button",
                                  tabindex: 0,
                                  onClick: viewModel.handleLocateFailedProvider
                              },
                              [
                                  h("span", { class: "icon text-sm text-red-500" }, ["error"]),
                                  `\n      ${toDisplayString(viewModel.failedProvidersCount)} error${toDisplayString(pluralSuffix(viewModel.failedProvidersCount))}\n    `
                              ]
                          )
                        : null
                ])
            ]);
        },
        "3e34584d"
    );

    return ProvidersPage;
}

module.exports = { createProvidersPage };
