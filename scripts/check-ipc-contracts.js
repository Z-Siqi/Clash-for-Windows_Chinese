"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("@babel/parser");
const { IPC_CHANNELS, IPC_DEFINITIONS } = require("../app/main/src/shared/core/ipc/contracts");

const root = path.resolve(__dirname, "..");
const contractsPath = path.join(root, "app/main/src/shared/core/ipc/contracts");
const methods = new Set(["invoke", "send", "sendSync", "handle", "handleOnce", "on", "once", "removeListener"]);
const knownNames = new Set(Object.values(IPC_CHANNELS));

function walk(node, visit) {
    if (!node || typeof node !== "object") return;
    if (node.type) visit(node);
    for (const [key, child] of Object.entries(node)) {
        if (["loc", "start", "end", "extra", "comments"].includes(key)) continue;
        if (Array.isArray(child)) child.forEach((value) => walk(value, visit));
        else if (child && typeof child === "object") walk(child, visit);
    }
}

function property(node) {
    return node?.computed ? node.property?.value : node?.property?.name || node?.property?.id?.name;
}

function expressionKey(node) {
    if (node?.type === "Identifier") return node.name;
    if (node?.type === "ThisExpression") return "this";
    if (["MemberExpression", "OptionalMemberExpression"].includes(node?.type)) {
        const owner = expressionKey(node.object);
        const field = property(node);
        return owner && field ? `${owner}.${field}` : undefined;
    }
}

// These forwarding sites own runtime validation or a typed lifetime/activity
// adapter. Exceptions apply to the exact receiver/method, never to an entire file.
const forwarders = {
    "renderer/core/native/ipc-transport.js": [
        "this.ipc:invoke",
        "this.ipc:send",
        "this.ipc:on",
        "this.ipc:removeListener",
        "this.ipc:*"
    ],
    "main/core/native/authorized-ipc.js": ["this.dependencies.ipcMain:handle", "this.dependencies.ipcMain:on"],
    "main/core/native/ipc-sender.js": ["target:send"],
    "main/entry/start-application.js": ["sendToRenderer:event"],
    "renderer/features/home/event-subscriptions.js": ["this.ipc:on", "this.ipc:removeListener"]
};

// Only the direct first parameter of the host's handle(channel, handler)
// adapter is dynamic. Other registrations here must use the channel catalog.
function activityRegistration(nodes) {
    for (const method of nodes) {
        if (method.type !== "ObjectMethod" || method.key.name !== "handle" || method.params.length !== 2) continue;
        const [channel] = method.params;
        const [statement] = method.body.body;
        const call = statement?.expression;
        if (
            channel.type === "Identifier" &&
            method.body.body.length === 1 &&
            call?.type === "CallExpression" &&
            expressionKey(call.callee) === "ipcMain.handle" &&
            call.arguments.length === 2 &&
            call.arguments[0].type === "Identifier" &&
            call.arguments[0].name === channel.name
        )
            return call;
    }
}

