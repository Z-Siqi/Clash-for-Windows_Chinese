// @ts-check
"use strict";

const { createProfileSessions } = require("../features/profiles/profile-application-session");
const { buildTunConfig } = require("../features/tun/build-tun-config");
const { prepareDisconnectCleanup } = require("../features/connections/disconnect-cleanup");

module.exports = createProfileSessions({ buildTunConfig, prepareDisconnectCleanup });
