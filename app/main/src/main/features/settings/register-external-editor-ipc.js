// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { createSettingsRepository } = require("../../../shared/features/settings/settings-repository");
const { BoundedTextBuffer } = require("../../core/storage/read-bounded-text");
const { matchesFileIdentity } = require("../../../shared/core/storage/atomic-file");
const { sleep } = require("../../../shared/core/time/delay");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {{mainFrame:unknown,once:(event:"destroyed",callback:()=>void)=>unknown,on:(event:string,callback:(...args:unknown[])=>void)=>unknown}} EditorSender */
/** @typedef {{home:string,language:keyof typeof EXTENSIONS,content:string}} EditorRequest */
/** @typedef {{executable:string,args:string[],env:NodeJS.ProcessEnv}} EditorLaunch */
/**
 * @typedef {import('../../../shared/features/settings/load-settings').SettingsFileDependencies & {app:{getPath:(name:"home"|"exe"|"temp")=>string,
 * once:(event:"will-quit",callback:()=>void)=>unknown},childProcess:Pick<typeof import("node:child_process"),
 * "spawn">,getMainWindow:()=>{webContents:EditorSender}|null|undefined,platform?:NodeJS.Platform,
 * environment?:NodeJS.ProcessEnv}} ExternalEditorDependencies
 */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),platform:NodeJS.Platform,environment:NodeJS.ProcessEnv}} EditorLaunchDependencies */
const EXTENSIONS = Object.freeze({ yaml: "yml", javascript: "js", json: "json", plaintext: "txt" });

/** A shell-free command value preserves quoted arguments without interpretation. */
class EditorCommand {
    /** @type {readonly string[]} */
    #tokens;
    /** @param {unknown} source */
    constructor(source) {
        if (typeof source !== "string" || !source.trim() || source.length > 4096 || /[\r\n\0]/.test(source))
            throw new Error("Invalid external editor command");
        const args = [];
        let quote = "";
        let token = "";
        let started = false;
        for (let index = 0; index < source.length; index++) {
            const character = source[index];
            if (quote) {
                if (character === quote) quote = "";
                else if (character === "\\" && source[index + 1] === quote) token += source[++index];
                else token += character;
            } else if (character === '"' || character === "'") {
                quote = character;
                started = true;
            } else if (/\s/.test(character)) {
                if (started) {
                    args.push(token);
                    token = "";
                    started = false;
                }
            } else {
                token += character;
                started = true;
            }
        }
        if (quote) throw new Error("Unclosed external editor quote");
        if (started) args.push(token);
        if (!args[0]) throw new Error("External editor executable is missing");
        this.#tokens = Object.freeze(args);
    }
    tokens() {
        return [...this.#tokens];
    }
}

/** Resolves the persisted editor, including the installed Windows VS Code CLI. */
class EditorLaunchPolicy {
    /** @param {EditorLaunchDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {unknown} source @returns {Promise<EditorLaunch>} */
    async resolve(source) {
        const { fs, path, platform, environment } = this.dependencies;
        const args = new EditorCommand(source).tokens();
        const name = path.basename(args[0]).toLowerCase();
        if (platform === "win32" && ["code", "code.cmd"].includes(name)) {
            const directories = path.isAbsolute(args[0])
                ? [path.dirname(args[0])]
                : (environment.PATH || environment.Path || "").split(path.delimiter);
            for (const directory of directories) {
                if (!directory) continue;
                const root = path.resolve(directory, ".."),
                    executable = path.join(root, "Code.exe"),
                    cli = path.join(root, "resources", "app", "out", "cli.js");
                try {
                    await Promise.all(
                        [path.join(directory, "code.cmd"), executable, cli].map((file) => fs.promises.access(file))
                    );
                    return {
                        executable,
                        args: [cli, ...args.slice(1)],
                        env: { ...environment, ELECTRON_RUN_AS_NODE: "1" }
                    };
                } catch (_error) {
                    /* Continue searching PATH without invoking a command shell. */
                }
            }
        }
        return { executable: args[0], args: args.slice(1), env: environment };
    }
}

/** Owns the fixed application-home and private editor-output containment policy. */
class EditorDirectoryPolicy {
    /** @param {Pick<ExternalEditorDependencies,"fs"|"path"|"app"> & {platform:NodeJS.Platform}} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        const { app, path } = dependencies;
        this.homes = [
            path.resolve(app.getPath("home"), ".config", "clash"),
            path.resolve(app.getPath("exe"), "..", "data")
        ];
    }
    /** @param {string} value */
    normalize(value) {
        return this.dependencies.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {string} home */
    allows(home) {
        return this.homes.some(
            (value) => this.normalize(value) === this.normalize(this.dependencies.path.resolve(home))
        );
    }
    /** @param {string} requested */
    async home(requested) {
        const { fs, path } = this.dependencies;
        const home = await fs.promises.realpath(requested),
            file = path.join(home, "cfw-settings.yaml");
        try {
            const settings = await fs.promises.realpath(file);
            if (this.normalize(path.dirname(settings)) !== this.normalize(home))
                throw Error("Redirected editor settings");
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return home;
    }
    /** @param {string} target @param {string} directory */
    async output(target, directory) {
        const { fs, path } = this.dependencies;
        const [file, folder] = await Promise.all([fs.promises.realpath(target), fs.promises.realpath(directory)]);
        if (this.normalize(path.dirname(file)) !== this.normalize(folder)) throw Error("Redirected editor output");
    }
}

/** @typedef {Pick<import("node:fs").BigIntStats, "dev" | "ino">} EditorFileIdentity */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),temporaryRoot:string,directories:EditorDirectoryPolicy}} EditorDocumentDependencies */

