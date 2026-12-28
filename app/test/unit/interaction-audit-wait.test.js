"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { waitForAuditCondition } = require("../fixtures/electron-security-smoke/interaction-audit");
const { createProfilesPageOptions } = require("../../main/src/renderer/features/profiles/profiles-page-options");

test("the serialized audit waits for the real Diff selector after a delayed repository read", async () => {
    let finishRead, cancelSelector;
    let selectorVisible = false;
    const read = new Promise((resolve) => {
        finishRead = resolve;
    });
    const workflow = createProfilesPageOptions({
        profileFiles: { readDiff: () => read },
        getLanguage: () => ({
            initDiffFiles: () => "Initialize",
            diffTitle: () => "Diff",
            diffDescribe: () => "Diff",
            docs: () => "Docs"
        })
    });
    const page = {
        profilesPath: "isolated-profiles",
        $select() {
            selectorVisible = true;
            return new Promise((_, reject) => {
                cancelSelector = reject;
            });
        }
    };
    const operation = workflow.methods.makeDiff.call(page, { time: "one.yml" });
    const cancelled = assert.rejects(operation, (error) => error === undefined);
    const context = vm.createContext({ performance, setTimeout });
    const wait = vm.runInContext(`(${waitForAuditCondition.toString()})`, context);
    let advanced = false;
    const proof = wait(() => selectorVisible, "Diff selector opens").then(() => {
        advanced = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(advanced, false);
    finishRead({ initialized: false });
    await proof;
    assert.equal(selectorVisible, true);
    cancelSelector();
    await cancelled;
});

test("an absent expected interaction fails within the action deadline", async () => {
    const context = vm.createContext({ performance, setTimeout });
    const wait = vm.runInContext(`(${waitForAuditCondition.toString()})`, context);
    await assert.rejects(
        wait(() => false, "Diff selector opens", 25),
        /Interaction audit: Diff selector opens/
    );
});
