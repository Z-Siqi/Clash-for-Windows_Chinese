// @ts-check
"use strict";

const { ProfileDownloadPlanner } = require("./profile-download-plan");

/** @typedef {{on:(event:"message",listener:(event:{data:unknown})=>void)=>unknown,postMessage:(message:unknown)=>void}} UtilityPort */
/** @typedef {Omit<import("./profile-parser-types").ParserDependencies,"store"|"notify"|"getLanguage">} ParserDependencies */
/** @typedef {{type:string,app:import("./profile-parser-types").ParserStore["state"]["app"],logPath:string,language:unknown,profileTime?:string,targetTime?:string,url:string,headersString?:string}} DownloadMessage */
/** @typedef {{parentPort:UtilityPort,parserDependencies:ParserDependencies,createLanguage:typeof import("../../../../shared/core/i18n/language").createTranslator}} RuntimeDependencies */
class ProfileWorkerRuntime {
    /** @param {RuntimeDependencies} dependencies */
    constructor({ parentPort, parserDependencies, createLanguage }) {
        this.parentPort = parentPort;
        this.parserDependencies = parserDependencies;
        this.createLanguage = createLanguage;
        this.onMessage = (/** @type {{data:unknown}} */ event) =>
            this.receive(/** @type {DownloadMessage} */ (event.data));
    }
    start() {
        this.parentPort.on("message", this.onMessage);
        return this;
    }
    /** @param {DownloadMessage} message */
    async receive(message) {
        if (message.type !== "download") return;
        try {
            /** @type {import("./profile-parser-types").ParserStore} */
            const store = {
                state: { app: message.app },
                dispatch: async () => message.logPath
            };
            const profileTime = message.profileTime;
            const planner = new ProfileDownloadPlanner({
                ...this.parserDependencies,
                ...(typeof profileTime === "string" &&
                /^\d{13}-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\.yml$/i.test(profileTime)
                    ? { createProfileTime: () => profileTime }
                    : {}),
                store,
                getLanguage: () => this.createLanguage(message.language),
                notify: (title, body, silent) => this.parentPort.postMessage({ type: "notify", title, body, silent })
            });
            const plan = await planner.downloadProfile({
                url: message.url,
                headersString: message.headersString,
                targetTime: message.targetTime
            });
            this.parentPort.postMessage({ type: "result", ok: true, value: plan });
        } catch (_error) {
            this.parentPort.postMessage({ type: "result", ok: false });
        }
    }
}

/** @param {RuntimeDependencies} dependencies */
function createProfileWorkerRuntime(dependencies) {
    return new ProfileWorkerRuntime(dependencies).start();
}
module.exports = { ProfileWorkerRuntime, createProfileWorkerRuntime };
