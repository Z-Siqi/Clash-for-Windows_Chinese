// @ts-check
"use strict";

/**
 * @typedef {{isEmpty?: () => boolean}} TrayIconValue
 * @typedef {{setImage(image: TrayIconValue): void}} TrayIconSink
 * @typedef {object} TrayIconDependencies
 * @property {{createFromPath(path: string): TrayIconValue}} nativeImage
 * @property {NodeJS.Platform} [platform]
 * @property {typeof setTimeout} [setTimeoutFn]
 * @property {typeof clearTimeout} [clearTimeoutFn]
 * @property {number} [settleDelayMs]
 */
class TrayIconController {
    #dependencies;
    /** @type {TrayIconSink | null} */
    #tray = null;
    #latestPath = "";
    /** @type {ReturnType<typeof setTimeout> | null} */
    #settleTimer = null;

    /** @param {TrayIconDependencies} dependencies */
    constructor({
        nativeImage,
        platform = process.platform,
        setTimeoutFn = setTimeout,
        clearTimeoutFn = clearTimeout,
        settleDelayMs = 250
    }) {
        this.#dependencies = { nativeImage, platform, setTimeoutFn, clearTimeoutFn, settleDelayMs };
    }

    /** @param {string} imagePath */
    #loadImage(imagePath) {
        const image = this.#dependencies.nativeImage.createFromPath(imagePath);
        if (image?.isEmpty?.()) throw new Error(`Tray image could not be loaded: ${imagePath}`);
        return image;
    }

    #apply() {
        if (this.#dependencies.platform === "darwin" || !this.#tray || !this.#latestPath) return false;
        this.#tray.setImage(this.#loadImage(this.#latestPath));
        return true;
    }

    #scheduleSettledApply() {
        // Explorer may retain an old bitmap briefly. Reopen the latest asset
        // rather than reusing a cached NativeImage from an earlier state.
        if (this.#settleTimer !== null) this.#dependencies.clearTimeoutFn(this.#settleTimer);
        this.#settleTimer = this.#dependencies.setTimeoutFn(() => {
            this.#settleTimer = null;
            try {
                this.#apply();
            } catch (_error) {
                /* The tray can disappear during this delayed repaint. */
            }
        }, this.#dependencies.settleDelayMs);
        this.#settleTimer?.unref?.();
    }

    /** @param {unknown} imagePath */
    update(imagePath) {
        if (typeof imagePath !== "string" || !imagePath) return false;
        this.#latestPath = imagePath;
        try {
            const applied = this.#apply();
            if (applied) this.#scheduleSettledApply();
            return applied;
        } catch (_error) {
            this.#scheduleSettledApply();
            return false;
        }
    }

    /** @param {TrayIconSink | null} tray */
    setTray(tray) {
        this.#tray = tray || null;
        if (!this.#tray) return;
        try {
            if (this.#apply()) this.#scheduleSettledApply();
        } catch (_error) {
            this.#scheduleSettledApply();
        }
    }

    getLatestPath() {
        return this.#latestPath;
    }

    dispose() {
        if (this.#settleTimer !== null) this.#dependencies.clearTimeoutFn(this.#settleTimer);
        this.#settleTimer = null;
        this.#tray = null;
    }
}

/** @param {TrayIconDependencies} dependencies */
function createTrayIconController(dependencies) {
    return new TrayIconController(dependencies);
}

module.exports = { TrayIconController, createTrayIconController };
