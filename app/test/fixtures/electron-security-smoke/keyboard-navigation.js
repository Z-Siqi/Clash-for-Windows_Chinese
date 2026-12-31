"use strict";

// Exercise Chromium's actual Tab order and Mousetrap's keypress handling. Never
// read the user's search text or use a renderer bridge to manufacture focus.
async function verifyKeyboardNavigation(window) {
    const web = window.webContents;
    const read = (code) => web.executeJavaScript(code);
    const keys = await read(`(() => {
        const items = Array.from(document.querySelectorAll(".main-main-menu li.item"));
        return [/Connections|连接/i,/Logs|日志/i,/Settings|设置/i].map(pattern =>
            items.findIndex(item => pattern.test(item.innerText)) + 1);
    })()`);
    if (keys.some((key) => !key || key > 9)) throw Error("Keyboard navigation requires the dashboard routes");
    const press = (keyCode, modifiers = []) => {
        keyCode = String(keyCode);
        web.sendInputEvent({ type: "keyDown", keyCode, modifiers });
        if (/^[0-9]$/.test(keyCode)) web.sendInputEvent({ type: "char", keyCode, modifiers });
        web.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    };
    const expect = async (condition, step) => {
        const until = Date.now() + 3500;
        do {
            await new Promise((resolve) => setTimeout(resolve, 30));
            if (await read(condition)) return;
        } while (Date.now() < until);
        const state = await read(`({
            active: document.activeElement?.tagName,
            popup: Boolean(document.querySelector(".no-esc")),
            search: document.activeElement?.matches(".search-box")
        })`);
        throw Error("Dashboard keyboard check failed at " + step + " " + JSON.stringify(state));
    };
    const focused = (selector, step) => expect(`document.activeElement?.matches('${selector}')`, step);
    press(keys[0]);
    await focused(".right-side:has(.main-connection-view)", "number to Connections");
    press("Tab");
    await focused(".search-box", "Tab to Search");
    press(keys[1]);
    await expect(
        "document.activeElement.matches('.search-box') && document.activeElement.value.length === 1",
        "type a digit"
    );
    press("Down");
    await focused(".main-connection-view .no-esc", "open filters");
    press("Tab");
    await focused("[data-connection-field]:first-child", "Tab into filters");
    press("Down");
    await focused("[data-connection-field]:nth-child(2)", "arrow between filters");
    press("Escape");
    await focused(".search-box", "return from filters");
    press("Escape");
    await expect(
        "document.activeElement === document.body && document.querySelector('.search-box')?.value.length === 1",
        "release Search"
    );
    press(keys[1]);
    await focused(".right-side:has(.main-log-view)", "number after Escape");
    press("Down");
    await focused(".main-log-view input", "arrow into Logs");
    press("Escape");
    await expect("document.activeElement === document.body", "release Logs");
    press(keys[2]);
    await focused(".right-side:has(.main-setting-view)", "return to Settings");
    press("Tab", ["shift"]);
    await focused(".main-main-menu li.item", "back to the sidebar");
    press("F10", ["shift"]);
    await focused(".main-menu-view-plugin.no-esc", "open keyboard menu");
    press("Down");
    await focused(".main-menu-view-plugin [role=menuitem]", "arrow to first action");
    press("Escape");
    await focused(".main-main-menu li.item", "restore sidebar focus");
    return true;
}

module.exports = { verifyKeyboardNavigation };
