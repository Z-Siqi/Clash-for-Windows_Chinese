// @ts-check
"use strict";

const { parseProfileYaml, profileSourceTree } = require("../../../shared/core/clash-core/profile-yaml");

/** @typedef {typeof import("yaml")} Yaml */
/** @typedef {import("yaml").ParsedNode} Node */
/** @typedef {import("yaml").CST.CollectionItem} Item */
/** @typedef {import("yaml").CST.FlowCollection | import("yaml").CST.BlockMap | import("yaml").CST.BlockSequence} Collection */
/** @typedef {Record<string, unknown>} Mapping */
/** @typedef {{index: number, text: string}} Entry */

/** @param {unknown} value @returns {value is Mapping} */
function mapping(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} left @param {unknown} right @param {WeakMap<object,WeakSet<object>>} [seen] @returns {boolean} */
function same(left, right, seen = new WeakMap()) {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) !== Array.isArray(right) || !mappingOrList(left) || !mappingOrList(right)) return false;
    if (left instanceof Date || right instanceof Date)
        return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
    if (seen.get(left)?.has(right)) return true;
    if (!seen.has(left)) seen.set(left, new WeakSet());
    seen.get(left)?.add(right);
    if (Array.isArray(left) && Array.isArray(right))
        return left.length === right.length && left.every((item, index) => same(item, right[index], seen));
    if (!mapping(left) || !mapping(right)) return false;
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every((key) => Object.hasOwn(right, key) && same(left[key], right[key], seen))
    );
}

/** @param {unknown} value @returns {value is object} */
function mappingOrList(value) {
    return !!value && typeof value === "object";
}

// Match named entries and exact rule/member strings before pairing replacements.
// This keeps comments on the moved entry and avoids a quadratic diff of large lists.
/** @param {unknown[]} before @param {unknown[]} after */
function matchItems(before, after) {
    /** @param {unknown} item */
    const identity = (item) => (mapping(item) && typeof item.name === "string" ? item.name : item);
    /** @type {Map<unknown,number[]>} */
    const positions = new Map();
    for (let index = before.length - 1; index >= 0; index--) {
        const key = identity(before[index]);
        if (!positions.has(key)) positions.set(key, []);
        positions.get(key)?.push(index);
    }
    const matches = after.map((item) => positions.get(identity(item))?.pop());
    const used = new Set(matches);
    let next = 0;
    return matches.map((index) => {
        if (index !== undefined) return index;
        while (used.has(next)) next++;
        return next < before.length ? next++ : -1;
    });
}

/** @param {import("yaml").CST.SourceToken[]|undefined} tokens */
function text(tokens) {
    return tokens?.map((token) => token.source).join("") || "";
}

/** @param {string} body @param {string} original @param {string} newline */
function ending(body, original, newline) {
    if (body.endsWith("\n") === original.endsWith("\n")) return body;
    return original.endsWith("\n") ? body + newline : body.replace(/\r?\n$/, "");
}

class ProfileSource {
    #yaml;
    #newline;
    #document;
    /** @type {Map<string,unknown>} */
    #changedAnchors = new Map();
    /** @param {Yaml} yaml @param {string} source @param {import("yaml").Document.Parsed} document */
    constructor(yaml, source, document) {
        this.#document = document;
        this.#yaml = yaml;
        this.#newline = source.match(/\r?\n/)?.[0] || "\n";
    }

