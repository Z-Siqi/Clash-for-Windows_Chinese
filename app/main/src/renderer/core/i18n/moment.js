// @ts-check
"use strict";

const dayjs = require("dayjs");
dayjs.extend(require("dayjs/plugin/relativeTime"));
dayjs.extend(require("dayjs/plugin/customParseFormat"));
require("dayjs/locale/zh-cn");

/** The maintained Dayjs value class owns local calendar, DST and relative time behavior.
 * Keep the callable construction contract used by injected page dependencies.
 * @param {import("dayjs").ConfigType} [value] */
function dateTime(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? dayjs(value, "YYYY-MM-DD", true)
        : dayjs(value);
}
// Register supported locales statically for the sandboxed browser bundle.
dateTime.locale = dayjs.locale;
dateTime.locales = () => ["en", "en-us", "zh-cn"];
module.exports = dateTime;
