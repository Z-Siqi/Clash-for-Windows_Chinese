// @ts-check
"use strict";
const { DashboardDocumentLifetime } = require("./dashboard-document-lifetime");
const { applicationConsole } = require("./application-console");
/**
 * @typedef {{fs:Pick<typeof import('node:fs'),'promises'>,path:typeof import('node:path'),
 * crypto:Pick<typeof import('node:crypto'),'createHash'>,pathToFileURL:typeof import('node:url').pathToFileURL,
 * generatedRoot:string,staticRoot:string,platform?:string,arch?:string,cwd?:string,
 * systemLanguage?:string}} RendererAssetDependencies
 */
/** @typedef {import('./dashboard-document-lifetime').DocumentOwner & {on:(name:string,listener:(...args:unknown[])=>void)=>unknown,mainFrame?:unknown,isDestroyed?:()=>boolean,executeJavaScriptInIsolatedWorld:(world:number,scripts:{code:string}[])=>Promise<unknown>}} RendererOwner */
/** @typedef {RendererAssetDependencies & {window:{webContents:RendererOwner},logger?:{error:(message:string)=>void},
 * isolationTimeoutMs?:number,onIsolationFailure:(current:()=>boolean)=>unknown}} SandboxedRendererDependencies */

/** Reads one fixed build snapshot and checks every renderer manifest digest. */
class SandboxedRendererAssets {
    /** @param {RendererAssetDependencies} dependencies */
    constructor(dependencies) {
        if (!dependencies.generatedRoot) throw Error("Missing generated renderer root");
        this.dependencies = dependencies;
        this.directory = dependencies.path.join(dependencies.generatedRoot, "renderer");
    }
    /** @param {string} source @param {unknown} expected */
    #verify(source, expected) {
        if (this.dependencies.crypto.createHash("sha256").update(source).digest("hex") !== expected)
            throw Error("Renderer asset integrity check failed");
    }
    async load() {
        const { fs, path, generatedRoot } = this.dependencies;
        const worker = path.join(this.directory, "connections-worker.js");
        const [renderer, manifestSource, connections, styles, html, monaco] = await Promise.all([
            fs.promises.readFile(path.join(this.directory, "renderer.js"), "utf8"),
            fs.promises.readFile(path.join(this.directory, "manifest.json"), "utf8"),
            fs.promises.readFile(worker, "utf8"),
            fs.promises.readFile(path.join(this.directory, "styles.css"), "utf8"),
            fs.promises.readFile(path.join(this.directory, "index.html"), "utf8"),
            fs.promises.readFile(path.join(generatedRoot, "monaco", "monaco.js"), "utf8")
        ]);
        /** @type {unknown} */ const parsed = JSON.parse(manifestSource);
        if (!parsed || typeof parsed !== "object") throw Error("Invalid renderer asset manifest");
        const manifest = /** @type {Record<string,unknown>} */ (parsed);
        this.#verify(renderer, manifest.sha256);
        this.#verify(connections, manifest.connectionsWorkerSha256);
        this.#verify(styles, manifest.stylesSha256);
        this.#verify(html, manifest.htmlSha256);
        return this.#bootstrap(worker) + "\n" + monaco + "\n" + renderer;
    }
    /** @param {string} worker */
    #bootstrap(worker) {
        const {
            path,
            pathToFileURL,
            generatedRoot,
            staticRoot,
            platform,
            arch,
            cwd,
            systemLanguage = "en"
        } = this.dependencies;
        const metadata = {
            platform,
            arch,
            cwd,
            systemLanguage,
            staticRoot: path.resolve(staticRoot),
            connectionsWorker: pathToFileURL(worker).href,
            monacoBase: pathToFileURL(path.join(generatedRoot, "monaco") + path.sep).href,
            rendererBase: pathToFileURL(this.directory + path.sep).href
        };
        return `(() => {
            const metadata = ${JSON.stringify(metadata)};
            const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: false, writable: false });
            define('__CFW_BOOTSTRAP__', metadata);
            define('__static', metadata.staticRoot);
            define('__CFW_MONACO_ASSET_BASE__', metadata.monacoBase);
            define('__CFW_RENDERER_ASSET_BASE__', metadata.rendererBase);
            if (!globalThis.customElements) {
                const definitions = new Map();
                define('customElements', { define(name, constructor) { definitions.set(name, constructor); }, get(name) { return definitions.get(name); } });
            }
        })();`;
    }
}

