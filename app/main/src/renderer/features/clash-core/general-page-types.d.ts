export interface GeneralLabels {
    IPaddress(): string;
    askRestartAPP(): string;
    automaticUpgradeCompleted(): string;
    cancel(): string;
    changeBindAddress(): string;
    changeBindAddressDescribe(): string;
    changeLogLevel(): string;
    changeMixedPort(): string;
    checkForUpdate(): string;
    cmmandsInCopied(): string;
    copy(): string;
    copyCommand(): string;
    copyCommandsOnly(): string;
    copyProxySettingCommands(): string;
    copyURL(): string;
    openDashboard(): string;
    confirmDashboard(options: { url: string }): string;
    dashboardPrivacy(options: { address: string }): string;
    dashboardPortUnavailable(): string;
    dashboardLaunchFailed(): string;
    custom(): string;
    defaultGateway(): string;
    deviceTAP(): string;
    download(): string;
    downloadDbErrGeoIP(): string;
    failTo(): string;
    hadBeenReleased(): string;
    homeDirectory(): string;
    homeDirectoryOpenFailed(): string;
    inputFieldAlternative(): string;
    install(): string;
    installMethod(): string;
    installed(): string;
    invalidPort(): string;
    ipv4Required(): string;
    later(): string;
    logLevelSelection(): string[];
    makeSureYouHave(): string;
    maxMindLicenseKey(): string;
    mixedPortChangeFailed(): string;
    mixedPortCheckFailed(): string;
    mixedPortCheckUnknown(): string;
    mixedPortRollbackFailed(): string;
    mixedPortSaveFailed(): string;
    mixedPortFilesUnconfirmed(): string;
    mixedPortVerifyFailed(): string;
    networkAppliedState(): string;
    networkCoreTunOn(): string;
    networkCoreTunOff(): string;
    networkCoreTunUnknown(): string;
    tunStillOff(): string;
    tunStillOn(): string;
    tunUnknownOn(): string;
    tunDisabledByMixin(): string;
    tunWifiPending(): string;
    tunEnabledByConfig(): string;
    networkTapTracked(): string;
    networkTapUntracked(): string;
    networkApplying(): string;
    networkConfiguration(): string;
    networkDisabled(): string;
    networkEnabled(): string;
    networkStateUnavailable(): string;
    newBindAddress(): string;
    newPort(): string;
    notInstallTapDevice(): string;
    notRemoveTapDevice(): string;
    tapSetupTimedOut(): string;
    tapSetupArchitecture(): string;
    tapSetupRestart(): string;
    tapSetupIncomplete(): string;
    tapSetupMissing(): string;
    tapStatusUnknown(): string;
    note(): string;
    now(): string;
    nowVersionUpToDate(): string;
    nowVersionUpToDateDescribe(): string;
    openTerminalSetProxy(): string;
    portUnavailable(): string;
    previewSubmittedConfiguration(): string;
    recommended(): string;
    reinstallDescribeWithTAP(): string;
    reloadAPP(): string;
    restart(): string;
    restartingCore(): string;
    runAsAdmin(): string;
    selectTterminal(): string;
    server(): string;
    serviceCoreLocal(): string;
    serviceCoreManaged(): string;
    serviceCoreUnconfirmed(): string;
    serviceHelperReachable(): string;
    serviceHelperUnavailable(): string;
    serviceInstalled(): string;
    serviceManagement(): string;
    serviceMode(): string;
    serviceModeCtrlSysProxy(): string;
    serviceNotInstalled(): string;
    serviceRefreshStatus(): string;
    serviceRetryManagement(): string;
    serviceStateUnknown(): string;
    silentDescribe(): string;
    subnetMask(): string;
    success(): string;
    tapDeviceInstalled(): string;
    tapDeviceRemoved(): string;
    uninstall(): string;
    update(): string;
    updateCheckFailed(): string;
    updateDbGeoIP(): string;
    updated(): string;
    updating(): string;
    updatingDbNotAllowedCFW(): string;
}
export interface GeneralView {
    version: string;
    clashStatus: unknown;
    setupSwitches(): unknown;
    refreshFirewallStatus(): Promise<unknown>;
    invalidateCoreVersion(): unknown;
    confData: Record<string, unknown>;
    $nextTick(): Promise<unknown>;
    clashApi: import("./general-status-controller").GeneralStatusView["clashApi"] &
        import("./general-config-controller").GeneralConfigView["clashApi"];
    setConfData: import("./general-config-controller").GeneralConfigView["setConfData"];
    patchSettings: import("./general-config-controller").GeneralConfigView["patchSettings"];
    setIsFirewallRuleExist: import("./general-config-controller").GeneralConfigView["setIsFirewallRuleExist"];
    $setAutoLaunch: import("./general-config-controller").GeneralConfigView["$setAutoLaunch"];
    [key: string]: unknown;
    settings: Record<string, unknown> & {
        proxyCore: string;
        legacyTapMode?: unknown;
        legacyTapEnabled?: unknown;
        mixinText?: string;
        mixinCode?: string;
        mixinType?: number;
        ssidStrategyText?: string;
        editorFontSize?: number;
    };
    homeState: {
        coreRunRevision?: number;
        profileActivation?: import("../../../shared/core/network/profile-refresh-state").ProfileActivation | null;
        tapActive?: boolean;
        proxyBusy: boolean;
        proxyOperation?: string;
        coreStatusPending?: boolean;
        coreRestorePending?: boolean;
        tunSettings: Record<string, unknown>;
        newVersionInfo: {
            url?: string;
            version?: string;
            displayVersion?: string;
            log?: string;
            releasePage: string;
            reactions?: unknown;
            reactionClick?: unknown;
        };
    };
    homeOperations: {
        requestProfileToggle(kind: string, value: unknown): Promise<unknown>;
        requestSystemProxy(value: boolean): Promise<boolean>;
        runProxyOperation(kind: string, action: () => Promise<unknown>): Promise<unknown>;
        rebindActiveTap(port: number): Promise<void>;
        setupTapDevice(
            install: boolean
        ): Promise<
            | { result: boolean | { tapStopped: true; setupFailed: string }; canRefresh: () => boolean }
            | { superseded: true }
        >;
        refreshTapAfterSetup(
            expected?: boolean,
            current?: () => boolean
        ): Promise<{ success: boolean; message?: string; superseded?: boolean }>;
        retryServiceManagement(): Promise<boolean>;
        setServiceOperation(value: string): void;
        setSSIDOptions(): unknown;
        checkForUpdate(): Promise<unknown>;
        handlerRestartClash(): Promise<unknown>;
    };
    $alert(options: Record<string, unknown>): Promise<unknown>;
    $code(options: Record<string, unknown>): Promise<{ code?: string }>;
    $dns(): Promise<unknown>;
    $script(options: object): Promise<unknown>;
    $select(options: Record<string, unknown>): Promise<[number, string | { value: boolean }[]]>;
    $input(options: {
        title: string;
        data: {
            name: string;
            key: string;
            placeholder?: string | number;
            value?: unknown;
            validate?: (value: string) => string;
        }[];
        [key: string]: unknown;
    }): Promise<Record<string, string>>;
    applyServiceChange(action: string, method?: unknown): Promise<unknown>;
    refreshServiceStatus(): Promise<unknown>;
    refreshTapStatus(): Promise<unknown>;
    setupComponent(): unknown;
    copyProxyCommands(): unknown;
    updateGeoipDB(): unknown;
    reloadElectron(): Promise<unknown>;
    autoLaunchLoading: boolean;
    autoLaunchPending: boolean;
    systemProxyLoading: boolean;
    geoipUpdateTime: string;
    geoipUpdating: boolean;
    serviceDialogOpen: boolean;
    firewallChecking: boolean;
    serviceNeedUpdate: boolean;
    serviceDetails: {
        installed: boolean | null;
        reachable: boolean | null;
        managed: boolean;
        local: boolean;
        reason?: string;
    };
    serviceStatusMessage(): string;
    isLocalMode: boolean;
    isMixinEnable: boolean;
    isTunEnable: boolean;
    isSystemProxyOn: boolean;
    isSilentUpgraded: boolean;
    isTapManagementVisible: boolean;
    systemProxyBusy: boolean;
    proxyBusy: boolean;
    bindAddress: string;
    clashPath: string;
    controllerPort: number;
    secret: string;
    port: number;
    networkStateKnown: boolean;
    networkProfile: GeneralView["currentProfilePayload"] | null;
    tunReportTarget: object | null;
    reportedTun: boolean | null;
    tunReportWarning: string;
    tunReportLabel: string;
    tunLoading: boolean;
    tunNotice: string;
    networkWarnings: string[];
    currentProfilePayload: { tun?: { enable?: boolean } };
}
export interface GeneralDependencies {
    openHome(directory: string): Promise<unknown>;
    sessionFor(view: GeneralView): import("./general-page-session").GeneralPageSession;
    getLanguage(): GeneralLabels;
    platform: { isWindows(): boolean; isMacOS(): boolean; isLinux(): boolean };
    cache: {
        get(key: string): unknown;
        put(key: string, value: unknown): unknown;
    };
    keys: Record<string, string>;
    electron: {
        ipcRenderer: { invoke(channel: string, ...args: unknown[]): Promise<unknown> };
        shell: { openExternal(url: string): Promise<unknown> };
        clipboard: { writeText(text: string): void };
    };
    yaml: { stringify(value: unknown): string };
    terminal: { open(selection: number, admin: boolean, port: number): Promise<unknown>; loopback(): unknown };
    coreConfigRepository: {
        load(home: string): Promise<Record<string, unknown>>;
        reset(home: string): Promise<unknown>;
        updateGeoip(
            home: string,
            options: { url: string; token: string },
            progress: (percent: number) => void
        ): Promise<unknown>;
    };
    getNetworkInterfaces(): Promise<{ name: string; address: string }[]>;
    utilities: {
        notify(title: string, message: string, silent: boolean): unknown;
        showMessageBox(options: Record<string, unknown>): Promise<{ response: number }>;
    };
    statusFor(view: GeneralView): {
        refreshTapStatus(): Promise<unknown>;
        refreshServiceStatus(): Promise<unknown>;
        refreshFirewallStatus(): Promise<unknown>;
        setupComponent(): unknown;
        invalidateCoreVersion(): unknown;
        fetchCoreVersion(): unknown;
    };
    serviceFor(view: GeneralView): { apply(action: string, method?: unknown): Promise<unknown> };
    configFor(view: GeneralView): {
        toggleFirewall(): unknown;
        toggleAllowLan(): unknown;
        toggleIPv6(): unknown;
        changeLogLevel(level: string): Promise<unknown>;
        toggleAutoLaunch(): unknown;
        changeMixedPort(port: number): Promise<unknown>;
        changeBindAddress(address: string): Promise<unknown>;
    };
}

