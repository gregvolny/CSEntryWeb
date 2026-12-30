/**
 * CSEntry Web as an application that is installed and starts without a network.
 *
 * The service worker (web/sw.js) keeps the files of the web application; file-server.js registers
 * it. This module tells the page what the worker has done and passes the wishes of the page on to
 * it. It shows nothing: what the operator sees is up to the page.
 *
 *     import * as pwa from './engine/pwa.js';
 *
 *     pwa.events.addEventListener('change', () => show(pwa.getState()));
 *     pwa.events.addEventListener('updatewaiting', ...);      a new version was downloaded and waits
 *     pwa.events.addEventListener('workerback', ...);         the worker is there again after the browser deleted it
 *     pwa.events.addEventListener('appinstalled', ...);       the operator installed CSEntry Web
 *
 *     await pwa.start();                    once the page runs: the worker is asked to keep the files
 *     await pwa.addressOf('CSPro.js')       the address for a file that the page loads after its start
 *
 *     pwa.getState()                        { status, version, files, complete, keeping, problem, endsWithUpdate, nextIsComplete }
 *     pwa.hasWorker()                       whether pages of applications can be shown at the moment
 *     await pwa.checkForUpdate()            whether a new version was found; it then waits
 *     await pwa.applyUpdate()               the new version takes over and the page is loaded again
 *     await pwa.forgetKeptCopy()            the next time, the page comes from the server
 *
 *     pwa.canInstall()                      whether the browser lets the page offer the installation
 *     await pwa.install()                   the browser asks the operator; true when the answer was yes
 *     pwa.isStandalone()                    whether this is the window of the installed application
 *
 *     await pwa.requestPersistentStorage()  { supported, persisted }
 *     await pwa.storageEstimate()           { supported, usage, quota, persisted }
 *
 * The page is never loaded again by this module unless the page asked for it with applyUpdate().
 *
 * Where there is no service worker (a plain http address, Node) everything answers "not available",
 * and nothing fails.
 */

const IN_PAGE = typeof window === 'object' && typeof document === 'object' && typeof navigator === 'object';

// how long the worker gets to say what it keeps, and how often it is asked (a worker of before
// there were lists never answers)
const VERSION_PATIENCE = 5000;
const VERSION_ATTEMPTS = 3;

// After this time without an answer the worker is asked again to keep the files. The download goes
// on meanwhile: asking again does not start another one, and it keeps the browser from stopping a
// worker that takes long (a browser gives a worker a few minutes for one request).
const KEEP_PATIENCE = 4 * 60 * 1000;

// how often in a row that may happen before the page stops asking
const KEEP_ATTEMPTS = 30;

// how long to wait before the files are tried again; twice as long after every failure
const RETRY_FIRST = 15 * 1000;
const RETRY_LONGEST = 5 * 60 * 1000;

// how long the browser gets to find out whether the server has a new version
const LOOK_PATIENCE = 20000;

// how long the new version gets to take over, once it was asked to; and how often the page looks
// whether a still newer one has taken its place meanwhile
const TAKEOVER_PATIENCE = 20000;
const TAKEOVER_INTERVAL = 200;

// how long a worker that is registered again gets to answer for this page
const CLAIM_PATIENCE = 10000;

// the names of the caches of the worker begin like this (CACHE_PREFIX in sw.js)
const CACHE_PREFIX = 'csentry-web-';

/** The events "change" (what getState() or canInstall() say has changed), "updatewaiting", "workerback" and "appinstalled". */
export const events = new EventTarget();

let starting = null;
let started = false;
let registration = null;

// what the worker that serves this page keeps
let kept = { version: null, files: 0, complete: false, problem: null };
let keeping = false;
let keepLoop = null;

// a new version is downloaded and waits; or it took over because another window asked for it
let updateWaiting = false;
let behind = false;

// the new version that waits keeps nothing: the server gave it no list of the files
let nextKeepsNothing = false;

// it waits without the files that it should have, and could not get them: it is not offered
let nextLacksFiles = false;

// A worker had to start without the list of the files, and one with the list is installed in its place
// (installWithList). When it was the one that runs, the other one takes over by itself (replaceWorker).
let isListInstalled = false;
let replacing = false;
let versionAtStart;

// the browser has deleted the worker, and the page is getting it back (getWorkerBack)
let returning = false;

// this page asked the new version to take over, and loads itself again when that has happened
let reloading = false;

