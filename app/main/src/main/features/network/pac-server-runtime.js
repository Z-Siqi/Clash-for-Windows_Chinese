// @ts-check
"use strict";

const { parsePort } = require("../../../shared/core/network/tcp-port");
const { pacPortPolicy } = require("../../core/network/pac-port-policy");

/** @typedef {{Koa:typeof import("koa"),getPort:(options:{host:string})=>Promise<number>,defaultPac:string}} PacDependencies */
class PacServerRuntime {
    #dependencies;
    /** @type {import("node:http").Server | null | undefined} */
    #server;
    /** @type {{port:number,invalidConfiguredPort:boolean} | undefined} */
    #status;

    /** @param {PacDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }

    getStatus() {
        return this.#status && { ...this.#status };
    }

    /** @param {{getSettings: () => Promise<Record<string,unknown>>, getMixedPort: () => Promise<unknown>}} options */
    async start({ getSettings, getMixedPort }) {
        const previous = this.#server;
        if (previous) await new Promise((resolve) => previous.close(() => resolve(undefined)));
        const { Koa, getPort, defaultPac } = this.#dependencies;
        const policy = pacPortPolicy((await getSettings()).innerServerPort);
        const port = policy.port || (await getPort({ host: "127.0.0.1" }));
        const application = new Koa();
        application.use(async (context) => {
            if (!/\/pac$/.test(context.path)) {
                context.status = 404;
                return;
            }
            const mixedPort = parsePort(await getMixedPort());
            if (!mixedPort) return;
            context.set("content-type", "application/x-ns-proxy-autoconfig");
            const text = (await getSettings()).pacContentText;
            context.body = (typeof text === "string" && text ? text : defaultPac).replace(
                /%mixed-port%/g,
                String(mixedPort)
            );
        });
        await new Promise((resolve, reject) => {
            this.#server = application.listen(port, "127.0.0.1", () => resolve(undefined));
            this.#server.once("error", reject);
        });
        this.#status = { port, invalidConfiguredPort: policy.invalid };
        return port;
    }

    stop() {
        this.#server?.close();
        this.#server = null;
        this.#status = undefined;
    }
}

/** @param {PacDependencies} dependencies */
function createPacServerRuntime(dependencies) {
    return new PacServerRuntime(dependencies);
}

module.exports = { PacServerRuntime, createPacServerRuntime };
