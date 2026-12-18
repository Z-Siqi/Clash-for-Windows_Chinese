"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CronSchedule: Cron } = require("../../main/src/shared/core/time/cron-match");
const { matchesCron } = require("../../main/src/shared/core/time/cron-match");

test("UNIX Sunday 7 works without changing range steps, other weekdays, months or saved expressions", () => {
    const sunday = new Date(2026, 9, 25),
        saturday = new Date(2026, 9, 24),
        monday = new Date(2026, 9, 26);
    for (const weekday of ["7", "0", "SUN", "5-7", "7-7", "1,7"]) {
        const expression = `0 0 * * ${weekday}`;
        assert.equal(matchesCron(Cron, expression, sunday), true, expression);
        assert.equal(expression, `0 0 * * ${weekday}`);
    }
    assert.equal(matchesCron(Cron, "0 0 * * 7", monday), false);
    assert.equal(matchesCron(Cron, "0 0 * * 6-7/2", sunday), false);
    assert.equal(matchesCron(Cron, "0 0 * * 6-7/2", saturday), true);
    assert.equal(matchesCron(Cron, "0 0 * 7 7", sunday), false);
    assert.equal(matchesCron(Cron, "0 0 * 7 7", new Date(2026, 6, 26)), true);
    assert.equal(
        new Cron("0 0 * * 7").isMatchDate(new Date(2026, 9, 25, 0, 0, 47)),
        true,
        "minute matching ignores scheduler tick seconds"
    );
});

test("local UNIX schedules preserve named months, lists, steps and day-of-month or weekday matching", () => {
    const schedule = new Cron("5,35 9-17/2 1 JAN,MAR MON-FRI");
    assert.equal(schedule.isMatchDate(new Date(2026, 0, 1, 9, 5)), true);
    assert.equal(schedule.isMatchDate(new Date(2026, 2, 2, 11, 35)), true);
    assert.equal(schedule.isMatchDate(new Date(2026, 2, 7, 11, 35)), false);
    assert.equal(schedule.isMatchDate(new Date(2026, 2, 2, 10, 35)), false);
    assert.equal(schedule.isMatchDate(new Date(2026, 1, 2, 11, 35)), false);
    assert.equal(new Cron("0 0 1 * MON").isMatchDate(new Date(2026, 9, 1)), true);
    for (const invalid of ["* * * *", "60 * * * *", "*/0 * * * *", "0 0 * JANUARY *", "0 0 * * 8"]) {
        assert.throws(() => new Cron(invalid));
    }
});

test("saved Sunday-ending ranges and numeric-prefix steps retain their original matched sets", () => {
    const week = Array.from({ length: 7 }, (_value, day) => new Date(2026, 9, 25 + day));
    for (const [field, selected] of [
        ["5-0", [0, 5, 6]],
        ["FRI-SUN", [0, 5, 6]],
        ["5-0/2", [0, 6]],
        ["05-00/02", [0, 6]],
        ["FRI-SUN/2", [0, 6]],
        ["0/2", [0]],
        ["7-0", [0]],
        ["0-0/2", [0, 1, 3, 5]]
    ]) {
        const schedule = new Cron(`0 0 * * ${field}`);
        assert.deepEqual(
            week.map((date) => schedule.isMatchDate(date)),
            week.map((_date, day) => selected.includes(day)),
            field
        );
    }
    const single = new Cron("5/10 9/3 * * *");
    assert.equal(single.isMatchDate(new Date(2026, 9, 25, 9, 5)), true);
    assert.equal(single.isMatchDate(new Date(2026, 9, 25, 9, 15)), false);
    assert.equal(single.isMatchDate(new Date(2026, 9, 25, 12, 5)), false);
});
