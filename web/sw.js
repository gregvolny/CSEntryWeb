// CSEntry Web's service worker. It does two things.
//
// 1. It answers for the pages of the engine.
//
// The CSPro engine runs in the page and has a file system of its own. Its HTML (question text,
// dialogs, reports) is shown in iframes, and an iframe needs an address. The engine gives them
// addresses under /e/<engine>/, and nothing on the network answers those: this worker does, by
// asking the page that runs the engine for the file (web/engine/file-server.js answers).
//
// Such a page also asks for files with addresses that start at the root, as it does in CSEntry on
// other platforms: /action-invoker.js, /external/..., /css/... . Those are the engine's files too,
// so a request of that kind from one of the engine's pages is answered the same way. Only what the
// engine says it does not have is asked of the server, because an application can use another
// service of the same site. (The web folder of the server has files with the names of some of the
// engine's, and they are other files.)
//
// 2. It keeps the web application, so that CSEntry Web starts without a network.
//
// What to keep is listed in sw-files.js, which the server makes from what the page loads
// (server/precache.js): the address, the size and the SHA-256 of each file, and one version for all
// of them. The files of a version are kept in a cache of their own, and are used only when every
// one of them is there and is what the list says, so a page never gets files of two versions. (That
// holds for the whole life of a page: one that came from the network itself, though this worker was
// there, asks for the engine with "?network" and gets it from the network too. See pwa.js.)
//
// The browser keeps the list together with this script and looks for a newer one itself, when
// CSEntry Web is opened and when the page asks. A newer list is a new worker:
//
//   - the first worker in a browser starts at once, so that the first visit shows the pages of
//     applications, and keeps the files afterwards, when the page asks for it ("csentry-keep");
//   - a later one downloads all its files first and then waits. It never takes over a page that is
//     running: the page asks for that when the operator wants it ("csentry-activate") and then
//     loads itself again, or all pages of CSEntry Web are closed. (A browser takes over only when
//     the worker before has answered everything, so requests that need no answer from here pass by.)
//
// What is kept belongs to the workers of this site: the one that runs and the one that waits each
// have their files. What has arrived of a version that could not be downloaded as a whole stays for
// the next attempt, and what any other version has left is removed.
//
// Without a list (a plain web server without sw-files.js) nothing is kept, and CSEntry Web is
// loaded from the network every time. A worker that was installed without the list never gets
// one, because the browser looks for newer copies only of what it loaded then. So when it sees
// that the server has a list now, it tells the page, which has the browser install another worker,
// with the list (installWithList in pwa.js).
//
// The last line of this script says that it is the last one: the server does not give a script
// without it (server/app.js), because the browser would take a part of this one for a new version.

const ENGINE_PREFIX = '/e/';

// How often the worker looks whether the pages that it has asked for a file are still there. (A page
// whose engine is busy, with a long computation for example, answers when that is over.)
const LOOK_INTERVAL = 5000;

// how long another worker gets to say what it keeps
const WORKER_PATIENCE = 3000;

// the caches are named csentry-web-<version>
const CACHE_PREFIX = 'csentry-web-';

// Addresses in a cache that are no files. The first one is there once every file of the list is; the second
// one is written to find out whether there is room; the others are the parts of a file that has not arrived yet.
const COMPLETE_MARK = '/sw-files.js?complete';
const ROOM_MARK = '/sw-files.js?room';
const partAddress = (file, number) => `/sw-files.js?part=${number}&of=${encodeURIComponent(file.url)}`;

// When the download of a file takes longer than this many milliseconds, what has arrived is kept, in parts of
// this size: a browser gives a worker that is being installed five minutes, and the next attempt goes on.
const DOWNLOAD_PATIENCE = 30000;
const PART_SIZE = 512 * 1024;

// When the server says that it has no list (any more), that has to have lasted this long before it is believed:
// a folder into which a new version is being copied lacks the list for a while. Since when is noted in a cache.
const LIST_PATIENCE = 60 * 60 * 1000;
const NOTES = 'csentry-notes';
const MISSING_SINCE = '/sw-files.js?missing-since';

// what a page adds to the address of a file that it wants from the network, although it is kept
const FROM_NETWORK = 'network';

// how long this worker waits for a page that is being opened
const OPENING_PATIENCE = 30000;

// how long a page that is none of CSEntry Web's own gets to say whether it has an engine (see askPages)
const OTHER_PAGE_PATIENCE = 10000;

