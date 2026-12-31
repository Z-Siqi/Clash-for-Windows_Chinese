// @ts-check
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {{get:(key:string)=>unknown,put:(key:string,value:unknown)=>unknown}} Cache */
/** @typedef {Record<string,string>} Keys */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { h, vShow, withDirectives, resolveComponent } = require("vue");

const { normalizeExternalUrl } = require("../../../shared/core/network/external-url-policy");
/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderLazyImage } = require("./lazy-image.template.html");

/** @typedef {{img?:string,click?:string}} AdImage */
/** @param {unknown} value @returns {value is AdImage[]} */
function isAdList(value) {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                item &&
                typeof item === "object" &&
                (item.img === undefined || typeof item.img === "string") &&
                (item.click === undefined || typeof item.click === "string")
        )
    );
}
const FEEDBACK_LINKS = [
    "https://t.me/Rules_lhie1",
    "https://t.me/Fndroids",
    "https://github.com/Z-Siqi/Clash-for-Windows_Chinese-Attached",
    "https://github.com/Dreamacro/clash",
    "https://github.com/yichengchen/clashX",
    "https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/",
    "https://fndroid.github.io/clash-config-builder/",
    "https://github.com/tiagonmas/Windows-Loopback-Exemption-Manager",
    "https://github.com/Noisyfox/sysproxy",
    "https://github.com/eycorsican/go-tun2socks",
    "https://dev.maxmind.com/geoip/geoip2/geolite2/",
    "https://github.com/twitter/twemoji",
    "https://github.com/Jigsaw-Code/outline-client",
    "https://github.com/microsoft/terminal/",
    "https://www.wintun.net/",
    "https://github.com/winsw/winsw",
    "https://apps.apple.com/us/app-bundle/quantumult-x-upgrade/id1482985563",
    "https://github.com/Kr328/clash-premium-installer",
    "https://github.com/microsoft/monaco-editor",
    "https://fonts.google.com/icons",
    "https://github.com/MetaCubeX/mihomo",
    "https://openai.com/codex/"
];

/** @param {PageBase} dependencies */
function createLazyImage({ defineComponent, getLanguage }) {
    const DEFAULT = Symbol("default");
    const LOADED = Symbol("loaded");
    const FAILED = Symbol("failed");
    return defineComponent(
        vueComponent({
            emits: ["click"],
            props: ["src", "clickalbe"],
            data() {
                return { status: DEFAULT };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                isDefault() {
                    return this.status === DEFAULT;
                },
                isLoaded() {
                    return this.status === LOADED;
                },
                isFailed() {
                    return this.status === FAILED;
                }
            },
            methods: {
                imgLoaded() {
                    this.status = LOADED;
                },
                imgFailed() {
                    this.status = FAILED;
                }
            }
        }),
        renderLazyImage,
        "34599eb0"
    );
}

