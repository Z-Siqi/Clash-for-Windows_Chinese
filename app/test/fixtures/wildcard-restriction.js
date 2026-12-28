"use strict";

const os = require("node:os");
const net = require("node:net");

// A momentary lack of network adapters is not proof of isolation. The guest
// operator must keep all external adapters disconnected throughout the run.
function wildcardRestriction(environment = process.env, interfaces = os.networkInterfaces) {
    const command =
        "In an isolated guest without network adapters, set CFW_LOOPBACK_ONLY_GUEST=1 and run npm run test:wildcard.";
    const required = environment.npm_lifecycle_event === "test:wildcard";
    const guest = environment.CFW_LOOPBACK_ONLY_GUEST;
    if (!required && (guest === undefined || guest === "1")) return command;
    if (guest !== "1") throw Error(command);
    const addresses = Object.values(interfaces()).flat();
    if (
        !addresses.length ||
        !addresses.every(
            (entry) =>
                entry?.internal === true &&
                (entry.address === "::1" || (net.isIPv4(entry.address) && entry.address.startsWith("127.")))
        )
    ) {
        throw Error("Native wildcard checks require positively verified loopback-only interfaces.");
    }
    return false;
}

module.exports = { wildcardRestriction };