// how long the server gets to say whether it has a list, when a page waits for what the worker knows
const LIST_ANSWER_PATIENCE = 4000;

// what the kept files are, by the ending of their names; the page itself is "/"
const KEPT_TYPES = {
    html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
    webmanifest: 'application/manifest+json', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8',
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf'
};

// The list: self.CSENTRY_FILES = { version, missing, files: [{ url, size, sha256 }] }.
let listProblem = null;

try {
    importScripts('sw-files.js');
}

catch( error ) {
    listProblem = error;
}

const LIST = usableList(self.CSENTRY_FILES);
const CACHE_NAME = LIST ? CACHE_PREFIX + LIST.version : null;
const KEPT_FILES = new Set(LIST ? LIST.files.map(file => file.url) : []);

// why nothing is kept: the server's web folder lacks files that the page needs, or there is no list
const NO_LIST = LIST ? null : ( self.CSENTRY_FILES?.missing?.length > 0 ) ? 'files-missing' : 'no-list';

// (what is known of the cache: found out again whenever CSEntry Web is opened)
let complete = false;
let keeping = null;

function usableList(list) {
    const usable = list && typeof list.version === 'string' && /^[0-9a-f]{8,64}$/.test(list.version) &&
                   Array.isArray(list.files) && list.files.some(file => file?.url === '/') &&
                   list.files.every(file => typeof file?.url === 'string' && file.url.startsWith('/') &&
                                            Number.isInteger(file.size) && typeof file.sha256 === 'string') &&
                   !( list.missing?.length > 0 );

    return usable ? list : null;
}

self.addEventListener('install', event => {
    // the first worker in this browser: the first visit does not wait for 18 MB
    if( !self.registration.active ) {
        self.skipWaiting();
        return;
    }

    event.waitUntil(prepareUpdate());
});

self.addEventListener('activate', event => {
    // (a newer version can be on its way, or wait with its files, by now)
    event.waitUntil(removeLeftovers(['installing', 'waiting']).then(() => caches.delete(NOTES)).catch(() => { }));

    // No page is taken over here. When the operator loads CSEntry Web with shift + reload, no page of the version
    // before is left, so the one that waited gets here, while the modules of the page arrive from the server: the rest
    // of them would come from this version. The page asks when all of them are there ("csentry-claim").
});

self.addEventListener('message', event => {
    const type = event.data?.type;

    // (a page of an application has no say in this)
    if( event.source?.url && engineIdOf(new URL(event.source.url).pathname) !== null )
        return;

    const answer = result => ( event.ports?.[0] ?? event.source )?.postMessage({ type, ...result });

    // a page that was loaded without this worker (the first visit, or shift + reload) asks to be taken over
    if( type === 'csentry-claim' )
        event.waitUntil(self.clients.claim());

    // what is kept: { version, files, complete, problem }
    else if( type === 'csentry-version' ) {
        event.waitUntil(lookForLateList().then(describe).then(answer));
        event.waitUntil(forgetMissingList());
    }

    // the cache of this version, for another worker: { cacheName }
    else if( type === 'csentry-cache' )
        answer({ cacheName: CACHE_NAME });

    // keep the files (again, when it did not work before); the answer is as above, when it is over
    else if( type === 'csentry-keep' )
        event.waitUntil(keepFiles().then(answer));

    // the update that waits takes over; the page that asked loads itself again
    else if( type === 'csentry-activate' )
        event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);

    // another site
    if( url.origin !== self.location.origin )
        return;

    // a page of the engine, or what such a page asks for with an address under its own
    if( url.pathname.startsWith(ENGINE_PREFIX) ) {
        event.respondWith(answerEngineRequest(request, url));
        return;
    }

    if( request.method !== 'GET' )
        return;

    // CSEntry Web is opened: with the page that is kept, when everything that it loads is kept too
    if( request.mode === 'navigate' ) {
        if( LIST !== null && ( url.pathname === '/' || url.pathname === '/index.html' ) ) {
            event.respondWith(answerWithKeptFile(request, url));
            event.waitUntil(untilPageIsThere(event.resultingClientId));
        }

        return;
    }

    // what CSEntry Web itself asks of the server's services does not pass here: an answer that does not
    // come would keep the next version from taking over
    if( addressOfKeptFile(url.pathname) === null && isAddressOfPage(request.referrer) )
        return;

    // a file for a page: which page asks is only known asynchronously, so every such request passes here
    if( event.clientId )
        event.respondWith(answerPageRequest(event, url));

    // (nobody that is known yet asks: something of the page that is being started)
    else if( addressOfKeptFile(url.pathname) !== null )
        event.respondWith(answerWithKeptFile(request, url));
});

