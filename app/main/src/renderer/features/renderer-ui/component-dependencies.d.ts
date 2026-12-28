import type { Component } from "vue";
import type { createTranslator } from "../../../shared/core/i18n/language";
import type { installEditorLanguage } from "./editor-language";
import type { NativeActions } from "./native-actions";

export interface ComponentDependencies {
    getLanguage: () => ReturnType<typeof createTranslator>;
    escCaptureComponent: Component;
    hintComponent: Component;
    navigatorComponent: Component;
    selectViewComponent: Component;
    Vuex: typeof import("vuex");
    lodash: typeof import("lodash");
    monaco: typeof import("monaco-editor");
    yaml: typeof import("yaml");
    platform: { isMacOS(): boolean };
    utilities: Pick<NativeActions, "showMessageBox" | "confirmOpenExternal"> & { hashText(text: string): string };
    editorLanguages: ReturnType<typeof installEditorLanguage>;
    window: Window;
    electron: { shell: { openExternal: (url: string) => Promise<unknown> } };
    cache: { get(key: string): unknown; put(key: string, value: unknown): unknown };
    localStorageKeys: { IS_DIFF_EIDTOR_SEPARATED: string; TEST_SCRIPT_CONTENT: string };
    schedule?: typeof setTimeout;
    cancel?: typeof clearTimeout;
}
