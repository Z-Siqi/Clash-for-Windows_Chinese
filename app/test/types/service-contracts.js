// @ts-check
"use strict";

const { ClashServiceApi } = require("../../main/src/main/core/network/clash-service-api");
const { BoundedTextReader } = require("../../main/src/main/core/storage/read-bounded-text");
const { SettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");

/** @param {import("../../main/src/main/core/network/clash-service-api").ClashServiceDependencies} dependencies */
function checkServiceContracts(dependencies) {
    const api = new ClashServiceApi(dependencies);
    api.start({ path: "/packaged/mihomo", cwd: "/temporary", silent: true });
    // @ts-expect-error Every service launch must identify the fixed application data directory.
    api.start({ path: "/packaged/mihomo", silent: true });
    // @ts-expect-error Credential providers must return structured, validated policy data.
    new ClashServiceApi({ ...dependencies, getCredentials: async () => "arbitrary" });
    // @ts-expect-error Controller listeners must be an integer port, never unvalidated text.
    api.getCoreStatus({ controllerPort: "53000" });
}

/** @param {import("../../main/src/main/core/storage/read-bounded-text").BoundedTextDependencies} dependencies */
function checkReadContracts(dependencies) {
    new BoundedTextReader(dependencies).read("/temporary/input");
    // @ts-expect-error Byte limits must remain numeric.
    new BoundedTextReader({ ...dependencies, maxBytes: "unbounded" });
}

/** @param {import("../../main/src/shared/features/settings/load-settings").SettingsFileDependencies} dependencies */
function checkSettingsContracts(dependencies) {
    const settings = new SettingsRepository(dependencies);
    settings.loadAsync("/temporary");
    // @ts-expect-error Native settings reads cannot inherit an ambient home directory.
    settings.loadAsync();
}
