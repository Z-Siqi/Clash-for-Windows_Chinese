"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ProfileFileEditor } = require("../../main/src/renderer/features/profiles/profile-file-editor");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture(overrides = {}) {
    const calls = [];
    const repository = {
        readProfile: async (...args) => {
            calls.push(["read", ...args]);
            return "saved";
        },
        writeProfile: async (...args) => {
            calls.push(["write", ...args]);
        },
        openProfile: async (...args) => {
            calls.push(["external", ...args]);
        },
        readDiff: async (...args) => {
            calls.push(["readDiff", ...args]);
            return { initialized: true, base: "base", change: "change" };
        },
        initializeDiff: async (...args) => {
            calls.push(["initialize", ...args]);
            return { initialized: true, base: "new base", change: "new change" };
        },
        writeDiff: async (...args) => {
            calls.push(["writeDiff", ...args]);
        },
        deleteDiff: async (...args) => {
            calls.push(["deleteDiff", ...args]);
        },
        ...overrides
    };
    const labels = new Proxy(
        { makeChangesAndDelete: () => ["edit", "delete"], requestRefreshOption: () => ["refresh", "cancel"] },
        {
            get: (target, key) => target[key] || (() => String(key))
        }
    );
    const feedback = {
        labels: () => labels,
        dialog: async (options) => {
            calls.push(["dialog", options]);
            return { response: 0 };
        }
    };
    const owner = new ProfileFileEditor({ repository, feedback });
    const view = {
        profilesPath: "isolated",
        settings: { editorFontSize: 16 },
        $code: async (options) => {
            calls.push(["code", options]);
            return { code: "accepted" };
        },
        $select: async (options) => {
            calls.push(["select", options]);
            return [0];
        },
        $diff: async (options) => {
            calls.push(["diff", options]);
            return "accepted diff";
        },
        updateSubscription: (...args) => {
            calls.push(["refresh", ...args]);
        }
    };
    return { owner, repository, feedback, view, calls, profile: { time: "one.yml" } };
}

test("raw text editing persists accepted code and external opening bypasses the editor", async () => {
    const f = fixture();
    await f.owner.open(f.view, f.profile);
    assert.deepEqual(f.calls, [
        ["read", "isolated", "one.yml"],
        ["code", { code: "saved", fontSize: 16 }],
        ["write", "isolated", "one.yml", "accepted", undefined, "saved"]
    ]);
    f.calls.length = 0;
    await f.owner.open(f.view, f.profile, true);
    assert.deepEqual(f.calls, [["external", "isolated", "one.yml"]]);
});

test("an unconfirmed save can reopen the exact draft read-only without another write", async () => {
    const f = fixture();
    let writes = 0;
    f.repository.writeProfile = async () => {
        writes++;
        throw Error("changed");
    };
    await f.owner.open(f.view, f.profile);
    assert.equal(writes, 1);
    assert.deepEqual(f.calls.at(-1), ["code", { code: "accepted", fontSize: 16, readOnly: true }]);
    f.calls.length = 0;
    f.feedback.dialog = async () => {
        f.owner.retire(f.view);
        return { response: 0 };
    };
    await f.owner.open(f.view, f.profile);
    assert.equal(writes, 2);
    assert.equal(f.calls.filter(([name]) => name === "code").length, 1);
});

test("a dismissed editor response without code leaves the document untouched", async () => {
    const f = fixture();
    f.view.$code = async () => ({});
    await f.owner.open(f.view, f.profile);
    assert.deepEqual(
        f.calls.map(([name]) => name),
        ["read"]
    );
});

test("raw editor dismissal stays silent and a failed read only reports the failure", async () => {
    const f = fixture();
    f.view.$code = async () => {
        throw Error("dismissed");
    };
    await f.owner.open(f.view, f.profile);
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["read"]
    );
    f.calls.length = 0;
    f.repository.readProfile = async () => {
        throw Error("read failed");
    };
    await f.owner.open(f.view, f.profile);
    assert.deepEqual(f.calls, [["dialog", { message: "profileReadFailed", buttons: ["ok"] }]]);
});

test("Diff edits await durable persistence before requesting refresh of the same profile", async () => {
    const saving = deferred(),
        writing = deferred();
    const f = fixture({
        writeDiff: (...args) => {
            writing.resolve(args);
            return saving.promise;
        }
    });
    const operation = f.owner.diff(f.view, f.profile);
    assert.deepEqual(await writing.promise, ["isolated", "one.yml", "accepted diff"]);
    assert.equal(
        f.calls.some((call) => call[0] === "dialog" || call[0] === "refresh"),
        false
    );
    saving.resolve();
    await operation;
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["readDiff", "select", "diff", "dialog", "refresh"]
    );
    assert.deepEqual(f.calls.at(-1), ["refresh", f.profile, { ignoreSelectAfterUpdated: true }]);
});

test("uninitialized Diff creates its companion snapshot before opening the editor", async () => {
    const f = fixture({ readDiff: async () => ({ initialized: false }) });
    await f.owner.diff(f.view, f.profile);
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["select", "initialize", "diff", "writeDiff", "dialog", "refresh"]
    );
    assert.deepEqual(
        f.calls.find((call) => call[0] === "diff"),
        ["diff", { base: "new base", change: "new change" }]
    );
});

test("route retirement fences late Diff reads and explicit reentry cannot revive an older operation", async () => {
    const reading = deferred();
    const f = fixture({ readDiff: () => reading.promise });
    const operation = f.owner.diff(f.view, f.profile);
    f.owner.retire(f.view);
    f.owner.activate(f.view);
    reading.resolve({ initialized: true, base: "base", change: "change" });
    await operation;
    assert.deepEqual(f.calls, []);
    await f.owner.open(f.view, f.profile, true);
    assert.deepEqual(f.calls, [["external", "isolated", "one.yml"]]);
});

test("a folder change after Diff editing cannot write or request a stale refresh", async () => {
    const editing = deferred(),
        opened = deferred();
    const f = fixture();
    f.view.$diff = () => {
        opened.resolve();
        return editing.promise;
    };
    const operation = f.owner.diff(f.view, f.profile);
    await opened.promise;
    f.view.profilesPath = "other-folder";
    editing.resolve("accepted");
    await operation;
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["readDiff", "select"]
    );
});

test("failed Diff persistence cannot offer refresh or hide the IO failure", async () => {
    const failure = Error("write failed");
    const f = fixture({
        writeDiff: async () => {
            throw failure;
        }
    });
    await assert.rejects(f.owner.diff(f.view, f.profile), failure);
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["readDiff", "select", "diff"]
    );
});

test("Diff deletion requires confirmation and cannot follow a directory change", async () => {
    const f = fixture();
    f.view.$select = async () => [1];
    f.feedback.dialog = async () => ({ response: 1 });
    await f.owner.diff(f.view, f.profile);
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["readDiff", "deleteDiff"]
    );
    assert.deepEqual(f.calls.at(-1), ["deleteDiff", "isolated", "one.yml"]);

    f.calls.length = 0;
    const confirming = deferred(),
        opened = deferred();
    f.feedback.dialog = () => {
        opened.resolve();
        return confirming.promise;
    };
    const operation = f.owner.diff(f.view, f.profile);
    await opened.promise;
    f.view.profilesPath = "other-folder";
    confirming.resolve({ response: 1 });
    await operation;
    assert.deepEqual(
        f.calls.map((call) => call[0]),
        ["readDiff"]
    );
});
