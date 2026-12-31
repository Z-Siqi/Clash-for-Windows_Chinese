// Settings are loaded lazily. Known preferences have specific types while
// unrecognized saved keys remain available for forward compatibility.
export interface ApplicationSettings {
    [key: string]: unknown;
    proxyCore?: "clash" | "mihomo";
    systemTheme?: boolean;
    theme?: number;
    fontFamily?: string;
    useSystemEmoji?: boolean;
    actionScriptsEnabled?: boolean;
    allowHttpExternalLinks?: boolean;
    allowRemoteProfileParsers?: boolean;
    bypassText?: string;
    checkForUpdates?: boolean;
    clashAuthentication?: string;
    connChainType?: number;
    connProfile?: boolean;
    connProxy?: number;
    connProxyDisconnect?: boolean;
    logPreloadLineCount?: number;
    logRetentionDays?: number;
    disableLoadingAdsLink?: boolean;
    editor?: number;
    editorFontSize?: number;
    enableDHCPServer?: boolean;
    hideTrayIcon?: boolean;
    hideUnselectableGroup?: boolean;
    allowRemoteGroupIcons?: boolean;
    iconDefault?: string;
    iconSystemProxy?: string;
    innerServerPort?: number | string;
    interfaceName?: string;
    isUsingResetDNSServers?: boolean;
    legacyTapMode?: string;
    mixinCode?: string;
    mixinText?: string;
    mixinType?: number;
    pacContentText?: string;
    profileParsersText?: string;
    proxyDelayType?: number;
    proxyItemWidth?: string;
    proxyMiniListWidth?: string;
    randomMixedPort?: boolean;
    resetDNSServers?: string[];
    runTimeFormat?: string;
    selectAfterUpdated?: boolean;
    shortcutScriptMode?: string;
    showNewVersionIcon?: boolean;
    showNotifications?: boolean;
    showTrayProxyDelayIndicator?: boolean;
    specifyHttpProxyProtocol?: boolean;
    ssidStrategyText?: string;
    staticSystemProxyHost?: string;
    systemProxyTypeIndex?: number;
    tapAllowMulticast?: boolean;
    titleBarText?: string;
    trayOrders?: string[][];
    trayProxiesStyle?: number;
    trayScriptInterval?: number;
    trayScriptManualRunTime?: number;
    trayScriptPath?: string;
    trayText?: string;
    unsafeURLOriginsText?: string;
    unsafeURLsText?: string;
    useModeIcons?: boolean;
}

// The TUN dialog stores these fields separately from application preferences.
export interface TunSettings {
    ipv6?: boolean;
    nameServers?: string[];
    fallbackServers?: string[];
    defaultNameservers?: string[];
    fakeIPFilters?: string[];
    nameserverPolicy?: Record<string, unknown>;
    stackType?: number;
    interfaceName?: string;
    isAutoDetectInterface?: boolean;
    dnsHijacks?: string[];
    isAutoRedir?: boolean;
    isAutoRedirAutoRoute?: boolean;
    mihomoAutoRedirect?: boolean | null;
    mihomoTun?: Partial<import("../network/mihomo-tun").MihomoTunOptions>;
}