/** @param {PageBase & {escCaptureComponent:Component,cache:Cache,keys:Keys,publicContent:{getAds:()=>Promise<unknown>},shell:{openExternal:(url:string)=>unknown}}} dependencies */
function createFeedbackPage({ defineComponent, escCaptureComponent, getLanguage, cache, keys, publicContent, shell }) {
    const LazyImageView = createLazyImage({ defineComponent, getLanguage });
    const linkClass = "text-[color:var(--feedback-link-c)] cursor-pointer";
    /** @type {[string,number][]} */ const credits = [
        ["Mihomo", 20],
        ["Codex", 21],
        ["Clash", 3],
        ["ClashX", 4],
        ["Quantumult(X)", 16],
        ["GeoLite2", 10],
        ["twemoji", 11],
        ["EnableLoopback", 7],
        ["sysproxy", 8],
        ["go-tun2socks", 9],
        ["outline-client", 12],
        ["terminal", 13],
        ["Wintun", 14],
        ["winsw", 15],
        ["clash-premium-installer", 17],
        ["monaco-editor", 18],
        ["Material Icons", 19]
    ];
    const component = vueComponent({
        components: { LazyImageView, EscCapture: escCaptureComponent },
        data() {
            return {
                adImages: /** @type {{click?:string,img?:string}[]} */ ([]),
                isShowDisclaimerStatement: false,
                isShowAds: false,
                adLoadFailed: false
            };
        },
        watch: {
            "settings.disableLoadingAdsLink"(value) {
                if (value !== false) this.adImages = [];
            }
        },
        methods: {
            select(/** @type {number} */ index) {
                return shell.openExternal(FEEDBACK_LINKS[index]);
            },
            adClick(/** @type {number} */ index) {
                const url = normalizeExternalUrl(this.adImages[index]?.click, {
                    allowHttp: this.settings?.allowHttpExternalLinks === true
                });
                return url ? shell.openExternal(url) : false;
            }
        },
        beforeRouteEnter(_to, _from, next) {
            next(async (instance) => {
                const vm = /** @type {typeof instance & {adImages:AdImage[],adLoadFailed:boolean}} */ (instance);
                if (vm.settings.disableLoadingAdsLink !== false) {
                    vm.adImages = [];
                    return;
                }
                const cached = cache.get(keys.AD_IMAGES);
                vm.adImages = isAdList(cached) ? cached : [];
                vm.adLoadFailed = false;
                try {
                    const response = await publicContent.getAds();
                    if (
                        vm.settings.disableLoadingAdsLink === false &&
                        response &&
                        typeof response === "object" &&
                        "status" in response &&
                        response.status === 200 &&
                        "data" in response &&
                        response.data &&
                        typeof response.data === "object" &&
                        "feedback" in response.data &&
                        isAdList(response.data.feedback)
                    ) {
                        cache.put(keys.AD_IMAGES, response.data.feedback);
                        vm.adImages = response.data.feedback;
                    } else if (vm.settings.disableLoadingAdsLink === false) vm.adLoadFailed = true;
                } catch (_error) {
                    vm.adLoadFailed = true;
                }
            });
        }
    });
    return defineComponent(
        component,
        /** @returns {import("vue").VNode} */ function renderFeedbackPage() {
            const view = this;
            const labels = getLanguage();
            /** @param {string} text @param {number} index */ const link = (text, index) =>
                h(
                    "div",
                    {
                        class: linkClass,
                        role: "button",
                        tabindex: 0,
                        onClick: () => view.select(index)
                    },
                    [text]
                );
            /** @param {()=>void} close @param {import("vue").VNodeChild[]} content */ const overlay = (
                close,
                content,
                compact = false
            ) =>
                h(
                    resolveComponent("EscCapture"),
                    {
                        class: "w-full h-full absolute bg-[color:var(--mask-c)] top-0 left-0",
                        onMousedown: (/** @type {MouseEvent} */ event) => {
                            if (event.target === event.currentTarget) close();
                        },
                        onEsc: close
                    },
                    {
                        default: () => [
                            h(
                                "pre",
                                {
                                    class: [
                                        "left-1/2 top-1/2 break-words whitespace-pre-wrap text-sm absolute bg-[color:var(--bgc)] px-4 py-3 scrolly -translate-x-1/2 -translate-y-1/2 rounded-md shadow-2xl font-sans select-text",
                                        compact ? "advertisement-message" : "w-3/5 h-4/5"
                                    ],
                                    style: compact
                                        ? {
                                              width: "min(480px, calc(100% - 32px))",
                                              height: "auto",
                                              maxHeight: "80%",
                                              boxSizing: "border-box",
                                              whiteSpace: "normal"
                                          }
                                        : undefined
                                },
                                content
                            )
                        ]
                    }
                );
            const slogan = () =>
                h("div", { class: "absolute mt-[1000px]" }, [
                    decodeURIComponent(
                        "%E7%8B%AC%E7%AB%8B%E6%80%9D%E8%80%83%EF%BC%8C%E6%98%8E%E8%BE%A8%E6%98%AF%E9%9D%9E%E3%80%82"
                    )
                ]);
            return h(
                "div",
                {
                    class: "relative w-full h-full",
                    id: "main-about-view"
                },
                [
                    h("div", { class: "section" }, [
                        h("div", { class: "title" }, [labels.developer()]),
                        h("div", { class: "content" }, ["404 Frror - (" + labels.developerEndVersion() + ")"])
                    ]),
                    h("div", { class: "section" }, [
                        h("div", { class: "title" }, [labels.optVersionDeveloper()]),
                        h("div", { class: "content" }, ["Z-Siqi"])
                    ]),
                    h("div", { class: "section" }, [
                        h("div", { class: "title" }, [labels.relevance()]),
                        h("div", { class: "chat-list gap-[20px]" }, [
                            link("Github", 2),
                            link(labels.docs(), 5),
                            h(
                                "div",
                                {
                                    class: linkClass,
                                    role: "button",
                                    tabindex: 0,
                                    onClick: () => {
                                        view.isShowDisclaimerStatement = true;
                                    }
                                },
                                [labels.disclaimerStatement()]
                            )
                        ])
                    ]),
                    h("div", { class: "section" }, [
                        h("div", { class: "title" }, [labels.credits()]),
                        h(
                            "div",
                            { class: "flex flex-wrap gap-x-[20px]" },
                            credits.map(([text, index]) => link(text, index))
                        )
                    ]),
                    h("div", { class: "title" }, [labels.other()]),
                    h("div", { class: "section ad-section" }, [
                        h(
                            "div",
                            {
                                class: linkClass,
                                role: "button",
                                tabindex: 0,
                                onClick: () => {
                                    view.isShowAds = true;
                                }
                            },
                            [labels.advertisementOriginal()]
                        )
                    ]),
                    slogan(),
                    view.isShowAds
                        ? overlay(
                              () => {
                                  view.isShowAds = false;
                              },
                              [
                                  h("div", { class: "section ad-section" }, [
                                      h("div", { class: "title" }, [labels.advertisementOriginal()]),
                                      view.settings.disableLoadingAdsLink !== false
                                          ? h(
                                                "p",
                                                {
                                                    class: "text-sm opacity-60",
                                                    style: { lineHeight: "1.6", margin: "12px 0" }
                                                },
                                                [labels.advertisementsDisabled()]
                                            )
                                          : !view.adImages.length
                                            ? h(
                                                  "p",
                                                  {
                                                      class: "text-sm opacity-60",
                                                      style: { lineHeight: "1.6", margin: "12px 0" }
                                                  },
                                                  [
                                                      view.adLoadFailed
                                                          ? labels.advertisementsFailed()
                                                          : labels.noAdvertisements()
                                                  ]
                                              )
                                            : h(
                                                  "div",
                                                  { class: "ad-img-list" },
                                                  view.adImages.map((image, index) =>
                                                      h("div", { key: index, class: "ad-img" }, [
                                                          h(resolveComponent("lazy-image-view"), {
                                                              clickalbe: image.click,
                                                              src: image.img,
                                                              onClick: () => view.adClick(index)
                                                          })
                                                      ])
                                                  )
                                              ),
                                      h(
                                          "p",
                                          {
                                              class: "text-sm opacity-60",
                                              style: { lineHeight: "1.6", margin: "12px 0 0" }
                                          },
                                          [labels.advertisementRisk()]
                                      )
                                  ])
                              ],
                              view.settings.disableLoadingAdsLink !== false || !view.adImages.length
                          )
                        : null,
                    slogan(),
                    view.isShowDisclaimerStatement
                        ? overlay(() => {
                              view.isShowDisclaimerStatement = false;
                          }, [labels.disclaimerStatementDescribe()])
                        : null
                ]
            );
        },
        "4a737543"
    );
}

module.exports = { FEEDBACK_LINKS, createFeedbackPage, createLazyImage };
