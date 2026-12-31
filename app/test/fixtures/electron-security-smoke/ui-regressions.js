"use strict";

// Runs only in the dashboard's private browser world, against the temporary fixture.
async function verifyUiRegressions(platform, captureViewportStage, screenshotCaptureEnabled) {
    const wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration));
    // Keep each dialog open until the compositor has returned its own frame.
    const screenshotStage = (name, ready) => captureViewportStage(name, ready, { enabled: screenshotCaptureEnabled });
    async function complete(operation, label) {
        let timer;
        try {
            return await Promise.race([
                operation,
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(Error(`UI operation timed out: ${label}`)), 3000);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    const root = globalThis.__CFW_PROBE__.root();
    async function flushSettings() {
        await root.$nextTick();
        if (root.$store._actions.FLUSH_SETTINGS) await root.$store.dispatch("FLUSH_SETTINGS");
        await root.$nextTick();
    }
    function findComponent(predicate, component = root) {
        if (predicate(component)) return component;
        for (const child of globalThis.__CFW_PROBE__.children(component)) {
            const match = findComponent(predicate, child);
            if (match) return match;
        }
    }
    async function navigate(label) {
        const item = Array.from(document.querySelectorAll(".main-main-menu li.item")).find((candidate) =>
            label.test(candidate.innerText)
        );
        if (!item) throw Error("Missing regression test route");
        item.click();
        await wait(400);
    }
    globalThis.__cfwUiOperation = "connections";
    await navigate(/Connections|连接/i);
    await wait(1400);
    const connections = document.querySelector(".right-side").innerText.includes("fixture.live.test");
    const traffic = document.querySelector(".main-clash-traffic-view").innerText;
    await wait(350);
    const trafficUpdates = traffic !== document.querySelector(".main-clash-traffic-view").innerText;
    globalThis.__cfwUiOperation = "logs";
    await navigate(/Logs|日志/i);
    await wait(1250);
    const liveLogs = document.querySelector(".main-log-view").innerText.includes("fixture.live.log");
    globalThis.__cfwUiOperation = "settings";
    await navigate(/Settings|设置/i);
    const settingsElement = document.querySelector(".main-setting-view");
    const settings = findComponent((component) => globalThis.__CFW_PROBE__.scope(component) === "data-v-fc0cd1de");
    if (settings.isLinux !== (platform === "linux")) throw Error("Settings platform does not match the native host");
    const securitySection = settingsElement.querySelector(".main-setting-section");
    const securityRows = Array.from(securitySection.querySelector(".content").children).filter((node) =>
        node.classList.contains("item")
    );
    async function editSecurityRow(index, field, value) {
        globalThis.__cfwUiOperation =
            field === "unsafeURLOriginsText" ? "security-origin-editor" : "security-limit-editor";
        const original = settings.settings[field];
        securityRows[index].querySelector(".hint").click();
        await wait(450);
        let editor = globalThis.__CFW_PROBE__.componentFor(document.querySelector(".main-code-view"));
        while (editor && editor.$options.name !== "CodeView") editor = editor.$parent;
        editor.editor.setValue(value);
        editor.save();
        await wait(100);
        await settings.loadSettings();
        await root.$nextTick();
        const saved = settings.settings[field] === value;
        settings.settings[field] = original || "";
        await flushSettings();
        return saved;
    }
    const originalUnsafeUrls = settings.settings.unsafeURLsText || "urls: []\n";
    globalThis.__cfwUiOperation = "security-url-editor";
    securityRows[1].querySelector(".hint").click();
    await wait(500);
    let securityEditor = globalThis.__CFW_PROBE__.componentFor(document.querySelector(".main-code-view"));
    while (securityEditor && securityEditor.$options.name !== "CodeView") securityEditor = securityEditor.$parent;
    const certificateText = "urls:\n  - https://certificate.test/profile.yaml\n";
    securityEditor.editor.setValue(certificateText);
    securityEditor.save();
    await wait(150);
    await settings.loadSettings();
    await root.$nextTick();
    const certificateSaved = settings.settings.unsafeURLsText === certificateText;
    settings.settings.unsafeURLsText = originalUnsafeUrls;
    await flushSettings();
    const advertisementToggle = securityRows[2].querySelector("[data-v-37d0be30]");
    globalThis.__cfwUiOperation = "security-advertisements";
    const originalAdsDisabled = settings.settings.disableLoadingAdsLink;
    advertisementToggle.click();
    await wait(100);
    await flushSettings();
    await settings.loadSettings();
    await root.$nextTick();
    const advertisementSaved = settings.settings.disableLoadingAdsLink === !originalAdsDisabled;
    advertisementToggle.click();
    await wait(100);
    const originSaved = await editSecurityRow(
        3,
        "unsafeURLOriginsText",
        "origins:\n  - https://certificate.test:8443\n"
    );
    const limitsSaved = await editSecurityRow(
        4,
        "profileDownloadExceptionsText",
        "exceptions:\n  - url: https://download.test/profile.yaml\n    maxSizeMiB: 64\n    timeoutSeconds: 180\n    processingTimeoutSeconds: 600\n"
    );
    let compatibilitySwitches = true;
    globalThis.__cfwUiOperation = "security-compatibility";
    for (const [index, field] of [
        [5, "allowRemoteProfileParsers"],
        [6, "allowHttpExternalLinks"]
    ]) {
        await root.$nextTick();
        const toggle = securityRows[index].querySelector("[data-v-37d0be30]");
        toggle.click();
        await wait(150);
        await settings.loadSettings();
        await root.$nextTick();
        compatibilitySwitches = compatibilitySwitches && settings.settings[field] === true;
        toggle.click();
        await wait(100);
        await flushSettings();
        compatibilitySwitches = compatibilitySwitches && settings.settings[field] === false;
    }
    const compatibilityLabels = [
        /Certificate Origin Exceptions|证书来源例外/,
        /Subscription Download Exceptions|订阅下载限制例外/,
        /Allow Remote JavaScript Parsers|允许远程 JavaScript 解析器/,
        /Allow HTTP Links in Browser|允许浏览器打开 HTTP 链接/
    ].every((label) => label.test(securitySection.innerText));
    const securityChecks = {
        rows: securityRows.length === 7,
        compatibilityLabels,
        certificateSaved,
        originSaved,
        limitsSaved,
        compatibilitySwitches,
        advertisementSaved,
        advertisementRestored: settings.settings.disableLoadingAdsLink === originalAdsDisabled,
        secretAction: typeof settings.handleGenerateUUIDSecret === "function"
    };
    const securitySettings = Object.values(securityChecks).every(Boolean);
    if (!securitySettings)
        throw Error(
            "Security settings UI failed: " +
                Object.entries(securityChecks)
                    .filter(([_name, passed]) => !passed)
                    .map(([name]) => name)
                    .join(", ")
        );
    const scroller = settingsElement.querySelector(".content");
    globalThis.__cfwUiOperation = "settings-navigation";
    const navigatorItems = settingsElement.querySelectorAll(".main-proxy-navigator .item");
    navigatorItems[navigatorItems.length - 1].click();
    // Chromium may advance smooth scrolling slowly while a package is loading.
    for (let attempt = 0; attempt < 30 && scroller.scrollTop <= scroller.clientHeight; attempt++) await wait(50);
    const settingsNavigation = scroller.scrollTop > scroller.clientHeight;
    settings.settings.trayOrders = [["traffic"], []];
    await flushSettings();
    await wait(350);
    const trayDelayVisible = /Show Tray Proxy Delay Indicator|在托盘代理中显示节点可用性/.test(
        settingsElement.innerText
    );
    const enhancedInfo = findComponent((component) => component.$options.name === "info-icon" && component.rounded);
    const trayChecks = {};
    if (platform === "linux") {
        // Linux exposes its regular tray visibility control, not enhanced tray.
        if (enhancedInfo || trayDelayVisible) throw Error("Linux displayed unsupported enhanced tray controls");
        const hideRow = Array.from(settingsElement.querySelectorAll(".item")).find((element) =>
            /Hide Tray Icon|隐藏托盘图标/.test(element.textContent)
        );
        const toggle = hideRow?.querySelector('[role="switch"]');
        if (!toggle) throw Error("Linux tray visibility control was not rendered");
        const original = settings.settings.hideTrayIcon;
        toggle.click();
        await flushSettings();
        trayChecks.linuxTrayControls = settings.settings.hideTrayIcon === !original;
        toggle.click();
        await flushSettings();
        trayChecks.linuxTrayControls = trayChecks.linuxTrayControls && settings.settings.hideTrayIcon === original;
    } else {
        if (!enhancedInfo) throw Error("Rounded Enhanced Tray info component was not rendered");
        enhancedInfo.$el.dispatchEvent(new MouseEvent("mouseenter"));
        await wait(600);
        const popupStyle = getComputedStyle(enhancedInfo.$refs.content);
        trayChecks.enhancedTrayRounded =
            enhancedInfo.isShowContent &&
            ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"].every(
                (key) => popupStyle[key] === "8px"
            );
        enhancedInfo.$el.dispatchEvent(new MouseEvent("mouseleave"));
        trayChecks.trayDelayVisible = trayDelayVisible;
    }
    globalThis.__cfwUiOperation = "settings-code-editor";
    const codeResult = root
        .$code({ code: "mode: rule\nproxies: []\nproxy-groups: []\nrules: []\n", language: "yaml" })
        .catch(() => {});
    await wait(500);
    const codeElement = document.querySelector(".main-code-view");
    const codeNavigator = codeElement.querySelector(".navigator");
    const cardBounds = codeElement.querySelector(".card").getBoundingClientRect();
    const navBounds = codeNavigator.getBoundingClientRect();
    const editorNavigationHeight =
        Math.abs(cardBounds.height - navBounds.height) < 2 && Math.abs(cardBounds.top - navBounds.top) < 2;
    const editorNavigationColor = getComputedStyle(codeNavigator.querySelector(".item")).color === "rgb(255, 255, 255)";
    const originalTheme = settings.settings.theme ?? 0;
    const originalSystemTheme = settings.settings.systemTheme === true;
    settings.settings.systemTheme = false;
    await flushSettings();
    let editorNavigationExpandedContrast = true;
    for (const theme of [0, 1]) {
        settings.settings.theme = theme;
        await flushSettings();
        await wait(100);
        const firstItem = codeNavigator.querySelector(".item");
        firstItem.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        await wait(100);
        editorNavigationExpandedContrast =
            editorNavigationExpandedContrast &&
            getComputedStyle(codeNavigator).backgroundColor === "rgb(30, 30, 30)" &&
            getComputedStyle(firstItem).color === "rgb(255, 255, 255)";
        await screenshotStage(
            theme === 0 ? "editor-light-expanded" : "editor-dark-expanded",
            () => codeNavigator.isConnected && getComputedStyle(codeNavigator).backgroundColor === "rgb(30, 30, 30)"
        );
        codeNavigator.dispatchEvent(new MouseEvent("mouseleave"));
        await wait(100);
        editorNavigationExpandedContrast =
            editorNavigationExpandedContrast &&
            getComputedStyle(codeNavigator).backgroundColor === "rgba(0, 0, 0, 0)" &&
            getComputedStyle(firstItem).color === "rgb(255, 255, 255)";
    }
    settings.settings.theme = originalTheme;
    settings.settings.systemTheme = originalSystemTheme;
    await flushSettings();
    codeElement.querySelector(".save-btn").click();
    await codeResult;
    globalThis.__cfwUiOperation = "profiles-editors";
    await navigate(/Profiles|配置/i);
    const profiles = document.querySelectorAll(".list-view .list-item");
    globalThis.__cfwUiOperation = "profiles-context";
    profiles[profiles.length - 1].dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, buttons: 2, clientX: 400, clientY: 300 })
    );
    await wait(100);
    const diffAction = Array.from(document.querySelectorAll(".main-menu-view-plugin .item")).find((item) =>
        item.innerText.includes("Diff")
    );
    if (!diffAction) throw Error("Profile context menu has no Diff action");
    diffAction.click();
    globalThis.__cfwUiOperation = "profiles-diff-selector";
    await wait(250);
    document.querySelector(".main-select-view-plugin .btns .btn").click();
    await wait(500);
    const diffElement = document.querySelector(".main-diff-view");
    globalThis.__cfwUiOperation = "profiles-diff-editor";
    let diff = globalThis.__CFW_PROBE__.componentFor(diffElement);
    while (diff && diff.$options.name !== "DiffView") diff = diff.$parent;
    if (!diff) throw Error("Diff modal owner was not found");
    if (diff.renderSideBySide) diffElement.querySelector(".change-btn-off").click();
    await wait(100);
    diffElement.querySelector(".change-btn-off").click();
    await wait(350);
    const originalBounds = diff.editor.getOriginalEditor().getDomNode().getBoundingClientRect();
    const modifiedBounds = diff.editor.getModifiedEditor().getDomNode().getBoundingClientRect();
    const diffSideBySide =
        diff.renderSideBySide && originalBounds.width > 100 && modifiedBounds.left > originalBounds.left + 100;
    await screenshotStage("diff-side-by-side", () => diffElement.isConnected && diff.renderSideBySide);
    diffElement.querySelector(".save-btn").click();
    await wait(350);
    const statusBar = findComponent((component) => globalThis.__CFW_PROBE__.scope(component) === "data-v-65878d23");
    globalThis.__cfwUiOperation = "window-controls";
    const pinIcon = Array.from(statusBar.$el.querySelectorAll(".icon")).find((icon) => icon.textContent === "push_pin");
    let pinControl = !pinIcon && !statusBar.pinSupported;
    if (statusBar.pinSupported && pinIcon) {
        const initialPin = statusBar.isPinned;
        const nativePinState = () => globalThis.__CFW_HOST__.electron.ipcRenderer.invoke("window", "getPinState");
        const before = await nativePinState();
        await statusBar.pinApp();
        const first = await nativePinState();
        const firstRequest = first.smokePinRequests.at(-1);
        const firstConfirmed =
            first.smokePinRequests.length === before.smokePinRequests.length + 1 &&
            firstRequest.target === !initialPin &&
            firstRequest.reported === first.pinned &&
            statusBar.isPinned === first.pinned;
        await statusBar.pinApp();
        const restored = await nativePinState();
        const restoreRequest = restored.smokePinRequests.at(-1);
        // A supported host can refuse a pin. Verify both real requests and the
        // reported native state, without falsely lighting or leaving a pending UI.
        pinControl =
            firstConfirmed &&
            restored.smokePinRequests.length === before.smokePinRequests.length + 2 &&
            restoreRequest.target === !first.pinned &&
            restoreRequest.reported === restored.pinned &&
            statusBar.isPinned === restored.pinned &&
            !statusBar.pinPending;
    }
    const minimize = document.querySelector(".close[data-v-65878d23] span[aria-hidden=true]").parentElement;
    const buttonBounds = minimize.getBoundingClientRect();
    const lineBounds = minimize.querySelector("span").getBoundingClientRect();
    const minimizeCentered =
        Math.abs(lineBounds.top + lineBounds.height / 2 - buttonBounds.top - buttonBounds.height / 2) < 1 &&
        lineBounds.height === 1;
    const sidebar = document.querySelector(".main-main-menu");
    const menu = sidebar.querySelector(".menu");
    const timer = sidebar.querySelector(".timer-text");
    const statusBounds = document.querySelector(".clash-status-main").getBoundingClientRect();
    if (Math.abs(timer.getBoundingClientRect().bottom - statusBounds.top) > 0.5)
        throw Error("Expected the timer to sit directly above the connection status");
    // Exercise both window heights without resizing the host desktop window.
    const pane = sidebar.closest(".left-side");
    const originalHeight = pane.style.height;
    try {
        for (const [height, menuHeight] of [
            [578, 399],
            [992, 400]
        ]) {
            pane.style.height = `${height}px`;
            const bounds = sidebar.getBoundingClientRect();
            const menuBounds = menu.getBoundingClientRect();
            const timerBottom = timer.getBoundingClientRect().bottom;
            if (Math.abs(bounds.height - height) > 0.5) throw Error("Sidebar did not fill the pane");
            if (Math.abs(menuBounds.top - bounds.top - 80) > 0.5) throw Error("Traffic area changed height");
            if (Math.abs(menuBounds.height - menuHeight) > 0.5) throw Error("Unexpected sidebar menu height");
            if (Math.abs(bounds.bottom - timerBottom - 40) > 0.5) throw Error("Timer moved away from the status row");
        }
    } finally {
        pane.style.height = originalHeight;
    }
    settings.settings.proxyCore = "mihomo";
    await flushSettings();
    globalThis.__cfwUiOperation = "general-controls";
    await navigate(/General|主页/i);
    await wait(700);
    const general = findComponent((component) => typeof component.openExternalDashboard === "function");
    if (!general) throw Error("General page component was not rendered");
    const version = Array.from(general.$el.querySelectorAll(".clickable")).find(
        (element) => element.textContent.includes(general.clashCoreVersion) && /Mihomo/i.test(element.textContent)
    );
    if (!version) throw Error("Mihomo version action was not rendered");
    // Observe, without replacing, the action dispatched by the rendered button.
    // Wait for its real native round trip before clicking a second time.
    const openDashboard = general.openExternalDashboard;
    let handoff;
    general.openExternalDashboard = (...args) => (handoff = openDashboard(...args));
    try {
        general.$forceUpdate();
        await general.$nextTick();
        for (const expected of [false, true]) {
            handoff = undefined;
            version.click();
            if (!handoff || (await complete(handoff, "dashboard navigation")) !== expected)
                throw Error("Dashboard button did not finish the expected cancel or confirmation");
        }
    } finally {
        general.openExternalDashboard = openDashboard;
        general.$forceUpdate();
        await general.$nextTick();
    }
    const home = globalThis.__CFW_PROBE__.components().find((vm) => vm.$options.name === "landing-page");
    await home.refreshProfile();
    let roundedDialogs = true;
    for (const label of [/Service Mode|服务模式/, /Log Level|日志级别/]) {
        const idleDeadline = performance.now() + 4000;
        while (general.proxyBusy && performance.now() < idleDeadline) await wait(25);
        if (general.proxyBusy) throw Error("General remained busy before opening its selection dialog");
        const row = Array.from(general.$el.querySelectorAll(".item")).find((element) =>
            label.test(element.querySelector(".item-left")?.textContent || "")
        );
        const trigger = row?.querySelector(".clickable");
        if (!trigger) throw Error("General selection control was not rendered");
        // Use the real rendered action. Service management first reconciles
        // authenticated native status, so a Vue tick alone is not its deadline.
        trigger.click();
        const deadline = performance.now() + 4000;
        let panel;
        while (!(panel = document.querySelector(".main-select-view-plugin")) && performance.now() < deadline)
            await wait(25);
        if (!panel) throw Error("General did not open its selection dialog");
        roundedDialogs =
            roundedDialogs && getComputedStyle(panel.querySelector(".card-main")).borderTopLeftRadius === "10px";
        // Dismiss the actual backdrop. No install/update/uninstall action is selected.
        panel.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        const closeDeadline = performance.now() + 3000;
        while (
            (document.querySelector(".main-select-view-plugin") || general.serviceDialogOpen) &&
            performance.now() < closeDeadline
        )
            await wait(25);
        if (document.querySelector(".main-select-view-plugin") || general.serviceDialogOpen)
            throw Error("General selection dialog did not finish cancellation");
    }
    if (!roundedDialogs) throw Error("Service Mode and log level dialogs did not match the TAP radius");
    const deletion = home.$select({
        title: "Delete",
        bounded: true,
        message: Array.from({ length: 500 }, (_, index) => `rules[${index}]`).join("\n"),
        items: [
            "Cancel",
            "Replace references and delete",
            "Delete with related rules",
            "Delete and keep references for editing"
        ]
    });
    await home.$nextTick();
    const deletionPanel = document.querySelector(".main-select-view-plugin");
    const deletionBounds = deletionPanel.querySelector(".card-main").getBoundingClientRect();
    const deletionMessage = deletionPanel.querySelector(".content-message");
    if (
        deletionBounds.top < 25 ||
        deletionBounds.bottom > innerHeight ||
        deletionMessage.scrollHeight <= deletionMessage.clientHeight
    ) {
        throw Error("A long deletion reference list escaped its bounded dialog");
    }
    deletionPanel.querySelector(".btns .btn").click();
    await deletion;
    const choices = Array.from({ length: 500 }, (_, index) => `proxy-${index}`);
    const selecting = home.$select({
        title: "Replacement target",
        choiceTitle: "Target",
        choiceItems: choices,
        items: ["Cancel", "Replace"]
    });
    await home.$nextTick();
    const choicePanel = document.querySelector(".main-select-view-plugin");
    const choiceList = choicePanel.querySelector("select");
    const choiceBounds = choicePanel.querySelector(".card-main").getBoundingClientRect();
    const replacementList =
        choiceList.options.length === 500 &&
        choiceList.scrollHeight > choiceList.clientHeight &&
        choicePanel.querySelectorAll(".btns .btn").length === 2 &&
        choiceBounds.top >= 25 &&
        choiceBounds.bottom <= innerHeight;
    if (!replacementList) throw Error("Replacement targets did not fit a scrollable choice list");
    choiceList.value = "499";
    choiceList.dispatchEvent(new Event("change", { bubbles: true }));
    await home.$nextTick();
    await wait(350);
    await screenshotStage("replacement-list", () => choiceList.isConnected && choiceList.value === "499");
    choicePanel.querySelectorAll(".btns .btn")[1].click();
    const selected = await selecting;
    if (selected[0] !== 1 || selected[1] !== 499)
        throw Error("Replacement list did not confirm the last selected item");
    const tunRow = Array.from(general.$el.querySelectorAll(".item")).find((element) =>
        /TUN Mode|TUN 模式/.test(element.textContent)
    );
    const tunGear = Array.from(tunRow.querySelectorAll(".tun-settings-icon")).find(
        (element) => element.textContent.trim() === "settings"
    );
    tunGear.click();
    await home.$nextTick();
    const tunPanel = document.querySelector(".main-tun-settings-view");
    const tunSettings = findComponent((component) => component.$options.name === "TunSettingsView");
    const tunSettingsDialog = !!tunPanel && !!tunSettings && /tun:/.test(tunPanel.querySelector("pre").textContent);
    if (!tunSettingsDialog) throw Error("TUN settings icon did not open a working preview");
    for (const row of tunPanel.querySelectorAll(".pannel .left > .flex")) {
        const label = row.firstElementChild.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        if (label.top < bounds.top - 0.5 || label.bottom > bounds.bottom + 0.5)
            throw Error("A TUN setting label overlaps the adjacent row");
    }
    await screenshotStage(
        "tun-preview",
        () =>
            tunPanel.isConnected &&
            tunPanel.getClientRects().length > 0 &&
            (!choicePanel.isConnected || choicePanel.getClientRects().length === 0)
    );
    tunSettings.$emit("close");
    await home.$nextTick();
    globalThis.__cfwUiOperation = "mixin-initial";
    const originalMixin = {
        enabled: home.isMixinEnable,
        type: home.settings.mixinType,
        text: home.settings.mixinText,
        code: home.settings.mixinCode
    };
    let mixinSwitch = true,
        mixinErrorVisible = false,
        networkModeWarnings = false,
        legacyTapControl = false;
    try {
        if (home.isMixinEnable) await general.handleMixinSwitchClick();
        home.settings.mixinType = 0;
        home.settings.mixinText = "";
        await flushSettings();
        await home.refreshProfile();
        globalThis.__cfwUiOperation = "mixin-default-enable";
        if (!(await general.handleMixinSwitchClick())) throw Error("Default YAML Mixin switch did not enable");
        mixinSwitch = home.isMixinEnable && !home.proxyBusy;
        globalThis.__cfwUiOperation = "mixin-default-disable";
        if (!(await general.handleMixinSwitchClick())) throw Error("Default YAML Mixin switch did not disable");
        home.settings.mixinText =
            'mixin:\n  dns:\n    enable: true\n    nameserver: [1.1.1.1]\n    fake-ip-filter: [" *.n.n.srv.nintendo.net"]\n';
        await flushSettings();
        globalThis.__cfwUiOperation = "mixin-legacy-enable";
        if (!(await general.handleMixinSwitchClick())) throw Error("Saved legacy YAML Mixin switch did not enable");
        mixinSwitch =
            mixinSwitch &&
            home.$store.state.app.currentProfilePayload.dns["fake-ip-filter"][0] === "*.n.n.srv.nintendo.net" &&
            home.settings.mixinText.includes('" *.n.n.srv.nintendo.net"');
        if (!(await general.handleMixinSwitchClick())) throw Error("Saved legacy YAML Mixin switch did not disable");
        home.settings.mixinText = "mixin: []";
        await flushSettings();
        globalThis.__cfwUiOperation = "mixin-invalid-alert";
        const invalid = general.handleMixinSwitchClick();
        await wait(50);
        const alert = document.querySelector(".main-alert-view-plugin");
        mixinErrorVisible = !!alert && /Mixin/.test(alert.innerText) && !home.isMixinEnable;
        if (!alert) throw Error("Invalid Mixin was not reported inside the app");
        alert.querySelector(".btn-ok").click();
        const invalidResult = await invalid;
        mixinErrorVisible = mixinErrorVisible && invalidResult === false && !home.proxyBusy;
        // Keep the UI scene declarative. Real utility JavaScript execution has a
        // separate fixed-code probe; renderer-created scripts are refused here.
        home.settings.mixinType = 0;
        home.settings.mixinText = "mixin:\n  tcp-concurrent: true\n";
        await flushSettings();
        await home.refreshProfile();
        globalThis.__cfwUiOperation = "mixin-declarative-enable";
        if (!(await general.handleMixinSwitchClick())) throw Error("Declarative Mixin setting did not apply");
        mixinSwitch =
            mixinSwitch && home.isMixinEnable && home.$store.state.app.currentProfilePayload["tcp-concurrent"] === true;
        if (!(await general.handleMixinSwitchClick())) throw Error("Declarative Mixin setting did not disable");
        globalThis.__cfwUiOperation = "mixin-tun-override";
        const savedTun = home.isTunEnable;
        try {
            if (!savedTun && !(await general.handleTunSwitchClick()))
                throw Error("TUN did not enable for override verification");
            home.settings.mixinType = 0;
            home.settings.mixinText = "mixin:\n  tun:\n    enable: false\n  dns:\n    enable: false\n";
            await flushSettings();
            await home.refreshProfile();
            if (!(await general.handleMixinSwitchClick())) throw Error("Mixin override did not apply");
            await home.$nextTick();
            const memoryIcon = Array.from(general.$el.querySelectorAll(".tun-settings-icon")).find(
                (element) => element.textContent.trim() === "memory"
            );
            memoryIcon.click();
            await home.$nextTick();
            const statusDialog = document.querySelector(".main-select-view-plugin");
            networkModeWarnings =
                home.isTunEnable &&
                !home.$store.state.app.currentProfilePayload.tun.enable &&
                !!statusDialog &&
                /Mixin/.test(statusDialog.innerText) &&
                !general.$el.querySelector(".cfw-network-state");
            statusDialog.querySelector(".btns .btn").click();
            await wait(150);
            let finalEditor = globalThis.__CFW_PROBE__.componentFor(document.querySelector(".main-code-view"));
            while (finalEditor && finalEditor.$options.name !== "CodeView") finalEditor = finalEditor.$parent;
            networkModeWarnings =
                networkModeWarnings && !!document.querySelector(".main-code-view") && finalEditor.readOnly;
            finalEditor.cancel();
            await home.$nextTick();
            if (!(await general.handleMixinSwitchClick())) throw Error("Mixin override did not disable");
        } finally {
            if (home.isMixinEnable) await general.handleMixinSwitchClick();
            if (home.isTunEnable !== savedTun) await general.handleTunSwitchClick();
        }
    } finally {
        globalThis.__cfwUiOperation = "mixin-restore";
        home.settings.mixinType = originalMixin.type;
        home.settings.mixinText = originalMixin.text;
        home.settings.mixinCode = originalMixin.code;
        await flushSettings();
        await home.refreshProfile();
        if (home.isMixinEnable !== originalMixin.enabled) await general.handleMixinSwitchClick();
    }
    if (general.isWindows) {
        globalThis.__cfwUiOperation = "tap-controls";
        const savedTap = home.settings.legacyTapMode;
        const savedTapInstalled = general.tapInstalled;
        const row = Array.from(general.$el.querySelectorAll(".item")).find((element) =>
            /TAP Adapter|TAP 网卡/.test(element.textContent)
        );
        if (!row || row.querySelector('[role="switch"]') || !row.querySelector(".cfw-tap-status"))
            throw Error("TAP management row was not rendered");
        const tapIcon = row.querySelector(".item-left .cfw-tap-status");
        if (!tapIcon || Math.abs(tapIcon.getBoundingClientRect().width - 21.6) > 0.1)
            throw Error("TAP status icon was not reduced and aligned with its label");
        try {
            await general.installTapDevice();
            general.tapInstalled = true;
            await home.$nextTick();
            const dialog = general.$el.querySelector(".cfw-tap-dialog");
            if (!dialog || dialog.querySelectorAll("button[data-tap-mode]").length !== 3)
                throw Error("TAP segmented permission control was not rendered");
            const lock = row.querySelector(".cfw-tap-lock");
            const router = row.querySelector(".cfw-tap-router-locked");
            if (
                savedTap === "mixin" &&
                (!lock ||
                    !router ||
                    getComputedStyle(router).clipPath === "none" ||
                    getComputedStyle(lock).backgroundColor !== "rgba(0, 0, 0, 0)")
            )
                throw Error("TAP Router did not leave clear space around its lock badge");
            if (home.settings.legacyTapMode !== "mixin") await general.handleTapModeChange("mixin");
            await home.$nextTick();
            const card = dialog.querySelector(".cfw-tap-card"),
                scroll = card.querySelector(".cfw-tap-scroll");
            card.style.maxHeight = "280px";
            dialog.querySelector("details").open = true;
            await home.$nextTick();
            const bounds = card.getBoundingClientRect();
            const corners = [
                [bounds.left + 1, bounds.top + 1],
                [bounds.right - 1, bounds.top + 1],
                [bounds.left + 1, bounds.bottom - 1],
                [bounds.right - 1, bounds.bottom - 1]
            ];
            if (
                getComputedStyle(card).overflow !== "hidden" ||
                getComputedStyle(card).borderTopRightRadius !== "10px" ||
                scroll.scrollHeight <= scroll.clientHeight ||
                !corners.every(([x, y]) => !document.elementFromPoint(x, y)?.closest(".cfw-tap-card"))
            ) {
                throw Error("TAP scrollbar escaped the clipped rounded dialog surface");
            }
            scroll.scrollTop = scroll.scrollHeight;
            if (card.querySelector("footer").getBoundingClientRect().bottom > bounds.bottom)
                throw Error("TAP footer cannot be reached by scrolling");
            await captureViewportStage(
                "tap-scroll",
                () => {
                    const cardBounds = card.getBoundingClientRect();
                    const maximumScroll = scroll.scrollHeight - scroll.clientHeight;
                    const footer = card.querySelector("footer").getBoundingClientRect();
                    return (
                        dialog.querySelector("details").open &&
                        maximumScroll > 0 &&
                        Math.abs(scroll.scrollTop - maximumScroll) <= 1 &&
                        footer.bottom <= cardBounds.bottom + 1 &&
                        footer.top >= cardBounds.top
                    );
                },
                { enabled: screenshotCaptureEnabled }
            );
            card.style.maxHeight = "";
            dialog.querySelector("details").open = false;
            const target = savedTap === "disabled" ? "mixin" : "disabled";
            if (!(await general.handleTapModeChange(target))) throw Error("TAP permission did not change");
            legacyTapControl = home.settings.legacyTapMode === target;
        } finally {
            if (home.settings.legacyTapMode !== savedTap) await general.handleTapModeChange(savedTap);
            general.tapInstalled = savedTapInstalled;
            general.isTapManagementVisible = false;
            await home.$nextTick();
        }
    } else legacyTapControl = true;
    const originalTun = home.isTunEnable;
    const applying = general.handleTunSwitchClick();
    let proxyProgress = false,
        serviceProgress = true;
    try {
        await home.$nextTick();
        const spinner = general.$el.querySelector(".cfw-operation-spinner");
        const toggles = Array.from(general.$el.querySelectorAll('[role="switch"]'));
        const applyingTun = home.isTunEnable;
        for (let i = 0; i < 100; i++) spinner.parentElement.click();
        await home.$nextTick();
        proxyProgress =
            getComputedStyle(spinner).animationName === "cfw-operation-spin" &&
            getComputedStyle(spinner).animationDuration === "1s" &&
            getComputedStyle(spinner).fontSize === "19.8px" &&
            getComputedStyle(spinner).opacity === "0.15" &&
            getComputedStyle(spinner).position === "absolute" &&
            getComputedStyle(spinner).zIndex === "-1" &&
            !!spinner.parentElement.querySelector(home.proxyTarget ? ".tint-left" : ".tint-right") &&
            getComputedStyle(spinner.parentElement.querySelector(home.proxyTarget ? ".tint-left" : ".tint-right"))
                .backgroundColor === "rgb(139, 146, 153)" &&
            general.$el.querySelectorAll(".cfw-operation-spinner").length === 1 &&
            general.tunLoading &&
            !general.mixinLoading &&
            toggles.every((toggle) => toggle.getAttribute("aria-disabled") === "true") &&
            home.isTunEnable === applyingTun;
    } finally {
        await applying;
        if (home.isTunEnable !== originalTun) await general.handleTunSwitchClick();
    }
    let releaseOperation;
    const heldOperation = home.runProxyOperation(
        "tun",
        () =>
            new Promise((resolve) => {
                releaseOperation = resolve;
            }),
        true
    );
    let settingsDuringProxy;
    try {
        await navigate(/Settings|设置/i);
        const coreRow = Array.from(settings.$el.querySelectorAll(".item")).find((element) =>
            /Proxy Core|代理核心/.test(element.textContent)
        );
        const core = settings.settings.proxyCore;
        const blocked = await settings.handleProxyCoreChange(core === "mihomo" ? 0 : 1);
        settings.settings.proxyCore = core === "mihomo" ? "clash" : "mihomo";
        await flushSettings();
        settingsDuringProxy =
            home.$route.path === "/home/setting" &&
            coreRow.querySelector('[aria-disabled="true"]') &&
            blocked === false &&
            settings.settings.proxyCore === core;
        const fontSize = settings.settings.editorFontSize;
        settings.settings.editorFontSize = 15;
        await flushSettings();
        settingsDuringProxy = !!settingsDuringProxy && settings.settings.editorFontSize === 15;
        settings.settings.editorFontSize = fontSize;
        await flushSettings();
    } finally {
        releaseOperation(true);
        await heldOperation;
    }
    await home.$nextTick();
    settingsDuringProxy = settingsDuringProxy && !settings.$el.querySelector(".cfw-operation-disabled");
    await navigate(/General|主页/i);
    try {
        for (const state of ["applying", "restarting"]) {
            home.serviceOperation = state;
            await home.$nextTick();
            const overlay = home.$el.querySelector('[role="status"][aria-busy="true"]');
            const bounds = overlay.getBoundingClientRect();
            const spinner = overlay.querySelector(".cfw-operation-spinner");
            // DOMRect retains fractional CSS pixels while viewport dimensions are rounded.
            serviceProgress =
                serviceProgress &&
                home.$el.querySelector("main").inert &&
                Math.abs(bounds.width - innerWidth) < 1 &&
                Math.abs(bounds.height - innerHeight) < 1 &&
                getComputedStyle(spinner).animationName === "cfw-operation-spin" &&
                overlay.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2));
        }
    } finally {
        home.serviceOperation = "";
        await home.$nextTick();
    }
    await navigate(/Profiles|配置/i);
    const profileView = findComponent((component) => globalThis.__CFW_PROBE__.scope(component) === "data-v-820f0efe");
    const languageSelect = findComponent((component) => component.items?.[0] === "简体中文", settings);
    const originalLanguage = languageSelect.index;
    const originalTimes = profileView.profileModificationTimes;
    const originalNow = profileView.now;
    const timedProfile = profileView.profiles[0];
    let profileTimeLanguage = false;
    try {
        const now = new Date();
        profileView.now = now;
        profileView.profileModificationTimes = { ...originalTimes, [timedProfile.time]: now.valueOf() - 300000 };
        for (const index of [0, 1, 0, 1]) {
            languageSelect.handleItemClick(index);
            await flushSettings();
            const visible = profileView.$el.querySelector(".item-time").textContent.trim();
            const expected = index === 0 ? "(5 分钟前)" : "(5 minutes ago)";
            if (visible !== expected)
                throw Error(`Profile update language did not refresh: ${visible}; expected ${expected}`);
            if (
                findComponent((component) => globalThis.__CFW_PROBE__.scope(component) === "data-v-820f0efe") !==
                profileView
            )
                throw Error("Language change replaced the profiles page");
        }
        profileView.profileModificationTimes = {
            ...profileView.profileModificationTimes,
            [timedProfile.time]: now.valueOf() - 30000
        };
        await root.$nextTick();
        if (profileView.$el.querySelector(".item-time").textContent.trim() !== "(a few seconds ago)")
            throw Error("New profile modification time did not update in English");
        languageSelect.handleItemClick(0);
        await flushSettings();
        profileTimeLanguage = profileView.$el.querySelector(".item-time").textContent.trim() === "(几秒前)";
        if (!profileTimeLanguage) throw Error("New profile modification time did not switch back to Chinese");
    } finally {
        languageSelect.handleItemClick(originalLanguage);
        await flushSettings();
        profileView.profileModificationTimes = originalTimes;
        profileView.now = originalNow;
        await root.$nextTick();
    }
    globalThis.__cfwUiOperation = "profiles-locks";
    const originalRefresh = home.refreshProfile;
    const originalSelectionWrite = home.changeProfileIndex;
    const savedIndex = home.profiles.index;
    const selectionWrites = { started: 0, completed: 0, failedCode: "" };
    home.changeProfileIndex = async (payload) => {
        selectionWrites.started++;
        try {
            const result = await originalSelectionWrite(payload);
            selectionWrites.completed++;
            return result;
        } catch (error) {
            selectionWrites.failedCode = /^CFW_[A-Z_]+$/.test(error.code || "") ? error.code : "UNCLASSIFIED";
            throw error;
        }
    };
    let releaseProfile;
    const heldRefresh = new Promise((resolve) => {
        releaseProfile = resolve;
    });
    let profileWrites = 0;
    home.refreshProfile = async (options) => {
        profileWrites++;
        await heldRefresh;
        return originalRefresh(options);
    };
    let profileSwitchLock = false;
    let profileSwitchFade = false;
    try {
        const cards = Array.from(profileView.$el.querySelectorAll(".list-item"));
        const first = profileView.handleProfileClick(0);
        const competing = cards.slice(1).map((_card, index) => profileView.handleProfileClick(index + 1));
        for (let repeat = 0; repeat < 20; repeat++) for (const card of cards.slice(1)) card.click();
        if (
            !home.proxyBusy ||
            home.proxyOperation !== "profile" ||
            profileView.loadingProfileIndex.length !== 1 ||
            profileView.loadingProfileIndex[0] !== 0
        )
            throw Error("Profile click did not reserve its operation before Vue's first update");
        if ((await Promise.all(competing)).some((accepted) => accepted !== false))
            throw Error("Another profile click entered the reserved operation");
        // A pending candidate cannot replace the startup selection. Exercise
        // the actual application and checked save after releasing this hold.
        const selectionDeadline = performance.now() + 5000;
        while (profileWrites === 0 && performance.now() < selectionDeadline) await wait(10);
        if (profileWrites !== 1 || home.profiles.index !== savedIndex || selectionWrites.started !== 0)
            throw Error(
                `Reserved profile selection must not save before Core: ${JSON.stringify({ profileWrites, index: home.profiles.index, ...selectionWrites })}`
            );
        await home.$nextTick();
        let other = cards.find((card) => !card.classList.contains("item-cur"));
        if (!other) throw Error("Profile fade regression requires an unselected profile");
        const opacity = () => Number(getComputedStyle(other).opacity);
        const fadeSamples = [];
        const fadeStartedAt = performance.now();
        const sample = (label) => {
            const value = opacity();
            fadeSamples.push([
                label,
                value,
                performance.now() - fadeStartedAt,
                {
                    isConnected: other.isConnected,
                    blocked: other.classList.contains("cfw-profile-switch-blocked"),
                    itemCur: other.classList.contains("item-cur"),
                    proxyBusy: !!home.proxyBusy,
                    selectedIndex: profileView.pfs.index,
                    loadingCount: profileView.loadingProfileIndex.length
                }
            ]);
            return value;
        };
        // Read style now so Chromium establishes the transition's start time.
        profileSwitchFade = sample("initial") === 1;
        const count = profileView.loadingProfileIndex.length;
        for (const card of cards) {
            card.click();
            card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            card.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
        }
        await home.$nextTick();
        profileSwitchLock =
            home.proxyBusy &&
            home.proxyOperation === "profile" &&
            cards.every((card) => card.getAttribute("aria-disabled") === "true") &&
            profileView.loadingProfileIndex.length === count &&
            home.profiles.index === savedIndex &&
            selectionWrites.started === 0 &&
            profileWrites === 1;
        await wait(300);
        profileSwitchFade = sample("fast-pending") === 1 && profileSwitchFade;
        releaseProfile({ success: true });
        await complete(first, "finish locked profile selection");
        await home.$nextTick();
        profileSwitchLock =
            profileSwitchLock &&
            !home.proxyBusy &&
            home.profiles.index === 0 &&
            home.profileActivation?.runningTime === home.profiles.files[0].time &&
            selectionWrites.started === 1 &&
            selectionWrites.completed === 1 &&
            cards.every((card) => card.getAttribute("aria-disabled") === "false");
        await wait(350);
        profileSwitchFade = sample("fast-complete") === 1 && profileSwitchFade;

        let releaseSlow;
        other = cards.find((card) => !card.classList.contains("item-cur"));
        if (!other) throw Error("Slow profile fade regression requires an unselected profile");
        const slowRefresh = new Promise((resolve) => {
            releaseSlow = resolve;
        });
        home.refreshProfile = () => slowRefresh;
        const slow = profileView.handleProfileClick(0);
        await home.$nextTick();
        profileSwitchFade = sample("slow-start") === 1 && profileSwitchFade;
        await wait(430);
        profileSwitchFade = sample("slow-delay") === 1 && profileSwitchFade;
        await wait(150);
        const fading = sample("slow-fading");
        profileSwitchFade = profileSwitchFade && fading > 0.55 && fading < 1;
        await wait(200);
        profileSwitchFade = Math.abs(sample("slow-faded") - 0.55) < 0.01 && profileSwitchFade;
        releaseSlow({ success: true });
        await complete(slow, "finish slow profile selection");
        await home.$nextTick();
        await wait(70);
        let recovering = sample("recovering");
        // A restored/hidden Electron window may begin the compositor transition
        // after this timer. Require a real intermediate frame before its end.
        for (let frame = 0; frame < 30 && recovering <= 0.55; frame++) {
            await wait(20);
            recovering = sample("recovering");
        }
        profileSwitchFade = profileSwitchFade && recovering > 0.55 && recovering < 1;
        await wait(230);
        profileSwitchFade = sample("recovered") === 1 && profileSwitchFade && !home.proxyBusy;
        if (!profileSwitchFade)
            throw Object.assign(Error("Profile fade assertion failed"), {
                code: "CFW_UI_PROFILE_FADE",
                samples: fadeSamples
            });
    } finally {
        home.refreshProfile = originalRefresh;
        home.changeProfileIndex = originalSelectionWrite;
        releaseProfile?.({ success: true });
    }
    if (!profileSwitchLock) throw Error("Profile switching controls did not lock for mouse and keyboard input");
    if (!profileSwitchFade)
        throw Error("Profile disabled color did not delay and fade smoothly for fast/slow switches");
    return {
        connections,
        liveLogs,
        trafficUpdates,
        securitySettings,
        settingsNavigation,
        ...trayChecks,
        editorNavigationHeight,
        editorNavigationColor,
        editorNavigationExpandedContrast,
        diffSideBySide,
        minimizeCentered,
        pinControl,
        tunSettingsDialog,
        mixinSwitch,
        mixinErrorVisible,
        networkModeWarnings,
        legacyTapControl,
        proxyProgress,
        settingsDuringProxy,
        serviceProgress,
        roundedDialogs,
        replacementList,
        profileTimeLanguage,
        profileSwitchLock,
        profileSwitchFade
    };
}

module.exports = { verifyUiRegressions };
