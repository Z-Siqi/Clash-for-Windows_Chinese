"use strict";

// Use the actual isolated renderer, profile controls, loopback controller
// and repository. Return only booleans, never the profile body or its digest.
module.exports = async function verifyProfileSelection({ window, controllerRequests, readList, downloadedTime }) {
    const puts = () => controllerRequests.filter(({ method, url }) => method === "PUT" && url === "/configs").length;
    for (const time of ["startup-time.yml", downloadedTime]) {
        const before = puts();
        const activated = await window.webContents.executeJavaScriptInIsolatedWorld(999, [
            {
                code: `(async()=>{
                if (location.protocol !== "file:" || !globalThis.crypto?.subtle?.digest) return false;
                const home=globalThis.__CFW_PROBE__.components().find(vm=>vm.$options.name==="landing-page");
                const time=${JSON.stringify(time)};
                const index=home?.profiles.files.findIndex(entry=>entry.time===time);
                const card=document.querySelectorAll(".list-view .list-item")[index];
                if (!home || !card || home.proxyBusy) return false;
                const revision=home.profileApplyRevision;
                card.click();
                const deadline=Date.now()+6000;
                while(Date.now()<deadline){
                    await new Promise(resolve=>setTimeout(resolve,25));
                    if(home.profileApplyRevision===revision || home.proxyBusy) continue;
                    await home.$nextTick();
                    return home.profileActivation?.phase==="applied" &&
                        home.profileActivation.runningTime===time &&
                        home.profiles.files[home.profiles.index]?.time===time &&
                        card.classList.contains("item-cur") &&
                        card.getAttribute("aria-busy")==="false";
                }
                return false;
            })()`
            }
        ]);
        const saved = readList();
        if (!activated || puts() !== before + 1 || saved.files[saved.index]?.time !== time) return false;
    }
    return true;
};
