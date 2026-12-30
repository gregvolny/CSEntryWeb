// GPS readings: web/components/csentry-mfc-view/app/gps.js, with a pretend browser that reports the
// positions and errors that the tests tell it to, and a clock that the tests move.
//
// What the engine asks for (the wait in milliseconds, the accuracy in meters) is tested with the
// Popstan application in sample-applications.test.mjs.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { formatGpsReading, GpsReceiver } from '../web/components/csentry-mfc-view/app/gps.js';

const PERMISSION_DENIED = 1, POSITION_UNAVAILABLE = 2;

/** The geolocation of a browser, reporting what the tests say. */
class PretendGeolocation {
    constructor() {
        this.watches = new Map();
        this.started = 0;
    }

    watchPosition(success, failure, options) {
        this.watches.set(++this.started, { success, failure, options });
        return this.started;
    }

    clearWatch(id) {
        this.watches.delete(id);
    }

    get listening() {
        return this.watches.size;
    }

    report(accuracy, coords = {}) {
        for( const watch of [...this.watches.values()] ) {
            watch.success({
                coords: { latitude: 38.889248, longitude: -77.050636, altitude: null, accuracy, ...coords },
                timestamp: Date.now()
            });
        }
    }

    fail(code) {
        for( const watch of [...this.watches.values()] )
            watch.failure({ code, message: '' });
    }
}

/** A receiver with the pretend browser; windows: the windows that readings showed. */
function createReceiver({ permissions } = {}) {
    const geolocation = new PretendGeolocation();
    const windows = [];

    const showWaiting = options => {
        const window = { options, notes: [], closed: false, note: text => window.notes.push(text), close: () => window.closed = true };
        windows.push(window);
        return window;
    };

    return { receiver: new GpsReceiver({ showWaiting, geolocation, permissions }), geolocation, windows };
}

/** What a promise has become, without waiting for it. */
async function stateOf(promise) {
    const pending = Symbol('pending');
    const result = await Promise.race([promise, Promise.resolve(pending)]);

    return ( result === pending ) ? 'pending' : result;
}

/** The reading of a position that the pretend browser reported (the tests start at 10:15:30). */
const reading = (accuracy, time = '101530') => `38.889248000;-77.050636000;-1;-1;${accuracy.toFixed(9)};${time}`;

