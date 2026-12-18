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