function inspectIpcSource(source, filename) {
    const relative = filename.replaceAll("\\", "/").replace(/^.*app\/main\/src\//, "");
    const renderer = relative.startsWith("renderer/") || relative.startsWith("preload/");
    const ast = parse(source, { sourceType: "script" });
    const nodes = [];
    walk(ast, (node) => nodes.push(node));
    const activity =
        relative === "main/entry/register-application-capabilities.js" ? activityRegistration(nodes) : undefined;
    const roles = new Map();
    const channels = new Map();
    const aliases = new Map();
    const helpers = new Map();
    const namespaces = new Set();
    const mutated = new Set();
    const functions = new Map();
    const errors = [];
    const sites = [];
    const fail = (node, message) => errors.push(`${relative}:${node.loc.start.line}: ${message}`);
    const role = (node) => {
        const key = expressionKey(node);
        if (roles.has(key)) return roles.get(key);
        if (property(node) === "ipcMain") return "main";
        if (property(node) === "ipcRenderer") return "renderer";
        if (key && /(^|\.)(?:ipcMain|authorizedIpcMain)$/.test(key)) return "main";
        if (key && /(^|\.)(?:ipcRenderer|ipc)$/.test(key)) return "renderer";
        return undefined;
    };
    const helperName = (node) =>
        helpers.get(expressionKey(node)) ||
        (["sendToRenderer", "sendRenderer"].includes(node?.name || property(node))
            ? node.name || property(node)
            : undefined);
    function bindTransport(pattern, value) {
        const key = expressionKey(pattern);
        if (key && role(value)) roles.set(key, role(value));
        if (key && value?.type === "ObjectExpression") {
            for (const field of value.properties) {
                if (role(field.value)) roles.set(`${key}.${field.key.name || field.key.value}`, role(field.value));
            }
        }
        if (pattern?.type === "ObjectPattern" && value?.type === "ObjectExpression") {
            for (const field of pattern.properties) {
                const source = value.properties.find(
                    (entry) => (entry.key?.name || entry.key?.value) === (field.key?.name || field.key?.value)
                );
                if (source) bindTransport(field.value, source.value);
            }
        }
    }
    function named(node) {
        if (!node) return undefined;
        if (expressionKey(node) && mutated.has(expressionKey(node))) return undefined;
        if (channels.has(expressionKey(node))) return channels.get(expressionKey(node));
        if (
            ["MemberExpression", "OptionalMemberExpression"].includes(node.type) &&
            namespaces.has(expressionKey(node.object))
        ) {
            const name = property(node);
            return IPC_CHANNELS[name] ? [IPC_CHANNELS[name]] : undefined;
        }
        if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
            const left = named(node.consequent || node.left);
            const right = named(node.alternate || node.right);
            return left && right ? [...new Set([...left, ...right])] : undefined;
        }
        // Finite maps may select a catalog constant using an operation key.
        if (node.type === "MemberExpression") return channels.get(expressionKey(node.object));
        return undefined;
    }
    function method(node) {
        if (aliases.has(expressionKey(node))) return aliases.get(expressionKey(node));
        if (!["MemberExpression", "OptionalMemberExpression"].includes(node?.type)) return undefined;
        if (node.property.type === "PrivateName") return undefined;
        const name = property(node);
        if (!methods.has(name)) return undefined;
        const ownerRole = role(node.object);
        return { name, ownerRole, owner: expressionKey(node.object) };
    }
    function bind(pattern, value) {
        if (!pattern || !value) return;
        const key = expressionKey(pattern);
        const valueRole = role(value);
        bindTransport(pattern, value);
        const valueChannels = named(value);
        if (key && valueChannels && !mutated.has(key)) channels.set(key, valueChannels);
        if (key && namespaces.has(expressionKey(value))) namespaces.add(key);
        if (key && helperName(value)) helpers.set(key, helperName(value));
        if (key && value.type === "ObjectExpression") {
            const entries = value.properties.map((item) => named(item.value));
            if (entries.length && entries.every(Boolean)) channels.set(key, [...new Set(entries.flat())]);
        }
        const target =
            value.type === "CallExpression" && property(value.callee) === "bind" ? value.callee.object : value;
        const targetMethod = method(target);
        if (key && targetMethod?.ownerRole) aliases.set(key, targetMethod);
        if (pattern.type === "ObjectPattern") {
            for (const field of pattern.properties) {
                if (field.type !== "ObjectProperty") continue;
                const name = field.key.name || field.key.value;
                const fieldKey = expressionKey(field.value);
                if (name === "ipcRenderer" || name === "ipcMain")
                    roles.set(fieldKey, name === "ipcMain" ? "main" : "renderer");
                if (valueRole && methods.has(name))
                    aliases.set(fieldKey, { name, ownerRole: valueRole, owner: expressionKey(value) });
            }
        }
    }
    for (const node of nodes) {
        if (node.type === "FunctionDeclaration") functions.set(node.id.name, node);
        if (
            node.type === "VariableDeclarator" &&
            ["FunctionExpression", "ArrowFunctionExpression"].includes(node.init?.type)
        )
            functions.set(node.id.name, node.init);
        if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
            const key = expressionKey(node.left || node.argument);
            if (key) mutated.add(key);
        }
        if (node.type !== "VariableDeclarator") continue;
        const value = node.init;
        if (
            value?.type === "CallExpression" &&
            value.callee.name === "require" &&
            typeof value.arguments[0]?.value === "string"
        ) {
            const specifier = value.arguments[0].value;
            if (
                specifier === "electron" &&
                relative.startsWith("renderer/") &&
                relative !== "renderer/entry/create-renderer-runtime.js"
            )
                fail(node, "raw Electron belongs in the renderer composition boundary");
            if (path.resolve(path.dirname(filename), specifier) === contractsPath && node.id.type === "ObjectPattern") {
                for (const field of node.id.properties) {
                    if (field.key?.name === "IPC_CHANNELS") namespaces.add(expressionKey(field.value));
                }
            }
            if (specifier.endsWith("/ipc-sender") && node.id.type === "ObjectPattern") {
                for (const field of node.id.properties)
                    if (field.key?.name === "sendToRenderer") helpers.set(expressionKey(field.value), "sendToRenderer");
            }
        }
    }
    // The sandbox adapter cannot load shared modules. Verify its complete local
    // catalog instead of granting it a general namespace exception.
    const indicator = relative === "preload/speed-indicator.js";
    if (indicator) {
        const declaration = nodes.find((node) => node.type === "VariableDeclarator" && node.id.name === "IPC_CHANNELS");
        const entries = declaration?.init?.arguments?.[0]?.properties;
        const expected = ["WINDOW_CONTROL", "SPEED_UPDATE_WIN"];
        if (
            !Array.isArray(entries) ||
            expressionKey(declaration.init.callee) !== "Object.freeze" ||
            entries.length !== expected.length ||
            !expected.every((key) =>
                entries.some(
                    (entry) =>
                        !entry.computed &&
                        entry.key?.name === key &&
                        entry.value?.type === "StringLiteral" &&
                        entry.value.value === IPC_CHANNELS[key]
                )
            )
        ) {
            fail(declaration || ast.program, "sandbox IPC names must exactly match the reviewed shared catalog");
        } else namespaces.add("IPC_CHANNELS");
    }
    // Propagate aliases, member assignments, destructured methods, and local
    // wrapper arguments to a fixed point. No Git baseline is involved.
    for (let iteration = 0; iteration <= nodes.length; iteration++) {
        const before = JSON.stringify([[...roles], [...channels], [...aliases], [...namespaces], [...helpers]]);
        for (const node of nodes) {
            if (node.type === "VariableDeclarator") bind(node.id, node.init);
            if (node.type === "AssignmentExpression") bind(node.left, node.right);
            if (node.type === "CallExpression" && functions.has(node.callee.name)) {
                const fn = functions.get(node.callee.name);
                fn.params.forEach((parameter, index) => {
                    // Wrapper parameters may carry a transport, but the wrapper
                    // must not inherit one caller's constant as permission for
                    // every other caller's dynamically supplied channel.
                    bindTransport(parameter, node.arguments[index]);
                });
            }
        }
        if (before === JSON.stringify([[...roles], [...channels], [...aliases], [...namespaces], [...helpers]])) break;
    }
    for (const node of nodes) {
        if (!["CallExpression", "OptionalCallExpression"].includes(node.type)) continue;
        let callee = node.callee;
        let args = node.arguments;
        let binding;
        if (["call", "apply", "bind"].includes(property(callee))) {
            binding = property(callee);
            callee = callee.object;
            if (binding === "apply") args = args[1]?.type === "ArrayExpression" ? args[1].elements : [];
            else args = args.slice(1);
            if (binding === "bind" && !args.length) continue;
        }
        let target = method(callee);
        let channel = args[0];
        const helper = helperName(callee);
        if (["sendToRenderer", "sendRenderer"].includes(helper)) {
            target = { name: "event", ownerRole: "main", owner: helper };
            if (helper === "sendToRenderer") channel = args[1];
        }
        if (!target) {
            // Computed raw transport dispatch is permitted only in its validator.
            if (callee?.type === "MemberExpression" && role(callee.object) && !property(callee))
                target = { name: "*", ownerRole: role(callee.object), owner: expressionKey(callee.object) };
            else continue;
        }
        const names = named(channel);
        if (
            !target.ownerRole &&
            !names &&
            !(channel?.type === "StringLiteral" && knownNames.has(channel.value)) &&
            !["invoke", "sendSync", "handle", "handleOnce", "send"].includes(target.name)
        )
            continue;
        const forwarding = node === activity || forwarders[relative]?.includes(`${target.owner}:${target.name}`);
        if (target.name === "*" && !forwarding) {
            fail(node, "computed IPC method dispatch belongs in the validated transport");
            continue;
        }
        if (!names) {
            if (!forwarding)
                fail(node, `IPC ${target.name} requires a shared named channel (including aliases and wrappers)`);
            continue;
        }
        const ownerRole = target.ownerRole || (renderer ? "renderer" : "main");
        const direction =
            target.name === "event" ||
            (["on", "once", "removeListener"].includes(target.name) && ownerRole === "renderer")
                ? "event"
                : ["handle", "handleOnce", "invoke"].includes(target.name)
                  ? "invoke"
                  : target.name === "sendSync"
                    ? "sync"
                    : target.name === "send" && ownerRole === "renderer"
                      ? "send"
                      : "registration";
        for (const name of names) {
            if (indicator) {
                const imageUpdate = name === IPC_CHANNELS.SPEED_UPDATE_WIN && target.name === "on" && args.length === 2;
                const show =
                    name === IPC_CHANNELS.WINDOW_CONTROL &&
                    target.name === "invoke" &&
                    args.length === 2 &&
                    args[1]?.type === "StringLiteral" &&
                    args[1].value === "show";
                if (!imageUpdate && !show)
                    fail(node, "indicator IPC permits only speed updates and a fixed show request");
            }
            const definition = IPC_DEFINITIONS[name];
            const valid =
                direction === "event"
                    ? definition.event
                    : direction === "invoke"
                      ? definition.invoke || definition.request?.method === "invoke"
                      : direction === "registration"
                        ? ["send", "sync"].includes(definition.request?.method)
                        : definition.request?.method === direction;
            if (!valid) fail(node, `IPC ${target.name} uses ${name} in the wrong direction or request method`);
            sites.push({ channel: name, direction, line: node.loc.start.line });
        }
    }
    if (indicator && (sites.length !== 2 || new Set(sites.map((site) => site.channel)).size !== 2))
        fail(ast.program, "indicator IPC requires exactly one update listener and one show request");
    return { errors: [...new Set(errors)], sites };
}

function auditIpcTree(directory = path.join(root, "app/main/src"), context = {}) {
    const files = fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const filename = path.join(directory, entry.name);
        return entry.isDirectory()
            ? auditIpcTree(filename, context)
            : entry.name.endsWith(".js")
              ? [{ filename, ...inspectIpcSource(fs.readFileSync(filename, "utf8"), filename) }]
              : entry.name.endsWith(".template.html")
                ? (() => {
                      const { VueTemplateCompiler } = require("./build/vue-templates");
                      context.compiler ||= new VueTemplateCompiler();
                      return [
                          { filename, ...inspectIpcSource(context.compiler.compileFile(filename).commonJs, filename) }
                      ];
                  })()
                : [];
    });
    return files;
}

if (require.main === module) {
    const results = auditIpcTree();
    const errors = results.flatMap((result) => result.errors);
    if (errors.length) {
        console.error(errors.join("\n"));
        process.exitCode = 1;
    } else
        console.log(
            `IPC contract audit passed: ${results.reduce((total, result) => total + result.sites.length, 0)} named channel uses`
        );
}

module.exports = { inspectIpcSource, auditIpcTree };
