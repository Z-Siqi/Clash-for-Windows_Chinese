// @ts-check
"use strict";

const schema = require("./schema");
const { CLASH_API_OPERATIONS } = require("../network/clash-api-contract");

const IPC_CHANNELS = Object.freeze(
    /** @type {const} */ ({
        APP: "app",
        APP_EXIT: "app-exit",
        APP_OPEN: "app-open",
        APPLICATION_READY: "application-ready",
        APPLICATION_FOLDER: "application-folder",
        APPLICATION_LOG_OPEN: "application-log-open",
        APPLICATION_LOG_WRITE: "application-log-write",
        CFW_LANGUAGE: "cfw-language",
        CFW_REPOSITORY: "cfw-repository",
        CLASH_API: "clash-api",
        CLASH_API_CANCEL: "clash-api-cancel",
        CLASH_CORE_INFO: "clash-core-info",
        CLASH_CORE_STATUS_CHANGE: "clash-core-status-change",
        CLASH_STREAM: "clash-stream",
        CLASH_STREAM_EVENT: "clash-stream-event",
        CLEANUP_DONE: "cleanup-done",
        CLIPBOARD: "clipboard",
        CORE_CONFIG: "core-config",
        CORE_LIFECYCLE: "core-lifecycle",
        CORE_LIFECYCLE_EVENT: "core-lifecycle-event",
        CORE_LOG_OPEN: "core-log-open",
        CORE_LOG_READ: "core-log-read",
        CORE_TYPE_CHANGED: "core-type-changed",
        DHCP: "dhcp",
        DHCP_EVENT: "dhcp-event",
        DIALOG: "dialog",
        DOWNLOAD: "download",
        ENHANCED_TRAY_CLICK: "enhanced-tray-click",
        EXTERNAL_EDITOR: "external-editor",
        EXTERNAL_NAVIGATION: "external-navigation",
        GEOIP_PROGRESS: "geoip-progress",
        GLOBAL_SHORTCUT: "globalShortcut",
        LOOPBACK_PORT: "loopback-port",
        MENU_ITEM_CHANGE: "menu-item-change",
        MIXIN_CHANGED: "mixin-changed",
        MIXIN_CODE_VALIDATE: "mixin-code-validate",
        MODE_CHANGED: "mode-changed",
        NATIVE_ADMIN: "native-admin",
        NATIVE_THEME_UPDATED: "native-theme-updated",
        NATIVE_THEME: "nativeTheme",
        NETWORK_INFO: "network-info",
        POWER_EVENT: "power-event",
        POWER_SAVE_BLOCKER: "powerSaveBlocker",
        PROFILE_DIRECTORY: "profile-directory",
        PROFILE_DOWNLOAD: "profile-download",
        PROFILE_DOWNLOAD_CANCEL: "profile-download-cancel",
        PROFILE_FILES: "profile-files",
        PROFILE_FILES_CHANGED: "profile-files-changed",
        PROFILES_REPOSITORY: "profiles-repository",
        PROVIDER_FILE: "provider-file",
        PROXY_OPERATION_STATE: "proxy-operation-state",
        PUBLIC_CONTENT: "public-content",
        RUN_TRAY_SCRIPT: "run-tray-script",
        SET_ALLOW_UNSAFE_URLS: "set-allow-unsafe-urls",
        SHORTCUT_PRESSED: "shortcut-pressed",
        SHOW_NOTIFICATION: "show-notification",
        SPEED_UPDATE: "speed-update",
        SPEED_UPDATE_WIN: "speed-update-win",
        START_DOWNLOAD: "start-download",
        STATUS_CHANGED: "status-changed",
        SYSTEM_PROXY_CHANGED: "system-proxy-changed",
        TRAY_CREATE_DESTROY: "tray-create-destroy",
        TRAY_PROXIES_ICON: "tray-proxies-icon",
        TRAY_PROXIES_STYLE: "tray-proxies-style",
        TUN_CHANGED: "tun-changed",
        USER_PROCESSES_START: "user-processes-start",
        USER_SCRIPT: "user-script",
        WEB_CONTENT: "webContent",
        WINDOW: "window",
        WINDOW_CONTROL: "window-control",
        WINDOW_EVENT: "window-event",
        WLAN_STATUS_CHANGED: "wlan-status-changed",
        WLAN_STATUS_LISTEN_ERROR: "wlan-status-listen-error",
        WLAN_STATUS_WANTED: "wlan-status-wanted",
        BREAK_CONNECTIONS: "break-connections",
        PERSIST_SELECTED_PROXY: "persist-selected-proxy"
    })
);

