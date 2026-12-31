// Configuration fields touched by the graphical profile editor.
export type ProfileObject = Record<string, unknown>;
export type ProxyGroup = ProfileObject & { name: string; type?: string; proxies?: string[]; use?: string[] };
export type ProxyNode = ProfileObject & { name: string; type?: string; "dialer-proxy"?: string };
export type Provider = ProfileObject & { override?: ProfileObject };
export type ProfileConfig = ProfileObject & {
    proxies?: ProxyNode[];
    "proxy-groups"?: ProxyGroup[];
    rules?: string[];
    "sub-rules"?: Record<string, string[]>;
    "proxy-providers"?: Record<string, Provider>;
    "rule-providers"?: Record<string, Provider>;
    listeners?: ProfileObject[];
    tunnels?: (ProfileObject | string)[];
    tun?: ProfileObject & { enable?: boolean };
    dns?: ProfileObject & { enable?: boolean; listen?: string };
};
export type Reference = {
    target: string;
    path: string;
    syntax?: "comma" | "dns";
    resolver?: "tailscale" | "easytier";
    set: (value: string) => void;
    remove: () => void;
};
