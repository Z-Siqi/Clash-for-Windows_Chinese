// The worker returns bounded viewport snapshots to the Vue page.
export type ConnectionInfo = {
    id: string;
    chains: string[];
    metadata: {
        host?: string;
        destinationIP: string;
        destinationPort: string;
        sourceIP: string;
        sourcePort: string;
        type: string;
        network: string;
        processPath?: string;
        dnsMode?: string;
    };
    upload: number;
    download: number;
    rule: string;
    rulePayload: string;
    start: string;
    speed?: { upload?: number; download?: number };
};
export type ConnectionSnapshot = {
    revision: number;
    uploadTotal: number;
    downloadTotal: number;
    total: number;
    count: number;
    range: { start: number; end: number; offset: number; height: number };
    labelRange: { start: number; end: number; offset: number; height: number };
    rows: ConnectionInfo[];
    labels: string[];
    detail: ConnectionInfo | null;
};
