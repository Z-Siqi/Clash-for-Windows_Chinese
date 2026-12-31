import type { ApplicationSettings, TunSettings } from "../../core/storage/application-settings";
import type { ClashApi } from "../../../shared/core/network/clash-api";
import type { ProfileList } from "../../../shared/core/ipc/contracts";
import type { TranslationClient } from "../../../shared/core/i18n/language";
import type { createProfileApplication } from "./profile-application";
import type { ProfileConfig } from "./profile-policy-types";
import type { ProfileActivation, ProfileCandidate } from "../../../shared/core/network/profile-refresh-state";
import type { ProfileTarget } from "./profile-target";
export type { ApplyResult } from "./profile-view-contracts";

type Config = Record<string, unknown> & {
    tun?: { enable?: boolean; "auto-detect-interface"?: boolean };
    dns?: { enable?: boolean; listen?: string };
};
type Menu = { path: string }[];
export interface RefreshView {
    stopping?: boolean;
    controllerPort?: number;
    isAppSuspend?: boolean;
    isInitializing?: boolean;
    isTunEnable: boolean;
    isMixinEnable: boolean;
    isSystemProxyOn: boolean;
    settings: ApplicationSettings & { connProxyDisconnect?: boolean };
    profiles: ProfileList;
    profilesPath: string;
    coreRunRevision?: number;
    profileApplyRevision?: number;
    profileActivation?: ProfileActivation | null;
    profileSelectionUnconfirmed?: boolean;
    changeProfileIndex(value: {
        index: number;
        time: string;
        current: () => boolean;
        sourceDigest: string;
    }): Promise<unknown>;
    mode: string;
    clashStatus: string | symbol;
    clashApi: Pick<
        ClashApi,
        "isReady" | "getConnections" | "closeConnection" | "getProxies" | "getConfig" | "getProxyProviders"
    > & {
        selectProxy(group: string, proxy: string): Promise<unknown>;
        putConfig: (
            body: { payload: string; lan?: object },
            options: object
        ) => Promise<{ status: number; data?: { lanUnconfirmed?: boolean } }>;
    };
    menuItems: Menu;
    confData: Record<string, unknown>;
    tunSettings: TunSettings;
    isDetectingProfileInterface: boolean;
    isCoreRestarting: boolean;
    isUserDNSChanged: boolean;
    finalInterfaceName: string;
    currentProfilePayload: Config;
    tun2socks: { pid?: number } | null;
    detectInterfaceName(): Promise<unknown>;
    $nextTick?(): Promise<unknown>;
    setMenuItems(update: { items: Menu }): void;
    setCurrentProfilePayload(update: { payload: Config }): void;
    resetDNS(): Promise<unknown>;
    switchMode(mode: string, persist: boolean): Promise<unknown>;
    spawnTun2socks(options: {
        isCurrent: () => boolean;
        signal?: AbortSignal;
        allowMulticast: boolean;
    }): Promise<unknown>;
    killSpawned(process: RefreshView["tun2socks"]): Promise<unknown>;
}
export interface ProfileNetworkActions {
    buildTunConfig(
        settings: TunSettings,
        platform: NodeJS.Platform,
        core: ApplicationSettings["proxyCore"]
    ): ProfileConfig;
    prepareDisconnectCleanup(options: {
        api: RefreshView["clashApi"];
        settings: ApplicationSettings;
        disconnecting: boolean;
        scope: "tunnel" | "tun";
        verifyTunOff?: () => Promise<boolean>;
        includeSocks?: boolean;
        onError: () => void;
    }): Promise<(disabled: boolean) => Promise<void>>;
}
export type NetworkEffects = {
    hasTap(): Promise<boolean | null>;
    renewDhcp(): Promise<unknown>;
    invalidateTap?(): void;
};
export interface SavedProfileRetry {
    load(folder: string): Promise<ProfileList>;
    sleep(ms: number): Promise<unknown>;
    verifyMixin(code: string): Promise<boolean>;
    current(): boolean;
}
export type RefreshDependencies = Omit<Parameters<typeof createProfileApplication>[0], "effects" | "clashApi"> & {
    savedRetry?: SavedProfileRetry;
    candidate?: ProfileCandidate;
    disableStartupTun?: { load: (folder: string) => Promise<ProfileList>; sleep: (ms: number) => Promise<unknown> };
    pendingProxySelectionTime?: string;
    pendingProxyChoices?: ReadonlyMap<string, string>;
    wifiTun?: () => { enabled: boolean } | undefined;
    platform: NodeJS.Platform;
    profileNetworkEffects: NetworkEffects;

    setDns: (addresses: string[], current?: () => boolean, waitForReview?: () => Promise<boolean>) => Promise<unknown>;
    messages: { tunInterface: string; tapInterface: string };
    getLanguage?: () => TranslationClient;
    onProfileApplied?: () => void;
    onDisconnectCleanupError?: () => void;
};
export interface TapSetup {
    rebind?: boolean;
    current?: () => boolean;
    hasTap: NetworkEffects["hasTap"];
    connectedStatus: string | symbol;
    getLanguage?: () => TranslationClient;
}
export type Preferences = { tun: boolean; mixin: boolean; tapMode: string; tapAllowMulticast: boolean };
export type Accepted = Preferences & {
    config: Config;
    submitted?: string;
    tapAuthorized: boolean;
    profileTime?: string;
    target: ProfileTarget;
    readProfileSource: RefreshDependencies["readProfileSource"];
};
export type Completed = Accepted & { mode: string; tapActive: boolean };
export type Applied = Preferences & { tapActive: boolean; tunnelActive: boolean };
export type Pending = {
    controller: AbortController;
    startupTun?: import("./startup-tun").StartupTunAttempt;
    comparison?: Promise<void>;
    fileReview?: Promise<unknown>;
    fileVersion?: { version: string; writeVersion?: string };
    replacement?: "changed" | "unreadable";
    target: ProfileTarget;
    readProfileSource: RefreshDependencies["readProfileSource"];
    interfaceName: string;
    priorSelection?: ProfileActivation;
    invalidated: boolean;
    result?: Promise<unknown>;
};
