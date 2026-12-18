// @ts-check
"use strict";

/** @typedef {{editorCode:{getValue:()=>string}|null,metadata:unknown,isLoading:boolean,currentDialog:()=>unknown,clashApi:{runScript:(request:{metadata:unknown,script:string})=>Promise<{data:{result:unknown}}>}}} ScriptTestView */
/** @typedef {{cache:{put:(key:string,value:string)=>unknown},key:string,showMessageBox:(options:Record<string,unknown>)=>unknown,labels:()=>{scriptTestResult:(options:{result:unknown})=>string,failWithError:()=>string}}} ScriptTestDependencies */

/** Owns script test requests for one editor and ignores retired results. */
class ScriptTestSession {
    #generation = 0;
    /** @param {ScriptTestDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {ScriptTestView} view */
    async run(view) {
        if (!view.editorCode) return;
        const { cache, key, showMessageBox, labels: getLabels } = this.dependencies;
        const labels = getLabels();
        const script = view.editorCode.getValue();
        cache.put(key, script);
        const dialog = view.currentDialog();
        if (!dialog) return;
        const generation = ++this.#generation;
        const current = () => generation === this.#generation && dialog === view.currentDialog();
        view.isLoading = true;
        try {
            const { data } = await view.clashApi.runScript({ metadata: view.metadata, script });
            if (current()) showMessageBox({ type: "none", message: labels.scriptTestResult({ result: data.result }) });
        } catch (error) {
            if (!current()) return;
            const response = error && typeof error === "object" && "response" in error ? error.response : undefined;
            const data = response && typeof response === "object" && "data" in response ? response.data : undefined;
            const detail =
                data && typeof data === "object" && "message" in data
                    ? data.message
                    : data || (error instanceof Error ? error.message : String(error));
            showMessageBox({ type: "error", message: labels.failWithError() + String(detail) });
        } finally {
            if (current()) view.isLoading = false;
        }
    }
}
module.exports = { ScriptTestSession };