// How this page was loaded: whether there was a worker at that time, and whether the page came through
// it (it does not when the operator loads it with shift + reload).
const wasControlled = IN_PAGE && !!navigator.serviceWorker?.controller;
const hadWorker = ( IN_PAGE && 'serviceWorker' in navigator ) ?
    navigator.serviceWorker.getRegistration().then(found => !!found?.active, () => false) : Promise.resolve(false);

/** Whether the page came from the network although there was a worker. This is the same for as long as the page is open. */
const cameFromNetwork = async () => !wasControlled && await hadWorker;

// the browser's offer to install CSEntry Web (the event beforeinstallprompt), while it can be used
let installPrompt = null;

function changed() {
    events.dispatchEvent(new Event('change'));
}

if( IN_PAGE ) {
    // Chrome and Edge announce that CSEntry Web can be installed; Safari and Firefox never do. The
    // offer is kept for the page's own entry, which is why the browser's own one is turned down.
    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        installPrompt = event;
        changed();
    });

    window.addEventListener('appinstalled', () => {
        installPrompt = null;
        changed();
        events.dispatchEvent(new Event('appinstalled'));
    });
}


// --------------------------------------------------------------------------------------------------
// working without a network
// --------------------------------------------------------------------------------------------------

/**
 * What is kept for working without a network.
 * @returns {{ status: string, version: string|null, files: number, complete: boolean, keeping: boolean, problem: string|null,
 *             endsWithUpdate: boolean, nextIsComplete: boolean }}
 *
 *     status      "unknown": start() has not found out yet;
 *                 "not-supported": there are no service workers here (at a plain http address, or in a private
 *                 window of some browsers);
 *                 "not-installed": the browser has not installed the service worker of this page;
 *                 "online-only": CSEntry Web is loaded from the server every time (so far);
 *                 "ready": it starts without a network;
 *                 "update-waiting": a new version waits, or took over in another window: applyUpdate()
 *     version     the version of the files that the worker keeps or is keeping; null without a list
 *     files       how many files that version has
 *     complete    whether all of them are kept (also true while an update waits)
 *     keeping     whether they are being downloaded now
 *     problem     why they are not all kept: "no-list" (the server offers no list of the files),
 *                 "files-missing" (the server lacks files of CSEntry Web), "changed" (the server
 *                 has newer files than the list says; the next list is looked for),
 *                 "not-as-listed <address>" (the server does not give this file as its list says),
 *                 "network", "storage" (the browser did not take the files), "deleted" (the browser has deleted
 *                 them, because somebody cleared the data of the site) or "list-arrived" (the server had no list
 *                 when the worker was installed and has one now: another worker is installed, and when that does
 *                 not work, it is done the next time); null when nothing is wrong
 *     endsWithUpdate  the version that waits keeps nothing, because the server gave it no list: this device
 *                 starts CSEntry Web without a network only until that version takes over
 *     nextIsComplete  the version that waits has all its files: this device starts CSEntry Web without a network
 *                 with that one, also when the files of the version that runs are not all kept
 */
export function getState() {
    const status = !started ? 'unknown' :
                   ( registration === null ) ? ( IN_PAGE && 'serviceWorker' in navigator ? 'not-installed' : 'not-supported' ) :
                   ( updateWaiting || behind ) ? 'update-waiting' :
                   kept.complete ? 'ready' : 'online-only';

    return {
        status, version: kept.version, files: kept.files, complete: kept.complete, keeping, problem: kept.complete ? null : kept.problem,
        endsWithUpdate: updateWaiting && nextKeepsNothing,
        nextIsComplete: updateWaiting && !nextKeepsNothing
    };
}

/**
 * Whether there is a worker that answers for this page. Without one no page of an application can be shown. A browser
 * deletes it together with the data of the site; this module then gets it back ("workerback").
 */
export function hasWorker() {
    return IN_PAGE && !!navigator.serviceWorker?.controller;
}

/**
 * Finds the service worker of this page and asks it to keep the files of CSEntry Web. To be called
 * once the page runs (after startFileServer of file-server.js): the files that the page has just
 * loaded are then not downloaded a second time, and the download does not hold up the start.
 */
export function start() {
    if( starting === null ) {
        starting = findWorker().catch(() => { }).then(() => {
            started = true;
            changed();
        });
    }

    return starting;
}

/**
 * The address for a file of CSEntry Web that the page loads after its start: the engine.
 *
 * The server can have a newer version than the one that is kept. A page that came from the server although
 * there is a worker (it was loaded with shift + reload) then has to get the engine from there too, and the
 * address says so to the worker (FROM_NETWORK in sw.js). It is always the same address for a page: the page
 * keeps the engine that it has loaded, for those that it starts later (see cspro-engine.js).
 *
 * @param {string|URL} address
 * @returns {Promise<string>}
 */
