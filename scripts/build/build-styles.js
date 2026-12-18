"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { ALLOWED_LAYERS, STYLE_MANIFEST } = require("../../app/main/src/renderer/styles/manifest");

const repositoryRoot = path.resolve(__dirname, "../..");

function lineNumberAt(source, offset) {
    let line = 1;
    for (let index = 0; index < offset && index < source.length; index++) {
        if (source[index] === "\n") line++;
    }
    return line;
}

function collapseCssWhitespace(text) {
    let result = "";
    let index = 0;
    let pendingSpace = false;
    while (index < text.length) {
        const char = text[index];
        if (char === '"' || char === "'") {
            if (pendingSpace && result.length > 0) result += " ";
            pendingSpace = false;
            const quote = char;
            result += char;
            index++;
            while (index < text.length) {
                const inner = text[index];
                result += inner;
                index++;
                if (inner === "\\" && index < text.length) {
                    result += text[index];
                    index++;
                    continue;
                }
                if (inner === quote) break;
            }
            continue;
        }
        if (char === "\\") {
            if (pendingSpace && result.length > 0) result += " ";
            pendingSpace = false;
            result += char;
            index++;
            // Preserve CSS hex escape trailing single whitespace delimiter (e.g. \2c ).
            let hexCount = 0;
            while (index < text.length && hexCount < 6 && /[0-9a-fA-F]/.test(text[index])) {
                result += text[index];
                index++;
                hexCount++;
            }
            if (hexCount > 0) {
                if (index < text.length && /\s/.test(text[index])) {
                    result += " ";
                    if (text[index] === "\r" && text[index + 1] === "\n") index += 2;
                    else index++;
                }
            } else if (index < text.length) {
                result += text[index];
                index++;
            }
            continue;
        }
        if (/\s/.test(char)) {
            pendingSpace = true;
            index++;
            continue;
        }
        if (pendingSpace && result.length > 0) result += " ";
        pendingSpace = false;
        result += char;
        index++;
    }
    return result.trim();
}

function splitSelectorList(prelude) {
    const selectors = [];
    let current = "";
    let parenDepth = 0;
    let bracketDepth = 0;
    let index = 0;
    while (index < prelude.length) {
        const char = prelude[index];
        if (char === '"' || char === "'") {
            const quote = char;
            current += char;
            index++;
            while (index < prelude.length) {
                const inner = prelude[index];
                current += inner;
                index++;
                if (inner === "\\" && index < prelude.length) {
                    current += prelude[index];
                    index++;
                    continue;
                }
                if (inner === quote) break;
            }
            continue;
        }
        if (char === "\\") {
            current += char;
            index++;
            if (index < prelude.length) {
                current += prelude[index];
                index++;
            }
            continue;
        }
        if (char === "(") parenDepth++;
        else if (char === ")" && parenDepth > 0) parenDepth--;
        else if (char === "[") bracketDepth++;
        else if (char === "]" && bracketDepth > 0) bracketDepth--;

        if (parenDepth === 0 && bracketDepth === 0 && char === ",") {
            const cleaned = collapseCssWhitespace(current);
            if (cleaned) selectors.push(cleaned);
            current = "";
            index++;
            continue;
        }
        current += char;
        index++;
    }
    const trailing = collapseCssWhitespace(current);
    if (trailing) selectors.push(trailing);
    return selectors;
}

