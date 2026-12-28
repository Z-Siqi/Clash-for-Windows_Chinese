// @ts-check
"use strict";

const { RouterView } = require("vue-router");

const { createHomePageComponents } = require("./page-components");
const { createHomePageOptions } = require("./page-options");
const { render: renderHomePage } = require("./page.template.html");

/** @param {Omit<import("./page-options").HomePageDependencies, "components"> & Pick<import("./page-components").HomeWidgetDependencies, "defineComponent" | "draggable" | "Hint" | "runTrayScript">} dependencies */
function createHomePage(dependencies) {
    const localComponents = createHomePageComponents({
        defineComponent: dependencies.defineComponent,
        Vuex: dependencies.Vuex,
        lodash: dependencies.lodash,
        draggable: dependencies.draggable,
        cache: dependencies.cache,
        keys: dependencies.keys,
        connectedStatus: dependencies.connectionStatus.CONNECTED,
        electron: dependencies.electron,
        path: dependencies.path,
        runTrayScript: dependencies.runTrayScript,
        scheduler: dependencies.scheduler,
        Hint: dependencies.Hint,
        getLanguage: dependencies.getLanguage
    });
    const options = createHomePageOptions({
        ...dependencies,
        components: {
            RouterView,
            MainMenu: localComponents.MainMenu,
            StatusBar: localComponents.StatusBar
        }
    });
    return dependencies.defineComponent(options, renderHomePage, "68cbbc92");
}

module.exports = { createHomePage };