export async function addressOf(address) {
    const url = new URL(address, IN_PAGE ? location.href : undefined);

    if( await cameFromNetwork() )
        url.search = '?network';

    return url.href;
}

async function findWorker() {
    if( !IN_PAGE || !( 'serviceWorker' in navigator ) )
        return;

    const found = await navigator.serviceWorker.getRegistration();

    if( !found?.active )
        return;

    registration = found;

    await askWhatIsKept();

    versionAtStart = kept.version;

    navigator.serviceWorker.addEventListener('controllerchange', onTakenOver);

    lookForUpdates();

    // (the browser looks for one whenever the page is opened, but not when that is done with shift + reload)
    if( await cameFromNetwork() )
        registration.update().catch(() => { });

    completeWhatIsKept();
}

/** Follows the updates of the registration, also one that was found before this page looked. */
function lookForUpdates() {
    registration.addEventListener('updatefound', () => watch(registration.installing));

    watch(registration.waiting);
    watch(registration.installing);
}

/** Sees to it that all files are kept: by the worker that runs, or by one with the list of the files in its place. */
function completeWhatIsKept() {
    if( kept.problem === 'list-arrived' )
        replaceWorker(registration.active);

    else
        keepFiles();
}

/**
 * Has the browser install a worker with the list of the files. One that had to start without the list never gets it,
 * because the browser looks for newer copies only of what the worker has loaded. So the same script is registered under
 * another address, which makes it another worker. (Once as long as the page is open.)
 * @returns {Promise<ServiceWorker|null>} the worker that is being installed; null when there is none
 */
async function installWithList(withoutList) {
    if( isListInstalled )
        return null;

    isListInstalled = true;

    const address = new URL(withoutList.scriptURL);

    address.search = ( address.search === '' ) ? '?list' : '';

    try {
        const { installing } = await navigator.serviceWorker.register(address.href, { scope: '/', updateViaCache: 'none' });

        return installing;
    }

    catch( error ) {
        console.warn('[CSEntry Web]', error);
        return null;
    }
}

/**
 * The worker that runs keeps nothing, because it had no list. The one with the list takes over as soon as it has all the
 * files, as the first worker in a browser does. When that does not work, it is done the next time.
 */
async function replaceWorker(withoutList) {
    replacing = true;
    keeping = true;
    changed();

    const next = await installWithList(withoutList);

    if( next !== null && await untilActivated(next, () => next.postMessage({ type: 'csentry-activate' })) ) {
        noteWhatIsKept(await askForVersion(() => next));
        versionAtStart = kept.version;
    }

    replacing = false;
    keeping = false;
    changed();
}

/** Waits until a worker runs. It is not going to when the browser has given it up; then the result is false. */
function untilActivated(coming, onInstalled = () => { }) {
    return new Promise(resolve => {
        const look = () => {
            if( coming.state === 'installed' )
                onInstalled();

            else if( coming.state === 'activated' || coming.state === 'redundant' )
                resolve(coming.state === 'activated');
        };

        coming.addEventListener('statechange', look);
        look();
    });
}

/**
 * The browser has deleted the worker, with everything that it kept: somebody cleared the data of the site. The page goes
 * on with the files that it has loaded. It gets the worker back, at once or when the server answers, and the files are
 * kept again, as after the first visit.
 */
async function getWorkerBack() {
    if( returning )
        return;

    returning = true;
    kept = { version: null, files: 0, complete: false, problem: 'deleted' };
    updateWaiting = false;
    nextKeepsNothing = false;
    behind = false;
    changed();

    for( let delay = RETRY_FIRST; !await registerAgain(); delay = Math.min(delay * 2, RETRY_LONGEST) )
        await pause(delay);

    await askWhatIsKept();

    returning = false;

    // the server can have another version by now than the one that this page runs (which is not known when there was no list)
    versionAtStart ??= kept.version;
    behind = kept.version !== versionAtStart;
    changed();

    events.dispatchEvent(new Event('workerback'));

    if( behind )
        events.dispatchEvent(new Event('updatewaiting'));

    lookForUpdates();
    completeWhatIsKept();
}

