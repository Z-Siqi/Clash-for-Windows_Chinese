import type { Store } from "vuex";
import type { RendererIpc } from "../../shared/core/ipc/contracts";
import type { createAppState } from "../features/application-state/state";
import type { createRendererRuntime } from "./create-renderer-runtime";
import type { createSharedComponents } from "./create-shared-components";

export type AppState = ReturnType<typeof createAppState>;
export type DashboardStore = Store<{ app: AppState }>;
export type RendererProcess = Pick<NodeJS.Process, "platform" | "arch" | "cwd" | "env"> & { systemLanguage?: string };
export type RendererWindow = Window & {
    Notification: typeof Notification;
    __CFW_MONACO__?: typeof import("monaco-editor");
};
export interface RuntimeOptions {
    Vuex: typeof import("vuex");
    modifyState: { language: number; isTun: boolean; isMixin: boolean };
    windowObject: RendererWindow;
    staticRoot: string;
    processObject?: RendererProcess;
    electronHost?: { ipcRenderer: RendererIpc };
}
export type Runtime = ReturnType<typeof createRendererRuntime>;
export type SharedComponents = ReturnType<typeof createSharedComponents>;
export interface Dashboard {
    runtime: Runtime;
    components: SharedComponents;
    modifyState: RuntimeOptions["modifyState"];
    documentObject: Document;
    processObject: RendererProcess;
    staticRoot: string;
    dispose: () => void;
}
declare global {
    var __CFW_BOOTSTRAP__: Pick<RendererProcess, "platform" | "arch" | "systemLanguage"> & { cwd: string };
    var __CFW_HOST__: { electron: NonNullable<RuntimeOptions["electronHost"]> };
    var __static: string;
}