function canonicalizeSelector(selector) {
    const collapsed = collapseCssWhitespace(selector);
    let result = "";
    let parenDepth = 0;
    let bracketDepth = 0;
    let index = 0;
    while (index < collapsed.length) {
        const char = collapsed[index];
        if (char === '"' || char === "'") {
            const quote = char;
            result += char;
            index++;
            while (index < collapsed.length) {
                const inner = collapsed[index];
                result += inner;
                index++;
                if (inner === "\\" && index < collapsed.length) {
                    result += collapsed[index];
                    index++;
                    continue;
                }
                if (inner === quote) break;
            }
            continue;
        }
        if (char === "\\") {
            result += char;
            index++;
            let hexCount = 0;
            while (index < collapsed.length && hexCount < 6 && /[0-9a-fA-F]/.test(collapsed[index])) {
                result += collapsed[index];
                index++;
                hexCount++;
            }
            if (hexCount > 0 && index < collapsed.length && collapsed[index] === " ") {
                result += " ";
                index++;
            } else if (index < collapsed.length) {
                result += collapsed[index];
                index++;
            }
            continue;
        }
        if (char === "(") parenDepth++;
        else if (char === ")" && parenDepth > 0) parenDepth--;
        else if (char === "[") bracketDepth++;
        else if (char === "]" && bracketDepth > 0) bracketDepth--;

        if (parenDepth === 0 && bracketDepth === 0 && (char === ">" || char === "+" || char === "~")) {
            result = result.replace(/ +$/, "");
            result += ` ${char} `;
            index++;
            while (index < collapsed.length && collapsed[index] === " ") index++;
            continue;
        }
        result += char;
        index++;
    }
    return result.trim();
}

function parseDeclarations(rawBody, originLabel) {
    const declarations = [];
    let index = 0;
    const length = rawBody.length;

    while (index < length) {
        while (index < length && /\s/.test(rawBody[index])) index++;
        if (index >= length) break;
        if (rawBody[index] === "/" && rawBody[index + 1] === "*") {
            const commentEnd = rawBody.indexOf("*/", index + 2);
            if (commentEnd === -1) {
                throw new Error(`${originLabel}: unclosed CSS comment inside declaration block`);
            }
            index = commentEnd + 2;
            continue;
        }

        let chunk = "";
        let parenDepth = 0;
        let bracketDepth = 0;
        while (index < length) {
            const char = rawBody[index];
            if (char === "/" && rawBody[index + 1] === "*") {
                const commentEnd = rawBody.indexOf("*/", index + 2);
                if (commentEnd === -1) {
                    throw new Error(`${originLabel}: unclosed CSS comment inside declaration`);
                }
                index = commentEnd + 2;
                chunk += " ";
                continue;
            }
            if (char === '"' || char === "'") {
                const quote = char;
                chunk += char;
                index++;
                let closed = false;
                while (index < length) {
                    const inner = rawBody[index];
                    chunk += inner;
                    index++;
                    if (inner === "\\" && index < length) {
                        chunk += rawBody[index];
                        index++;
                        continue;
                    }
                    if (inner === quote) {
                        closed = true;
                        break;
                    }
                }
                if (!closed) {
                    throw new Error(`${originLabel}: unclosed string literal inside declaration`);
                }
                continue;
            }
            if (char === "\\") {
                chunk += char;
                index++;
                if (index < length) {
                    chunk += rawBody[index];
                    index++;
                }
                continue;
            }
            if (char === "(") parenDepth++;
            else if (char === ")" && parenDepth > 0) parenDepth--;
            else if (char === "[") bracketDepth++;
            else if (char === "]" && bracketDepth > 0) bracketDepth--;

            if (parenDepth === 0 && bracketDepth === 0 && char === ";") {
                index++;
                break;
            }
            chunk += char;
            index++;
        }

        if (!chunk.trim()) continue;
        const colonOffset = chunk.indexOf(":");
        if (colonOffset === -1) {
            throw new Error(`${originLabel}: malformed CSS declaration "${chunk.trim()}"`);
        }
        const property = chunk.slice(0, colonOffset).trim();
        const rawValue = chunk.slice(colonOffset + 1);
        const importantMatch = rawValue.match(/^(.*?)!\s*important\s*$/is);
        const important = Boolean(importantMatch);
        const strippedValue = important ? importantMatch[1] : rawValue;
        const trimmedValue = collapseCssWhitespace(strippedValue);
        // Tailwind v3 space-toggle custom properties rely on a single whitespace token.
        const value = trimmedValue === "" && property.startsWith("--") ? " " : trimmedValue;
        declarations.push({ property, value, important });
    }

    return declarations;
}

