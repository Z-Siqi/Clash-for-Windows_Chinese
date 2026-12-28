// @ts-check
"use strict";
/** Reports repository failures without parser excerpts, private paths or settings. */
class RepositoryFailures {
    /** @param {{warn?:(message:string)=>void}|undefined} logger */
    constructor(logger) {
        this.logger = logger;
    }
    /** @param {string} operation @param {unknown} error */
    response(operation, error) {
        let code = "CFW_REPOSITORY_FAILED";
        try {
            if (
                error &&
                typeof error === "object" &&
                "code" in error &&
                typeof error.code === "string" &&
                (/^CFW_PROFILES_[A-Z_]+$/.test(error.code) ||
                    (operation === "settings-load" && error.code === "CFW_SETTINGS_NOT_CREATED"))
            )
                code = error.code;
        } catch (_unreadable) {
            /* An error accessor cannot expand the public diagnostic. */
        }
        const stage = ["initialize", "load", "save", "remove", "settings-load", "settings-save"].includes(operation)
            ? operation
            : "rejected";
        const file = operation.startsWith("settings-") ? "cfw-settings.yaml" : "list.yml";
        this.logger?.warn?.(`Repository ${stage}: ${code}; file=${file}`);
        return { ok: false, error: "Application repository operation failed", code };
    }
}
module.exports = { RepositoryFailures };
