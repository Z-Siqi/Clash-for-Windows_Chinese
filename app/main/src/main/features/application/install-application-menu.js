// @ts-check
"use strict";

/** @param {{Menu:typeof import("electron").Menu,app:Pick<import("electron").App,"name">,shell:Pick<import("electron").Shell,"openExternal">,requestQuit:()=>unknown}} dependencies */
function installApplicationMenu({ Menu, app, shell, requestQuit }) {
    /** @type {import("electron").MenuItemConstructorOptions[]} */
    const template = [
        {
            label: app.name,
            submenu: [
                { role: "about" },
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                {
                    label: "Close",
                    accelerator: "Command+W",
                    click() {
                        /* Command+W is deliberately inert; Command+Q uses the owned quit workflow. */
                    }
                },
                { type: "separator" },
                { label: "退出 Clash for Windows", accelerator: "Command+Q", click: requestQuit }
            ]
        },
        { role: "editMenu" },
        {
            label: "View",
            submenu: [
                { role: "reload" },
                { role: "forceReload" },
                { role: "toggleDevTools" },
                { type: "separator" },
                { role: "resetZoom" },
                { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
                { role: "zoomOut" },
                { type: "separator" },
                { role: "togglefullscreen" }
            ]
        },
        { role: "windowMenu" },
        {
            role: "help",
            submenu: [
                {
                    label: "Github",
                    click: () => shell.openExternal("https://github.com/Fndroid/clash_for_windows_pkg")
                },
                {
                    label: "Document",
                    click: () => shell.openExternal("https://docs.cfw.lbyczf.com/")
                }
            ]
        }
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
    return menu;
}

module.exports = { installApplicationMenu };
