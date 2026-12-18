// @ts-check
"use strict";

class BrowserPath {
    /** @param {{platform:string,cwd:string}} dependencies */
    constructor({ platform, cwd }) {
        this.platform = platform;
        this.cwd = cwd;
        this.windows = this.platform === "win32";
        this.sep = this.windows ? "\\" : "/";
    }
    /** @param {string} value */
    slash(value) {
        if (typeof value !== "string") throw new TypeError("Path must be a string");
        return this.windows ? value.replace(/\\/g, "/") : value;
    }
    /** @param {string} value */
    root(value) {
        if (!this.windows) return value.startsWith("/") ? "/" : "";
        const unc = value.match(/^\/\/[^/]+\/[^/]+(?:\/|$)/);
        if (unc) return unc[0].replace(/\/?$/, "/");
        const drive = value.match(/^[a-z]:\//i);
        return drive ? drive[0] : value.startsWith("/") ? "/" : "";
    }
    /** @param {string} value */
    normalize(value) {
        const input = this.slash(value),
            prefix = this.root(input),
            segments = [];
        for (const segment of input.slice(prefix.length).split("/")) {
            if (!segment || segment === ".") continue;
            if (segment === ".." && segments.length && segments.at(-1) !== "..") segments.pop();
            else if (segment !== ".." || !prefix) segments.push(segment);
        }
        let result = prefix + segments.join("/");
        if (!result) result = ".";
        if (input.endsWith("/") && result !== "." && !result.endsWith("/")) result += "/";
        return this.windows ? result.replace(/\//g, "\\") : result;
    }
    /** @param {...string} values */
    join(...values) {
        return this.normalize(
            values
                .filter((value) => {
                    this.slash(value);
                    return value !== "";
                })
                .join(this.sep)
        );
    }
    /** @param {...string} values */
    resolve(...values) {
        let selected = "";
        for (let index = values.length - 1; index >= -1; index--) {
            const current = this.slash(index < 0 ? this.cwd : values[index]);
            if (!current) continue;
            selected = current + (selected ? "/" + selected : "");
            if (this.root(current)) break;
        }
        let result = this.slash(this.normalize(selected));
        // Root-relative Windows paths inherit the current drive or UNC volume.
        if (this.windows && this.root(result) === "/") {
            const base = this.root(this.slash(this.cwd));
            result = base.replace(/\/$/, "") + result;
        }
        if (result.length > this.root(result).length) result = result.replace(/\/+$/, "");
        return this.windows ? result.replace(/\//g, "\\") : result;
    }
    /** @param {string} value @param {string} [suffix] */
    basename(value, suffix = "") {
        const input = this.slash(value).replace(/\/+$/, "");
        const name = input.slice(Math.max(input.lastIndexOf("/") + 1, this.windows && /^[a-z]:/i.test(input) ? 2 : 0));
        return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
    }
    /** @param {string} value */
    dirname(value) {
        const input = this.slash(value),
            prefix = this.root(input);
        const trimmed = input.slice(prefix.length).replace(/\/+$/, "");
        const index = trimmed.lastIndexOf("/");
        if (index < 0) return prefix ? value.slice(0, prefix.length) : ".";
        const end = prefix.length + trimmed.slice(0, index).replace(/\/+$/, "").length;
        return value.slice(0, end);
    }
    /** @param {string} value */
    isAbsolute(value) {
        return Boolean(this.root(this.slash(value)));
    }
    /** @param {string} value */
    extname(value) {
        const name = this.basename(value),
            index = name.lastIndexOf(".");
        return index <= 0 || name === ".." ? "" : name.slice(index);
    }
}

/** @param {ConstructorParameters<typeof BrowserPath>[0]} dependencies */
function createBrowserPath(dependencies) {
    const owner = new BrowserPath(dependencies);
    // The injected API supports standalone callbacks as well as method calls.
    owner.join = owner.join.bind(owner);
    owner.resolve = owner.resolve.bind(owner);
    owner.normalize = owner.normalize.bind(owner);
    owner.dirname = owner.dirname.bind(owner);
    owner.basename = owner.basename.bind(owner);
    owner.isAbsolute = owner.isAbsolute.bind(owner);
    owner.extname = owner.extname.bind(owner);
    return owner;
}
module.exports = { BrowserPath, createBrowserPath };
