// @ts-check
"use strict";

const { prepareProfile } = require("./prepare-profile");
const { reviewCompatibility } = require("./profile-compatibility");

/**
 * Read the saved startup profile using the destination core's TUN settings.
 * Scripts can have side effects, so only the real activation may run them.
 * @param {"clash"|"mihomo"} core
 * @param {{
 *   state: Pick<import("vue").ComponentCustomProperties["$store"]["state"]["app"],"profiles"|"profilesPath"|"settings"|"isMixinEnable"|"isTunEnable"|"tunSettings"|"clashPath">,
 *   platform:string,
 *   repository:Pick<import("./profile-document-session").DocumentRepository,"readProfile">,
 *   buildTunConfig:(settings:import("../../core/storage/application-settings").TunSettings,platform:string,core:string)=>import("./profile-policy-types").ProfileConfig,
 *   labels:import("../../../shared/core/i18n/language").TranslationClient
 * } & Pick<import("./prepare-profile").PreparationDependencies,"hash"|"yaml"|"path">} dependencies
 */
async function reviewCoreChange(core, dependencies) {
    const { state, platform, repository, labels, buildTunConfig, yaml, hash, path } = dependencies;
    const { profiles, profilesPath, settings, clashPath } = state;
    const entry = profiles.files[profiles.index];
    if (!entry?.time) return [];
    const script = state.isMixinEnable && Number(settings.mixinType) === 1 && Boolean(settings.mixinCode);
    try {
        const source = await repository.readProfile(profilesPath, entry.time);
        const { config, replaced } = await prepareProfile(
            {
                source,
                profile: {},
                settings,
                tunConfig: state.isTunEnable ? buildTunConfig(state.tunSettings, platform, core) : null,
                mixinEnabled: state.isMixinEnable && !script
            },
            { yaml, hash, path, clashPath }
        );
        const { errors, warnings } = reviewCompatibility(config, core, platform, labels);
        if (script) warnings.unshift(labels.coreReviewScript());
        if (core === "mihomo" && replaced?.length)
            warnings.push(labels.tunOverrideWarning({ fields: replaced.join(", ") }));
        return [...errors, ...warnings];
    } catch {
        return [labels.coreReviewUnavailable()];
    }
}
module.exports = { reviewCoreChange };
