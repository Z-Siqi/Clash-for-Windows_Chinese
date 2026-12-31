"use strict";

// Runs in the private browser world against the fixture's temporary profile.
// Native effects are replaced by main.js/native-boundaries.js, not by the UI.
async function verifyInteractionAudit(
    platform,
    verifyProxyNodeSelection,
    waitForAuditCondition,
    waitForConnectionCopy
) {
    const root = globalThis.__CFW_PROBE__.root();
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const tick = async () => {
        await root.$nextTick();
        if (root.$store._actions.FLUSH_SETTINGS) await root.$store.dispatch("FLUSH_SETTINGS");
        await root.$nextTick();
        await wait(35);
    };
    const result = { General: [], Proxies: [], Profiles: [], Logs: [], Connections: [], Settings: [], models: [] };
    function assert(value, label) {
        if (!value) throw Error(`Interaction audit: ${label}`);
    }
    function components(parent = root) {
        return [parent, ...globalThis.__CFW_PROBE__.children(parent).flatMap((child) => components(child))];
    }
    const home = components().find((vm) => vm.$options.name === "landing-page");
    assert(home, "home component");
    const settingsBefore = JSON.parse(JSON.stringify(home.settings));
    const originalRestart = home.handlerRestartClash;
    // Core process compatibility and restart ordering are verified separately;
    // the browser walk checks the controls without relaunching its own fixture.
    home.handlerRestartClash = async () => true;
    const nodes = (vm) => globalThis.__CFW_PROBE__.nodes(vm);
    function functions(handler) {
        if (Array.isArray(handler)) return handler.flatMap(functions);
        if (handler?.fns) return functions(handler.fns);
        return typeof handler === "function" ? [handler] : [];
    }
    function action(vm, name, event) {
        for (const node of nodes(vm))
            for (const type of event ? [event] : ["click", "contextmenu"]) {
                const handlers = [
                    ...functions(node.data?.on?.[type]),
                    ...functions(node.componentOptions?.listeners?.[type])
                ];
                if (handlers.some((fn) => fn === vm[name] || String(fn).includes(name))) return { node, type };
            }
        // A native Vue3 settings guard closes over the original listener. Match
        // the real visible row, then dispatch its DOM event through that guard.
        const rows = {
            handleEditBypass: /^(Bypass Domain|绕过域\/网络)/,
            handleEditPACContent: /^(PAC Content|PAC 内容)/,
            handleEditMixinYAML: /^YAML$/,
            handleEditMixinJS: /^JavaScript$/,
            handleEditChildProcess: /^(Processes|启动其他应用)/,
            handleEditSSIDStrategy: /^(Strategy|策略)/,
            handleSelectInterface: /^(Interface Name|接口名称)/,
            handleChooseProfilePath: /^(Folder Path|文件夹路径)/,
            handlerClearFakeIPCache: /^(Fake IP Cache|Fake IP 缓存)/,
            handleGenerateUUIDSecret: /^(Core Secret|核心Secret)/
        };
        if (vm.$el?.matches?.(".main-setting-view")) {
            const element =
                name === "handleReset"
                    ? vm.$el.querySelector(".title .btns .btn")
                    : rows[name]
                      ? [...vm.$el.querySelectorAll(".item")]
                            .find((row) => rows[name].test(row.firstElementChild?.textContent.trim() || ""))
                            ?.querySelector(".hint")
                      : null;
            if (element) return { node: { elm: element }, type: "click" };
        }
        const icons = {
            openCmdWithProxy: "terminal",
            isInterfacesVisible: "device_hub",
            handleShowDNSQueryDialog: "dns",
            handleShowScriptTestDialog: "play_arrow",
            handlePreviewCurrentPayload: "memory",
            handleEditMixin: "settings",
            isTunSettingsVisible: "settings"
        };
        if (icons[name]) {
            const candidates = [...vm.$el.querySelectorAll(".icon")].filter(
                (item) => item.textContent.trim() === icons[name]
            );
            const element = name === "handleEditMixin" ? candidates.at(-1) : candidates[0];
            if (element) return { node: { elm: element }, type: "click" };
        }
    }
    async function fire(vm, name, event) {
        globalThis.__cfwAuditStage = `action/${name}`;
        const binding = action(vm, name, event);
        assert(binding?.node.elm?.dispatchEvent, `rendered binding ${name}`);
        binding.node.elm.dispatchEvent(
            new MouseEvent(binding.type, {
                bubbles: true,
                cancelable: true,
                button: binding.type === "contextmenu" ? 2 : 0
            })
        );
        await tick();
    }
    function activePlugin() {
        // Dialog plugins have their own Vue roots and are not children of #app.
        for (const element of [...document.querySelectorAll(".no-esc")].reverse()) {
            let vm = globalThis.__CFW_PROBE__.componentFor(element);
            while (vm) {
                if (
                    vm.isShow === true &&
                    [
                        "CodeView",
                        "SelectPlugin",
                        "InputView",
                        "ScriptView",
                        "DNSView",
                        "AlertView",
                        "DiffView",
                        "MenuView"
                    ].includes(vm.$options.name)
                )
                    return vm;
                vm = vm.$parent;
            }
        }
    }
    async function dismiss() {
        for (let count = 0; count < 5; count++) {
            const plugin = activePlugin();
            if (!plugin) break;
            if (plugin.handleCancel) await plugin.handleCancel();
            else if (plugin.cancel) await plugin.cancel();
            else throw Error(`Interaction audit: no cancel for ${plugin.$options.name}`);
            await tick();
        }
    }
    async function open(vm, method, page, expected) {
        await fire(vm, method);
        assert(expected ? document.querySelector(expected) : activePlugin(), `${method} opens its interaction`);
        result[page].push(method);
        await dismiss();
    }
    async function navigate(label, selector) {
        globalThis.__cfwAuditStage = `page/${selector}`;
        await dismiss();
        const menu = [...document.querySelectorAll(".main-main-menu li.item")].find((item) =>
            label.test(item.innerText)
        );
        assert(menu, `navigation ${label}`);
        menu.click();
        await wait(200);
        await tick();
        const element = document.querySelector(selector);
        const scopes = {
            ".main-general-view": "data-v-357ec510",
            "#main-server-view": "data-v-820f0efe",
            "#main-proxy-view": "data-v-0729f95b",
            ".main-setting-view": "data-v-fc0cd1de",
            ".main-log-view": "data-v-6acd51f2",
            ".main-connection-view": "data-v-39b270f2"
        };
        const vm = components().find((candidate) => globalThis.__CFW_PROBE__.scope(candidate) === scopes[selector]);
        assert(vm && element, `page ${selector}`);
        return vm;
    }
    async function settle() {
        const busy = () => home.proxyBusy || components(home).some((vm) => vm.autoLaunchPending || vm.allowLanLoading);
        // Flush model-triggered Home watchers before checking their operation state.
        await tick();
        for (let attempt = 0; attempt < 120 && busy(); attempt++) await wait(25);
        if (busy()) {
            // Report only fixed flags. A dialog or controller response may contain user data.
            const flags = [
                home.proxyOperation === "mode" && "mode",
                !!home.profileApplyCount && "applying",
                !!home.modeWritePending && "writing",
                !!activePlugin() && "dialog",
                home.profileActivation?.phase === "unknown" && "unknown"
            ].filter(Boolean);
            assert(false, `asynchronous setting operation completes (${flags.join(", ")})`);
        }
        await tick();
    }
    async function models(vm, prefix, visited = new Set()) {
        // Controls appear conditionally after switching another setting. Rescan
        // until every currently reachable model has been exercised.
        for (let pass = 0; pass < 3; pass++) {
            const current = nodes(vm).filter((node) => node.data?.model && node.componentInstance);
            for (const node of current) {
                const expression = node.data.model.expression;
                let child = node.componentInstance;
                const identity = `${prefix}/${expression}/${child.$options.name || globalThis.__CFW_PROBE__.scope(child)}`;
                globalThis.__cfwAuditStage = `model/${identity}`;
                if (visited.has(identity) || child._isDestroyed || child.$?.isUnmounted) continue;
                visited.add(identity);
                const value = node.data.model.value;
                // These confirmation branches were exercised by ui-regressions
                // with both locales and the native confirmation boundary.
                if (
                    /allowRemoteProfileParsers|allowHttpExternalLinks|Allow Remote JavaScript|Allow HTTP Links|允许远程 JavaScript|允许浏览器打开 HTTP/.test(
                        expression
                    )
                )
                    continue;
                if (child.$options.name === "SelectView") {
                    const original = child.index;
                    const count = child.items.length;
                    const live = () =>
                        nodes(vm).find(
                            (candidate) =>
                                candidate.data?.model?.expression === expression &&
                                candidate.componentInstance?.$options.name === "SelectView"
                        )?.componentInstance;
                    for (let index = 0; index < count; index++) {
                        child = live();
                        if (!child) break;
                        child.$el.children[index].click();
                        await settle();
                        assert(child.index === index, `selection ${identity}/${index}`);
                        await models(vm, prefix, visited);
                    }
                    child = live();
                    if (child) child.$el.children[original ?? 0]?.click();
                    else node.data.model.callback(value);
                    await settle();
                } else if (globalThis.__CFW_PROBE__.hasProp(child, "on") && child.$el?.click && child.handleClick) {
                    child.$el.click();
                    await settle();
                    assert(child.on === !value, `switch ${identity}`);
                    await models(vm, prefix, visited);
                    child.$el.click();
                    await settle();
                } else if (child.handleTextChange && child.handleBlur) {
                    const input = child.$el.querySelector("input");
                    if (!input) continue;
                    const initial = input.value;
                    const changed = input.type === "number" ? "16" : "fixture-value";
                    input.value = changed;
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    input.dispatchEvent(new Event("blur"));
                    await tick();
                    assert(!child.validationError, `input ${identity}`);
                    assert(String(child.value) === changed, `input updates its setting ${identity}`);
                    input.value = initial;
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    input.dispatchEvent(new Event("blur"));
                    await tick();
                } else if (child.$options.name === "EditListView" && !child.disabled) {
                    const original = child.list.length;
                    child.$el.querySelector(".btn-add").click();
                    await tick();
                    assert(child.list.length === original + 1, `add ${identity}`);
                    const input = child.$el.querySelectorAll("input")[original];
                    input.value = "fixture.test";
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    await tick();
                    assert(child.list[original] === "fixture.test", `edit ${identity}`);
                    [...child.$el.querySelectorAll(".btn-remove")].at(-1).click();
                    await tick();
                    assert(child.list.length === original, `remove ${identity}`);
                } else if (child.$options.name === "EditObjectView" && !child.disabled) {
                    const key = "fixture.audit.test";
                    const input = child.$el.querySelector("input[placeholder]");
                    assert(input, `object key field ${identity}`);
                    input.value = key;
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    await tick();
                    await fire(child, "handleAddItem");
                    assert(Object.hasOwn(child.object, key), `object add ${identity}`);
                    const remove = [...child.$el.querySelectorAll(".item")]
                        .find((item) => item.textContent.includes(key))
                        ?.querySelector(".btn-remove");
                    assert(remove, `object remove control ${identity}`);
                    remove.click();
                    await tick();
                    assert(!Object.hasOwn(child.object, key), `object remove ${identity}`);
                } else if (child.$options.name === "key-capture") {
                    const input = child.$el.querySelector("input");
                    input.click();
                    for (const [key, keyCode] of [
                        ["Control", 17],
                        ["F12", 123],
                        ["Enter", 13]
                    ])
                        input.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true }));
                    await tick();
                    assert(child.shortcut === "Control+F12", `shortcut capture ${identity}`);
                    child.$emit("change", value || "");
                    await tick();
                } else continue;
                result.models.push(identity);
            }
        }
    }
    async function verifyEditorFields(graphics) {
        const toolbar = graphics.$el.querySelector(".floating");
        for (const method of ["newProxy", "newGroup"]) {
            graphics[method]();
            await tick();
            const dialog = graphics.$el.querySelector("#main-append-proxy-view");
            const fields = dialog.querySelector(".form-scroll");
            const header = dialog.querySelector(".form-header");
            const actions = header.querySelector(".btns");
            const traffic = document.querySelector(".main-clash-traffic-view").getBoundingClientRect();
            assert(!toolbar.offsetHeight, "the underlying toolbar cannot spill into the window title bar");
            // At 200% zoom the minimum window leaves 255 CSS pixels beside the sidebar.
            dialog.style.width = "255px";
            const narrow = header.getBoundingClientRect();
            const buttons = actions.getBoundingClientRect();
            const heading = header.querySelector("h2").getBoundingClientRect();
            const help = header.querySelector(".form-help").getBoundingClientRect();
            dialog.style.removeProperty("width");
            assert(
                heading.top >= narrow.top &&
                    heading.right <= buttons.left &&
                    buttons.right <= narrow.right &&
                    Math.max(buttons.bottom, heading.bottom) <= help.top &&
                    help.bottom <= narrow.bottom,
                "the narrow editor fits the title, actions and required-field hint without overlap"
            );
            const title = header.getBoundingClientRect();
            const before = actions.getBoundingClientRect();
            assert(
                Math.abs(title.bottom - traffic.bottom) <= 0.5 &&
                    Math.abs(title.left - traffic.right) <= 0.5 &&
                    before.left > title.left + title.width / 2 &&
                    before.right <= title.right &&
                    before.top >= title.top &&
                    before.bottom <= title.bottom,
                "editor actions sit at the top right and the divider lines up with the traffic panel"
            );
            const name = fields.querySelector('[name="name"]');
            assert(name.required && name.closest("label").querySelector(".required-mark"), "visible name requirement");
            if (method === "newProxy") {
                assert(fields.querySelector('[name="password"]').type === "text", "node password is editable as text");
                const type = fields.querySelector('[name="type"]');
                type.value = "vless";
                type.dispatchEvent(new Event("change", { bubbles: true }));
                await tick();
                const uuid = fields.querySelector('[name="uuid"]');
                assert(uuid.type === "text" && getComputedStyle(uuid).webkitTextSecurity === "none", "visible UUID");
                fields.scrollTop = fields.scrollHeight;
                await tick();
                const after = actions.getBoundingClientRect();
                assert(fields.scrollTop > 0, "the long node form scrolls independently");
                assert(
                    before.top === after.top &&
                        before.right === after.right &&
                        fields.getBoundingClientRect().top >= title.bottom &&
                        Math.abs(fields.getBoundingClientRect().bottom - dialog.getBoundingClientRect().bottom) <= 0.5,
                    "only the fields scroll below the fixed header, with no footer covering the last row"
                );
            }
            actions.querySelector(".confirm").click();
            await tick();
            const message = dialog.querySelector('[role="alert"]').getBoundingClientRect();
            assert(
                actions.getBoundingClientRect().top === before.top &&
                    message.top >= title.bottom &&
                    message.bottom <= fields.getBoundingClientRect().top,
                "validation keeps the header in place and the message clear of the fields"
            );
            assert(
                name.getAttribute("aria-invalid") === "true" &&
                    document.activeElement === name &&
                    getComputedStyle(name).outlineStyle !== "none" &&
                    name.getBoundingClientRect().top >= fields.getBoundingClientRect().top,
                "the first missing field is visible, highlighted and focused"
            );
            actions.querySelector(".cancel").click();
            await tick();
            assert(!dialog.isConnected && toolbar.offsetHeight, "cancel closes the draft and restores the toolbar");
        }
    }
    async function tunDraftRoundTrip(general, view) {
        const stored = root.$store.state.app.tunSettings;
        const original = stored == null ? stored : JSON.parse(JSON.stringify(stored));
        const cached = localStorage.getItem("tunSettings");
        const key = "fixture.audit.test";
        try {
            const children = globalThis.__CFW_PROBE__.components(view);
            const list = children.find(
                (child) => child.$options.name === "EditListView" && child.list === view.nameServers
            );
            const object = children.find(
                (child) => child.$options.name === "EditObjectView" && child.object === view.nameserverPolicy
            );
            assert(list && object, "TUN list/object controls mounted");
            const input = list.$el.querySelector("input");
            input.value = "9.9.9.9";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await tick();
            assert(view.nameServers[0] === "9.9.9.9", "DNS list updates its draft through DOM input");
            const addKey = object.$el.querySelector("input[placeholder]");
            addKey.value = key;
            addKey.dispatchEvent(new Event("input", { bubbles: true }));
            await tick();
            await fire(object, "handleAddItem");
            const row = [...object.$el.querySelectorAll(".item")].find((item) => item.textContent.includes(key));
            assert(row, "nameserver policy draft row");
            const value = row.querySelector("input");
            value.value = "1.1.1.1";
            value.dispatchEvent(new Event("input", { bubbles: true }));
            await tick();
            assert(view.nameserverPolicy[key] === "1.1.1.1", "nameserver policy updates its draft");
            view.$el.querySelectorAll(".btns > .btn")[2].click();
            await settle();
            const saved = JSON.parse(localStorage.getItem("tunSettings"));
            assert(
                saved.nameServers[0] === "9.9.9.9" && saved.nameserverPolicy[key] === "1.1.1.1",
                "Save persists list and object drafts"
            );
            await fire(general, "isTunSettingsVisible");
            const reopened = globalThis.__CFW_PROBE__
                .children(general)
                .find((child) => child.$options.name === "TunSettingsView");
            assert(
                reopened.nameServers[0] === "9.9.9.9" && reopened.nameserverPolicy[key] === "1.1.1.1",
                "reopen reads saved list/object settings"
            );
            const reopenedList = globalThis.__CFW_PROBE__
                .components(reopened)
                .find((child) => child.$options.name === "EditListView" && child.list === reopened.nameServers);
            const edited = reopenedList.$el.querySelector("input");
            edited.value = "8.8.4.4";
            edited.dispatchEvent(new Event("input", { bubbles: true }));
            await tick();
            reopened.$emit("close");
            await settle();
            assert(
                JSON.parse(localStorage.getItem("tunSettings")).nameServers[0] === "9.9.9.9",
                "Cancel discards an unsaved DNS draft"
            );
            result.General.push("TUN/list-object/save/reopen/cancel");
        } finally {
            general.isTunSettingsVisible = false;
            root.$store.commit("SET_TUN_SETTINGS", { settings: original });
            await settle();
            if (cached === null) localStorage.removeItem("tunSettings");
            else localStorage.setItem("tunSettings", cached);
            assert(
                JSON.stringify(root.$store.state.app.tunSettings) === JSON.stringify(original),
                "TUN fixture settings restored"
            );
        }
    }
    try {
        const general = await navigate(/General|主页/i, ".main-general-view");
        const originalCore = general.settings.proxyCore;
        general.settings.proxyCore = "clash";
        await tick();
        for (const method of [
            "handleEditMixedPort",
            "handleEditBindAddress",
            "handleEditLogLevel",
            "openCmdWithProxy",
            "handleEditMixin",
            "handleShowDNSQueryDialog",
            "handleShowScriptTestDialog",
            "handlePreviewCurrentPayload",
            "installService"
        ]) {
            if (action(general, method)) await open(general, method, "General");
            else
                assert(
                    false,
                    `General ${method}; scope ${globalThis.__CFW_PROBE__.scope(general)}, method ${typeof general[method]}, event nodes ${nodes(general).filter((node) => node.data?.on).length}`
                );
        }
        for (const node of nodes(general).filter((node) =>
            globalThis.__CFW_PROBE__.hasProp(node.componentInstance, "on")
        )) {
            const child = node.componentInstance;
            if (child.disabled || child.loading) continue;
            const original = child.on;
            child.$el.click();
            await settle();
            assert(child.on === !original, "General toggle applies: " + child.$el.closest(".item")?.innerText);
            child.$el.click();
            await settle();
            result.General.push("toggle/apply/restore");
        }
        if (platform === "win32") {
            await fire(general, "installTapDevice");
            assert(document.querySelector(".cfw-tap-dialog"), "TAP management opens");
            const tap = globalThis.__CFW_PROBE__
                .children(general)
                .find(
                    (vm) =>
                        globalThis.__CFW_PROBE__.hasProp(vm, "installed") &&
                        globalThis.__CFW_PROBE__.hasProp(vm, "busy")
                );
            assert(tap, "TAP dialog component");
            for (const index of [0, 1, 0]) {
                tap.$el.querySelectorAll(".cfw-tap-actions button")[index].click();
                await tick();
                assert(
                    tap.busy && tap.$el.querySelector("footer button").disabled,
                    "TAP Close disabled while native setup runs"
                );
                tap.$el.querySelector("footer button").click();
                tap.$el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
                tap.$el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
                await tick();
                assert(general.isTapManagementVisible, "TAP cannot close during setup");
                await settle();
                assert(general.tapInstalled === (index === 0), "TAP installation status after native completion");
            }
            result.General.push("TAP/install/uninstall/busy-close");
            const customize = tap.$el.querySelectorAll(".cfw-tap-actions button")[2];
            customize.click();
            await tick();
            assert(activePlugin(), "TAP customization form");
            await dismiss();
            await settle();
            tap.$el.querySelector("footer button").click();
            await tick();
            assert(!document.querySelector(".cfw-tap-dialog"), "TAP Close after completion");
            result.General.push("TAP/customize/close");
        } else {
            assert(
                !action(general, "installTapDevice") && !document.querySelector(".cfw-tap-dialog"),
                "Windows TAP controls stay hidden"
            );
            assert(
                (await general.installTapDevice()) === false && !general.isTapManagementVisible,
                "unsupported TAP operation is rejected"
            );
            result.General.push("TAP/unsupported-platform");
        }
        for (const property of ["isTunSettingsVisible", "isInterfacesVisible", "isResetDNSSettingsVisible"]) {
            if (property === "isResetDNSSettingsVisible" && !general.isMacOS) continue;
            const binding =
                nodes(general).find((node) =>
                    ["click", "contextmenu"].some((type) =>
                        functions(node.data?.on?.[type]).some((fn) => String(fn).includes(property))
                    )
                ) || action(general, property)?.node;
            assert(
                binding,
                `General nested entry ${property}; launching ${general.isLaunching}; icons ${[...general.$el.querySelectorAll(".icon")].map((item) => item.textContent.trim()).join(",")}`
            );
            const type = functions(binding.data?.on?.contextmenu).some((fn) => String(fn).includes(property))
                ? "contextmenu"
                : "click";
            binding.elm.dispatchEvent(
                new MouseEvent(type, { bubbles: true, cancelable: true, button: type === "contextmenu" ? 2 : 0 })
            );
            await tick();
            assert(general[property] === true, `General nested view ${property}`);
            const view = globalThis.__CFW_PROBE__.children(general).find(
                (child) =>
                    child.$options.name ===
                    {
                        isTunSettingsVisible: "TunSettingsView",
                        isInterfacesVisible: "InterfacesView",
                        isResetDNSSettingsVisible: "ResetDNSSettingsView"
                    }[property]
            );
            assert(view?.$el?.nodeType === 1, `rendered ${property}`);
            await models(view, property);
            if (property === "isTunSettingsVisible") await tunDraftRoundTrip(general, view);
            else view.$emit("close");
            general[property] = false;
            await tick();
            result.General.push(property);
        }
        const settings = await navigate(/Settings|设置/i, ".main-setting-view");
        general.settings.proxyCore = originalCore;
        await settle();
        const editorMethods = [
            "handleEditBypass",
            "handleEditPACContent",
            "handleEditMixinYAML",
            "handleEditMixinJS",
            "handleEditUnsafeURLs",
            "handleEditHeaders",
            "handleEditChildProcess",
            "handleEditActionScripts",
            "handleEditSSIDStrategy",
            "handleEditProfileParsers"
        ];
        for (const method of editorMethods) {
            settings.settings.systemProxyTypeIndex = method === "handleEditPACContent" ? 1 : 0;
            settings.settings.mixinType = method === "handleEditMixinJS" ? 1 : 0;
            await settle();
            const supported =
                method === "handleEditPACContent"
                    ? platform === "win32"
                    : method === "handleEditBypass"
                      ? platform !== "linux"
                      : true;
            if (supported) await open(settings, method, "Settings", ".main-code-view");
            else assert(!action(settings, method), "unsupported Settings action stays hidden: " + method);
        }
        for (const method of ["handleSelectInterface", "handleFetchCurrentSSID", "handleReset"])
            await open(settings, method, "Settings");
        await models(settings, "Settings");
        // Cover the alternate PAC and JS Mixin branches, then restore defaults.
        settings.settings.systemProxyTypeIndex = 1;
        settings.settings.mixinType = 1;
        await tick();
        await models(settings, "Settings/PAC/JS");
        for (const method of [
            "handleChooseDefaultIcon",
            "handleChooseSystemProxytOnIcon",
            "handleChooseProfilePath",
            "handleSelectTrayScriptPath",
            "handleOpenGUILog",
            "handleOpenGUIDataFolder",
            "handleOpenActionScriptsConsoleFile",
            "handleOpenConsoleFile",
            "handleGenerateUUIDSecret",
            "handleQuit",
            "handlerClearFakeIPCache"
        ]) {
            if (!action(settings, method)) continue;
            await fire(settings, method);
            await dismiss();
            result.Settings.push(method);
        }
        const profiles = await navigate(/Profiles|配置/i, "#main-server-view");
        const remoteIndex = Math.max(
            0,
            profiles.profiles.findIndex((profile) => profile.url)
        );
        const accepted = await profiles.patchProfile({
            time: profiles.profiles[remoteIndex].time,
            patch: { homeWeb: "https://example.test/" }
        });
        assert(
            accepted === true && profiles.profiles[remoteIndex].homeWeb === "https://example.test/",
            "fixture profile metadata is saved"
        );
        await tick();
        const card = profiles.$el.querySelectorAll(".list-item")[remoteIndex];
        assert(card, "profile fixture card");
        card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
        await tick();
        let menu = activePlugin();
        assert(menu?.$options.name === "MenuView", "profile right-click menu");
        const entries = menu.items.filter((item) => !item.hide && !item.disabled).map((item) => item.text);
        menu.handleCancel();
        for (const text of entries) {
            globalThis.__cfwAuditStage = `profile-menu/${text}`;
            const currentCard = profiles.$el.querySelectorAll(".list-item")[remoteIndex];
            assert(currentCard, `profile card remains available for ${text}`);
            currentCard.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
            await tick();
            menu = activePlugin();
            const item = [...menu.$el.querySelectorAll(".item.clickable")].find((element) =>
                element.innerText.trim().endsWith(text)
            );
            assert(item, `profile menu item ${text}`);
            item.click();
            await tick();
            // readDiff crosses IPC before opening its selector. Do not advance
            // to another menu while that previous interaction is still opening.
            if (text === "Diff")
                await waitForAuditCondition(
                    () => activePlugin()?.$options.name === "SelectPlugin",
                    "Diff selector opens"
                );
            const graphics = globalThis.__CFW_PROBE__
                .children(profiles)
                .find((child) => globalThis.__CFW_PROBE__.hasProp(child, "profileName") && child.$el?.nodeType === 1);
            if (graphics) {
                if (graphics.proxy2group) {
                    const original = graphics.conf;
                    graphics.conf = {
                        proxies: [{ name: "Drag Node", type: "http", server: "127.0.0.1", port: 1234 }],
                        "proxy-groups": [
                            { name: "Drag Source", type: "select", proxies: ["DIRECT"] },
                            { name: "Drag Target", type: "select", proxies: [] }
                        ],
                        rules: ["MATCH,Drag Target"]
                    };
                    await tick();
                    const sources = globalThis.__CFW_PROBE__
                        .children(graphics)
                        .filter((child) => child._sortable && child.$attrs.group?.pull === "clone");
                    const target = globalThis.__CFW_PROBE__
                        .children(graphics)
                        .find((child) => child.realList === graphics.conf["proxy-groups"][1].proxies);
                    assert(sources.length === 3 && target, "all mounted drag sources and destination");
                    assert(
                        target.$el.getBoundingClientRect().height >= 36 &&
                            target.$el.dataset.dropLabel &&
                            target.$el.childElementCount === 0,
                        "an empty group has a usable drop area without a sortable placeholder"
                    );
                    for (const [source, index] of [
                        [sources[0], 0],
                        [sources[0], 1],
                        [sources[1], 0],
                        [sources[2], 0]
                    ]) {
                        const originalList = source.realList;
                        const item = source.$el.children[index];
                        const clone = item.cloneNode(true);
                        const event = {
                            item,
                            clone,
                            oldIndex: index,
                            newIndex: target.realList.length,
                            from: source.$el,
                            to: target.$el,
                            pullMode: "clone"
                        };
                        // Drive the installed Sortable callbacks with real DOM
                        // nodes, including Vue.Draggable's source clone lifecycle.
                        source._sortable.option("onStart")(event);
                        source.$el.insertBefore(clone, item);
                        target.$el.appendChild(item);
                        target._sortable.option("onAdd")(event);
                        source._sortable.option("onRemove")(event);
                        source._sortable.option("onEnd")(event);
                        await tick();
                        assert(source.realList === originalList, "clone retains the source collection");
                        assert(
                            target.realList.every((member) => typeof member === "string"),
                            "drag inserts string names"
                        );
                    }
                    assert(
                        JSON.stringify(target.realList) ===
                            JSON.stringify(["DIRECT", "REJECT", "Drag Source", "Drag Node"]),
                        "all drag names reach the group"
                    );
                    assert(target.$el.children.length === target.realList.length, "dragged group renders all members");
                    await verifyEditorFields(graphics);
                    graphics.conf = original;
                    await tick();
                    result.Profiles.push("drag/nodes/groups/builtins");
                } else if (graphics.editRule) {
                    await waitForAuditCondition(() => !graphics.loading, "rule editor is ready");
                    graphics.editRule(null);
                    await tick();
                    const dialog = graphics.$el.querySelector("#modal-template .modal-container");
                    const input = dialog.querySelector("#rule-content");
                    input.value = "long-preview.".repeat(40) + "test";
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    dialog.querySelector(".rule-floating-ok").click();
                    await settle();
                    const bounds = dialog.getBoundingClientRect();
                    assert(
                        bounds.top >= 30 && bounds.bottom <= innerHeight && dialog.querySelector('[role="alert"]'),
                        "a long rule preview and validation message fit below the title bar"
                    );
                    dialog.querySelector(".rule-floating-cancel").click();
                    await settle();
                }
                await models(graphics, "Profiles/editor");
                graphics.$emit("cancel");
            }
            const qr = globalThis.__CFW_PROBE__
                .children(profiles)
                .find((child) => child.$options.name === "QRCodeView");
            if (qr) {
                await wait(100);
                assert(qr.src.startsWith("data:image/png"), "QR image");
                qr.$el.querySelector(".btn").click();
                await tick();
                qr.$emit("hide");
            }
            const selection = activePlugin();
            if (selection?.$options.name === "SelectPlugin" && (text === "Diff" || /Parser|解析/.test(text))) {
                selection.$el.querySelector(".btns .btn")?.click();
                await tick();
                await waitForAuditCondition(
                    () => activePlugin()?.$options.name === (text === "Diff" ? "DiffView" : "CodeView"),
                    `nested ${text} editor`
                );
                assert(
                    activePlugin()?.$options.name === (text === "Diff" ? "DiffView" : "CodeView"),
                    `nested ${text} editor`
                );
            }
            await dismiss();
            await settle();
            result.Profiles.push(text);
        }
        const logs = await navigate(/Logs|日志/i, ".main-log-view");
        logs.parseLog({
            level: "info",
            message: "fixture audit",
            fields: [{ key: "rAddr", value: "fixture.audit.test:443" }]
        });
        await tick();
        const log = logs.$el.querySelector(".log-item");
        assert(log, "log row");
        log.click();
        await tick();
        assert(logs.showDetailItemIDs.length > 0, "log details expand");
        log.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
        await tick();
        menu = activePlugin();
        assert(menu?.$options.name === "MenuView", "log context menu");
        menu.$el.querySelector(".item.clickable").click();
        await tick();
        await models(logs, "Logs");
        const pauseButton = logs.$el.querySelector(".button-on, .button-off");
        pauseButton.click();
        await tick();
        assert(logs.isPaused, "pause logs");
        logs.$el.querySelector(".button-clear").click();
        await tick();
        assert(logs.listData.length === 0, "clear paused logs");
        pauseButton.click();
        await tick();
        assert(!logs.isPaused, "resume logs");
        result.Logs.push("details", "context-copy", "style/level", "clear", "pause/resume");
        const connections = await navigate(/Connections|连接/i, ".main-connection-view");
        await wait(150);
        connections.$el.querySelector("input").click();
        await tick();
        assert(connections.isShowTypeFilter, "connection filter opens");
        const commonFields = [
            "sourceIP",
            "destinationIP",
            "host",
            "processPath",
            "network",
            "type",
            "sourcePort",
            "destinationPort",
            "dnsMode",
            "rule",
            "rulePayload",
            "chains"
        ];
        const mihomoFields = [
            "sniffHost",
            "providerChains",
            "inboundName",
            "inboundIP",
            "inboundPort",
            "process",
            "uid",
            "remoteDestination",
            "sourceGeoIP",
            "destinationGeoIP",
            "sourceIPASN",
            "destinationIPASN",
            "dscp",
            "specialProxy",
            "specialRules",
            "rematchName"
        ];
        const priorCore = connections.settings.proxyCore;
        for (const core of ["mihomo", "clash"]) {
            connections.settings.proxyCore = core;
            await tick();
            const expected = core === "mihomo" ? commonFields.concat(mihomoFields) : commonFields;
            const filters = [...connections.$el.querySelectorAll("[data-connection-field]")];
            assert(filters.length === expected.length, core + " connection filter count");
            if (core === "clash") assert(connections.filterTypeIndex === 0, "retire Mihomo-only selection");
            for (const [index, filter] of filters.entries()) {
                const key = expected[index];
                assert(filter.dataset.connectionField === key && filter.textContent.trim(), core + " filter " + key);
                filter.scrollIntoView({ block: "nearest" });
                filter.click();
                await tick();
                assert(
                    connections.filterTypeIndex === index && connections.viewQuery().field === key,
                    core + " selected filter " + key
                );
            }
            result.Connections.push(core + " filter fields");
        }
        connections.settings.proxyCore = priorCore;
        connections.isShowTypeFilter = false;
        await tick();
        const row = nodes(connections).find((node) =>
            functions(node.data?.on?.click).some((fn) => String(fn).includes("handleItemSelected"))
        );
        assert(row?.elm, "connection row");
        row.elm.click();
        await tick();
        const details = globalThis.__CFW_PROBE__
            .children(connections)
            .find((child) => child.$options.name === "ConnectionInfoView");
        assert(details?.$el.querySelector(".content-list"), "connection details");
        const copy = await waitForConnectionCopy(connections, details, waitForAuditCondition);
        assert(copy, "connection copy");
        copy.click();
        details.$emit("close");
        await tick();
        for (const method of ["handleSwitchPauseStatus", "handleCloseAllConnections"]) {
            await fire(connections, method);
            result.Connections.push(method);
        }
        await fire(connections, "handleSwitchPauseStatus");
        for (const label of connections.$el.querySelectorAll(".label")) {
            label.click();
            await tick();
        }
        result.Connections.push("details/copy", "sort/reverse");
        const proxies = await navigate(/Proxies|代理/i, "#main-proxy-view");
        proxies.settings.showProxyFilter = true;
        await tick();
        // Drive all four legacy modes, then verify the Mihomo branch hides Script.
        proxies.settings.proxyCore = "clash";
        await tick();
        for (const button of proxies.$el.querySelectorAll("#main-mode-switcher .btn")) {
            button.click();
            await settle();
            assert(button.classList.contains("selected"), "proxy mode selection");
            result.Proxies.push("mode");
        }
        const rule = [...proxies.$el.querySelectorAll("#main-mode-switcher .btn")].find((button) =>
            /Rule|规则/i.test(button.textContent)
        );
        rule.click();
        await settle();
        proxies.settings.proxyCore = "mihomo";
        await tick();
        assert(proxies.$el.querySelectorAll("#main-mode-switcher .btn").length === 3, "Mihomo hides Script mode");
        assert(proxies.proxies.length > 0, "proxy groups");
        await fire(proxies, "handleFilterIconClick");
        await tick();
        assert(proxies.isShowFilter, "proxy filter");
        proxies.filterKeyword = "[";
        await tick();
        proxies.filterKeyword = "";
        for (let index = 0; index < proxies.proxyInMode.length; index++) {
            const group = proxies.proxyInMode[index];
            await proxies.switchVisible(index);
            await tick();
            if (!proxies.showSecIdxs.includes(index)) await proxies.switchVisible(index);
            await tick();
            const proxyNode = nodes(proxies).find((node) =>
                functions(node.data?.on?.contextmenu).some((fn) => String(fn).includes("handleProxyRightClick"))
            );
            if (proxyNode?.elm) {
                proxyNode.elm.dispatchEvent(
                    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
                );
                await tick();
                assert(activePlugin(), "proxy context menu");
                await dismiss();
            }
            await proxies.startLatencyTest(group.name, index);
            await tick();
            const section = [...proxies.$el.querySelectorAll("[data-proxy-group]")].find(
                (candidate) => candidate.getAttribute("data-proxy-group") === group.name
            );
            const navigator = proxies.$el.querySelector(".main-proxy-navigator");
            if (navigator && navigator.offsetWidth === 20) {
                const scroll = section.parentElement;
                const list = section.querySelector(".proxy-list").getBoundingClientRect();
                const edge = scroll.getBoundingClientRect().left + scroll.clientWidth;
                const limit = navigator.getBoundingClientRect().left;
                assert(Math.abs(edge - list.right - 20) <= 0.5, "proxy grid keeps a single mini list gutter");
                assert(Math.abs(edge - limit - 24) <= 0.5, "collapsed proxy index follows the scrollbar");
                for (const item of section.querySelectorAll(".proxy-section-right, .proxy-item"))
                    assert(item.getBoundingClientRect().right <= limit + 0.5, "proxy index clears group controls");
            }
            const selectable = section?.querySelector(".proxy-item.clickable:not(.selected)");
            if (selectable) await verifyProxyNodeSelection(proxies, selectable, { tick, wait });
            await proxies.switchHideTimeout(group.name);
            await proxies.switchHideTimeout(group.name);
            result.Proxies.push(`group/${group.name}/expand/context/test/hide-timeout`);
        }
        // Exercise every contextual branch, including the nested-group scroll
        // action, navigation to filtered connections, and the saved script hook.
        const contextNodes = nodes(proxies).filter((node) =>
            functions(node.data?.on?.contextmenu).some((fn) => String(fn).includes("handleProxyRightClick"))
        );
        const contextNode = contextNodes.find((node) => /Auto/.test(node.elm.textContent)) || contextNodes[0];
        assert(contextNode, "proxy context target");
        contextNode.elm.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
        await tick();
        const contextItems = activePlugin()
            .items.filter((item) => !item.hide && !item.disabled)
            .map((item) => item.text);
        await dismiss();
        for (const text of contextItems) {
            contextNode.elm.dispatchEvent(
                new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
            );
            await tick();
            const item = [...activePlugin().$el.querySelectorAll(".item.clickable")].find((element) =>
                element.textContent.trim().endsWith(text)
            );
            assert(item, `proxy menu ${text}`);
            item.click();
            await tick();
            if (home.$route.path === "/home/connection") {
                assert(home.$route.query.searchText, "proxy opens filtered connections");
                await navigate(/Proxies|代理/i, "#main-proxy-view");
            }
            await dismiss();
            result.Proxies.push(`context/${text}`);
        }
        assert(result.models.length >= 25, "settings and nested models were exercised");
        return {
            counts: Object.fromEntries(Object.entries(result).map(([key, items]) => [key, items.length])),
            checks: result
        };
    } finally {
        await dismiss();
        home.handlerRestartClash = originalRestart;
        await home.saveSettingsObject?.({ obj: settingsBefore });
    }
}

// Serialized with the audit: wait for the expected UI result of a specific
// asynchronous action, with the original assertion retained at its boundary.
async function waitForAuditCondition(confirmed, label, timeoutMs = 3000) {
    const deadline = performance.now() + timeoutMs;
    while (!confirmed()) {
        if (performance.now() >= deadline) throw Error(`Interaction audit: ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

// Selecting a row mounts the modal before the worker returns its details.
// A stale row can leave a visible copy button, so check the selected ID too.
async function waitForConnectionCopy(page, details, wait) {
    const id = page.detailConnectionId;
    const button = () =>
        id &&
        page.detailConnectionId === id &&
        details.connection?.id === id &&
        details.$el.querySelector(".item-value > div");
    await wait(button, "connection copy");
    return button();
}

module.exports = { verifyInteractionAudit, waitForAuditCondition, waitForConnectionCopy };
