// @ts-check
"use strict";

const { applicationConsole, watchMainOutput } = require("./core/native/application-console");
watchMainOutput(process);

const { startApplication } = require("./entry/start-application");

startApplication({ mainDirname: __dirname }).catch((error) => {
    applicationConsole.error("Application startup failed", error);
    require("electron").app.quit();
});