/** Fences asynchronous asset reads to the document that emitted dom-ready. */
class SandboxedRendererLoader {
    #assets;
    #dependencies;
    #document;
    #attempt = 0;
    #closed = false;
    /** @type {unknown} */
    #verifiedFrame;
    /** @type {(()=>void)|undefined} */
    #cancelVerification;
    /** @param {SandboxedRendererDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#assets = new SandboxedRendererAssets(dependencies);
        const owner = dependencies.window.webContents;
        this.#document = new DashboardDocumentLifetime(owner, () => this.#retire());
        owner.on("destroyed", this.close);
        owner.on("dom-ready", this.load);
    }
    #retire() {
        this.#attempt++;
        this.#verifiedFrame = undefined;
        this.#cancelVerification?.();
    }
    /** @param {RendererOwner} owner */
    authorizes(owner) {
        return (
            owner === this.#dependencies.window.webContents &&
            !this.#closed &&
            !!this.#verifiedFrame &&
            !owner.isDestroyed?.() &&
            owner.mainFrame === this.#verifiedFrame
        );
    }
    /** @param {RendererOwner} owner @param {number} attempt */
    async #verify(owner, attempt) {
        // Stamp only the checked private context. Electron can replace a document
        // between dispatch and execution of the later bundle on the same window.
        const code = `(async () => {
            const host = globalThis.__CFW_HOST__;
            if (host?.rendererSandboxed !== true || await host.verified !== true || !host.electron?.ipcRenderer) return false;
            Object.defineProperty(globalThis, '__CFW_DOCUMENT__', { value: ${attempt} });
            return true;
        })()`;
        /** @type {ReturnType<typeof setTimeout>|undefined} */
        let timer;
        const deadline = new Promise((resolve) => {
            this.#cancelVerification = () => resolve(false);
            timer = setTimeout(this.#cancelVerification, this.#dependencies.isolationTimeoutMs ?? 10000);
        });
        try {
            return (await Promise.race([owner.executeJavaScriptInIsolatedWorld(999, [{ code }]), deadline])) === true;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            if (attempt === this.#attempt) this.#cancelVerification = undefined;
        }
    }
    load = async () => {
        if (this.#closed) return;
        this.#retire();
        const attempt = this.#attempt,
            generation = this.#document.generation;
        const owner = this.#dependencies.window.webContents,
            frame = owner.mainFrame;
        const current = () =>
            !this.#closed &&
            attempt === this.#attempt &&
            generation === this.#document.generation &&
            !owner.isDestroyed?.() &&
            owner.mainFrame === frame;
        const verified = frame && (await this.#verify(owner, attempt));
        if (!current()) return;
        const logger = this.#dependencies.logger || applicationConsole;
        if (!verified) {
            logger.error("CFW_DASHBOARD_ISOLATION_UNVERIFIED");
            await this.#dependencies.onIsolationFailure(current);
            return;
        }
        try {
            const assets = await this.#assets.load();
            if (!current()) return;
            const code =
                `if (globalThis.__CFW_DOCUMENT__ !== ${attempt} || !globalThis.__CFW_HOST__?.electron) throw Error('Dashboard document retired');\n` +
                assets;
            // Fixed local assets execute only in the preload's private world.
            // Renderer messages cannot submit source code or choose script paths.
            this.#verifiedFrame = frame;
            await owner.executeJavaScriptInIsolatedWorld(999, [{ code }]);
        } catch (_failure) {
            if (!current()) return;
            this.#verifiedFrame = undefined;
            logger.error("CFW_RENDERER_ASSETS_UNAVAILABLE");
        }
    };
    close = () => {
        if (this.#closed) return;
        this.#closed = true;
        this.#retire();
        this.#document.dispose();
        const owner = this.#dependencies.window.webContents;
        owner.removeListener?.("dom-ready", this.load);
        owner.removeListener?.("destroyed", this.close);
    };
}
module.exports = { SandboxedRendererAssets, SandboxedRendererLoader };
