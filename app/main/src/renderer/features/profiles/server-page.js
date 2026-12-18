// @ts-check
/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]} AppStoreState */
"use strict";

/** @typedef {import("vue").Component} Component */
/** @typedef {import("../../core/ui/component-contract").PageBase} PageBase */

const { useRouteScroll } = require("../../core/ui/use-route-scroll");
/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderQRCodeView } = require("./qrcode-view.template.html");

const { render: renderServerPage } = require("./server-page.template.html");

const { homeWorkflowInjection } = require("../../../shared/core/runtime/home-workflow-contract");

/** @param {import("./profile-view-contracts").ServerPageDependencies} dependencies */
function createServerPage({
    defineComponent,
    Vuex,
    getLanguage,
    workflow,
    draggable,
    ProfileEditor,
    RuleEditor,
    Hint,
    qrcode,
    shortenText,
    confirmOpenExternal
}) {
    const QRCodeView = defineComponent(
        vueComponent({
            emits: ["hide"],
            name: "QRCodeView",
            props: { url: { type: String, default: "" } },
            data() {
                return { src: "", isWithSheme: true };
            },
            watch: {
                isWithSheme() {
                    this.updateQrcode();
                }
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                finalURL() {
                    return this.isWithSheme ? `clash://install-config?url=${encodeURIComponent(this.url)}` : this.url;
                },
                shorternFinalURL() {
                    return this.finalURL ? shortenText(this.finalURL, 120) : "";
                }
            },
            methods: {
                handleGoToURL() {
                    confirmOpenExternal(this.url);
                },
                async updateQrcode() {
                    try {
                        this.src = await qrcode.toDataURL(this.finalURL);
                    } catch (_error) {
                        /* An invalid or empty URL leaves the previous QR image unchanged. */
                    }
                }
            },
            mounted() {
                this.updateQrcode();
            }
        }),
        renderQRCodeView,
        "2c37fa0d"
    );

    const ServerPage = defineComponent(
        vueComponent({
            inject: homeWorkflowInjection,
            setup: useRouteScroll,
            data: workflow.data,
            watch: workflow.watch,
            components: { draggable, ConfigView: ProfileEditor, RuleView: RuleEditor, QRCodeView, Hint },
            directives: {
                focus: {
                    updated(element, binding) {
                        if (binding.value) element.focus();
                    }
                }
            },
            computed: {
                /** @returns {string} */
                clashPath() {
                    return this.$store.state.app.clashPath;
                },
                pfs() {
                    return this.$store.state.app.profiles;
                },
                confData() {
                    return this.$store.state.app.confData;
                },
                profilesPath() {
                    return this.$store.state.app.profilesPath;
                },
                profilesRecovery() {
                    return this.$store.state.app.profilesRecovery;
                },
                ...Vuex.mapGetters(["clashAxiosClient"]),
                ...workflow.computed,
                labels() {
                    return getLanguage();
                },
                profileRecoveryState() {
                    return this.profilesRecovery || this.pfs.recovery;
                }
            },
            methods: {
                closeProfileEditor() {
                    this.editProfileName = "";
                    this.editProfileType = -1;
                },
                handleProfileCardKeydown(/** @type {KeyboardEvent} */ event, /** @type {number} */ index) {
                    if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
                    event.preventDefault();
                    this.handleProfileClick(index);
                },
                ...Vuex.mapActions({
                    changeProfiles: "CHANGE_PROFILES",
                    reorderProfiles: "REORDER_PROFILES",
                    changeProfilesIndex: "CHANGE_PROFILES_INDEX",
                    changeProfile: "CHANGE_PROFILE",
                    patchProfile: "PATCH_PROFILE",
                    appendProfile: "APPEND_PROFILE",
                    deleteProfile: "DELETE_PROFILE"
                }),
                ...workflow.methods
            },
            beforeRouteEnter: workflow.beforeRouteEnter,
            beforeRouteLeave: workflow.beforeRouteLeave,
            beforeUnmount: workflow.beforeUnmount
        }),
        renderServerPage,
        "820f0efe"
    );

    return ServerPage;
}

module.exports = { createServerPage };
