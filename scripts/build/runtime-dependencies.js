"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { ownedPath, sameFileIdentity } = require("./native-assets");
const { replaceContents } = require("./file-descriptor");

const repositoryRoot = path.resolve(__dirname, "../..");
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])])
    );
}

function lockIdentity(manifest, lock) {
    const copied = structuredClone(lock);
    // Release synchronization changes the application version, not the locked
    // dependency graph or any upstream integrity value.
    delete copied.name;
    delete copied.version;
    if (copied.packages?.[""]) {
        delete copied.packages[""].name;
        delete copied.packages[""].version;
    }
    const dependencies = {
        dependencies: manifest.dependencies,
        optionalDependencies: manifest.optionalDependencies,
        overrides: manifest.overrides
    };
    return hash(JSON.stringify(canonical({ dependencies, lock: copied })));
}

function assertRuntimeLock(lock) {
    if (!lock.packages || typeof lock.packages !== "object" || Array.isArray(lock.packages))
        throw Error("Runtime lock must describe installed packages");
    for (const [file, record] of Object.entries(lock.packages)) {
        if (
            file &&
            (!file.startsWith("node_modules/") ||
                file.split("/").some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part)))
        )
            throw Error("Runtime lock cannot reference paths outside node_modules");
        if (record.link || /^(?:file:|link:|\.{1,2}[/\\])/.test(record.resolved || ""))
            throw Error("Runtime lock cannot contain local dependency links");
    }
}

function runtimeFiles(directory, { npmReceipt = false } = {}) {
    const files = [];
    const folded = new Set();
    function collect(relative = "") {
        const current = path.join(directory, relative);
        const stat = fs.lstatSync(current);
        if (!stat.isDirectory() || stat.isSymbolicLink())
            throw Error("Runtime dependency directories must not be links");
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const file = relative ? `${relative}/${entry.name}` : entry.name;
            if (npmReceipt && file === ".package-lock.json") continue;
            const key = file.toLowerCase();
            if (folded.has(key)) throw Error("Runtime dependency paths have a case collision");
            folded.add(key);
            if (entry.isSymbolicLink()) throw Error("Runtime dependency files must not be links");
            if (entry.isDirectory()) collect(file);
            else files.push(file);
        }
    }
    collect();
    return files.sort();
}

function fingerprintFiles(directory, files, { legacy = false } = {}) {
    const digest = crypto.createHash("sha256");
    for (const file of files) {
        // Ancestors were checked once during the directory walk. Each file is
        // still opened without following links and hashed through that handle.
        const descriptor = fs.openSync(
            path.join(directory, file),
            fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
        );
        try {
            const opened = fs.fstatSync(descriptor);
            if (!opened.isFile() || opened.nlink !== 1) throw Error("Runtime dependency files must not be links");
            let bytes = fs.readFileSync(descriptor);
            if (legacy && !bytes.includes(0)) {
                const text = bytes.toString("utf8");
                if (Buffer.from(text).equals(bytes)) bytes = Buffer.from(text.replace(/\r\n/g, "\n"));
            }
            digest.update(`${file}\0${hash(bytes)}\n`);
        } finally {
            fs.closeSync(descriptor);
        }
    }
    return { sha256: digest.digest("hex"), files: files.length };
}

function treeFingerprint(directory, { legacy = false, npmReceipt = false } = {}) {
    return fingerprintFiles(directory, runtimeFiles(directory, { npmReceipt }), { legacy });
}

function verifyPackagedRuntime(
    directory,
    expected = JSON.parse(
        fs.readFileSync(path.join(repositoryRoot, "app/main/runtime-dependencies-manifest.json"), "utf8")
    ).packagedTree
) {
    const actual = treeFingerprint(directory);
    if (!expected || actual.files !== expected.files || actual.sha256 !== expected.sha256)
        throw Error("Packaged runtime dependency tree differs from its reviewed pin");
    return actual;
}

function applyRuntimePatches(directory, patches) {
    for (const patch of patches) {
        if (
            !patch.file ||
            patch.file.split("/").some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))
        )
            throw Error("Invalid runtime patch path");
        const filename = ownedPath(directory, patch.file);
        const fd = fs.openSync(filename, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0));
        try {
            const stat = fs.fstatSync(fd, { bigint: true });
            const named = fs.lstatSync(filename, { bigint: true });
            if (!stat.isFile() || stat.nlink !== 1n || !named.isFile() || !sameFileIdentity(named, stat))
                throw Error("Runtime patch input must not be linked");
            const before = fs.readFileSync(fd);
            if (hash(before) === patch.patchedSha256) continue;
            if (hash(before) !== patch.upstreamSha256) throw Error(`Unrecognized runtime patch input: ${patch.file}`);
            let source = before.toString("utf8");
            for (const change of patch.changes) {
                if (!change.from || source.split(change.from).length !== 2)
                    throw Error("Runtime patch must match exactly once");
                source = source.replace(change.from, change.to);
            }
            if (hash(Buffer.from(source)) !== patch.patchedSha256)
                throw Error("Runtime patch output does not match its reviewed digest");
            replaceContents(fd, source);
        } finally {
            fs.closeSync(fd);
        }
    }
}

