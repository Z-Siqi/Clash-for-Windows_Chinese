"use strict";

const fs = require("node:fs");
const path = require("node:path");
const prettier = require("prettier");
const { parse } = require("@babel/parser");

const root = path.resolve(__dirname, "..");

function sourceFiles(directory, repository = root) {
    return fs.readdirSync(path.join(repository, directory), { withFileTypes: true }).flatMap((entry) => {
        const file = `${directory}/${entry.name}`;
        if (entry.isDirectory()) return file === "scripts/refactor" ? [] : sourceFiles(file, repository);
        return file.endsWith(".js") || file.endsWith(".d.ts") || file.endsWith(".template.html") ? [file] : [];
    });
}

function checkTypePolicy(file, source) {
    const comments = parse(source, { sourceType: "unambiguous" }).comments;
    const checked = comments.some(
        (comment) => comment.type === "CommentLine" && comment.start < 256 && comment.value.trim() === "@ts-check"
    );
    const failures = [];
    if (!checked) failures.push(`${file}: application modules must start with // @ts-check`);
    if (comments.some((comment) => /@ts-(?:ignore|nocheck|expect-error)\b/.test(comment.value)))
        failures.push(`${file}: source must not suppress type diagnostics`);
    for (const comment of comments.filter(
        (comment) => comment.type === "CommentBlock" && comment.value.startsWith("*")
    )) {
        if (/\{[^}]*\bany\b[^}]*\}/.test(comment.value))
            failures.push(`${file}: describe boundary values with unknown and narrow them, not any`);
    }
    return failures;
}

async function checkQuality({ mode = "all", repository = root } = {}) {
    const files = [
        ...sourceFiles("app/main/src", repository),
        ...sourceFiles("scripts", repository),
        ...sourceFiles("app/test", repository),
        ...sourceFiles("types", repository)
    ];
    const failures = [];
    let checkedTypes = 0;
    let templates = 0;
    for (const file of files) {
        const source = fs.readFileSync(path.join(repository, file), "utf8").replace(/\r\n/g, "\n");
        if (mode !== "types") {
            const options = await prettier.resolveConfig(path.join(repository, file));
            const formatted = await prettier.format(source, { ...options, filepath: file });
            if (source !== formatted) failures.push(`${file}: run Prettier to format this file`);
        }
        if (file.endsWith(".template.html")) {
            if (mode !== "format") {
                const { VueTemplateCompiler } = require("./build/vue-templates");
                new VueTemplateCompiler({ root: repository }).compileFile(path.join(repository, file));
                templates++;
            }
            continue;
        }
        if (mode === "format" || !file.startsWith("app/main/src/") || !file.endsWith(".js")) continue;
        failures.push(...checkTypePolicy(file, source));
        checkedTypes++;
    }
    if (failures.length) throw new Error(failures.join("\n"));
    if (mode !== "format") console.log(`Strict checked JS: ${checkedTypes}. Compiled templates: ${templates}.`);
}

if (require.main === module)
    checkQuality({ mode: process.argv[2] || "all" }).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });

module.exports = { checkQuality, checkTypePolicy, sourceFiles };
