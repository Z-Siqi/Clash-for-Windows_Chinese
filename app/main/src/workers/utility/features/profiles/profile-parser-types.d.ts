export type DocumentObject = Record<string, unknown>;

export type NamedItem = { name: string };

export type ProfileDocument = DocumentObject & { proxies?: NamedItem[]; "proxy-groups"?: NamedItem[] };

export type CollectionTools = {
    reduce: <T>(items: string[], fn: (current: T, part: string, index: number) => T, initial: T) => T;
    shuffle: (items: NamedItem[]) => NamedItem[];
};

export type DocumentTools = CollectionTools & { yaml: typeof import("yaml"); cloneDeep: <T>(value: T) => T };

export type ProfileMixin = DocumentObject & {
    "append-rules"?: unknown[];
    "prepend-rules"?: unknown[];
    "append-proxies"?: NamedItem[];
    "prepend-proxies"?: NamedItem[];
    "append-proxy-groups"?: NamedItem[];
    "prepend-proxy-groups"?: NamedItem[];
    "mix-proxy-providers"?: DocumentObject;
    "mix-rule-providers"?: DocumentObject;
    "mix-object"?: DocumentObject;
    commands?: string[];
    "key-orders"?: string[];
};

export type ParserRule = {
    url?: string;
    reg?: string;
    code?: string;
    file?: string;
    yaml?: DocumentObject;
    remote?: { url: string; cache?: boolean };
};

export type ParserStore = {
    state: {
        app: {
            settings: Record<string, unknown> & {
                headersText?: string;
                unsafeURLsText?: string;
                unsafeURLOriginsText?: string;
                profileParsersText?: string;
                profileDownloadExceptionsText?: string;
            };
            confData: { "mixed-port"?: number; authentication?: string[] };
            profiles: Pick<import("../../../../shared/core/ipc/contracts").ProfileList, "files">;
            profilesPath: string;
            clashPath: string;
        };
    };
    dispatch: (name: string) => Promise<string>;
};

export type ProfileScript = { parse: (...args: unknown[]) => string | Promise<string> };

export type ParserDependencies = {
    store: ParserStore;
    axios: Pick<import("axios").AxiosInstance, "get">;
    fs: typeof import("node:fs");
    path: typeof import("node:path");
    yaml: typeof import("yaml");
    cloneDeep: <T>(value: T) => T;
    reduce: CollectionTools["reduce"];
    shuffle: CollectionTools["shuffle"];
    compileScript: (source: string, filename?: string) => unknown;
    Console: typeof import("node:console").Console;
    notify: (message: string, title: string, silent: boolean) => void;
    diff3Merge: (
        change: string,
        base: string,
        parsed: string,
        options: { stringSeparator: RegExp }
    ) => { result: string[]; conflict: boolean };
    parseContentDisposition: (value: string) => { parameters?: { filename?: string } };
    HttpsProxyAgent: {
        new (options: import("node:https").AgentOptions & { proxy: string }): import("node:https").Agent;
    };
    getLanguage: () => ReturnType<typeof import("../../../../shared/core/i18n/language").createTranslator>;
    createProfileTime?: () => string;
};