/** Registers the worker after the browser has deleted it. Returns whether it answers for this page. */
async function registerAgain() {
    try {
        const found = await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: '/', updateViaCache: 'none' });

        // (navigator.serviceWorker.ready still gives the registration that was deleted)
        const coming = found.active ?? found.waiting ?? found.installing;

        if( !coming || !await untilActivated(coming) )
            return false;

        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('The service worker did not take over the page.')), CLAIM_PATIENCE);

            const look = () => {
                if( !hasWorker() )
                    return;

                clearTimeout(timer);
                navigator.serviceWorker.removeEventListener('controllerchange', look);
                resolve();
            };

            navigator.serviceWorker.addEventListener('controllerchange', look);
            coming.postMessage({ type: 'csentry-claim' });
            look();
        });

        registration = found;

        return true;
    }

    // (the server does not answer, for example)
    catch( error ) {
        console.warn('[CSEntry Web]', error);
        return false;
    }
}

/** The worker that answers the requests of this page. */
function worker() {
    return navigator.serviceWorker.controller ?? registration?.active ?? null;
}

/** Sends a message to a worker and waits for its answer; null when none comes in time, or the browser deletes the worker. */
function ask(target, type, patience) {
    return new Promise(resolve => {
        if( !target ) {
            resolve(null);
            return;
        }

        const channel = new MessageChannel();

        const finish = answer => {
            clearTimeout(timer);
            navigator.serviceWorker.removeEventListener('controllerchange', look);
            channel.port1.close();
            resolve(answer);
        };

        const look = () => {
            if( !hasWorker() )
                finish(null);
        };

        const timer = setTimeout(() => finish(null), patience);

        navigator.serviceWorker.addEventListener('controllerchange', look);

        channel.port1.onmessage = event => finish(event.data ?? null);

        try {
            target.postMessage({ type }, [channel.port2]);
        }

        catch {
            finish(null);
        }
    });
}

function noteWhatIsKept(answer) {
    // (a worker that does not answer is one of before there were lists: it keeps nothing)
    kept = {
        version: ( typeof answer?.version === 'string' ) ? answer.version : null,
        files: Number(answer?.files) || 0,
        complete: answer?.complete === true,
        problem: answer ? ( answer.problem ?? null ) : 'no-list'
    };
}

/** Asks a worker for its version and what it keeps; null when it does not answer. */
async function askForVersion(target) {
    let answer = null;

    for( let attempt = 0; attempt < VERSION_ATTEMPTS && answer === null; ++attempt )
        answer = await ask(target(), 'csentry-version', VERSION_PATIENCE);

    return answer;
}

async function askWhatIsKept() {
    noteWhatIsKept(await askForVersion(worker));
}

/**
 * Has the worker keep the files, and tries again when it does not work: after a while, and when the
 * network comes back. It ends when the files are kept, when a new version waits (which has downloaded
 * its own), or when the browser has no room for them (that is tried again at the next start).
 */
function keepFiles() {
    if( keepLoop !== null )
        return;

    keepLoop = (async () => {
        let delay = RETRY_FIRST;
        let unanswered = 0;

        while( kept.version !== null && !kept.complete && !updateWaiting ) {
            if( !keeping ) {
                keeping = true;
                changed();
            }

            const answer = await ask(worker(), 'csentry-keep', KEEP_PATIENCE);

            // (no answer yet: see KEEP_PATIENCE)
            if( answer === null ) {
                if( ++unanswered === KEEP_ATTEMPTS )
                    break;

                await pause(1000);
                continue;
            }

            unanswered = 0;
            noteWhatIsKept(answer);

            if( kept.complete )
                break;

            keeping = false;
            changed();

            if( kept.problem === 'storage' )
                break;

            // the server has other files than the list of this worker says: the browser gets the next list
            if( kept.problem === 'changed' || kept.problem?.startsWith('not-as-listed') )
                registration.update().catch(() => { });

            await pause(delay);

            delay = Math.min(delay * 2, RETRY_LONGEST);
        }
    })().catch(() => { }).finally(() => {
        keepLoop = null;
        keeping = false;
        changed();
    });
}

/** Waits for a time, or until the network is back. */
function pause(milliseconds) {
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            window.removeEventListener('online', finish);
            resolve();
        };

        const timer = setTimeout(finish, milliseconds);

        window.addEventListener('online', finish);
    });
}

/** Follows a worker that is being installed: when it has all its files, it waits to take over. */
function watch(installing) {
    if( !installing )
        return;

    installing.addEventListener('statechange', noteWhatWaits);
    noteWhatWaits();
}

