// @ts-check
"use strict";

/** @param {import("../../core/native/native-admin-client").DnsOperations} dns */
function createMacDnsHelpers(dns) {
    let changed = false;
    /** @type {Promise<unknown>|undefined} */
    let pending;
    // Serialize a page's preflight and write. A redirect or quit during a
    // write must wait for it before trying to restore the original DNS.
    /** @template T @param {()=>Promise<T>} action */
    function enqueue(action) {
        const task = (pending || Promise.resolve())
            .catch(() => undefined)
            .then(action)
            .finally(() => {
                if (pending === task) pending = undefined;
            });
        pending = task;
        return task;
    }
    /** @param {()=>Promise<import("../../core/native/native-admin-client").DnsWrite>} action */
    async function write(action) {
        // A lost response is not evidence that nothing was changed.
        changed = true;
        const result = await action();
        changed = result.changed;
        return result.success;
    }
    return {
        getDns: () =>
            enqueue(async () => {
                changed = true;
                const result = await dns.inspect();
                changed = result.changed;
                if (!result.success || !result.addresses) throw Error("DNS query unavailable");
                return result.addresses;
            }),
        setDns: (
            /** @type {string[]} */ addresses,
            /** @type {()=>boolean} */ current = () => true,
            /** @type {(()=>Promise<boolean>)|undefined} */ waitForReview = undefined
        ) =>
            enqueue(async () => {
                let previous;
                for (;;) {
                    const { changed: owned, prepared } = await dns.prepare(previous);
                    changed = owned;
                    const reviewed = await waitForReview?.();
                    if (!prepared || !current()) return false;
                    if (!reviewed) return write(() => dns.apply(addresses, prepared));
                    previous = prepared;
                }
            }).catch(() => false),
        restoreDns: (/** @type {string[]|null} */ addresses, /** @type {boolean} */ custom) =>
            enqueue(async () => {
                if (custom && !addresses) return false;
                return write(() => dns.restore(custom ? addresses || [] : undefined));
            }).catch(() => false),
        hasDnsChange: () => !!pending || changed
    };
}

module.exports = { createMacDnsHelpers };
