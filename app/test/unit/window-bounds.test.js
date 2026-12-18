"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { DashboardWindowBounds, validBounds } = require("../../main/src/main/features/window/window-bounds");

const displays = [
    { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { bounds: { x: -1600, y: 0, width: 1600, height: 900 } }
];
const rectangle = { x: -1400, y: 30, width: 900, height: 700 };
function dashboard() {
    const window = new EventEmitter();
    let bounds = { x: 100, y: 100, width: 850, height: 603 };
    let maximized = false;
    let fullScreen = false;
    let destroyed = false;
    return Object.assign(window, {
        getNormalBounds: () => bounds,
        setBounds: (value) => {
            bounds = value;
        },
        isMaximized: () => maximized,
        isFullScreen: () => fullScreen,
        maximize: () => {
            maximized = true;
        },
        setFullScreen: (value) => {
            fullScreen = value;
        },
        isDestroyed: () => destroyed,
        destroy: () => {
            destroyed = true;
            window.emit("closed");
        }
    });
}
async function fixture(t, initial) {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-bounds-test-"));
    t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, "Clash for Windows-window-bounds.json");
    if (initial !== undefined) await fs.promises.writeFile(file, initial);
    const errors = [];
    const owner = new DashboardWindowBounds({
        fs,
        path,
        file,
        screen: { getAllDisplays: () => displays },
        onError: (e) => errors.push(e)
    });
    await owner.load();
    return { owner, file, errors };
}

test("restores reachable negative coordinates and rejects invalid or inaccessible geometry", () => {
    assert.deepEqual(validBounds(rectangle, displays), { ...rectangle, isMaximized: false, isFullScreen: false });
    for (const candidate of [
        { ...rectangle, x: -5000 },
        { ...rectangle, y: -100 },
        { ...rectangle, width: 10 },
        { ...rectangle, x: NaN },
        { ...rectangle, height: Infinity }
    ])
        assert.equal(validBounds(candidate, displays), undefined);
});

test("restores the legacy dashboard record and preserves other window records", async (t) => {
    const other = { x: 1, y: 2, width: 200, height: 300 };
    const f = await fixture(t, JSON.stringify({ 1: { ...rectangle, isMaximized: true }, 2: other }));
    const window = dashboard();
    f.owner.attach(window);
    assert.deepEqual(window.getNormalBounds(), rectangle);
    assert.equal(window.isMaximized(), true);
    window.setBounds({ ...rectangle, x: -1300 });
    window.emit("move");
    window.destroy();
    const replacement = dashboard();
    f.owner.attach(replacement);
    assert.equal(replacement.getNormalBounds().x, -1300);
    assert.equal(window.listenerCount("move"), 0);
    await f.owner.flush();
    const persisted = JSON.parse(await fs.promises.readFile(f.file, "utf8"));
    assert.deepEqual(persisted["2"], other);
    assert.equal(persisted["1"].x, -1300);
    assert.equal(persisted["1"].isMaximized, true);
    assert.deepEqual(f.errors, []);
    f.owner.dispose();
});

test("ordered writes retain the newest geometry and ignore retired windows", async (t) => {
    const f = await fixture(t);
    const window = dashboard();
    f.owner.attach(window);
    for (let i = 0; i < 30; i++) {
        window.setBounds({ ...rectangle, x: -1400 + i });
        window.emit("resize");
    }
    const replacement = dashboard();
    f.owner.attach(replacement);
    window.setBounds(rectangle);
    window.emit("move");
    await f.owner.flush();
    assert.equal(JSON.parse(await fs.promises.readFile(f.file, "utf8"))["1"].x, -1371);
    assert.equal(replacement.getNormalBounds().x, -1371);
    f.owner.dispose();
});

test("malformed legacy files are preserved", async (t) => {
    const f = await fixture(t, "{broken");
    const window = dashboard();
    f.owner.attach(window);
    window.emit("maximize");
    await f.owner.flush();
    assert.equal(await fs.promises.readFile(f.file, "utf8"), "{broken");
    assert.equal(f.errors.length, 1);
    f.owner.dispose();
});