function runRuntimeNpm(
    stage,
    command,
    {
        npmCli = process.env.npm_execpath || process.env.CFW_NPM_CLI,
        offline = process.env.CFW_RUNTIME_OFFLINE === "1"
    } = {}
) {
    assertRuntimeLock(JSON.parse(fs.readFileSync(path.join(stage, "package-lock.json"), "utf8")));
    const packageJson = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
    if (
        Object.values(packageJson.dependencies || {}).some(
            (value) => typeof value !== "string" || /^(?:file:|link:|workspace:|\.{0,2}[/\\]|[A-Za-z]:)/.test(value)
        )
    )
        throw Error("Runtime manifest cannot contain local dependency links");
    if (!npmCli || !fs.statSync(npmCli, { throwIfNoEntry: false })?.isFile())
        throw Error("Run npm run runtime:prepare or provide CFW_NPM_CLI pointing to npm-cli.js");
    const result = spawnSync(
        process.execPath,
        [
            npmCli,
            ...command,
            "--ignore-scripts",
            "--omit=dev",
            "--no-bin-links",
            "--install-strategy=hoisted",
            "--no-audit",
            "--no-fund",
            ...(offline ? ["--offline"] : [])
        ],
        { cwd: stage, windowsHide: true, stdio: "inherit" }
    );
    if (result.status !== 0) throw Error("Locked runtime dependency installation failed");
}

function installLockedRuntime(stage, options) {
    runRuntimeNpm(stage, ["ci"], options);
}

function updateRuntimeLock(stage, options) {
    runRuntimeNpm(stage, ["install", "--package-lock-only"], options);
    assertRuntimeLock(JSON.parse(fs.readFileSync(path.join(stage, "package-lock.json"), "utf8")));
}

function recognizedTree(directory, manifest) {
    const files = runtimeFiles(directory);
    const previous = manifest.previousTrees || [];
    if ([manifest.patchedTree, ...previous].some((record) => files.length === record.files)) {
        const current = fingerprintFiles(directory, files);
        if (current.sha256 === manifest.patchedTree.sha256 && current.files === manifest.patchedTree.files)
            return "current";
        const matched = previous.find((record) => record.sha256 === current.sha256 && record.files === current.files);
        if (matched) return `previous:${matched.sha256}`;
    }
    if (files.length === manifest.legacyTree.files) {
        const legacy = fingerprintFiles(directory, files, { legacy: true });
        if (legacy.sha256 === manifest.legacyTree.sha256) return "legacy";
    }
    throw Error(
        "Refusing to replace unrecognized runtime dependencies; preserve local edits before preparing dependencies"
    );
}

// Run only on a newly installed staging tree. Never derive a review pin from
// the active checkout or accept ambient local edits as a dependency update.
function reviewRuntimeDependencies({ directory, manifest, packageJson, lock }) {
    const upstreamTree = treeFingerprint(directory, { npmReceipt: true });
    applyRuntimePatches(directory, manifest.patches);
    fs.rmSync(path.join(directory, ".package-lock.json"), { force: true });
    const patchedTree = treeFingerprint(directory);
    const omissions = manifest.packagingOmissions || [];
    if (omissions.some((file) => !/(^|\/)yarn\.lock$/.test(file)))
        throw Error("Only reviewed npm packaging metadata can be omitted from the runtime tree");
    const files = runtimeFiles(directory);
    const packagedTree = fingerprintFiles(
        directory,
        files.filter((file) => !omissions.includes(file))
    );
    const previousTrees = [manifest.patchedTree, ...(manifest.previousTrees || [])]
        .filter((record) => record.sha256 !== patchedTree.sha256 || record.files !== patchedTree.files)
        .filter(
            (record, index, records) =>
                records.findIndex((other) => other.sha256 === record.sha256 && other.files === record.files) === index
        );
    return {
        ...manifest,
        lockSha256: lockIdentity(packageJson, lock),
        upstreamTree,
        patchedTree,
        packagedTree,
        previousTrees
    };
}

