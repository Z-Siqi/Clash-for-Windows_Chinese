// @ts-check
"use strict";

/** One injectable adapter for single-shot waits in host and worker workflows. */
class Delay {
    #schedule;
    /** @param {(callback: () => void, milliseconds: number) => unknown} [schedule] */
    constructor(schedule = (callback, milliseconds) => setTimeout(callback, milliseconds)) {
        this.#schedule = schedule;
    }
    /** @param {number} milliseconds @returns {Promise<void>} */
    sleep(milliseconds) {
        return new Promise((resolve) => this.#schedule(resolve, milliseconds));
    }
}
const clock = new Delay();
module.exports = { Delay, sleep: clock.sleep.bind(clock) };
