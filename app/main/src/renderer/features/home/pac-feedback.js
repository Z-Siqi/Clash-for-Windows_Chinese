// @ts-check
"use strict";

const { parsePort } = require("../../../shared/core/network/tcp-port");

// Only a completed PAC listener startup may produce this warning. Core API
// connectivity and temporary runtime port values are deliberately not inputs.
/**
 * @param {{getLanguage: () => import("../../../shared/core/i18n/language").TranslationClient, showMessageBox: (options: {type: "error" | "warning", message: string, buttons: string[], defaultId?: number, cancelId?: number}) => Promise<{response: number} | undefined>}} dependencies
 */
function createPacFeedback({ getLanguage, showMessageBox }) {
    let shown = false;
    /**
     * @param {{settings: object, $input?: (options: {title: string, data: Array<{key: string, name: string, required: boolean, value: string, validate: (value: string) => string}>, hint: string}) => Promise<{port: string}>}} vm
     * @param {unknown} result
     * @param {unknown} [error]
     */
    return async function showPacFeedback(vm, result, error) {
        const invalid =
            !!result &&
            typeof result === "object" &&
            "invalidConfiguredPort" in result &&
            result.invalidConfiguredPort === true;
        if (shown || (!error && !invalid)) return;
        shown = true;
        const labels = getLanguage();
        if (error) {
            const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
            const reason =
                code === "EADDRINUSE"
                    ? labels.pacPortOccupied()
                    : code === "EACCES"
                      ? labels.pacPortDenied()
                      : labels.pacStartFailed();
            await showMessageBox({ type: "error", message: reason, buttons: [labels.ok()] });
            return;
        }
        const answer = await showMessageBox({
            type: "warning",
            message: labels.pacInvalidLegacyPort({
                port: result && typeof result === "object" && "port" in result ? result.port : undefined
            }),
            buttons: [labels.pacUseRandom(), labels.pacSetFixed(), labels.later()],
            defaultId: 2,
            cancelId: 2
        });
        if (!answer) return;
        const { response } = answer;
        if (response === 0) Reflect.set(vm.settings, "innerServerPort", "");
        else if (response === 1) {
            if (!vm.$input) return;
            try {
                const { port } = await vm.$input({
                    title: labels.pacSetFixed(),
                    data: [
                        {
                            key: "port",
                            name: labels.port(),
                            required: true,
                            value: "",
                            validate: (/** @type {string} */ value) =>
                                parsePort(value) !== null ? "" : labels.invalidPort()
                        }
                    ],
                    hint: labels.pacPortRestart()
                });
                const parsed = parsePort(port);
                if (parsed !== null) Reflect.set(vm.settings, "innerServerPort", parsed);
            } catch (_cancelled) {
                /* Cancelling the port prompt preserves the previously saved PAC port. */
            }
        }
    };
}

module.exports = { createPacFeedback };
