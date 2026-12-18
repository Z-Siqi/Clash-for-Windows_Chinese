// @ts-check
"use strict";

/** @typedef {{raw?:unknown,type?:string,payload?:string,proxy?:string,params?:string}} RuleFields */

/** Preserves the source representation of rules the editor cannot fully express. */
class RuleCodec {
    /** @param {string} text */
    #split(text) {
        if (!["AND", "OR", "NOT", "SUB-RULE"].includes(text.slice(0, text.indexOf(",")).trim())) return text.split(",");
        const fields = [];
        let depth = 0,
            start = 0;
        for (let index = 0; index < text.length; index++) {
            if (text[index] === "\\") {
                index++;
                continue;
            }
            if (text[index] === "(") depth++;
            else if (text[index] === ")") depth--;
            else if (text[index] === "," && depth === 0) {
                fields.push(text.slice(start, index));
                start = index + 1;
            }
        }
        fields.push(text.slice(start));
        return fields;
    }
    /** @param {unknown} raw */
    parse(raw) {
        const fields = typeof raw === "string" ? this.#split(raw) : [];
        const short = ["MATCH", "FINAL"].includes(fields[0]?.trim());
        return {
            raw,
            type: fields[0]?.trim() || "",
            payload: short ? "" : fields[1]?.trim() || "",
            proxy: fields[short ? 1 : 2]?.trim() || "",
            params: fields.length > (short ? 2 : 3) ? `,${fields.slice(short ? 2 : 3).join(",")}` : ""
        };
    }
    /** @param {RuleFields} rule */
    serialize(rule) {
        if (Object.prototype.hasOwnProperty.call(rule, "raw")) return rule.raw;
        return [rule.type, ...(rule.payload ? [rule.payload] : []), rule.proxy].join(",") + (rule.params || "");
    }
    /** @param {unknown} rule @param {string} from @param {string} to */
    renameTarget(rule, from, to) {
        if (typeof rule !== "string" || from === to) return rule;
        const fields = this.#split(rule);
        // SUB-RULE targets a separate rule namespace.
        if (fields[0]?.trim() === "SUB-RULE") return rule;
        const index = ["MATCH", "FINAL"].includes(fields[0]?.trim()) ? 1 : 2;
        if (fields[index]?.trim() !== from) return rule;
        fields[index] = fields[index].replace(
            /^(\s*).*?(\s*)$/,
            (_match, leading, trailing) => `${leading}${to}${trailing}`
        );
        return fields.join(",");
    }
}
const codec = new RuleCodec();
module.exports = {
    RuleCodec,
    parseRule: codec.parse.bind(codec),
    serializeRule: codec.serialize.bind(codec),
    renameRuleTarget: codec.renameTarget.bind(codec)
};