function prepareRuntimeDependencies({
    root = repositoryRoot,
    manifest = JSON.parse(fs.readFileSync(path.join(root, "app/main/runtime-dependencies-manifest.json"), "utf8")),
    cacheRoot = process.env.CFW_RUNTIME_CACHE || path.join(root, "app/build/dependencies/runtime"),
    install = installLockedRuntime
} = {}) {
    const packageFile = ownedPath(root, "app/main/package.json");
    const lockFile = ownedPath(root, "app/main/package-lock.json");
    const packageJson = JSON.parse(fs.readFileSync(packageFile, "utf8"));
    const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    assertRuntimeLock(lock);
    if (
        manifest.version !== 1 ||
        manifest.lockSha256 !== lockIdentity(packageJson, lock) ||
        !Array.isArray(manifest.patches) ||
        (manifest.previousTrees !== undefined && !Array.isArray(manifest.previousTrees))
    )
        throw Error("Runtime dependency lock or reviewed patch manifest changed");
    for (const record of [
        manifest.upstreamTree,
        manifest.patchedTree,
        manifest.legacyTree,
        ...(manifest.previousTrees || [])
    ]) {
        if (!record || !/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.files) || record.files < 1)
            throw Error("Invalid runtime dependency tree pin");
    }
    const destination = ownedPath(root, "app/main/node_modules");
    const exists = fs.existsSync(destination);
    const existingKind = exists ? recognizedTree(destination, manifest) : undefined;
    if (existingKind === "current") return { reused: true, files: manifest.patchedTree.files };
    const cache = path.resolve(cacheRoot);
    const relativeCache = path.relative(path.resolve(root), cache);
    if (relativeCache && !relativeCache.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeCache))
        ownedPath(root, relativeCache.split(path.sep).join("/"));
    ownedPath(cache, "");
    fs.mkdirSync(cache, { recursive: true });
    const key = hash(
        JSON.stringify(
            canonical({
                lockSha256: manifest.lockSha256,
                upstreamTree: manifest.upstreamTree,
                patchedTree: manifest.patchedTree
            })
        )
    );
    const cachedRoot = ownedPath(cache, key);
    const cachedModules = ownedPath(cachedRoot, "node_modules");
    if (fs.existsSync(cachedRoot)) {
        if (recognizedTree(cachedModules, manifest) !== "current")
            throw Error("Runtime cache is not the reviewed patched tree");
    } else {
        const installStage = fs.mkdtempSync(path.join(cache, "install-"));
        try {
            fs.copyFileSync(packageFile, path.join(installStage, "package.json"));
            fs.copyFileSync(lockFile, path.join(installStage, "package-lock.json"));
            install(installStage);
            const modules = path.join(installStage, "node_modules");
            const upstream = treeFingerprint(modules, { npmReceipt: true });
            if (upstream.sha256 !== manifest.upstreamTree.sha256 || upstream.files !== manifest.upstreamTree.files)
                throw Error("Installed runtime dependencies do not match the pinned upstream tree");
            applyRuntimePatches(modules, manifest.patches);
            // npm's local install receipt is tool metadata, not runtime source.
            fs.rmSync(path.join(modules, ".package-lock.json"), { force: true });
            if (recognizedTree(modules, manifest) !== "current")
                throw Error("Patched runtime dependency tree is invalid");
            fs.renameSync(installStage, cachedRoot);
        } finally {
            if (fs.existsSync(installStage)) fs.rmSync(installStage, { recursive: true, force: true });
        }
    }
    // Publish on the checkout's volume, including when the shared immutable
    // cache is on a different Windows drive or a different POSIX filesystem.
    const transactions = ownedPath(root, "app/build/dependencies/runtime-transactions");
    fs.mkdirSync(transactions, { recursive: true });
    const transaction = fs.mkdtempSync(path.join(transactions, "publish-"));
    const prepared = path.join(transaction, "node_modules");
    const backup = path.join(transaction, "previous");
    try {
        fs.cpSync(cachedModules, prepared, { recursive: true, errorOnExist: true, force: false });
        if (recognizedTree(prepared, manifest) !== "current") throw Error("Runtime copy verification failed");
        if (exists) {
            // Recheck after moving and before removing anything, so a stale
            // recognition result can never discard an intervening local edit.
            fs.renameSync(destination, backup);
            if (recognizedTree(backup, manifest) !== existingKind)
                throw Error("Runtime dependencies changed during preparation");
        }
        fs.renameSync(prepared, destination);
        if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
    } catch (error) {
        if (fs.existsSync(backup) && !fs.existsSync(destination)) fs.renameSync(backup, destination);
        if (fs.existsSync(backup))
            throw Error(`Runtime preparation stopped; previous files remain at ${backup}`, { cause: error });
        throw error;
    } finally {
        // A failed rollback must preserve its backup for recovery.
        if (!fs.existsSync(backup)) fs.rmSync(transaction, { recursive: true, force: true });
    }
    return { reused: false, files: manifest.patchedTree.files };
}

if (require.main === module) {
    try {
        const result = prepareRuntimeDependencies();
        console.log(`Runtime dependencies: ${result.files} verified files${result.reused ? " reused" : " restored"}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = {
    treeFingerprint,
    lockIdentity,
    assertRuntimeLock,
    applyRuntimePatches,
    reviewRuntimeDependencies,
    installLockedRuntime,
    updateRuntimeLock,
    prepareRuntimeDependencies,
    verifyPackagedRuntime
};
