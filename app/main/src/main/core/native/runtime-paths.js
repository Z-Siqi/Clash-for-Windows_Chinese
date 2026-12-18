// @ts-check
"use strict";

/**
 * @typedef {object} RuntimePathDependencies
 * @property {{promises: Pick<typeof import("node:fs").promises, "access">}} fs
 * @property {Pick<typeof import("node:path"), "resolve" | "join" | "dirname">} path
 * @property {typeof import("node:url").pathToFileURL} pathToFileURL
 * @property {string} mainDirname
 * @property {string} [resourcesPath]
 * @property {string} [buildRoot]
 */

/** Chooses source and packaged roots once before any windows or cores exist. */
class RuntimePaths {
    /** @param {RuntimePathDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    async resolve() {
        const {
            fs,
            path,
            pathToFileURL,
            mainDirname,
            resourcesPath = /** @type {NodeJS.Process & {resourcesPath?:string}} */ (process).resourcesPath,
            buildRoot = process.env.CFW_BUILD_ROOT
        } = this.dependencies;
        /** @param {string} file */
        const exists = async (file) => {
            try {
                await fs.promises.access(file);
                return true;
            } catch {
                return false;
            }
        };
        const packageRoot = path.resolve(mainDirname, "../..");
        const packagedGenerated = path.join(packageRoot, "generated");
        const generatedRoot = (await exists(path.join(packagedGenerated, "renderer", "manifest.json")))
            ? packagedGenerated
            : path.join(path.resolve(buildRoot || path.resolve(packageRoot, "../build")), "generated");

        const staticCandidates = [
            resourcesPath ? path.join(resourcesPath, "static") : null,
            packageRoot.endsWith(".asar") ? path.join(path.dirname(packageRoot), "static") : null,
            path.join(packageRoot, "static")
        ];
        let staticRoot = path.join(packageRoot, "static");
        for (const candidate of staticCandidates) {
            if (candidate && (await exists(candidate))) {
                staticRoot = candidate;
                break;
            }
        }
        const dashboardHtmlPath = path.join(generatedRoot, "renderer", "index.html");

        return {
            packageRoot,
            generatedRoot,
            staticRoot,
            dashboardHtmlPath,
            dashboardUrl: pathToFileURL(dashboardHtmlPath).href,
            preloadPath: path.join(packageRoot, "src", "preload", "dashboard.js"),
            speedIndicatorPreloadPath: path.join(packageRoot, "src", "preload", "speed-indicator.js"),
            profileWorkerPath: path.join(packageRoot, "src", "workers", "utility", "profile-worker.js"),
            scriptWorkerPath: path.join(packageRoot, "src", "workers", "utility", "script-worker.js")
        };
    }
}
module.exports = { RuntimePaths };
