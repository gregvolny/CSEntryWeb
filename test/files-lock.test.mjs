// One page at a time works with the files (web/engine/files-lock.js).
//
// The browser's locks and databases are replaced by small models of them that do what the standards say:
// a lock is given in the order in which it was asked for; the version of a database is changed only when
// every other page has closed it. The real ones are tried in test/browser/storage.mjs. The time that the
// pages wait is pretended as well (helpers/time.mjs).

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { pretendTime } from './helpers/time.mjs';

/** Lets everything that can go on without waiting for a time do so. */
const turn = () => new Promise(resolve => setImmediate(resolve));

async function turns(count = 20) {
    for( let index = 0; index < count; ++index )
        await turn();
}

let pages = 0;

/** A page with a copy of the module of its own; what it has in the browser goes away with it. */
async function openPage(browser) {
    const { holdFiles } = await import(`../web/engine/files-lock.js?page=${++pages}`);
    const page = { waiting: 0, result: null, error: null };

    const { locks, databases, Channel, close, leave, fallSilent, ignoreMessages, isThere } = browser.connect();

    page.close = close;
    page.leave = leave;
    page.fallSilent = fallSilent;
    page.ignoreMessages = ignoreMessages;
    page.isThere = isThere;

    const started = performance.now();

    const onWaiting = () => {
        ++page.waiting;

        // (how long the page waited before it said so)
        page.patience = performance.now() - started;
    };

    holdFiles({ onWaiting, locks, databases, Channel }).then(result => { page.result = result; }, error => { page.error = error; });

    return page;
}

// When a window goes to another address (leave), Chrome keeps its page for the "Back" button, with all that it has
// and has asked for. It throws the page away when a message arrives for it, and for some other reasons. The models
// do that as Chrome was seen to do it (test/browser/storage.mjs, the parts "left" and "passing").

/**
 * The locks of a browser: navigator.locks for the pages of one site. A page that is kept keeps its lock, or gets it when
 * it is its turn. It is thrown away when somebody asks for the lock then, and a request that was waiting before is never
 * granted any more.
 */
function createLocks({ refuses = false } = { }) {
    const queue = [];
    let holder = null;

    const next = () => {
        if( holder !== null || queue.length === 0 )
            return;

        const entry = holder = queue.shift();

        if( entry.page.isKept )
            return;

        Promise.resolve(entry.callback({ name: 'lock' })).then(value => {
            entry.resolve(value);

            if( holder === entry ) {
                holder = null;
                next();
            }
        });
    };

    return {
        connect(page) {
            return {
                locks: {
                    request(name, options, callback) {
                        if( typeof options === 'function' )
                            [options, callback] = [{ }, options];

                        if( refuses )
                            return Promise.reject(new DOMException('not allowed', 'SecurityError'));

                        return new Promise((resolve, reject) => {
                            setImmediate(() => {
                                if( options.signal?.aborted ) {
                                    reject(options.signal.reason);
                                    return;
                                }

                                if( holder?.page.isKept ) {
                                    holder = null;
                                    queue.length = 0;
                                }

                                if( options.ifAvailable && ( holder !== null || queue.length > 0 ) ) {
                                    Promise.resolve(callback(null)).then(resolve);
                                    return;
                                }

                                const entry = { callback, resolve, page };

                                // (a request that has been granted cannot be given up any more)
                                options.signal?.addEventListener('abort', () => {
                                    if( queue.includes(entry) )
                                        queue.splice(queue.indexOf(entry), 1);

                                    if( holder !== entry )
                                        reject(options.signal.reason);
                                });

                                queue.push(entry);
                                next();
                            });
                        });
                    }
                },

                close() {
                    const others = queue.filter(entry => entry.page !== page);

                    if( holder?.page === page ) {
                        holder = null;

                        // (see above: these are never granted any more)
                        if( page.isKept )
                            others.length = 0;
                    }

                    queue.splice(0, queue.length, ...others);
                    next();
                }
            };
        }
    };
}

/**
 * The databases of a browser: indexedDB for the pages of one site (only what opening one involves). A page that is kept
 * and has a database open is thrown away when somebody wants another version of it. The request of a page that is kept is
 * not answered, and stays in front of all later ones. A request that has to wait for a page is told so when that page has
 * heard of it, which it does not while it is busy.
 */
