"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const yaml = require("../../main/node_modules/yaml");
const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
const { rendererLanguage } = require("./renderer-harness");
const { homePage } = require("./home-page");
function bundledRefresh(platform = process.platform, locale = 1, onProfileApplied) {
    return homePage({
        runtimeProcess: { platform, arch: process.arch },
        refreshRendererProfile: (vm, dependencies) => refreshProfile(vm, { ...dependencies, onProfileApplied }),
        runtimeState: { languageInProfile: -1, language: locale, isTun: false, isMixin: false, adImages: "" },
        getLanguage: () => rendererLanguage()(locale),
        fs,
        path,
        yaml,
        profileFiles: { readProfile: (folder, name) => fs.promises.readFile(path.join(folder, name), "utf8") },
        childProcess: {
            execSync() {
                throw Error("No operating system commands in application tests");
            }
        },
        profileNetworkEffects: { hasTap: async () => true, renewDhcp() {} },
        requireFromString: (code) => {
            const module = { exports: {} };
            Function("module", code)(module);
            return module.exports;
        },
        utilities: { Ll: (value) => crypto.createHash("md5").update(value).digest("hex"), c0() {} },
        runMacCommand: {
            p() {
                throw Error("No DNS changes in application tests");
            }
        },
        getPort() {},
        logger: { transports: { console: {}, file: {} }, warn() {} }
    }).methods.refreshProfile;
}

module.exports = { bundledRefresh };
