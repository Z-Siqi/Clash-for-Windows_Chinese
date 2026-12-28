// @ts-check
"use strict";

const { profileRefreshTarget } = require("../../../shared/core/network/profile-refresh-state");

const MANUAL_STOP = "manual-stop";
/** @typedef {import("../../core/native/profile-download-client").ProfileDownloadResult} DownloadResult */
/** @typedef {ReturnType<typeof setTimeout> | number | undefined} DownloadTimer */
/** @typedef {(reason: string) => void} CancelDownload */
/** @typedef {{promise?: PromiseLike<unknown>}} DownloadCancellation */
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry & {url?: string, headers?: string}} DownloadProfile */
/** @typedef {{url: string, time?:string, headers?: string, cancelToken?: DownloadCancellation | null, selectAfterUpdated?: boolean, current?: () => boolean, downloaded?:()=>void,onCancelled?:()=>void}} DownloadOptions */
/** @typedef {{ignoreSelectAfterUpdated?: boolean}} RefreshOptions */
/** @typedef {import("./profile-view-contracts").DownloadView} DownloadView */
/** @typedef {{active: boolean, revision: number, requests: Map<string, object>, reset?: {handle?: DownloadTimer}, notice?:object}} DownloadSession */
/** @typedef {{download: (request: {url: string, time?:string, headersString?: string, cancelToken?: DownloadCancellation}) => Promise<DownloadResult>, CancelToken: new (register: (cancel: CancelDownload) => void) => DownloadCancellation}} DownloadTransport */
/** @typedef {{failedMessage: (failure?:DownloadResult) => string, now: () => unknown}} DownloadFeedback */
/** @typedef {{schedule: (callback: () => void, delay: number) => DownloadTimer, cancel: (handle: DownloadTimer) => void}} DownloadClock */
/** @typedef {{transport: DownloadTransport, feedback: DownloadFeedback, clock?: DownloadClock}} DownloadDependencies */