/** @typedef {typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS]} IpcChannel */
/** @typedef {"silent" | "error" | "warning" | "info" | "debug"} CoreLogLevel */
/** @typedef {{coreType?: "clash" | "mihomo", clashPath: string, logLevel?: CoreLogLevel, isLocalMode?: boolean, lightweightMode?: boolean}} CoreStartRequest */
/** @typedef {Record<string, unknown> & {time: string}} ProfileEntry */
/** @typedef {{reason: string, source: string, requiresReview: boolean, quarantine?: string}} ProfileRecovery */
/** @typedef {Record<string, unknown> & {files: ProfileEntry[], index: number, recovery?: ProfileRecovery}} ProfileList */
/** @typedef {"invoke" | "send"} RequestMethod */
/** @typedef {{request?: {method: RequestMethod, args: import("./schema").Validator}, invoke?: import("./schema").Validator, event?: import("./schema").Validator}} IpcDefinition */
/** @typedef {(event: unknown, ...args: unknown[]) => void} IpcListener */
/**
 * @typedef {object} RendererIpc
 * @property {(channel: IpcChannel, ...args: unknown[]) => Promise<unknown>} invoke
 * @property {(channel: IpcChannel, ...args: unknown[]) => unknown} send
 * @property {(channel: IpcChannel, listener: IpcListener) => void} on
 * @property {(channel: IpcChannel, listener: IpcListener) => void} removeListener
 */

const none = schema.tuple([]);
const text = schema.tuple([schema.string]);
const proxyName = schema.validator("nonempty string", (value) => typeof value === "string" && value.length > 0);
const flag = schema.tuple([schema.boolean]);
const home = schema.record({ home: schema.string });
const profileHome = schema.record({ home: schema.string, profilesPath: schema.string });
const profileFile = schema.record({ home: schema.string, profilesPath: schema.string, time: schema.string });
// Records normally allow additional fields. A conditional read must never
// accompany an edit, a download or a different file operation.
/** @param {Record<string, import("./schema").Validator>} operations */
function profileFileOperation(operations) {
    const valid = schema.operation(operations);
    return schema.validator(valid.description, (value) => {
        if (!valid(value)) return false;
        const [operation, request] = /** @type {[string,Record<string,unknown>]} */ (value);
        return (
            request.review === undefined ||
            (operation === "read-profile" &&
                Object.keys(request).every((key) => ["home", "profilesPath", "time", "review"].includes(key)))
        );
    });
}
const nativeHome = { clashPath: schema.string, filesPath: schema.string };
const optionalId = schema.optional(schema.positiveId);
const mode = schema.oneOf("global", "rule", "direct", "script");
const eventFlag = schema.tuple([schema.boolean], [schema.positiveId]);

/** @param {import("./schema").Validator} args @returns {IpcDefinition} */
const invoke = (args) => ({ request: { method: "invoke", args } });
/** @param {import("./schema").Validator} args @returns {IpcDefinition} */
const send = (args) => ({ request: { method: "send", args } });
/** @param {import("./schema").Validator} args @returns {IpcDefinition} */
const event = (args) => ({ event: args });

const clashRequest = schema.record({
    id: schema.positiveId,
    args: schema.array(schema.data),
    options: schema.optional(
        schema.record({
            timeout: schema.optional(schema.integer),
            params: schema.optional(schema.object),
            acceptAllStatus: schema.optional(schema.boolean)
        })
    ),
    provider: schema.optional(schema.record({ name: schema.string }))
});
const clashOperations = Object.fromEntries(
    Object.entries(CLASH_API_OPERATIONS).map(([name, [count]]) => [
        name,
        schema.validator(clashRequest.description, (value) => {
            if (!schema.tuple([clashRequest])(value)) return false;
            const [request] = /** @type {{args:unknown[]}[]} */ (value);
            return request.args.length === count;
        })
    ])
);

