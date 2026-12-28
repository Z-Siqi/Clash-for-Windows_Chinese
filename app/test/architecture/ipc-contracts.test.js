"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { auditIpcTree, inspectIpcSource } = require("../../../scripts/check-ipc-contracts");
const { checkIpcReference } = require("../../../scripts/generate-ipc-reference");

const filename = path.resolve(__dirname, "../../main/src/renderer/features/example.js");
const catalog = 'const {IPC_CHANNELS: Channels}=require("../../shared/core/ipc/contracts");';
const inspect = (source) => inspectIpcSource(`${catalog}\n${source}`, filename);

test("all authored IPC uses the shared catalog with the correct direction and method", () => {
    assert.deepEqual(
        auditIpcTree().flatMap((result) => result.errors),
        []
    );
    checkIpcReference();
});

test("Home IPC listener forwarding is scoped to the event owner, receiver and methods", () => {
    const root = path.resolve(__dirname, "../../main/src/renderer/features/home");
    const owner = path.join(root, "event-subscriptions.js");
    const source =
        "function wire(ipcRenderer,key,listener){this.ipc=ipcRenderer;this.ipc.on(key,listener);this.ipc.removeListener(key,listener);}";
    assert.deepEqual(inspectIpcSource(source, owner).errors, []);
    assert.equal(inspectIpcSource(source, path.join(root, "other.js")).errors.length, 2);
    for (const method of ["ipcRenderer.on", "this.ipc.send", "this.ipc.invoke"]) {
        assert.equal(inspectIpcSource(source.replace("this.ipc.on", method), owner).errors.length, 1);
    }
});

test("application registration permits the activity forwarder but checks other IPC at the same receiver", () => {
    const file = path.resolve(__dirname, "../../main/src/main/entry/register-application-capabilities.js");
    const inspectMain = (source) => inspectIpcSource(catalog + source, file);
    const forward =
        "const transport={handle(key, operation){ipcMain.handle(key, (...args)=>activity.run(()=>operation(...args)));}};";
    assert.deepEqual(inspectMain(forward).errors, []);
    const expected = inspectMain(forward + "ipcMain.handle(Channels.WINDOW,callback);");
    assert.deepEqual(expected.errors, []);
    assert.deepEqual(
        expected.sites.map((site) => site.channel),
        ["window"]
    );
    for (const source of [
        forward + 'ipcMain.handle("unexpected",callback);',
        forward + "ipcMain.handle(Channels.SPEED_UPDATE_WIN,callback);",
        forward + "ipcMain.on(Channels.WINDOW,callback);",
        forward + "ipcMain.handle(key,callback);",
        forward.replace("handle(key, (...args)", 'handle("unexpected", (...args)'),
        forward.replace("handle(key, (...args)", "handle(other, (...args)"),
        forward.replace("handle(key, (...args)", "handle(Channels.SPEED_UPDATE_WIN, (...args)"),
        forward.replace("handle(key, operation)", "setup(key, operation)")
    ])
        assert.ok(inspectMain(source).errors.length, source);
    assert.ok(inspectIpcSource(forward, path.join(path.dirname(file), "other.js")).errors.length);
});

