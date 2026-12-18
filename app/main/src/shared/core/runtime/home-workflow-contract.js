// @ts-check
"use strict";

// Home-scoped Vue injection names; no ambient instance or hierarchy lookup.
const homeWorkflowInjection = Object.freeze({
    homeState: { from: "cfwHomeState" },
    homeOperations: { from: "cfwHomeOperations" }
});

module.exports = { homeWorkflowInjection };