class ProfileDownloadController {
    #transport;
    #feedback;
    #clock;
    /** @type {WeakMap<DownloadView, DownloadSession>} */
    #sessions = new WeakMap();
    /** @param {DownloadDependencies} dependencies */
    constructor({
        transport,
        feedback,
        clock = { schedule: (callback, delay) => setTimeout(callback, delay), cancel: (handle) => clearTimeout(handle) }
    }) {
        this.#transport = transport;
        this.#feedback = feedback;
        this.#clock = clock;
    }
    /** @param {DownloadView} view */
    #session(view) {
        let session = this.#sessions.get(view);
        if (!session) {
            session = { active: true, revision: 0, requests: new Map() };
            this.#sessions.set(view, session);
        }
        return session;
    }
    /** @param {DownloadView} view */
    activate(view) {
        if (this.#sessions.get(view)?.active === false) this.#sessions.delete(view);
        this.#session(view);
    }
    /** @param {DownloadSession} session */
    #cancelReset(session) {
        const reset = session.reset;
        session.reset = undefined;
        if (reset) this.#clock.cancel(reset.handle);
    }
    /** @param {DownloadView} view @param {DownloadProfile} profile @param {RefreshOptions} [options] */
    async updateSubscription(view, { time, url = "", headers = "" }, { ignoreSelectAfterUpdated = false } = {}) {
        const session = this.#session(view);
        if (!session.active || url === "") return;
        const key = time || url;
        const existing = view.profileCancellations[key];
        if (existing) {
            session.requests.delete(key);
            try {
                existing(MANUAL_STOP);
            } finally {
                delete view.profileCancellations[key];
            }
            return;
        }
        const request = {};
        session.requests.set(key, request);
        const current = () =>
            session.active && this.#sessions.get(view) === session && session.requests.get(key) === request;
        try {
            const cancelToken = new this.#transport.CancelToken((cancel) => {
                view.profileCancellations = { ...view.profileCancellations, [key]: cancel };
            });
            return await view.updateConfig({
                url,
                time,
                headers,
                cancelToken,
                current,
                selectAfterUpdated: !ignoreSelectAfterUpdated && (view.settings.selectAfterUpdated ?? false)
            });
        } catch {
            if (current()) view.$alert({ content: this.#feedback.failedMessage() });
            return false;
        } finally {
            // A cancelled request may settle after a replacement for the same
            // profile has started. Only its own request may clear that new handle.
            if (session.requests.get(key) === request) {
                session.requests.delete(key);
                delete view.profileCancellations[key];
            }
        }
    }
    /** @param {DownloadView} view @param {DownloadOptions} options */
    async update(
        view,
        {
            url,
            time,
            headers = "",
            cancelToken = null,
            selectAfterUpdated = false,
            current = () => true,
            downloaded,
            onCancelled
        }
    ) {
        const session = this.#session(view);
        if (!session.active || !current()) return false;
        const directory = view.profilesPath;
        const { coreRunRevision, profileApplyRevision } = view.homeState || {};
        const active = () =>
            session.active && this.#sessions.get(view) === session && current() && view.profilesPath === directory;
        let result;
        try {
            result = await this.#transport.download({
                url,
                headersString: headers,
                ...(time === undefined ? {} : { time }),
                cancelToken: cancelToken || undefined
            });
        } catch (error) {
            const reason = error && typeof error === "object" && "message" in error ? error.message : error;
            result = { success: false, cancelled: typeof reason === "string" && reason.endsWith(MANUAL_STOP) };
        }
        if (!active()) return false;
        const { success = false, message, targetTime, cancelled } = result || {};
        if (cancelled) {
            onCancelled?.();
            return false;
        }
        if (success) {
            downloaded?.();
            view.now = this.#feedback.now();
            const identity = targetTime ?? time;
            const targetIndex =
                identity && (!time || time === identity)
                    ? view.profiles.findIndex((file) => file.time === identity && file.url === url)
                    : -1;
            const target = profileRefreshTarget(view.homeState?.profileActivation, directory, coreRunRevision);
            if (!selectAfterUpdated && (!identity || target?.time !== identity)) return true;
            const notice = (session.notice = {});
            if (
                targetIndex < 0 ||
                view.homeState?.coreRunRevision !== coreRunRevision ||
                (selectAfterUpdated && view.homeState?.profileApplyRevision !== profileApplyRevision)
            ) {
                view.downloadNotice = "deferred";
                return false;
            }
            let applied = false;
            try {
                const refreshOnly = !selectAfterUpdated && !!target?.refreshOnly;
                applied = (await view.switchProfile(targetIndex, refreshOnly, result.matchesDownload)) === true;
            } catch {
                // The file is already saved. Never expose a controller diagnostic here.
            }
            if (!active() || view.homeState?.coreRunRevision !== coreRunRevision) return false;
            if (session.notice !== notice) return applied;
            const status = view.homeState?.profileActivation;
            const accepted =
                status?.runningTime === identity && (status?.phase === "unsaved" || status?.phase === "unconfirmed");
            view.downloadNotice = applied ? "" : accepted ? "downloaded" : "incomplete";
            return applied;
        } else if (!(typeof message === "string" && message.endsWith(MANUAL_STOP))) {
            if (result?.targetTime && view.homeState?.coreRunRevision === coreRunRevision)
                await view.homeOperations?.checkDownload?.(result);
            if (active()) view.$alert({ content: this.#feedback.failedMessage(result) });
        }
        return success;
    }
    /** @param {DownloadView} view */
    all(view) {
        return Promise.all(
            view.profiles.map((profile) => view.updateSubscription(profile, { ignoreSelectAfterUpdated: true }))
        );
    }
    /** @param {DownloadView} view */
    async submit(view) {
        const session = this.#session(view);
        if (!session.active || view.subUrl === "" || view.btnType === 3) return;
        this.#cancelReset(session);
        const revision = ++session.revision;
        const current = () => session.active && this.#sessions.get(view) === session && session.revision === revision;
        const url = view.subUrl;
        let received = false,
            cancelled = false;
        session.notice = undefined;
        view.btnType = 3;
        view.downloadNotice = "";
        try {
            const success = await view.updateConfig({
                url,
                selectAfterUpdated: true,
                current,
                onCancelled: () => {
                    cancelled = true;
                },
                downloaded: () => {
                    received = true;
                    if (current() && view.subUrl === url) view.subUrl = "";
                }
            });
            if (!current()) return;
            if (cancelled || (view.subUrl && view.subUrl !== url) || (received && !success)) {
                // The card explains incomplete application. The download button
                // must not claim a transfer error after the file arrived.
                view.btnType = 0;
                return;
            }
            if (success) {
                if (view.subUrl === url) view.subUrl = "";
                view.btnType = 2;
            } else view.btnType = 1;
        } catch (_unavailable) {
            if (!current()) return;
            view.btnType = received || view.subUrl !== url ? 0 : 1;
            if (!view.btnType) return;
        }
        /** @type {{handle?: DownloadTimer}} */
        const reset = {};
        session.reset = reset;
        reset.handle = this.#clock.schedule(() => {
            if (!current() || session.reset !== reset) return;
            session.reset = undefined;
            view.btnType = 0;
        }, 3000);
    }
    /** @param {DownloadView} view */
    retire(view) {
        const session = this.#session(view);
        if (!session.active) return;
        session.active = false;
        session.requests.clear();
        try {
            this.#cancelReset(session);
        } catch (_retired) {
            // A queued reset checks the retired session even if timer cleanup fails.
        }
        for (const cancel of Object.values(view.profileCancellations)) {
            try {
                cancel(MANUAL_STOP);
            } catch (_settled) {
                /* A finished cancellation cannot prevent the remaining cleanup. */
            }
        }
        view.profileCancellations = {};
        view.downloadNotice = "";
        view.btnType = 0;
    }
}

module.exports = { ProfileDownloadController, MANUAL_STOP };
