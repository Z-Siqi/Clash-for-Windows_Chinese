// @ts-check
"use strict";

class Platform {
    #target;
    /** @param {{platform:string,arch:string}} dependencies */
    constructor({ platform, arch }) {
        this.windowsX64 = Symbol();
        this.windowsArm64 = Symbol();
        this.macX64 = Symbol();
        this.macArm64 = Symbol();
        this.linuxX64 = Symbol();
        this.linuxArm64 = Symbol();
        this.unknown = Symbol();
        this.#target =
            /** @type {Record<string,Record<string,symbol>>} */ ({
                win32: { x64: this.windowsX64, arm64: this.windowsArm64 },
                darwin: { x64: this.macX64, arm64: this.macArm64 },
                linux: { x64: this.linuxX64, arm64: this.linuxArm64 }
            })[platform]?.[arch] || this.unknown;
    }
    current() {
        return this.#target;
    }
    assetTarget() {
        return this.#target;
    }
    isWindows() {
        return [this.windowsX64, this.windowsArm64].includes(this.#target);
    }
    isMacOS() {
        return [this.macX64, this.macArm64].includes(this.#target);
    }
    isLinux() {
        return [this.linuxX64, this.linuxArm64].includes(this.#target);
    }
}
/** @param {ConstructorParameters<typeof Platform>[0]} dependencies */
function createPlatform(dependencies) {
    const owner = new Platform(dependencies);
    // The injected API supports standalone callbacks as well as method calls.
    owner.current = owner.current.bind(owner);
    owner.assetTarget = owner.assetTarget.bind(owner);
    owner.isWindows = owner.isWindows.bind(owner);
    owner.isMacOS = owner.isMacOS.bind(owner);
    owner.isLinux = owner.isLinux.bind(owner);
    return owner;
}
module.exports = { Platform, createPlatform };
