// @ts-check
"use strict";

const { Cron } = require("croner");

/** Match saved five-field UNIX expressions without owning a scheduler or clock. */
class CronSchedule {
    #schedule;
    /** @param {string} expression */
    constructor(expression) {
        this.#schedule = new Cron(CronSchedule.#normalize(expression), { paused: true, legacyMode: true });
    }
    /** @param {string} expression */
    static #normalize(expression) {
        const fields = expression.trim().toLowerCase().split(/\s+/);
        if (fields.length !== 5) throw new Error("A UNIX schedule needs five fields");
        const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        fields[4] = fields[4].replace(/\b(sun|mon|tue|wed|thu|fri|sat)\b/g, (name) => String(weekdays.indexOf(name)));
        fields[4] = fields[4]
            .split(",")
            .map((part) => {
                const range = /^(0*[0-7])-0+(?:\/(0*[1-9]\d*))?$/.exec(part);
                if (!range) return part;
                // The old parser put Sunday first in Sunday-ending ranges before
                // applying their step. Preserve those saved sets, then let Croner match.
                const values = [0];
                for (let day = Number(range[1]); day <= 6; day++) values.push(day);
                return values.filter((_day, index) => index % Number(range[2] || 1) === 0).join(",");
            })
            .join(",");
        // A step after one number never expanded that number in the old parser.
        return fields
            .map((field) =>
                field
                    .split(",")
                    .map((part) => part.replace(/^(\d+)\/0*[1-9]\d*$/, "$1"))
                    .join(",")
            )
            .join(" ");
    }
    /** @param {unknown} value */
    isMatchDate(value) {
        const primitive = value && typeof value === "object" && "valueOf" in value ? value.valueOf() : value;
        if (typeof primitive !== "string" && typeof primitive !== "number") return false;
        const date = new Date(primitive);
        // Saved UNIX expressions match a minute; the scheduler tick need not
        // land on its first second. Croner also supports six-field schedules.
        date.setSeconds(0, 0);
        return this.#schedule.match(date);
    }
}

/** @param {new (expression: string) => {dayOfWeek?: number[], isMatchDate: (date: unknown) => boolean}} Schedule @param {string} expression @param {unknown} date */
function matchesCron(Schedule, expression, date) {
    const schedule = new Schedule(expression);
    if (schedule.dayOfWeek?.includes(7) && !schedule.dayOfWeek.includes(0)) schedule.dayOfWeek.push(0);
    return schedule.isMatchDate(date);
}
module.exports = { CronSchedule, matchesCron };