// A directory may contain files the editor or another process created. Only
// remove the verified draft and the original, empty directory.
class EditorDocument {
    #dependencies;
    /** @type {string|undefined} */
    #directory;
    /** @type {EditorFileIdentity|undefined} */
    #directoryIdentity;
    /** @type {string|undefined} */
    #target;
    /** @type {EditorFileIdentity|undefined} */
    #fileIdentity;
    /** @param {EditorDocumentDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {EditorFileIdentity} first @param {EditorFileIdentity} second */
    #sameIdentity(first, second) {
        return (
            first.ino === second.ino &&
            (first.dev === second.dev || (process.platform === "win32" && (first.dev === 0n || second.dev === 0n)))
        );
    }
    async #ownsDirectory() {
        if (!this.#directory || !this.#directoryIdentity) return false;
        try {
            const stat = await this.#dependencies.fs.promises.lstat(this.#directory, { bigint: true });
            return stat.isDirectory() && !stat.isSymbolicLink() && this.#sameIdentity(stat, this.#directoryIdentity);
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
            throw error;
        }
    }
    /** @param {string} extension @param {string} content @param {()=>void} assertOpen */
    async create(extension, content, assertOpen) {
        const { fs, path, temporaryRoot } = this.#dependencies;
        assertOpen();
        this.#directory = await fs.promises.mkdtemp(path.join(temporaryRoot, "cfw-external-editor-"));
        const directory = await fs.promises.lstat(this.#directory, { bigint: true });
        if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error("Invalid editor directory");
        this.#directoryIdentity = directory;
        assertOpen();
        this.#target = path.join(this.#directory, `close-to-save.${extension}`);
        if (!(await this.#ownsDirectory())) throw Error("Editor directory changed");
        assertOpen();
        const handle = await fs.promises.open(this.#target, "wx", 0o600);
        try {
            this.#fileIdentity = await handle.stat({ bigint: true });
            if (!(await this.#ownsDirectory())) throw Error("Editor directory changed");
            assertOpen();
            await handle.writeFile(content, { encoding: "utf8" });
        } finally {
            await handle.close();
        }
        assertOpen();
        if (!(await matchesFileIdentity(fs, this.#target, this.#fileIdentity))) throw Error("Editor draft changed");
        return this.#target;
    }
    /** @param {()=>void} assertOpen */
    async read(assertOpen) {
        const { fs, directories } = this.#dependencies;
        const directory = this.#directory,
            target = this.#target;
        if (!directory || !target || !(await this.#ownsDirectory())) throw Error("Editor directory changed");
        await directories.output(target, directory);
        assertOpen();
        const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        /** @type {EditorFileIdentity|undefined} */
        let accepted;
        let result;
        try {
            const before = await handle.stat({ bigint: true });
            if (
                !before.isFile() ||
                before.nlink !== 1n ||
                before.size > 33554432n ||
                !(await matchesFileIdentity(fs, target, before)) ||
                !(await this.#ownsDirectory())
            )
                throw Error("Invalid editor output");
            const content = new BoundedTextBuffer(33554432);
            for (;;) {
                const chunk = Buffer.alloc(content.remaining);
                const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
                if (!bytesRead) break;
                content.append(chunk, bytesRead);
            }
            const after = await handle.stat({ bigint: true });
            if (
                !after.isFile() ||
                after.nlink !== 1n ||
                !this.#sameIdentity(before, after) ||
                !(await matchesFileIdentity(fs, target, after)) ||
                !(await this.#ownsDirectory())
            )
                throw Error("Editor output changed");
            accepted = after;
            result = content.toString();
        } finally {
            await handle.close();
        }
        if (!accepted || !(await this.#ownsDirectory()) || !(await matchesFileIdentity(fs, target, accepted)))
            throw Error("Editor output changed");
        assertOpen();
        // Editors may save by renaming a new file over the original draft.
        // Adopt it only after the same open file and path were verified.
        this.#fileIdentity = accepted;
        return result;
    }
    async cleanup() {
        const { fs } = this.#dependencies;
        const directory = this.#directory,
            target = this.#target,
            identity = this.#fileIdentity;
        if (!directory || !this.#directoryIdentity) return;
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                if (!(await this.#ownsDirectory())) return;
                if (target && identity && (await matchesFileIdentity(fs, target, identity))) {
                    const stat = await fs.promises.lstat(target, { bigint: true });
                    if (stat.nlink === 1n && this.#sameIdentity(stat, identity)) await fs.promises.unlink(target);
                }
                if (await this.#ownsDirectory()) await fs.promises.rmdir(directory);
                return;
            } catch (error) {
                const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
                if (code === "ENOENT") continue;
                if (code === "ENOTEMPTY" || code === "EEXIST") return;
                if (!["EBUSY", "EPERM", "EACCES"].includes(String(code)) || attempt === 3) return;
                await sleep(30);
            }
        }
    }
}

/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),temporaryRoot:string,spawn:typeof import("node:child_process").spawn,settings:ReturnType<typeof createSettingsRepository>,directories:EditorDirectoryPolicy,launch:EditorLaunchPolicy}} EditorSessionDependencies */

/** Owns preparation, one child and cleanup even when its caller cancels early. */
class ExternalEditorSession {
    #dependencies;
    #request;
    #cancelled = false;
    /** @type {Promise<string>|undefined} */
    #result = undefined;
    #document;
    /** @type {import("node:child_process").ChildProcess|undefined} */
    #child = undefined;
    /** @type {((success:boolean)=>void)|undefined} */
    #completeChild = undefined;
    /** @type {()=>void} */
    #cancelSignal;
    /** @type {Promise<void>} */
    #cancelledPromise;
    /** @param {EditorSessionDependencies} dependencies @param {EditorRequest} request */
    constructor(dependencies, request) {
        this.#dependencies = dependencies;
        this.#request = request;
        this.#document = new EditorDocument(dependencies);
        this.#cancelSignal = () => {
            /* Assigned synchronously by the Promise constructor. */
        };
        this.#cancelledPromise = new Promise((resolve) => {
            this.#cancelSignal = resolve;
        });
    }
    start() {
        // The preparation retains this owner until cleanup, even when cancellation
        // settles the renderer immediately during a pending filesystem operation.
        return (this.#result ||= Promise.race([
            this.#run(),
            this.#cancelledPromise.then(() => {
                throw Error("External editor failed or was cancelled");
            })
        ]));
    }
    #assertOpen() {
        if (this.#cancelled) throw Error("Editor cancelled");
    }
    /** @param {boolean} success */
    #finishChild(success) {
        const complete = this.#completeChild;
        this.#completeChild = undefined;
        complete?.(success);
    }
    #stopChild() {
        const child = this.#child;
        this.#child = undefined;
        try {
            child?.kill();
        } catch (_error) {
            /* Cancellation can race the owned child's completed exit. */
        }
    }
    cancel() {
        if (this.#cancelled) return;
        this.#cancelled = true;
        this.#cancelSignal();
        this.#finishChild(false);
        this.#stopChild();
    }
    /** @param {EditorLaunch} launch @param {string} target */
    #waitForChild(launch, target) {
        return new Promise(
            /** @param {(success:boolean)=>void} resolve */ (resolve) => {
                this.#completeChild = resolve;
                try {
                    this.#child = this.#dependencies.spawn(launch.executable, [...launch.args, target], {
                        shell: false,
                        windowsHide: true,
                        stdio: "ignore",
                        env: launch.env
                    });
                    this.#child.once("error", () => this.#finishChild(false));
                    this.#child.once("exit", (code) => this.#finishChild(code === 0));
                    if (this.#cancelled) {
                        this.#stopChild();
                        this.#finishChild(false);
                    }
                } catch (_error) {
                    this.#finishChild(false);
                }
            }
        );
    }
    async #run() {
        const { settings, directories, launch } = this.#dependencies;
        try {
            this.#assertOpen();
            const home = await directories.home(this.#request.home);
            this.#assertOpen();
            /** @type {Record<string,unknown>} */
            const preferences = await settings.loadAsync(home);
            this.#assertOpen();
            const editor = Number(preferences.editor);
            if (![1, 2].includes(editor)) throw Error("External editor is not enabled");
            const command = editor === 1 ? "code --wait" : preferences.editorCustomCommand || "subl --wait";
            const commandLine = await launch.resolve(command);
            this.#assertOpen();
            const target = await this.#document.create(EXTENSIONS[this.#request.language], this.#request.content, () =>
                this.#assertOpen()
            );
            this.#assertOpen();
            if (!(await this.#waitForChild(commandLine, target))) throw Error("Editor failed");
            this.#assertOpen();
            const result = await this.#document.read(() => this.#assertOpen());
            this.#assertOpen();
            return result;
        } catch (_error) {
            throw Error("External editor failed or was cancelled");
        } finally {
            this.#stopChild();
            await this.#document.cleanup();
        }
    }
}

/** Owns current jobs per dashboard and fences older preparation/cleanup results. */
class ExternalEditorService {
    #dependencies;
    #sessionDependencies;
    #closed = false;
    #directories;
    /** @type {Map<EditorSender,ExternalEditorSession>} */
    #jobs = new Map();
    /** @type {WeakSet<EditorSender>} */
    #senders = new WeakSet();
    /** @param {ExternalEditorDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        const { fs, path, app, childProcess, platform = process.platform, environment = process.env } = dependencies;
        this.#directories = new EditorDirectoryPolicy({ fs, path, app, platform });
        this.#sessionDependencies = {
            fs,
            path,
            temporaryRoot: app.getPath("temp"),
            spawn: childProcess.spawn.bind(childProcess),
            settings: createSettingsRepository(dependencies),
            directories: this.#directories,
            launch: new EditorLaunchPolicy({ fs, path, platform, environment })
        };
    }
    /** @param {EditorSender} sender */
    cancel(sender) {
        this.#jobs.get(sender)?.cancel();
    }
    close() {
        this.#closed = true;
        for (const job of this.#jobs.values()) job.cancel();
    }
    /** @param {MainIpcEvent} event @param {unknown} action @param {unknown} request */
    execute(event, action, request = {}) {
        const window = this.#dependencies.getMainWindow();
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
            throw Error("Invalid external editor sender");
        const sender = window.webContents;
        if (action === "cancel") {
            this.cancel(sender);
            return;
        }
        if (this.#closed) throw Error("External editor is unavailable");
        if (
            action !== "edit" ||
            !request ||
            typeof request !== "object" ||
            !("home" in request) ||
            typeof request.home !== "string" ||
            !this.#directories.allows(request.home)
        )
            throw Error("Unsupported external editor request");
        if (
            !("language" in request) ||
            typeof request.language !== "string" ||
            !Object.hasOwn(EXTENSIONS, request.language) ||
            !("content" in request) ||
            typeof request.content !== "string" ||
            request.content.length > 33554432
        )
            throw Error("Invalid external editor content");
        this.cancel(sender);
        const job = new ExternalEditorSession(this.#sessionDependencies, {
            home: request.home,
            language: /** @type {keyof typeof EXTENSIONS} */ (request.language),
            content: request.content
        });
        this.#jobs.set(sender, job);
        if (!this.#senders.has(sender)) {
            this.#senders.add(sender);
            new DashboardDocumentLifetime(sender, () => this.cancel(sender));
        }
        return job.start().finally(() => {
            if (this.#jobs.get(sender) === job) this.#jobs.delete(sender);
        });
    }
}

/** @param {unknown} source */
function splitEditorCommand(source) {
    return new EditorCommand(source).tokens();
}
/** @param {EditorLaunchDependencies & {command:unknown}} dependencies */
function resolveEditorLaunch(dependencies) {
    return new EditorLaunchPolicy(dependencies).resolve(dependencies.command);
}
/** @param {ExternalEditorDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,"handle">}} dependencies */
function registerExternalEditorIpc(dependencies) {
    const service = new ExternalEditorService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.EXTERNAL_EDITOR, (event, action, request) =>
        service.execute(event, action, request)
    );
    registerQuitCleanup(dependencies.app, () => service.close());
    return service;
}
module.exports = {
    EditorCommand,
    EditorLaunchPolicy,
    EditorDirectoryPolicy,
    EditorDocument,
    ExternalEditorSession,
    ExternalEditorService,
    registerExternalEditorIpc,
    resolveEditorLaunch,
    splitEditorCommand
};
