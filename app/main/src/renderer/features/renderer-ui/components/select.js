// @ts-check
"use strict";

const { h, toDisplayString, resolveComponent, renderList } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"Vuex"|"escCaptureComponent"|"selectViewComponent"|"utilities"|"getLanguage">} dependencies */
function createSelect({ Vuex, escCaptureComponent, selectViewComponent, utilities, getLanguage }) {
    const CheckBox = defineComponent(
        {
            name: "CheckBox",

            emits: ["change"],
            props: {
                checked: { type: Boolean, default: false },
                size: { type: Number, default: 20 }
            },
            data() {
                return {};
            }
        },
        function renderCheckBox() {
            const viewModel = this;
            return h(
                "div",
                {
                    class: "main-check-box",
                    role: "checkbox",
                    tabindex: 0,
                    "aria-checked": String(viewModel.checked),
                    onClick: () => viewModel.$emit("change", !viewModel.checked)
                },
                [
                    [
                        h(
                            "span",
                            {
                                class: "icon text-[color:var(--fgc)] text-[20px]"
                            },
                            [`check_box${toDisplayString(viewModel.checked ? "" : "_outline_blank")}`]
                        )
                    ],
                    " ",
                    h("div", { class: "slot" }, [viewModel.$slots.default?.()])
                ]
            );
        },
        "1c767bad"
    );

    const options = defineOptions({
        setup: useDialogRequest,
        components: {
            EscCapture: escCaptureComponent,
            CheckBox,
            SelectView: selectViewComponent
        },
        name: "SelectPlugin",

        data() {
            return {
                isShow: false,
                title: "",
                message: "",
                html: "",
                items: /** @type {string[]} */ ([]),
                checkList: /** @type {{key:string,value:boolean}[]} */ ([]),
                itemStyles: /** @type {import("vue").CSSProperties[]} */ ([]),
                reactions: /** @type {Record<string,number>|null} */ (null),
                reactionClick() {
                    /* Selection changes are handled by handleItemClick. */
                },
                subSelectItems: /** @type {string[]} */ ([]),
                subSelectIndex: 0,
                subSelectTitle: "",
                choiceItems: /** @type {string[]} */ ([]),
                choiceIndex: 0,
                choiceTitle: "",
                bounded: false,
                isLastDifferent: false
            };
        },
        computed: {
            ...Vuex.mapGetters(["theme"]),
            reactionList() {
                const emojiByReaction = {
                    "+1": "👍",
                    laugh: "😄",
                    hooray: "🎉",
                    heart: "❤️",
                    rocket: "🚀",
                    eyes: "👀"
                };
                return Object.entries(emojiByReaction).reduce((items, [reaction, emoji]) => {
                    if (this.reactions?.[reaction]) {
                        items.push({ key: emoji, value: this.reactions[reaction] });
                    }
                    return items;
                }, /** @type {{key:string,value:number}[]} */ ([]));
            }
        },
        methods: {
            /**
             * @param {{
             *     items?: string[];
             *     title?: string;
             *     message?: string;
             *     checkList?: { key: string; value: boolean }[];
             *     itemStyles?: import("vue").CSSProperties[];
             *     html?: string;
             *     reactions?: Record<string, number> | null;
             *     reactionClick?: () => void;
             *     subSelectItems?: string[];
             *     subSelectTitle?: string;
             *     isLastDifferent?: boolean;
             *     choiceItems?: string[];
             *     choiceTitle?: string;
             *     bounded?: boolean;
             * }} options
             */
            show({
                items = [],
                title = getLanguage().select(),
                message = "",
                checkList = [],
                itemStyles = [],
                html = "",
                reactions = null,
                reactionClick = () => {
                    /* The caller may omit an action for optional dialog reactions. */
                },
                subSelectItems = [],
                subSelectTitle = "",
                isLastDifferent,
                choiceItems = [],
                choiceTitle = "",
                bounded = false
            }) {
                this.isShow = true;
                this.title = title;
                this.items = items;
                this.message = message;
                this.checkList = checkList;
                this.itemStyles = itemStyles;
                this.html = html;
                this.reactions = reactions;
                this.reactionClick = reactionClick;
                this.subSelectItems = subSelectItems;
                this.subSelectTitle = subSelectTitle;
                this.choiceItems = choiceItems;
                this.choiceIndex = 0;
                this.choiceTitle = choiceTitle;
                this.bounded = bounded;
                this.isLastDifferent =
                    isLastDifferent === undefined
                        ? items[items.length - 1] === getLanguage().cancel()
                        : isLastDifferent;
                return this.beginDialog();
            },
            handleCancel() {
                this.isShow = false;
                this.reject();
            },
            handleDone() {
                this.isShow = false;
                this.resolve({});
            },
            /** @param {number} index */
            handleItemSelect(index) {
                this.isShow = false;
                if (this.choiceItems.length > 0) {
                    this.resolve([index, this.choiceIndex]);
                } else if (this.subSelectItems.length > 0) {
                    this.resolve([index, this.subSelectIndex]);
                } else if (this.checkList?.length > 0) {
                    this.resolve([index, this.checkList]);
                } else {
                    this.resolve([index]);
                }
            },
            /** @param {{target:HTMLElement,preventDefault:()=>void}} event */
            handleHTMLClick(event) {
                if (event.target.tagName !== "A") return;
                event.preventDefault();
                const url = event.target.getAttribute("href");
                if (url) utilities.confirmOpenExternal(url);
            }
        }
    });

    return defineComponent(
        options,
        function renderSelect() {
            const viewModel = this;
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("EscCapture"),
                {
                    class: ["main-select-view-plugin bg-[color:var(--mask-c)]", [`theme-${viewModel.theme}`]],
                    onEsc: viewModel.handleCancel,
                    onMousedown: viewModel.handleCancel
                },
                {
                    default: () => [
                        h(
                            "div",
                            {
                                class: [
                                    "card-main bg-[color:var(--bgc)] text-[color:var(--fgc)]",
                                    { "cfw-select-bounded": viewModel.bounded || viewModel.choiceItems.length > 0 }
                                ],
                                onMousedown: (event) => event.stopPropagation()
                            },
                            [
                                h("div", { class: "card-content" }, [
                                    h("div", { class: "content-title" }, [toDisplayString(viewModel.title)]),
                                    " ",
                                    viewModel.message
                                        ? h(
                                              "div",
                                              { class: "content-message" },
                                              renderList(viewModel.message.split("\n"), (line) =>
                                                  h("p", { key: line }, [
                                                      `\n          ${toDisplayString(line)}\n        `
                                                  ])
                                              )
                                          )
                                        : h("div", {
                                              class: "html-list",
                                              innerHTML: toDisplayString(viewModel.html),
                                              onClick: viewModel.handleHTMLClick
                                          }),
                                    " ",
                                    viewModel.reactions
                                        ? h(
                                              "div",
                                              {
                                                  class: "flex gap-3 mb-[10px]",
                                                  role: "button",
                                                  tabindex: 0,
                                                  onClick: viewModel.reactionClick
                                              },
                                              renderList(viewModel.reactionList, (reaction) =>
                                                  h(
                                                      "div",
                                                      {
                                                          key: reaction.key,
                                                          class: "flex justify-center items-center gap-1 border-[1px] rounded-lg border-[color:var(--bc)] px-2"
                                                      },
                                                      [
                                                          h("div", [toDisplayString(reaction.key)]),
                                                          " ",
                                                          h("div", { class: "text-sm font-normal" }, [
                                                              toDisplayString(reaction.value)
                                                          ])
                                                      ]
                                                  )
                                              )
                                          )
                                        : null,
                                    " ",
                                    viewModel.checkList?.length > 0
                                        ? h(
                                              "div",
                                              {
                                                  class: "check-list"
                                              },
                                              renderList(viewModel.checkList, (item) =>
                                                  h(
                                                      "div",
                                                      {
                                                          key: item.key,
                                                          class: "check-item"
                                                      },
                                                      [
                                                          h(
                                                              resolveComponent("check-box"),
                                                              {
                                                                  checked: item.value,
                                                                  onChange: /** @param {boolean} value */ (value) =>
                                                                      (item.value = value)
                                                              },
                                                              { default: () => [toDisplayString(item.key)] }
                                                          )
                                                      ]
                                                  )
                                              )
                                          )
                                        : null,
                                    " ",
                                    viewModel.subSelectItems.length > 0
                                        ? h(
                                              "div",
                                              {
                                                  class: "mb-[10px] flex items-center gap-2"
                                              },
                                              [
                                                  h("div", [toDisplayString(viewModel.subSelectTitle)]),
                                                  " ",
                                                  h(resolveComponent("SelectView"), {
                                                      items: viewModel.subSelectItems,
                                                      index: viewModel.subSelectIndex,
                                                      onSelect: /** @param {number} value */ (value) => {
                                                          viewModel.subSelectIndex = value;
                                                      }
                                                  })
                                              ]
                                          )
                                        : null,
                                    " ",
                                    viewModel.choiceItems.length > 0
                                        ? h("label", { class: "cfw-select-choices" }, [
                                              h("span", [viewModel.choiceTitle]),
                                              h(
                                                  "select",
                                                  {
                                                      size: Math.min(8, Math.max(2, viewModel.choiceItems.length)),
                                                      "aria-label": viewModel.choiceTitle,
                                                      value: String(viewModel.choiceIndex),
                                                      onChange: (event) => {
                                                          viewModel.choiceIndex = Number(
                                                              /** @type {HTMLSelectElement} */ (event.target).value
                                                          );
                                                      }
                                                  },
                                                  viewModel.choiceItems.map((item, index) =>
                                                      h("option", { key: index, value: String(index) }, [item])
                                                  )
                                              )
                                          ])
                                        : null,
                                    h(
                                        "div",
                                        { class: "btns" },
                                        renderList(viewModel.items, (item, index) =>
                                            h(
                                                "div",
                                                {
                                                    key: index,
                                                    class: [
                                                        "btn",
                                                        {
                                                            "last-btn":
                                                                viewModel.isLastDifferent &&
                                                                index === viewModel.items.length - 1
                                                        }
                                                    ],
                                                    style: viewModel.itemStyles[index],
                                                    role: "button",
                                                    tabindex: 0,
                                                    onClick: () => viewModel.handleItemSelect(index)
                                                },
                                                [item ? h("span", [toDisplayString(item)]) : null]
                                            )
                                        )
                                    )
                                ])
                            ]
                        )
                    ]
                }
            );
        },
        "0826c2c0"
    );
}

module.exports = { createSelect };
