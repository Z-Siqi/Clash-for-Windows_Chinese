"use strict";
const { createRendererConfiguration: compose } = require("../../main/src/renderer/entry/configuration");
const { createCoreConfigRepository } = require("../../main/src/shared/features/settings/core-config-repository");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");

// Integration tests use local repositories in place of the sandbox's IPC clients.
function createRendererConfiguration(vm, dependencies) {
    const { fs = require("node:fs"), path, getPort } = dependencies;
    const core = createCoreConfigRepository({
        ...dependencies,
        fs,
        platform: dependencies.runtimeProcess?.platform,
        arch: dependencies.runtimeProcess?.arch,
        uuid: dependencies.uuid?.v4
    });
    const profiles = createProfilesRepository({ ...dependencies, fs });
    return compose(vm, {
        coreConfigRepository: {
            load: (home) => core.loadAsync(home),
            initialize: (home) => core.initialize(home, vm.filesPath),
            randomizePorts: (options) =>
                core.randomizePorts({ ...options, settings: vm.settings, confData: vm.confData, getPort })
        },
        profilesRepository: {
            initialize: (folder) =>
                profiles.initialize(folder, () => fs.promises.readFile(path.join(vm.clashPath, "config.yaml"), "utf8"))
        }
    });
}
module.exports = { createRendererConfiguration };
