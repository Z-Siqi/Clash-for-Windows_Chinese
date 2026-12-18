"use strict";

// Serialized into the isolated renderer world by the native smoke fixture.
async function verifyLanguageHotload() {
    const root = globalThis.__CFW_PROBE__.root();
    const descendants = (vm) => [vm, ...globalThis.__CFW_PROBE__.children(vm).flatMap(descendants)];
    const settings = descendants(root).find((vm) => globalThis.__CFW_PROBE__.scope(vm) === "data-v-fc0cd1de");
    const selection = descendants(settings).find((vm) => vm.items?.[0] === "简体中文");
    if (!selection) throw Error("Language dropdown was not rendered");
    const route = root.$route.path;
    const uid = globalThis.__CFW_PROBE__.uid(settings);
    const sidebar = descendants(root).find((vm) => globalThis.__CFW_PROBE__.scope(vm) === "data-v-149ea1bd");
    const paths = sidebar.tabs.map((tab) => tab.path).join(",");
    const scrollTop = settings.scrollTop;
    const original = selection.index;
    for (const index of [1, 0, 1, original]) {
        selection.handleItemClick(index);
        await root.$nextTick();
        // The click schedules a durable settings action. A Vue tick alone only
        // observes rendering; flush and reload the native snapshot before proof.
        if (root.$store._actions.FLUSH_SETTINGS) await root.$store.dispatch("FLUSH_SETTINGS");
        await settings.loadSettings();
        await root.$nextTick();
        const menu = Array.from(document.querySelectorAll(".main-main-menu li.item")).map((item) =>
            item.innerText.trim()
        );
        const checks = {
            settingsText: menu.some((text) => text.includes(index === 0 ? "设置" : "Settings")),
            generalText: menu.some((text) => text.includes(index === 0 ? "主页" : "General")),
            sections: settings.sections[0] === (index === 0 ? "安全" : "Security"),
            savedSetting: root.$store.state.app.settings.language === index,
            route: root.$route.path === route,
            selection: selection.index === index,
            order: sidebar.tabs.map((tab) => tab.path).join(",") === paths,
            settingsInstance:
                globalThis.__CFW_PROBE__.uid(
                    descendants(root).find((vm) => globalThis.__CFW_PROBE__.scope(vm) === "data-v-fc0cd1de")
                ) === uid,
            rootInstance: globalThis.__CFW_PROBE__.root() === root,
            scroll: settings.scrollTop === scrollTop
        };
        const failed = Object.keys(checks).filter((key) => !checks[key]);
        if (failed.length) throw Error(`Language hotload failed (${index}): ${failed.join(", ")}`);
    }
    return true;
}

module.exports = { verifyLanguageHotload };