/**
 * Waits until a page that is being opened belongs to this worker. A version that waits takes over as soon as this
 * worker has no page and nothing to do. That is so for a moment when CSEntry Web is left for another page and comes back in the
 * same tab: the page would get its first files from here, and the others, with nobody to answer for them, from the network.
 */
async function untilPageIsThere(clientId) {
    if( !clientId )
        return;

    let timer;

    // (the browser answers when the page is there; or at once when it is given up, because it was loaded again, say)
    await Promise.race([
        self.clients.get(clientId).catch(() => { }),
        new Promise(resolve => timer = setTimeout(resolve, OPENING_PATIENCE))
    ]);

    clearTimeout(timer);
}

function engineIdOf(pathname) {
    if( !pathname.startsWith(ENGINE_PREFIX) )
        return null;

    const end = pathname.indexOf('/', ENGINE_PREFIX.length);

    return ( end > ENGINE_PREFIX.length ) ? pathname.substring(ENGINE_PREFIX.length, end) : null;
}

/** Whether an address is the one of CSEntry Web's own page. */
function isAddressOfPage(address) {
    const url = URL.canParse(address) ? new URL(address) : null;

    return url !== null && url.origin === self.location.origin && ( url.pathname === '/' || url.pathname === '/index.html' );
}

async function answerEngineRequest(request, url) {
    const engineId = engineIdOf(url.pathname);
    const file = ( engineId !== null ) ? await askPages({ type: 'csentry-file', engineId, url: url.href }) : null;

    return file ? toResponse(file, request) : notFound('CSEntry has no such page.');
}

async function answerPageRequest(event, url) {
    let engineId = null;

    try {
        const client = await self.clients.get(event.clientId);

        if( client )
            engineId = engineIdOf(new URL(client.url).pathname);
    }

    catch {
        // the page is gone
    }

    // a page of the engine asks for one of the engine's files by an address that starts at the root
    if( engineId !== null ) {
        const file = await askPages({ type: 'csentry-file', engineId, rootPath: url.pathname });

        if( file )
            return toResponse(file, event.request);

        // the engine has no such file: it may be something of the server
        return ( file === null ) ? fetch(event.request) : notFound('CSEntry did not answer.');
    }

    // CSEntry Web itself asks
    return answerWithKeptFile(event.request, url);
}

/** The answer with a file of the engine: the whole file, or the part of it that was asked for. */
function toResponse(file, request) {
    const size = file.content.byteLength;
    const part = partOfRange(request.headers.get('Range'), size);

    const headers = {
        'Content-Type': file.contentType || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'bytes'
    };

    if( part === null )
        return new Response(file.content, { status: 200, headers });

    return new Response(file.content.slice(part.start, part.end + 1), {
        status: 206, headers: { ...headers, 'Content-Range': `bytes ${part.start}-${part.end}/${size}` }
    });
}

/**
 * The first and the last byte that a request for a part of a file asks for; null when the file has no such
 * part, or no part was asked for. (A browser asks for a sound or a film in parts, and knows its length only
 * when it gets them.)
 */
function partOfRange(range, size) {
    const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [null, '', ''];

    if( first === '' && last === '' )
        return null;

    // ("-500": the last 500)
    const start = ( first !== '' ) ? Number(first) : Math.max(0, size - Number(last));
    const end = ( first !== '' && last !== '' ) ? Math.min(Number(last), size - 1) : size - 1;

    return ( start <= end ) ? { start, end } : null;
}

