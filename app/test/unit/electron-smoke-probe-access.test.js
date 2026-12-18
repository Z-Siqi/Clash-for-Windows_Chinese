"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { installProbeAccess } = require("../fixtures/electron-security-smoke/probe-access");

test("private Vue3 probes traverse fragment/teleported component owners without patching production instances", () => {
    const element = { nodeType: 1, contains: (candidate) => candidate === element };
    const select = {
        $el: element,
        $options: { name: "SelectView", __scopeId: "data-v-select" },
        $: { uid: 7, subTree: { el: element } }
    };
    const onSelect = () => {};
    const selectNode = {
        el: element,
        component: { proxy: select, subTree: select.$.subTree },
        props: { index: 1, onSelect }
    };
    const root = { $options: { name: "App" }, $: { subTree: { children: [{ children: [selectNode] }] } } };
    const container = { __vue_app__: {}, _vnode: { component: { proxy: root } } };
    const context = vm.createContext({ document: { querySelector: () => container } });
    vm.runInContext(`(${installProbeAccess.toString()})()`, context);
    const probe = context.__CFW_PROBE__;
    assert.equal(probe.root(), root);
    assert.equal(probe.children(root)[0], select);
    assert.equal(probe.componentFor(element), select);
    assert.equal(probe.scope(select), "data-v-select");
    assert.equal(probe.uid(select), 7);
    assert.equal(probe.hasProp({ $options: { props: ["profileName"] } }, "profileName"), true);
    assert.equal(probe.hasProp({ $options: { props: { profileName: String } } }, "profileName"), true);
    assert.equal(probe.hasProp(undefined, "profileName"), false);
    const node = probe.nodes(root).find((item) => item.componentInstance === select);
    assert.equal(node.data.on.select, onSelect);
    assert.equal(node.data.model.value, 1);
    assert.equal(node.native, selectNode);
    assert.equal(Object.hasOwn(select, "$children"), false);
    assert.equal(Object.hasOwn(element, "__vue__"), false);
    assert.equal(Object.hasOwn(selectNode, "data"), false);
});

test("private probes exercise changed events on native list/object controls", () => {
    const onChanged = () => {};
    const list = [];
    const editList = { $options: { name: "EditListView" }, $: { subTree: {} } };
    const editObject = { $options: { name: "EditObjectView" }, $: { subTree: {} } };
    const root = {
        $: {
            subTree: {
                children: [
                    { component: { proxy: editList }, props: { list, onChanged } },
                    { component: { proxy: editObject }, props: { object: {}, onChanged } }
                ]
            }
        }
    };
    const context = vm.createContext({
        document: { querySelector: () => ({ __vue_app__: {}, _vnode: { component: { proxy: root } } }) }
    });
    vm.runInContext(`(${installProbeAccess.toString()})()`, context);
    const models = context.__CFW_PROBE__.nodes(root).filter((node) => node.data.model);
    assert.equal(models.length, 2);
    assert.equal(models[0].data.model.value, list);
    assert.equal(models[0].data.model.callback, onChanged);
    assert.equal(models[1].data.model.callback, onChanged);
});
