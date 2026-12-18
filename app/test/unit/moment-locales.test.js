"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");

test("browser time formatting supports both UI languages without Node locale loading or a global locale change", () => {
    const bundle = esbuild.buildSync({
        entryPoints: [path.resolve(__dirname, "../../main/src/renderer/core/i18n/moment.js")],
        bundle: true,
        platform: "browser",
        format: "iife",
        globalName: "dateTime",
        write: false
    });
    const browser = {};
    vm.runInNewContext(bundle.outputFiles[0].text, browser);
    const moment = browser.dateTime;
    assert.equal(moment.locale(), "en");
    assert.ok(moment.locales().includes("zh-cn"));
    const now = moment("2026-10-22T12:00:00Z");
    const cases = [
        [30, "seconds", "几秒前", "a few seconds ago"],
        [1, "minute", "1 分钟前", "a minute ago"],
        [5, "minutes", "5 分钟前", "5 minutes ago"],
        [2, "hours", "2 小时前", "2 hours ago"],
        [3, "days", "3 天前", "3 days ago"],
        [2, "months", "2 个月前", "2 months ago"],
        [2, "years", "2 年前", "2 years ago"]
    ];
    for (const [amount, unit, chinese, english] of cases) {
        const updated = now.clone().subtract(amount, unit);
        for (const [locale, expected] of [
            ["zh-cn", chinese],
            ["en-us", english],
            ["zh-cn", chinese]
        ]) {
            assert.equal(updated.clone().locale(locale).from(now), expected);
            assert.equal(moment.locale(), "en");
        }
    }
});

test("time values preserve local calendar parsing, zoned instants and month-end arithmetic", () => {
    const time = require("../../main/src/renderer/core/i18n/moment");
    const local = time("2024-01-31T10:20:30");
    assert.equal(local.format("YYYY-MM-DD HH:mm:ss"), "2024-01-31 10:20:30");
    assert.equal(local.clone().add(1, "month").format("YYYY-MM-DD HH:mm:ss"), "2024-02-29 10:20:30");
    assert.equal(local.format("YYYY-MM-DD"), "2024-01-31", "cloning leaves the source value intact");
    assert.equal(time("2026-10-22T12:00:00+08:00").valueOf(), Date.parse("2026-10-22T04:00:00Z"));
    assert.equal(time("2026-02-30").isValid(), false);
    assert.equal(local.clone().add(2, "hours").locale("zh-cn").from(local), "2 小时内");
    assert.equal(local.clone().add(1, "hour").locale("en-us").from(local), "in an hour");
    const reactive = require("vue").reactive({ now: local });
    assert.equal(reactive.now.clone().subtract(5, "minutes").locale("zh-cn").from(reactive.now), "5 分钟前");
});

test("calendar-day arithmetic preserves local time across a daylight-saving boundary", () => {
    const { execFileSync } = require("node:child_process");
    const entry = path.resolve(__dirname, "../../main/src/renderer/core/i18n/moment.js");
    const script = `const time = require(${JSON.stringify(entry)}); const start = time('2026-03-07T12:00:00');
        process.stdout.write(JSON.stringify([start.add(1, 'day').format('YYYY-MM-DD HH:mm:ss'), start.add(24, 'hours').format('YYYY-MM-DD HH:mm:ss')]));`;
    const actual = execFileSync(process.execPath, ["-e", script], {
        env: { ...process.env, TZ: "America/New_York" },
        encoding: "utf8"
    });
    assert.deepEqual(JSON.parse(actual), ["2026-03-08 12:00:00", "2026-03-08 13:00:00"]);
});