    // Only a new value is encoded. Existing tokens carry the exact quoting,
    // separators, indentation, inline comments and mixed line endings.
    /** @param {unknown} value @param {boolean} flow @param {Node|null} [node] */
    #fragment(value, flow, node) {
        const style = this.#yaml.isScalar(node) ? node.type : undefined;
        const quoted = style === "QUOTE_SINGLE" || style === "QUOTE_DOUBLE";
        const multiline = typeof value === "string" && /[\r\n]/.test(value);
        const result = this.#yaml
            .stringify(value, {
                aliasDuplicateObjects: false,
                lineWidth: 0,
                compat: "yaml-1.1",
                collectionStyle: flow ? "flow" : "block",
                flowCollectionPadding: false,
                defaultStringType: multiline ? "QUOTE_DOUBLE" : quoted ? style : "PLAIN",
                blockQuote: false
            })
            .replace(/\n$/, "");
        // Nested multiline strings in flow collections need escaped newlines.
        if (flow && result.includes("\n")) return JSON.stringify(value);
        return result.replace(/\n/g, this.#newline);
    }

    /** @param {Node} node @param {unknown} before @param {unknown} after @param {boolean} flow @returns {string} */
    render(node, before, after, flow) {
        const yaml = this.#yaml;
        const token = node.srcToken;
        if (!token) throw Error("Missing profile source token");
        const raw = yaml.CST.stringify(token);
        const unchanged = same(before, after);
        if (yaml.isAlias(node)) {
            const expected = this.#changedAnchors.has(node.source) ? this.#changedAnchors.get(node.source) : before;
            if (same(expected, after)) return raw;
        } else {
            if (node.anchor) {
                if (unchanged) this.#changedAnchors.delete(node.anchor);
                else this.#changedAnchors.set(node.anchor, after);
            }
            if (unchanged && (yaml.isScalar(node) || !this.#changedAnchors.size || !/[&*]/.test(raw))) return raw;
        }
        if (yaml.isMap(node) && mapping(before) && mapping(after)) return this.#map(node, before, after, raw);
        if (yaml.isSeq(node) && Array.isArray(before) && Array.isArray(after))
            return this.#sequence(node, before, after, raw);
        if (token.type === "block-scalar" && typeof after === "string") {
            yaml.CST.setScalarValue(token, after, { afterKey: true });
            return ending(yaml.CST.stringify(token).replace(/\r?\n/g, this.#newline), raw, this.#newline);
        }
        const value = this.#fragment(after, flow || mappingOrList(after), node);
        if (token.type === "block-map" || token.type === "block-seq") return ending(value, raw, this.#newline);
        const suffix =
            token.type === "flow-collection"
                ? text(token.end.slice(1))
                : token.type === "block-scalar"
                  ? token.props
                        .slice(1)
                        .map((part) => yaml.CST.stringify(part))
                        .join("")
                  : "end" in token
                    ? text(token.end)
                    : "";
        return value + suffix;
    }

    /** @param {Item} item @param {Node|null} node @param {unknown} before @param {unknown} after @param {boolean} flow */
    #item(item, node, before, after, flow) {
        const head = this.#yaml.CST.stringify({ ...item, value: undefined });
        if (!item.value || !node?.srcToken) {
            if (same(before, after)) return head;
            // An empty "key: # note" has no scalar token. Insert before trivia.
            const end = item.sep || item.start;
            const mark = end.findIndex((part) => part.type === "map-value-ind" || part.type === "seq-item-ind");
            if (mark < 0) throw Error("Missing empty profile value");
            const suffix = text(end.slice(mark + 1));
            return head.slice(0, head.length - suffix.length) + " " + this.#fragment(after, true) + suffix;
        }
        const body = this.render(node, before, after, flow);
        return (/^\r?\n/.test(body) ? head.replace(/\n +$/, "\n") : head) + body;
    }

    /** @param {Node|null} node */
    #removed(node) {
        if (!node) return;
        this.#yaml.visit(node, {
            Value: (_key, child) => {
                if (child.anchor) this.#changedAnchors.set(child.anchor, undefined);
            }
        });
    }

    /** @param {Node|null} node @param {Set<string>} removed @param {Set<Node>} [visited] @returns {boolean} */
    #mergeAffected(node, removed, visited = new Set()) {
        if (!node || visited.has(node)) return false;
        visited.add(node);
        const yaml = this.#yaml;
        if (yaml.isAlias(node)) {
            if (this.#changedAnchors.has(node.source)) return true;
            if (!removed.size) return false;
            const source = node.resolve(this.#document);
            return !source || this.#mergeAffected(/** @type {Node} */ (source), removed, visited);
        }
        if (yaml.isSeq(node)) return node.items.some((child) => this.#mergeAffected(child, removed, visited));
        return (
            yaml.isMap(node) &&
            node.items.some(
                (pair) =>
                    yaml.isScalar(pair.key) &&
                    (typeof pair.key.value === "symbol"
                        ? this.#mergeAffected(pair.value, removed, visited)
                        : removed.has(String(pair.key.value)))
            )
        );
    }

    /** @param {import("yaml").YAMLMap.Parsed} node @param {Mapping} before @param {Mapping} after @param {string} raw */
    #map(node, before, after, raw) {
        const token = node.srcToken;
        if (!token) throw Error("Missing profile mapping");
        const flow = token.type === "flow-collection";
        const keys = node.items.map((pair) => {
            if (!this.#yaml.isScalar(pair.key)) throw Error("Unsupported profile mapping key");
            return typeof pair.key.value === "symbol" ? null : String(pair.key.value);
        });
        const explicit = new Set(keys);
        const merge = node.items[keys.indexOf(null)]?.value;
        const merged = explicit.has(null);
        // When a previous row is itself the template, compare inherited
        // values against the updated anchor. An overridden name does not
        // require detaching the merge, even when the template is renamed.
        const updated = this.#yaml.isAlias(merge) ? this.#changedAnchors.get(merge.source) : undefined;
        const defaults = mapping(updated) ? updated : before;
        // Inherited fields are changed with local overrides. If a field must
        // disappear, a merge would bring it back: detach just this mapping.
        const removed = new Set(Object.keys(before).filter((key) => !Object.hasOwn(after, key)));
        const detach =
            merged &&
            (mapping(updated)
                ? Object.keys(updated).some((name) => !Object.hasOwn(after, name))
                : node.items.some((pair, index) => keys[index] === null && this.#mergeAffected(pair.value, removed)));
        /** @type {Entry[]} */
        const entries = [];
        for (const [index, pair] of node.items.entries()) {
            const key = keys[index];
            const item = token.items[index];
            if (key === null) {
                if (!detach) entries.push({ index, text: this.#yaml.CST.stringify(item) });
                else {
                    const inherited = Object.fromEntries(
                        Object.entries(after).filter(([name]) => !explicit.has(name) && Object.hasOwn(before, name))
                    );
                    entries.push({ index, text: this.#item(item, pair.value, before, inherited, flow) });
                }
            } else if (Object.hasOwn(after, key)) {
                entries.push({ index, text: this.#item(item, pair.value, before[key], after[key], flow) });
            } else this.#removed(pair.value);
        }
        for (const [key, value] of Object.entries(after)) {
            if (explicit.has(key)) continue;
            if (
                merged &&
                (detach ? Object.hasOwn(before, key) : Object.hasOwn(defaults, key) && same(defaults[key], value))
            )
                continue;
            const name = this.#fragment(key, true);
            entries.push({ index: -1, text: name + ": " + this.#fragment(value, true) });
        }
        return this.#join(token, entries, node.items.length, raw, "{}");
    }

    /** @param {import("yaml").YAMLSeq.Parsed} node @param {unknown[]} before @param {unknown[]} after @param {string} raw */
    #sequence(node, before, after, raw) {
        const token = node.srcToken;
        if (!token || node.items.length !== before.length) throw Error("Missing profile sequence");
        const flow = token.type === "flow-collection";
        const matches = matchItems(before, after);
        const retained = new Set(matches);
        const moved = raw.includes("&") && matches.some((index, position) => index >= 0 && index !== position);
        node.items.forEach((child, index) => {
            // A reordered alias may now precede its definition. Remember
            // its original value until the anchor is emitted again.
            if (moved || !retained.has(index)) this.#removed(child);
        });
        const blockItems = !flow && token.items.some((item) => item.value?.type === "block-map");
        const entries = matches.map((index, position) => {
            const value = after[position];
            if (index >= 0)
                return { index, text: this.#item(token.items[index], node.items[index], before[index], value, flow) };
            const serialized = flow
                ? this.#fragment(value, true)
                : mapping(value) && !blockItems
                  ? "- " + this.#fragment(value, true)
                  : this.#fragment([value], false);
            const indent = " ".repeat(token.indent);
            return { index, text: serialized.replace(/\n/g, "\n" + indent) };
        });
        return this.#join(token, entries, node.items.length, raw, "[]");
    }

    /** @param {import("yaml").CST.FlowCollection} token @param {Entry[]} entries @param {number} count */
    #flow(token, entries, count) {
        // A comment after a comma belongs to the previous value, even though
        // the parser stores it at the start of the following item. A final
        // comment without a comma is stored at the end of the value instead.
        const starts = token.items.map((item) => text(item.start));
        /** @type {string[]} */
        const notes = [];
        const leading = starts.map((start, index) => {
            if (!index || !start.startsWith(",")) return start;
            const note = start.match(/^,([ \t]+#[^\r\n]*)/)?.[1] ?? "";
            notes[index - 1] = note;
            return start.slice(1 + note.length);
        });
        const last = token.items[count - 1]?.value;
        const end = last && "end" in last ? text(last.type === "flow-collection" ? last.end.slice(1) : last.end) : "";
        const finalNote = end.match(/^[ \t]*#[^\r\n]*/)?.[0] ?? "";
        const padding = end.slice(finalNote.length);
        if (finalNote) notes[count - 1] = finalNote;
        const comma = count > 0 && starts[count]?.startsWith(",");
        const line = this.#newline + " ".repeat(token.indent + 2);
        let opening = leading[0] ?? "";
        let closing = padding + (leading[count] ?? "");
        if (!count && opening.includes("\n")) {
            closing = opening.match(/\r?\n[ \t]*$/)?.[0] || this.#newline;
            opening += "  ";
        }
        const between =
            leading.slice(1, count).find((value) => /^\s*$/.test(value)) ?? opening.match(/\r?\n[ \t]*$/)?.[0] ?? " ";

        // Keep whole comment lines even if the following value is deleted.
        const kept = new Set(entries.map(({ index }) => index));
        let gap = "";
        for (let index = 1; index < count; index++) {
            if (!kept.has(index)) {
                if (leading[index].includes("#")) gap += leading[index].trimEnd();
            } else if (gap) {
                leading[index] = gap + leading[index];
                gap = "";
            }
        }
        let body = opening;
        for (const [position, entry] of entries.entries()) {
            const { index } = entry;
            const prefix = index > 0 ? leading[index] : between;
            if (position || (index > 0 && prefix.includes("#"))) body += prefix;
            const trim = index === count - 1 && index >= 0 ? end.length : 0;
            body += entry.text.slice(starts[index]?.length ?? 0, trim ? -trim : undefined);
            if (position < entries.length - 1 || comma) body += ",";
            if (notes[index]) {
                const next = entries[position + 1];
                const following = !next ? closing : next.index > 0 ? leading[next.index] : between;
                body += notes[index] + (following.includes("\n") ? "" : line);
            }
        }
        if (gap) body += gap + this.#newline;
        return body + closing;
    }

    /** @param {Collection} token @param {Entry[]} entries @param {number} count @param {string} raw @param {string} empty */
    #join(token, entries, count, raw, empty) {
        const flow = token.type === "flow-collection";
        const indent = " ".repeat(token.indent);
        const tail = token.items
            .slice(count)
            .map((item) => this.#yaml.CST.stringify(item))
            .join("");
        const bracketed = (/** @type {string} */ body) =>
            token.type === "flow-collection" ? token.start.source + body + text(token.end) : body;
        if (entries.length === count && entries.every((entry, index) => entry.index === index))
            return bracketed(entries.map((entry) => entry.text).join("") + tail);
        if (!flow && entries.length === count && entries.every((entry) => entry.index >= 0)) {
            // A pure reorder keeps the gaps at their original positions,
            // including the absence of a final newline.
            return (
                entries
                    .map((entry, position) => {
                        const slot = this.#yaml.CST.stringify(token.items[position]);
                        return (slot.match(/^\s*/)?.[0] || "") + entry.text.trim() + (slot.match(/\s*$/)?.[0] || "");
                    })
                    .join("") + tail
            );
        }

        if (token.type === "flow-collection") return bracketed(this.#flow(token, entries, count));

        // Retain standalone comments and blank lines even if the item below
        // them was removed. Inline comments travel with retained items.
        const kept = new Set(entries.map((entry) => entry.index));
        /** @type {Map<number,string>} */
        const gaps = new Map();
        let gap = "";
        for (let index = 0; index < count; index++) {
            if (!kept.has(index)) {
                const start = token.items[index].start;
                const end = start.map((part) => part.type).lastIndexOf("newline");
                if (end >= 0) gap += text(start.slice(0, end + 1).filter((part) => part.type !== "comma"));
            } else if (gap) {
                gaps.set(index, gap);
                gap = "";
            }
        }
        // The previous item's trailing comment may own the next line's
        // indentation. Reassign just that indentation when the order changes.
        const parts = entries.map(({ index, text: content }, position) => {
            let body = (gaps.get(index) || "") + content;
            if (body.startsWith(indent)) body = body.slice(indent.length);
            if (position && !/^\r?\n/.test(body)) body = indent + body;
            return body.replace(/\n +$/, "\n");
        });
        if (!parts.length) parts.push((token.indent === 0 ? "  " : "") + empty);
        let result = parts
            .map((part, index) => (index && !parts[index - 1].endsWith("\n") ? this.#newline + part : part))
            .join("");
        if ((gap || tail) && !result.endsWith("\n")) result += this.#newline;
        if (!raw.endsWith("\n") && !tail && !gap.trim()) gap = "";
        result += gap + tail;
        const trailingIndent = raw.match(/\n( +)$/)?.[1];
        if (trailingIndent) return result.replace(/\n *$/, "\n" + trailingIndent);
        return ending(result, raw, this.#newline);
    }
}

// The rule view represents a null branch as an editable empty list.
/** @param {Mapping} before @param {Mapping} after */
function preserveEmptyBranches(before, after) {
    const original = before["sub-rules"],
        next = after["sub-rules"];
    if (!mapping(original) || !mapping(next)) return after;
    const branches = { ...next };
    for (const [name, value] of Object.entries(next)) {
        if (original[name] === null && Array.isArray(value) && !value.length) branches[name] = null;
    }
    return { ...after, "sub-rules": branches };
}

/** @param {Yaml} yaml @param {string} source @param {Mapping} document */
function editProfileSource(yaml, source, document) {
    const { document: tree, value } = profileSourceTree(yaml, source);
    const root = tree.contents,
        token = root?.srcToken;
    if (!root || !token || !mapping(value)) throw Error("Profile must contain a YAML mapping");
    const after = preserveEmptyBranches(value, document);
    if (same(value, after)) return source;
    const original = yaml.CST.stringify(token);
    if (!source.startsWith(original, token.offset)) throw Error("Inconsistent profile source");
    const body = new ProfileSource(yaml, source, tree).render(root, value, after, false);
    const result = source.slice(0, token.offset) + body + source.slice(token.offset + original.length);
    // Never replace a profile with a lossy rewrite if an unusual YAML
    // construct could not be represented by the local edit.
    if (!same(parseProfileYaml(yaml, result), after)) throw Error("Profile edit could not be verified");
    return result;
}

module.exports = { editProfileSource };
