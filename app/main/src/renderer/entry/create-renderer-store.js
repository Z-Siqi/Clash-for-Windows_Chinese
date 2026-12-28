// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");

const { createAppState } = require("../features/application-state/state");
const { createAppGetters } = require("../features/application-state/getters");
const { createAppMutationOwner } = require("../features/application-state/mutations");
const { createAppActions } = require("../features/application-state/actions");
const { initialLanguageIndex } = require("../../shared/core/i18n/language");
const { SettingsStateController } = require("../features/application-state/settings-state-controller");
const { ProfilesStateController } = require("../features/application-state/profiles-state-controller");
const { CachedStatePublication } = require("../features/application-state/cached-state-publication");

/**
 * @typedef {Parameters<typeof createAppState>[0] &
 *     Parameters<typeof createAppActions>[0] &
 *     Parameters<typeof createAppMutationOwner>[0] &
 *     Parameters<typeof createAppGetters>[0] & {
 *         cache: import("../../shared/core/storage/json-cache").JsonCache;
 *         modifyState: import("./runtime-types").RuntimeOptions["modifyState"];
 *         systemLanguage?: string;
 *         settingsRepository: import("../features/application-state/settings-state-controller").SettingsRepository;
 *         profilesRepository: import("../features/application-state/profiles-state-controller").ProfileRepository;
 *         cloneDeep?: typeof import("lodash/cloneDeep");
 *         yaml: typeof import("yaml");
 *     }} ModuleDependencies
 */
class RendererAppModule {
    /** @param {ModuleDependencies} deps */
    constructor(deps) {
        const { cache, keys, modifyState, ipcRenderer } = deps;
        if (modifyState.language === -1) {
            modifyState.language = initialLanguageIndex(cache.get("language"), deps.systemLanguage);
            ipcRenderer.invoke(IPC_CHANNELS.CFW_LANGUAGE, modifyState.language);
            modifyState.isTun = cache.get(keys.IS_TUN) === true;
            modifyState.isMixin = cache.get(keys.IS_MIXIN) === true;
        }
        const settings = deps.settingsRepository;
        const profiles = deps.profilesRepository;
        const mutationOwner = createAppMutationOwner(deps);
        const base = mutationOwner.mutations;
        const mutations = {
            ...base,
            SET_PROFILE_SELECTION_UNCONFIRMED: (
                /** @type {import("./runtime-types").AppState} */ state,
                /** @type {boolean} */ value
            ) => {
                state.profileSelectionUnconfirmed = value;
            },
            PUBLISH_PROFILES: (
                /** @type {import("./runtime-types").AppState} */ state,
                /** @type {{profiles:import("../../shared/core/ipc/contracts").ProfileList}} */ { profiles }
            ) => {
                state.profiles = profiles;
                state.profileSelectionUnconfirmed = false;
            }
        };
        const profileController = new ProfilesStateController({
            repository: profiles,
            reduce: (name, state, payload) => {
                // Only the profile actions below enter this queue. Their reducers
                // accept different payloads and validate the selected transition.
                const transition =
                    /** @type {(state:import("../features/application-state/profiles-state-controller").ProfilesState,payload:import("../features/application-state/profiles-state-controller").ProfileMutation)=>void} */ (
                        base[/** @type {keyof typeof base} */ (name)]
                    );
                transition(state, payload);
            }
        });
        const profileActions = Object.fromEntries(
            [
                "LOAD_PROFILES",
                "SAVE_PROFILES",
                "CHANGE_PROFILES",
                "REORDER_PROFILES",
                "CHANGE_PROFILES_INDEX",
                "CHANGE_PROFILE",
                "PATCH_PROFILE",
                "ACCEPT_DOWNLOADED_PROFILE",
                "APPEND_PROFILE",
                "DELETE_PROFILE"
            ].map((name) => [
                name,
                (
                    /** @type {import("../features/application-state/profiles-state-controller").ProfileContext} */ context,
                    /** @type {import("../features/application-state/profiles-state-controller").ProfileMutation} */ payload
                ) => profileController.run(context, name, payload)
            ])
        );
        const settingsController = new SettingsStateController({
            repository: settings,
            clone: deps.cloneDeep || require("lodash/cloneDeep")
        });
        /** @type {Record<string,(context:Parameters<SettingsStateController["run"]>[0],payload:Parameters<SettingsStateController["run"]>[2])=>Promise<unknown>>} */
        const settingsActions = {
            SAVE_SETTINGS_OBJECT: (context, payload) => settingsController.run(context, "replace", payload),
            PATCH_SETTINGS: (context, payload) => settingsController.run(context, "patch", payload),
            LOAD_SETTINGS: (context, payload) => settingsController.run(context, "load", payload),
            FLUSH_SETTINGS: () => settingsController.flush()
        };
        const publication = new CachedStatePublication({
            persistence: { cache, keys },
            mirrors: modifyState,
            transitions: base
        });
        Object.assign(mutations, publication.bindings());
        this.dispose = mutationOwner.dispose;
        this.state = createAppState(deps);
        this.getters = createAppGetters(deps);
        this.mutations = mutations;
        this.actions = { ...createAppActions(deps), ...profileActions, ...settingsActions };
    }
}
/** @param {ModuleDependencies} deps */
function createRendererAppModule(deps) {
    return new RendererAppModule(deps);
}

/** @param {{Vuex:typeof import("vuex"),modules:{app:RendererAppModule}}} options @returns {import("./runtime-types").DashboardStore} */
function createRendererStore({ Vuex, modules }) {
    return Vuex.createStore({ modules });
}

module.exports = { RendererAppModule, createRendererAppModule, createRendererStore };
