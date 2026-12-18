"use strict";

// Serialized exclusively into the fixture's private world. This reads the real
// Vue tree without enabling DevTools or adding compatibility fields to instances.
function installProbeAccess() {
    const container = () => document.querySelector("#app");
    const isVue3 = () => Boolean(container()?.__vue_app__);
    const vnodeOf = (vm) => vm?.$?.subTree || vm?._vnode;
    const root = () => (isVue3() ? container()._vnode?.component?.proxy : container()?.__vue__);
    function childVnodes(node) {
        const result = [];
        if (Array.isArray(node?.children)) result.push(...node.children);
        if (node?.ssContent) result.push(node.ssContent);
        return result.filter((value) => value && typeof value === "object");
    }
    function children(vm) {
        if (!isVue3()) return vm?.$children || [];
        const result = [],
            seen = new Set();
        function visit(node) {
            if (!node || seen.has(node)) return;
            seen.add(node);
            if (node.component) {
                if (node.component.proxy) result.push(node.component.proxy);
                return;
            }
            for (const child of childVnodes(node)) visit(child);
        }
        visit(vnodeOf(vm));
        return [...new Set(result)];
    }
    function components(vm = root(), visited = new Set()) {
        if (!vm || visited.has(vm)) return [];
        visited.add(vm);
        return [vm, ...children(vm).flatMap((child) => components(child, visited))];
    }
    function componentFor(element) {
        if (!element) return undefined;
        if (!isVue3()) return element.__vue__;
        // Match actual mounted vnode roots; the last matching nested component
        // owns the element when wrappers share the same DOM root.
        return (
            components()
                .filter((vm) => vm.$el === element)
                .at(-1) ||
            components()
                .filter((vm) => vm.$el?.nodeType === 1 && vm.$el.contains(element))
                .at(-1)
        );
    }
    const scope = (vm) => vm?.$options?.__scopeId || vm?.$options?._scopeId;
    const uid = (vm) => vm?.$?.uid ?? vm?._uid;
    const hasProp = (vm, name) =>
        Array.isArray(vm?.$options.props)
            ? vm.$options.props.includes(name)
            : Boolean(vm?.$options.props && Object.hasOwn(vm.$options.props, name));
    function nodes(vm) {
        const result = [],
            seen = new Set();
        function visit(node) {
            if (!node || typeof node !== "object" || seen.has(node)) return;
            seen.add(node);
            if (!isVue3()) result.push(node);
            else {
                const props = node.props || {},
                    instance = node.component?.proxy;
                const on = Object.fromEntries(
                    Object.entries(props)
                        .filter(([key]) => /^on[A-Z]/.test(key))
                        .map(([key, value]) => [key.slice(2).toLowerCase(), value])
                );
                const callback = props["onUpdate:modelValue"] || props.onChange || props.onChanged || props.onSelect;
                let model;
                if (instance && callback) {
                    const property = ["modelValue", "index", "on", "value", "list", "object"].find((key) =>
                        Object.hasOwn(props, key)
                    );
                    const label = instance.$el?.closest?.(".item")?.firstElementChild?.textContent?.trim();
                    if (property)
                        model = {
                            expression:
                                props.settingKey ||
                                `${scope(instance) || instance.$options.name}/${node.key || label || result.length}`,
                            value: props[property],
                            callback
                        };
                }
                result.push({
                    elm: node.el,
                    data: { on, model },
                    componentInstance: instance,
                    componentOptions: { listeners: on },
                    native: node
                });
            }
            for (const child of childVnodes(node)) visit(child);
            if (node.component) visit(node.component.subTree);
            if (node.componentInstance) visit(node.componentInstance._vnode);
        }
        visit(vnodeOf(vm));
        return result;
    }
    globalThis.__CFW_PROBE__ = { isVue3, root, children, components, componentFor, scope, uid, hasProp, nodes };
}

module.exports = { installProbeAccess };
