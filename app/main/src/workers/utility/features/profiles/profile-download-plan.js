// @ts-check
"use strict";

const { ProfileDocumentPolicy } = require("./profile-document-policy");
const { ProfileRequests } = require("./profile-requests");
const { ProfileProcessing } = require("./profile-processing");
const { downloadFailure } = require("../../../../shared/core/network/profile-download-failure");
/** @typedef {import("./profile-parser-types").ParserDependencies} ParserDependencies */
/** @typedef {{file:string,content:string}} PlannedWrite */
/** @typedef {{file:string,expected:string|null}} PlannedCheck */

class ProfileDownloadPlanner {
    #documents = new ProfileDocumentPolicy();
    /** @param {ParserDependencies} deps */
    constructor(deps) {
        this.dependencies = deps;
        this.requests = new ProfileRequests(deps);
        this.processing = new ProfileProcessing(deps, this.requests);
    }

    /** @param {string} time */
    async #capture(time) {
        const { fs, path, store } = this.dependencies;
        const file = path.join(store.state.app.profilesPath, time);
        const original = await fs.promises.readFile(file, "utf8");
        /** @type {PlannedCheck[]} */
        const checks = [{ file, expected: original }];
        /** @type {{base?:string,change?:string}} */
        const sides = {};
        for (const kind of /** @type {const} */ (["base", "change"])) {
            const side = file.replace(/\.ya?ml$/, "." + kind + ".yml");
            try {
                sides[kind] = await fs.promises.readFile(side, "utf8");
            } catch (error) {
                if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
            }
            checks.push({ file: side, expected: sides[kind] ?? null });
        }
        return { file, original, ...sides, checks };
    }

    /** @param {{url:string,cancelToken?:import("axios").CancelToken|null,headersString?:string,targetTime?:string}} options */
    async downloadProfile({ url, cancelToken = null, headersString = "", targetTime }) {
        const { store, path, diff3Merge, parseContentDisposition, createProfileTime } = this.dependencies;
        const language = this.dependencies.getLanguage();
        /** @type {PlannedWrite[]} */
        const writes = [];
        /** @type {PlannedCheck[]} */
        let checks = [];
        /** @type {{type:string,payload:unknown}[]} */
        const mutations = [];
        /** @param {string} code @param {unknown} [httpStatus] */
        const failure = (code, httpStatus) => {
            const mergeConflict = code === "CFW_PROFILE_MERGE_CONFLICT";
            return {
                result: {
                    ...downloadFailure(language, { code, httpStatus }),
                    ...(mergeConflict ? { mergeConflict: true } : {})
                },
                mutations: [],
                writes: mergeConflict ? writes : [],
                checks: mergeConflict ? checks : []
            };
        };
        try {
            const profiles = store.state.app.profiles.files;
            const index = targetTime
                ? profiles.findIndex((profile) => profile.time === targetTime && profile.url === url)
                : profiles.findIndex((profile) => profile.url === url);
            if (targetTime && index < 0) return failure("CFW_PROFILE_TARGET_CHANGED");
            if (!targetTime && index >= 0) return failure("CFW_PROFILE_EXISTS");
            const captured = targetTime ? await this.#capture(targetTime) : undefined;
            if (captured) checks = captured.checks;
            const headers = this.#documents.parseHeaderString(headersString);
            const options = { cancelToken: cancelToken || undefined };
            let response;
            try {
                response = store.state.app.settings.updateProfileThroughClashProxy
                    ? await this.requests.proxiedRequest(url, options, headers)
                    : await this.requests.directRequest(url, options, headers);
            } catch (error) {
                // Some adapters reject before validateStatus. Keep only a valid
                // response status, never the raw exception or response body.
                const reply = error && typeof error === "object" && "response" in error ? error.response : null;
                return failure(
                    "CFW_PROFILE_HTTP",
                    reply && typeof reply === "object" && "status" in reply ? reply.status : undefined
                );
            }
            if (response.status !== 200) return failure("CFW_PROFILE_HTTP", response.status);
            const parsed = await this.processing.parseProfile(url, response.data, true, targetTime);
            const responseHeaders = response.headers || {};
            let name = path.basename(url);
            const urlName = /([^/]*?)(?:$|\?)/.exec(url);
            if (urlName) name = decodeURIComponent(urlName[1].trim());
            try {
                const filename = parseContentDisposition(responseHeaders["content-disposition"])?.parameters?.filename;
                if (filename) name = filename;
            } catch (_error) {
                /* Malformed disposition leaves the URL-derived name intact. */
            }
            const time = targetTime || (createProfileTime ? createProfileTime() : Date.now() + ".yml");
            const file = path.join(store.state.app.profilesPath, time);
            const baseFile = file.replace(/\.ya?ml$/, ".base.yml");
            const changeFile = file.replace(/\.ya?ml$/, ".change.yml");
            let content = parsed;
            if (captured?.base !== undefined && captured.change !== undefined) {
                if (/<{7}[\S\s]+?={7}[\S\s]+?>{7}/.test(captured.change))
                    return failure("CFW_PROFILE_UNRESOLVED_CONFLICT");
                const merged = diff3Merge(captured.change, captured.base, parsed, { stringSeparator: /\n|\r\n/ });
                writes.push({ file: baseFile, content: parsed });
                writes.push({ file: changeFile, content: merged.result.join("\n") });
                if (merged.conflict) return failure("CFW_PROFILE_MERGE_CONFLICT");
                content = merged.result.join("\n");
            }
            writes.push({ file, content: content || parsed });
            const subInfo = this.#documents.parseSubscriptionInfo(responseHeaders["subscription-userinfo"] || parsed);
            const homeWeb = responseHeaders["profile-web-page-url"] || "";
            if (targetTime) {
                mutations.push({
                    type: "CHANGE_PROFILE",
                    payload: { index, profile: { ...profiles[index], subInfo, homeWeb } }
                });
            } else {
                const interval = parseInt(responseHeaders["profile-update-interval"] || "0") || 0;
                mutations.push({
                    type: "APPEND_PROFILE",
                    payload: { profile: { time, name, url, selected: [], interval, subInfo, homeWeb } }
                });
            }
            return {
                result: { success: true, targetIndex: targetTime ? index : profiles.length },
                mutations,
                writes,
                checks
            };
        } catch (_error) {
            // Errors from scripts and HTTP clients may contain private content or credentials.
            return failure("CFW_PROFILE_DOWNLOAD_FAILED");
        }
    }
}
module.exports = { ProfileDownloadPlanner };
