// @ts-check
"use strict";

const MAX_REFERENCES = 4096;
const MAX_EXPANSION = 2 * 1024 * 1024;

/**
 * Large profiles commonly reuse one set of node or group defaults. Keep the
 * parser's ordinary alias guard. Only retry a count error for a bounded set
 * of independent aliases whose source spans fit the expansion budget.
 * @template Result
 * @param {{parse:(source:string,options:{merge:boolean,prettyErrors?:boolean,strict?:boolean,schema?:string})=>Result} & Partial<Pick<typeof import("yaml"),"parseDocument"|"visit">>} yaml
 * @param {string} source
 * @param {{merge?:boolean,prettyErrors?:boolean,strict?:boolean,schema?:string}} [options]
 * @returns {Result}
 */
function parseProfileYaml(yaml, source, options) {
    const settings = { merge: true, ...options };
    try {
        return yaml.parse(source, settings);
    } catch (error) {
        if (
            !(error instanceof ReferenceError) ||
            !/Excessive alias count/.test(error.message) ||
            !yaml.parseDocument ||
            !yaml.visit
        )
            throw error;
        const document = yaml.parseDocument(source, settings);
        if (document.errors.length) throw error;
        return /** @type {Result} */ (boundedAliasValues(yaml.visit, document, error));
    }
}

/** @param {typeof import("yaml").visit} visit @param {import("yaml").Document.Parsed} document @param {unknown} error */
function boundedAliasValues(visit, document, error) {
    if (!(error instanceof ReferenceError) || !/Excessive alias count/.test(error.message)) throw error;
    /** @type {Map<string,number>} */
    const anchors = new Map();
    let references = 0;
    let remaining = MAX_EXPANSION;
    visit(document, {
        Value(_key, node) {
            if (node.anchor && node.range) {
                if (++references > MAX_REFERENCES) throw error;
                anchors.set(node.anchor, node.range[1] - node.range[0]);
            }
        },
        Alias(_key, node, parents) {
            // Never raise the limit on nested or recursive alias graphs.
            for (const parent of parents) if ("anchor" in parent && parent.anchor) anchors.delete(parent.anchor);
            const units = anchors.get(node.source);
            if (!units || ++references > MAX_REFERENCES) throw error;
            remaining -= units;
            if (remaining < 0) throw error;
        }
    });
    return document.toJS({ maxAliasCount: MAX_REFERENCES });
}

/** @param {typeof import("yaml")} yaml @param {string} source */
function profileSourceTree(yaml, source) {
    const document = yaml.parseDocument(source, { merge: true, keepSourceTokens: true });
    if (document.errors.length) throw document.errors[0];
    try {
        return { document, value: document.toJS() };
    } catch (error) {
        return { document, value: boundedAliasValues(yaml.visit, document, error) };
    }
}

module.exports = { parseProfileYaml, profileSourceTree };