function createDatabases() {
    let version = 0;
    let working = false;
    let isClearing = false;
    const connections = new Set();
    const requests = [];

    // called when a page has closed a connection, or has gone
    let changed = () => { };
    const change = () => new Promise(resolve => { changed = resolve; });

    // what the browser answers while it clears the site's data
    const end = request => {
        requests.shift();
        request.error = new DOMException('The connection was closed.', 'AbortError');
        request.onerror?.();
    };

    const isInTheWay = page => [...connections].some(connection => {
        if( connection.page !== page && connection.page.isKept )
            connections.delete(connection);

        return connections.has(connection);
    });

    // (the requests for a database are answered one after the other)
    const work = async () => {
        if( working )
            return;

        working = true;

        for( let entry = requests[0]; entry; entry = requests[0] ) {
            const { request, wanted, page } = entry;

            await turn();

            while( page.isKept && !page.isClosed )
                await change();

            if( page.isClosed ) {
                requests.shift();
                continue;
            }

            if( isClearing ) {
                end(request);
                continue;
            }

            if( wanted !== undefined && wanted < version ) {
                requests.shift();
                request.error = new DOMException('The requested version is less than the existing version.', 'VersionError');
                request.onerror?.();
                continue;
            }

            const target = wanted ?? ( version || 1 );

            if( target > version ) {
                if( isInTheWay(page) && [...connections].every(connection => !connection.page.isSilent) )
                    request.onblocked?.();

                while( ( isInTheWay(page) || page.isKept ) && !page.isClosed )
                    await change();

                if( page.isClosed || isClearing )
                    continue;

                version = target;
                request.onupgradeneeded?.();
                await turn();

                if( page.isClosed )
                    continue;
            }

            const connection = {
                version,
                page,

                close() {
                    connections.delete(connection);
                    changed();
                }
            };

            connections.add(connection);
            requests.shift();
            request.result = connection;
            request.onsuccess?.();
        }

        working = false;
    };

    return {
        get version() {
            return version;
        },

        /** The site's data is cleared, in every page: each request that waits, or is made during that, fails. */
        async clear(duration) {
            isClearing = true;
            version = 0;

            for( const connection of [...connections] ) {
                connection.close();
                connection.onclose?.();
            }

            await new Promise(resolve => setTimeout(resolve, duration));
            isClearing = false;
        },

        connect(page) {
            page.changed = () => changed();

            return {
                databases: {
                    open(name, wanted) {
                        const request = { };

                        requests.push({ request, wanted, page });
                        setImmediate(work);

                        return request;
                    }
                },

                close() {
                    for( const connection of [...connections] ) {
                        if( connection.page === page )
                            connection.close();
                    }

                    changed();
                }
            };
        }
    };
}

/**
 * A browser that has both, or only one of them, and channels between its pages: a message throws away the pages that are
 * kept, and reaches the others.
 */
function createBrowser(locks, databases, { hasChannels = true } = { }) {
    const open = new Set();

    return {
        connect() {
            const page = { isKept: false, isClosed: false, isSilent: false, isDeaf: false, listener: null, changed: () => { } };
            const connectedLocks = locks?.connect(page);
            const connectedDatabases = databases?.connect(page);

            page.close = () => {
                page.isClosed = true;
                open.delete(page);
                connectedLocks?.close();
                connectedDatabases?.close();
            };

            open.add(page);

            return {
                locks: connectedLocks?.locks ?? null,
                databases: connectedDatabases?.databases ?? null,

                Channel: class {
                    constructor() {
                        if( !hasChannels )
                            throw new DOMException('not allowed', 'SecurityError');
                    }

                    set onmessage(listener) {
                        page.listener = listener;
                    }

                    postMessage(data) {
                        // (nothing runs in a page that is kept)
                        if( page.isKept )
                            return;

                        setImmediate(() => {
                            for( const other of open ) {
                                if( other === page || other.listener === null )
                                    continue;

                                if( other.isKept )
                                    other.close();

                                else if( !other.isSilent && !other.isDeaf )
                                    other.listener({ data });
                            }
                        });
                    }
                },

                close: page.close,

                leave() {
                    page.isKept = true;
                    page.changed();
                },

                /** From now on the page answers nobody: it computes, or it is on its way out. */
                fallSilent() {
                    page.isSilent = true;
                },

                /** The page is one of an older version, which does not know the messages. */
                ignoreMessages() {
                    page.isDeaf = true;
                },

                /** Whether the browser still has the page. */
                isThere: () => !page.isClosed
            };
        }
    };
}

