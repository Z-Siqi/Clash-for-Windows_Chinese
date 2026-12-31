"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
    createTranslator,
    languageIndex,
    languageLocale,
    initialLanguageIndex,
    getSystemLanguage
} = require("../../main/src/shared/core/i18n/language");
const { createRendererLanguage } = require("../../main/src/renderer/entry/language-runtime");
const { createTrayState, registerTrayStateIpc } = require("../../main/src/main/features/tray/tray-state");

test("unselected language follows the primary OS UI language with English as the unsupported fallback", () => {
    for (const locale of ["zh", "zh-CN", "zh-TW", "zh-Hans-CN", "ZH_hant_TW"]) {
        assert.equal(initialLanguageIndex(null, locale), 0);
    }
    for (const locale of ["en", "en-US", "en-GB", "ja-JP", "fr-FR", "de", "", undefined]) {
        assert.equal(initialLanguageIndex(null, locale), 1);
    }
    assert.equal(initialLanguageIndex(0, "en-US"), 0);
    assert.equal(initialLanguageIndex(1, "zh-CN"), 1);
});

test("native language selection uses the first preferred UI language rather than the regional locale", () => {
    assert.equal(
        getSystemLanguage({ getPreferredSystemLanguages: () => ["en-GB", "zh-CN"], getLocale: () => "zh-CN" }),
        "en-GB"
    );
    assert.equal(
        getSystemLanguage({ getPreferredSystemLanguages: () => ["fr-FR", "zh-CN"], getLocale: () => "zh-CN" }),
        "fr-FR"
    );
    assert.equal(
        initialLanguageIndex(null, getSystemLanguage({ getPreferredSystemLanguages: () => ["fr-FR", "zh-CN"] })),
        1
    );
    assert.equal(getSystemLanguage({ getPreferredSystemLanguages: () => [], getLocale: () => "zh-CN" }), "zh-CN");
    assert.equal(getSystemLanguage({}), "en");
});

