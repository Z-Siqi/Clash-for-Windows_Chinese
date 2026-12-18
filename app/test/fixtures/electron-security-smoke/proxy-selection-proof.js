"use strict";

// Serialized with the interaction audit; uses only its explicit browser inputs.
async function verifyProxyNodeSelection(page, element, { tick, wait, now = () => performance.now(), timeout = 3000 }) {
    const groupName = element.closest("[data-proxy-group]")?.getAttribute("data-proxy-group");
    const proxyName = element.querySelector(".item-name")?.textContent.trim();
    if (!groupName || !proxyName) throw Error("Interaction audit: missing proxy selection identity");
    element.click();
    const deadline = now() + timeout;
    while (now() < deadline) {
        await tick();
        const group = page.proxies.find((candidate) => candidate.name === groupName);
        const section = [...page.$el.querySelectorAll("[data-proxy-group]")].find(
            (candidate) => candidate.getAttribute("data-proxy-group") === groupName
        );
        const visible = [...(section?.querySelectorAll(".proxy-item") || [])].find(
            (candidate) => candidate.querySelector(".item-name")?.textContent.trim() === proxyName
        );
        // Core acknowledgement owns the model, and Vue may replace the clicked
        // node while sorting/fetching. Verify its current rendered counterpart.
        if (group?.data.now === proxyName && visible?.classList.contains("selected")) return true;
        await wait(10);
    }
    throw Error("Interaction audit: proxy node selection did not receive confirmed visible state before its deadline");
}

module.exports = { verifyProxyNodeSelection };
