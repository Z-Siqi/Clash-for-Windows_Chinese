import type { ProfileConfig } from "./profile-policy-types";
import type { PreparationDependencies } from "./prepare-profile";
import type { createTranslator } from "../../../shared/core/i18n/language";
import type { CancelDownload, DownloadProfile, DownloadOptions, RefreshOptions } from "./profile-download-controller";
import type { ProfileEntry, ProfileList } from "../../../shared/core/ipc/contracts";
import type { EditorDialog } from "./profile-file-editor";
import type { ModificationTimes, DebouncedFileChange, ProfileFileMonitor } from "./profile-file-monitor";
import type { SelectionOperations } from "./profile-selection-controller";
import type { MetadataField } from "./profile-list-controller";
import type { Labels, DownloadDependencies, ProfileFiles } from "./server-page-workflow";

export type ApplyEffects = {
    stopTap: () => unknown;
    startTap: (options: { isCurrent: () => boolean; signal?: AbortSignal }) => unknown;
    detectInterface: () => string | undefined | Promise<string | undefined>;
    hasTap: () => boolean | Promise<boolean>;
    setPayload: (config: ProfileConfig, policy: { tapAuthorized: boolean; submitted: string }) => unknown;
    setProvidersVisible: (visible: boolean) => unknown;
    setDns: (addresses: string[]) => unknown;
    setDnsChanged: (changed: boolean) => unknown;
    resetDns: () => unknown;
    renewDhcp: () => unknown;
    switchMode: (mode: string) => unknown;
};

export type ApplyDependencies = PreparationDependencies & {
    platform: string;
    readProfileSource: (folder: string, name: string) => Promise<string>;
    clashApi: {
        putConfig: (
            payload: { payload: string },
            options: { validateStatus: () => boolean; timeout: number }
        ) => Promise<{ status: number; data?: unknown }>;
        selectProxy: (group: string, proxy: string) => unknown;
    };
    effects: ApplyEffects;
    messages: { tunInterface?: string; tapInterface?: string };
    getLanguage?: () => ReturnType<typeof createTranslator>;
    onTiming?: (stage: string, duration: number) => void;
};

export type DownloadView = {
    profileCancellations: Record<string, CancelDownload>;
    settings: { selectAfterUpdated?: boolean };
    pfs?: { index?: number };
    profiles: DownloadProfile[];
    now: unknown;
    subUrl: string;
    btnType: number;
    $alert: (options: { content: string }) => unknown;
    updateConfig: (options: DownloadOptions) => Promise<boolean>;
    refreshProfile: (profile: DownloadProfile, options: RefreshOptions) => Promise<boolean | void>;
    switchProfile: (index: number) => unknown;
};

export type EditorLabels = {
    diffTitle: () => string;
    diffDescribe: () => string;
    docs: () => string;
    makeChangesAndDelete: () => string[];
    initDiffFiles: () => string;
    requestRefresh: () => string;
    requestRefreshOption: () => string[];
    askDelete: () => string;
    diffFiles: () => string;
    no: () => string;
    yes: () => string;
};

export type ProfileEditorView = {
    profilesPath: string;
    settings: { editorFontSize?: number };
    $code: (options: { code: string; fontSize?: number }) => Promise<{ code?: string }>;
    $select: (options: {
        title: string;
        html: string;
        items: string[];
        itemStyles: { color?: string }[];
    }) => Promise<number[]>;
    $diff: (options: { base: string; change: string }) => Promise<string>;
    refreshProfile: (profile: ProfileEntry, options: { ignoreSelectAfterUpdated: true }) => unknown;
};

export type FileEditorDependencies = {
    repository: Pick<
        import("../../core/native/repository-client").ProfilesRepositoryClient,
        "readProfile" | "writeProfile" | "openProfile" | "readDiff" | "initializeDiff" | "writeDiff" | "deleteDiff"
    >;
    feedback: { labels: () => EditorLabels; dialog: (options: EditorDialog) => Promise<{ response: number }> };
};

export type ProfileMonitorDependencies = {
    repository?: {
        modificationTimes: (folder: string) => Promise<ModificationTimes>;
        watch: (folder: string, changed: (filename: string) => unknown) => { close: () => void };
    };
    view: {
        directory: () => string;
        publishTimes: (times: ModificationTimes) => void;
        tick: () => void;
        reapplySelected: (filename: string) => Promise<unknown>;
    };
    timing: {
        debounce: (changed: (filename: string) => Promise<void>, delay: number) => DebouncedFileChange;
        scheduler: { add: (callback: () => unknown, delay: number) => string; stop: (id: string) => void };
    };
};

