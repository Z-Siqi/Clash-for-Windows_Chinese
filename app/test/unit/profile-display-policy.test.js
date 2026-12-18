"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ProfileDisplayPolicy } = require("../../main/src/renderer/features/profiles/profile-display-policy");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

test("profile placeholders and relative ages use the current language without changing saved metadata", () => {
    let language = 0;
    const labels = createTranslator(() => language);
    const calls = [];
    const owner = new ProfileDisplayPolicy({
        labels: { translate: (key) => labels.t(key), locale: labels.locale },
        dates: {
            relative: (modified, now, locale) => {
                calls.push([modified, now, locale]);
                return `${locale} age`;
            },
            expired: () => true
        }
    });
    const profile = Object.freeze({ time: "local.yml", url: "", interval: 1, custom: { retained: true } });
    const metadata = JSON.stringify(profile);
    assert.equal(owner.domain(profile.url), "本地文件");
    assert.equal(owner.domain("file:///profile.yml"), "本地文件");
    assert.equal(owner.domain("mailto:fixture@example.invalid"), "无主机名");
    assert.equal(owner.age(profile.time, { "local.yml": 0 }, 10), "文件不存在");
    assert.equal(owner.age(profile.time, {}, 10), "");
    assert.equal(owner.age(profile.time, { "local.yml": 5 }, 10), "zh-cn age");
    language = 1;
    assert.equal(owner.domain(profile.url), "local file");
    assert.equal(owner.domain("mailto:fixture@example.invalid"), "empty host");
    assert.equal(owner.domain("https://fixture.test:8443/path"), "fixture.test:8443");
    assert.equal(owner.age(profile.time, { "local.yml": 0 }, 10), "missing file");
    assert.equal(owner.age(profile.time, { "local.yml": 5 }, 10), "en-us age");
    assert.deepEqual(calls, [
        [5, 10, "zh-cn"],
        [5, 10, "en-us"]
    ]);
    assert.equal(JSON.stringify(profile), metadata);
});

test("only positive configured intervals and valid known timestamps request an update", () => {
    const checked = [];
    const owner = new ProfileDisplayPolicy({
        labels: { translate: (key) => key, locale: () => "en-us" },
        dates: {
            relative: () => {
                throw Error("invalid date");
            },
            expired: (modified, hours) => {
                checked.push([modified, hours]);
                return true;
            }
        }
    });
    assert.equal(owner.expired({ time: "one.yml", interval: 1 }, { "one.yml": 5 }), true);
    for (const interval of [undefined, 0, -1])
        assert.equal(owner.expired({ time: "one.yml", interval }, { "one.yml": 5 }), false);
    assert.equal(owner.expired({ time: "one.yml", interval: 1 }, {}), false);
    assert.deepEqual(checked, [[5, 1]]);
    assert.equal(owner.age("one.yml", { "one.yml": 5 }, 10), "");
});