type ConfigDeps = import("./general-config-controller").GeneralConfigDependencies;
type StatusDeps = import("./general-status-controller").GeneralStatusDependencies;
type InternalOwners = "sessionFor" | "statusFor" | "serviceFor" | "configFor";
export type GeneralOptionsInputs = Omit<GeneralDependencies, InternalOwners | "getLanguage"> &
    Pick<ConfigDeps, "path" | "checkMixedPort" | "firewall" | "schedule"> &
    Omit<StatusDeps, "reportFailure" | "getTapInstalled"> & {
        getLanguage(): import("../../../shared/core/i18n/language").TranslationClient;
        getTapInstalled?: StatusDeps["getTapInstalled"];
        getNetworkDiagnostics?: (view: GeneralView) => string[];
        service: ConstructorParameters<typeof import("./general-service-controller").GeneralServiceController>[1];
        utilities: { updateYaml: ConfigDeps["updateYaml"] };
        repeat?: typeof setInterval;
    };
export type PageInputs = GeneralOptionsInputs & {
    defineComponent: import("../../core/ui/component-contract").PageFactory;
    Vuex: typeof import("vuex");
    version: string;
    components: Record<string, import("vue").Component>;
    readCoreLog(lines: number): Promise<string>;
    utilities: {
        buildTunConfig: (settings: Record<string, unknown>, core: unknown) => unknown;
    };
    scheduler: { add(task: () => Promise<void>, delay: number): string; stop(id: string): unknown };
    getNetworkAddresses(): Promise<NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]>>;
};

export interface Adapter {
    name: string;
    addrs: import("node:os").NetworkInterfaceInfo[];
}
export type TunFields = {
    ipv6?: boolean;
    stackType?: number;
    nameServers?: string[];
    fallbackServers?: string[];
    defaultNameservers?: string[];
    fakeIPFilters?: string[];
    nameserverPolicy?: Record<string, unknown>;
    isAutoDetectInterface?: boolean;
    interfaceName?: string;
    dnsHijacks?: string[];
    isAutoRedir?: boolean;
    isAutoRedirAutoRoute?: boolean;
    mihomoAutoRedirect?: boolean | null;
};

export interface PageState {
    clashPath: string;
    logFilePath: string;
    errors: string[];
    tunSettings: TunFields;
    userDNS: string[];
    isDevMode: boolean;
    clashStatus: unknown;
    confData: Record<string, unknown>;
    isMixinEnable: boolean;
    isTunEnable: boolean;
    status: unknown;
    isWindowShow: boolean;
    isLocalMode: boolean;
    isLaunching: boolean;
    isSystemProxyOn: boolean;
    isSilentUpgraded: boolean;
    isFirewallRuleExist: boolean;
    currentProfilePayload: Record<string, unknown>;
    matchedSSID: unknown;
}
