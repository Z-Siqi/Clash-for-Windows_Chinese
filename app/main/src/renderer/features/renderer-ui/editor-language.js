// @ts-check
"use strict";
const { builtinProxyTargets, builtinGroupMembers } = require("../../../shared/core/clash-core/core-capabilities");

/** @typedef {{status:number,data:Record<string,{prefix:string,body:string|string[]}>}} Snippets */
/**
 * @param {{
 *     monaco: typeof import("monaco-editor");
 *     getCoreType?: () => unknown;
 *     publicContent: { getSnippets: (name: string) => Promise<unknown> };
 *     providerFiles: {
 *         findCache: (hash: string) => Promise<unknown>;
 *         revealCache: (hash: string) => Promise<unknown>;
 *     };
 *     hashText: (text: string) => string;
 *     showMessageBox: (options: { title: string; message: string }) => unknown;
 *     clipboard: { writeText: (text: string) => unknown };
 *     labels: ReturnType<typeof import("../../../shared/core/i18n/language").createTranslator>;
 * }} dependencies
 */
function installEditorLanguage({
    monaco,
    publicContent,
    providerFiles,
    hashText,
    showMessageBox,
    clipboard,
    labels,
    getCoreType
}) {
    /** @type {Map<string,number>} */
    const scrollPositions = new Map();
    /** @type {import("monaco-editor").IDisposable[]} */
    const registrations = [];
    let disposed = false;
    const kinds = monaco.languages.CompletionItemKind;
    const insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
    /** @param {string} source @param {import("monaco-editor").IRange} range @param {string} section */
    async function suggestions(source, range, section) {
        try {
            const groups = source.split(/\r?\n/).reduce(
                (items, line) => {
                    const match = line.match(/name:\s"?(.+?)"?$/);
                    if (match?.[1] && !items.includes(match[1])) items.push(match[1]);
                    return items;
                },
                section === "proxy-groups" ? builtinGroupMembers(getCoreType?.()) : builtinProxyTargets(getCoreType?.())
            );
            /** @param {string} name */
            const fetch = (name) => /** @type {Promise<Snippets>} */ (publicContent.getSnippets(name));
            const offline = { status: 0, data: {} };
            let response = await fetch(section).catch(() => offline);
            if (response.status !== 200 && response.status !== 0) response = await fetch("top").catch(() => offline);
            const snippets = response.status === 200 ? response.data : {};
            const items = Object.values(snippets).map((snippet) => {
                const body = typeof snippet.body === "string" ? snippet.body : snippet.body?.join("\n");
                return {
                    label: snippet.prefix,
                    kind: kinds.Snippet,
                    insertText:
                        section === "rules"
                            ? body.replace(/\:policy/g, `|${groups.join(",").replace(/\|/g, "\\\\")}|`)
                            : body,
                    insertTextRules,
                    range
                };
            });
            return ["rules", "proxy-groups"].includes(section)
                ? [
                      ...items,
                      ...groups.map((label) => ({
                          label,
                          kind: kinds.Keyword,
                          insertText: label,
                          range,
                          insertTextRules
                      }))
                  ]
                : items;
        } catch (_error) {
            return [];
        }
    }
    function disposeRegistrations() {
        disposed = true;
        for (const registration of registrations.splice(0)) {
            try {
                registration?.dispose();
            } catch (_error) {
                /* Continue releasing the remaining Monaco registrations. */
            }
        }
        scrollPositions.clear();
    }
    try {
        registrations.push(
            monaco.languages.registerCompletionItemProvider("yaml", {
                async provideCompletionItems(model, position) {
                    const prefix = model.getValueInRange({
                        startLineNumber: 1,
                        startColumn: 1,
                        endLineNumber: position.lineNumber,
                        endColumn: position.column
                    });
                    const word = model.getWordUntilPosition(position);
                    const range = {
                        startLineNumber: position.lineNumber,
                        endLineNumber: position.lineNumber,
                        startColumn: word.startColumn,
                        endColumn: word.endColumn
                    };
                    const sections = [...`\n${prefix}`.matchAll(/\n(\S+?)\s*:/g)];
                    const section =
                        word.startColumn === 1 || !sections.length ? "top" : sections[sections.length - 1][1];
                    const items = disposed ? [] : await suggestions(model.getValue(), range, section);
                    return { suggestions: disposed ? [] : items };
                }
            })
        );
        registrations.push(
            monaco.languages.registerCodeLensProvider("yaml", {
                async provideCodeLenses(model) {
                    const lenses = [];
                    for (let line = 1; line <= model.getLineCount(); line++) {
                        const match = model.getLineContent(line).match(/url:\s(.+?)$/);
                        if (!match) continue;
                        const url = match[1].replace(/^[" ']+|[" ']+$/g, "");
                        const hash = hashText(url);
                        if (disposed) break;
                        const kind = await providerFiles.findCache(hash);
                        if (disposed) break;
                        lenses.push({
                            range: { startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: 1 },
                            id: String(line),
                            command: kind
                                ? { id: "openFile", title: labels.showActualFile(), arguments: [hash] }
                                : { id: "copyURLMD5", title: labels.copyURLAndMD5(), arguments: [hash] }
                        });
                    }
                    return {
                        lenses: disposed ? [] : lenses,
                        dispose() {
                            /* These lenses hold only plain data; registrations own disposable editor resources. */
                        }
                    };
                }
            })
        );
        registrations.push(
            monaco.editor.registerCommand("openFile", async (_commandContext, hash) => {
                if (!disposed) await providerFiles.revealCache(hash);
            })
        );
        registrations.push(
            monaco.editor.registerCommand("copyURLMD5", async (_commandContext, hash) => {
                if (disposed) return;
                clipboard.writeText(`${hash}.yaml`);
                showMessageBox({ title: labels.md5Copied(), message: `MD5: ${hash}` });
            })
        );
    } catch (error) {
        disposeRegistrations();
        throw error;
    }
    return {
        dispose() {
            disposeRegistrations();
        },
        saveScrollPosition: /** @param {string} key @param {number} value */ (key, value) =>
            scrollPositions.set(key, value),
        getScrollPosition: /** @param {string} key */ (key) => scrollPositions.get(key) || 0
    };
}

module.exports = { installEditorLanguage };
