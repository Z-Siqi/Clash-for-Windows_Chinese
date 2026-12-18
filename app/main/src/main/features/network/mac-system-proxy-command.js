// @ts-check
"use strict";
/** @typedef {{platform:string,arch:string,path:typeof import('node:path'),serviceApi:{systemProxy:(binary:string,args:string[])=>Promise<{status:number,data?:unknown}>},isDevelopmentMode:()=>boolean,getFilesPath:()=>string}} MacProxyDependencies */
/** Resolves the architecture-specific protected helper for fixed proxy commands. */
class MacSystemProxyCommand {
    /** @param {MacProxyDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {string[]} [args] */
    async run(args = []) {
        const { platform, arch, path, serviceApi, isDevelopmentMode, getFilesPath } = this.dependencies;
        if (platform !== "darwin") return false;

        const filesPath = isDevelopmentMode() ? path.join(path.resolve("./"), "static", "files") : getFilesPath();
        const binaryArch = arch === "arm64" ? "arm64" : "x64";
        const binary = path.join(filesPath, "darwin", binaryArch, "sysproxy");
        try {
            const response = await serviceApi.systemProxy(binary, args);
            return {
                success: response.status === 200,
                output: response.data
            };
        } catch (_error) {
            return { success: false, output: "" };
        }
    }
}
/** @param {MacProxyDependencies} dependencies */
function createMacSystemProxyCommand(dependencies) {
    const command = new MacSystemProxyCommand(dependencies);
    return command.run.bind(command);
}
module.exports = { createMacSystemProxyCommand, MacSystemProxyCommand };
