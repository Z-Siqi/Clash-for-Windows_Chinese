// @ts-check
"use strict";

const { ProfileStateTransitions } = require("./profile-state-transitions");
const { ApplicationStateTransitions } = require("./application-state-transitions");

/** @typedef {import("./application-state-transitions").StateTransitionDependencies} StateTransitionDependencies */
/** @typedef {{path: StateTransitionDependencies["paths"], connectionStatus: StateTransitionDependencies["statuses"], schedule?: StateTransitionDependencies["timers"]["schedule"], cancelSchedule?: StateTransitionDependencies["timers"]["cancel"]}} MutationDependencies */

/** @param {MutationDependencies} dependencies */
function createAppMutationOwner({
    path,
    connectionStatus,
    schedule = (callback, delay) => setTimeout(callback, delay),
    cancelSchedule = (handle) => clearTimeout(handle)
}) {
    const owner = new ApplicationStateTransitions({
        paths: path,
        statuses: connectionStatus,
        timers: { schedule, cancel: cancelSchedule }
    });
    return {
        mutations: { ...owner.bindings(), ...new ProfileStateTransitions().bindings() },
        dispose: () => owner.dispose()
    };
}

/** @param {MutationDependencies} dependencies */
function createAppMutations(dependencies) {
    return createAppMutationOwner(dependencies).mutations;
}

module.exports = { createAppMutations, createAppMutationOwner };
