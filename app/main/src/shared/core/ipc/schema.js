// @ts-check
"use strict";

/** @typedef {((value: unknown) => boolean) & {description: string}} Validator */

class SchemaFactory {
    /** @param {string} description @param {(value: unknown) => boolean} check @returns {Validator} */
    static validator(description, check) {
        return Object.assign(check, { description });
    }

    /** @param {Validator} inner */
    static optional(inner) {
        return SchemaFactory.validator(`${inner.description}?`, (value) => value === undefined || inner(value));
    }

    /** @param {...(string | number | boolean | null)} values */
    static oneOf(...values) {
        return SchemaFactory.validator(values.map((value) => JSON.stringify(value)).join(" | "), (value) =>
            values.some((candidate) => candidate === value)
        );
    }

    /** @param {...Validator} types */
    static union(...types) {
        return SchemaFactory.validator(types.map((type) => type.description).join(" | "), (value) =>
            types.some((type) => type(value))
        );
    }

    /** @param {Validator} item */
    static array(item) {
        return SchemaFactory.validator(`${item.description}[]`, (value) => Array.isArray(value) && value.every(item));
    }

    /** @param {Record<string, Validator>} fields @returns {Validator} */
    static record(fields) {
        return SchemaFactory.validator(
            `{ ${Object.entries(fields)
                .map(([key, type]) => `${key}: ${type.description}`)
                .join(", ")} }`,
            (value) => {
                if (!object(value)) return false;
                const recordValue = /** @type {Record<string, unknown>} */ (value);
                return Object.entries(fields).every(([key, type]) => type(recordValue[key]));
            }
        );
    }

    /** @param {Validator[]} required @param {Validator[]} [optionalItems] @returns {Validator} */
    static tuple(required, optionalItems = []) {
        return SchemaFactory.validator(
            `[${[...required.map((item) => item.description), ...optionalItems.map((item) => `${item.description}?`)].join(", ")}]`,
            (value) => {
                if (
                    !Array.isArray(value) ||
                    value.length < required.length ||
                    value.length > required.length + optionalItems.length
                )
                    return false;
                return (
                    required.every((type, index) => type(value[index])) &&
                    optionalItems.every(
                        (type, index) =>
                            value.length <= required.length + index ||
                            value[required.length + index] === undefined ||
                            type(value[required.length + index])
                    )
                );
            }
        );
    }

    /** @param {Record<string, Validator>} operations @returns {Validator} */
    static operation(operations) {
        return SchemaFactory.validator(
            Object.entries(operations)
                .map(([name, args]) => `${name}${args.description}`)
                .join("; "),
            (value) => {
                if (!Array.isArray(value) || typeof value[0] !== "string" || !Object.hasOwn(operations, value[0]))
                    return false;
                return operations[value[0]](value.slice(1));
            }
        );
    }

    /** @param {unknown} value @returns {boolean} */
    static structuredData(value) {
        /** @type {Set<object>} */
        const ancestors = new Set();
        /** @param {unknown} current @returns {boolean} */
        function visit(current) {
            if (current === null || current === undefined || ["string", "boolean"].includes(typeof current))
                return true;
            if (typeof current === "number") return Number.isFinite(current);
            if (typeof current !== "object" || ancestors.has(current)) return false;
            const prototype = Object.getPrototypeOf(current);
            if (!Array.isArray(current) && prototype !== Object.prototype && prototype !== null) return false;
            ancestors.add(current);
            const valid = Object.values(current).every(visit);
            ancestors.delete(current);
            return valid;
        }
        return visit(value);
    }
}
const validator = SchemaFactory.validator.bind(SchemaFactory);
const optional = SchemaFactory.optional.bind(SchemaFactory);
const oneOf = SchemaFactory.oneOf.bind(SchemaFactory);
const union = SchemaFactory.union.bind(SchemaFactory);
const array = SchemaFactory.array.bind(SchemaFactory);
const record = SchemaFactory.record.bind(SchemaFactory);
const tuple = SchemaFactory.tuple.bind(SchemaFactory);
const operation = SchemaFactory.operation.bind(SchemaFactory);

const string = validator("string", (value) => typeof value === "string");
const boolean = validator("boolean", (value) => typeof value === "boolean");
const number = validator("finite number", (value) => typeof value === "number" && Number.isFinite(value));
const integer = validator("safe integer", (value) => typeof value === "number" && Number.isSafeInteger(value));
const positiveId = validator(
    "positive request ID",
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0
);
const port = validator(
    "TCP port 1..65535",
    (value) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535
);
const object = validator("object", (value) => value !== null && typeof value === "object" && !Array.isArray(value));

// Structured application data remains the feature owner's policy to interpret.
// This wire type rejects executable values, cycles and exotic prototypes while
// allowing optional properties used by existing profile/controller payloads.
const data = validator("structured data", SchemaFactory.structuredData);

module.exports = {
    SchemaFactory,
    validator,
    string,
    boolean,
    number,
    integer,
    positiveId,
    port,
    object,
    optional,
    oneOf,
    union,
    array,
    record,
    tuple,
    operation,
    data
};