const BROWSERS = [
    ['the locks of the browser', () => createBrowser(createLocks(), createDatabases())],
    ['a database, where the page has no locks (an address that is not secure)', () => createBrowser(null, createDatabases())],
    ['a database, when the browser does not let the page use its locks', () => createBrowser(createLocks({ refuses: true }), createDatabases())]
];

// (a browser that does not let a page use its locks is told to the console, for whoever looks for the reason)
const { warn } = console;

before(() => { console.warn = () => { }; });
after(() => { console.warn = warn; });

describe('One page works with the files', () => {
    const has = page => page.result !== null;

    for( const [what, create] of BROWSERS ) {
        describe(`with ${what}`, () => {
            it('the first page has them at once; another one waits, says so, and gets them when the first has gone', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');
                assert.deepEqual(first.result, { waited: false });
                assert.equal(first.waiting, 0);

                const second = await openPage(browser);

                await time.until(() => second.waiting > 0, 'the second page to say that it waits');

                // (the page can be the same one, loaded again)
                assert.ok(second.patience >= 390 && second.patience < 1000, `it says so after a moment, and not after ${second.patience} ms`);

                await time.pass(10000);
                assert.equal(has(second), false);

                first.close();
                await time.until(() => has(second), 'the second page to have the files');

                assert.deepEqual(second.result, { waited: true });
                assert.equal(second.waiting, 1);
                assert.equal(second.error, null);
            });

            it('a page that waits only for a moment says nothing', async t => {
                const time = pretendTime(t);
                const browser = create();
                const before = await openPage(browser);

                await time.until(() => has(before), 'the first page to have the files');

                const after = await openPage(browser);

                await time.pass(250);
                assert.equal(has(after), false);

                before.close();
                await time.until(() => has(after), 'the second page to have the files');
                await time.pass(10000);

                assert.deepEqual(after.result, { waited: false });
                assert.equal(after.waiting, 0);
            });

            it('a page that has to wait until the browser has put away the one before it in the same window says nothing', async t => {
                const time = pretendTime(t);
                const browser = create();
                const before = await openPage(browser);

                await time.until(() => has(before), 'the first page to have the files');
                before.fallSilent();

                const after = await openPage(browser);

                await time.pass(8000);
                assert.equal(has(after), false);

                before.close();
                await time.until(() => has(after), 'the second page to have the files');
                await time.pass(60000);

                assert.deepEqual(after.result, { waited: false });
                assert.equal(after.waiting, 0);
            });

            it('says so too, only later, when the page that has them does not know the question, as one of an older version', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');
                first.ignoreMessages();

                const second = await openPage(browser);

                await time.until(() => second.waiting > 0, 'the second page to say that it waits');
                assert.ok(second.patience >= 14990 && second.patience < 16000, `after ${second.patience} ms`);
                assert.equal(has(second), false);

                first.close();
                await time.until(() => has(second), 'the second page to have the files');
                assert.deepEqual(second.result, { waited: true });
                assert.equal(second.waiting, 1);
            });

            it('of many pages that start together exactly one has them, and each gets its turn', async t => {
                const time = pretendTime(t);
                const browser = create();
                const open = [];

                for( let index = 0; index < 6; ++index )
                    open.push(await openPage(browser));

                for( let left = open.length; left > 0; --left ) {
                    await time.until(() => open.some(has), 'one of the pages to have the files');
                    await time.pass(10000);

                    const holders = open.filter(has);

                    assert.equal(holders.length, 1, `${holders.length} pages have the files, ${left} are open`);
                    assert.equal(open.filter(page => page.error !== null).length, 0);

                    holders[0].close();
                    open.splice(open.indexOf(holders[0]), 1);
                }
            });

            it('a page that goes away while it waits is not in the way of the next one', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');

                const impatient = await openPage(browser);
                const patient = await openPage(browser);

                await turns();
                impatient.close();
                first.close();
                await time.until(() => has(patient), 'the page that waited to have the files');

                assert.equal(has(impatient), false);
            });

            it('a page that goes to another address while it waits is not in the way of the others, although the browser keeps it', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');

                const impatient = await openPage(browser);
                const patient = await openPage(browser);

                await time.until(() => impatient.waiting > 0 && patient.waiting > 0, 'the others to say that they wait');
                impatient.leave();

                const late = await openPage(browser);

                await time.pass(100);
                first.close();
                await time.until(() => has(patient) || has(late), 'one of the others to have the files');
                await time.pass(10000);

                const [next, last] = has(patient) ? [patient, late] : [late, patient];

                assert.equal(has(last), false);
                next.close();
                await time.until(() => has(last), 'the last one to have the files');
                assert.deepEqual([impatient, patient, late].map(page => page.error), [null, null, null]);
            });

            it('a page that goes to another address while it waits is not in the way of one that already waits behind it', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');

                const impatient = await openPage(browser);

                await time.until(() => impatient.waiting > 0, 'the second page to say that it waits');

                const patient = await openPage(browser);

                // (what this page asks for at its beginning has reached the browser, and nobody comes after it)
                await turns();
                impatient.leave();
                first.close();

                await time.until(() => has(patient), 'the third page to have the files');
                assert.deepEqual([impatient, patient].map(page => page.error), [null, null]);
            });

            it('a page that the browser keeps for the "Back" button stays there while nobody waits for the files', async t => {
                const time = pretendTime(t);
                const browser = create();
                const first = await openPage(browser);

                await time.until(() => has(first), 'the first page to have the files');

                const second = await openPage(browser);

                await time.until(() => second.waiting > 0, 'the second page to say that it waits');
                second.leave();
                await time.pass(60000);
                assert.equal(second.isThere(), true, 'the page that works with the files had the browser throw it away');
            });
        });
    }

    it('a page that waits gets them when the window that has them goes to another address, although the browser keeps its page', async t => {
        const time = pretendTime(t);
        const browser = createBrowser(createLocks(), createDatabases());
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');

        const second = await openPage(browser);
        const third = await openPage(browser);

        await time.until(() => second.waiting > 0 && third.waiting > 0, 'the other pages to say that they wait');
        first.leave();

        await time.until(() => has(second) || has(third), 'one of them to have the files');
        await time.pass(10000);

        assert.equal([second, third].filter(has).length, 1);
        assert.deepEqual([second, third].map(page => [page.waiting, page.error]), [[1, null], [1, null]]);

        // and then the other one
        [second, third].find(has).close();
        await time.until(() => has(second) && has(third), 'the other one to have the files');
    });

    it('says so too, only later, when the page that has the lock is too busy to answer', async t => {
        const time = pretendTime(t);
        const browser = createBrowser(createLocks(), createDatabases());
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');
        first.fallSilent();

        const second = await openPage(browser);

        await time.until(() => second.waiting > 0, 'the second page to say that it waits');
        assert.ok(second.patience >= 14990 && second.patience < 16000, `after ${second.patience} ms`);
        assert.equal(has(second), false);
    });

    it('says so at once when the browser itself says it only after that time', async t => {
        const time = pretendTime(t);
        const browser = createBrowser(createLocks(), createDatabases());
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');
        first.fallSilent();

        // a browser that takes twenty seconds for the first question about its locks
        const { locks, ...others } = browser.connect();

        const slowLocks = {
            async request(name, options, callback) {
                if( options.ifAvailable )
                    await new Promise(resolve => setTimeout(resolve, 20000));

                return locks.request(name, options, callback);
            }
        };

        const second = await openPage({ connect: () => ({ ...others, locks: slowLocks }) });

        await time.until(() => second.waiting > 0, 'the second page to say that it waits');
        assert.ok(second.patience >= 19990 && second.patience < 21000, `after ${second.patience} ms`);
        assert.equal(has(second), false);
    });

    // (seen in Chrome after a crash, until it was started once more: CSEntry Web says then that its start takes unusually long)
    for( const [silent, others] of [
        ['locks', () => ({ locks: { request: () => new Promise(() => { }) }, databases: createDatabases().connect({ }).databases })],
        ['database', () => ({ locks: null, databases: { open: () => ({ }) } })]
    ] ) {
        it(`does not say that another page has the files when the browser does not answer at all about its ${silent}`, async t => {
            const time = pretendTime(t);
            const { Channel } = createBrowser(null, null).connect();
            const page = await openPage({ connect: () => ({ ...others(), Channel }) });

            await time.pass(60000);
            assert.deepEqual([page.waiting, page.result, page.error], [0, null, null]);
        });
    }

    it('works with the files alone too when the browser lets the pages send no messages', async t => {
        const time = pretendTime(t);
        const browser = createBrowser(createLocks(), createDatabases(), { hasChannels: false });
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');

        const second = await openPage(browser);

        await time.until(() => second.waiting > 0, 'the second page to say that it waits');
        assert.equal(has(second), false);

        first.close();
        await time.until(() => has(second), 'the second page to have the files');
        assert.deepEqual(second.result, { waited: true });
    });

    it('has the files again after the data of the site was cleared, although the database went with it', async t => {
        const time = pretendTime(t);
        const databases = createDatabases();
        const browser = createBrowser(null, databases);
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');

        // (long enough for its first attempt to fail)
        await time.passUntil(databases.clear(150));
        assert.equal(databases.version, 0);
        await time.until(() => databases.version > 0, 'the first page to have made the database again');

        const second = await openPage(browser);

        await time.until(() => second.waiting > 0 || has(second), 'the second page to say that it waits');
        assert.equal(second.result, null, 'two pages work with the files');

        first.close();
        await time.until(() => has(second), 'the second page to have the files');
        assert.deepEqual(second.result, { waited: true });
    });

    it('a page that waits goes on waiting when the data of the site is cleared', async t => {
        const time = pretendTime(t);
        const databases = createDatabases();
        const browser = createBrowser(null, databases);
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');

        const second = await openPage(browser);

        await time.until(() => second.waiting > 0, 'the second page to say that it waits');
        await time.passUntil(databases.clear(150));

        // (long enough for the second page to have asked again)
        await time.pass(10000);
        assert.deepEqual([second.result, second.error], [null, null], 'the first page has the files again, before the second one asks');

        first.close();
        await time.until(() => has(second) || second.error !== null, 'the second page to have the files');
        assert.deepEqual([second.result, second.waiting, second.error], [{ waited: true }, 1, null]);
    });

    it('does not take the database for a way round another page, when the browser gives up the request of a page that waits', async t => {
        const time = pretendTime(t);
        const browser = createBrowser(createLocks(), createDatabases());
        const first = await openPage(browser);

        await time.until(() => has(first), 'the first page to have the files');

        // the browser says that another page has the lock, and fails after that
        const { locks, ...others } = browser.connect();

        const failingLocks = {
            request: (name, options, callback) => options.ifAvailable ? locks.request(name, options, callback) :
                                                                        Promise.reject(new DOMException('The browser is closed.', 'UnknownError'))
        };

        const second = await openPage({ connect: () => ({ ...others, locks: failingLocks }) });

        await time.until(() => has(second) || second.error !== null, 'the second page to end its request');
        assert.equal(second.result, null, 'two pages work with the files');
        assert.equal(second.error.name, 'UnknownError');
    });

    it('does not keep a page from starting where the browser has neither', async t => {
        const time = pretendTime(t);
        const page = await openPage(createBrowser(null, null));

        await time.until(() => has(page), 'the page to start');
        assert.deepEqual(page.result, { waited: false });
    });

    it('fails when the browser does not say whether another page has them', async t => {
        const time = pretendTime(t);

        // (the name of an error that is over in a moment is another one)
        const databases = {
            open() {
                const request = { };

                setImmediate(() => {
                    request.error = new DOMException('Internal error opening backing store for indexedDB.open.', 'UnknownError');
                    request.onerror();
                });

                return request;
            }
        };

        const page = await openPage({ connect: () => ({ locks: null, databases, close() { } }) });

        await time.until(() => page.error !== null, 'the page to fail');
        assert.equal(page.result, null);
        assert.equal(page.error.name, 'UnknownError');
    });

    it('says what to do when the browser is set to let the site save nothing', async t => {
        const time = pretendTime(t);

        // (as Chrome says it)
        const databases = {
            open() {
                const request = { };

                setImmediate(() => {
                    request.error = new DOMException('The user denied permission to access the database.', 'UnknownError');
                    request.onerror();
                });

                return request;
            }
        };

        const page = await openPage({ connect: () => ({ locks: null, databases, close() { } }) });

        await time.until(() => page.error !== null, 'the page to fail');
        assert.match(page.error.message, /^This browser is set not to let CSEntry Web save anything on this device, .+ Allow this address to save data .+ \(The user denied permission to access the database\.\)$/);
    });
});