function notFound(text) {
    return new Response(text, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

/**
 * Asks the pages that run engines for a file. The page with the engine answers with the file or
 * "not found"; the others say that the engine is not theirs.
 * @returns {Promise<{ content: ArrayBuffer, contentType: string }|null|undefined>} null when the
 *          engine has no such file; undefined when no page has the engine (any more)
 */
async function askPages(message) {
    const openPages = async () => ( await self.clients.matchAll({ type: 'window', includeUncontrolled: true }) )
                                      .filter(client => client.frameType === 'top-level');

    const pages = await openPages();

    if( pages.length === 0 )
        return undefined;

    return new Promise(resolve => {
        const waiting = new Set(pages.map(page => page.id));

        const finish = file => {
            clearInterval(timer);
            clearTimeout(limit);
            resolve(file);
        };

        const doesNotHaveIt = id => {
            waiting.delete(id);

            if( waiting.size === 0 )
                finish(undefined);
        };

        // (a page that has gone does not answer any more)
        const timer = setInterval(async () => {
            const open = new Set(( await openPages() ).map(page => page.id));

            [...waiting].filter(id => !open.has(id)).forEach(doesNotHaveIt);
        }, LOOK_INTERVAL);

        // (a page of CSEntry Web can be busy, but it answers. Another page of this server, one of CSWeb say, never does,
        // unless it has the element of CSEntry Web in it.)
        const limit = setTimeout(() =>
            pages.filter(page => !isAddressOfPage(page.url)).forEach(page => doesNotHaveIt(page.id)), OTHER_PAGE_PATIENCE);

        for( const page of pages ) {
            const channel = new MessageChannel();

            channel.port1.onmessage = event => {
                if( event.data?.found )
                    finish({ content: event.data.content, contentType: event.data.contentType });

                // the engine's own page says that there is no such file: no need to wait for the others
                else if( event.data?.mine )
                    finish(null);

                else
                    doesNotHaveIt(page.id);
            };

            page.postMessage(message, [channel.port2]);
        }
    });
}


// --------------------------------------------------------------------------------------------------
// the web application, kept for working without a network
// --------------------------------------------------------------------------------------------------

/**
 * The address under which a file is kept, for the path of a request; null when the file is not one
 * of the list. (The list writes each part of a path as encodeURIComponent does. What follows a
 * question mark does not matter: the server gives the same file with it.)
 */
function addressOfKeptFile(pathname) {
    if( pathname === '/index.html' )
        pathname = '/';

    let address;

    try {
        address = pathname.split('/').map(part => encodeURIComponent(decodeURIComponent(part))).join('/');
    }

    catch {
        return null;
    }

    return KEPT_FILES.has(address) ? address : null;
}

/** Answers with the kept file when every file of this version is kept; otherwise the network answers. */
async function answerWithKeptFile(request, url) {
    // (The server is always asked: what the browser itself still has of a file can be of another version than
    // the files that come from the server now. It then says that nothing has changed, or sends the file.)
    const askServer = () => fetch(request, ( addressOfKeptFile(url.pathname) !== null ) ? { cache: 'no-cache' } : undefined);

    if( url.searchParams.has(FROM_NETWORK) ) {
        try {
            return await askServer();
        }

        // (without a network, the kept file is better than none)
        catch( error ) {
            const kept = await keptFile(url);

            if( kept )
                return kept;

            throw error;
        }
    }

    // a page that is opened now gets all its files from here, or none
    if( request.mode === 'navigate' )
        await isComplete();

    return ( await keptFile(url) ) ?? askServer();
}

/** The kept file for an address; undefined when it is not one of the list, or not all of them are kept. */
async function keptFile(url) {
    const address = addressOfKeptFile(url.pathname);

    if( address === null || !( complete || await isComplete() ) )
        return undefined;

    const kept = await caches.match(address, { cacheName: CACHE_NAME }).catch(() => undefined);

    // (the browser's storage can be cleared at any time)
    if( !kept )
        complete = false;

    return kept;
}

/** Looks whether every file of the list is kept. */
async function isComplete() {
    let all = false;

    try {
        if( LIST !== null && ( await caches.match(COMPLETE_MARK, { cacheName: CACHE_NAME }) ) !== undefined ) {
            // (a file can have been removed since: with the browser's tools, or by a page of the site)
            const kept = await addressesIn(await caches.open(CACHE_NAME));

            all = LIST.files.every(file => kept.has(file.url));
        }
    }

    catch {
        // the browser cannot read what it has stored: see openCache
    }

    complete = all;

    return complete;
}

/** The addresses of the files that a cache holds. */
async function addressesIn(cache) {
    return new Set(( await cache.keys() ).map(request => new URL(request.url)).filter(url => url.search === '').map(url => url.pathname));
}

/**
 * What a page is told about the files.
 * @param {string|null} problem why the files are not all kept: "no-list" (the server has no list),
 *        "files-missing" (the server lacks files that the page needs), "changed" (the server has
 *        other files than the list says: a newer list is on its way), "not-as-listed <address>" (the
 *        server still has this list, but does not give this file as the list says), "network" (a file
 *        could not be downloaded), "storage" (the browser did not take it) or "list-arrived" (the
 *        server has a list now: see lookForLateList)
 */
async function describe(problem) {
    const all = await isComplete();

    return {
        version: LIST ? LIST.version : null, files: LIST ? LIST.files.length : 0, complete: all,
        problem: all ? null : ( problem === 'list-arrived' ) ? problem : ( NO_LIST ?? problem )
    };
}

/**
 * For a worker whose list could not be loaded: "list-arrived" when the server has one now that can be used,
 * null otherwise. (Then the page has another worker installed, which gets the list.)
 */
async function lookForLateList() {
    return ( LIST === null && listProblem !== null && ( await listOfServer(LIST_ANSWER_PATIENCE) ) !== null ) ? 'list-arrived' : null;
}

/**
 * Forgets that the server had no list, once it has one again. (A new list is a new worker, which forgets it itself; but
 * the server can have the list of this one again.) Otherwise the next time that it lacks the list for a moment would count as
 * if it had lacked it since then: see hasLackedListForLong.
 */
async function forgetMissingList() {
    try {
        if( LIST !== null && await caches.has(NOTES) && ( await listOfServer(LIST_ANSWER_PATIENCE) ) !== null )
            await caches.delete(NOTES);
    }

    catch {
        // (a browser that stores nothing has no note)
    }
}

/**
 * The list that the server has now; null when it has none that can be used, or cannot be reached.
 * @param {number} [patience] how many milliseconds the server gets
 */
async function listOfServer(patience) {
    try {
        const response = await fetch('sw-files.js', { cache: 'no-store', ...( patience ? { signal: AbortSignal.timeout(patience) } : { } ) });
        const isScript = response.status === 200 && /javascript|ecmascript/i.test(response.headers.get('Content-Type') ?? '');

        return isScript ? listOfScript(await response.text()) : null;
    }

    catch {
        return null;
    }
}

/** The list that the text of sw-files.js sets, when it is one that can be used; null otherwise. */
function listOfScript(text) {
    const assignment = /\bself\.CSENTRY_FILES\s*=\s*/.exec(text);
    const end = text.lastIndexOf('}');

    if( assignment === null || end < assignment.index )
        return null;

    try {
        return usableList(JSON.parse(text.substring(assignment.index + assignment[0].length, end + 1)));
    }

    catch {
        return null;
    }
}

/** Keeps the files of the list, unless they are all kept. Several requests for it wait for the same download. */
function keepFiles() {
    if( keeping === null ) {
        keeping = downloadFiles().then(describe).finally(() => {
            keeping = null;
        });
    }

    return keeping;
}

/**
 * Downloads what is not kept yet and marks the cache as complete.
 * @returns {Promise<string|null>} null when all files are kept; otherwise why not (see describe)
 */
async function downloadFiles() {
    if( LIST === null || await isComplete() )
        return null;

    const cache = await openCache();

    if( cache === null )
        return 'storage';

    // what does not fit leaves nothing behind: the room is for the applications and the data
    const giveUpRoom = async () => {
        await caches.delete(CACHE_NAME).catch(() => { });
        return 'storage';
    };

    let isRoomKnown = false;

    for( const file of LIST.files ) {
        // what an earlier attempt kept is not downloaded again, if it still is what the list says
        const kept = await cache.match(file.url).then(response => response?.arrayBuffer()).catch(() => undefined);

        if( kept && await isFileOfList(kept, file) )
            continue;

        let answer;

        try {
            answer = await downloadFile(cache, file);

            // (What the server takes for the same file can be another one: it goes by the size and the time of
            // a file, say, and the browser has kept the one of another version. So the whole file is asked for.)
            if( answer.status === 200 && !( await isFileOfList(answer.content, file) ) )
                answer = await fetchFile(file, { cache: 'reload' });
        }

        catch {
            return 'network';
        }

        if( answer.status === 404 || answer.status === 410 || ( answer.status === 200 && !( await isFileOfList(answer.content, file) ) ) ) {
            // the server still has this list, and does not give this file as it says (what is kept already stays)
            if( ( await listOfServer() )?.version === LIST.version )
                return `not-as-listed ${file.url}`;

            // The server is being updated, or was after this list was made. This version can never be complete,
            // so nothing of it is kept; the browser gets the next list when it looks for an update.
            await caches.delete(CACHE_NAME).catch(() => { });
            return 'changed';
        }

        if( answer.status !== 200 )
            return 'network';

        // (Whether there is room for all of them is found out with the first file that arrives. Otherwise a device
        // that is short of space would download most of them at every attempt, for nothing.)
        isRoomKnown ||= await hasRoom(cache);

        if( !isRoomKnown )
            return giveUpRoom();

        // a response of our own: the content as it is (not compressed), and what it is
        try {
            await cache.put(file.url, new Response(answer.content, {
                status: 200,
                headers: {
                    'Content-Type': typeOfKeptFile(file.url, answer.type),
                    'Content-Length': String(answer.content.byteLength),
                    'X-Content-Type-Options': 'nosniff'
                }
            }));

            await forgetParts(cache, file);
        }

        catch {
            return giveUpRoom();
        }
    }

    try {
        await cache.put(COMPLETE_MARK, new Response(LIST.version, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    }

    catch {
        return giveUpRoom();
    }

    return null;
}

/** The cache of this version; null when the browser stores nothing. What it cannot read any more is given up. */
async function openCache() {
    for( let attempt = 0; attempt < 2; ++attempt ) {
        try {
            const cache = await caches.open(CACHE_NAME);

            await cache.keys();

            return cache;
        }

        catch {
            await caches.delete(CACHE_NAME).catch(() => { });
        }
    }

    return null;
}

/** Whether the browser takes as much as the files that are still to be kept need. */
async function hasRoom(cache) {
    let taken = false;

    try {
        const kept = await addressesIn(cache);
        const needed = LIST.files.filter(file => !kept.has(file.url)).reduce((total, file) => total + file.size, 0);

        await cache.put(ROOM_MARK, new Response(new Uint8Array(needed)));
        taken = true;
    }

    catch {
        // (it does not)
    }

    await cache.delete(ROOM_MARK).catch(() => { });

    return taken;
}

/**
 * Downloads a file. What an earlier attempt has kept of it, because the download took long, is not
 * downloaded again, when the server can give the rest alone.
 * @returns {Promise<{ status: number, type: string|null, content: ArrayBuffer }>}
 */
async function downloadFile(cache, file) {
    const parts = [];

    for( let part; ( part = await cache.match(partAddress(file, parts.length)) ) !== undefined; )
        parts.push(await part.arrayBuffer());

    const arrived = parts.reduce((total, part) => total + part.byteLength, 0);

    if( arrived === file.size )
        return { status: 200, type: null, content: await new Blob(parts).arrayBuffer() };

    if( arrived > 0 ) {
        const answer = await fetchFile(file, { cache: 'no-store', headers: { Range: `bytes=${arrived}-` } }, { cache, parts });

        // (206: the rest of the file; 200: the whole file, from a server that gives no parts; 416: there is no such part)
        if( answer.status !== 416 )
            return ( answer.status === 206 ) ? { ...answer, status: 200 } : answer;

        await forgetParts(cache, file);
    }

    // (the browser asks the server whether what it has itself is still right, and downloads
    // only what is not: the page has loaded most of these files a moment ago)
    return fetchFile(file, { cache: 'no-cache' }, { cache, parts: [] });
}

/**
 * Fetches a file, or the rest of one. While that takes long, what has arrived is kept.
 * @param {object} file
 * @param {object} options for the request
 * @param {object} [keeping] cache: where the parts are kept; parts: those that are there already
 */
async function fetchFile(file, options, { cache = null, parts = [] } = {}) {
    const started = Date.now();
    const response = await fetch(file.url, options);
    const pieces = ( response.status === 206 ) ? [...parts] : [];

    // the whole file comes, and not the rest of it
    if( response.status === 200 && parts.length > 0 )
        await forgetParts(cache, file);

    // (what says that something is wrong is no part of the file)
    else if( response.status !== 200 && response.status !== 206 )
        cache = null;

    let stored = pieces.length;

    const reader = response.body?.getReader();
    let chunks = [];
    let size = 0;

    const endPiece = async () => {
        pieces.push(await new Blob(chunks).arrayBuffer());
        chunks = [];
        size = 0;
    };

    for( let chunk; reader && !( chunk = await reader.read() ).done; ) {
        chunks.push(chunk.value);
        size += chunk.value.byteLength;

        if( size < PART_SIZE )
            continue;

        await endPiece();

        // (without room for the parts the download goes on without them)
        if( cache !== null && Date.now() - started > DOWNLOAD_PATIENCE ) {
            for( ; cache !== null && stored < pieces.length; ++stored )
                await cache.put(partAddress(file, stored), new Response(pieces[stored])).catch(() => cache = null);
        }
    }

    await endPiece();

    return { status: response.status, type: response.headers.get('Content-Type'), content: await new Blob(pieces).arrayBuffer() };
}

/** Removes what was kept of a file while it was being downloaded. */
async function forgetParts(cache, file) {
    for( let number = 0; await cache.delete(partAddress(file, number)); ++number );
}

/** Whether content is the file that the list describes: by its size and, where the browser can compute it, its SHA-256. */
async function isFileOfList(content, file) {
    if( content.byteLength !== file.size )
        return false;

    if( !self.crypto?.subtle )
        return true;

    const digest = new Uint8Array(await self.crypto.subtle.digest('SHA-256', content));

    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') === file.sha256;
}

function typeOfKeptFile(address, typeOfServer) {
    const name = address.substring(address.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');

    if( address === '/' )
        return KEPT_TYPES.html;

    return KEPT_TYPES[( dot >= 0 ) ? name.substring(dot + 1).toLowerCase() : ''] || typeOfServer || 'application/octet-stream';
}

/**
 * What a worker that follows another one does before it waits: it keeps all its files. When that
 * does not work, the worker is not installed, the one before it stays, and the browser tries again
 * the next time that it looks for an update.
 */
async function prepareUpdate() {
    if( LIST !== null ) {
        await caches.delete(NOTES).catch(() => { });

        // (what updates left that were never used, or never complete, makes room for this one)
        await removeLeftovers(['active', 'waiting']);

        const kept = await keepFiles();

        if( !kept.complete )
            throw new Error(`The update of CSEntry Web was not kept (${kept.problem}).`);

        // (this worker takes the place of the one that waited)
        await removeLeftovers(['active']);

        return;
    }

    // The server's web folder lacks files that the page needs. A worker that throws away what the
    // one before it keeps, and keeps nothing itself, is no update.
    if( NO_LIST === 'files-missing' )
        throw new Error('The server lacks files of CSEntry Web.');

    // The list could not be loaded, or is not a list. Only when the server says that it has none
    // (any more) does this worker go on without one; anything else is a failure of the moment.
    const response = await fetch('sw-files.js', { cache: 'no-store' });

    if( response.status !== 404 || ( ( await namesOfVersions() ).length > 0 && !( await hasLackedListForLong() ) ) )
        throw new Error(`The list of the files of CSEntry Web could not be loaded (${listProblem?.message || 'it is not a list'}).`);
}

/** Whether the server has had no list for LIST_PATIENCE. The first time that it has none, that is noted. */
async function hasLackedListForLong() {
    const notes = await caches.open(NOTES);
    const since = Number(await ( await notes.match(MISSING_SINCE) )?.text() ?? NaN);
    const now = Date.now();

    if( since <= now )
        return now - since > LIST_PATIENCE;

    await notes.put(MISSING_SINCE, new Response(String(now)));

    return false;
}

/** The caches of all versions. (Not those of others: the site may have some.) */
async function namesOfVersions() {
    // (without the browser's storage nothing is kept)
    return ( await caches.keys().catch(() => []) ).filter(name => name.startsWith(CACHE_PREFIX));
}

/**
 * Removes what is kept of versions that no worker has any more: this one and the others that are named. (When
 * one of those does not say what it keeps, everything stays until the next time.)
 * @param {string[]} places where the other workers are: "installing", "waiting", "active"
 */
async function removeLeftovers(places) {
    const inUse = [CACHE_NAME];

    for( const place of places ) {
        const worker = self.registration[place];

        if( !worker )
            continue;

        const answer = await askWorker(worker, 'csentry-cache');

        if( answer === null )
            return;

        inUse.push(answer.cacheName);
    }

    for( const name of await namesOfVersions() ) {
        if( !inUse.includes(name) )
            await caches.delete(name).catch(() => { });
    }
}

/** Asks another worker of this site; null when it does not answer. */
function askWorker(worker, type) {
    return new Promise(resolve => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(null), WORKER_PATIENCE);

        channel.port1.onmessage = event => {
            clearTimeout(timer);
            resolve(event.data ?? null);
        };

        worker.postMessage({ type }, [channel.port2]);
    });
}

// the end of the service worker
