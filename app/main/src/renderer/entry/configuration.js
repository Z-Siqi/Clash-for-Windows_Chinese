// @ts-check
"use strict";

/** @typedef {Record<string,unknown>} Config */
/** @typedef {{clashPath:string,profilesPath:string,devMode:boolean,setConfData:(update:{data:Config})=>void,appendError:(update:{error:string})=>void}} ConfigurationView */
/** @typedef {{coreConfigRepository:Pick<import("../core/native/core-config-client").CoreConfigClient,"load"|"initialize"|"randomizePorts">,profilesRepository:Pick<import("../core/native/repository-client").ProfilesRepositoryClient,"initialize">}} ConfigurationClients */

class RendererConfiguration {
    /** @param {ConfigurationView} vm @param {ConfigurationClients} dependencies */
    constructor(vm, dependencies) {
        this.view = vm;
        this.config = dependencies.coreConfigRepository;
        this.profiles = dependencies.profilesRepository;
        this.load = this.load.bind(this);
        this.initialize = this.initialize.bind(this);
        this.initializeProfiles = this.initializeProfiles.bind(this);
        this.randomizePorts = this.randomizePorts.bind(this);
    }
    async load() {
        const vm = this.view;
        try {
            vm.setConfData({ data: await this.config.load(vm.clashPath) });
        } catch (error) {
            const detail = /** @type {{linePos?:{start?:{line:number,col:number}},message?:string}|null} */ (error);
            const position = detail?.linePos?.start;
            const location = position ? `, on line: ${position.line}, at column: ${position.col}` : "";
            vm.appendError({ error: `Error: ${detail?.message ?? String(error)}${location}` });
        }
    }
    initialize() {
        return this.config.initialize(this.view.clashPath);
    }
    initializeProfiles() {
        return this.profiles.initialize(this.view.profilesPath, { createDefault: true });
    }
    /** @param {boolean} [lightweightMode] */
    randomizePorts(lightweightMode = false) {
        const vm = this.view;
        return this.config.randomizePorts({
            clashPath: vm.clashPath,
            devMode: vm.devMode,
            lightweightMode,
            onChange: (data) => vm.setConfData({ data })
        });
    }
}
/** @param {ConfigurationView} vm @param {ConfigurationClients} dependencies */
function createRendererConfiguration(vm, dependencies) {
    return new RendererConfiguration(vm, dependencies);
}
module.exports = { RendererConfiguration, createRendererConfiguration };
