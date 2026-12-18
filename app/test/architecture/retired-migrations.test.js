"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("retired migrations stay out of the maintained command tree", () => {
    const directory = path.resolve(__dirname, "../../../scripts/refactor");
    assert.deepEqual(fs.readdirSync(directory).sort(), ["README.md", "check-baseline.ps1"]);
    const wrapper = fs.readFileSync(path.join(directory, "check-baseline.ps1"), "utf8");
    assert.match(wrapper, /npm test/);
});
