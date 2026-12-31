// @ts-check
"use strict";

const { parseProfileYaml } = require("../../../../shared/core/clash-core/profile-yaml");

const { markRaw, h, resolveComponent, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"yaml"|"monaco"|"Vuex"|"hintComponent"|"platform"|"utilities"|"escCaptureComponent"|"navigatorComponent"|"editorLanguages"|"getLanguage">} dependencies */
function createCodeEditor({
    yaml,
    monaco,
    Vuex,
    hintComponent,
    platform,
    utilities,
    escCaptureComponent,
    navigatorComponent,
    editorLanguages,
    getLanguage
}) {
    const options = defineOptions({
        setup: useDialogRequest,
        name: "CodeView",

        components: {
            Hint: hintComponent,
            EscCapture: escCaptureComponent,
            Navigator: navigatorComponent
        },
        data() {
            return {
                editor: /** @type {import("monaco-editor").editor.IStandaloneCodeEditor|null} */ (null),
                isShow: false,
                language: "",
                code: "",
                originCode: "",
                error: /** @type {string|null} */ (null),
                readOnly: false,
                fontSize: 13,
                isSelecting: false
            };
        },
        watch: {
            isShow(isVisible) {
                if (isVisible) return;
                if (this.editor) this.editor.dispose();
                this.editor = null;
            }
        },
        computed: {
            ...Vuex.mapGetters(["theme"]),
            saveHint() {
                const labels = getLanguage();
                return platform.isMacOS() ? "Command+S" : `${labels.save()}(Ctrl+S)`;
            },
            topKeys() {
                return this.code.split("\n").reduce((keys, line, index) => {
                    const match = line.match(/^(?!\s|-)(.+):(\s|$)/);
                    if (match?.[1]) keys.push({ key: match[1], index });
                    return keys;
                }, /** @type {{key:string,index:number}[]} */ ([]));
            },
            topKeyNames() {
                return this.topKeys.map((entry) => entry.key);
            }
        },
        methods: {
            /** @param {{code:string,language?:string,readOnly?:boolean,fontSize?:number}} options */
            show({ code, language = "yaml", readOnly = false, fontSize = 13 }) {
                const labels = getLanguage();
                const request = this.beginDialog();
                this.editor?.dispose();
                this.editor = null;
                this.isShow = true;
                this.language = language;
                this.readOnly = readOnly;
                this.error = "";
                this.code = code;
                this.originCode = code;
                this.fontSize = fontSize || 13;
                this.$nextTick(() => {
                    if (request !== this.currentDialog()) return;
                    this.editor = markRaw(
                        monaco.editor.create(/** @type {HTMLElement} */ (this.$refs.editor), {
                            value: code,
                            language,
                            theme: "vs-dark",
                            fontFamily:
                                "Consolas, Monaco, Lucida Console, Liberation Mono,\n        DejaVu Sans Mono, Bitstream Vera Sans Mono, Courier New, monospace",
                            fontSize: this.fontSize,
                            automaticLayout: true,
                            readOnly,
                            minimap: { enabled: false },
                            links: false,
                            contextmenu: false,
                            scrollbar: {
                                verticalScrollbarSize: 12,
                                horizontalScrollbarSize: 12
                            },
                            quickSuggestions: { other: true, strings: true },
                            smoothScrolling: true
                        })
                    );
                    this.editor.onDidChangeModelContent(() => {
                        this.code = this.editor?.getValue() ?? this.code;
                    });
                    this.editor.addAction({
                        id: "save",
                        label: labels.save(),
                        run: () => this.save(),
                        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS]
                    });
                    this.editor.setSelection(new monaco.Selection(1, 1, 1, 1));
                    this.editor.setScrollTop(editorLanguages.getScrollPosition(utilities.hashText(this.code)));
                    this.editor.onDidChangeCursorSelection(() => {
                        this.isSelecting = this.editor?.getSelection()?.isEmpty() === false;
                    });
                    this.editor.focus();
                });
                return request;
            },
            handleSaveClick() {
                this.save();
            },
            async handleAbortClick() {
                const labels = getLanguage();
                if (this.code === this.originCode) {
                    this.cancel();
                    return;
                }

                const request = this.currentDialog();
                const { response } = await utilities.showMessageBox({
                    type: "warning",
                    message: labels.askSaveChange(),
                    buttons: [labels.save(), labels.dontSave(), labels.cancel()]
                });
                if (request !== this.currentDialog()) return;
                if (response === 0) this.save();
                else if (response === 1) this.cancel();
            },
            saveScrollTop() {
                if (!this.editor) return;
                editorLanguages.saveScrollPosition(utilities.hashText(this.code), this.editor.getScrollTop());
            },
            save() {
                if (!this.currentDialog()) return;
                try {
                    if (this.language === "yaml") {
                        parseProfileYaml(yaml, this.code, { prettyErrors: true, strict: false, merge: false });
                    }
                    this.resolve({ code: this.code });
                    this.saveScrollTop();
                    this.isShow = false;
                } catch (error) {
                    this.error = `Error: ${error instanceof Error ? error.message : String(error)}`;
                }
            },
            cancel() {
                this.reject();
                this.saveScrollTop();
                this.isShow = false;
            },
            /** @param {number} index */
            handleNavigate(index) {
                if (!this.editor) return;
                const lineIndex = this.topKeys[index].index;
                this.editor.setScrollPosition(
                    {
                        scrollTop: this.editor.getTopForLineNumber(lineIndex + 1)
                    },
                    0
                );
            }
        },
        mounted() {
            /* Editor creation is deferred until the dialog becomes visible. */
        },
        beforeUnmount() {
            this.editor?.dispose();
        }
    });

    return defineComponent(
        options,
        function renderCodeEditor() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("EscCapture"),
                {
                    class: "main-code-view line-numbers bg-[color:var(--mask-c)]",
                    onEsc: viewModel.handleAbortClick,
                    onMousedown: /** @param {MouseEvent} event */ (event) =>
                        event.target !== event.currentTarget ? null : viewModel.handleAbortClick()
                },
                {
                    default: () => [
                        h("div", { class: "card" }, [
                            h("div", { ref: "editor", class: "editor" }),
                            " ",
                            viewModel.isSelecting
                                ? null
                                : h(resolveComponent("navigator"), {
                                      class: "navigator",
                                      style: { top: "0px", height: "100%", "--fgc": "#ffffff", "--bgc": "#1e1e1e" },
                                      list: viewModel.topKeyNames,
                                      onSelect: viewModel.handleNavigate
                                  }),
                            " ",
                            viewModel.error
                                ? h("div", { class: "error" }, [
                                      h("div", [toDisplayString(viewModel.error)]),
                                      " ",
                                      h(
                                          "div",
                                          {
                                              class: "clickable",
                                              role: "button",
                                              tabindex: 0,
                                              onClick: () => {
                                                  viewModel.error = "";
                                              }
                                          },
                                          [
                                              h(
                                                  "span",
                                                  {
                                                      class: "icon text-[20px] text-white"
                                                  },
                                                  ["close"]
                                              )
                                          ]
                                      )
                                  ])
                                : null,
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
                                viewModel.readOnly
                                    ? null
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
                                                      ["save"]
                                                  )
                                              ]
                                          }
                                      )
                            ])
                        ])
                    ]
                }
            );
        },
        "35f836ea"
    );
}

module.exports = { createCodeEditor };
