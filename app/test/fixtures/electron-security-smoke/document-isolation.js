"use strict";

// Check each real document independently before installing any UI probes.
// A later reload must never turn an earlier failure into a pass.
async function verifyDocumentIsolation(contents) {
    const preferences = contents.getLastWebPreferences();
    const pageHidden = await contents.executeJavaScript(
        "typeof process === 'undefined' && typeof require === 'undefined' && typeof __CFW_HOST__ === 'undefined' && typeof __CFW_BOOTSTRAP__ === 'undefined' && typeof __static === 'undefined' && typeof __CFW_MONACO__ === 'undefined'"
    );
    const isolated = await contents.executeJavaScriptInIsolatedWorld(999, [
        {
            code: `(async () => {
                let nodeModulesBlocked = false, isolatedEvalBlocked = false;
                try { require('fs'); } catch { nodeModulesBlocked = true; }
                try { Function('return 1')(); } catch (error) { isolatedEvalBlocked = error instanceof EvalError; }
                const host = globalThis.__CFW_HOST__;
                return { nodeModulesBlocked, isolatedEvalBlocked, sandboxed: host?.rendererSandboxed === true,
                    verified: await host?.verified === true };
            })()`
        }
    ]);
    const checks = {
        pageHidden: pageHidden === true,
        rendererSandboxed: preferences.sandbox === true && isolated?.sandboxed === true,
        contextIsolated: preferences.contextIsolation === true,
        nodeModulesBlocked: isolated?.nodeModulesBlocked === true,
        isolatedEvalBlocked: isolated?.isolatedEvalBlocked === true,
        preloadVerified: isolated?.verified === true
    };
    const failed = Object.keys(checks).filter((key) => !checks[key]);
    if (failed.length) throw Error(`Dashboard isolation failed: ${failed.join(", ")}`);
    return checks;
}

module.exports = { verifyDocumentIsolation };