/** The feature handlers retain filesystem, credential, core and OS authorization policy. */
/** @type {Record<IpcChannel, IpcDefinition>} */
const IPC_DEFINITIONS = Object.freeze({
    app: invoke(
        schema.operation({
            getRuntimeInfo: none,
            isPackaged: none,
            getAppPath: none,
            getName: none,
            getVersion: none,
            getPath: schema.tuple([
                schema.oneOf("home", "exe", "temp", "userData", "appData", "logs", "downloads", "documents")
            ]),
            setLoginItemSettings: schema.tuple([schema.record({ openAtLogin: schema.boolean })]),
            relaunch: none,
            quit: none,
            exit: schema.tuple([schema.integer])
        })
    ),
    "app-exit": event(none),
    "app-open": event(schema.tuple([schema.array(schema.string)])),
    "application-ready": send(none),
    "application-folder": invoke(schema.operation({ gui: none, home: text })),
    "application-log-open": invoke(schema.tuple([schema.oneOf("gui", "parser", "script")])),
    "application-log-write": send(schema.tuple([schema.oneOf("error", "warn", "info"), schema.array(schema.string)])),
    "cfw-language": invoke(schema.tuple([schema.integer])),
    "cfw-repository": invoke(
        schema.operation({
            "settings-load": schema.tuple([
                schema.record({ home: schema.string, requireReadable: schema.optional(schema.boolean) })
            ]),
            "settings-save": schema.tuple([
                schema.record({
                    home: schema.string,
                    settings: schema.object,
                    createOnly: schema.optional(schema.boolean)
                })
            ])
        })
    ),
    "clash-api": invoke(schema.operation(clashOperations)),
    "clash-api-cancel": send(schema.tuple([schema.positiveId])),
    "clash-core-info": send(
        schema.tuple([schema.record({ port: schema.port, secret: schema.optional(schema.string) })])
    ),
    "clash-core-status-change": send(schema.tuple([schema.oneOf(0, 1)])),
    "clash-stream": invoke(
        schema.operation({
            start: schema.tuple([
                schema.record({ id: schema.positiveId, endpoint: schema.string, query: schema.array(schema.data) })
            ]),
            stop: schema.tuple([schema.record({ id: schema.positiveId })])
        })
    ),
    "clash-stream-event": event(
        schema.tuple([
            schema.record({
                id: schema.positiveId,
                type: schema.oneOf("open", "message", "close", "error"),
                value: schema.optional(schema.data)
            })
        ])
    ),
    "cleanup-done": send(schema.tuple([], [schema.oneOf("lightweight")])),
    clipboard: invoke(schema.operation({ readText: none, writeText: text })),
    "core-config": invoke(
        schema.operation({
            initialize: schema.tuple([
                schema.record({ home: schema.string, replaceWintun: schema.optional(schema.boolean) })
            ]),
            load: schema.tuple([home]),
            metadata: schema.tuple([home]),
            reset: schema.tuple([home]),
            "start-pac": schema.tuple([home]),
            "update-value": schema.tuple([
                schema.record({
                    home: schema.string,
                    key: schema.oneOf("allow-lan", "ipv6", "mixed-port", "log-level", "secret", "bind-address"),
                    value: schema.data,
                    expectedMixedPort: schema.optional(schema.union(schema.port, schema.oneOf(0, "missing")))
                })
            ]),
            "update-geoip": schema.tuple([
                schema.record({
                    home: schema.string,
                    id: schema.positiveId,
                    url: schema.optional(schema.string),
                    token: schema.optional(schema.string)
                })
            ]),
            "randomize-ports": schema.tuple([
                schema.record({
                    home: schema.string,
                    devMode: schema.optional(schema.boolean),
                    lightweightMode: schema.optional(schema.boolean)
                })
            ])
        })
    ),
    "core-lifecycle": invoke(
        schema.operation({
            status: schema.tuple([], [schema.object]),
            "service-state": schema.tuple([], [schema.object]),
            stop: schema.tuple([], [schema.record({ lightweightMode: schema.optional(schema.boolean) })]),
            start: schema.tuple([
                schema.record({
                    clashPath: schema.string,
                    coreType: schema.optional(schema.oneOf("clash", "mihomo")),
                    logLevel: schema.optional(schema.oneOf("silent", "error", "warning", "info", "debug")),
                    requestId: optionalId,
                    isLocalMode: schema.optional(schema.boolean),
                    lightweightMode: schema.optional(schema.boolean)
                })
            ])
        })
    ),
    "core-lifecycle-event": event(
        schema.tuple([
            schema.record({
                requestId: optionalId,
                type: schema.oneOf("ready", "log"),
                value: schema.optional(schema.string)
            })
        ])
    ),
    "core-log-open": invoke(schema.tuple([], [schema.boolean])),
    "core-log-read": invoke(schema.tuple([], [schema.integer])),
    "core-type-changed": send(schema.tuple([schema.oneOf("clash", "mihomo")])),
    dhcp: invoke(
        schema.operation({
            stop: none,
            policy: schema.tuple([
                schema.record({
                    hijackAddresses: schema.optional(schema.array(schema.string)),
                    hijackIdentityTokens: schema.optional(schema.array(schema.string)),
                    hijackDns: schema.optional(schema.array(schema.string))
                })
            ]),
            start: schema.tuple([
                schema.record({
                    config: schema.object,
                    hijackAddresses: schema.optional(schema.array(schema.string)),
                    hijackIdentityTokens: schema.optional(schema.array(schema.string)),
                    hijackDns: schema.optional(schema.array(schema.string))
                })
            ])
        })
    ),
    "dhcp-event": event(
        schema.tuple([
            schema.record({
                type: schema.oneOf("close", "message", "error", "lease", "listening", "bound"),
                value: schema.optional(schema.data)
            })
        ])
    ),
    dialog: invoke(
        schema.operation({
            showMessageBox: schema.tuple([schema.object]),
            showOpenDialogSync: schema.tuple([schema.object])
        })
    ),
    download: event(
        schema.tuple(
            [schema.oneOf("interrupted", "paused", "downloading", "completed", "failed")],
            [schema.union(schema.number, schema.string)]
        )
    ),
    "enhanced-tray-click": send(none),
    "external-editor": invoke(
        schema.operation({
            cancel: none,
            edit: schema.tuple([
                schema.record({
                    home: schema.string,
                    language: schema.oneOf("yaml", "javascript", "plaintext", "json"),
                    content: schema.string
                })
            ])
        })
    ),
    "external-navigation": invoke(text),
    "geoip-progress": event(schema.tuple([schema.record({ id: schema.positiveId, percent: schema.number })])),
    globalShortcut: invoke(schema.operation({ bind: schema.tuple([schema.string, schema.string]), capture: flag })),
    "loopback-port": invoke(
        schema.operation({
            random: none,
            available: schema.tuple([schema.port]),
            "mixed-available": schema.tuple([schema.port])
        })
    ),
    "menu-item-change": event(text),
    "mixin-changed": { ...send(flag), ...event(eventFlag) },
    "tun-changed": { ...send(flag), ...event(eventFlag) },
    "system-proxy-changed": { ...send(flag), ...event(eventFlag) },
    "mode-changed": { ...send(schema.tuple([mode])), ...event(schema.tuple([mode], [schema.positiveId])) },
    "mixin-code-validate": invoke(text),
    "native-admin": invoke(
        schema.operation({
            firewall: schema.operation(
                Object.fromEntries(
                    ["status", "add", "remove"].map((action) => [
                        action,
                        schema.tuple([schema.record({ ...nativeHome, binaryPath: schema.string })])
                    ])
                )
            ),
            "system-proxy": schema.operation({
                status: schema.tuple([schema.record(nativeHome)]),
                set: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        enabled: schema.boolean,
                        mixedPort: schema.optional(schema.integer),
                        innerServerPort: schema.optional(schema.integer)
                    })
                ])
            }),
            dns: schema.operation({
                query: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        purpose: schema.optional(schema.oneOf("inspect", "prepare")),
                        prepared: schema.optional(schema.string)
                    })
                ]),
                reset: schema.tuple([
                    schema.record({ ...nativeHome, purpose: schema.optional(schema.oneOf("restore", "custom")) })
                ]),
                set: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        addresses: schema.array(schema.string),
                        purpose: schema.optional(schema.oneOf("custom")),
                        prepared: schema.optional(schema.string)
                    })
                ])
            }),
            "profile-network": schema.operation({
                "has-tap": schema.tuple([schema.record(nativeHome)]),
                "renew-dhcp": schema.tuple([schema.record(nativeHome)])
            }),
            terminal: schema.operation({
                open: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        selection: schema.integer,
                        elevated: schema.boolean,
                        port: schema.port
                    })
                ]),
                loopback: schema.tuple([schema.record(nativeHome)])
            }),
            tun: schema.operation({
                setup: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        install: schema.boolean,
                        tapInfo: schema.optional(schema.union(schema.object, schema.oneOf(null)))
                    })
                ]),
                start: schema.tuple([
                    schema.record({
                        ...nativeHome,
                        mixedPort: schema.port,
                        tapInfo: schema.optional(schema.union(schema.object, schema.oneOf(null))),
                        requestId: schema.string,
                        allowMulticast: schema.optional(schema.boolean)
                    })
                ]),
                cancel: schema.tuple([schema.record({ ...nativeHome, requestId: schema.string })]),
                stop: schema.tuple([schema.record(nativeHome)])
            }),
            service: schema.operation({
                status: schema.tuple([schema.record(nativeHome)]),
                inspect: schema.tuple([schema.record(nativeHome)]),
                "need-update": schema.tuple([schema.record(nativeHome)]),
                install: schema.tuple([schema.record({ ...nativeHome, method: schema.optional(schema.oneOf(0, 1)) })]),
                uninstall: schema.tuple([schema.record(nativeHome)]),
                update: schema.tuple([schema.record(nativeHome)])
            })
        })
    ),
    "native-theme-updated": event(flag),
    nativeTheme: invoke(schema.operation({ shouldUseDarkColors: none })),
    "network-info": invoke(schema.operation({ interfaces: none, addresses: none, defaultInterface: none, wlan: none })),
    "power-event": event(schema.tuple([schema.oneOf("suspend", "resume")])),
    powerSaveBlocker: invoke(
        schema.operation({
            start: schema.tuple([schema.oneOf("prevent-app-suspension", "prevent-display-sleep")]),
            stop: schema.tuple([schema.integer])
        })
    ),
    "profile-directory": invoke(
        schema.operation({
            prepare: schema.tuple([
                schema.record({ home: schema.string, directory: schema.string, reset: schema.optional(schema.boolean) })
            ]),
            commit: schema.tuple([schema.record({ home: schema.string, token: schema.string })]),
            cancel: schema.tuple([schema.record({ home: schema.string, token: schema.string })])
        })
    ),
    "profile-download": invoke(
        schema.tuple([
            schema.record({
                id: schema.positiveId,
                url: schema.string,
                headersString: schema.optional(schema.string),
                headersDigest: schema.optional(
                    schema.validator("SHA-256", (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))
                ),
                time: schema.optional(schema.string),
                home: schema.string,
                language: schema.optional(schema.oneOf(0, 1))
            })
        ])
    ),
    "profile-download-cancel": send(schema.tuple([schema.positiveId])),
    "profile-files": invoke(
        profileFileOperation({
            "open-directory": schema.tuple([profileHome]),
            watch: schema.tuple([profileHome]),
            "stop-watch": schema.tuple([profileHome]),
            "import-dialog": schema.tuple([profileHome]),
            "modification-times": schema.tuple([profileHome]),
            "read-profile": schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    time: schema.string,
                    review: schema.optional(
                        schema.union(
                            schema.oneOf(true),
                            schema.validator(
                                "SHA-256",
                                (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
                            )
                        )
                    )
                })
            ]),
            ...Object.fromEntries(
                ["delete-profile", "open-profile", "reveal-profile", "read-diff", "initialize-diff", "delete-diff"].map(
                    (name) => [name, schema.tuple([profileFile])]
                )
            ),
            "write-profile": schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    time: schema.string,
                    editId: schema.optional(schema.positiveId),
                    source: schema.string
                })
            ]),
            "discard-download": schema.tuple([profileFile]),
            "write-diff": schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    time: schema.string,
                    source: schema.string
                })
            ]),
            "create-local": schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    sourceTime: schema.optional(schema.string),
                    source: schema.optional(schema.string)
                })
            ])
        })
    ),
    "profile-files-changed": event(
        schema.union(
            schema.tuple([schema.string], [schema.union(schema.oneOf("download"), schema.positiveId)]),
            schema.tuple([schema.string, schema.oneOf("replaced-edit"), schema.positiveId])
        )
    ),
    "profiles-repository": invoke(
        schema.operation({
            initialize: schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    createDefault: schema.optional(schema.boolean)
                })
            ]),
            load: schema.tuple([profileHome]),
            save: schema.tuple([
                schema.record({
                    home: schema.string,
                    profilesPath: schema.string,
                    profiles: schema.object,
                    previous: schema.optional(
                        schema.record({
                            index: schema.integer,
                            entry: schema.optional(schema.object),
                            sourceDigest: schema.optional(
                                schema.validator(
                                    "SHA-256",
                                    (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
                                )
                            ),
                            downloadTime: schema.optional(schema.string)
                        })
                    )
                })
            ]),
            remove: schema.tuple([profileFile])
        })
    ),
    "provider-file": invoke(
        schema.operation({
            ...Object.fromEntries(
                ["read", "open"].map((name) => [
                    name,
                    schema.tuple([
                        schema.record({ home: schema.string, kind: schema.oneOf("proxy", "rule"), name: schema.string })
                    ])
                ])
            ),
            write: schema.tuple([
                schema.record({
                    home: schema.string,
                    kind: schema.oneOf("proxy", "rule"),
                    name: schema.string,
                    source: schema.string
                })
            ]),
            "find-cache": schema.tuple([schema.record({ home: schema.string, hash: schema.string })]),
            "reveal-cache": schema.tuple([schema.record({ home: schema.string, hash: schema.string })])
        })
    ),
    "proxy-operation-state": send(
        schema.tuple([
            schema.record({
                busy: schema.boolean,
                operation: schema.string,
                target: schema.data,
                requestId: schema.optional(schema.union(schema.positiveId, schema.oneOf(null)))
            })
        ])
    ),
    "public-content": invoke(schema.operation({ update: none, ads: none, snippets: text })),
    "run-tray-script": event(none),
    "set-allow-unsafe-urls": send(
        schema.tuple([schema.array(schema.string), schema.array(schema.string), schema.boolean])
    ),
    "shortcut-pressed": event(text),
    "show-notification": send(schema.tuple([schema.object])),
    "speed-update": send(schema.tuple([schema.string, schema.number], [schema.string])),
    "speed-update-win": event(schema.tuple([schema.string], [schema.string])),
    "start-download": invoke(text),
    "status-changed": send(text),
    "tray-create-destroy": invoke(schema.tuple([], [schema.oneOf("create", "destroy")])),
    "tray-proxies-icon": invoke(flag),
    "tray-proxies-style": invoke(schema.tuple([schema.integer])),
    "user-processes-start": invoke(text),
    "user-script": invoke(
        schema.tuple([
            schema.record({
                home: schema.string,
                scriptType: schema.oneOf("profile", "proxy", "mixin", "tray"),
                payload: schema.optional(schema.data)
            })
        ])
    ),
    webContent: invoke(schema.operation({ toggleDevTools: none })),
    window: invoke(
        schema.operation({
            close: none,
            minimize: none,
            maximize: none,
            unmaximize: none,
            getPinState: none,
            isVisible: none,
            isMaximized: none,
            reload: none,
            setAlwaysOnTop: flag,
            setFullScreen: flag
        })
    ),
    "window-control": invoke(schema.tuple([schema.oneOf("hide", "show", "show-or-hide")])),
    "window-event": event(text),
    "wlan-status-changed": event(schema.tuple([schema.record({ type: schema.string, code: schema.string })])),
    "wlan-status-listen-error": event(text),
    "wlan-status-wanted": invoke(none),
    "break-connections": event(text),
    "persist-selected-proxy": event(schema.union(none, schema.tuple([proxyName, proxyName])))
});