test("i18n preserves migrated catalogs apart from reviewed additions and copy updates", () => {
    const hashes = {
        "zh-CN": "16d6071946c5b48f3d11d77cfd2cd8115e71f4fa4827b63d4b1c8ad061cfe1d6",
        "en-US": "197485eb13322bf35d48cbcba405828e21b5d420ae2ca24385e30e2c88b79170"
    };
    const chinese = require("../../main/src/shared/core/i18n/locales/zh-CN.json");
    const renamedChineseMessages = {
        latencyTestURLDescribe: "设置在代理模块中单击延迟测试按钮时使用的 URL",
        lines: "线程",
        stackTUN: "TUN 码(TUN Stack)",
        lightweightModeDescribeStart:
            "关闭仪表板后打开以终止应用程序进程,\n            但保持 Clash Core 在后台运行。\n            届时，CFW 提供的大部分功能将不可用\n            ",
        TUNmodeDescribe: "类似于虚拟网卡，启用后可代理所有应用。要启用此模式，请先安装服务模式",
        TAPinstallDescribe:
            "名为 “cfw-tap” 的适配器会将您的数据路由到Clash中.\n\n如果弹出安装框, 请继续单击 “下一步”,  直到安装完成",
        TAPdeviceManagement: "虚拟网卡设置管理",
        mixin: "混合配置",
        mixinAllowsDescribe: "Mixin允许您覆盖原始配置文件",
        customizeTrayIconInProxyDescribe: "设置当 系统代理/TUN/混合配置 开启时的任务栏图标",
        titleBarTextDescribeFifth: "Mixin 状态，开或关",
        breakWhenModeChangeDescribe:
            "在 Rule（规则）、Global（全局）、Direct（直连）或 Script（脚本）之间切换时，断开所有核心连接。此处不指 System Proxy、TUN 或 Mixin 开关。",
        breakWhenProxyDisabledDescribe:
            "成功关闭 System Proxy，或关闭 TUN/Mixin 并实际停用 TUN/TAP 后，断开操作前已存在的核心连接。开启代理或普通配置刷新不会触发此选项，操作后新建的连接会保留。默认开启。",
        interfaceNameDescribe: "像 Mixin 一样设置接口名覆盖，以后会移除",
        editMixinContent: "编辑 Mixin 内容"
    };
    const clarifiedEnglishMessages = {
        latencyTestURLDescribe: "Set the URL used when clicking the Delay Test button in the Proxies module",
        fiterByKeywords: "fiter by keywords",
        lightweightModeDescribeStart:
            "Turn on to terminate app processes after closing the dashboard,\n            but keep Clash Core running in the background. Most of the。\n            features provided by CFW will be unavailable then.\n            ",
        TUNmodeDescribe:
            "To enable this mode, please install Service Mode first. After enabling, all applications can be proxied.",
        TAPinstallDescribe:
            "An adapter named “cfw-tap” will route your data into clash.\n\n If the installation box pops up, keep clicking “Next”, until the installation is complete.",
        mixinAllowsDescribe: "Mixin allows you to overwrite the original configuration file"
    };
    const additionalMessages = new Set([
        "logRetention",
        "logRetentionDescribe",
        "logRetentionUnit",
        "logRetentionUnit_one",
        "logRetentionInvalid",
        "sniffHost",
        "rulePayload",
        "proxyChain",
        "providerChain",
        "inboundName",
        "inboundIP",
        "inboundPort",
        "remoteDestination",
        "sourceGeoIP",
        "destinationGeoIP",
        "sourceASN",
        "destinationASN",
        "process",
        "specialProxy",
        "specialRules",
        "rematchName",
        "providerRefreshFailed",
        "providerSaveUnconfirmed",
        "inlineProviderHint",
        "ruleProviders",
        "providerHealthCheck",
        "proxyAutomatic",
        "proxyUnpin",
        "proxyPin",
        "proxyFixed",
        "remoteGroupIcons",
        "remoteGroupIconsHint",
        "runtimeMihomo",
        "runtimeLifetime",
        "runtimeField",
        "runtimeSubmitted",
        "runtimeEffective",
        "runtimeGroups",
        "runtimeRules",
        "runtimeRuleStats",
        "runtimeNoRules",
        "runtimeDisable",
        "runtimeApplied",
        "runtimeStale",
        "runtimeFailed",
        "runtimeSnifferNeeded",
        "clearDnsCache",
        "clearFakeIp",
        "dnsCacheCleared",
        "runtimeGeoUpdate",
        "runtimeGeoHelp",
        "runtimeGeoConfirm",
        "runtimeGeoDone",
        "profileScriptUnsupported",
        "profileScriptModeAdjusted",
        "profileScriptInactive",
        "profileRelayUnsupported",
        "profileUidLinux",
        "subRule",
        "newSubRule",
        "invalidSubRule",
        "invalidRule",
        "condition",
        "ruleOptions",
        "invalidProfileOption",
        "profileNodeName",
        "profileRequiredHint",
        "profileOneOf",
        "profileOneOfHint",
        "profilePeerHint",
        "profileChooseCipher",
        "profileCipher",
        "profileDropHere",
        "profileGroupHint",
        "profileIconHint",
        "profileIconRemoteOff",
        "profileIconFailure",
        "profileIconUnsupported",
        "profileGroupHidden",
        "profileExactlyOne",
        "profileExactlyOneHint",
        "profileAuthentication",
        "profileOpenVpnAuthHint",
        "optionalNodeFields",
        "nodeListHint",
        "nodeMappingHint",
        "nodeSequenceHint",
        "profileLanFailed",
        "profileLegacySourceConverted",
        "profileLegacySourceUnsupported",
        "profileLegacyListeners",
        "providerReadbackFailed",
        "providerNodesMissing",
        "keyboardSort",
        "windowPin",
        "windowMinimize",
        "windowMaximize",
        "windowRestore",
        "addGroupMember",
        "keyboardTrayOrder",
        "runtimeMemory",
        "runtimeLastHit",
        "runtimeLastMiss",
        "tunMtuInvalid",
        "tunCacheSizeInvalid",
        "tunInterfacesConflict",
        "tunInterfaceInvalid",
        "tunFakeRangeInvalid",
        "coreReviewTitle",
        "coreReviewScript",
        "coreReviewUnavailable",
        "profileSections",
        "profileSectionsHint",
        "profileSectionSniffer",
        "profileSectionGeo",
        "profileSectionLan",
        "profileSectionProxy",
        "profileSectionRule",
        "profileSectionListeners",
        "profileSectionLanHint",
        "profileSectionGeoHint",
        "profileSectionListenerHint",
        "profileSectionProviderHint",
        "profileSectionSnifferHint",
        "profileSectionInUse",
        "profileSectionName",
        "profileSectionDelete",
        "profileSectionList",
        "profileSectionMap",
        "profileSectionUnset",
        "ruleToTop",
        "ruleToBottom",
        "closeConnection",
        "profileModernNodes",
        "profileVmessDefaults",
        "profileLegacyTls",
        "profileLegacyUuid",
        "profileLegacyOptions",
        "profileCipherUnsupported",
        "profileModernRules",
        "profileModernTargets",
        "profileLegacyGlobal",
        "profileModernProviders",
        "profileDynamicUnsupported",
        "profileMissingProviders",
        "profileLegacyMembers",
        "profileLegacySubRules",
        "tunOverrideNotice",
        "tunOverrideWarning",
        "tunRouteInvalid",
        "tunResolversRequired",
        "tunResolverEmpty",
        "tunFilterRuleInvalid",
        "tunRouteSetInvalid",
        "tunRouteSetName",
        "tunNameserverRequired",
        "profileLegacyNetwork",
        "profileLegacyDnsPolicy",
        "profileOverlayRequiresMihomo",
        "profileLegacyDnsSingle",
        "settingsSaveFailed",
        "settingsTemporaryWarning",
        "trayDashboard",
        "trayProxyMode",
        "trayMore",
        "trayDevTools",
        "trayMoveMonitor",
        "traySystemProxy",

        "profileDownloadFailed",
        "profileChooseExisting",
        "profileDownloadCancelled",
        "serviceInstalled",
        "serviceNotInstalled",
        "serviceStateUnknown",
        "serviceHelperReachable",
        "serviceHelperUnavailable",
        "serviceCoreManaged",
        "serviceCoreLocal",
        "serviceCoreUnconfirmed",
        "serviceRetryManagement",
        "serviceRefreshStatus",
        "serviceStartTimedOut",
        "serviceStopUnconfirmed",
        "serviceControllerOccupied",
        "serviceIdentityMismatch",
        "serviceAuthFailed",
        "serviceCredentialsMissing",
        "serviceUpdateRequired",
        "profilesRecovered",
        "profilesUnavailable",
        "profilesRetry",
        "profilesRecoveryTitle",
        "profilesOpenFolder",
        "actionScriptsEnabled",
        "actionScriptsEnabledDescribe",
        "actionScriptNotConfigured",
        "actionScriptsDisabled",
        "advertisementsDisabled",
        "advertisementRisk",
        "noAdvertisements",
        "advertisementsFailed",
        "shortcutUnavailable",
        "updateCheckFailed",
        "saveAndRestart",
        "profileDirectoryConfirm",
        "profileDirectoryBusy",
        "profileDirectoryFailed",
        "profileDirectoryRecoveryFailed",
        "settingsResetRestart",
        "mixedPortChangeFailed",
        "mixedPortCheckUnknown",
        "mixedPortCheckFailed",
        "mixedPortSaveFailed",
        "mixedPortFilesUnconfirmed",
        "mixedPortUnsaved",
        "mixedPortUnconfirmed",
        "mixedPortVerifyFailed",
        "mixedPortTapFailed",
        "mixedPortRollbackFailed",
        "autoRedirectConfirm",
        "autoRedirectConfirmationPending",
        "autoRedirectRequiresRoute",
        "dhcpIdentityReselect",
        "autoRedirectNeedsAutoRoute",
        "dhcpPolicyLimit",
        "tapAllowMulticast",
        "tapAllowMulticastDescribe",
        "connectionsProcessingFailed",
        "tapNoPreviousConfiguration",
        "tapRollbackFailed",
        "profileDeleteWithReferences",
        "anyTlsRequiresMihomo",
        "ipv4Required",
        "copiedToClipboard",
        "profileDeleteReferences",
        "profileReplaceAndDelete",
        "profileDeleteKeepReferences",
        "profileReplacementTarget",
        "profileUnresolvedReferences",
        "profileReferenceCycle",
        "profileEmptyGroup",
        "profileDuplicateName",
        "profileInvalidReferenceName",
        "profileDnsResolverInUse",
        "profileResolverNameInvalid",
        "pacServerPort",
        "pacInvalidLegacyPort",
        "pacUseRandom",
        "pacSetFixed",
        "pacPortRestart",
        "pacCurrentPort",
        "pacPortOccupied",
        "pacPortDenied",
        "pacStartFailed",
        "invalidWebSocketHeaders",
        "profileSwitching",
        "trustedCertificateOrigins",
        "trustedCertificateOriginsDescribe",
        "profileDownloadExceptions",
        "profileDownloadExceptionsDescribe",
        "allowRemoteProfileParsers",
        "allowRemoteProfileParsersDescribe",
        "confirmRemoteProfileParsers",
        "invalidSecuritySetting",
        "allowHttpExternalLinks",
        "allowHttpExternalLinksDescribe",
        "confirmHttpExternalLinks",
        "profileProcessingTimedOut",
        "serviceApplying",
        "serviceRestarting",
        "legacyTap",
        "legacyTapDescribe",
        "networkAppliedState",
        "networkCoreTunOn",
        "networkCoreTunOff",
        "networkCoreTunUnknown",
        "tunStillOn",
        "tunSwitchOff",
        "tunWifiPending",
        "profileWifiTunPending",
        "profileTunUnverified",
        "tunUnknownOn",
        "tunStillOff",
        "tunEnabledByConfig",
        "tunDisabledByMixin",
        "networkTapTracked",
        "networkTapUntracked",
        "networkTunNotActive",
        "networkTunStillActive",
        "networkEnabled",
        "networkDisabled",
        "networkTunOverridden",
        "networkTunFromProfile",
        "networkTunOptionsOverridden",
        "networkDnsOverridden",
        "networkTunDnsDisabled",
        "networkLegacyTapActive",
        "networkBypassHint",
        "networkDnsListen53",
        "breakWhenProxyDisabledScopedDescribe",
        "networkConfiguration",
        "previewSubmittedConfiguration",
        "networkStateUnavailable",
        "networkApplying",
        "resetDNSSettingsHint",
        "resetDNSSettingsDescribe",
        "detectedServers",
        "serviceAlreadyInstalled",
        "later",
        "note",
        "maxMindLicenseKey",
        "fakeIPCacheCleared",
        "fakeIPCacheClearFailed",
        "md5Copied",
        "scriptTestResult",
        "pleaseWait",
        "requiredFieldMissing",
        "diffTitle",
        "externalEditorLaunching",
        "dhcpServiceUnavailable",
        "trustCertificate",
        "certificateErrorTitle",
        "certificateErrorMessage",
        "certificateTrustMessage",
        "dashboardCrashed",
        "dashboardIsolationFailed",
        "checkSystemProxyOnExit",
        "checkDnsOnExit",
        "retryDashboard",
        "openDashboard",
        "confirmDashboard",
        "dashboardPrivacy",
        "dashboardPortUnavailable",
        "dashboardLaunchFailed",
        "homeDirectoryOpenFailed",
        "reloadDashboard",
        "exitApplication",
        "selectProviderFile",
        "editProxyGroupTitle",
        "newProxyGroupTitle",
        "editProxyTitle",
        "newProxyTitle",
        "proxyGroupName",
        "intervalSeconds",
        "clientFingerprintPlaceholder",
        "alpnPlaceholder",
        "idleSessionCheckInterval",
        "idleSessionTimeout",
        "minimumIdleSessions",
        "password",
        "obfsPlaceholder",
        "obfsHostPlaceholder",
        "optionalUsername",
        "optionalPassword",
        "webSocketPath",
        "webSocketHeaders",
        "dnsAnswer",
        "dnsAdditional",
        "dhcpIPRange",
        "rangeFrom",
        "rangeTo",
        "primaryDNS",
        "alternativeDNS",
        "continueAction",
        "profileNotMapping",
        "mixinNotMapping",
        "selectedProfileMissing",
        "profileLocalFile",
        "profileMissingFile",
        "profileEmptyHost",
        "profileSwitchStatus",
        "profileApplyError",
        "profileErrorLocation",
        "profileInvalidYaml",
        "profilePreparationFailed",
        "profileCoreUnknown",
        "profileStartupTunUnknown",
        "profileStartupTunOff",
        "profileTunRetry",
        "profileTunReview",
        "profileTunOverride",
        "profileProxyUnsaved",
        "proxySelectionUnconfirmed",
        "proxyReadFailed",
        "profileRetrySave",
        "profileReapplyStartup",
        "profileNextStartup",
        "profileModeUnsaved",
        "profileModeUnassigned",
        "profileFileChanged",
        "profileReadFailed",
        "profileSaveUnconfirmed",
        "profileViewDraft",
        "profileSelectionUnsaved",
        "profileSelectionUnknown",
        "profileStartupUnknown",
        "profileNoStartup",
        "profileEffectsFailed",
        "profilePreviousAccepted",
        "profileSettingsUnsaved",
        "profileDownloadIncomplete",
        "profileMetadataUnconfirmed",
        "profileDownloadUnconfirmed",
        "profileDownloadDeferred",
        "profileTapRestoreFailed",
        "profileCleanupWarning",
        "profileTapStartFailed",
        "profileTapStopFailed",
        "tapSetupTimedOut",
        "tapSetupArchitecture",
        "tapSetupRestart",
        "tapSetupIncomplete",
        "tapSetupMissing",
        "profileModeFailed",
        "profileDnsFailed",
        "profileGroupWarning",
        "profileCheckChoices",
        "profileDhcpWarning",
        "tapAdapter",
        "tapPermission",
        "tapPermissionDescribe",
        "tapMixinOnly",
        "tapDisable",
        "tapStatusUnknown",
        "tapNotInstalled",
        "tapDisabled",
        "tapRestricted",
        "tapEnabled",
        "tapEnabledDescribe",
        "tapMixinDescribe",
        "tapDisabledDescribe",
        "tapAuthorizationExample",
        "tapYamlAuthorization",
        "tapJsAuthorization"
    ]);
    for (const [locale, hash] of Object.entries(hashes)) {
        const catalog = require(`../../main/src/shared/core/i18n/locales/${locale}.json`);
        // Preserve migration fingerprints across reviewed wording changes.
        const original = Object.fromEntries(
            Object.entries(catalog)
                .filter(([key]) => !additionalMessages.has(key))
                .map(([key, value]) => [
                    key,
                    (locale === "zh-CN" ? renamedChineseMessages : clarifiedEnglishMessages)[key] ?? value
                ])
        );
        assert.equal(createHash("sha256").update(JSON.stringify(original)).digest("hex"), hash);
        for (const key of additionalMessages) {
            assert.ok(typeof catalog[key] === "string" && catalog[key].length > 0);
            const placeholders = (message) => [...message.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
            assert.deepEqual(placeholders(catalog[key]), placeholders(chinese[key]), `${locale}/${key} interpolation`);
        }
        assert.deepEqual(Object.keys(catalog), Object.keys(chinese));
        const labels = createTranslator(locale);
        assert.equal(labels.retryDashboard(), locale === "zh-CN" ? "重试" : "Retry");
        assert.match(
            labels.dashboardIsolationFailed(),
            locale === "zh-CN" ? /安全检查.*停止加载.*重试.*退出/ : /security check.*stopped.*Retry or exit/
        );
        assert.match(
            labels.checkSystemProxyOnExit(),
            locale === "zh-CN"
                ? /无法确认.*退出后请检查系统代理设置/
                : /could not confirm.*After exiting, check your system proxy settings/
        );
        assert.match(
            labels.checkDnsOnExit(),
            locale === "zh-CN"
                ? /无法确认.*退出后.*检查.*DNS/
                : /could not confirm.*After exiting, check the DNS servers/
        );
        assert.match(
            labels.mixedPortTapFailed(),
            locale === "zh-CN" ? /端口已更改.*TAP.*重新应用/ : /port changed.*TAP.*reapply/
        );
        assert.match(
            labels.lightweightModeDescribeStart(),
            locale === "zh-CN" ? /PAC.*TAP.*DNS.*隐藏.*最小化.*退出/ : /PAC.*TAP.*DNS.*hides.*minimizes.*Quit/
        );
        assert.match(labels.networkAppliedState(), locale === "zh-CN" ? /已提交/ : /Submitted/);
        assert.match(labels.tunSwitchOff(), locale === "zh-CN" ? /开关/ : /switch/);
        assert.match(
            labels.profileTunUnverified(),
            locale === "zh-CN" ? /无法确认.*主页/ : /could not be confirmed.*General/
        );
        assert.match(labels.TUNmodeDescribe(), locale === "zh-CN" ? /权限.*路由/ : /permission.*routes/);
        assert.match(labels.networkCoreTunOff(), locale === "zh-CN" ? /内核.*关闭/ : /off.*core/);
        assert.match(labels.networkCoreTunOn(), locale === "zh-CN" ? /内核.*开启/ : /on.*core/);
        assert.match(labels.networkCoreTunUnknown(), locale === "zh-CN" ? /未确认/ : /unconfirmed/);
        assert.match(
            labels.profileStartupTunUnknown(),
            locale === "zh-CN" ? /启动配置.*主页.*关闭 TUN/ : /startup profile.*turning TUN off.*General/
        );
        assert.ok(labels.profileStartupTunUnknown().includes(labels.general()));
        assert.ok(labels.tunUnknownOn().includes(labels.profiles()));
        assert.ok(
            labels
                .profileStartupTunOff({ action: labels.profileReapplyStartup() })
                .includes(labels.profileReapplyStartup())
        );
        assert.match(
            labels.profileTunRetry(),
            locale === "zh-CN" ? /开关未更改.*启动.*再/ : /switch has not changed.*starting.*again/
        );
        assert.match(labels.profileTunReview(), locale === "zh-CN" ? /配置覆写.*再次开启/ : /Mixin.*turn TUN on again/);
        assert.ok(labels.profileTunReview().includes(labels.profiles()));
        assert.match(
            labels.profileTunOverride(),
            locale === "zh-CN" ? /配置文件.*配置覆写.*TUN/ : /profile or Mixin.*TUN/
        );
        const reason = labels.profileCoreUnknown();
        assert.equal(labels.profileApplyError({ reason, location: "" }), reason);
        const location = labels.profileErrorLocation({ line: 5, column: 2 });
        assert.equal(
            labels.profileApplyError({ reason: labels.profileInvalidYaml(), location }),
            labels.profileInvalidYaml() + location
        );
        for (const [key, value] of Object.entries(catalog)) {
            assert.deepEqual(labels.t(key), value, `${locale}/${key}`);
            assert.deepEqual(labels[key](), value, `page adapter ${locale}/${key}`);
        }
    }
});

test("i18n translates from the current selection without changing other translator instances", () => {
    let selected = 0;
    const labels = createTranslator(() => selected);
    const worker = createTranslator(0);
    assert.equal(labels.t("settings"), "设置");
    selected = 1;
    assert.equal(labels.t("settings"), "Settings");
    assert.equal(labels.locale(), "en-us");
    assert.equal(worker.t("settings"), "设置");
    selected = 0;
    assert.equal(labels.t("settings"), "设置");
    assert.equal(labels.t("missing.translation"), "missing.translation");
    assert.equal(labels.t("missing", { defaultValue: "Hello {{name}}", name: "<user>" }), "Hello <user>");
});

test("locale identifiers and old numeric preferences share the same selection policy", () => {
    for (const value of [undefined, null, 0, "0", "zh-CN", "zh-cn"]) {
        assert.equal(languageIndex(value), 0);
        assert.equal(languageLocale(value), "zh-CN");
    }
    for (const value of [1, "1", "en-US", "en-us", -1]) {
        assert.equal(languageIndex(value), 1);
        assert.equal(languageLocale(value), "en-US");
    }
});

test("language selection persists the numeric preference and updates tray IPC without a reload", async () => {
    const saved = [],
        calls = [],
        modifyState = { language: 0 };
    const runtime = createRendererLanguage({
        modifyState,
        cache: { put: (...args) => saved.push(args) },
        ipcRenderer: { invoke: async (...args) => calls.push(args) }
    });
    const labels = runtime.getLanguage();
    await runtime.setLanguageIndex("en-US");
    assert.equal(runtime.getLanguage(), labels);
    assert.equal(labels.t("general"), "General");
    assert.deepEqual(saved, [["language", 1]]);
    assert.deepEqual(calls, [["cfw-language", 1]]);
    await runtime.setLanguageIndex(1);
    assert.equal(calls.length, 1);
    await runtime.setLanguageIndex(0);
    assert.equal(labels.t("general"), "主页");
    assert.deepEqual(calls.at(-1), ["cfw-language", 0]);
});

test("a failed preference write leaves the active language and tray unchanged", () => {
    const modifyState = { language: 0 };
    const runtime = createRendererLanguage({
        modifyState,
        cache: {
            put() {
                throw Error("write failed");
            }
        },
        ipcRenderer: {
            invoke() {
                assert.fail("tray must not change");
            }
        }
    });
    assert.throws(() => runtime.setLanguageIndex(1), /write failed/);
    assert.equal(runtime.getLanguage().t("settings"), "设置");
});

test("language IPC refreshes the native Linux tray after changing its selection", () => {
    const handlers = new Map(),
        refreshed = [],
        state = createTrayState();
    registerTrayStateIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
        state,
        isLinux: () => true,
        getLocalizedMenu() {},
        showMainWindow() {},
        refreshMenu: () => refreshed.push(state.language)
    });
    handlers.get("cfw-language")(null, 1);
    handlers.get("cfw-language")(null, 0);
    assert.deepEqual(refreshed, [1, 0]);
});
