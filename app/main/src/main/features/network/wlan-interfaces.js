// @ts-check
"use strict";

const { execAsync } = require("../../../shared/core/process/commands");

/** @typedef {{platform?:string,exec?:(command:string,options:object,callback:(error:unknown,stdout:string)=>void)=>unknown}} WlanDependencies */
/** Owns the fixed WLAN query and its record parser. */
class WlanInterfaces {
    /** @param {WlanDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    async list() {
        const { platform, exec } = this.dependencies;
        let command;
        if (platform === "win32") command = "chcp 65001 && netsh wlan show interfaces";
        else if (platform === "darwin") {
            command =
                "/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport --getinfo";
        } else return [];

        if (!exec) throw Error("Native WLAN query is unavailable");
        const lines = (await execAsync({ exec }, command)).toString().split("\n");
        return this.parse(lines);
    }
    /** @param {string[]} lines */
    parse(lines) {
        const interfaces = [];
        /** @type {Record<string,string>} */
        let current = {};
        for (const [index, line] of lines.entries()) {
            const separator = line.indexOf(": ");
            if (separator >= 0) {
                const key = line.slice(0, separator).trim();
                const value = line.slice(separator + 2).trim();
                if (key && value) {
                    if (Object.hasOwn(current, key)) {
                        interfaces.push(current);
                        current = {};
                    }
                    current[key] = value;
                }
            }
            if (index === lines.length - 1) interfaces.push(current);
        }
        return interfaces;
    }
}
/** @param {WlanDependencies} dependencies */
function listWlanInterfaces(dependencies) {
    return new WlanInterfaces(dependencies).list();
}
module.exports = { WlanInterfaces, listWlanInterfaces };
