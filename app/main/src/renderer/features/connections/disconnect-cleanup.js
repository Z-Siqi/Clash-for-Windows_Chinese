// @ts-check
"use strict";

// Capture before disabling a proxy, then close only that snapshot after success.
// A bulk DELETE would also kill connections established after the user turned it off.
/** @typedef {{id?:string,metadata?:{type?:string}}} Connection */
/** @typedef {{isReady:()=>boolean,getConnections:(options:object)=>Promise<{status:number,data?:{connections?:Connection[]}}>,closeConnection:(id:string,options:object)=>Promise<{status:number}>}} CleanupApi */
/** @typedef {{api?:CleanupApi,settings?:{connProxyDisconnect?:boolean},disconnecting:boolean,scope?:string,includeSocks?:boolean,onError?:()=>void}} CleanupOptions */

/** @param {Connection} connection @param {string} scope @param {boolean} includeSocks */
function matchesInbound(connection, scope, includeSocks) {
    if (scope === "all") return true;
    const type = String(connection?.metadata?.type || "")
        .toLowerCase()
        .replace(/[\s_-]/g, "");
    if (["socks", "socks4", "socks5"].includes(type)) return includeSocks === true;
    // Legacy Clash calls CONNECT "HTTP CONNECT"; Mihomo reports "HTTPS".
    if (scope === "system") return ["http", "https", "httpconnect"].includes(type);
    if (scope === "tunnel") return ["tun", "redir", "tproxy"].includes(type);
    // Older cores may omit inbound metadata. Keep ambiguous connections alive
    // instead of disconnecting traffic belonging to another enabled entry.
    return false;
}

class DisconnectCleanup {
    #options;
    /** @param {CleanupOptions} options */
    constructor(options) {
        this.#options = options;
    }
    async prepare() {
        const {
            api,
            settings = {},
            disconnecting,
            scope = "all",
            includeSocks = false,
            onError = () => {
                /* Reporting is optional. */
            }
        } = this.#options;
        const noop = async () => {
            /* Disabled or unavailable cleanup has no captured connections to close. */
        };
        if (!disconnecting || settings.connProxyDisconnect === false || !api || !api.isReady()) return noop;
        /** @type {string[]} */
        let ids;
        try {
            const response = await api.getConnections({ timeout: 1000 });
            if (response.status !== 200 || !Array.isArray(response.data?.connections)) throw Error("Invalid snapshot");
            ids = [
                ...new Set(
                    response.data.connections
                        .filter((connection) => matchesInbound(connection, scope, includeSocks))
                        .map((connection) => connection?.id)
                        .filter(/** @returns {id is string} */ (id) => typeof id === "string" && id.length > 0)
                )
            ];
        } catch (_error) {
            onError();
            return noop;
        }
        let consumed = false;
        /** @param {boolean} success */
        return async (success) => {
            if (!success || consumed) return;
            consumed = true;
            let index = 0,
                failed = false;
            // Bound parallel controller requests even when many connections are present.
            await Promise.all(
                Array.from({ length: Math.min(8, ids.length) }, async () => {
                    while (index < ids.length) {
                        const id = ids[index++];
                        try {
                            const response = await api.closeConnection(id, { timeout: 1000 });
                            if (![200, 204, 404].includes(response.status)) failed = true;
                        } catch (error) {
                            if (!(
                                error &&
                                typeof error === "object" &&
                                "response" in error &&
                                error.response &&
                                typeof error.response === "object" &&
                                "status" in error.response &&
                                error.response.status === 404
                            ))
                                failed = true;
                        }
                    }
                })
            );
            // Do not expose HTTP errors: they can contain controller credentials.
            if (failed) onError();
        };
    }
}

/** @param {CleanupOptions} options */
function prepareDisconnectCleanup(options) {
    return new DisconnectCleanup(options).prepare();
}

module.exports = { DisconnectCleanup, prepareDisconnectCleanup };
