"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeShortcutController } = require("../../main/src/renderer/features/home/shortcut-controller");

function pending() {
    let resolve;
    const promise = new Promise((answer) => {
        resolve = answer;
    });
    return { promise, resolve };
}

function fixture() {
    const records = [],
        handlers = {},
        requests = [];
    const owner = new HomeShortcutController({
        state: {
            read: () => "Control+F9",
            busy: () => false,
            handler: (action, callback) => {
                handlers[action] = callback;
            },
            restore: async (...args) => records.push(["restore", ...args])
        },
        registration: {
            bind: () => {
                const wait = pending();
                requests.push(wait);
                return wait.promise;
            }
        },
        warn: async () => records.push(["warn"])
    });
    return { owner, records, handlers, requests };
}

test("a delayed shortcut result cannot replace a newer confirmed callback", async () => {
    const item = fixture();
    const first = item.owner.rebind("Control+F9", "", () => item.records.push("old"), "shortcutTun");
    const second = item.owner.rebind("Control+F10", "Control+F9", () => item.records.push("new"), "shortcutTun");
    item.requests[1].resolve({ success: true });
    assert.equal(await second, true);
    item.requests[0].resolve({ success: true });
    assert.equal(await first, false);
    item.handlers.shortcutTun();
    assert.deepEqual(item.records, ["new"]);
});

test("teardown prevents late shortcut publication and error feedback", async () => {
    for (const success of [true, false]) {
        const item = fixture();
        const operation = item.owner.rebind("Control+F9", "Control+F8", () => {}, "shortcutTun");
        item.owner.dispose();
        item.requests[0].resolve({ success, shortcut: "Control+F8" });
        assert.equal(await operation, false);
        assert.deepEqual(item.records, []);
        assert.deepEqual(item.handlers, {});
    }
});