export type ProfileListView = {
    profilesPath: string;
    pfs: ProfileList;
    homeState: { proxyBusy: boolean };
    homeOperations: SelectionOperations;
    dragSelectedName: string;
    $input: (options: { title: string; data: MetadataField[] }) => Promise<Record<string, unknown>>;
    patchProfile: (payload: { time: string; patch: Record<string, unknown> }) => unknown;
    deleteProfile: (payload: { index: number }) => unknown;
    changeProfilesIndex: (payload: { index: number }) => unknown;
};

export type ProfileSelectionView = {
    pfs: ProfileList;
    homeOperations: SelectionOperations;
    homeState: { proxyBusy: boolean };
    loadingProfileIndex: number[];
    settings: { connProfile?: boolean };
    clashApi: { closeConnections: () => Promise<unknown> };
    changeProfilesIndex: (payload: { index: number }) => unknown;
    switchProfile: (index: number) => Promise<boolean | void>;
    openProfile: (profile: ProfileEntry) => unknown;
};

export type SelectionDependencies = {
    feedback: {
        reportCleanupFailure?: () => void;
        labels: { couldNotSwitchProfile: () => string; editInTextMode: () => string[]; ok: () => string };
        showDialog: (options: {
            type: "error";
            message: string;
            detail: string;
            buttons: string[];
        }) => Promise<{ response: number }>;
    };
};

export type ProxyEditorState = {
    original?: Record<string, unknown>;
    initialValues?: Record<string, unknown>;
    proxyType: string;
    proxyName: string;
    proxyServer: string;
    proxyPort: string | number;
    proxyPassword?: string;
    proxyUdp?: boolean;
    proxyClientFingerprint?: string;
    proxySni?: string;
    proxyAlpn?: string | string[];
    proxyIdleSessionCheckInterval?: string | number;
    proxyIdleSessionTimeout?: string | number;
    proxyMinIdleSession?: string | number;
    proxySkipCertVerify?: boolean;
    proxyChipher?: string;
    proxyObfs?: string;
    proxyObfshost?: string;
    proxyUuid?: string;
    proxyAlterid?: string | number;
    proxyTls?: boolean;
    proxyNetwork?: string;
    proxyWsPath?: string;
    proxyWsHeaders?: string;
    proxyUsername?: string;
};

export type WorkflowDependencies = {
    labels: Labels;
    getLanguage: () => Labels;
    moment: typeof import("../../core/i18n/moment");
    yaml: typeof import("yaml");
    profileFiles: ProfileFiles;
    electron: { clipboard: { readText: () => string | Promise<string> } };
    lodash: Pick<typeof import("lodash"), "debounce">;
    CancelToken: DownloadDependencies["transport"]["CancelToken"];
    downloadProfile: DownloadDependencies["transport"]["download"];
    runUserScript: (value: unknown, type: symbol) => unknown;
    profileScriptType: symbol;
    scheduler: ConstructorParameters<typeof ProfileFileMonitor>[0]["timing"]["scheduler"];
    confirmOpenExternal: (url: string) => unknown;
    cloneJson: <T>(value: T) => T;
    showMessageBox: (options: {
        type: "error" | "warning";
        message: string;
        detail?: string;
        buttons: string[];
        defaultId?: number;
    }) => Promise<{ response: number }>;
    formatBytes: (value: number, precision: number, compact: boolean) => string;
    reportCleanupFailure?: () => void;
    schedule?: typeof setTimeout;
};
export type RuleEditorDependencies = import("../../core/ui/component-contract").PageBase & {
    Vuex: typeof import("vuex");
    moment: typeof import("../../core/i18n/moment");
    yaml: typeof import("yaml");
    profileFiles: import("./profile-document-session").DocumentRepository;
    lodash: typeof import("lodash");
    notify: (title: string, message: string) => void;
    cloneJson: <T>(value: T) => T;
    schedule?: typeof setTimeout;
};

export type ServerPageDependencies = import("../../core/ui/component-contract").PageBase & {
    Vuex: typeof import("vuex");
    workflow: ReturnType<typeof import("./server-page-workflow").createServerPageWorkflow>;
    draggable: import("vue").Component;
    ProfileEditor: import("vue").Component;
    RuleEditor: import("vue").Component;
    Hint: import("vue").Component;
    qrcode: { toDataURL: (text: string) => Promise<string> };
    shortenText: (value: string, length: number) => string;
    confirmOpenExternal: (url: string) => unknown;
};
