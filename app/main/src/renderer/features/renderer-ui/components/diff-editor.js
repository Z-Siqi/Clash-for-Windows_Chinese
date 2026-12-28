// @ts-check
"use strict";

const { markRaw, h, resolveComponent } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"monaco"|"escCaptureComponent"|"hintComponent"|"platform"|"utilities"|"localStorageKeys"|"cache"|"getLanguage">} dependencies */
function createDiffEditor({
    monaco,
    escCaptureComponent,
    hintComponent,
    platform,
    utilities,
    localStorageKeys,
    cache,
    getLanguage
}) {
    const options = defineOptions({
        setup: useDialogRequest,
        components: {
            Hint: hintComponent,
            EscCapture: escCaptureComponent
        },
        name: "DiffView",
        props: {},
        data() {
            return {
                isShow: false,
                editor: /** @type {import("monaco-editor").editor.IStandaloneDiffEditor|null} */ (null),
                changeModel: /** @type {import("monaco-editor").editor.ITextModel|null} */ (null),
                baseModel: /** @type {import("monaco-editor").editor.ITextModel|null} */ (null),
                originalChangeCode: "",
                renderSideBySide: false
            };
        },
        watch: {
            isShow(isVisible) {
                if (isVisible) return;
                this.disposeEditor();
            },
            renderSideBySide(isEnabled) {
                if (this.editor) this.editor.updateOptions({ renderSideBySide: isEnabled });
                cache.put(localStorageKeys.IS_DIFF_EIDTOR_SEPARATED, isEnabled);
            }
        },
        computed: {
            saveHint() {
                const labels = getLanguage();
                return platform.isMacOS() ? "Command+S" : `${labels.save()}(Ctrl+S)`;
            }
        },
        methods: {
            disposeEditor() {
                this.editor?.dispose();
                this.editor = null;
                // Diff models are explicitly owned by this dialog, not its editor.
                this.baseModel?.dispose?.();
                this.changeModel?.dispose?.();
                this.baseModel = this.changeModel = null;
            },
            /** @param {{base:string,change:string}} options */
            show({ base, change }) {
                const labels = getLanguage();
                const request = this.beginDialog();
                this.disposeEditor();
                this.isShow = true;
                this.renderSideBySide = !!cache.get(localStorageKeys.IS_DIFF_EIDTOR_SEPARATED);
                this.originalChangeCode = change;
                this.baseModel = markRaw(monaco.editor.createModel(base, "yaml"));
                this.changeModel = markRaw(monaco.editor.createModel(change, "yaml"));
                this.$nextTick(() => {
                    if (request !== this.currentDialog() || !this.baseModel || !this.changeModel) return;
                    this.editor = markRaw(
                        monaco.editor.createDiffEditor(/** @type {HTMLElement} */ (this.$refs.editor), {
                            theme: "vs-dark",
                            fontFamily:
                                "Consolas, Monaco, Lucida Console, Liberation Mono,\n        DejaVu Sans Mono, Bitstream Vera Sans Mono, Courier New, monospace",
                            fontSize: 12,
                            automaticLayout: true,
                            renderSideBySide: this.renderSideBySide,
                            // The explicit toolbar choice must also work in the default narrow window.
                            useInlineViewWhenSpaceIsLimited: false,
                            minimap: { enabled: false },
                            links: false,
                            contextmenu: false,
                            scrollbar: {
                                verticalScrollbarSize: 12,
                                horizontalScrollbarSize: 12
                            },
                            quickSuggestions: { other: true, strings: true }
                        })
                    );
                    this.editor.addAction({
                        id: "save",
                        label: labels.save(),
                        run: this.handleSave,
                        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS]
                    });
                    this.editor.setModel({
                        original: this.baseModel,
                        modified: this.changeModel
                    });
                });
                return request;
            },
            async handleCancel() {
                const labels = getLanguage();
                if (!this.changeModel) return;
                if (this.changeModel.getValue() === this.originalChangeCode) {
                    this.reject();
                    this.isShow = false;
                    return;
                }

                const request = this.currentDialog();
                const { response } = await utilities.showMessageBox({
                    type: "warning",
                    message: labels.askSaveChange(),
                    buttons: [labels.save(), labels.dontSave(), labels.cancel()]
                });
                if (request !== this.currentDialog() || !this.baseModel || !this.changeModel) return;
                if (response === 0) {
                    this.handleSave();
                } else if (response === 1) {
                    this.reject();
                    this.isShow = false;
                }
            },
            handleSave() {
                if (!this.changeModel) return;
                this.resolve(this.changeModel.getValue());
                this.isShow = false;
            },
            handleChangeStyle() {
                this.renderSideBySide = !this.renderSideBySide;
            }
        },
        mounted() {
            /* Editor creation is deferred until the dialog becomes visible. */
        },
        beforeUnmount() {
            this.disposeEditor();
        }
    });

    return defineComponent(
        options,
        function renderDiffEditor() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("esc-capture"),
                {
                    class: "main-diff-view bg-[color:var(--mask-c)]",
                    onEsc: viewModel.handleCancel,
                    onMousedown: /** @param {MouseEvent} event */ (event) =>
                        event.target !== event.currentTarget ? null : viewModel.handleCancel()
                },
                {
                    default: () => [
                        h("div", { class: "card" }, [
                            h("div", { ref: "editor", class: "editor" }),
                            " ",
                            h("div", { class: "btns" }, [
                                h(
                                    resolveComponent("Hint"),
                                    {
                                        class: [
                                            "change-btn-off clickable",
                                            { "change-btn-on": viewModel.renderSideBySide }
                                        ],
                                        hint: labels.sideBySideMode(),
                                        onClick: viewModel.handleChangeStyle
                                    },
                                    {
                                        default: () => [
                                            h(
                                                "span",
                                                {
                                                    class: "icon text-[20px] text-white"
                                                },
                                                ["compare"]
                                            )
                                        ]
                                    }
                                ),
                                " ",
                                h(
                                    resolveComponent("Hint"),
                                    {
                                        class: "abort-btn clickable",
                                        hint: `${labels.quit()}(ESC)`,
                                        onClick: viewModel.handleCancel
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
                                        class: "save-btn clickable",
                                        hint: viewModel.saveHint,
                                        onClick: viewModel.handleSave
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
        "c878e8f6"
    );
}

module.exports = { createDiffEditor };