/** Finds out whether a new version waits. */
async function noteWhatWaits() {
    // (it takes over by itself)
    if( replacing )
        return;

    const { waiting } = registration;

    // (none waits when the worker took over, or was given up: replaced by a newer one, or its files did not arrive)
    let waits = false;
    let keepsNothing = false;
    let lacksFiles = false;

    if( waiting !== null ) {
        let answer = await askForVersion(() => waiting);

        // (one without a list says no version)
        const isOther = answer !== null && answer.version !== null && answer.version !== versionAtStart;

        // (A version waits when it has all its files. They can have been deleted since: then it gets them again first, because
        // CSEntry Web would not start without a network any more once that version has taken over.)
        if( isOther && !answer.complete )
            answer = await ask(waiting, 'csentry-keep', KEEP_PATIENCE);

        // (something else happened meanwhile, which was or is noted by itself)
        if( waiting !== registration.waiting )
            return;

        // The worker of the version that this page runs waits when the server went back to that version: there is
        // nothing to update, and it takes over when CSEntry Web is closed. One that does not answer is none of
        // CSEntry Web (a server that is not well can give an empty script), and could not be asked to take over.
        lacksFiles = isOther && answer?.complete !== true;
        keepsNothing = answer !== null && answer.version === null;
        waits = keepsNothing || ( isOther && !lacksFiles );

        if( answer?.problem === 'list-arrived' )
            installWithList(waiting);
    }

    const isNews = waits && !updateWaiting;

    nextLacksFiles = lacksFiles;

    if( waits !== updateWaiting || keepsNothing !== nextKeepsNothing ) {
        updateWaiting = waits;
        nextKeepsNothing = keepsNothing;
        changed();
    }

    if( isNews )
        events.dispatchEvent(new Event('updatewaiting'));
}

function onTakenOver() {
    if( !hasWorker() ) {
        getWorkerBack();
        return;
    }

    // this page asked for it: it starts again, with the files of the new version
    if( reloading ) {
        location.reload();
        return;
    }

    if( replacing || returning )
        return;

    // Another window of CSEntry Web asked for it. This page goes on with the files that it has
    // loaded, and says that it is behind: it is for the operator to start it again.
    askWhatIsKept().then(() => {
        const wasBehind = behind;

        behind = behind || kept.version !== versionAtStart;

        changed();

        if( behind && !wasBehind )
            events.dispatchEvent(new Event('updatewaiting'));

        noteWhatWaits();
        keepFiles();
    });
}

/**
 * Asks the server whether there is a new version of CSEntry Web. When there is, the worker of the
 * new version downloads its files and then waits: getState().status becomes "update-waiting".
 * @param {object} [options] onFound: called when there is one, before it has been downloaded
 * @returns {Promise<boolean>} whether a new version waits now
 * @throws when the server cannot be reached, or the new version could not be downloaded
 */
export async function checkForUpdate({ onFound = null } = {}) {
    await start();

    if( registration === null )
        return false;

    let timer;

    try {
        await Promise.race([
            registration.update(),
            new Promise((resolve, reject) => timer = setTimeout(reject, LOOK_PATIENCE))
        ]);
    }

    catch {
        throw new Error('The server cannot be reached, or is being updated itself.');
    }

    finally {
        clearTimeout(timer);
    }

    const found = registration.installing ?? registration.waiting;

    if( !found )
        return behind;

    onFound?.();
    watch(found);

    await new Promise((resolve, reject) => {
        const look = () => {
            if( found.state === 'installed' || found.state === 'activating' || found.state === 'activated' )
                resolve();

            else if( found.state === 'redundant' )
                reject(new Error('A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.'));
        };

        found.addEventListener('statechange', look);
        look();
    });

    await noteWhatWaits();

    if( nextLacksFiles )
        throw new Error('A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.');

    return updateWaiting || behind;
}

/**
 * Makes the new version take over, and loads the page again with it. The page saves what it has
 * to before it calls this. The promise only settles when it did not work.
 */
export async function applyUpdate() {
    await start();

    if( registration === null )
        throw new Error('This page has no service worker.');

    reloading = true;

    // (another window made the new version take over already)
    if( !registration.waiting ) {
        location.reload();
        return;
    }

    // A still newer version can take the place of the one that waits at this moment. (The browser says that the
    // one is given up before it says that the other one waits, so it is looked for again and again.) It is only
    // asked then: a version that is asked while another one takes over keeps Chrome waiting for minutes.
    let asked = null;

    const askToTakeOver = () => {
        const { waiting } = registration;

        if( waiting === null || waiting.state === 'redundant' || ( asked !== null && asked.state !== 'redundant' ) )
            return;

        asked = waiting;
        waiting.postMessage({ type: 'csentry-activate' });
    };

    askToTakeOver();

    const timer = setInterval(askToTakeOver, TAKEOVER_INTERVAL);

    await new Promise((resolve, reject) => {
        setTimeout(() => {
            clearInterval(timer);
            reloading = false;
            reject(new Error('The new version did not take over. Close every window of CSEntry Web and open it again.'));
        }, TAKEOVER_PATIENCE);
    });
}


