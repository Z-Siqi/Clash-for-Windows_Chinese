// @ts-check
"use strict";

const { defineComponent: vueComponent } = require("vue");
const { dialogBindings } = require("../../core/ui/dialog-focus");
const { render } = require("./profile-sections-view.template.html");
const { sections, sectionNames, openSection, applySection, removeSection } = require("./profile-section-policy");

/** @typedef {import("./profile-section-policy").Definition} Definition */
/** @typedef {import("./profile-policy-types").ProfileConfig} Profile */

/** @param {import("../../core/ui/component-contract").PageBase & {yaml:typeof import("yaml")}} dependencies */
function createProfileSections({ defineComponent, getLanguage, yaml }) {
    return defineComponent(
        vueComponent({
            props: { config: { type: /** @type {import("vue").PropType<Profile>} */ (Object), required: true } },
            emits: ["change", "close"],
            data() {
                return {
                    draft: /** @type {ReturnType<typeof openSection>|null} */ (null),
                    returnTo: /** @type {HTMLElement|null} */ (null),
                    message: "",
                    invalid: "",
                    confirming: false
                };
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                titles() {
                    return {
                        sniffer: this.labels.profileSectionSniffer(),
                        geodata: this.labels.profileSectionGeo(),
                        lan: this.labels.profileSectionLan(),
                        listeners: this.labels.profileSectionListeners(),
                        "proxy-providers": this.labels.profileSectionProxy(),
                        "rule-providers": this.labels.profileSectionRule()
                    };
                },
                hint() {
                    switch (this.draft?.section.key) {
                        case "lan":
                            return this.labels.profileSectionLanHint();
                        case "geodata":
                            return this.labels.profileSectionGeoHint();
                        case "sniffer":
                            return this.labels.profileSectionSnifferHint();
                        case "listeners":
                            return this.labels.profileSectionListenerHint();
                        default:
                            return this.labels.profileSectionProviderHint();
                    }
                },
                menu() {
                    return sections.map((section) => ({ section, names: sectionNames(this.config, section.key) }));
                }
            },
            methods: {
                dialogBindings,
                clearError() {
                    this.invalid = "";
                    this.message = "";
                    this.confirming = false;
                },
                /** @param {Event} event @param {Definition} section @param {string|null} existing */
                edit(event, section, existing) {
                    this.clearError();
                    try {
                        this.draft = openSection(this.config, section, existing, yaml);
                        this.returnTo = /** @type {HTMLElement} */ (event.currentTarget);
                        this.focusField();
                    } catch {
                        this.message = this.labels.profileInvalidYaml();
                    }
                },
                focusField() {
                    this.$nextTick(() => {
                        const form = /** @type {HTMLElement|undefined} */ (this.$refs.form);
                        const field = /** @type {HTMLElement|null|undefined} */ (
                            form?.querySelector(
                                this.invalid ? '[aria-invalid="true"]' : "input:enabled,select,textarea"
                            )
                        );
                        field?.focus();
                    });
                },
                close() {
                    const { confirming, draft, returnTo } = this;
                    this.clearError();
                    if (confirming) return;
                    if (!draft) return this.$emit("close");
                    this.draft = null;
                    this.returnTo = null;
                    this.$nextTick(() => {
                        const back = /** @type {HTMLElement|undefined} */ (this.$refs.back);
                        (returnTo?.isConnected ? returnTo : back)?.focus();
                    });
                },
                accept() {
                    if (!this.draft) return;
                    this.clearError();
                    const result = applySection(this.config, this.draft, yaml);
                    if (!result.config) {
                        this.invalid = result.invalid;
                        this.message =
                            this.invalid === "name"
                                ? this.labels.profileSectionName()
                                : this.invalid === "port"
                                  ? this.labels.invalidPort()
                                  : this.labels.invalidProfileOption({ field: this.invalid });
                        this.focusField();
                        return;
                    }
                    this.$emit("change", result.config);
                    this.close();
                },
                remove() {
                    if (!this.draft || this.draft.existing === null) return;
                    if (!this.confirming) {
                        this.clearError();
                        this.confirming = true;
                        return;
                    }
                    this.clearError();
                    const result = removeSection(this.config, this.draft.section.key, this.draft.existing);
                    if (!result) {
                        this.message = this.labels.profileSectionInUse();
                        return;
                    }
                    this.$emit("change", result);
                    this.close();
                }
            }
        }),
        render,
        // Both profile forms use the same scoped field grid and modal header.
        "f638b328"
    );
}
module.exports = { createProfileSections };
