/**
 * One page at a time works with the files.
 *
 * Every page that runs the engine has all the files in its memory and saves them to the browser's
 * storage, so two of them would write over each other's work. A page therefore asks here before it
 * starts an engine:
 *
 *     const { waited } = await holdFiles({ onWaiting: () => show('CSEntry Web is open in another tab.') });
 *
 * When the promise resolves, the files are this page's until it goes away. The browser finds out by
 * itself that a page has gone, also when it crashed (Chrome can take some seconds for that after a
 * tab was closed), and one of the pages that wait is the next one.
 *
 * The browser's own locks (navigator.locks) do this. They exist only in a page that came from a
 * secure address: https, or localhost. For every other page a database does it. A browser changes the
 * version of a database only while no page has that database open, so a page that has changed the
 * version and leaves the database open is the only one that can have done so.
 *
 * When the operator goes to another address, the browser keeps the page for the "Back" button, for
 * minutes, with everything that it has and that it has asked for: the files, or to be the next one. It
 * throws such a page away when a message arrives for it, so a page that wants the files sends one from
 * time to time. That can take the browser some seconds. The page that is open and has the files answers
 * the message, and then CSEntry Web says that it is open somewhere else.
 *
 * file-store.js has a second safeguard, for whatever goes wrong here: a page looks before each save
 * whether another one has taken over the files.
 */

import { refusalOfBrowser } from './file-store.js';

const LOCK_NAME = 'csentry-web.files';

/** What a page that wants the files asks the others, and what the one that has them answers. */
const WHO_HAS_THE_FILES = 'who has the files?';
const THIS_PAGE_HAS_THEM = 'this page has the files';

/**
 * How long, in milliseconds, a page waits for the files before it says so, when another page has answered that
 * it has them (that one can be on its way out).
 */
const PATIENCE = 400;

/**
 * The same when no page has answered, but the browser says that one has them. That can be the former page of this tab,
 * which the browser has not put away yet (that was seen to take up to eight seconds), a page that is busy, or one of
 * an older version of CSEntry Web. When the browser does not say anything either, this page does not claim it.
 */
const PATIENCE_WITHOUT_ANSWER = 15000;

/**
 * After how many milliseconds a page that waits sends the message to the pages that the browser keeps
 * again, and a page that waits for a lock gives its request up and asks anew.
 */
const ASK_AGAIN_INTERVAL = 2000;

/**
 * While the browser clears the site's data, every request for the database ends at once, also one that was
 * waiting. A page that waits asks again after this many milliseconds, so many times. (The page that has the
 * files asks again sooner, because it has the applications and data in its memory.)
 */
const CLEARING_INTERVAL = 1000;
const CLEARING_ATTEMPTS = 10;

// (a connection that nothing refers to can be closed by the browser)
let heldConnection = null;

// the BroadcastChannel of the messages
let channel = null;

// whether the files are this page's, and what is done when another page says that it has them
let hasFiles = false;
let onOwner = () => { };

/**
 * Waits until no other page works with the files, and makes them this page's.
 *
 * @param {object} [options]
 * @param {function(): void} [options.onWaiting] called when another page has the files, once
 * @param {LockManager|null} [options.locks] the browser's locks
 * @param {IDBFactory|null} [options.databases] the browser's databases, for a page that has no locks
 * @param {function(new: BroadcastChannel, string)|null} [options.Channel] the browser's channels between pages
 * @returns {Promise<{ waited: boolean }>} whether onWaiting was called
 */
export async function holdFiles({ onWaiting = () => { }, locks = globalThis.navigator?.locks, databases = globalThis.indexedDB, Channel = globalThis.BroadcastChannel } = { }) {
    let waited = false;
    let isTaken = false;
    let isLate = false;

    const waiting = () => {
        if( !waited && !hasFiles ) {
            waited = true;
            onWaiting();
        }
    };

    // what the browser knows
    const onTaken = () => {
        isTaken = true;

        if( isLate )
            waiting();
    };

    onOwner = () => setTimeout(waiting, PATIENCE);

    const stopAsking = askOtherPages(Channel);

    const timer = setTimeout(() => {
        isLate = true;

        if( isTaken )
            waiting();
    }, PATIENCE_WITHOUT_ANSWER);

    try {
        if( !( locks && await holdLock(locks, onTaken) ) )
            await holdDatabase(databases, onTaken);
    }

    finally {
        clearTimeout(timer);
        stopAsking();
        onOwner = () => { };
    }

    hasFiles = true;

    return { waited };
}

/**
 * Asks the other pages which one has the files, now and from time to time. The browser throws away the pages that
 * it keeps for the "Back" button when they get such a message.
 * @returns {function(): void} ends that
 */
