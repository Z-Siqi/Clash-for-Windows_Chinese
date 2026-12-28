// @ts-check
"use strict";

const { markRaw, h, resolveComponent, withDirectives, vModelText } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");
const { ScriptTestSession } = require("../script-test-session");

const DEFAULT_TEST_SCRIPT = `def main(ctx, metadata):
  ip = ctx.resolve_ip(metadata["host"])
  if ip == "":
    return "DIRECT"
  region = ctx.geoip(ip)
  if region == 'CN':
    return "DIRECT"
  return "Proxy"`;

const SCRIPT_DOCUMENTATION_URL =
    "https://web.archive.org/web/20230521134903/dreamacro.github.io/clash/premium/script.html";

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"monaco"|"Vuex"|"hintComponent"|"platform"|"utilities"|"escCaptureComponent"|"localStorageKeys"|"cache"|"selectViewComponent"|"electron"|"getLanguage">} dependencies */
function createScriptEditor({
    monaco,
    Vuex,
    hintComponent,
    platform,
    utilities,
    escCaptureComponent,
    localStorageKeys,
    cache,
    selectViewComponent,
    electron,
    getLanguage
}) {
    const options = defineOptions({
        setup: useDialogRequest,
        name: "ScriptView",

        components: {
            Hint: hintComponent,
            EscCapture: escCaptureComponent,
            SelectView: selectViewComponent
        },
        data() {
            return {
                scriptTestSession: markRaw(
                    new ScriptTestSession({
                        cache,
                        key: localStorageKeys.TEST_SCRIPT_CONTENT,
                        showMessageBox: (options) => utilities.showMessageBox(options),
                        labels: getLanguage
                    })
                ),
                editorCode: /** @type {import("monaco-editor").editor.IStandaloneCodeEditor|null} */ (null),
                isShow: false,
                metadata: {
                    type: 2,
                    network: 0,
                    host: "example.com",
                    sourceIP: "",
                    sourcePort: 7890,
                    destinationIP: "",
                    destinationPort: 443,
                    dnsMode: "normal",
                    processPath: "",
                    specialProxy: ""
                },
                isLoading: false
            };
        },
        watch: {
            isShow(isVisible) {
                if (isVisible) return;
                if (this.editorCode) this.editorCode.dispose();
                this.editorCode = null;
            }
        },
        computed: {
            ...Vuex.mapGetters(["theme", "clashAxiosClient"]),
            saveHint() {
                const labels = getLanguage();
                return platform.isMacOS() ? "Command+S" : `${labels.save()}(Ctrl+S)`;
            },
            mdt: {
                get() {
                    return this.metadata.type - 2;
                },
                /** @param {number} index */
                set(index) {
                    this.metadata.type = index + 2;
                }
            },
            mdd: {
                get() {
                    return ["normal", "fake-ip", "redir-host"].indexOf(this.metadata.dnsMode);
                },
                /** @param {number} index */
                set(index) {
                    this.metadata.dnsMode = ["normal", "fake-ip", "redir-host"][index];
                }
            }
        },
        methods: {
            show() {
                const request = this.beginDialog();
                this.editorCode?.dispose();
                this.editorCode = null;
                this.isLoading = false;
                this.isShow = true;
                const editorOptions = {
                    theme: "vs-dark",
                    fontFamily:
                        "Consolas, Monaco, Lucida Console, Liberation Mono,\n        DejaVu Sans Mono, Bitstream Vera Sans Mono, Courier New, monospace",
                    automaticLayout: true,
                    fontSize: 14,
                    minimap: { enabled: false },
                    links: false,
                    contextmenu: false,
                    scrollbar: {
                        verticalScrollbarSize: 12,
                        horizontalScrollbarSize: 12
                    },
                    quickSuggestions: { other: true, strings: true },
                    smoothScrolling: true
                };
                const script = String(cache.get(localStorageKeys.TEST_SCRIPT_CONTENT) || DEFAULT_TEST_SCRIPT);
                this.$nextTick(() => {
                    if (request !== this.currentDialog()) return;
                    this.editorCode = markRaw(
                        monaco.editor.create(/** @type {HTMLElement} */ (this.$refs["editor-code"]), {
                            ...editorOptions,
                            value: script,
                            language: "python"
                        })
                    );
                    this.editorCode.addAction({
                        id: "test",
                        label: getLanguage().scriptTest(),
                        run: () => this.test(),
                        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS]
                    });
                    this.editorCode.setSelection(new monaco.Selection(1, 1, 1, 1));
                    this.editorCode.focus();
                });
                return request;
            },
            handleSaveClick() {
                this.test();
            },
            handleAbortClick() {
                this.cancel();
            },
            handleDocumentClick() {
                electron.shell.openExternal(SCRIPT_DOCUMENTATION_URL);
            },
            test() {
                return this.scriptTestSession.run(this);
            },
            cancel() {
                this.reject();
                this.isShow = false;
            }
        },
        mounted() {
            /* Editor creation is deferred until the dialog becomes visible. */
        },
        beforeUnmount() {
            this.editorCode?.dispose();
        }
    });

    return defineComponent(
        options,
        function renderScriptEditor() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            /** @param {string[]} items @param {number} value @param {(index:number)=>void} onChange */
            const renderSelect = (items, value, onChange) =>
                h(resolveComponent("SelectView"), {
                    class: "theme-dark",
                    items,
                    index: value,
                    onSelect: onChange
                });
            /** @param {string} label @param {keyof typeof viewModel.metadata} key */
            const renderInput = (label, key, type = "text") =>
                h("div", [
                    h("span", [label]),
                    " ",
                    withDirectives(
                        h("input", {
                            type,
                            "onUpdate:modelValue": /** @param {string} value */ (value) => {
                                Object.assign(viewModel.metadata, {
                                    [key]: type === "number" && value !== "" ? Number(value) : value
                                });
                            }
                        }),
                        [[vModelText, viewModel.metadata[key]]]
                    )
                ]);

            return h(
                resolveComponent("EscCapture"),
                {
                    class: "main-script-view line-numbers bg-[color:var(--mask-c)]",
                    onEsc: viewModel.handleAbortClick,
                    onMousedown: /** @param {MouseEvent} event */ (event) =>
                        event.target !== event.currentTarget ? null : viewModel.handleAbortClick()
                },
                {
                    default: () => [
                        h(
                            "div",
                            {
                                class: "card flex flex-col bg-[color:#1C1C1C] text-white"
                            },
                            [
                                h("div", { class: "px-6 pt-3 text-lg" }, [labels.scriptTest()]),
                                " ",
                                h(
                                    "div",
                                    {
                                        class: "metadata pb-3 pt-2 px-6 flex-grow-0 h-fit gap-x-5 grid grid-cols-2 gap-1 text-sm"
                                    },
                                    [
                                        h("div", { style: { "grid-column": "1 / -1" } }, [
                                            h("span", [labels.type()]),
                                            " ",
                                            renderSelect(
                                                [
                                                    "HTTP",
                                                    "HTTP Connect",
                                                    "Socks4",
                                                    "Socks5",
                                                    "Redir",
                                                    "TProxy",
                                                    "TUN",
                                                    "Tunnel"
                                                ],
                                                viewModel.mdt,
                                                (value) => {
                                                    viewModel.mdt = value;
                                                }
                                            ),
                                            " ",
                                            h("div", { class: "flex-grow" })
                                        ]),
                                        " ",
                                        h("div", [
                                            h("span", [labels.network()]),
                                            " ",
                                            renderSelect(["TCP", "UDP"], viewModel.metadata.network, (value) => {
                                                viewModel.metadata.network = value;
                                            })
                                        ]),
                                        " ",
                                        h("div", [
                                            h("span", [labels.modeDNS()]),
                                            " ",
                                            renderSelect(
                                                ["normal", "fake-ip", "redir-host"],
                                                viewModel.mdd,
                                                (value) => {
                                                    viewModel.mdd = value;
                                                }
                                            )
                                        ]),
                                        " ",
                                        renderInput(labels.host(), "host"),
                                        " ",
                                        renderInput(labels.sourceIP(), "sourceIP"),
                                        " ",
                                        renderInput(labels.sourcePort(), "sourcePort", "number"),
                                        " ",
                                        renderInput(labels.destinationIP(), "destinationIP"),
                                        " ",
                                        renderInput(labels.destinationPort(), "destinationPort", "number"),
                                        " ",
                                        renderInput(labels.processPath(), "processPath")
                                    ]
                                ),
                                " ",
                                h("div", { ref: "editor-code", class: "editor-code flex-grow-1" }),
                                " ",
                                h("div", { class: "btns" }, [
                                    h(
                                        resolveComponent("Hint"),
                                        {
                                            class: "abort-btn clickable",
                                            hint: labels.quit(),
                                            onClick: viewModel.handleAbortClick
                                        },
                                        {
                                            default: () => [
                                                h(
                                                    "span",
                                                    {
                                                        class: "icon text-[20px] text-white"
                                                    },
                                                    ["close"]
                                                )
                                            ]
                                        }
                                    ),
                                    " ",
                                    h(
                                        resolveComponent("Hint"),
                                        {
                                            class: "bg-cyan-500 clickable",
                                            hint: labels.docs(),
                                            onClick: viewModel.handleDocumentClick
                                        },
                                        {
                                            default: () => [
                                                h(
                                                    "span",
                                                    {
                                                        class: "icon text-[20px] text-white"
                                                    },
                                                    ["article"]
                                                )
                                            ]
                                        }
                                    ),
                                    " ",
                                    viewModel.isLoading
                                        ? h(
                                              resolveComponent("Hint"),
                                              {
                                                  class: "bg-gray-500 clickable",
                                                  hint: labels.pleaseWait()
                                              },
                                              {
                                                  default: () => [
                                                      h(
                                                          "span",
                                                          {
                                                              class: "icon text-[20px] text-white"
                                                          },
                                                          ["pending"]
                                                      )
                                                  ]
                                              }
                                          )
                                        : h(
                                              resolveComponent("Hint"),
                                              {
                                                  class: "save-btn clickable",
                                                  hint: viewModel.saveHint,
                                                  onClick: viewModel.handleSaveClick
                                              },
                                              {
                                                  default: () => [
                                                      h(
                                                          "span",
                                                          {
                                                              class: "icon text-[20px] text-white"
                                                          },
                                                          ["play_arrow"]
                                                      )
                                                  ]
                                              }
                                          )
                                ])
                            ]
                        )
                    ]
                }
            );
        },
        "05227e49"
    );
}

module.exports = { createScriptEditor };
