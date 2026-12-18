"use strict";

const { createHomeWorkflowCapabilities } = require("../../main/src/renderer/features/home/workflow-capabilities");
const capabilities = new WeakMap();

function homeWorkflow(owner = { proxyBusy: false }) {
    if (!capabilities.has(owner)) {
        if (!owner.invalidateProfileRefresh) owner.invalidateProfileRefresh = () => {};
        capabilities.set(owner, createHomeWorkflowCapabilities(owner));
    }
    const { cfwHomeState, cfwHomeOperations } = capabilities.get(owner);
    return { homeState: cfwHomeState, homeOperations: cfwHomeOperations };
}

function homeProvider(owner = { proxyBusy: false }) {
    homeWorkflow(owner);
    return capabilities.get(owner);
}

module.exports = { homeWorkflow, homeProvider };
