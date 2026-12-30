// A helper for tests of what waits: pretended time.

import assert from 'node:assert/strict';

/** How long a test waits for something that does not happen, in pretended milliseconds. */
const LIMIT = 10 * 60 * 1000;

/**
 * Stops the clock by which something reckons that uses performance.now(): it goes on when the test says so.
 * @param {object} t the test (what node:test gives it)
 * @returns {function(number): void} lets so many milliseconds pass
 */
export function stopClock(t) {
    // (whole numbers: with others a minute can be a little less than a minute)
    let now = Math.ceil(performance.now());

    t.mock.method(performance, 'now', () => now);

    return milliseconds => {
        now += milliseconds;
    };
}

/**
 * Stops the clock and the timers during a test: they go on when the test says so. What is about half a minute is then
 * tested in a moment, and does not depend on how busy the computer is. (It is the clock of the whole program: the tests
 * of a file that uses it run one after the other.)
 * @param {object} t the test (what node:test gives it)
 */
export function pretendTime(t) {
    let now = Math.ceil(performance.now());

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    t.mock.method(performance, 'now', () => now);

    // (what a timer has set going continues in promises, which come to rest before the next timer has its turn)
    const rest = async () => {
        for( let turn = 0; turn < 5; ++turn )
            await new Promise(resolve => setImmediate(resolve));
    };

    const time = {
        async pass(milliseconds) {
            for( const end = now + milliseconds; now < end; ) {
                const step = Math.min(50, end - now);

                now += step;
                t.mock.timers.tick(step);
                await rest();
            }
        },

        /** Lets time pass until a condition holds. */
        async until(condition, what) {
            for( const end = now + LIMIT; !condition(); await time.pass(50) )
                assert.ok(now < end, `waited ten minutes for ${what}`);
        },

        /** Lets time pass until a promise is settled, and returns what it resolves to. */
        async passUntil(promise) {
            let isSettled = false;

            promise.catch(() => { }).then(() => { isSettled = true; });
            await time.until(() => isSettled, 'the end of what was begun');

            return promise;
        },

        /** The device sleeps: the clock goes on, and the timers do not. */
        sleep(milliseconds) {
            now += milliseconds;
        }
    };

    return time;
}
