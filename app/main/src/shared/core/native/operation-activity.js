// @ts-check
"use strict";

class OperationActivity {
    #active;
    #frozen;

    constructor() {
        this.#active = 0;
        this.#frozen = false;
    }
    busy() {
        return Object.assign(new Error("Profile operations are still active"), { code: "CFW_PROFILE_ACTIVITY_BUSY" });
    }
    isBusy() {
        return this.#active > 0 || this.#frozen;
    }
    assertOpen() {
        if (this.#frozen) throw this.busy();
    }
    begin() {
        this.assertOpen();
        this.#active++;
        let released = false;
        return () => {
            if (!released) {
                released = true;
                this.#active--;
            }
        };
    }
    /** @template T @param {() => T | PromiseLike<T>} action */
    async run(action) {
        const release = this.begin();
        try {
            return await action();
        } finally {
            release();
        }
    }
    freeze() {
        if (this.#active || this.#frozen) throw this.busy();
        this.#frozen = true;
        let released = false;
        return () => {
            if (!released) {
                released = true;
                this.#frozen = false;
            }
        };
    }
}

function createOperationActivity() {
    return new OperationActivity();
}
module.exports = { OperationActivity, createOperationActivity };
