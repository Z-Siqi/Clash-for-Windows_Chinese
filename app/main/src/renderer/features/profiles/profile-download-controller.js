// @ts-check
"use strict";

const MANUAL_STOP = "manual-stop";
/** @typedef {import("../../core/native/profile-download-client").ProfileDownloadResult} DownloadResult */
/** @typedef {ReturnType<typeof setTimeout> | number | undefined} DownloadTimer */
/** @typedef {(reason: string) => void} CancelDownload */
/** @typedef {{promise?: PromiseLike<unknown>}} DownloadCancellation */
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry & {url?: string, headers?: string}} DownloadProfile */
/** @typedef {{url: string, time?:string, headers?: string, cancelToken?: DownloadCancellation | null, selectAfterUpdated?: boolean, current?: () => boolean}} DownloadOptions */
/** @typedef {{ignoreSelectAfterUpdated?: boolean}} RefreshOptions */
/** @typedef {import("./profile-view-contracts").DownloadView} DownloadView */
/** @typedef {{active: boolean, revision: number, requests: Map<string, object>, reset?: {handle?: DownloadTimer}}} DownloadSession */
/** @typedef {{download: (request: {url: string, time?:string, headersString?: string, cancelToken?: DownloadCancellation}) => Promise<DownloadResult>, CancelToken: new (register: (cancel: CancelDownload) => void) => DownloadCancellation}} DownloadTransport */
/** @typedef {{failedMessage: () => string, now: () => unknown}} DownloadFeedback */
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
    async refresh(view, { time, url = "", headers = "" }, { ignoreSelectAfterUpdated = false } = {}) {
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
        } catch (error) {
            if (current()) view.$alert({ content: this.#errorText(error) });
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
        { url, time, headers = "", cancelToken = null, selectAfterUpdated = false, current = () => true }
    ) {
        const session = this.#session(view);
        if (!session.active || !current()) return false;
        let result;
        try {
            result = await this.#transport.download({
                url,
                headersString: headers,
                ...(time === undefined ? {} : { time }),
                cancelToken: cancelToken || undefined
            });
        } catch (error) {
            result = { success: false, message: this.#errorText(error) };
        }
        if (!session.active || this.#sessions.get(view) !== session || !current()) return false;
        const {
            success = false,
            message = this.#feedback.failedMessage(),
            targetIndex: returnedIndex,
            targetTime,
            cancelled
        } = result || {};
        if (success) {
            const identity = targetTime ?? time;
            const targetIndex =
                identity === undefined
                    ? returnedIndex
                    : view.profiles.findIndex((file) => file.time === identity && file.url === url);
            // A successful download without a current metadata identity must
            // never invent a selection, including after a directory change.
            if (
                typeof targetIndex === "number" &&
                Number.isInteger(targetIndex) &&
                targetIndex >= 0 &&
                (selectAfterUpdated || targetIndex === view.pfs?.index)
            )
                await view.switchProfile(targetIndex);
            view.now = this.#feedback.now();
        } else if (!cancelled && !String(message).endsWith(MANUAL_STOP)) view.$alert({ content: message });
        return success;
    }
    /** @param {DownloadView} view */
    all(view) {
        return Promise.all(
            view.profiles.map((profile) => view.refreshProfile(profile, { ignoreSelectAfterUpdated: true }))
        );
    }
    /** @param {DownloadView} view */
    async submit(view) {
        const session = this.#session(view);
        if (!session.active || view.subUrl === "" || view.btnType === 3) return;
        this.#cancelReset(session);
        const revision = ++session.revision;
        const current = () => session.active && this.#sessions.get(view) === session && session.revision === revision;
        view.btnType = 3;
        try {
            const success = await view.updateConfig({ url: view.subUrl, selectAfterUpdated: true, current });
            if (!current()) return;
            if (success) {
                view.subUrl = "";
                view.btnType = 2;
            } else view.btnType = 1;
        } catch (_unavailable) {
            if (!current()) return;
            view.btnType = 1;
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
        view.btnType = 0;
    }
    /** @param {unknown} error */
    #errorText(error) {
        if (error && typeof error === "object" && "message" in error && error.message) return String(error.message);
        return error ? String(error) : this.#feedback.failedMessage();
    }
}

module.exports = { ProfileDownloadController, MANUAL_STOP };
