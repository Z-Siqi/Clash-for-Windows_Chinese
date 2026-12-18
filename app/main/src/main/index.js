// @ts-check
"use strict";

const { startApplication } = require("./entry/start-application");

startApplication({ mainDirname: __dirname }).catch((error) => {
    console.error("Application startup failed", error);
    require("electron").app.quit();
});
