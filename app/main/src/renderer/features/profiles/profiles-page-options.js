// @ts-check
"use strict";

/** @typedef {import("./profiles-page-types").ProfilesView} ProfilesView */
/** @typedef {import("./profiles-page-types").Profile} Profile */
/** @typedef {import("./profiles-page-types").Parser} Parser */
/** @typedef {ReturnType<typeof import("../../../shared/core/i18n/language").createTranslator>} Labels */
/** @typedef {ConstructorParameters<typeof ProfileDownloadController>[0]} DownloadDependencies */
/** @typedef {ConstructorParameters<typeof ProfileFileEditor>[0]["repository"] & Pick<import("../../core/native/repository-client").ProfilesRepositoryClient,"createLocal"|"importDialog"|"revealProfile"|"modificationTimes"|"watch"|"claimEdit">} ProfileFiles */
/** @typedef {import("./profile-view-contracts").ProfilesOptionsDependencies} ProfilesOptionsDependencies */

const { ProfileFileMonitor } = require("./profile-file-monitor");
const { parseProfileYaml } = require("../../../shared/core/clash-core/profile-yaml");
const { ProfileSelectionController } = require("./profile-selection-controller");
const { ProfileDisplayPolicy } = require("./profile-display-policy");
const { ProfileFileEditor } = require("./profile-file-editor");
const { ProfileListController } = require("./profile-list-controller");

const { ProfileDownloadController, MANUAL_STOP } = require("./profile-download-controller");
const { profileRefreshTarget } = require("../../../shared/core/network/profile-refresh-state");
const { downloadFailure } = require("../../../shared/core/network/profile-download-failure");

