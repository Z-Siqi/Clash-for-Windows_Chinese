// @ts-check
"use strict";
/** @typedef {{preventDefault:()=>void}} CoreQuitEvent */
/** @typedef {((name:'before-quit',listener:(event:CoreQuitEvent)=>unknown)=>unknown) & ((name:'will-quit',listener:(event:CoreQuitEvent)=>unknown)=>unknown)} QuitListener */
/** @typedef {{app:{isQuiting?:boolean,on:QuitListener,quit:()=>unknown},lifecycle:{shutdown:(options:{preserveService:boolean})=>Promise<unknown>},logger:{error:(message:string)=>unknown,flush?:()=>Promise<void>},flushWindowBounds?:()=>Promise<void>}} CoreShutdownDependencies */

/** Owns one shutdown attempt and the single native quit that resumes after it. */
class CoreShutdownCoordinator {
    #dependencies;
    #preserveService = false;
    #settled = false;
    #resumingQuit = false;
    #installed = false;
    /** @type {Promise<unknown>|undefined} */
    #stopping;
    /** @param {CoreShutdownDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    stopCore = () => {
        if (!this.#stopping) {
            const shutdown = async () =>
                this.#dependencies.lifecycle.shutdown({ preserveService: this.#preserveService });
            this.#stopping = shutdown()
                .catch((error) => {
                    this.#dependencies.logger.error("Core cleanup failed during application shutdown");
                    throw error;
                })
                .finally(async () => {
                    const { logger, flushWindowBounds } = this.#dependencies;
                    // Join core shutdown first so its final log messages are included.
                    let timer;
                    try {
                        await Promise.race([
                            Promise.allSettled([
                                Promise.resolve().then(() => logger.flush?.()),
                                Promise.resolve().then(() => flushWindowBounds?.())
                            ]),
                            new Promise((resolve) => {
                                timer = setTimeout(resolve, 3000);
                            })
                        ]);
                    } finally {
                        clearTimeout(timer);
                    }
                    this.#settled = true;
                });
        }
        // Explicit renderer exits receive failure instead of claiming cleanup succeeded.
        return this.#stopping;
    };
    preserveServiceOnQuit = () => {
        if (!this.#stopping) this.#preserveService = true;
    };
    /** @param {CoreQuitEvent} event */
    beforeQuit = (event) => {
        const { app } = this.#dependencies;
        if (!app.isQuiting || this.#settled) return;
        event.preventDefault();
        this.#resumeQuit();
    };
    /** Native quits can reach will-quit without setting the application flag.
     * @param {CoreQuitEvent} event */
    willQuit = (event) => {
        if (this.#settled || !event?.preventDefault) return;
        this.#dependencies.app.isQuiting = true;
        event.preventDefault();
        this.#resumeQuit();
    };
    #resumeQuit() {
        const { app } = this.#dependencies;
        if (this.#resumingQuit) return;
        this.#resumingQuit = true;
        // Join an existing explicit cleanup too; it may have begun before app.quit.
        void this.stopCore()
            .catch(() => undefined)
            .then(() => app.quit());
    }
    install() {
        if (!this.#installed) {
            this.#installed = true;
            this.#dependencies.app.on("before-quit", this.beforeQuit);
            this.#dependencies.app.on("will-quit", this.willQuit);
        }
        return this;
    }
}
/** @param {CoreShutdownDependencies} dependencies */
function registerCoreShutdown(dependencies) {
    return new CoreShutdownCoordinator(dependencies).install();
}
module.exports = { registerCoreShutdown, CoreShutdownCoordinator };