/**
 * Gives up what is kept of CSEntry Web: when the page is loaded again, it comes from the server, and is then
 * kept again. (For a page that does not start with what is kept. The applications and the data are kept in
 * another place, which this does not touch.) A page that did not come from there itself gives up nothing: what is
 * kept can be better than what the server has.
 * @throws when the server cannot be reached; then everything stays as it is
 */
export async function forgetKeptCopy() {
    if( await cameFromNetwork() )
        return;

    if( !( await fetch('sw.js', { cache: 'no-store' }) ).ok )
        throw new Error('The server cannot be reached, or is being updated itself.');

    // (at an address where a browser keeps nothing, there is nothing to give up)
    for( const name of ( typeof caches === 'object' ) ? await caches.keys() : [] ) {
        if( name.startsWith(CACHE_PREFIX) )
            await caches.delete(name);
    }

    // A browser also keeps files of its own accord, for as long as it thinks right when the web server does not say how long
    // it may: it gets those again that this page was made of. (One that does not arrive is asked for by the page again.)
    const files = performance.getEntriesByType('resource').map(({ name }) => name)
        .filter(address => address.startsWith(`${location.origin}/`) && /\.(?:js|wasm|data)$/.test(address));

    await Promise.all(files.map(address => fetch(address, { cache: 'reload' }).then(response => response.arrayBuffer()).catch(() => { })));
}


// --------------------------------------------------------------------------------------------------
// installing
// --------------------------------------------------------------------------------------------------

/**
 * Whether the page can offer to install CSEntry Web now. Only Chrome and Edge say so; in Safari and
 * Firefox this stays false, and the operator installs with the browser's own menu.
 */
export function canInstall() {
    return installPrompt !== null;
}

/**
 * Has the browser ask the operator whether to install CSEntry Web. To be called from a click.
 * @returns {Promise<boolean>} whether the operator agreed
 */
export async function install() {
    const prompt = installPrompt;

    if( prompt === null )
        return false;

    // (the browser's offer can be used once)
    installPrompt = null;
    changed();

    try {
        await prompt.prompt();

        return ( await prompt.userChoice )?.outcome === 'accepted';
    }

    catch {
        return false;
    }
}

/** Whether the page is shown as an installed application: in a window of its own, without the browser's bars. */
export function isStandalone() {
    return IN_PAGE && ( window.matchMedia?.('(display-mode: standalone)').matches === true || navigator.standalone === true );
}


// --------------------------------------------------------------------------------------------------
// the browser's storage
// --------------------------------------------------------------------------------------------------

/**
 * Asks the browser not to clear what CSEntry Web keeps (the applications and the collected data)
 * when the device runs short of space. To be called when the operator does something (a browser may
 * ask the operator, or decide by how much the site is used).
 * @returns {Promise<{ supported: boolean, persisted: boolean }>}
 */
export async function requestPersistentStorage() {
    const storage = IN_PAGE ? navigator.storage : undefined;

    if( typeof storage?.persist !== 'function' )
        return { supported: false, persisted: false };

    try {
        return { supported: true, persisted: ( await storage.persisted() ) || ( await storage.persist() ) };
    }

    catch {
        return { supported: true, persisted: false };
    }
}

/**
 * How much the browser keeps for this site, in bytes (its own estimate), how much it allows, and
 * whether it has promised not to clear it.
 * @returns {Promise<{ supported: boolean, usage: number|null, quota: number|null, persisted: boolean }>}
 */
export async function storageEstimate() {
    const storage = IN_PAGE ? navigator.storage : undefined;

    if( typeof storage?.estimate !== 'function' )
        return { supported: false, usage: null, quota: null, persisted: false };

    try {
        const { usage = null, quota = null } = await storage.estimate();

        return { supported: true, usage, quota, persisted: ( typeof storage.persisted === 'function' ) && await storage.persisted() };
    }

    catch {
        return { supported: true, usage: null, quota: null, persisted: false };
    }
}