class IpcContract {
    /** @param {unknown} channel @returns {asserts channel is IpcChannel} */
    static assertChannel(channel) {
        if (typeof channel !== "string" || !Object.hasOwn(IPC_DEFINITIONS, channel))
            throw Object.assign(new Error("Unknown application IPC channel"), { code: "CFW_INVALID_IPC_MESSAGE" });
    }

    /** @param {unknown} channel @param {RequestMethod | "event"} method @param {unknown[]} args */
    static assertIpcMessage(channel, method, args) {
        IpcContract.assertChannel(channel);
        const definition = IPC_DEFINITIONS[channel];
        const schema =
            method === "event"
                ? definition.event
                : method === "invoke" && definition.invoke
                  ? definition.invoke
                  : definition.request?.method === method
                    ? definition.request.args
                    : undefined;
        if (!schema || !schema(args))
            throw Object.assign(new Error("Invalid application IPC message"), { code: "CFW_INVALID_IPC_MESSAGE" });
    }
}

/** @param {unknown} channel @returns {asserts channel is IpcChannel} */
function assertChannel(channel) {
    IpcContract.assertChannel(channel);
}
/** @param {unknown} channel @param {RequestMethod | "event"} method @param {unknown[]} args */
function assertIpcMessage(channel, method, args) {
    IpcContract.assertIpcMessage(channel, method, args);
}

module.exports = { IpcContract, IPC_CHANNELS, IPC_DEFINITIONS, assertChannel, assertIpcMessage };
