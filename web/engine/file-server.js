/**
 * Serves the engine's files to the iframes that show its pages.
 *
 * An engine session gets an address of its own, <origin>/e/<identifier>/, under which the engine
 * makes the URLs of its pages. The service worker (web/sw.js) receives the requests for those URLs
 * and asks this module for the content, which comes from the engine: a page that it generated
 * (question text) or a file of its file system.
 *
 *     const address = await startFileServer();          // registers the service worker
 *     const session = await createEngineSession({ baseUrl: address.baseUrl, ... });
 *     address.serve(session);
 */

const ENGINE_PREFIX = '/e/';

/** Where the engine's own HTML is; addresses that start at the root are looked up here. */
const HTML_DIRECTORY = '/Assets/html';

const CONTENT_TYPES = {
    html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
    js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
    txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'application/xml',
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
    pdf: 'application/pdf', wasm: 'application/wasm', map: 'application/json'
};

/** The sessions of this page, by the identifier in their address. */
const sessions = new Map();

let listening = false;

// how long the service worker gets to start, and then to take over a page that was loaded without it
const START_PATIENCE = 60000;
const CLAIM_PATIENCE = 10000;

/**
 * Whether this page can show the engine's pages: service workers need https or localhost, and some browsers have none in
 * a private window.
 */
export function canServeFiles() {
    return typeof navigator === 'object' && 'serviceWorker' in navigator && globalThis.isSecureContext !== false;
}

/**
 * Registers the service worker and waits until it controls this page.
 * @param {string|URL} [workerUrl] the service worker; it must be at the root of the site
 * @returns {Promise<{ engineId: string, baseUrl: string, serve: function(object): function(): void }>}
 */
export async function startFileServer(workerUrl = new URL('../sw.js', import.meta.url)) {
    if( !canServeFiles() ) {
        throw new Error(( globalThis.isSecureContext ? 'CSEntry Web needs a window of the browser that is not a private one ' :
                                                       'CSEntry Web needs a secure address (https, or localhost on this computer) ' ) +
                        'to show the pages of an application: question text, dialogs and reports.');
    }

    // (The browser registers a worker after it has looked for a newer one, and after it has downloaded that. Without
    // a network that answers, this takes for ever, so a page that has a worker already does not wait for it.)
    const registered = await navigator.serviceWorker.getRegistration();
    const registering = navigator.serviceWorker.register(workerUrl, { scope: '/', updateViaCache: 'none' });

    registering.catch(() => { });

    const registration = registered?.active ? registered : await registering;

    await within(START_PATIENCE, navigator.serviceWorker.ready);

    // a page that was loaded without the worker (the first visit, or shift + reload) is taken over
    if( !navigator.serviceWorker.controller ) {
        await within(CLAIM_PATIENCE, new Promise(resolve => {
            navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
            ( registration.active || registration.waiting || registration.installing )?.postMessage({ type: 'csentry-claim' });
        }));
    }

    if( !listening ) {
        navigator.serviceWorker.addEventListener('message', onWorkerMessage);
        listening = true;
    }

    const engineId = createIdentifier();

    return {
        engineId,
        baseUrl: `${location.origin}${ENGINE_PREFIX}${engineId}/`,

        /** Starts answering for a session; returns the function that stops. */
        serve(session) {
            sessions.set(engineId, session);
            return () => sessions.delete(engineId);
        }
    };
}

/** What a promise gives; an error when the service worker takes longer than so many milliseconds. */
async function within(patience, promise) {
    let timer;

    try {
        return await Promise.race([promise, new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('The service worker of CSEntry Web did not start. Reload the page.')), patience);
        })]);
    }

    finally {
        clearTimeout(timer);
    }
}

function createIdentifier() {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function onWorkerMessage(event) {
    const message = event.data;
    const port = event.ports?.[0];

    if( message?.type !== 'csentry-file' || !port )
        return;

    const session = sessions.get(message.engineId);

    if( !session ) {
        port.postMessage({ found: false, mine: false });
        return;
    }

    let file = null;

    try {
        file = findFile(session, message);
    }

    catch( error ) {
        console.error('[file server]', message.url || message.rootPath, error);
    }

    if( file === null ) {
        port.postMessage({ found: false, mine: true });
        return;
    }

    // the worker gets a copy: the engine's memory cannot be handed over
    const content = file.content.slice().buffer;

    port.postMessage({ found: true, content, contentType: file.contentType }, [content]);
}

/**
 * The content for a request.
 * @param {object} session the engine session
 * @param {{ url?: string, rootPath?: string }} request url: an address under the session's own;
 *        rootPath: the path of an address that starts at the root, asked for by one of the engine's pages
 * @returns {{ content: Uint8Array, contentType: string }|null}
 */
export function findFile(session, request) {
    if( typeof request.rootPath === 'string' ) {
        const path = safePath(request.rootPath);

        if( path === null )
            return null;

        const filePath = HTML_DIRECTORY + path;

        if( !session.exists(filePath) || session.isDirectory(filePath) )
            return null;

        return { content: session.readFile(filePath), contentType: contentTypeOf(filePath) };
    }

    if( typeof request.url === 'string' ) {
        const file = session.module.getVirtualFile(request.url);

        return file ? { content: file.content, contentType: file.contentType || contentTypeOf(new URL(request.url).pathname) } : null;
    }

    return null;
}

/** The decoded path of a URL, or null when it tries to leave the folder. */
function safePath(urlPath) {
    let path;

    try {
        path = decodeURIComponent(urlPath);
    }

    catch {
        return null;
    }

    if( !path.startsWith('/') || path.includes('\0') || path.split(/[\\/]/).includes('..') )
        return null;

    return path;
}

export function contentTypeOf(path) {
    const dot = path.lastIndexOf('.');
    const extension = ( dot >= 0 ) ? path.substring(dot + 1).toLowerCase() : '';

    return CONTENT_TYPES[extension] || 'application/octet-stream';
}
