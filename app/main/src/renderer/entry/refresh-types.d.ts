import type { ApplicationSettings } from "../core/storage/application-settings";
import type { TunSettings } from "../features/tun/build-tun-config";
import type { ProfileList } from "../../shared/core/ipc/contracts";
import type { TranslationClient } from "../../shared/core/i18n/language";
import type { createProfileApplication } from "../features/profiles/profile-application";
import type { CleanupApi } from "../features/connections/disconnect-cleanup";

type Config = Record<string, unknown> & {
    tun?: { enable?: boolean; "auto-detect-interface"?: boolean };
    dns?: { enable?: boolean; listen?: string };
};
type Menu = { path: string }[];
export interface RefreshView {
    isTunEnable: boolean;
    isMixinEnable: boolean;
    isSystemProxyOn: boolean;
    settings: ApplicationSettings & { connProxyDisconnect?: boolean };
    profiles: ProfileList;
    profilesPath: string;
    mode: string;
    clashStatus: string | symbol;
    clashApi: CleanupApi & {
        selectProxy(group: string, proxy: string): Promise<unknown>;
        putConfig: (body: { payload: string }, options: object) => Promise<{ status: number }>;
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
export type NetworkEffects = { hasTap(): Promise<boolean>; renewDhcp(): Promise<unknown>; invalidateTap?(): void };
export type RefreshDependencies = Omit<Parameters<typeof createProfileApplication>[0], "effects" | "clashApi"> & {
    platform: NodeJS.Platform;
    profileNetworkEffects: NetworkEffects;

    setDns: (addresses: string[]) => Promise<unknown>;
    messages: { tunInterface: string; tapInterface: string };
    getLanguage?: () => TranslationClient;
    onProfileApplied?: () => void;
    onDisconnectCleanupError?: () => void;
};
export interface TapSetup {
    hasTap: NetworkEffects["hasTap"];
    connectedStatus: string | symbol;
    getLanguage?: () => TranslationClient;
}
export type Preferences = { tun: boolean; mixin: boolean; tapMode: string; tapAllowMulticast: boolean };
export type Accepted = Preferences & { config: Config; submitted?: string; authorized: boolean; profileTime?: string };
export type Completed = Accepted & { mode: string; tapActive: boolean };
export type Applied = Preferences & { tapActive: boolean; tunnelActive: boolean };
export type Pending = { controller: AbortController; invalidated: boolean; result?: Promise<unknown> };
