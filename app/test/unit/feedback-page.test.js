"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { FEEDBACK_LINKS, createFeedbackPage } = require("../../main/src/renderer/features/feedback/page");

class Labels {
    imageIsOnWay() {
        return "loading";
    }
    imageFailedLoad() {
        return "failed";
    }
    developer() {
        return "developer";
    }
    relevance() {
        return "relevance";
    }
    docs() {
        return "docs";
    }
    disclaimerStatement() {
        return "disclaimer";
    }
    disclaimerStatementDescribe() {
        return "statement";
    }
    credits() {
        return "credits";
    }
    other() {
        return "other";
    }
    advertisementOriginal() {
        return "ads";
    }
}

function createPage(overrides = {}) {
    const opened = [];
    const saved = [];
    const page = createFeedbackPage({
        defineComponent,
        escCaptureComponent: {},
        getLanguage: () => new Labels(),
        modifyState: { language: 0, adImages: "https://example/ads?t=" },
        cache: { get: () => [{ img: "cached", click: "https://cached.test/" }], put: (...args) => saved.push(args) },
        keys: { AD_IMAGES: "ads" },
        publicContent: {
            getAds: async () => ({
                status: 200,
                data: { feedback: [{ img: "fresh", click: "https://fresh.test/path" }] }
            })
        },
        shell: { openExternal: (value) => opened.push(value) },
        ...overrides
    });
    return { page, opened, saved };
}

test("feedback page owns external links and advertisement refresh", async () => {
    const { page, opened, saved } = createPage();
    const vm = { ...page.data(), ...page.methods, settings: { disableLoadingAdsLink: false } };
    vm.select(2);
    assert.equal(opened[0], FEEDBACK_LINKS[2]);
    let enter;
    page.beforeRouteEnter({}, {}, (callback) => {
        enter = callback;
    });
    await enter(vm);
    assert.deepEqual(vm.adImages, [{ img: "fresh", click: "https://fresh.test/path" }]);
    assert.deepEqual(saved, [["ads", [{ img: "fresh", click: "https://fresh.test/path" }]]]);
    vm.adClick(0);
    assert.equal(opened[1], "https://fresh.test/path");
    vm.adImages = [{ click: "file:///C:/malware.exe" }];
    assert.equal(vm.adClick(0), false);
    assert.equal(opened.length, 2);
});

test("feedback does not load cached or remote advertisements while disabled, including late responses", async () => {
    let requests = 0,
        complete;
    const { page, saved } = createPage({
        publicContent: {
            getAds: () => {
                requests++;
                return new Promise((resolve) => {
                    complete = resolve;
                });
            }
        }
    });
    let enter;
    page.beforeRouteEnter({}, {}, (callback) => {
        enter = callback;
    });
    const vm = { ...page.data(), settings: { disableLoadingAdsLink: true } };
    await enter(vm);
    assert.equal(requests, 0);
    assert.deepEqual(vm.adImages, []);
    vm.settings.disableLoadingAdsLink = false;
    const pending = enter(vm);
    assert.equal(requests, 1);
    vm.settings.disableLoadingAdsLink = true;
    page.watch["settings.disableLoadingAdsLink"].call(vm, true);
    complete({ status: 200, data: { feedback: ["late advertisement"] } });
    await pending;
    assert.deepEqual(vm.adImages, []);
    assert.deepEqual(saved, []);
});

test("feedback lazy image preserves loading, loaded and failed states", () => {
    const { page } = createPage();
    const lazy = page.components.LazyImageView;
    const vm = { ...lazy.data(), ...lazy.methods };
    assert.equal(lazy.computed.isDefault.call(vm), true);
    vm.imgLoaded();
    assert.equal(lazy.computed.isLoaded.call(vm), true);
    vm.imgFailed();
    assert.equal(lazy.computed.isFailed.call(vm), true);
});

test("the compiled lazy image retains scoped markup, translated states and component click events", async () => {
    const locale = Vue.ref(0);
    const first = new Labels(),
        second = new Labels();
    second.imageFailedLoad = () => "translated failure";
    const { page } = createPage({ getLanguage: () => (locale.value === 0 ? first : second) });
    let clicks = 0;
    const { element, unmount } = mountComponent(page.components.LazyImageView, {
        props: {
            src: "fixture.png",
            onClick: () => {
                clicks++;
            }
        }
    });
    const image = element.querySelector("img");
    assert.equal(element.querySelector(".placeholder").textContent, "loading");
    assert.equal(image.style.display, "none");
    image.dispatchEvent(new Event("load"));
    await Vue.nextTick();
    assert.notEqual(image.style.display, "none");
    image.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    image.dispatchEvent(new Event("error"));
    await Vue.nextTick();
    const failed = element.querySelector(".error-img");
    assert.notEqual(failed.style.display, "none");
    failed.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    assert.equal(clicks, 2);
    locale.value = 1;
    await Vue.nextTick();
    assert.equal(failed.textContent, "translated failure");
    for (const node of element.querySelectorAll("*")) assert.equal(node.hasAttribute("data-v-34599eb0"), true);
    unmount();
});

test("feedback page leaves vertical space above every title", () => {
    const styles = fs.readFileSync(path.resolve(__dirname, "../../build/generated/renderer/styles.css"), "utf8");
    assert.match(styles, /\.title\[data-v-4a737543\]\s*\{[^}]*margin-top:\s*0\.618em;/);
});

test("disabled advertisements show a muted explanation and risk notice without mounting cached images", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const { page } = createPage({ getLanguage: () => labels, escCaptureComponent: createEscCapture() });
        const { vm, element, unmount } = mountComponent({
            ...page,
            computed: { settings: () => ({ disableLoadingAdsLink: true }) }
        });
        vm.isShowAds = true;
        vm.adImages = [{ img: "https://fixture.test/image.png" }];
        await Vue.nextTick();
        const card = element.querySelector("pre.advertisement-message");
        assert.ok(card.textContent.includes(labels.advertisementsDisabled()));
        assert.ok(card.textContent.includes(labels.advertisementRisk()));
        assert.equal(card.querySelector(".ad-img-list, img"), null);
        assert.equal(card.querySelector("p.opacity-60").textContent, labels.advertisementsDisabled());
        assert.equal(card.style.height, "auto");
        assert.equal(card.style.maxHeight, "80%");
        // JSDOM's CSS serializer inserts multiplication markers around the comma.
        assert.equal(card.style.width.replace(" * , * ", ", "), "min(480px, calc(100% - 32px))");
        unmount();
    }
});