function parseImportTarget(prelude, originLabel) {
    const body = prelude.replace(/^@import\b\s*/i, "").trim();
    const quotedMatch = body.match(/^(["'])([^"']+)\1$/);
    if (quotedMatch) return quotedMatch[2];
    const urlMatch = body.match(/^url\(\s*(?:(["'])([^"']+)\1|([^)"'\s]+))\s*\)$/i);
    if (urlMatch) return urlMatch[2] || urlMatch[3];
    throw new Error(`${originLabel}: unsupported @import syntax "${prelude}"`);
}

function parseCssStylesheet(source, originLabel = "stylesheet.css") {
    const nodes = [];
    let index = 0;
    const length = source.length;

    function skipTrivia() {
        while (index < length) {
            if (/\s/.test(source[index])) {
                index++;
                continue;
            }
            if (source[index] === "/" && source[index + 1] === "*") {
                const commentEnd = source.indexOf("*/", index + 2);
                if (commentEnd === -1) {
                    throw new Error(`${originLabel}:${lineNumberAt(source, index)}: unclosed CSS comment`);
                }
                index = commentEnd + 2;
                continue;
            }
            break;
        }
    }

    function readPrelude() {
        let prelude = "";
        let parenDepth = 0;
        let bracketDepth = 0;
        const startOffset = index;

        while (index < length) {
            const char = source[index];
            if (char === "/" && source[index + 1] === "*") {
                const commentEnd = source.indexOf("*/", index + 2);
                if (commentEnd === -1) {
                    throw new Error(`${originLabel}:${lineNumberAt(source, index)}: unclosed CSS comment`);
                }
                index = commentEnd + 2;
                prelude += " ";
                continue;
            }
            if (char === '"' || char === "'") {
                const quote = char;
                prelude += char;
                index++;
                let closed = false;
                while (index < length) {
                    const inner = source[index];
                    prelude += inner;
                    index++;
                    if (inner === "\\" && index < length) {
                        prelude += source[index];
                        index++;
                        continue;
                    }
                    if (inner === quote) {
                        closed = true;
                        break;
                    }
                }
                if (!closed) {
                    throw new Error(`${originLabel}:${lineNumberAt(source, startOffset)}: unclosed string literal`);
                }
                continue;
            }
            if (char === "\\") {
                prelude += char;
                index++;
                if (index < length) {
                    prelude += source[index];
                    index++;
                }
                continue;
            }
            if (char === "}" && parenDepth === 0 && bracketDepth === 0) {
                throw new Error(`${originLabel}:${lineNumberAt(source, index)}: unexpected closing brace`);
            }
            if (char === "(") parenDepth++;
            else if (char === ")" && parenDepth > 0) parenDepth--;
            else if (char === "[") bracketDepth++;
            else if (char === "]" && bracketDepth > 0) bracketDepth--;

            if (parenDepth === 0 && bracketDepth === 0 && (char === "{" || char === ";")) {
                break;
            }
            prelude += char;
            index++;
        }
        return { prelude: prelude.trim(), startOffset };
    }

    function readBlockBody(openOffset) {
        let braceDepth = 1;
        let body = "";
        while (index < length && braceDepth > 0) {
            const char = source[index];
            if (char === "/" && source[index + 1] === "*") {
                const commentEnd = source.indexOf("*/", index + 2);
                if (commentEnd === -1) {
                    throw new Error(`${originLabel}:${lineNumberAt(source, index)}: unclosed CSS comment`);
                }
                index = commentEnd + 2;
                body += " ";
                continue;
            }
            if (char === '"' || char === "'") {
                const quote = char;
                body += char;
                index++;
                let closed = false;
                while (index < length) {
                    const inner = source[index];
                    body += inner;
                    index++;
                    if (inner === "\\" && index < length) {
                        body += source[index];
                        index++;
                        continue;
                    }
                    if (inner === quote) {
                        closed = true;
                        break;
                    }
                }
                if (!closed) {
                    throw new Error(`${originLabel}:${lineNumberAt(source, openOffset)}: unclosed string literal`);
                }
                continue;
            }
            if (char === "\\") {
                body += char;
                index++;
                if (index < length) {
                    body += source[index];
                    index++;
                }
                continue;
            }
            if (char === "{") {
                braceDepth++;
                body += char;
                index++;
                continue;
            }
            if (char === "}") {
                braceDepth--;
                index++;
                if (braceDepth > 0) body += char;
                continue;
            }
            body += char;
            index++;
        }
        if (braceDepth !== 0) {
            throw new Error(`${originLabel}:${lineNumberAt(source, openOffset)}: unclosed CSS block`);
        }
        return body;
    }

    while (index < length) {
        skipTrivia();
        if (index >= length) break;
        const { prelude, startOffset } = readPrelude();
        if (!prelude) {
            throw new Error(`${originLabel}:${lineNumberAt(source, startOffset)}: empty CSS rule prelude`);
        }
        if (index >= length) {
            throw new Error(`${originLabel}:${lineNumberAt(source, startOffset)}: unterminated CSS rule "${prelude}"`);
        }

        const delimiter = source[index];
        if (delimiter === ";") {
            index++;
            if (/^@import\b/i.test(prelude)) {
                nodes.push({
                    type: "import",
                    target: parseImportTarget(prelude, `${originLabel}:${lineNumberAt(source, startOffset)}`)
                });
            } else {
                nodes.push({
                    type: "at-statement",
                    prelude: collapseCssWhitespace(prelude)
                });
            }
            continue;
        }

        const openOffset = index;
        index++;
        const rawBody = readBlockBody(openOffset);
        const locationLabel = `${originLabel}:${lineNumberAt(source, startOffset)}`;

        if (/^@font-face\b/i.test(prelude)) {
            nodes.push({
                type: "font-face",
                prelude: "@font-face",
                declarations: parseDeclarations(rawBody, locationLabel)
            });
            continue;
        }

        if (/^@(?:-webkit-)?keyframes\b/i.test(prelude)) {
            const frameNodes = parseCssStylesheet(rawBody, locationLabel);
            const frames = frameNodes.map((frame) => {
                if (frame.type !== "rule") {
                    throw new Error(`${locationLabel}: unexpected ${frame.type} inside @keyframes`);
                }
                return {
                    selectors: frame.selectors,
                    declarations: frame.declarations
                };
            });
            nodes.push({
                type: "keyframes",
                prelude: collapseCssWhitespace(prelude),
                frames
            });
            continue;
        }

        if (prelude.startsWith("@")) {
            nodes.push({
                type: "at-block",
                prelude: collapseCssWhitespace(prelude),
                rules: parseCssStylesheet(rawBody, locationLabel)
            });
            continue;
        }

        nodes.push({
            type: "rule",
            selectors: splitSelectorList(prelude),
            declarations: parseDeclarations(rawBody, locationLabel)
        });
    }

    return nodes;
}

function formatDeclarationLine(declaration, indent) {
    const suffix = declaration.important ? " !important" : "";
    if (declaration.value === " " && declaration.property.startsWith("--")) {
        return `${indent}${declaration.property}:  ;`;
    }
    return `${indent}${declaration.property}: ${declaration.value}${suffix};`;
}

function formatCssNode(node, indent = "") {
    if (node.type === "import") {
        return `${indent}@import "${node.target}";`;
    }
    if (node.type === "at-statement") {
        return `${indent}${node.prelude};`;
    }
    if (node.type === "font-face") {
        const lines = node.declarations.map((decl) => formatDeclarationLine(decl, `${indent}  `));
        return lines.length > 0 ? `${indent}@font-face {\n${lines.join("\n")}\n${indent}}` : `${indent}@font-face {}`;
    }
    if (node.type === "keyframes") {
        const frames = node.frames.map((frame) => {
            const selectorHeader = `${indent}  ${frame.selectors.join(", ")}`;
            const declLines = frame.declarations.map((decl) => formatDeclarationLine(decl, `${indent}    `));
            return declLines.length > 0
                ? `${selectorHeader} {\n${declLines.join("\n")}\n${indent}  }`
                : `${selectorHeader} {}`;
        });
        return `${indent}${node.prelude} {\n${frames.join("\n\n")}\n${indent}}`;
    }
    if (node.type === "at-block") {
        const children = node.rules.map((child) => formatCssNode(child, `${indent}  `));
        return `${indent}${node.prelude} {\n${children.join("\n\n")}\n${indent}}`;
    }
    const selectorText = node.selectors.map((sel) => `${indent}${sel}`).join(",\n");
    if (node.declarations.length === 0) {
        return `${selectorText} {}`;
    }
    const declLines = node.declarations.map((decl) => formatDeclarationLine(decl, `${indent}  `));
    return `${selectorText} {\n${declLines.join("\n")}\n${indent}}`;
}

function formatCssStylesheet(nodes, headerComment = "") {
    const body = nodes.map((node) => formatCssNode(node)).join("\n\n");
    const prefix = headerComment ? `/* ${headerComment} */\n\n` : "";
    return `${prefix}${body}\n`;
}

function serializeCompactDeclaration(declaration) {
    const suffix = declaration.important ? "!important" : "";
    if (declaration.value === " " && declaration.property.startsWith("--")) {
        return `${declaration.property}: `;
    }
    return `${declaration.property}:${declaration.value}${suffix}`;
}

function serializeCompactNode(node) {
    if (node.type === "import") {
        throw new Error(`Unresolved @import "${node.target}" cannot be emitted into generated styles.css`);
    }
    if (node.type === "at-statement") {
        return `${node.prelude};`;
    }
    if (node.type === "font-face") {
        return `@font-face{${node.declarations.map(serializeCompactDeclaration).join(";")}}`;
    }
    if (node.type === "keyframes") {
        const frames = node.frames.map(
            (frame) => `${frame.selectors.join(",")}{${frame.declarations.map(serializeCompactDeclaration).join(";")}}`
        );
        return `${node.prelude}{${frames.join("")}}`;
    }
    if (node.type === "at-block") {
        return `${node.prelude}{${node.rules.map(serializeCompactNode).join("")}}`;
    }
    return `${node.selectors.join(",")}{${node.declarations.map(serializeCompactDeclaration).join(";")}}`;
}

function serializeCompactCss(nodes) {
    return `${nodes.map(serializeCompactNode).join("\n")}\n`;
}

function canonicalizeNode(node) {
    if (node.type === "import") {
        return { type: "import", target: node.target };
    }
    if (node.type === "at-statement") {
        return { type: "at-statement", prelude: collapseCssWhitespace(node.prelude) };
    }
    if (node.type === "font-face") {
        return {
            type: "font-face",
            prelude: "@font-face",
            declarations: node.declarations.map((decl) => ({
                property: decl.property.startsWith("--") ? decl.property : decl.property.toLowerCase(),
                value: decl.value,
                important: decl.important
            }))
        };
    }
    if (node.type === "keyframes") {
        return {
            type: "keyframes",
            prelude: collapseCssWhitespace(node.prelude),
            frames: node.frames.map((frame) => ({
                selectors: frame.selectors.map(canonicalizeSelector),
                declarations: frame.declarations.map((decl) => ({
                    property: decl.property.startsWith("--") ? decl.property : decl.property.toLowerCase(),
                    value: decl.value,
                    important: decl.important
                }))
            }))
        };
    }
    if (node.type === "at-block") {
        return {
            type: "at-block",
            prelude: collapseCssWhitespace(node.prelude),
            rules: node.rules.map(canonicalizeNode)
        };
    }
    return {
        type: "rule",
        selectors: node.selectors.map(canonicalizeSelector),
        declarations: node.declarations.map((decl) => ({
            property: decl.property.startsWith("--") ? decl.property : decl.property.toLowerCase(),
            value: decl.value,
            important: decl.important
        }))
    };
}

function canonicalizeCssRules(source, originLabel = "stylesheet.css") {
    return parseCssStylesheet(source, originLabel).map(canonicalizeNode);
}

function collectCssFiles(directory, baseDirectory = directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) return collectCssFiles(fullPath, baseDirectory);
        if (!entry.name.endsWith(".css")) return [];
        return [path.relative(baseDirectory, fullPath).replace(/\\/g, "/")];
    });
}

