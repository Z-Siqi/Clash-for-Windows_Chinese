// Types used by the Profiles page's Vue adapters and operation controllers.
import type { ComponentCustomProperties } from "vue";
import type { ProfileEntry, ProfileList } from "../../../shared/core/ipc/contracts";
import type { SelectionOperations } from "./profile-selection-controller";

export type Profile = ProfileEntry & {
    name: string;
    url?: string;
    homeWeb?: string;
    interval?: number;
    headers?: string;
    cron?: string;
    subInfo?: { upload?: number; download?: number; total?: number; expire?: number };
};
export type Profiles = Record<string, unknown> & {
    files: Profile[];
    index: number;
    recovery?: ProfileList["recovery"];
};
export type Parser = { url?: string; reg?: string };
export type ProfilesView = ComponentCustomProperties & {
    pfs: Profiles;
    profilesPath: string;
    profileFilesDirectory: string;
    profileSwitchBlocked: boolean;
    profileSelectionUnconfirmed: boolean;
    waitingForStartupProfile: boolean;
    profileStatus?: import("../../../shared/core/network/profile-refresh-state").ProfileActivation | null;
    homeState: {
        proxyBusy: boolean;
        coreRestorePending: boolean;
        coreRunRevision?: number;
        profileApplyRevision?: number;
        profileActivation?: import("../../../shared/core/network/profile-refresh-state").ProfileActivation | null;
    };
    homeOperations: SelectionOperations & {
        recheckRunningProfile: (current: () => boolean) => Promise<void>;
        captureFileReview: (
            filename: string
        ) => import("../../../shared/core/network/profile-refresh-state").ProfileFileReview | undefined;
        checkDownload: (failure: { code?: string; targetTime?: string }) => Promise<void>;
    };
    btnType: number;
    checkingChoices: boolean;
    downloadNotice: "" | "deferred" | "incomplete" | "downloaded";
    editProfileName: string;
    editProfileType: number;
    inputFocus: boolean;
    subUrl: string;
    profileCancellations: Record<string, (reason: string) => void>;
    dragSelectedName: string;
    qrcodeURL: string;
    now: unknown;
    loadingProfileIndex: number[];
    profileModificationTimes: Record<string, number>;
    profiles: Profile[];
    reorderProfiles: (payload: { times: string[] }) => Promise<unknown>;
    appendProfile: (payload: { profile: ProfileEntry }) => Promise<unknown>;
    localCopy: (name: string, sourceTime?: string, source?: string) => Promise<void>;
    refreshModificationTimes: () => Promise<unknown>;
    startProfileFileMonitoring: () => unknown;
    switchProfile: (
        index: number,
        refreshOnly?: boolean,
        matchesDownload?: (digest: string) => boolean
    ) => Promise<boolean | void>;
    handleOpenHomeWeb: (url: string) => unknown;
    handleCopyProfile: (profile: Profile) => unknown;
    handleDeleteProfile: (index: number) => unknown;
    handleEditItem: (index: number) => unknown;
    handleDownload: () => unknown;
    handleQrcodeOpen: (profile: Profile) => unknown;
    handleParserInfoShow: (profile: Profile) => unknown;
    handleRunScirpt: (profile: Profile) => unknown;
    openProfile: (profile: ProfileEntry, externally?: boolean) => unknown;
    openProfileInFolder: (profile: Profile) => unknown;
    makeDiff: (profile: Profile) => unknown;
    editProfile: (profile: Profile) => unknown;
    editProfileRule: (profile: Profile) => unknown;
    matchingParserCount: (profile: Profile) => Parser[];
    parserHint: (parser: Parser) => string;
    patchProfile: (payload: { time: string; patch: Record<string, unknown> }) => unknown;
    deleteProfile: (payload: { index: number }) => unknown;
    updateSubscription: (
        profile: ProfileEntry,
        options?: { ignoreSelectAfterUpdated?: boolean }
    ) => Promise<boolean | void>;
    updateConfig: (options: { url: string; headers?: string }) => Promise<boolean>;
};
