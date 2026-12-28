// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { parsePort, storedMixedPort } = require("../../../shared/core/network/tcp-port");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent & {sender:import('../../core/native/ipc-sender').RendererTarget & import('../../core/native/dashboard-document-lifetime').DocumentOwner & {mainFrame:unknown,isDestroyed:()=>boolean}}} ConfigurationEvent */
/** @typedef {{home:string,id:number,url:string,token:string,key:string,value:unknown,replaceWintun?:boolean,lightweightMode?:boolean,expectedMixedPort?:number|"missing"}} ConfigurationRequest */
/**
 * @typedef {{initialize:(home:string,assets:string)=>Promise<void>,loadAsync:(home:string)=>Promise<Record<string,
 * unknown>>,metadataAsync:(home:string)=>Promise<{geoipModifiedAt:number}>,resetAsync:(home:string)=>Promise<void>,
 * updateValueAsync:(home:string,key:string,value:unknown,condition?:import("../../../shared/core/storage/yaml-file").YamlEditCondition)=>Promise<unknown>,
 * randomizePorts:(options:{clashPath:string,confData:Record<string,unknown>,settings:Record<string,unknown>,
 * devMode:boolean,lightweightMode:boolean,getPort:()=>Promise<number>,onChange:(value:Record<string,
 * unknown>)=>void})=>Promise<unknown>}} ConfigurationRepository
 */
/**
 * @typedef {{directories:import('../../core/storage/repository-directories').RepositoryDirectories,
 * createConfig:(replaceWintun:boolean)=>ConfigurationRepository,
 * getMainWindow:()=>{webContents:ConfigurationEvent['sender']}|null|undefined,
 * settings:{loadAsync:(home:string)=>Promise<Record<string,unknown>>},filesPath:string,getPort:()=>Promise<number>,
 * platform:string,isPackaged:boolean,pacServer?:{start:(options:{getSettings:()=>Promise<Record<string,unknown>>,
 * getMixedPort:()=>Promise<unknown>})=>Promise<unknown>,getStatus:()=>unknown},
 * geoipRuntime?:Pick<import('./geoip-runtime').GeoipRuntime,'update'>}} ConfigurationDependencies
 */

/** Validates only General's supported core keys, retaining explicit manual ports. */
class CoreConfigEditPolicy {
    /** @param {string} key @param {unknown} value */
    normalize(key, value) {
        const valid = ["allow-lan", "ipv6"].includes(key)
            ? typeof value === "boolean"
            : key === "mixed-port"
              ? parsePort(value) !== null
              : key === "log-level"
                ? typeof value === "string" && ["silent", "error", "warning", "info", "debug"].includes(value)
                : key === "secret"
                  ? typeof value === "string" && value.length > 0 && value.length <= 1024
                  : key === "bind-address" &&
                    typeof value === "string" &&
                    value.length > 0 &&
                    value.length <= 253 &&
                    !/[\r\n\0]/.test(value);
        if (!valid) throw Error("Invalid core configuration value");
        return key === "mixed-port" ? parsePort(value) : value;
    }
}

/** Owns configuration edits, PAC startup and one GeoIP update per data directory. */
class CoreConfigurationService {
    #policy = new CoreConfigEditPolicy();
    /** @type {Set<string>} */ #geoipJobs = new Set();
    /** @type {WeakMap<ConfigurationEvent['sender'],DashboardDocumentLifetime>} */ #documents = new WeakMap();
    /** @param {ConfigurationDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {ConfigurationEvent} event */
    #request(event) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid core configuration sender");
        let document = this.#documents.get(owner);
        if (!document) {
            document = new DashboardDocumentLifetime(owner, () => undefined);
            this.#documents.set(owner, document);
        }
        const generation = document.generation,
            frame = owner.mainFrame;
        return () =>
            this.dependencies.getMainWindow()?.webContents === owner &&
            owner.mainFrame === frame &&
            !owner.isDestroyed() &&
            document.generation === generation;
    }
    /** @param {ConfigurationEvent} event @param {string} operation @param {ConfigurationRequest} request */
    async execute(event, operation, request) {
        const current = this.#request(event);
        const {
            directories,
            createConfig,
            filesPath,
            geoipRuntime,
            pacServer,
            platform,
            settings,
            getPort,
            isPackaged
        } = this.dependencies;
        if (
            ![
                "initialize",
                "load",
                "randomize-ports",
                "start-pac",
                "update-value",
                "metadata",
                "reset",
                "update-geoip"
            ].includes(operation)
        )
            throw Error("Unsupported core configuration operation");
        const home = await directories.home(request.home, operation === "initialize");
        for (const file of ["config.yaml", "config.yml", "cfw-settings.yaml", "Country.mmdb", "wintun.dll"])
            await directories.localFile(home, file);
        if (!current()) throw Error("Core configuration document was replaced");
        const config = createConfig(request.replaceWintun === true);
        if (operation === "initialize") return config.initialize(home, filesPath);
        if (operation === "load") return config.loadAsync(home);
        if (operation === "metadata") return config.metadataAsync(home);
        if (operation === "reset") return config.resetAsync(home);
        if (operation === "update-value") {
            const { key, expectedMixedPort } = request;
            const value = this.#policy.normalize(key, request.value);
            if (expectedMixedPort === undefined) return config.updateValueAsync(home, key, value);
            if (
                key !== "mixed-port" ||
                (typeof request.value !== "number" && typeof request.value !== "string") ||
                (expectedMixedPort !== "missing" &&
                    (typeof expectedMixedPort !== "number" || storedMixedPort(expectedMixedPort) === null))
            )
                throw Error("Invalid mixed port comparison");
            return config.updateValueAsync(home, key, value, {
                matches: (existing) => storedMixedPort(existing) === expectedMixedPort,
                async authorize() {
                    if ((await directories.home(request.home)) !== home)
                        throw Error("Core configuration directory changed");
                    await directories.localFile(home, "config.yaml");
                    if (!current()) throw Error("Core configuration document was replaced");
                }
            });
        }
        if (operation === "update-geoip") {
            if (
                platform === "win32" ||
                !geoipRuntime ||
                !Number.isSafeInteger(request.id) ||
                request.id < 1 ||
                this.#geoipJobs.has(home)
            )
                throw Error("GeoIP update is unavailable");
            this.#geoipJobs.add(home);
            try {
                return await geoipRuntime.update({
                    home,
                    url: request.url,
                    token: request.token,
                    onProgress: (percent) => {
                        if (!current()) return;
                        try {
                            sendToRenderer(event.sender, IPC_CHANNELS.GEOIP_PROGRESS, { id: request.id, percent });
                        } catch (_closed) {
                            /* A retired renderer cannot stop an already admitted database replacement. */
                        }
                    }
                });
            } finally {
                this.#geoipJobs.delete(home);
            }
        }
        if (operation === "start-pac") {
            if (!pacServer || platform !== "win32") throw Error("PAC server is unavailable on this platform");
            await pacServer.start({
                getSettings: () => settings.loadAsync(home),
                getMixedPort: async () => (await config.loadAsync(home))["mixed-port"]
            });
            return pacServer.getStatus();
        }
        let value = await config.loadAsync(home);
        await config.randomizePorts({
            clashPath: home,
            confData: value,
            settings: await settings.loadAsync(home),
            devMode: !isPackaged,
            lightweightMode: request.lightweightMode === true,
            getPort,
            onChange: (next) => {
                value = next;
            }
        });
        return value;
    }
}
module.exports = { CoreConfigurationService, CoreConfigEditPolicy };
