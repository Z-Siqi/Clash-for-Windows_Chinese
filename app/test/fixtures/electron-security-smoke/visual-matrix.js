"use strict";

async function captureVisualMatrix(window, evidence) {
    const evaluate = async (code) => {
        const value = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
            {
                code: `(async () => { try { return await (${code}); } catch(error) { return { matrixError: error.message }; } })()`
            }
        ]);
        if (value?.matrixError) throw Error(`Visual matrix: ${value.matrixError}; operation: ${code.slice(0, 120)}`);
        return value;
    };
    const wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration));
    const checks = [];
    async function navigate(path, selector) {
        await evaluate(
            `globalThis.__CFW_PROBE__.root().$router.push(${JSON.stringify(`/home/${path}`)}).then(() => true)`
        );
        await wait(350);
        if (!(await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)))
            throw Error(`Matrix route missing: ${path}`);
    }
    for (const language of [1, 0])
        for (const theme of [0, 1]) {
            const prefix = `${language === 0 ? "zh" : "en"}-${theme === 0 ? "light" : "dark"}`;
            await navigate("setting", ".main-setting-view");
            const visible = await evaluate(`(async () => {
            const probe = globalThis.__CFW_PROBE__, root = probe.root();
            const settings = probe.components().find(vm => probe.scope(vm) === 'data-v-fc0cd1de');
            const selection = probe.components(settings).find(vm => vm.items?.[0] === '简体中文');
            if (!selection) throw Error('Matrix language selection missing');
            selection.handleItemClick(${language});
            settings.settings.systemTheme = false;
            settings.settings.theme = ${theme};
            await root.$nextTick();
            if (root.$store._actions.FLUSH_SETTINGS) await root.$store.dispatch("FLUSH_SETTINGS");
            await settings.loadSettings();
            await root.$nextTick();
            const scroll = document.querySelector('.main-setting-view .content'); if (scroll) scroll.scrollTop = 0;
            return { bodyClass: document.body.className, menu: [...document.querySelectorAll('.main-main-menu li.item')].map(item => item.textContent.trim()) };
        })()`);
            const expectedTheme = theme === 0 ? "theme-light" : "theme-dark";
            if (
                !visible.bodyClass.split(/\s+/).includes(expectedTheme) ||
                !visible.menu.some((item) => item.includes(language === 0 ? "主页" : "General"))
            )
                throw Error(`Matrix appearance did not visibly apply: ${prefix}`);
            // Sample the settled theme, not the CSS color transition between modes.
            // A neutral pointer location also keeps incidental desktop hover out.
            window.webContents.sendInputEvent({ type: "mouseMove", x: 2, y: 2 });
            await wait(650);
            visible.settingColor = await evaluate(
                `getComputedStyle(document.querySelector('.main-setting-view')).color`
            );
            checks.push({ prefix, ...visible });
            await evidence.capture(window, `${prefix}-settings`);
            for (const [route, name, selector] of [
                ["general", "general", ".main-general-view"],
                ["server", "profiles", "#main-server-view"],
                ["connection", "connections", ".main-connection-view"]
            ]) {
                await navigate(route, selector);
                await evidence.capture(window, `${prefix}-${name}`);
            }
            await evaluate(
                `(() => { globalThis.__CFW_MATRIX_CODE__ = globalThis.__CFW_PROBE__.root().$code({code:'mode: rule\\nproxies: []\\nproxy-groups: []\\nrules: []\\n',language:'yaml'}).catch(() => {}); })()`
            );
            await wait(400);
            if (!(await evaluate(`Boolean(document.querySelector('.main-code-view .monaco-editor'))`)))
                throw Error("Matrix Monaco missing");
            await evidence.capture(window, `${prefix}-monaco`);
            await evaluate(
                `(() => { let owner = globalThis.__CFW_PROBE__.componentFor(document.querySelector('.main-code-view')); while(owner && owner.$options.name !== 'CodeView') owner = owner.$parent; owner.cancel(); })()`
            );
            await navigate("general", ".main-general-view");
            await evaluate(
                `(() => { const row=[...document.querySelectorAll('.main-general-view .item')].find(item=>/TUN Mode|TUN 模式/.test(item.textContent)); [...row.querySelectorAll('.tun-settings-icon')].find(item=>item.textContent.trim()==='settings').click(); })()`
            );
            await wait(200);
            if (!(await evaluate(`Boolean(document.querySelector('.main-tun-settings-view pre'))`)))
                throw Error("Matrix TUN preview missing");
            await evidence.capture(window, `${prefix}-tun`);
            await evaluate(
                `(() => { globalThis.__CFW_PROBE__.components().find(vm => vm.$options.name === 'TunSettingsView').$emit('close'); })()`
            );
            await evaluate(
                `(() => { const general = globalThis.__CFW_PROBE__.components().find(vm => typeof vm.handleCopyControllerURL === 'function'); globalThis.__CFW_MATRIX_SERVICE__ = general.installService().catch(() => {}); })()`
            );
            await wait(200);
            if (!(await evaluate(`Boolean(document.querySelector('.main-select-view-plugin .card-main'))`)))
                throw Error("Matrix Service Mode dialog missing");
            await evidence.capture(window, `${prefix}-service`);
            await evaluate(
                `(() => { let owner = globalThis.__CFW_PROBE__.componentFor(document.querySelector('.main-select-view-plugin')); while(owner && owner.$options.name !== 'SelectPlugin') owner = owner.$parent; owner.handleCancel(); })()`
            );
            await wait(100);
        }
    return checks;
}

module.exports = { captureVisualMatrix };
