"use strict";

const path = require("node:path");

const rendererPath = path.resolve(__dirname, "../../main/src/renderer/index.js");

function rendererLanguage() {
    return require("../../main/src/shared/core/i18n/language").createTranslator;
}

module.exports = { rendererPath, rendererLanguage };