/** @param {ProfilesOptionsDependencies} dependencies */
function createProfilesPageOptions({
    getLanguage,
    moment,
    yaml,
    profileFiles,
    electron,
    lodash,
    CancelToken,
    downloadProfile,
    runUserScript,
    profileScriptType,
    scheduler,
    confirmOpenExternal,
    cloneJson,
    showMessageBox,
    formatBytes,
    reportCleanupFailure = () => console.warn("Could not close existing connections after applying a profile"),
    schedule = setTimeout
}) {
    const labels = getLanguage();
    const selection = new ProfileSelectionController({
        feedback: {
            labels,
            showDialog: showMessageBox,
            reportCleanupFailure
        }
    });
    const listController = new ProfileListController({
        feedback: { labels: getLanguage, dialog: showMessageBox },
        guard: { selectionPending: (operations) => selection.isClicked(operations) }
    });
    const fileEditor = new ProfileFileEditor({
        repository: profileFiles,
        feedback: {
            labels: getLanguage,
            dialog: (options) => showMessageBox({ ...options, type: options.type || "warning" })
        }
    });
    const downloads = new ProfileDownloadController({
        transport: { download: downloadProfile, CancelToken },
        feedback: { now: () => moment(), failedMessage: (failure) => downloadFailure(getLanguage(), failure).message },
        clock: { schedule: (callback, delay) => schedule(callback, delay), cancel: (handle) => clearTimeout(handle) }
    });
    const display = new ProfileDisplayPolicy({
        labels: { translate: (key) => String(getLanguage().t(key)), locale: () => getLanguage().locale() },
        dates: {
            relative: (modified, now, locale) =>
                moment(modified)
                    .locale(locale)
                    .from(
                        now instanceof Date || typeof now === "string" || typeof now === "number"
                            ? now
                            : now && typeof now === "object"
                              ? Number(now.valueOf())
                              : undefined
                    ),
            expired: (modified, hours) => moment(modified).isBefore(moment().subtract(hours, "hours"))
        }
    });
    /** @type {WeakMap<ProfilesView, ProfileFileMonitor>} */
    const fileMonitors = new WeakMap();
    /** @param {ProfilesView} vm @param {string} filename */
    async function reapplyChangedProfile(vm, filename) {
        const target = profileRefreshTarget(
            vm.homeState.profileActivation,
            vm.profilesPath,
            vm.homeState.coreRunRevision
        );
        if (!target || target.time !== filename) return;
        const index = vm.pfs.files.findIndex((profile) => profile.time === filename);
        if (index >= 0) await vm.switchProfile(index, target.refreshOnly);
    }
    /** @param {ProfilesView} vm */
    function monitorFor(vm) {
        if (!fileMonitors.has(vm))
            fileMonitors.set(
                vm,
                new ProfileFileMonitor({
                    repository: profileFiles,
                    view: {
                        directory: () => vm.profileFilesDirectory || "",
                        publishTimes: (times) => {
                            vm.profileModificationTimes = times;
                        },
                        tick: () => {
                            vm.now = moment();
                        },
                        captureFileReview: (filename) => vm.homeOperations.captureFileReview?.(filename),
                        reapplySelected: (filename) => reapplyChangedProfile(vm, filename)
                    },
                    timing: { debounce: lodash.debounce, scheduler }
                })
            );
        const monitor = fileMonitors.get(vm);
        if (!monitor) throw new Error("Profile monitor was not initialized");
        return monitor;
    }
    const data = () => ({
        btnType: 0,
        checkingChoices: false,
        downloadNotice: "",
        resultHint: labels.downloadFromURL(),
        editProfileName: "",
        editProfileType: -1,
        inputFocus: false,
        subUrl: "",
        profileCancellations: {},
        dragSelectedName: "",
        qrcodeURL: "",
        now: moment(),
        loadingProfileIndex: [],
        profileModificationTimes: {}
    });

    /** @satisfies {ThisType<ProfilesView>} */
    const computed = {
        // The saved route can mount before Home initializes the directory/list.
        profileFilesDirectory() {
            // Retire the watcher and pending events during sleep. Home rereads
            // the running profile on wake or reconnect, even off this route.
            if (this.$store.state.app.isAppSuspend) return "";
            return Array.isArray(this.pfs?.files) ? this.profilesPath : "";
        },
        profileSwitchBlocked() {
            return !!this.homeState.proxyBusy;
        },
        profileStatus() {
            const status = this.homeState.profileActivation;
            if (status?.directory !== this.profilesPath) return null;
            if (status?.runningTime && !this.pfs.files.some((entry) => entry.time === status.runningTime))
                return { phase: "unknown", directory: this.profilesPath };
            return status;
        },
        waitingForStartupProfile() {
            // Home projects an obsolete session as unknown without a core
            // revision. A real unknown from this core must remain visible.
            const status = this.homeState.profileActivation;
            const obsolete = status?.phase === "unknown" && status.coreRevision !== this.homeState.coreRunRevision;
            return (!this.profileStatus || obsolete) && this.pfs.index >= 0 && this.homeState.coreRestorePending;
        },
        profileNotice() {
            const status = this.profileStatus;
            const download =
                this.downloadNotice === "incomplete"
                    ? labels.profileDownloadIncomplete()
                    : this.downloadNotice === "deferred"
                      ? labels.profileDownloadDeferred()
                      : this.downloadNotice === "downloaded"
                        ? labels.profileDownloaded()
                        : "";
            const unknown = status ? status.phase === "unknown" : this.pfs.index >= 0;
            let message = status?.message || (unknown ? labels.profileCoreUnknown() : "");
            if (this.waitingForStartupProfile) message = labels.loading();
            if (unknown && !status?.message && status?.startupTunUnconfirmed) {
                if (this.$store.state.app.isTunEnable) message = labels.profileStartupTunUnknown();
                else if (!this.profileSelectionUnconfirmed && this.pfs.files[this.pfs.index]?.time)
                    message = labels.profileStartupTunOff({ action: labels.profileReapplyStartup() });
            }
            const startup =
                this.profileSelectionUnconfirmed && status?.phase !== "unconfirmed"
                    ? labels.profileStartupUnknown()
                    : status?.phase === "unsaved" && !this.pfs.files[this.pfs.index]?.time
                      ? labels.profileNoStartup()
                      : "";
            // Render names only as local text. A node name or error payload is never needed here.
            const groups = status?.unrestored?.map(({ name }) => name.replace(/[\r\n]+/g, " ")).join(", ");
            const choices = groups ? [labels.profileGroupWarning(), groups].join("\n") : "";
            const pendingGroups = status?.unsavedProxyGroups?.map((name) => name.replace(/[\r\n]+/g, " ")).join(", ");
            const unsaved = pendingGroups ? [labels.profileProxyUnsaved(), pendingGroups].join("\n") : "";
            const rejectedChoice = unknown ? status?.selectionError : undefined;
            const wifi = status?.wifiTunPending ? labels.profileWifiTunPending() : "";
            return [download, rejectedChoice, message, startup, wifi, choices, unsaved, ...(status?.warnings || [])]
                .filter(Boolean)
                .join("\n");
        },
        profiles: {
            /** @this {ProfilesView} */
            get() {
                return this.pfs.files || [];
            },
            /** @this {ProfilesView} @param {Profile[]} profiles */
            set(profiles) {
                if (!selection.isClicked(this.homeOperations) && !this.profileSwitchBlocked)
                    Promise.resolve(this.reorderProfiles({ times: profiles.map((profile) => profile.time) })).catch(
                        (error) =>
                            this.$alert({
                                content:
                                    error?.code === "CFW_PROFILE_SELECTION_UNKNOWN"
                                        ? [labels.profileUpdateFail(), labels.profileStartupUnknown()].join("\n")
                                        : error.message
                            })
                    );
            }
        },
        getBtnText() {
            return this.btnType === 3
                ? labels.downloading()
                : this.btnType === 1
                  ? `${labels.error()}!`
                  : this.btnType === 2
                    ? `${labels.success()}!`
                    : labels.download();
        },
        getRightBtnText() {
            return labels.directMode();
        },
        getRightBtnClass() {
            return {
                confirm: true,
                "confirm-right": true,
                "btn-error": this.btnType === 1,
                "btn-success": this.btnType === 2,
                "btn-loading": this.btnType === 3
            };
        },
        getBtnClass() {
            return {
                confirm: true,
                "confirm-left": true,
                "btn-error": this.btnType === 1,
                "btn-success": this.btnType === 2,
                "btn-loading": this.btnType === 3
            };
        }
    };

    /** @satisfies {ThisType<ProfilesView>} */
    const methods = {
        /** @param {string} url */
        handleOpenHomeWeb(url) {
            confirmOpenExternal(url);
        },
        /** @param {Profile} profile */
        isProfileExpired(profile) {
            return display.expired(profile, this.profileModificationTimes || {});
        },
        /** @param {Parser} parser */
        parserHint({ url, reg }) {
            return url ? `url (${url.slice(0, 8)}...${url.slice(-20)})` : reg ? `reg (${reg})` : "";
        },
        /** @param {Profile} profile */
        matchingParserCount({ url }) {
            /** @type {Parser[]} */
            let parsers = [];
            const text = this.settings.profileParsersText;
            if (text)
                try {
                    const parsed = /** @type {unknown} */ (parseProfileYaml(yaml, text, { merge: false }));
                    if (parsed && typeof parsed === "object" && "parsers" in parsed && Array.isArray(parsed.parsers))
                        parsers = parsed.parsers.filter(
                            (/** @type {unknown} */ item) => item !== null && typeof item === "object"
                        );
                } catch (_error) {
                    /* Malformed optional parser settings produce no parser matches. */
                }
            return url
                ? parsers.filter((parser) =>
                      parser.url ? parser.url === url : parser.reg ? new RegExp(parser.reg).test(url) : false
                  )
                : [];
        },
        /** @param {MouseEvent} event @param {Profile} profile @param {number} index */
        handleProfileRightClick(event, profile, index) {
            // Keyboard and macOS contextmenu events need not report a right mouse button.
            if (event.type !== "contextmenu" && event.which !== 3) return;
            const isLocal = profile.url === "";
            this.$menu(
                [
                    {
                        icon: "home",
                        text: labels.openWebPage(),
                        hide: !profile?.homeWeb,
                        click: () => this.handleOpenHomeWeb(profile.homeWeb || "")
                    },
                    {
                        icon: "edit",
                        text: labels.edit(),
                        click: () => this.openProfile(profile)
                    },
                    {
                        icon: "edit",
                        text: labels.editExternally(),
                        click: () => this.openProfile(profile, true)
                    },
                    {
                        icon: "refresh",
                        text: labels.update(),
                        hide: isLocal,
                        click: () => this.updateSubscription(profile)
                    },
                    {
                        text: labels.showInFolder(),
                        icon: "folder",
                        click: () => this.openProfileInFolder(profile)
                    },
                    {
                        icon: "merge_type",
                        text: "Diff",
                        hide: isLocal,
                        click: () => this.makeDiff(profile)
                    },
                    {
                        icon: "send",
                        text: labels.proxies(),
                        click: () => this.editProfile(profile)
                    },
                    {
                        icon: "rule",
                        text: labels.rule(),
                        click: () => this.editProfileRule(profile)
                    },
                    {
                        icon: "content_copy",
                        text: labels.copy(),
                        click: () => this.handleCopyProfile(profile)
                    },
                    {
                        icon: "qr_code",
                        text: labels.qrCode(),
                        hide: isLocal,
                        click: () => this.handleQrcodeOpen(profile)
                    },
                    {
                        icon: "account_tree",
                        text: labels.parsers(),
                        hide: isLocal,
                        click: () => this.handleParserInfoShow(profile)
                    },
                    {
                        icon: "code",
                        text: labels.runScript(),
                        hide: this.settings?.actionScriptsEnabled === false,
                        click: () => this.handleRunScirpt(profile)
                    },
                    {
                        icon: "settings",
                        text: labels.settings(),
                        click: () => this.handleEditItem(index)
                    },
                    {
                        icon: "delete",
                        text: labels.delete(),
                        click: () => this.handleDeleteProfile(index)
                    }
                ],
                event
            );
        },
        /** @param {Profile} profile */
        openProfileInFolder(profile) {
            return profileFiles.revealProfile(this.profilesPath, profile.time);
        },
        handleUpdateAllProfiles() {
            return downloads.all(this);
        },
        async handleParserInfoShow(/** @type {Profile} */ profile) {
            const parsers = this.matchingParserCount(profile);
            const message = parsers.map((parser, index) => `${index + 1}. ${this.parserHint(parser)}`).join("\n");
            const [selection] = await this.$select({
                title: `${labels.parsersStart()}${parsers.length}${labels.parsersEnd()}`,
                message,
                items: labels.parsersOption()
            });
            if (selection !== 0) return;
            const key = "profileParsersText";
            const original = this.settings[key] || "parsers: # array\n";
            try {
                const { code = "" } = await this.$code({
                    code: original,
                    language: "yaml",
                    fontSize: this.settings.editorFontSize
                });
                this.settings[key] = code;
            } catch (_error) {
                /* The editor rejects on cancellation; preserve the saved parser or script. */
            }
        },
        async handleRunScirpt(/** @type {Profile} */ profile) {
            runUserScript(cloneJson(profile), profileScriptType);
        },
        /** @param {Profile} profile */
        handleQrcodeOpen({ url }) {
            if (url) this.qrcodeURL = url;
        },
        handleDragStart() {
            return listController.beginDrag(this);
        },
        handleDragEnd() {
            return listController.endDrag(this);
        },
        async handleCopyProfile(/** @type {Profile} */ profile) {
            const language = getLanguage();
            try {
                const { filename = "" } = await this.$input({
                    title: language.duplicateProfile(),
                    data: [
                        {
                            name: language.name(),
                            key: "filename",
                            placeholder: language.inputNewFileName(),
                            required: true
                        }
                    ]
                });
                await this.localCopy(filename, profile.time);
            } catch (_error) {
                /* Cancellation or a failed copy leaves the source profile intact. */
            }
        },
        /** @param {number} index */
        handleEditItem(index) {
            return listController.edit(this, index);
        },
        /** @param {number} index */
        listItemClassNames(index) {
            const classes = ["list-item"];
            if (this.pfs.files[index].url === "") classes.push("item-local");
            if (this.pfs.files[index].time === this.profileStatus?.runningTime) classes.push("item-cur");
            return classes;
        },
        async handleURLConfirm(/** @type {KeyboardEvent} */ event) {
            if (event.keyCode === 13) await this.handleDownload();
        },
        handleDownload() {
            return downloads.submit(this);
        },
        async handleImport() {
            for (const profile of await profileFiles.importDialog(this.profilesPath))
                await this.appendProfile({ profile });
            await this.refreshModificationTimes();
        },
        async dropProfile(/** @type {DragEvent} */ event) {
            event.preventDefault();
            event.stopPropagation();
            for (const file of event.dataTransfer?.files || []) {
                if (file.size <= 33554432) await this.localCopy(file.name, "", await file.text());
            }
        },
        /** @param {DragEvent} event */
        dragOverProfile(event) {
            event.preventDefault();
            event.stopPropagation();
        },
        profileEditorFailure() {
            // Keep the draft open so the user can inspect it after a conflicting update.
            return this.$alert({ content: labels.profileSaveUnconfirmed(), title: labels.failed() });
        },
        editDone() {
            if (profileFiles?.claimEdit?.(this.profilesPath, this.editProfileName) !== false)
                void reapplyChangedProfile(this, this.editProfileName);
            this.editProfileName = "";
            this.editProfileType = -1;
        },
        async localCopy(
            /** @type {string} */ name,
            sourceTime = "",
            /** @type {string|undefined} */ source = undefined
        ) {
            if (name === "") return;
            const profiles = { ...this.pfs };
            const duplicate = profiles.files.findIndex((profile) => profile.name === name && profile.url === "");
            if (duplicate > -1 && duplicate < profiles.files.length) {
                this.$alert({ content: labels.localFileAlreadyExist(), title: labels.error() });
                return;
            }
            const time = await profileFiles.createLocal(this.profilesPath, sourceTime, source);
            await this.appendProfile({ profile: { url: "", time, name, selected: [] } });
            await this.refreshModificationTimes();
        },
        /** @param {number} index */
        handleDeleteProfile(index) {
            return listController.remove(this, index);
        },
        /** @param {import("../../../shared/core/ipc/contracts").ProfileEntry} profile @param {boolean} [externally] */
        openProfile(profile, externally = false) {
            return fileEditor.open(this, profile, externally);
        },
        /** @param {number} index */
        handleProfileClick(index) {
            this.downloadNotice = "";
            return selection.select(this, index);
        },
        async retryProfileSelection() {
            const status = this.homeState.profileActivation;
            if (status?.phase !== "unsaved" || status.directory !== this.profilesPath) return false;
            const index = this.pfs.files.findIndex((entry) => entry.time === status.runningTime);
            const saved = await selection.select(this, index, true);
            if (saved && this.profilesPath === status.directory && this.downloadNotice === "downloaded")
                this.downloadNotice = "";
            return saved;
        },
        /** @param {number} index @param {(digest:string)=>boolean} [matchesDownload] */
        switchProfile(index, refreshOnly = false, matchesDownload = undefined) {
            return selection.switch(this, index, refreshOnly, matchesDownload);
        },
        /** @param {Profile} profile @param {import("./profile-download-controller").RefreshOptions} [options] */
        updateSubscription(profile, options) {
            return downloads.updateSubscription(this, profile, options);
        },
        /** @param {Profile} profile */
        editProfile(profile) {
            this.editProfileName = profile.time;
            this.editProfileType = 0;
        },
        /** @param {Profile} profile */
        editProfileRule(profile) {
            this.editProfileName = profile.time;
            this.editProfileType = 1;
        },
        /** @param {unknown} value */
        parseDomain(value) {
            return display.domain(value);
        },
        /** @param {Profile} profile */
        parseTime({ time }) {
            return display.age(time, this.profileModificationTimes || {}, this.now);
        },
        /** @param {import("./profile-download-controller").DownloadOptions} options */
        updateConfig(options) {
            return downloads.update(this, options);
        },
        /** @param {{upload?:number,download?:number,total?:number,expire?:number}} info */
        subInfoArr({ upload = 0, download = 0, total = 0, expire = 0 }) {
            if (upload >= 0 && download >= 0 && total > 0) {
                const values = [formatBytes(upload + download, 1, false), formatBytes(total, 1, false)];
                return expire ? [...values, moment(1000 * expire).format("YYYY-MM-DD")] : values;
            }
            return "";
        },
        /** @param {{upload?:number,download?:number,total?:number}} info */
        subInfoPercent({ upload = 0, download = 0, total = 0 }) {
            if (upload >= 0 && download >= 0 && total > 0) {
                const percent = ((upload + download) / total) * 100;
                return { "clip-path": `inset(0 ${percent <= 100 ? 100 - percent : 0}% 0 0)` };
            }
            return { "clip-path": "inset(0 100% 0 0)" };
        },
        async pasteURL() {
            this.inputFocus = false;
            try {
                this.subUrl = await electron.clipboard.readText();
            } finally {
                this.inputFocus = true;
            }
        },
        makeDiff(/** @type {Profile} */ profile) {
            return fileEditor.diff(this, profile);
        },
        async checkProxyChoices() {
            if (this.checkingChoices || !this.profileStatus?.unrestored?.length || this.profileSwitchBlocked) return;
            const monitor = monitorFor(this);
            this.checkingChoices = true;
            try {
                await this.homeOperations.recheckRunningProfile(() => !monitor.isDisposed());
            } finally {
                this.checkingChoices = false;
            }
        },
        refreshModificationTimes() {
            return monitorFor(this).refresh();
        },
        startProfileFileMonitoring() {
            return monitorFor(this).synchronize();
        }
    };

    /** @param {unknown} _to @param {unknown} _from @param {(callback:(vm:ProfilesView)=>void)=>void} next */
    function beforeRouteEnter(_to, _from, next) {
        next((vm) => {
            if (fileMonitors.get(vm)?.isDisposed()) fileMonitors.delete(vm);
            downloads.activate(vm);
            fileEditor.activate(vm);
            const monitor = monitorFor(vm);
            monitor.activate();
            // Changes before the first visit or between visits have no live watcher.
            return vm.homeOperations.recheckRunningProfile(() => !monitor.isDisposed());
        });
    }

    /** @this {ProfilesView} */
    function stopMonitoring() {
        fileEditor.retire(this);
        const monitor = fileMonitors.get(this);
        // A late import may ask this cached view to refresh after navigation.
        // Keep its retired owner until an explicit route entry renews it.
        if (monitor?.isDisposed()) return;
        monitor?.dispose();
    }

    /** @this {ProfilesView} */
    function beforeUnmount() {
        // KeepAlive route changes suspend file observation, but an accepted
        // subscription update belongs to the cached view until final teardown.
        downloads.retire(this);
        stopMonitoring.call(this);
    }

    /** @this {ProfilesView} @param {unknown} _to @param {unknown} _from @param {()=>void} next */
    function beforeRouteLeave(_to, _from, next) {
        // A completed editor save may be queued with the watch event when
        // navigation cancels the debounce. Only that explicit save can flush.
        const status = this.homeState?.profileActivation;
        const filename = status?.phase === "applying" ? status.pendingTime : status?.runningTime;
        if (filename && profileFiles?.claimEdit?.(this.profilesPath, filename, "leave"))
            void reapplyChangedProfile(this, filename);
        stopMonitoring.call(this);
        next();
    }

    /** @satisfies {ThisType<ProfilesView>} */
    const watch = {
        profileFilesDirectory() {
            this.startProfileFileMonitoring();
        }
    };
    return { data, computed, watch, methods, beforeRouteEnter, beforeRouteLeave, beforeUnmount };
}

module.exports = { MANUAL_STOP, createProfilesPageOptions };
