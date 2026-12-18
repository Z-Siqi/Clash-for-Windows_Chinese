import type { Component, ComponentPublicInstance } from "vue";
import type { SettingsActions, SettingsActionsView, SettingsActionsDependencies } from "./settings-actions";
import type { EditorView, ExternalEditor } from "./editor-workflow";
import type { DirectoryView, DirectoryDependencies } from "./directory-workflow";
import type { createTranslator } from "../../../shared/core/i18n/language";
import type { ApplicationSettings } from "../../core/storage/application-settings";

export type SettingsLabels = ReturnType<typeof createTranslator>;
export type SettingsPageView = ComponentPublicInstance &
    SettingsActionsView &
    EditorView &
    DirectoryView &
    Pick<SettingsActions, Exclude<keyof SettingsActions, "view" | "dependencies">> & {
        settings: ApplicationSettings;
        homeState: SettingsActionsView["homeState"];
        proxyBusy: boolean;
        isWindows: boolean;
        isMacOS: boolean;
        handleReset: SettingsActions["handleReset"];
    };
export type SettingsComponents = {
    Section: Component;
    KeyCapture: Component;
    MoreHint: Component;
    Separator: Component;
    TrayOrder: Component;
    SimpleInput: Component;
    SelectView: Component;
    SwitchView: Component;
    Navigator: Component;
    Hint: Component;
    Info: Component;
};
export interface SettingsRenderContext {
    viewModel: SettingsPageView;
    components: SettingsComponents;
    labels: SettingsLabels;
}
export interface SettingsRenderDependencies {
    cache: { get: (key: string) => unknown; put: (key: string, value: unknown) => unknown };
    setLanguageIndex: (value: number) => Promise<unknown>;
    languageKey: string;
    renderConnectionDisconnectSettings: (options: {
        labels: SettingsLabels;
        Info: Component;
        renderSwitch: (key: string) => import("vue").VNode;
    }) => unknown;
}
export type SettingsOptionsDependencies = Omit<
    SettingsActionsDependencies,
    "supportsScriptMode" | "readDownloadExceptions" | "normalizeCertificateExceptions"
> & {
    components: SettingsComponents;
    externalEditor: ExternalEditor;
    profileDirectory: DirectoryDependencies["client"];
    isMacOS: () => boolean;
    isWindows: () => boolean;
};

export type SettingsSectionName =
    | "security"
    | "general"
    | "appearance"
    | "sysProxy"
    | "mixin"
    | "proxies"
    | "connections"
    | "providers"
    | "outbound"
    | "childProcesses"
    | "profiles"
    | "logs"
    | "ssid"
    | "actions"
    | "shortcut"
    | "settingsEditor"
    | "cache"
    | "experimentalFeatures";

export interface SettingsPageDependencies
    extends Omit<SettingsOptionsDependencies, "components">, SettingsRenderDependencies {
    defineComponent: import("../../core/ui/component-contract").DefineComponent;
    SimpleInput: Component;
    SelectView: Component;
    SwitchView: Component;
    Navigator: Component;
    Hint: Component;
    Info: Component;
    draggable: Component;
}
