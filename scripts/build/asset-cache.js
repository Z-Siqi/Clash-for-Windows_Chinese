"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function listFiles(directory, base = directory) {
    return fs
        .readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) => {
            const file = path.join(directory, entry.name);
            return entry.isDirectory() ? listFiles(file, base) : [path.relative(base, file).replace(/\\/g, "/")];
        })
        .sort();
}

function hashFile(file) {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function fingerprintInputs(root, inputs, dependencyDirectories = []) {
    const hash = crypto.createHash("sha256");
    for (const directory of [...new Set(dependencyDirectories)].sort()) {
        const names = listFiles(path.resolve(root, directory));
        hash.update(directory + "\0" + names.join("\0"));
        // Package exports, imports and browser mappings can change resolution
        // without touching the selected source file. Unused file contents do
        // not affect a bundle, but additions/removals can shadow resolved paths.
        for (const name of names.filter((name) => name === "package.json" || name.endsWith("/package.json"))) {
            hash.update(hashFile(path.resolve(root, directory, name)));
        }
    }
    for (const input of [...new Set(inputs)].sort()) {
        const target = path.resolve(root, input);
        const files = fs.statSync(target).isDirectory()
            ? listFiles(target).map((file) => path.join(input, file))
            : [input];
        for (const file of files) {
            hash.update(file.replace(/\\/g, "/") + "\0");
            hash.update(hashFile(path.resolve(root, file)));
        }
    }
    return hash.digest("hex");
}

// Track dependency inventories as well as selected bytes. Reading every unused
// vendor file can trigger costly Windows antivirus scans on a cold checkout.
function dependencyRoots(inputs) {
    return [
        ...new Set(inputs.map((input) => /^(.*?node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(input)?.[1]).filter(Boolean))
    ].sort();
}

function outputHashes(directory) {
    return Object.fromEntries(
        listFiles(directory)
            .filter((file) => file !== "manifest.json")
            .map((file) => [file, `sha256:${hashFile(path.join(directory, file))}`])
    );
}

function readCachedBuild({ root, output, inputs, force = false }) {
    if (force) return null;
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(output, "manifest.json"), "utf8"));
        if (
            !manifest.cache ||
            !manifest.files ||
            !Array.isArray(manifest.cache.dependencies) ||
            !Array.isArray(manifest.cache.resolvedInputs)
        )
            return null;
        const fingerprint = fingerprintInputs(
            root,
            [...inputs, ...manifest.cache.resolvedInputs],
            manifest.cache.dependencies
        );
        if (manifest.cache.fingerprint !== fingerprint) return null;
        const files = outputHashes(output);
        if (JSON.stringify(files) !== JSON.stringify(manifest.files)) return null;
        return manifest;
    } catch (error) {
        // Missing, corrupt or stale cache state is repaired by a complete build.
        if (error instanceof Error) return null;
        throw error;
    }
}

function cacheMetadata(root, inputs, bundledInputs) {
    const dependencies = dependencyRoots(bundledInputs);
    // esbuild namespaces can describe virtual inputs supplied by build plugins;
    // their implementation is already fingerprinted with the builder script.
    const resolvedInputs = [
        ...new Set(bundledInputs.filter((input) => fs.existsSync(path.resolve(root, input))))
    ].sort();
    return {
        fingerprint: fingerprintInputs(root, [...inputs, ...resolvedInputs], dependencies),
        dependencies,
        resolvedInputs
    };
}

module.exports = { listFiles, fingerprintInputs, dependencyRoots, outputHashes, readCachedBuild, cacheMetadata };
