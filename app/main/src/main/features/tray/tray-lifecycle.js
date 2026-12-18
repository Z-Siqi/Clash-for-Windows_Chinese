// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/**
 * @typedef {{id?: string, icon?: unknown, submenu?: {items: NativeMenuItem[]}}} NativeMenuItem
 * @typedef {{items?: NativeMenuItem[], once?: (event: string, listener: () => void) => void}} NativeTrayMenu
 * @typedef {{setToolTip(text: string): void, setImage(image: object): void, on(event: string, listener: () => void): void,
 * popUpContextMenu(menu: NativeTrayMenu): void, setContextMenu(menu: unknown): void, destroy(): void}} NativeTray
 * @typedef {{resize(size: {width: number, height: number}): NativeTrayImage, setTemplateImage(value: boolean): void}} NativeTrayImage
 * @typedef {object} TrayLifecycleDependencies
 * @property {new (image: string | NativeTrayImage | undefined) => NativeTray} Tray
 * @property {{buildFromTemplate(template: unknown[]): NativeTrayMenu}} Menu
 * @property {{createFromPath(path: string): NativeTrayImage}} nativeImage
 * @property {Pick<typeof import("node:path"), "join">} path
 * @property {string} staticRoot
 * @property {NodeJS.Platform} [platform]
 * @property {() => Promise<unknown[]>} buildContextMenu
 * @property {() => void} showMainWindow
 * @property {(tray: NativeTray | null) => void} [onTrayChanged]
 */
class TrayLifecycle {
    #dependencies;
    /** @type {NativeTray | null} */
    #tray = null;
    /** @type {NativeTrayMenu | null} */
    #openMenu = null;
    #menuRequest = 0;
    /** @type {Map<string, NativeMenuItem>} */
    #proxyItems = new Map();

    /** @param {TrayLifecycleDependencies} dependencies */
    constructor({
        Tray,
        Menu,
        nativeImage,
        path,
        staticRoot,
        platform = process.platform,
        buildContextMenu,
        showMainWindow,
        onTrayChanged = () => {
            /* Headless callers need no native handle notifications. */
        }
    }) {
        this.#dependencies = {
            Tray,
            Menu,
            nativeImage,
            path,
            staticRoot,
            platform,
            buildContextMenu,
            showMainWindow,
            onTrayChanged
        };
    }

    create() {
        if (this.#tray) return this.#tray;
        const dependencies = this.#dependencies;
        const macIcon = dependencies.nativeImage
            .createFromPath(dependencies.path.join(dependencies.staticRoot, "imgs", "logo_64_eyes.png"))
            .resize({ width: 24, height: 24 });
        macIcon.setTemplateImage(true);
        /** @type {Partial<Record<NodeJS.Platform, string | NativeTrayImage>>} */
        const icons = {
            win32: dependencies.path.join(dependencies.staticRoot, "tray", "win", "tray_normal.ico"),
            darwin: macIcon,
            linux: dependencies.path.join(dependencies.staticRoot, "imgs", "logo_reverse_32.png")
        };
        const tray = (this.#tray = new dependencies.Tray(icons[dependencies.platform]));
        tray.setToolTip("Clash for Windows");
        tray.on("right-click", () => {
            this.#showContextMenu().catch(() => {
                /* Closing or offline tray keeps its last available menu. */
            });
        });
        tray.on("click", () => {
            if (dependencies.platform !== "darwin") dependencies.showMainWindow();
        });
        tray.on("mouse-down", dependencies.showMainWindow);
        dependencies.onTrayChanged(tray);
        return tray;
    }

    async #showContextMenu() {
        const request = ++this.#menuRequest;
        const template = await this.#dependencies.buildContextMenu();
        if (!this.#tray || request !== this.#menuRequest) return;
        const menu = this.#dependencies.Menu.buildFromTemplate(template);
        this.#openMenu = menu;
        this.#proxyItems.clear();
        this.#indexProxyItems(menu.items);
        menu.once?.("menu-will-close", () => {
            if (this.#openMenu === menu) {
                this.#openMenu = null;
                this.#proxyItems.clear();
            }
        });
        this.#tray.popUpContextMenu(menu);
    }

    /** @param {NativeMenuItem[]} [items] */
    #indexProxyItems(items = []) {
        for (const item of items) {
            if (item.id?.startsWith("tray-proxy-")) this.#proxyItems.set(item.id, item);
            if (item.submenu?.items) this.#indexProxyItems(item.submenu.items);
        }
    }

    destroy() {
        this.#menuRequest++;
        this.#openMenu = null;
        this.#proxyItems.clear();
        const tray = this.#tray;
        if (!tray) return;
        tray.destroy();
        this.#tray = null;
        this.#dependencies.onTrayChanged(null);
    }

    /** @param {unknown} operation */
    applyOperation(operation) {
        if (operation === "create") this.create();
        else if (operation === "destroy") this.destroy();
    }
    getTray() {
        return this.#tray;
    }
    getOpenMenu() {
        return this.#openMenu;
    }

    /** @param {{id: string, icon: unknown}[]} items */
    updateProxyIcons(items) {
        for (const { id, icon } of items) {
            const item = this.#proxyItems.get(id);
            if (item) item.icon = icon;
        }
    }
}

/** @param {TrayLifecycleDependencies & {ipcMain: {handle(channel: string, listener: (event: unknown, operation?: unknown) => void): void}}} dependencies */
function createTrayLifecycle(dependencies) {
    const lifecycle = new TrayLifecycle(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.TRAY_CREATE_DESTROY, (_event, operation = "create") =>
        lifecycle.applyOperation(operation)
    );
    return lifecycle;
}

module.exports = { TrayLifecycle, createTrayLifecycle };
