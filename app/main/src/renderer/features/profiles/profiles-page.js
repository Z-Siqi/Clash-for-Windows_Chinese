// @ts-check
"use strict";

const { createProfilesPageOptions } = require("./profiles-page-options");
const { useRouteScroll } = require("../../core/ui/use-route-scroll");
const { dialogBindings } = require("../../core/ui/dialog-focus");
const { reorderByKey, composing } = require("../../core/ui/keyboard-navigation");
/** @type {typeof import("vue").defineComponent} */
const vueComponent = require("vue").defineComponent;

const { render: renderQRCodeView } = require("./qrcode-view.template.html");

const { render: renderProfilesPage } = require("./profiles-page.template.html");

const { homeWorkflowInjection } = require("../../../shared/core/runtime/home-workflow-contract");

/** @param {import("./profile-view-contracts").ProfilesPageDependencies} dependencies */
function createProfilesPage(dependencies) {
    const {
        defineComponent,
        Vuex,
        getLanguage,
        draggable,
        ProfileEditor,
        RuleEditor,
        Hint,
        qrcode,
        shortenText,
        confirmOpenExternal
    } = dependencies;
    const options = createProfilesPageOptions(dependencies);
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
                dialogBindings,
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

    const ProfilesPage = defineComponent(
        vueComponent({
            inject: homeWorkflowInjection,
            setup: useRouteScroll,
            data: options.data,
            watch: options.watch,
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
                profileSelectionUnconfirmed() {
                    return (
                        this.$store.state.app.profileSelectionUnconfirmed || this.profileStatus?.phase === "unconfirmed"
                    );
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
                ...options.computed,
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
                    if (event.target !== event.currentTarget || composing(event) || this.profileSwitchBlocked) return;
                    reorderByKey(event, this.profiles, index, (items) => {
                        this.profiles = items;
                    });
                    if (
                        event.defaultPrevented ||
                        event.altKey ||
                        event.ctrlKey ||
                        event.metaKey ||
                        event.shiftKey ||
                        event.repeat ||
                        !["Enter", " "].includes(event.key)
                    )
                        return;
                    event.preventDefault();
                    this.handleProfileClick(index);
                },
                ...Vuex.mapActions({
                    changeProfiles: "CHANGE_PROFILES",
                    reorderProfiles: "REORDER_PROFILES",
                    changeProfile: "CHANGE_PROFILE",
                    patchProfile: "PATCH_PROFILE",
                    appendProfile: "APPEND_PROFILE",
                    deleteProfile: "DELETE_PROFILE"
                }),
                ...options.methods
            },
            beforeRouteEnter: options.beforeRouteEnter,
            beforeRouteLeave: options.beforeRouteLeave,
            beforeUnmount: options.beforeUnmount
        }),
        renderProfilesPage,
        "820f0efe"
    );

    return ProfilesPage;
}

module.exports = { createProfilesPage };