function askOtherPages(Channel) {
    // this page listens from now on, because it can be the next one that is left
    if( channel === null ) {
        try {
            channel = new Channel(LOCK_NAME);
        }

        catch( error ) {
            console.warn('The other pages cannot be asked whether they work with the files:', error);
            return () => { };
        }

        channel.onmessage = ({ data }) => {
            if( data === WHO_HAS_THE_FILES && hasFiles )
                channel.postMessage(THIS_PAGE_HAS_THEM);

            else if( data === THIS_PAGE_HAS_THEM )
                onOwner();
        };

        channel.unref?.();
    }

    channel.postMessage(WHO_HAS_THE_FILES);

    const timer = setInterval(() => channel.postMessage(WHO_HAS_THE_FILES), ASK_AGAIN_INTERVAL);

    // (in Node: a program does not stay alive for this)
    timer.unref?.();

    return () => clearInterval(timer);
}

/**
 * Holds the files with the browser's locks.
 * @param {function(): void} onTaken called when another page has the lock
 * @returns {Promise<boolean>} false when the browser does not let this page use its locks
 */
async function holdLock(locks, onTaken) {
    // held until the page goes away
    const hold = resolve => {
        resolve(true);

        return new Promise(() => { });
    };

    let isFree;

    try {
        isFree = await new Promise((resolve, reject) => {
            locks.request(LOCK_NAME, { ifAvailable: true }, lock => ( lock !== null ) ? hold(resolve) : resolve(false)).catch(reject);
        });
    }

    catch( error ) {
        console.warn('The locks of the browser cannot be used:', error);
        return false;
    }

    if( isFree )
        return true;

    onTaken();

    // When Chrome throws away a page that it kept and that had the lock, it does not grant the lock to a
    // request that was already waiting then. So this page asks anew from time to time.
    for(;;) {
        const asking = new AbortController();
        const timer = setTimeout(() => asking.abort(), ASK_AGAIN_INTERVAL);

        // (in Node: a program does not stay alive for this)
        timer.unref?.();

        try {
            return await new Promise((resolve, reject) => {
                locks.request(LOCK_NAME, { signal: asking.signal }, () => hold(resolve)).catch(reject);
            });
        }

        catch( error ) {
            // (an error is one: another page has the files)
            if( !asking.signal.aborted )
                throw error;
        }

        finally {
            clearTimeout(timer);
        }
    }
}

/**
 * Holds the files with the version of a database.
 * @param {function(): void} onTaken called when another page has the database open
 */
async function holdDatabase(databases, onTaken, attempts = CLEARING_ATTEMPTS) {
    // (the storage of the files says what that means: file-store.js)
    if( !databases )
        return;

    let version;

    while( heldConnection === null ) {
        let connection;

        try {
            connection = await openLock(databases, version, onTaken);
        }

        catch( error ) {
            if( error.name !== 'AbortError' || --attempts < 0 )
                throw error;

            await new Promise(resolve => setTimeout(resolve, CLEARING_INTERVAL));
            version = undefined;
            continue;
        }

        // the version was changed for this page: every other one had closed the database
        if( connection?.isOurs ) {
            heldConnection = connection.database;

            // the browser took the database away: the site's data was cleared
            heldConnection.onclose = () => {
                heldConnection = null;
                holdDatabaseAgain(databases);
            };
        }

        // Another page was faster, or this page has just asked which version there is: the next one is asked for.
        else if( connection ) {
            version = connection.database.version + 1;
            connection.database.close();
        }

        // (the version is higher than the one asked for)
        else
            version = undefined;
    }
}

/**
 * Makes the database of the lock again: the next page would find nobody who has it. (There is a pause before
 * each request, because it fails while the browser still clears the site's data.)
 */
async function holdDatabaseAgain(databases) {
    for( let pause = 100; heldConnection === null; pause = Math.min(1.25 * pause, ASK_AGAIN_INTERVAL) ) {
        await new Promise(resolve => setTimeout(resolve, pause));

        try {
            await holdDatabase(databases, () => { }, 0);
        }

        catch( error ) {
            console.warn('The files could not be held again yet:', error);
        }
    }
}

/**
 * Opens the database of the lock.
 * @param {number|undefined} version the version to change it to; undefined for the one that it has
 * @returns {Promise<{ database: IDBDatabase, isOurs: boolean }|null>} null when its version is higher
 */
function openLock(databases, version, onTaken) {
    return new Promise((resolve, reject) => {
        // (when another page has the database open, the request is answered when that page has gone)
        const request = ( version === undefined ) ? databases.open(LOCK_NAME) : databases.open(LOCK_NAME, version);
        let isOurs = false;

        // (also for a database that did not exist)
        request.onupgradeneeded = () => {
            isOurs = true;
        };

        // (the browser says this when the other page has heard of the request: not while that one is busy)
        request.onblocked = onTaken;

        request.onsuccess = () => resolve({ database: request.result, isOurs });

        request.onerror = () => {
            if( request.error?.name === 'VersionError' )
                resolve(null);

            else
                reject(refusalOfBrowser(request.error, 'The browser did not say whether another page works with the files.'));
        };
    });
}
