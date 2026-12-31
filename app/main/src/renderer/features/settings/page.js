// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { createSettingsPageComponents } = require("./page-components");
const { createSettingsPageOptions } = require("./page-options");
const { createSettingsPageRender } = require("./page-render");

/** @param {import("./settings-page-contract").SettingsPageDependencies} dependencies */
function createSettingsPage({
    reviewCore,
    defineComponent,
    cache,
    yaml,
    SimpleInput,
    SelectView,
    SwitchView,
    draggable,
    Navigator,
    Hint,
    defaultBypass,
    defaultPac,
    getNetworkInterfaces,
    electron,
    path,
    externalEditor,
    profileDirectory,
    openApplicationLog,
    uuid,
    isMacOS,
    isWindows,
    showMessageBox,
    updateYaml,
    Info,
    getWlanInterfaces,
    getLanguage,
    setLanguageIndex,
    languageKey,
    renderConnectionDisconnectSettings
}) {
    const localComponents = createSettingsPageComponents({
        defineComponent,
        draggable,
        getLanguage,
        setShortcutRecording: async (/** @type {boolean} */ active) => {
            try {
                await electron.ipcRenderer.invoke(IPC_CHANNELS.GLOBAL_SHORTCUT, "capture", active);
            } catch (_error) {
                /* Shortcut recording may finish after the main window starts closing. */
            }
        }
    });
    const components = {
        ...localComponents,
        SimpleInput,
        SelectView,
        SwitchView,
        Navigator,
        Hint,
        Info
    };
    const options = createSettingsPageOptions({
        reviewCore,
        components,
        yaml,
        defaultBypass,
        defaultPac,
        getNetworkInterfaces,
        electron,
        path,
        externalEditor,
        profileDirectory,
        openApplicationLog,
        uuid,
        isMacOS,
        isWindows,
        showMessageBox,
        updateYaml,
        getWlanInterfaces,
        getLanguage
    });
    const render = createSettingsPageRender({
        components,
        getLanguage,
        cache,
        setLanguageIndex,
        languageKey,
        renderConnectionDisconnectSettings
    });
    return defineComponent(options, render, "fc0cd1de");
}

module.exports = { createSettingsPage };