test("the IPC AST guard follows transport and method aliases instead of matching strings", () => {
    for (const source of [
        'const bus=ipcRenderer; bus.invoke("window","close");',
        'const {ipcRenderer:bus}=require("electron"); bus.on("new-private-event",()=>{});',
        'const {invoke:request}=ipcRenderer; request("window","close");',
        'const request=ipcRenderer.invoke.bind(ipcRenderer); request("window","close");',
        'ipcRenderer.invoke.call(ipcRenderer,"window","close");',
        'ipcRenderer.invoke.apply(ipcRenderer,["window","close"]);',
        "ipcRenderer.invoke.apply(ipcRenderer,args);",
        'ipcRenderer.invoke.bind(ipcRenderer,"window");',
        'function forward(bus,channel){bus.on(channel,()=>{});} forward(ipcRenderer,"private");',
        'const forward=(bus,channel)=>bus.on(channel,()=>{}); forward(ipcRenderer,"private");',
        'function forward({bus}){bus.on("private",()=>{});} forward({bus:ipcRenderer});',
        'const box={bus:ipcRenderer}; box.bus.on("private",()=>{});',
        'const direct=require("electron")["ipcRenderer"]; direct.on("private",()=>{});',
        'const send=sendRenderer; send("new-private-event");',
        'let channel=Channels.WINDOW; channel="private"; ipcRenderer.invoke(channel);',
        'const IPC_CHANNELS={WINDOW:"window"}; ipcRenderer.invoke(IPC_CHANNELS.WINDOW);',
        "ipcRenderer.on(Channels.WINDOW,()=>{});",
        'ipcRenderer.send(Channels.WINDOW,"close");',
        'ipcRenderer[operation](Channels.WINDOW,"close");',
        "ipcRenderer[operation](Channels.TUN_CHANGED,true);"
    ])
        assert.ok(inspect(source).errors.length, source);
});

test("the indicator allows one update listener and one literal show invoke only", () => {
    const file = path.resolve(__dirname, "../../main/src/preload/speed-indicator.js");
    const declaration =
        'const {ipcRenderer}=require("electron");const IPC_CHANNELS=Object.freeze({WINDOW_CONTROL:"window-control",SPEED_UPDATE_WIN:"speed-update-win"});';
    const listen = "ipcRenderer.on(IPC_CHANNELS.SPEED_UPDATE_WIN,callback);";
    const show = 'ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONTROL,"show");';
    const valid = declaration + listen + show;
    assert.deepEqual(inspectIpcSource(valid, file).errors, []);
    for (const source of [
        valid.replace('WINDOW_CONTROL:"window-control"', 'SPEED_UPDATE_WIN:"speed-update-win"'),
        valid.replace('WINDOW_CONTROL:"window-control"', 'WINDOW_CONTROL:"window"'),
        valid.replace("WINDOW_CONTROL:", 'APP:"app",WINDOW_CONTROL:'),
        valid.replace('"show"', '"hide"'),
        valid.replace('"show"', '"show-or-hide"'),
        valid.replace('"show"', '"show","extra"'),
        valid.replace('"show"', "method"),
        valid.replace("invoke", "send"),
        valid.replace(".on(", ".invoke("),
        valid + listen,
        valid + show,
        declaration + listen,
        declaration + show
    ])
        assert.ok(inspectIpcSource(source, file).errors.length, source);
});

test("named aliases and finite maps work while ordinary EventEmitter events stay independent", () => {
    for (const source of [
        'const bus=ipcRenderer; const channel=Channels.WINDOW; bus.invoke(channel,"close");',
        'const {invoke:request}=ipcRenderer; request(Channels.WINDOW,"close");',
        'const request=ipcRenderer.invoke.bind(ipcRenderer); request(Channels.WINDOW,"close");',
        'ipcRenderer.invoke.call(ipcRenderer,Channels.WINDOW,"close");',
        'ipcRenderer.invoke.apply(ipcRenderer,[Channels.WINDOW,"close"]);',
        "const channels={one:Channels.APP_EXIT,two:Channels.NATIVE_THEME_UPDATED}; ipcRenderer.on(channels[key],()=>{});",
        "const channel=flag?Channels.MIXIN_CHANGED:Channels.TUN_CHANGED; ipcRenderer.send(channel,true);",
        'socket.on("message",()=>{}); window.webContents.on("dom-ready",()=>{});'
    ])
        assert.deepEqual(inspect(source).errors, [], source);
});

test("a wrapper cannot borrow one named caller as permission for a different raw caller", () => {
    const result = inspect(
        'function forward(bus,channel){bus.invoke(channel);} forward(ipcRenderer,Channels.WINDOW); forward(ipcRenderer,"private");'
    );
    assert.ok(result.errors.length);
});
