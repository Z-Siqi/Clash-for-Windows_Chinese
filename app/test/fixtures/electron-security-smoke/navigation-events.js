"use strict";

// Compare Electron's navigation details with its positional compatibility flags.
function observeNavigationEvents(contents) {
    let matching = true,
        document = false,
        route = false;
    contents.on("did-start-navigation", (details, _url, sameDocument, isMainFrame) => {
        matching &&=
            typeof sameDocument === "boolean" &&
            typeof isMainFrame === "boolean" &&
            details.isSameDocument === sameDocument &&
            details.isMainFrame === isMainFrame;
        if (details.isMainFrame) {
            if (details.isSameDocument) route = true;
            else document = true;
        }
    });
    return () => matching && document && route;
}
module.exports = { observeNavigationEvents };
