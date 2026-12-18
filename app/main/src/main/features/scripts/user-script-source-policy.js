// @ts-check
"use strict";

/** @typedef {{scriptType:"profile"|"proxy"|"mixin"|"tray",home:string,payload?:unknown}} ScriptRequest */
/** @typedef {{home:string,scriptType:ScriptRequest["scriptType"],payload:unknown,scriptsText?:string,mixinCode?:string,trayCode?:string,trayPath?:string,showNotifications:boolean}} PreparedScript */
/** @typedef {{dispatch:false,value:unknown}|{dispatch:true,source:PreparedScript}} ScriptPreparation */

/** Selects only saved source and preserves the distinct disabled/unconfigured results. */
class UserScriptSourcePolicy {
    /** @param {import('./saved-script-repository').SavedScriptRepository} repository @param {Pick<typeof import('yaml'),'parse'>} yaml */
    constructor(repository, yaml) {
        this.repository = repository;
        this.yaml = yaml;
    }
    /** @param {ScriptRequest} request @returns {Promise<ScriptPreparation>} */
    async prepare(request) {
        const { home, settings } = await this.repository.load(request.home);
        const mixin = request.scriptType === "mixin",
            tray = request.scriptType === "tray";
        if (!mixin && !tray && settings.actionScriptsEnabled === false)
            return { dispatch: false, value: { actionScriptStatus: "disabled" } };
        /** @type {PreparedScript} */
        const source = {
            home,
            scriptType: request.scriptType,
            payload: request.payload,
            showNotifications: settings.showNotifications === true
        };
        if (tray) {
            if (typeof settings.trayScriptPath !== "string" || !settings.trayScriptPath)
                return { dispatch: false, value: "" };
            source.trayPath = settings.trayScriptPath;
            source.trayCode = await this.repository.readExplicitFile(source.trayPath);
        } else if (mixin) {
            if (Number(settings.mixinType) !== 1 || !settings.mixinCode) {
                const payload = request.payload;
                return {
                    dispatch: false,
                    value: payload && typeof payload === "object" && "content" in payload ? payload.content : undefined
                };
            }
            if (typeof settings.mixinCode !== "string") throw Error("Invalid saved Mixin source");
            source.mixinCode = settings.mixinCode;
        } else {
            const unavailable = {
                dispatch: /** @type {const} */ (false),
                value: { actionScriptStatus: "unconfigured" }
            };
            if (!settings.scriptsText) return unavailable;
            if (typeof settings.scriptsText !== "string") throw Error("Invalid saved action script source");
            /** @type {unknown} */
            let document;
            try {
                document = this.yaml.parse(settings.scriptsText);
            } catch (_error) {
                return { dispatch: false, value: undefined };
            }
            const scripts =
                document && typeof document === "object" && "scripts" in document ? document.scripts : undefined;
            const script =
                scripts && typeof scripts === "object" && request.scriptType in scripts
                    ? Reflect.get(scripts, request.scriptType)
                    : undefined;
            if (
                !script ||
                typeof script !== "object" ||
                (!("code" in script && script.code) && !("file" in script && script.file))
            )
                return unavailable;
            source.scriptsText = settings.scriptsText;
        }
        return { dispatch: true, source };
    }
}

/** Syntax validation compiles an inert wrapper and never evaluates submitted source. */
class MixinSyntaxPolicy {
    /** @param {(source:string)=>unknown} compile */
    constructor(compile) {
        this.compile = compile;
    }
    /** @param {unknown} source */
    validate(source) {
        if (typeof source !== "string" || source.length > 1048576) throw Error("Invalid Mixin source");
        try {
            this.compile(`(function(module, exports, require) {\n${source}\n})`);
        } catch (_error) {
            throw Error("JavaScript Mixin has invalid syntax");
        }
        if (!/module\.exports\.parse\s*=/.test(source)) throw Error("JavaScript Mixin must export a parse function");
        return true;
    }
}
module.exports = { UserScriptSourcePolicy, MixinSyntaxPolicy };
