"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const parser = require("@babel/parser");

function staticString(node) {
    if (node?.type === "StringLiteral") return node.value;
    if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
    if (node?.type === "BinaryExpression" && node.operator === "+") {
        const left = staticString(node.left),
            right = staticString(node.right);
        if (left !== undefined && right !== undefined) return left + right;
    }
}

function sourceImports(source) {
    const imports = [];
    function visit(node) {
        if (!node || typeof node !== "object") return;
        if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source)
            imports.push(node.source.value);
        if (node.type === "CallExpression") {
            const callee = node.callee;
            const isRequire = callee.type === "Identifier" && callee.name === "require";
            const isResolve =
                callee.type === "MemberExpression" &&
                callee.object.type === "Identifier" &&
                callee.object.name === "require" &&
                (callee.computed ? staticString(callee.property) : callee.property.name) === "resolve";
            if (isRequire || isResolve || callee.type === "Import") {
                const request = staticString(node.arguments[0]);
                assert.notEqual(request, undefined, "authored module imports must use statically inspectable paths");
                imports.push(request);
            }
        }
        for (const [key, value] of Object.entries(node)) {
            if (["loc", "start", "end", "extra"].includes(key)) continue;
            if (Array.isArray(value)) value.forEach((child) => child?.type && visit(child));
            else if (value?.type) visit(value);
        }
    }
    visit(parser.parse(source, { sourceType: "unambiguous" }));
    return imports;
}

function assertSourceBoundaries(electronRoot, file, source) {
    const relative = path.relative(electronRoot, file).replace(/\\/g, "/");
    const processFor = (value) =>
        value.startsWith("workers/") ? value.split("/").slice(0, 2).join("/") : value.split("/")[0];
    const isCore = (value) => /^(?:main|renderer|shared|workers\/(?:browser|utility))\/core\//.test(value);
    const featureFor = (value) => value.match(/(?:^|\/)features\/([^/]+)\//)?.[1];
    const owner = processFor(relative),
        feature = featureFor(relative);
    if (feature)
        assert.doesNotMatch(
            source,
            /\$(?:parent|root)\b/,
            `${relative} must receive explicit operations/state or local props/events`
        );
    for (const request of sourceImports(source)) {
        if (owner === "preload")
            assert.equal(request, "electron", `${relative} must remain a standalone sandboxed preload`);
        if (owner === "shared")
            assert.doesNotMatch(
                request,
                /^(?:electron|vue(?:$|\/)|vuex$|vue-router$)/,
                `${relative} must remain framework-neutral`
            );
        if (!request.startsWith(".")) continue;
        let resolved;
        assert.doesNotThrow(() => {
            resolved = createRequire(file).resolve(request);
        }, `${relative} has an unresolved authored import ${request}`);
        const target = path.relative(electronRoot, resolved).replace(/\\/g, "/");
        assert.ok(!target.startsWith(".."), `${relative} escapes authored source via ${request}`);
        assert.ok(
            processFor(target) === owner || processFor(target) === "shared",
            `${relative} crosses process ownership via ${target}`
        );
        if (isCore(relative)) assert.ok(isCore(target), `${relative} makes infrastructure depend on ${target}`);
        if (feature)
            assert.ok(
                isCore(target) || featureFor(target) === feature,
                `${relative} crosses feature ownership via ${target}`
            );
    }
}

module.exports = { sourceImports, assertSourceBoundaries };