describe('GPS readings', () => {
    beforeEach(() => {
        // (the time of day of the readings: 10:15:30 on the clock of this computer)
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 27, 10, 15, 30) });
    });

    afterEach(() => {
        mock.timers.reset();
    });

    it('writes a position as the engine reads it, with -1 for what a browser does not know', () => {
        const timestamp = new Date(2026, 11, 27, 22, 43, 44).getTime();

        assert.equal(formatGpsReading({ coords: { latitude: 39.212526, longitude: -77.345438, altitude: 620, accuracy: 205 }, timestamp }),
                     '39.212526000;-77.345438000;620.000000000;-1;205.000000000;224344');

        assert.equal(formatGpsReading({ coords: { latitude: -1.5, longitude: 36.25, altitude: null, accuracy: 12.5 }, timestamp }),
                     '-1.500000000;36.250000000;-1;-1;12.500000000;224344');
    });

    it('has nothing to open or to read where a browser has no positions', async () => {
        const receiver = new GpsReceiver({ showWaiting: () => assert.fail('no window'), geolocation: null, permissions: null });

        assert.equal(receiver.open(), false);
        assert.equal(await receiver.read({ waitTime: 5000, accuracy: 0 }), '');
        assert.equal(receiver.readLast(), '');
    });

    it('does not open when the operator has blocked positions for the site', async () => {
        const { receiver, geolocation } = createReceiver({ permissions: { query: async () => ( { state: 'denied' } ) } });

        await Promise.resolve();

        assert.equal(receiver.open(), false);
        assert.equal(geolocation.listening, 0);
    });

    it('opens when the browser has yet to ask the operator, or does not say', async () => {
        const asks = createReceiver({ permissions: { query: async () => ( { state: 'prompt' } ) } });
        const silent = createReceiver({ permissions: { query: () => { throw new TypeError('not known'); } } });

        await Promise.resolve();

        assert.equal(asks.receiver.open(), true);
        assert.equal(silent.receiver.open(), true);
        assert.equal(asks.geolocation.listening, 1);
    });

    it('takes the first position when any will do', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        assert.equal(receiver.open(), true);
        assert.equal(receiver.readLast(), '');

        const result = receiver.read({ waitTime: 3000, accuracy: 0 });

        assert.equal(await stateOf(result), 'pending');

        geolocation.report(350);

        assert.equal(await result, reading(350));
        assert.equal(receiver.readLast(), reading(350));

        // it took no time: no window was shown; the receiver that the logic opened stays on
        assert.equal(windows.length, 0);
        assert.equal(geolocation.listening, 1);
    });

    it('waits for a position that is accurate enough, and says how it is going', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 120000, accuracy: 20, dialogText: 'Stand still.' });

        geolocation.report(80);
        mock.timers.tick(1000);

        assert.equal(await stateOf(result), 'pending');
        assert.equal(windows.length, 1);
        assert.equal(windows[0].options.title, 'Obtaining GPS Location');
        assert.equal(windows[0].options.message, 'Stand still.');
        assert.ok(windows[0].options.duration > 119000 && windows[0].options.duration <= 120000);
        assert.equal(windows[0].notes.at(-1), 'Accuracy so far: 80 m (wanted: 20 m)');

        geolocation.report(35);
        assert.equal(windows[0].notes.at(-1), 'Accuracy so far: 35 m (wanted: 20 m)');

        // (a worse position does not replace a better one)
        geolocation.report(60);
        assert.equal(windows[0].notes.at(-1), 'Accuracy so far: 35 m (wanted: 20 m)');

        geolocation.report(12.5);

        // (the time of a reading is the time at which its position came in: a second has passed)
        assert.equal(await result, reading(12.5, '101531'));
        assert.equal(windows[0].closed, true);
    });

    it('goes on waiting when the browser has no position for a moment', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 60000, accuracy: 20 });

        geolocation.fail(POSITION_UNAVAILABLE);
        mock.timers.tick(2000);

        assert.equal(await stateOf(result), 'pending');
        assert.equal(windows[0].notes.at(-1), 'The position is not available at the moment.');
        assert.equal(geolocation.listening, 1);

        geolocation.report(9);

        assert.equal(await result, reading(9, '101532'));
    });

    it('gives the most accurate position that there was when the time runs out', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 30000, accuracy: 10 });

        geolocation.report(45);
        geolocation.report(25);
        geolocation.report(70);
        mock.timers.tick(29999);

        assert.equal(await stateOf(result), 'pending');

        mock.timers.tick(1);

        assert.equal(await result, reading(25));
        assert.equal(windows[0].closed, true);
    });

    it('gives nothing when the time runs out without a position', async () => {
        const { receiver, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 5000, accuracy: 0 });

        mock.timers.tick(5000);

        assert.equal(await result, '');
        assert.equal(windows[0].closed, true);
    });

    it('waits 3 seconds when the logic gives no time, at least 1 second, and at most 10 minutes', async () => {
        for( const [waitTime, expected] of [[undefined, 3000], [0, 3000], [200, 1000], [86400000, 600000]] ) {
            const { receiver } = createReceiver();
            const result = receiver.read({ waitTime, accuracy: 0 });

            mock.timers.tick(expected - 1);
            assert.equal(await stateOf(result), 'pending', `waitTime ${waitTime}`);

            mock.timers.tick(1);
            assert.equal(await result, '', `waitTime ${waitTime}`);
        }
    });

    it('ends without a reading when the operator gives up, and tells the engine so', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 120000, accuracy: 20 });

        geolocation.report(80);
        mock.timers.tick(3000);
        windows[0].options.onCancel();

        assert.equal(await result, 'cancel');
        assert.equal(windows[0].closed, true);

        // the position that came in is still the last one that the receiver had
        assert.equal(receiver.readLast(), reading(80));

        // (nothing happens when the time of the reading that ended runs out)
        mock.timers.tick(120000);
        assert.equal(windows.length, 1);
    });

    it('ends at once when the browser may not say where the device is, and asks again the next time', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const refused = receiver.read({ waitTime: 120000, accuracy: 20 });

        geolocation.fail(PERMISSION_DENIED);

        assert.equal(await refused, '');
        assert.equal(windows.length, 0);
        assert.equal(geolocation.listening, 0);

        // the operator has allowed it meanwhile
        const allowed = receiver.read({ waitTime: 120000, accuracy: 20 });

        assert.equal(geolocation.listening, 1);

        geolocation.report(15);

        assert.equal(await allowed, reading(15));
    });

    it('gives the position that has just come in without waiting', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();
        geolocation.report(8);
        mock.timers.tick(4000);

        assert.equal(await receiver.read({ waitTime: 120000, accuracy: 20 }), reading(8));
        assert.equal(windows.length, 0);
        assert.equal(geolocation.started, 1);
    });

    it('starts from the position that has just come in when it is not accurate enough', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();
        geolocation.report(80);
        mock.timers.tick(1000);

        const result = receiver.read({ waitTime: 20000, accuracy: 20 });

        mock.timers.tick(1000);

        assert.equal(await stateOf(result), 'pending');
        assert.equal(windows[0].notes.at(-1), 'Accuracy so far: 80 m (wanted: 20 m)');
        assert.equal(geolocation.started, 1);

        mock.timers.tick(19000);

        assert.equal(await result, reading(80));
    });

    it('asks the browser anew when the last position came in a while ago', async () => {
        const { receiver, geolocation } = createReceiver();

        receiver.open();
        geolocation.report(8);
        mock.timers.tick(10 * 60 * 1000);

        const result = receiver.read({ waitTime: 120000, accuracy: 20 });

        assert.equal(await stateOf(result), 'pending');
        assert.equal(geolocation.started, 2);
        assert.equal(geolocation.listening, 1);

        geolocation.report(11);

        assert.equal(await result, reading(11, '102530'));
    });

    it('gives the position that came in a while ago when the browser has no other one', async () => {
        const { receiver, geolocation } = createReceiver();

        receiver.open();
        geolocation.report(8);
        mock.timers.tick(60000);

        const result = receiver.read({ waitTime: 3000, accuracy: 0 });

        mock.timers.tick(3000);

        assert.equal(await result, reading(8));
    });

    it('takes a reading for logic that did not open the receiver, and stops listening afterwards', async () => {
        const { receiver, geolocation } = createReceiver();
        const result = receiver.read({ waitTime: 10000, accuracy: 0 });

        assert.equal(geolocation.listening, 1);

        geolocation.report(30);

        assert.equal(await result, reading(30));
        assert.equal(geolocation.listening, 0);
        assert.equal(receiver.isOpen, false);
    });

    it('ends a reading that is waiting when the receiver is closed', async () => {
        const { receiver, geolocation, windows } = createReceiver();

        receiver.open();

        const result = receiver.read({ waitTime: 120000, accuracy: 20 });

        mock.timers.tick(1000);
        receiver.close();

        assert.equal(await result, '');
        assert.equal(windows[0].closed, true);
        assert.equal(geolocation.listening, 0);
    });

    it('forgets the last position when the receiver is opened again', () => {
        const { receiver, geolocation } = createReceiver();

        receiver.open();
        geolocation.report(20);
        receiver.close();

        assert.equal(receiver.readLast(), reading(20));

        receiver.open();

        assert.equal(receiver.readLast(), '');

        // (opening a receiver that is open changes nothing)
        geolocation.report(18);
        receiver.open();

        assert.equal(receiver.readLast(), reading(18));
        assert.equal(geolocation.listening, 1);
    });
});
