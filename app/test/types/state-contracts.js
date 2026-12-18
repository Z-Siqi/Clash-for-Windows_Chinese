// @ts-check
"use strict";

const { ApplicationActions } = require("../../main/src/renderer/features/application-state/actions");

/** @param {import("../../main/src/renderer/features/application-state/actions").ApplicationActionDependencies} dependencies */
function checkApplicationActions(dependencies) {
    const owner = new ApplicationActions(dependencies);
    owner.getParserLogPath();
    // @ts-expect-error Log filenames are fixed application capabilities, never arbitrary paths.
    owner.logPath("arbitrary.log");
    const invalidPaths = { ...dependencies, paths: { join: () => 1 } };
    // @ts-expect-error Path composition must produce a filesystem path.
    new ApplicationActions(invalidPaths);
}

/** @param {import("../../main/src/renderer/features/application-state/profile-state-transitions").ProfileState} state */
function checkProfileTransitions(state) {
    const {
        ProfileStateTransitions
    } = require("../../main/src/renderer/features/application-state/profile-state-transitions");
    const owner = new ProfileStateTransitions();
    owner.select(state, { index: 0 });
    // @ts-expect-error A selection index must remain numeric.
    owner.select(state, { index: "0" });
    // @ts-expect-error Every profile keeps its persisted file identity.
    owner.append(state, { profile: { name: "missing file identity" } });
}

/** @param {import("../../main/src/renderer/features/application-state/cached-state-publication").CachePublicationDependencies} dependencies */
function checkCachedPublication(dependencies) {
    const {
        CachedStatePublication
    } = require("../../main/src/renderer/features/application-state/cached-state-publication");
    new CachedStatePublication(dependencies);
    const invalidKeys = {
        ...dependencies,
        persistence: { ...dependencies.persistence, keys: { ...dependencies.persistence.keys, IS_TUN: 1 } }
    };
    // @ts-expect-error Persistent preference keys must be strings.
    new CachedStatePublication(invalidKeys);
    // @ts-expect-error Missing cache groups cannot publish a preference.
    new CachedStatePublication({ ...dependencies, persistence: {} });
}

/** @param {import("../../main/src/renderer/features/application-state/application-state-transitions").StateTransitionDependencies} dependencies */
function checkStateTransitions(dependencies) {
    const {
        ApplicationStateTransitions
    } = require("../../main/src/renderer/features/application-state/application-state-transitions");
    const { connectionStatus } = require("../../main/src/renderer/features/application-state/status");
    new ApplicationStateTransitions({ ...dependencies, statuses: connectionStatus });
    const invalidStatuses = { ...dependencies, statuses: { CONNECTED: 1, DISCONNECTED: 0 } };
    // @ts-expect-error Connection statuses retain actual production Symbol identities.
    new ApplicationStateTransitions(invalidStatuses);
    // @ts-expect-error Timers must provide both scheduling and cancellation ownership.
    new ApplicationStateTransitions({ ...dependencies, timers: { schedule: dependencies.timers.schedule } });
}

module.exports = { checkApplicationActions, checkProfileTransitions, checkCachedPublication, checkStateTransitions };
