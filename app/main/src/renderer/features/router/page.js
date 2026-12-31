// @ts-check
"use strict";

const { h, toDisplayString, renderList, resolveComponent, withDirectives, vModelText } = require("vue");

const { RouterSession } = require("./router-session");
const { dialogBindings } = require("../../core/ui/dialog-focus");
const { dnsHijackAddresses } = require("../../core/network/dns-hijack");
const {
    clientPolicyIdentity,
    savedIdentities,
    savedIdentityTokens,
    broadcastAddress
} = require("../../../shared/features/router/dhcp-policy");

/** @typedef {import("../../core/ui/component-contract").DefineComponent} DefineComponent */
/** @typedef {ReturnType<typeof import("../../../shared/core/i18n/language").createTranslator>} Labels */
/**
 * @typedef {{
 *     defineComponent: DefineComponent;
 *     Vuex: typeof import("vuex");
 *     getLanguage: () => Labels;
 *     cache: { get: (key: string) => unknown; put: (key: string, value: unknown) => void };
 *     keys: { DHCP_MAC_ALIAS: string };
 *     dhcpService: import("./router-session").DhcpService;
 *     getNetworkInterfaces: () => Promise<{ name: string; address: string }[]>;
 * }} RouterDependencies
 */
/** @param {RouterDependencies} dependencies */
function createRouterPage({ defineComponent, Vuex, getLanguage, cache, keys, dhcpService, getNetworkInterfaces }) {
    /** @type {WeakMap<import("./router-session").RouterView, RouterSession>} */
    const sessions = new WeakMap();
    /** @param {import("./router-session").RouterView} view */
    const session = (view) => {
        if (!sessions.has(view)) sessions.set(view, new RouterSession(view, { dhcpService, getLanguage }));
        return /** @type {RouterSession} */ (sessions.get(view));
    };
    const ConfigView = defineComponent(
        {
            emits: ["confirm", "close"],
            name: "RouterConfigView",
            data() {
                return {
                    interfaces: /** @type {{name:string,address:string}[]} */ ([]),
                    selectedName: "",
                    localAddress: "",
                    rangeFrom: "",
                    rangeTo: "",
                    netmask: "255.255.255.0",
                    defaultRouter: "",
                    primaryDns: "8.8.8.8",
                    secondlyDns: "1.1.1.1",
                    broadAddress: ""
                };
            },
            computed: {
                selectedInterface() {
                    return this.interfaces.find(
                        (/** @type {{name:string,address:string}} */ item) => item.name === this.selectedName
                    );
                }
            },
            watch: {
                selectedInterface(value) {
                    if (!value) return;
                    this.localAddress = value.address;
                    this.computeFromLocalAddress(value.address);
                }
            },
            methods: {
                /** @param {string} address */
                computeFromLocalAddress(address) {
                    const segments = address.split(".");
                    if (segments.length !== 4) return;
                    this.rangeFrom = [...segments.slice(0, 3), "100"].join(".");
                    this.rangeTo = [...segments.slice(0, 3), "200"].join(".");
                    this.defaultRouter = [...segments.slice(0, 3), "1"].join(".");
                    this.broadAddress = broadcastAddress(address, this.netmask);
                },
                async handleInterfaceSelect() {
                    const items = this.interfaces.map((/** @type {{name:string,address:string}} */ item) => item.name);
                    const [selection] = await this.$select({
                        title: getLanguage().selectInterface(),
                        message: "",
                        items
                    });
                    this.selectedName = items[selection];
                },
                handleContinueClick() {
                    this.broadAddress = broadcastAddress(this.localAddress, this.netmask);
                    this.$emit("confirm", {
                        localAddress: this.localAddress,
                        rangeFrom: this.rangeFrom,
                        rangeTo: this.rangeTo,
                        netmask: this.netmask,
                        defaultRouter: this.defaultRouter,
                        primaryDns: this.primaryDns,
                        secondlyDns: this.secondlyDns,
                        broadAddress: this.broadAddress
                    });
                }
            },
            async mounted() {
                this.interfaces = (await getNetworkInterfaces()) || [];
                if (this.interfaces.length > 0) this.selectedName = this.interfaces[0].name;
            }
        },
        function renderConfigView() {
            const viewModel = this;
            const labels = getLanguage();
            const modelInput = (
                /** @type {"localAddress"|"rangeFrom"|"rangeTo"|"netmask"|"defaultRouter"|"primaryDns"|"secondlyDns"} */ propertyName
            ) =>
                withDirectives(
                    h("input", {
                        type: "text",
                        "onUpdate:modelValue": (/** @type {string} */ value) => {
                            viewModel[propertyName] = value;
                        }
                    }),
                    [[vModelText, viewModel[propertyName]]]
                );
            return h(
                "div",
                {
                    ...dialogBindings(() => viewModel.$emit("close")),
                    role: "dialog",
                    "aria-modal": "true",
                    class: "no-esc main-router-config-view bg-[color:var(--mask-c)]",
                    onClick: () => viewModel.$emit("close")
                },
                [
                    h(
                        "div",
                        {
                            class: "content bg-[color:var(--bgc)] text-[color:var(--fgc)]",
                            onClick: (event) => event.stopPropagation()
                        },
                        [
                            h("div", { class: "title" }, [labels.profiles()]),
                            " ",
                            h("div", { class: "sec" }, [
                                h("span", [labels.interfaceName()]),
                                " ",
                                h("input", {
                                    class: "clickable",
                                    readonly: "",
                                    value: viewModel.selectedName,
                                    role: "button",
                                    onClick: viewModel.handleInterfaceSelect
                                })
                            ]),
                            " ",
                            h("div", { class: "sec" }, [
                                h("span", [labels.localIpAddress()]),
                                " ",
                                modelInput("localAddress")
                            ]),
                            " ",
                            h("div", { class: "sec" }, [
                                h("span", [labels.dhcpIPRange()]),
                                " ",
                                h("div", { class: "flex" }, [
                                    h("div", [h("span", [labels.rangeFrom()]), " ", modelInput("rangeFrom")]),
                                    " ",
                                    h("div", [h("span", [labels.rangeTo()]), " ", modelInput("rangeTo")])
                                ])
                            ]),
                            " ",
                            h("div", { class: "sec" }, [h("span", [labels.subnetMask()]), " ", modelInput("netmask")]),
                            " ",
                            h("div", { class: "sec" }, [
                                h("span", [labels.defaultGateway()]),
                                " ",
                                modelInput("defaultRouter")
                            ]),
                            " ",
                            h("div", { class: "sec" }, [
                                h("span", [labels.serversDNS()]),
                                " ",
                                h("div", { class: "flex" }, [
                                    h("div", [h("span", [labels.primaryDNS()]), " ", modelInput("primaryDns")]),
                                    " ",
                                    h("div", [h("span", [labels.alternativeDNS()]), " ", modelInput("secondlyDns")])
                                ])
                            ]),
                            " ",
                            h(
                                "div",
                                {
                                    class: "btn clickable",
                                    role: "button",
                                    tabindex: 0,
                                    onClick: viewModel.handleContinueClick
                                },
                                [labels.continueAction()]
                            )
                        ]
                    )
                ]
            );
        },
        "0ffa25f2"
    );

    const RouterPage = defineComponent(
        {
            name: "RouterView",
            components: { ConfigView },
            data() {
                return {
                    server: null,
                    clients: [],
                    boundState: {},
                    isShowConfigView: false,
                    starting: false,
                    clientAlias: /** @type {Record<string,string>} */ (cache.get(keys.DHCP_MAC_ALIAS) || {})
                };
            },
            computed: {
                routerHijackMacAddresses() {
                    return this.$store.state.app.routerHijackMacAddresses;
                },
                routerHijackIdentityTokens() {
                    return this.$store.state.app.routerHijackIdentityTokens;
                },
                currentProfilePayload() {
                    return this.$store.state.app.currentProfilePayload;
                },
                serverRunning() {
                    return this.server !== null;
                },
                buttonText() {
                    return this.serverRunning ? getLanguage().pause() : getLanguage().start();
                }
            },
            watch: {
                routerHijackMacAddresses() {
                    this.updateDhcpPolicy();
                },
                routerHijackIdentityTokens() {
                    this.updateDhcpPolicy();
                },
                currentProfilePayload() {
                    this.updateDhcpPolicy();
                }
            },
            methods: {
                ...Vuex.mapMutations({ setRouterHijackMacAddresses: "SET_ROUTER_HIJACK_MAC_ADDRESSES" }),
                ...Vuex.mapMutations({ setRouterHijackIdentityTokens: "SET_ROUTER_HIJACK_IDENTITY_TOKENS" }),
                /** @param {import("./router-session").Client} client */
                isClientHijacked(client) {
                    const identity = clientPolicyIdentity(client);
                    return (
                        !!identity &&
                        (identity.kind === "raw"
                            ? savedIdentities(this.routerHijackMacAddresses)
                            : savedIdentityTokens(this.routerHijackIdentityTokens)
                        ).includes(identity.value)
                    );
                },
                /** @param {import("./router-session").Client} client */
                needsIdentityReselect(client) {
                    return (
                        clientPolicyIdentity(client)?.kind === "sha256" &&
                        !this.isClientHijacked(client) &&
                        savedIdentities(this.routerHijackMacAddresses).includes(client.options?.[61])
                    );
                },
                canAddIdentity() {
                    const count =
                        new Set(savedIdentities(this.routerHijackMacAddresses)).size +
                        new Set(savedIdentityTokens(this.routerHijackIdentityTokens)).size;
                    if (count < 2048) return true;
                    this.$alert({ title: "DHCP", content: getLanguage().dhcpPolicyLimit() });
                    return false;
                },
                /** @param {import("./router-session").Client} client */
                handleClientHijack(client) {
                    const identity = clientPolicyIdentity(client);
                    if (!identity) return;
                    if (identity.kind === "raw") return this.handleMacToHijack(identity.value);
                    const tokens = savedIdentityTokens(this.routerHijackIdentityTokens);
                    if (!tokens.includes(identity.value) && !this.canAddIdentity()) return false;
                    this.setRouterHijackIdentityTokens({
                        tokens: tokens.includes(identity.value)
                            ? tokens.filter((value) => value !== identity.value)
                            : [...tokens, identity.value]
                    });
                },
                /** @param {import("./router-session").Client} client */
                clientName(client) {
                    return this.clientAlias[client.chaddr] || client.options[12] || "Unknown";
                },
                /** @param {Event} event @param {string} address */
                handleClientRename(event, address) {
                    this.clientAlias = {
                        ...this.clientAlias,
                        [address]: event.target instanceof HTMLInputElement ? event.target.value : ""
                    };
                    cache.put(keys.DHCP_MAC_ALIAS, this.clientAlias);
                },
                /** @param {string} address */
                handleGotoConnections(address) {
                    const target = this.addressFromBound(address);
                    if (target)
                        this.$router
                            .replace({
                                path: "/home/connection",
                                query: { searchText: target }
                            })
                            .catch(() => {
                                /* Duplicate navigation leaves the current connection filter intact. */
                            });
                },
                handleStartDHCPServer() {
                    return session(this).toggle();
                },
                dhcpPolicy() {
                    const hijackDns = dnsHijackAddresses(this.currentProfilePayload?.tun?.["dns-hijack"], true).slice(
                        0,
                        2
                    );
                    return {
                        hijackAddresses: savedIdentities(this.routerHijackMacAddresses),
                        hijackIdentityTokens: savedIdentityTokens(this.routerHijackIdentityTokens),
                        hijackDns
                    };
                },
                updateDhcpPolicy() {
                    return session(this).updatePolicy();
                },
                /** @param {Record<string,unknown>} config */
                handleConfigConfirm(config) {
                    return session(this).start(config);
                },
                /** @param {string} address */
                handleMacToHijack(address) {
                    if (typeof address !== "string" || !address) return;
                    const addresses = savedIdentities(this.routerHijackMacAddresses);
                    if (!addresses.includes(address) && !this.canAddIdentity()) return false;
                    this.setRouterHijackMacAddresses({
                        addresses: addresses.includes(address)
                            ? addresses.filter((value) => value !== address)
                            : [...addresses, address]
                    });
                },
                /** @param {string} address */
                addressFromBound(address) {
                    return this.boundState[address]?.address || "";
                }
            }
        },
        function renderRouterPage() {
            const viewModel = this;
            const labels = getLanguage();
            return h("div", { class: "main-router-view" }, [
                h("div", { class: "header" }, [
                    h("div", [labels.dhcpServer()]),
                    " ",
                    h(
                        "div",
                        {
                            class: ["btn", [viewModel.serverRunning ? "btn-stop" : "btn-start"]],
                            role: "button",
                            tabindex: 0,
                            onClick: viewModel.handleStartDHCPServer
                        },
                        [`\n      ${toDisplayString(viewModel.buttonText)}\n    `]
                    )
                ]),
                " ",
                h(
                    "div",
                    { class: "list" },
                    renderList(viewModel.clients, (client) =>
                        h(
                            "div",
                            {
                                key: client.chaddr,
                                class: "item",
                                title: client.chaddr
                            },
                            [
                                h("div", { class: "left" }, [
                                    h("div", { class: "name clickable" }, [
                                        h("input", {
                                            type: "text",
                                            value: viewModel.clientName(client),
                                            onChange: (event) => viewModel.handleClientRename(event, client.chaddr)
                                        })
                                    ]),
                                    " ",
                                    h("div", { class: "ip" }, [
                                        toDisplayString(viewModel.addressFromBound(client.chaddr) || "--")
                                    ])
                                ]),
                                " ",
                                h("div", { class: "right" }, [
                                    viewModel.isClientHijacked(client)
                                        ? h(
                                              "div",
                                              {
                                                  class: "btn",
                                                  role: "button",
                                                  tabindex: 0,
                                                  onClick: () => viewModel.handleGotoConnections(client.chaddr)
                                              },
                                              ["\n         连接\n        "]
                                          )
                                        : null,
                                    " ",
                                    h(
                                        "div",
                                        {
                                            class: "btn hijack-button",
                                            role: "button",
                                            tabindex: 0,
                                            onClick: () => viewModel.handleClientHijack(client)
                                        },
                                        [
                                            `\n          ${toDisplayString(
                                                viewModel.isClientHijacked(client)
                                                    ? "Clash TUN"
                                                    : labels.defaultGateway()
                                            )}\n        `
                                        ]
                                    ),
                                    viewModel.needsIdentityReselect(client)
                                        ? h("div", { class: "text-sm opacity-70" }, [labels.dhcpIdentityReselect()])
                                        : null
                                ])
                            ]
                        )
                    )
                ),
                " ",
                viewModel.isShowConfigView
                    ? h(resolveComponent("config-view"), {
                          onClose: () => {
                              viewModel.isShowConfigView = false;
                          },
                          onConfirm: viewModel.handleConfigConfirm
                      })
                    : null
            ]);
        },
        "74ff0369"
    );

    return RouterPage;
}

module.exports = { createRouterPage };
