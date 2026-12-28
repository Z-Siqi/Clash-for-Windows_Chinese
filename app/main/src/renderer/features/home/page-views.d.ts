import type { ComponentCustomProperties } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import type { HomeRuntimeHost } from "./home-runtime";
import type { HomeView } from "./operation-workflow";
import type { TrafficView, Traffic } from "./traffic-session";

import type { createHomeRuntimeMethods } from "./page-runtime-methods";
import type { HomeConfigurationRuntime } from "./page-options";

export type AppState = ComponentCustomProperties["$store"]["state"]["app"];

export type HomePageView = Omit<HomeRuntimeHost, "createConfigurationRuntime" | "profiles" | "clashStatus"> &
    HomeView &
    ComponentCustomProperties &
    ReturnType<typeof createHomeRuntimeMethods> &
    Pick<
        AppState,
        | "profiles"
        | "profilesPath"
        | "logFilePath"
        | "mode"
        | "currentProfilePayload"
        | "isSystemProxyOn"
        | "tunSettings"
        | "confData"
        | "status"
    > & {
        clashStatus: AppState["clashStatus"];
        pfs: AppState["profiles"];
        changeProfileIndex(value: {
            index: number;
            time: string;
            current: () => boolean;
            sourceDigest: string;
        }): Promise<unknown>;
        finalInterfaceName: string;
        setCurrentProfilePayload(update: { payload: Record<string, unknown> }): void;
        spawnTun2socks(options: {
            isCurrent: () => boolean;
            signal?: AbortSignal;
            allowMulticast: boolean;
        }): Promise<unknown>;
        mixedPort: number;
        proxyBusy: boolean;
        modeChangeTask: Promise<boolean | void> | null;
        modeWritePending: boolean;
        profileActivation: import("../../../shared/core/network/profile-refresh-state").ProfileActivation | null;
        coreRestorePending: boolean;
        invalidateProfileRefresh(): void;
        recheckRunningProfile(current: () => boolean): Promise<void>;
        captureFileReview(
            filename: string
        ): import("../../../shared/core/network/profile-refresh-state").ProfileFileReview | undefined;
        checkDownload(failure: { code?: string; targetTime?: string }): Promise<void>;
        refreshTapAfterSetup(installed?: boolean, current?: () => boolean): Promise<unknown>;
        setupTapDevice(install?: boolean): Promise<unknown>;
        showLogsFolder(openFolder?: boolean): unknown;
        openProfilesFolder(): Promise<unknown> | undefined;
        retryServiceManagement(): Promise<unknown>;
        requestProfileSelection(action: () => Promise<unknown>): Promise<unknown>;
        initProfilesFolder(): Promise<import("./profile-startup").PreparedProfiles | undefined>;
        createConfigurationRuntime(): HomeConfigurationRuntime;
        tun2socks: { pid?: number } | null;
        setProfilesRecovery(value: { recovery: unknown }): void;
        loadProfiles(): Promise<unknown>;
        setMode(value: { mode: string; current?: () => boolean }): Promise<boolean | void>;
        changeProfile(value: unknown): Promise<unknown>;
        createTunRuntime(): ReturnType<import("./page-options").HomePageDependencies["createTunRuntime"]>;
        killSpawned(process: { pid?: number } | null): Promise<unknown>;
        resetDNS(): Promise<unknown>;
        killClashCore(): Promise<unknown>;
        $getTrayIcon(active: boolean, mode: string): string;
        $router: Router;
        $nextTick(): Promise<unknown>;
    };

export type WidgetView = ComponentCustomProperties &
    TrafficView &
    Pick<
        AppState,
        | "mode"
        | "status"
        | "clashStatus"
        | "isSystemProxyOn"
        | "isAppSuspend"
        | "shouldUseDarkTheme"
        | "confData"
        | "isMixinEnable"
        | "isTunEnable"
    > & {
        speed: Traffic;
        canvas: HTMLCanvasElement | null;
        renderedData: unknown;
        theme: string;
        colors: string[];
        capMode: string;
        trayIconImg: HTMLImageElement | null;
        settings: ComponentCustomProperties["settings"] & {
            trayColorTransparent?: boolean;
            trayColorForeground?: string;
        };
        finalText: string | string[];
        keyboardClickTimes: number;
        startTime: number;
        runningTime: string;
        intervalId: string | null;
        keyboardShortcutsIntervalID: ReturnType<typeof window.setInterval> | null;
        isShowKeyboardShortcuts: boolean;
        isAllowSort: boolean;
        menuItemsWithOrder: Array<{ path: string }>;
        tabs: Array<{ path: string }>;
        selectedIdx: number;
        setMenuItems(value: { items: Array<{ path: string }> }): void;
        $route: RouteLocationNormalizedLoaded;
        $router: Router;
        isWinMax: boolean;
        isPinned: boolean;
        isFullScreen: boolean;
        pinSupported: boolean;
        pinPending: boolean;
        onWindowEvent: (event: unknown, ...args: unknown[]) => void;
        setupRequest(): void;
        stopRequest(): void;
        updateInterval(): null;
        trayRenderData(orders: string[][], transparent: boolean | undefined, foreground: string): unknown;
        withUnit(
            value: number,
            precision?: number,
            promoteLargeValue?: boolean
        ): { speed: number | string; unit: string };
        calcRunTime(format?: string): string;
        refreshTimeTicking(): void;
    };
