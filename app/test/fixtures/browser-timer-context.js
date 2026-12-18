"use strict";

const vm = require("node:vm");

// Node timers tolerate any receiver; browser timers require their Window.
// Exercise that constraint while retaining actual asynchronous firing/cleanup.
function browserTimerContext(additions = {}) {
    const context = vm.createContext({
        module: { exports: {} },
        hostTimers: { setInterval, clearInterval, setTimeout, clearTimeout },
        ...additions
    });
    vm.runInContext(
        `
        globalThis.timerCalls = [];
        for (const name of ["setInterval", "clearInterval", "setTimeout", "clearTimeout"]) {
            globalThis[name] = function (...args) {
                if (this !== globalThis) throw TypeError("Illegal invocation");
                timerCalls.push(name);
                return hostTimers[name](...args);
            };
        }
    `,
        context
    );
    return context;
}

module.exports = { browserTimerContext };
