// @ts-check
"use strict";

const CORE_NAME = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})(?:-[a-fA-F0-9-]{1,64})?\.log$/;
const GUI_NAME = /^main\.(\d{4})-(\d{2})-(\d{2})\.log$/;

/** @param {string} name @param {"core"|"gui"} kind */
function logTimestamp(name, kind) {
    // Managed cores add a unique suffix. Neither an arbitrary .log file nor
    // an invalid date normalized by the Date constructor is an owned archive.
    const match = (kind === "core" ? CORE_NAME : GUI_NAME).exec(name);
    if (!match) return NaN;
    const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day, hour, minute, second);
    if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day ||
        hour > 23 ||
        minute > 59 ||
        second > 59
    )
        return NaN;
    return date.getTime();
}

/**
 * @param {{fs:Pick<typeof import("node:fs/promises"),"lstat"|"readdir"|"unlink">,path:typeof import("node:path"),
 * folder:string,kind:"core"|"gui",days:number,now:Date,canRemove:(file:string)=>boolean}} options
 */
async function pruneLogArchives({ fs, path, folder, kind, days, now, canRemove }) {
    if (!Number.isSafeInteger(days) || days < 1) return;
    // A GUI archive represents an entire local day. Keep the whole boundary
    // day. Core logs and the size backup have precise timestamps.
    const cutoff = now.getTime() - days * 86400000;
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
    try {
        const directory = await fs.lstat(folder, { bigint: true });
        if (!directory.isDirectory()) return;
        for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const file = path.join(folder, entry.name);
            try {
                const backup = kind === "gui" && entry.name === "main.old.log";
                const timestamp = backup ? (await fs.lstat(file)).mtimeMs : logTimestamp(entry.name, kind);
                const expiresBefore = kind === "gui" && !backup ? midnight : cutoff;
                if (!(timestamp < expiresBefore)) continue;
                // A directory can be moved or replaced by a junction while
                // an asynchronous scan is in progress. Retire the old listing.
                const parent = await fs.lstat(folder, { bigint: true });
                if (!parent.isDirectory() || parent.dev !== directory.dev || parent.ino !== directory.ino) return;
                if (canRemove(file)) await fs.unlink(file);
            } catch (_unavailable) {
                // A locked or already removed file must not block other archives.
            }
        }
    } catch (_unavailable) {
        // Log storage can be absent or read-only. Retry at the next sweep.
    }
}

module.exports = { pruneLogArchives };
