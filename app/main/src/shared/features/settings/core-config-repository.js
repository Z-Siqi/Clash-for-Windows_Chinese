// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../core/storage/atomic-file");
const { YamlFile } = require("../../core/storage/yaml-file");

/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),yaml:typeof import("yaml"),uuid:()=>string,platform:string,arch:string,shouldReplaceWintun:()=>boolean|Promise<boolean>}} CoreConfigDependencies */
/** @typedef {Record<string,unknown>} CoreConfig */
/** @typedef {{clashPath:string,confData:CoreConfig,settings:{randomControllerPort?:boolean,randomMixedPort?:boolean},devMode:boolean,lightweightMode:boolean,getPort:()=>Promise<number>,onChange:(config:CoreConfig)=>void}} PortOptions */
class CoreConfigRepository {
    /** @param {CoreConfigDependencies} dependencies */
    constructor({ fs, path, yaml, uuid, platform, arch, shouldReplaceWintun }) {
        this.fs = fs;
        this.path = path;
        this.yaml = yaml;
        this.uuid = uuid;
        this.platform = platform;
        this.arch = arch;
        this.shouldReplaceWintun = shouldReplaceWintun;
        this.yamlFile = new YamlFile({ fs, path, yaml });
    }
    /** @param {string} source */
    decode(source) {
        const data = this.yaml.parse(source, { prettyErrors: true, strict: false });
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid core configuration");
        return data;
    }
    /** @param {string} clashPath */
    async loadAsync(clashPath) {
        return this.decode(await this.fs.promises.readFile(this.path.join(clashPath, "config.yaml"), "utf8"));
    }
    /** @param {string} file */
    async exists(file) {
        try {
            await this.fs.promises.access(file);
            return true;
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
            throw error;
        }
    }
    /** @param {string} file @param {string} content */
    async save(file, content) {
        await writeAtomicAsync({ fs: this.fs, path: this.path, file, content });
    }
    /** @param {string} source */
    migratePorts(source) {
        const document = this.yaml.parseDocument(source);
        if (document.errors.length) throw document.errors[0];
        if (document.get("mixed-port") !== undefined) return null;
        const port = document.get("port") || document.get("socks-port") || 7890;
        const contents = document.contents;
        const pairs = contents && this.yaml.isMap(contents) ? contents.items : [];
        const comments = pairs.flatMap((pair) => {
            if (!this.yaml.isScalar(pair.key) || !["port", "socks-port"].includes(String(pair.key.value))) return [];
            const value = this.yaml.isNode(pair.value) ? pair.value : null;
            return [pair.key.commentBefore, pair.key.comment, value?.commentBefore, value?.comment];
        });
        document.commentBefore = [document.commentBefore, ...comments].filter(Boolean).join("\n") || null;
        document.delete("port");
        document.delete("socks-port");
        document.set("mixed-port", port);
        return document.toString();
    }
    /** @param {string} clashPath @param {string} filesPath */
    async initialize(clashPath, filesPath) {
        await this.fs.promises.mkdir(clashPath, { recursive: true });
        const file = this.path.join(clashPath, "config.yaml");
        const legacy = this.path.join(clashPath, "config.yml");
        if (await this.exists(legacy)) {
            await this.save(file, await this.fs.promises.readFile(legacy, "utf8"));
            await this.fs.promises.unlink(legacy);
        }
        const source = (await this.exists(file)) ? await this.fs.promises.readFile(file, "utf8") : "";
        if (source !== "") {
            let migrated;
            try {
                migrated = this.migratePorts(source);
            } catch (_error) {
                // Loading reports invalid files; initialization must not replace user data.
            }
            if (migrated) await this.save(file, migrated);
        } else {
            await this.save(
                file,
                this.yaml.stringify({
                    "mixed-port": 7890,
                    "allow-lan": false,
                    "external-controller": "127.0.0.1:9090",
                    secret: this.uuid()
                })
            );
        }
        const geoip = this.path.join(clashPath, "Country.mmdb");
        if (!(await this.exists(geoip)))
            await this.fs.promises.copyFile(this.path.join(filesPath, "default/Country.mmdb"), geoip);
        if (this.platform === "win32") {
            const wintun = this.path.join(clashPath, "wintun.dll");
            if ((await this.shouldReplaceWintun()) && (await this.exists(wintun)))
                await this.fs.promises.unlink(wintun);
            if (!(await this.exists(wintun)))
                await this.fs.promises.copyFile(this.path.join(filesPath, `win/${this.arch}/wintun.dll`), wintun);
        }
        await this.fs.promises.mkdir(this.path.join(clashPath, "logs"), { recursive: true });
    }
    /** @param {string} clashPath @param {string} key @param {unknown} value @param {import("../../core/storage/yaml-file").YamlEditCondition} [condition] */
    updateValueAsync(clashPath, key, value, condition) {
        return this.yamlFile.updateAsync(this.path.join(clashPath, "config.yaml"), key, value, condition);
    }
    /** @param {string} clashPath */
    async metadataAsync(clashPath) {
        const file = this.path.join(clashPath, "Country.mmdb");
        return { geoipModifiedAt: (await this.exists(file)) ? (await this.fs.promises.stat(file)).mtimeMs : 0 };
    }
    /** @param {string} clashPath */
    async resetAsync(clashPath) {
        for (const name of ["config.yaml", "Country.mmdb"]) {
            await this.fs.promises.unlink(this.path.join(clashPath, name)).catch((error) => {
                if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
            });
        }
    }
    /** @param {PortOptions} options */
    async randomizePorts({ clashPath, confData, settings, devMode, lightweightMode, getPort, onChange }) {
        if (devMode || lightweightMode) return;
        for (const [key, enabled] of /** @type {[string,boolean|undefined][]} */ ([
            ["external-controller", settings.randomControllerPort !== false],
            ["mixed-port", settings.randomMixedPort]
        ])) {
            if (!enabled) continue;
            const port = await getPort();
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid generated TCP port");
            const value = key === "external-controller" ? `127.0.0.1:${port}` : port;
            await this.updateValueAsync(clashPath, key, value);
            confData = { ...confData, [key]: value };
            onChange(confData);
        }
    }
}

/** @param {CoreConfigDependencies} dependencies */
function createCoreConfigRepository(dependencies) {
    return new CoreConfigRepository(dependencies);
}
module.exports = { CoreConfigRepository, createCoreConfigRepository };
