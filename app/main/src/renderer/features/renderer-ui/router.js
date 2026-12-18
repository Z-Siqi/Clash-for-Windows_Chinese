// @ts-check
"use strict";

/** @param {{Router:typeof import("vue-router"),pages:Record<string,import("vue").Component>,history?:import("vue-router").RouterHistory}} dependencies */
function createRendererRouter({ Router, pages, history = Router.createWebHashHistory() }) {
    const children = ["general", "proxy", "provider", "log", "server", "connection", "router", "setting", "about"].map(
        (path) => ({ path, component: pages[path], ...(path === "log" ? {} : { meta: { keepAlive: true } }) })
    );
    return Router.createRouter({
        history,
        routes: [
            { path: "/home", name: "landing-page", component: pages.home, children },
            { path: "/:pathMatch(.*)*", redirect: "/home/general" }
        ]
    });
}

module.exports = { createRendererRouter };
