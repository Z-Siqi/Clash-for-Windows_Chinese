// @ts-check
"use strict";

/** @typedef {import("bignumber.js").default} Decimal */
/** @typedef {{BigNumber:typeof import("bignumber.js").default,hashText?:(value:string)=>string,crypto?:Pick<typeof import("node:crypto"),"createHash">,schedule?:(callback:()=>void,delay:number)=>unknown}} ValueToolsDependencies */
class ValueTools {
    /** @param {ValueToolsDependencies} dependencies */
    constructor({ crypto, hashText, BigNumber, schedule = (callback, delay) => setTimeout(callback, delay) }) {
        this.crypto = crypto;
        this.hash = hashText;
        this.BigNumber = BigNumber;
        this.schedule = schedule;
    }
    /** @param {number} milliseconds @returns {Promise<void>} */
    delay(milliseconds) {
        return new Promise((resolve) => this.schedule(resolve, milliseconds));
    }
    /** @param {string} value */
    hashText(value) {
        if (this.hash) return this.hash(value);
        if (!this.crypto) throw new Error("Hash function is unavailable");
        return this.crypto.createHash("md5").update(value).digest("hex");
    }
    /** @template T @param {T} value @returns {T} */
    cloneJson(value) {
        return JSON.parse(JSON.stringify(value));
    }
    /** @param {unknown} value @returns {string} */
    flattenValues(value) {
        return Object.values(/** @type {object} */ (value))
            .map((item) => (typeof item === "object" ? this.flattenValues(item) : item))
            .join("\n");
    }
    /** @param {number|Decimal} value @param {number} [precision] @param {boolean} [space] */
    formatBytes(value, precision = 2, space = true) {
        const units = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
        let index = 0;
        while (this.BigNumber(value).dividedBy(1024).isGreaterThan(1) && index < units.length) {
            value = this.BigNumber(value).dividedBy(1024);
            index++;
        }
        return `${value.toFixed(precision)}${space ? " " : ""}${units[index]}`;
    }
    /** @param {string} value @param {number} length */
    shortenText(value, length) {
        if (value.length <= length) return value;
        const first = Math.trunc(length / 2);
        return `${value.slice(0, first)}...${value.slice(-(length - first))}`;
    }
}
/** @param {ValueToolsDependencies} dependencies */
function createValueTools(dependencies) {
    const tools = new ValueTools(dependencies);
    // These helpers are injected as standalone callbacks into page compositions.
    tools.delay = tools.delay.bind(tools);
    tools.hashText = tools.hashText.bind(tools);
    tools.cloneJson = tools.cloneJson.bind(tools);
    tools.flattenValues = tools.flattenValues.bind(tools);
    tools.formatBytes = tools.formatBytes.bind(tools);
    tools.shortenText = tools.shortenText.bind(tools);
    return tools;
}
module.exports = { ValueTools, createValueTools };
