/**
 * Positions for the logic's gps function, taken from the browser the way CSEntry takes them on
 * Android: the logic opens one receiver, readings are taken from it, and the logic closes it.
 *
 *     gps(open)                   open()        starts listening to the browser's positions
 *     gps(read, seconds, meters)  read()        the first position that is accurate enough or, when
 *                                               the time runs out, the most accurate one there was
 *     gps(readlast)               readLast()    the last position that came in, without waiting
 *     gps(close)                  close()
 *
 * A reading is the text that the engine reads: latitude;longitude;altitude;satellites;accuracy;time
 * (see formatGpsReading); no text means no reading, and "cancel" that the operator gave up.
 */

/** A position that came in this short a while ago (milliseconds) is where the device is now. */
const FRESH = 5000;

/** A reading that takes longer than this (milliseconds) shows its window. */
const SHOW_AFTER = 400;

/** The error of the browser that is final: it may not say where the device is. */
const PERMISSION_DENIED = 1;

export class GpsReceiver {
    /**
     * @param {object} options
     * @param {function(object): { note(text: string): void, close(): void }} options.showWaiting
     *        shows the window that a reading waits in: { title, message, duration, onCancel }
     * @param {Geolocation} [options.geolocation] where positions come from (the browser's)
     * @param {Permissions} [options.permissions] what says whether positions may be asked for
     */
    constructor({ showWaiting, geolocation = globalThis.navigator?.geolocation, permissions = globalThis.navigator?.permissions }) {
        this._showWaiting = showWaiting;
        this._geolocation = geolocation ?? null;
        this._permission = null;

        this._opened = false;
        this._watch = null;
        this._position = null;
        this._receivedAt = 0;
        this._last = '';
        this._readings = new Set();

        // (to refuse to open a receiver that the operator has blocked for this site; a browser
        // that does not answer this is asked for positions, and answers then)
        try {
            permissions?.query({ name: 'geolocation' }).then(status => this._permission = status, () => { });
        }

        catch {
        }
    }

    /** Whether the logic has the receiver open. */
    get isOpen() {
        return this._opened;
    }

    /** Opens the receiver. @returns {boolean} false when there are no positions to be had */
    open() {
        if( this._geolocation === null || this._permission?.state === 'denied' )
            return false;

        if( !this._opened ) {
            this._opened = true;
            this._last = '';
        }

        this._listen();

        return true;
    }

    /** Closes the receiver; a reading that is waiting ends without one. */
    close() {
        this._opened = false;

        for( const reading of [...this._readings] )
            reading.finish('');

        this._stopListening();
    }

    /** The last position that came in since the receiver was opened, or no text. */
    readLast() {
        return this._last;
    }

    /**
     * Takes a reading.
     * @param {object} request waitTime: how long to wait, in milliseconds; accuracy: the accuracy
     *                         wanted, in meters (0 when any position will do); dialogText: what the
     *                         application wants to say meanwhile
     * @returns {Promise<string>} the reading, no text when there was none, or "cancel"
     */
    read({ waitTime, accuracy, dialogText } = {}) {
        if( this._geolocation === null )
            return Promise.resolve('');

        const wait = Math.min(Math.max(Number(waitTime) || 3000, 1000), 600000);
        const wanted = ( Number(accuracy) > 0 ) ? Number(accuracy) : 0;
        const goodEnough = position => ( wanted === 0 || position.coords.accuracy <= wanted );

        const before = this._position;
        const fresh = ( before !== null && Date.now() - this._receivedAt <= FRESH );

        if( fresh && goodEnough(before) )
            return Promise.resolve(formatGpsReading(before));

        // a browser does not repeat a position while nothing moves, so one that came in a while ago
        // may still be right, or may be where the device was: the browser is asked anew
        if( before !== null && !fresh )
            this._stopListening();

        this._listen();

        return new Promise(resolve => {
            let best = fresh ? before : null;
            let waiting = null;
            let noteText = '';

            const note = text => {
                noteText = text;
                waiting?.note(text);
            };

            const noteAccuracy = () => note(`Accuracy so far: ${Math.round(best.coords.accuracy)} m (wanted: ${wanted} m)`);

            const reading = {
                onPosition: position => {
                    if( best === null || position.coords.accuracy <= best.coords.accuracy )
                        best = position;

                    if( goodEnough(best) )
                        reading.finish(formatGpsReading(best));

                    else
                        noteAccuracy();
                },

                onError: error => {
                    if( error.code === PERMISSION_DENIED )
                        reading.finish('');

                    // anything else can pass (no signal at the moment): the reading goes on waiting
                    else if( best === null )
                        note('The position is not available at the moment.');
                },

                finish: result => {
                    if( !this._readings.delete(reading) )
                        return;

                    clearTimeout(showTimer);
                    clearTimeout(timer);
                    waiting?.close();

                    // (a reading that the logic takes without opening the receiver first)
                    if( !this._opened )
                        this._stopListening();

                    resolve(result);
                }
            };

            this._readings.add(reading);

            if( best !== null )
                noteAccuracy();

            const showTimer = setTimeout(() => {
                waiting = this._showWaiting({
                    title: 'Obtaining GPS Location',
                    message: dialogText || 'Please wait while the position is obtained.',
                    duration: wait - SHOW_AFTER,
                    onCancel: () => reading.finish('cancel')
                });

                waiting.note(noteText);
            }, SHOW_AFTER);

            // when the time runs out, a position that is not as accurate as wanted is still a reading
            const timer = setTimeout(() => {
                const position = best ?? before;
                reading.finish(( position !== null ) ? formatGpsReading(position) : '');
            }, wait);
        });
    }

    _listen() {
        if( this._watch !== null )
            return;

        this._watch = this._geolocation.watchPosition(
            position => {
                this._position = position;
                this._receivedAt = Date.now();
                this._last = formatGpsReading(position);

                for( const reading of [...this._readings] )
                    reading.onPosition(position);
            },

            error => {
                // (after this error the browser reports nothing more: a later open or reading asks anew)
                if( error.code === PERMISSION_DENIED )
                    this._stopListening();

                for( const reading of [...this._readings] )
                    reading.onError(error);
            },

            { enableHighAccuracy: true });
    }

    _stopListening() {
        if( this._watch !== null )
            this._geolocation.clearWatch(this._watch);

        this._watch = null;
        this._position = null;
    }
}


/**
 * A position as the engine reads it: latitude;longitude;altitude;satellites;accuracy;time, the
 * time as HHmmss on the clock of the device. The engine reads -1 as "not known": a browser does
 * not say how many satellites it used, and not always how high the place is.
 */
export function formatGpsReading(position) {
    const { latitude, longitude, altitude, accuracy } = position.coords;
    const time = new Date(position.timestamp || Date.now());
    const two = number => String(number).padStart(2, '0');
    const known = number => ( typeof number === 'number' && Number.isFinite(number) ) ? number.toFixed(9) : '-1';

    return [
        latitude.toFixed(9),
        longitude.toFixed(9),
        known(altitude),
        '-1',
        known(accuracy),
        `${two(time.getHours())}${two(time.getMinutes())}${two(time.getSeconds())}`
    ].join(';');
}