function validateManifestAndSources(sourceDir, manifest) {
    if (!Array.isArray(manifest) || manifest.length === 0) {
        throw new Error("Stylesheet manifest must be a non-empty ordered array");
    }

    const allowedLayers = new Set(ALLOWED_LAYERS);
    const seenPaths = new Set();
    for (const entry of manifest) {
        if (!entry || typeof entry.path !== "string" || !entry.path.endsWith(".css")) {
            throw new Error(`Invalid stylesheet manifest path: ${entry?.path || "missing"}`);
        }
        if (
            entry.path === "index.css" ||
            entry.path.startsWith("/") ||
            entry.path.includes("..") ||
            entry.path.includes("\\")
        ) {
            throw new Error(`Stylesheet manifest path must be a normalized relative path: ${entry.path}`);
        }
        if (seenPaths.has(entry.path)) {
            throw new Error(`Duplicate stylesheet manifest entry: ${entry.path}`);
        }
        seenPaths.add(entry.path);

        const topSegment = entry.path.split("/")[0];
        if (!allowedLayers.has(entry.layer) || topSegment !== entry.layer) {
            throw new Error(`Stylesheet ${entry.path} must declare matching top-level layer "${topSegment}"`);
        }
        if (typeof entry.owner !== "string" || entry.owner.trim().length === 0) {
            throw new Error(`Stylesheet ${entry.path} must declare an owner`);
        }
        if (typeof entry.description !== "string" || entry.description.trim().length === 0) {
            throw new Error(`Stylesheet ${entry.path} must declare a description`);
        }
        if (!Array.isArray(entry.scopeIds) || entry.scopeIds.some((scopeId) => !/^[0-9a-f]{8}$/.test(scopeId))) {
            throw new Error(`Stylesheet ${entry.path} has invalid Vue scopeIds metadata`);
        }
    }

    const indexFile = path.join(sourceDir, "index.css");
    if (!fs.statSync(indexFile, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Missing stylesheet entry chain: ${indexFile}`);
    }
    const indexNodes = parseCssStylesheet(fs.readFileSync(indexFile, "utf8"), "index.css");
    if (indexNodes.some((node) => node.type !== "import")) {
        throw new Error("index.css must contain only ordered @import statements");
    }
    const importedPaths = indexNodes.map((node) => node.target.replace(/^\.\//, ""));
    const manifestPaths = manifest.map((entry) => entry.path);
    if (
        importedPaths.length !== manifestPaths.length ||
        importedPaths.some((item, position) => item !== manifestPaths[position])
    ) {
        throw new Error("index.css @import order is out of sync with manifest.js");
    }

    const diskFiles = collectCssFiles(sourceDir)
        .filter((relative) => relative !== "index.css")
        .sort();
    const expectedSorted = [...manifestPaths].sort();
    const missingFiles = expectedSorted.filter((item) => !diskFiles.includes(item));
    const orphanFiles = diskFiles.filter((item) => !seenPaths.has(item));
    if (missingFiles.length > 0) {
        throw new Error(`Missing stylesheets declared in manifest: ${missingFiles.join(", ")}`);
    }
    if (orphanFiles.length > 0) {
        throw new Error(`Unowned orphan stylesheets found on disk: ${orphanFiles.join(", ")}`);
    }
}

function validateLeafNodes(entry, nodes) {
    const declaredScopes = new Set(entry.scopeIds);
    for (const node of nodes) {
        if (node.type === "import") {
            throw new Error(
                `${entry.path}: nested @import is not allowed in owned stylesheets; register files in manifest.js and index.css`
            );
        }
        const serialized = serializeCompactNode(node);
        for (const urlMatch of serialized.matchAll(/url\(\s*(?:(["'])([^"']+)\1|([^)"'\s]+))\s*\)/gi)) {
            const rawUrl = urlMatch[2] || urlMatch[3] || "";
            if (/^(?:https?:|\/\/)/i.test(rawUrl)) {
                throw new Error(`${entry.path}: external network asset URL "${rawUrl}" is prohibited in renderer CSS`);
            }
        }
        const foundScopes = new Set(Array.from(serialized.matchAll(/data-v-([0-9a-f]{8})/g), (match) => match[1]));
        for (const scopeId of foundScopes) {
            if (!declaredScopes.has(scopeId)) {
                throw new Error(
                    `${entry.path}: undeclared Vue scope ID data-v-${scopeId} (expected: ${[...declaredScopes].join(", ") || "none"})`
                );
            }
        }
    }
}

function resolveStyleBuildPaths(options = {}) {
    const root = path.resolve(options.root || repositoryRoot);
    const env = options.env || process.env;
    const buildRoot = path.resolve(options.buildRoot || env.CFW_BUILD_ROOT || path.join(root, "app/build"));
    const sourceDir = path.resolve(options.sourceDir || path.join(root, "app/main/src/renderer/styles"));
    const outputDir = path.join(buildRoot, "generated/renderer");
    const outputPath = path.resolve(options.outputPath || path.join(outputDir, "styles.css"));
    if (!options.outputPath) {
        const expectedPrefix = `${path.join(buildRoot, "generated")}${path.sep}`;
        if (!outputPath.startsWith(expectedPrefix)) {
            throw new Error(`Refusing to write stylesheet outside generated build directory: ${outputPath}`);
        }
    }
    return { root, buildRoot, sourceDir, outputDir, outputPath };
}

function writeFileAtomically(targetPath, content) {
    const directory = path.dirname(targetPath);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryPath = path.join(
        directory,
        `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
    );
    try {
        fs.writeFileSync(temporaryPath, content, "utf8");
        fs.renameSync(temporaryPath, targetPath);
    } catch (error) {
        fs.rmSync(temporaryPath, { force: true });
        throw error;
    }
}

function buildStyles(options = {}) {
    const paths = resolveStyleBuildPaths(options);
    const manifest = options.manifest || STYLE_MANIFEST;
    validateManifestAndSources(paths.sourceDir, manifest);

    const compiledNodes = [];
    const inputs = [
        path.relative(paths.root, path.join(paths.sourceDir, "manifest.js")).replace(/\\/g, "/"),
        path.relative(paths.root, path.join(paths.sourceDir, "index.css")).replace(/\\/g, "/")
    ];

    for (const entry of manifest) {
        const fullPath = path.join(paths.sourceDir, entry.path);
        const source = fs.readFileSync(fullPath, "utf8");
        const nodes = parseCssStylesheet(source, entry.path);
        if (nodes.length === 0) {
            throw new Error(`${entry.path}: owned stylesheet must contain at least one CSS rule`);
        }
        validateLeafNodes(entry, nodes);
        compiledNodes.push(...nodes);
        inputs.push(path.relative(paths.root, fullPath).replace(/\\/g, "/"));
    }

    const css = serializeCompactCss(compiledNodes);
    const bytes = Buffer.byteLength(css, "utf8");
    const sha256 = crypto.createHash("sha256").update(css, "utf8").digest("hex");

    if (options.write !== false) {
        writeFileAtomically(paths.outputPath, css);
    }

    return {
        outputPath: paths.outputPath,
        buildRoot: paths.buildRoot,
        sourceDir: paths.sourceDir,
        css,
        bytes,
        sha256,
        ruleCount: compiledNodes.length,
        fileCount: manifest.length,
        inputs
    };
}

if (require.main === module) {
    try {
        const summary = buildStyles();
        console.log(
            `Renderer styles: built ${summary.ruleCount} rules from ${summary.fileCount} owned stylesheets (${summary.bytes} bytes)`
        );
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
    }
}

module.exports = {
    buildStyles,
    parseCssStylesheet,
    canonicalizeCssRules,
    formatCssStylesheet,
    serializeCompactCss,
    resolveStyleBuildPaths
};
