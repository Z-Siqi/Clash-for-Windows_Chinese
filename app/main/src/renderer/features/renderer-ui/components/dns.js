// @ts-check
"use strict";

const { markRaw, h, renderList, toDisplayString, resolveComponent, withDirectives, vModelText } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");
const { DnsSearchSession } = require("../dns-search-session");

/** @param {import("../dns-search-session").DnsRecord[]} records @param {Record<number,string>} recordTypes */
function flattenDnsRecords(records, recordTypes) {
    return records.flatMap((record) => [record.name, record.TTL, recordTypes[record.type], record.data]);
}

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"Vuex"|"escCaptureComponent"|"getLanguage">} dependencies */
function createDns({ Vuex, escCaptureComponent, getLanguage }) {
    const options = defineOptions({
        setup: useDialogRequest,
        components: { EscCapture: escCaptureComponent },
        name: "DNSView",

        data() {
            return {
                dnsSearchSession: markRaw(new DnsSearchSession()),
                data: [],
                isShow: false,
                searchHost: "",
                searchType: "A",
                error: "",
                flags: /** @type {string[]} */ ([]),
                status: "",
                answers: /** @type {import("../dns-search-session").DnsRecord[]} */ ([]),
                authorities: /** @type {import("../dns-search-session").DnsRecord[]} */ ([]),
                additionals: /** @type {import("../dns-search-session").DnsRecord[]} */ ([]),
                questions: /** @type {import("../dns-search-session").DnsQuestion[]} */ ([]),
                server: "",
                rttypes: /** @type {Record<number,string>} */ ({
                    1: "A",
                    28: "AAAA",
                    5: "CNAME",
                    15: "MX",
                    2: "NS",
                    12: "PTR",
                    6: "SOA",
                    33: "SRV",
                    16: "TXT"
                })
            };
        },
        watch: {},
        computed: {
            ...Vuex.mapGetters(["theme", "clashAxiosClient"]),
            questionMixed() {
                return this.questions.flatMap((question) => [question.Name, this.rttypes[question.Qtype]]);
            },
            answerMixed() {
                return flattenDnsRecords(this.answers, this.rttypes);
            },
            authorityMixed() {
                return flattenDnsRecords(this.authorities, this.rttypes);
            },
            additionalMixed() {
                return flattenDnsRecords(this.additionals, this.rttypes);
            }
        },
        methods: {
            show() {
                this.dnsSearchSession.reset();
                this.isShow = true;
                this.$nextTick(() => /** @type {HTMLInputElement|undefined} */ (this.$refs["search-input"])?.focus());
                return this.beginDialog();
            },
            /** @param {import("../dns-search-session").DnsResponse} response */
            parseDoHData(response) {
                return this.dnsSearchSession.apply(this, response);
            },
            clearResults() {
                return this.dnsSearchSession.clear(this);
            },
            handleSearch() {
                return this.dnsSearchSession.search(this, () => getLanguage().pleaseInputDomain());
            },
            handleKeyDown() {
                /* DNS queries are explicitly submitted; typing alone starts no request. */
            },
            handleCancel() {
                this.dnsSearchSession.reset();
                this.isShow = false;
                this.reject();
            }
        },
        beforeUnmount() {
            this.dnsSearchSession.reset();
        }
    });

    return defineComponent(
        options,
        function renderDns() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            /** @param {string} title @param {(string|number)[]} records */
            const renderRecordGrid = (title, records) =>
                records.length > 0
                    ? h("div", { class: "p" }, [
                          h("span", [title]),
                          " ",
                          h(
                              "div",
                              {
                                  class: "text-sm c grid grid-cols-4 gap-x-4",
                                  style: { "grid-template-columns": "repeat(4, auto)" }
                              },
                              renderList(records, (value, index) =>
                                  h(
                                      "div",
                                      {
                                          key: index,
                                          class: "whitespace-pre-wrap break-all"
                                      },
                                      [h("div", [toDisplayString(value)])]
                                  )
                              )
                          )
                      ])
                    : null;

            return h(
                resolveComponent("EscCapture"),
                {
                    class: ["main-dns-view bg-[color:var(--mask-c)]", [`theme-${viewModel.theme}`]],
                    onEsc: viewModel.handleCancel,
                    onKeydown: viewModel.handleKeyDown,
                    onMousedown: viewModel.handleCancel
                },
                {
                    default: () => [
                        h(
                            "div",
                            {
                                class: "card-main bg-[color:var(--bgc)] text-[color:var(--fgc)]",
                                onMousedown: (event) => event.stopPropagation()
                            },
                            [
                                h("div", { class: "card-content p-4" }, [
                                    h("div", { class: "px-2 text-lg" }, [labels.queryDNS()]),
                                    " ",
                                    h("div", { class: "px-2 py-2 flex items-center gap-2" }, [
                                        withDirectives(
                                            h("input", {
                                                ref: "search-input",
                                                class: "p-2 py-1 outline-none flex-grow",
                                                placeholder: labels.host(),
                                                onChange: viewModel.handleSearch,
                                                "onUpdate:modelValue": /** @param {string} value */ (value) => {
                                                    viewModel.searchHost = value;
                                                }
                                            }),
                                            [[vModelText, viewModel.searchHost]]
                                        ),
                                        " ",
                                        withDirectives(
                                            h("input", {
                                                class: "p-2 py-1 w-[80px] outline-none",
                                                placeholder: labels.type(),
                                                onChange: viewModel.handleSearch,
                                                "onUpdate:modelValue": /** @param {string} value */ (value) => {
                                                    viewModel.searchType = value;
                                                }
                                            }),
                                            [[vModelText, viewModel.searchType]]
                                        ),
                                        " ",
                                        h(
                                            "button",
                                            {
                                                class: "bg-[color:#14A53A] rounded-full text-sm px-4 py-1 text-white",
                                                onClick: viewModel.handleSearch
                                            },
                                            [`\n          ${labels.lookup()}\n        `]
                                        )
                                    ]),
                                    " ",
                                    viewModel.status !== ""
                                        ? h(
                                              "div",
                                              {
                                                  class: "px-2 content-items"
                                              },
                                              [
                                                  h("div", { class: "flex justify-between gap-2" }, [
                                                      h("div", { class: "p flex-grow" }, [
                                                          h("span", [labels.server()]),
                                                          " ",
                                                          h("div", { class: "c" }, [toDisplayString(viewModel.server)])
                                                      ]),
                                                      " ",
                                                      h("div", { class: "p" }, [
                                                          h("span", [labels.status()]),
                                                          " ",
                                                          h("div", { class: "c" }, [toDisplayString(viewModel.status)])
                                                      ]),
                                                      " ",
                                                      h("div", { class: "p" }, [
                                                          h("span", [labels.flags()]),
                                                          " ",
                                                          h(
                                                              "div",
                                                              { class: "text-sm c flex gap-x-3" },
                                                              renderList(viewModel.flags, (flag) =>
                                                                  h("div", { key: flag }, [
                                                                      `\n                ${toDisplayString(flag)}\n              `
                                                                  ])
                                                              )
                                                          )
                                                      ])
                                                  ]),
                                                  " ",
                                                  renderRecordGrid(labels.dnsAnswer(), viewModel.answerMixed),
                                                  " ",
                                                  renderRecordGrid(labels.authority(), viewModel.authorityMixed),
                                                  " ",
                                                  renderRecordGrid(labels.dnsAdditional(), viewModel.additionalMixed)
                                              ]
                                          )
                                        : null,
                                    " ",
                                    viewModel.status === "" && viewModel.error !== ""
                                        ? h("div", { class: "error-hint" }, [
                                              `\n        ${toDisplayString(viewModel.error)}\n      `
                                          ])
                                        : null
                                ])
                            ]
                        )
                    ]
                }
            );
        },
        "6e0989c7"
    );
}

module.exports = { createDns, flattenDnsRecords };
