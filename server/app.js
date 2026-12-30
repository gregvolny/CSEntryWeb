/**
 * The CSEntry Web server: it serves the web application (the folder web) and the applications that
 * it offers to the browsers (the folders of storage/applications).
 *
 * The CSPro engine does not run here. It runs in each browser, which installs an application by
 * downloading its files and keeps the collected data itself.
 *
 *     GET /api/status                          what this server is
 *     GET /api/applications                    the applications, with the PFF files that start them
 *     GET /api/applications/<name>/manifest    the files of an application
 *     GET /applications/<name>/<path>          a file of an application
 *     GET /sw-files.js                         the files of the web application that a browser keeps
 *                                              for working without a network (server/precache.js)
 *     GET /sw.js                               the service worker that keeps them (web/sw.js)
 */

import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import express from 'express';

import { decodeText, isSpecificationPath, parseSpecification, readPff } from '../web/engine/application-files.js';
import { ENGINE_FILES } from './engine-files.js';
import { describeProblem, listOfflineFiles, toWorkerScript } from './precache.js';

const MAX_DEPTH = 12;

/**
 * The kinds of files of the web application that are sent compressed to a browser that accepts
 * it, and what a browser is told that each kind is: the same as for the file as it is.
 */
const COMPRESSED_TYPES = {
    js: 'application/javascript; charset=UTF-8', mjs: 'application/javascript; charset=UTF-8',
    html: 'text/html; charset=UTF-8', css: 'text/css; charset=UTF-8',
    json: 'application/json; charset=UTF-8', map: 'application/json; charset=UTF-8',
    svg: 'image/svg+xml', webmanifest: 'application/manifest+json',
    wasm: 'application/wasm', data: 'application/octet-stream'
};

/** A file smaller than this gains nothing; a larger one than the second is sent as it is. */
const COMPRESSED_FILE_MINIMUM = 1024;
const COMPRESSED_FILE_LIMIT = 64 * 1024 * 1024;

/** How much the compressed copies of one server may take in memory together. */
const COMPRESSED_MEMORY_LIMIT = 128 * 1024 * 1024;

const compressWithBrotli = promisify(zlib.brotliCompress);
const compressWithGzip = promisify(zlib.gzip);

/** How long nothing has to have changed in the web folder before it counts as a new version (see createVersions). */
const REST_TIME = 60 * 1000;

// How often the server looks for changes in the folder by itself (more often when the time above is short).
const LOOK_INTERVAL = 15 * 1000;

// After how many times that long the files of a new version count although something else still changes in the folder.
const UNREST_LIMIT = 30;

/** The last line of web/sw.js. */
const END_OF_WORKER = '// the end of the service worker';

/**
 * @param {object} options
 * @param {string} options.webDirectory the folder with the web application
 * @param {string} options.applicationsDirectory the folder whose folders are the applications
 * @param {string} [options.version]
 * @param {number} [options.restTime] instead of REST_TIME, in milliseconds
 * @param {function(string): void} [options.onProblem] is told what is wrong with the web folder, for the person who looks
 *                             after the server: when the server starts, and when it finds something else while it runs;
 *                             and which application cannot be offered
 * @returns {import('express').Express}
 */
export function createApp({ webDirectory, applicationsDirectory, version = '', restTime = REST_TIME, onProblem = () => { } }) {
    const app = express();

    app.disable('x-powered-by');

    app.use((request, response, next) => {
        response.setHeader('X-Content-Type-Options', 'nosniff');
        next();
    });

    const asynchronous = handler => (request, response, next) => handler(request, response, next).catch(next);

    // (express leaves out the files and folders whose names start with a dot, and looks at the address for that)
    const refuseOtherNames = directory => asynchronous(async (request, response, next) => {
        if( await isOtherName(directory, request.path) )
            response.status(404).type('text/plain').send('There is no such file.');

        else
            next();
    });

    // --- the services

    // (what the server has can be something else a moment later: nothing on the way is to keep these answers)
    app.use('/api', (request, response, next) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
    });

    app.get('/api/status', asynchronous(async (request, response) => {
        const engineFiles = await Promise.all(['CSPro.js', 'CSPro.wasm', 'CSPro.data'].map(name => isFile(path.join(webDirectory, name))));

        response.json({
            name: 'CSEntry Web',
            version,
            engineBuilt: engineFiles.every(Boolean),
            applications: ( await listApplicationNames(applicationsDirectory) ).length
        });
    }));

    // why an application is not offered, as it was told last
    const unreadable = new Map();

    app.get('/api/applications', asynchronous(async (request, response) => {
        const applications = [];

        for( const name of await listApplicationNames(applicationsDirectory) ) {
            const directory = path.join(applicationsDirectory, name);
            let files, entryPoints;

            // What the server may not read does not take the others away: a folder that belongs to the system of a disk, for
            // example. (Of an application that it cannot read as a whole nothing is offered: a browser would take what is
            // missing away from the copy that it has.)
            try {
                files = await listFiles(directory);
                entryPoints = await findEntryPoints(directory, files);
                unreadable.delete(name);
            }

            catch( error ) {
                // (something has gone since its folder was read: the application is being changed)
                if( error.code !== 'ENOENT' && unreadable.get(name) !== error.message ) {
                    unreadable.set(name, error.message);
                    onProblem(`The application ${name} is not offered, because the server cannot read all of it: ${error.message}`);
                }

                continue;
            }

            // a folder without a PFF file is not an application
            if( entryPoints.length === 0 )
                continue;

            applications.push({
                name,
                label: entryPoints[0].label,
                revision: revisionOf(files),
                fileCount: files.length,
                size: files.reduce((total, file) => total + file.size, 0),
                entryPoints
            });
        }

        response.json({ applications });
    }));

    app.get('/api/applications/:name/manifest', asynchronous(async (request, response) => {
        // the name must be one of the folders: nothing that the browser sends becomes a path
        const name = ( await listApplicationNames(applicationsDirectory) ).find(candidate => candidate === request.params.name);

        if( name === undefined ) {
            response.status(404).json({ error: `The server has no application named ${request.params.name}.` });
            return;
        }

        const directory = path.join(applicationsDirectory, name);
        const files = await listFiles(directory);
        const firstInstallOnly = await findFirstInstallOnlyPaths(directory, files);

        response.json({
            name,
            revision: revisionOf(files),
            files: files.map(file => ({
                path: file.path,
                size: file.size,
                modified: file.modified,
                sha256: file.sha256,
                onlyOnFirstInstall: firstInstallOnly.has(file.path.toLowerCase())
            }))
        });
    }));

    app.use('/api', (request, response) => {
        response.status(404).json({ error: 'There is no such service.' });
    });

    // --- the files of the applications

    app.use('/applications', refuseOtherNames(applicationsDirectory), express.static(applicationsDirectory, {
        index: false,
        redirect: false,
        dotfiles: 'ignore',

        setHeaders: (response, filePath, stats) => {
            response.setHeader('Cache-Control', 'no-cache');
            response.setHeader('ETag', `W/"${signatureOf(stats)}"`);
        }
    }));

    app.use('/applications', (request, response) => {
        response.status(404).type('text/plain').send('There is no such file.');
    });

    // --- the web application

    // The pages of the engine (question text, dialogs, reports) have addresses under /e/, which the
    // web application's service worker answers in the browser. A request that arrives here was made
    // outside the web application.
    app.use('/e', (request, response) => {
        response.status(404).type('text/plain').send('This address only works inside CSEntry Web. Open the start page.');
    });

    const compressedCopy = createCompressedCopies();
    const currentVersion = createVersions(webDirectory, restTime, onProblem);

    app.use(refuseOtherNames(webDirectory));

    // The service worker (web/sw.js), and the list of the files that it keeps for working without a network,
    // which it loads. The list is made from the files themselves, also when the web folder has a sw-files.js that
    // "npm run build:pwa" wrote for a plain web server. Both are of the same version of the folder.
    const scripts = {
        '/sw.js': ({ worker }) => worker && { content: worker, signature: hashOf(worker) },
        '/sw-files.js': ({ list }) => ({ content: Buffer.from(toWorkerScript(list)), signature: list.version })
    };

    for( const [address, scriptOf] of Object.entries(scripts) ) {
        app.get(address, asynchronous(async (request, response) => {
            let script = null;

            try {
                script = scriptOf(await currentVersion());
            }

            catch( error ) {
                if( error.code !== 'NO_PAGE' && error.code !== 'NO_WORKER' )
                    throw error;

                // (A folder with the worker and without the page is one that is being filled. 404 would tell a browser
                // that this server has no list, and in the end it would keep nothing any more.)
                if( await isFile(path.join(webDirectory, 'sw.js')) ) {
                    response.status(503).type('text/plain').send(`${( error.code === 'NO_WORKER' ) ? 'The service worker of CSEntry Web' : 'CSEntry Web'} is not complete on this server.`);
                    return;
                }
            }

            if( script === null ) {
                response.status(404).type('text/plain').send('There is no such page.');
                return;
            }

            const { content, signature } = script;
            const sent = await sendCompressed(request, response, { name: address, signature: `${address.substring(1)}-${signature}`, type: COMPRESSED_TYPES.js, load: async () => content, compressedCopy });

            if( !sent ) {
                response.setHeader('Content-Type', COMPRESSED_TYPES.js);
                response.setHeader('Cache-Control', 'no-cache');
                response.vary('Accept-Encoding');
                response.send(content);
            }
        }));
    }

    // A file of the engine that is of another build than its script is not given, also while the folder is being filled: a
    // browser that has none of them yet would start the two together, and they can do something wrong. (The page knows this
    // answer: web/engine/cspro-engine.js.)
    for( const name of ENGINE_FILES ) {
        app.get(`/${name}`, asynchronous(async (request, response, next) => {
            const { foreign } = await listOfflineFiles(webDirectory).catch(() => ({ foreign: [] }));

            if( foreign.includes(name) )
                response.status(503).set('Cache-Control', 'no-store').type('text/plain').send(`${name} is of another build of the engine than CSPro.js on this server.`);

            else
                next();
        }));
    }

    // The files that get much smaller are sent compressed to a browser that accepts it: the engine
    // is 18 MB as it is and 6 MB compressed. Everything else is answered by what follows.
    app.use((request, response, next) => {
        sendFileCompressed(request, response, webDirectory, compressedCopy).then(sent => {
            if( !sent )
                next();
        }, next);
    });

    app.use(express.static(webDirectory, {
        dotfiles: 'ignore',

        setHeaders: (response, filePath, stats) => {
            if( filePath.endsWith('.wasm') )
                response.setHeader('Content-Type', 'application/wasm');

            // (a cache between the server and the browsers must not give the file as it is to a
            // browser that asked for the compressed one, nor the other way round)
            if( path.extname(filePath).substring(1).toLowerCase() in COMPRESSED_TYPES )
                response.vary('Accept-Encoding');

            // the browser asks every time whether a file has changed, so an update of the web
            // application or of the engine is used at once
            response.setHeader('Cache-Control', 'no-cache');
            response.setHeader('ETag', `W/"${signatureOf(stats)}"`);
        }
    }));

    app.use((request, response) => {
        response.status(404).type('text/plain').send('There is no such page.');
    });

    // eslint-disable-next-line no-unused-vars
    app.use((error, request, response, next) => {
        // (something is wrong with the request: it asks for a part of a file that the file does not have)
        const isRequestAtFault = error?.status >= 400 && error.status < 500;

        if( !isRequestAtFault )
            console.error(`${request.method} ${request.originalUrl}: ${error?.stack || error}`);

        // (the browser sees that the answer is not complete)
        if( response.headersSent ) {
            response.destroy();
            return;
        }

        const status = isRequestAtFault ? error.status : 500;
        const text = isRequestAtFault ? 'The server cannot answer such a request.' : 'The server could not answer.';

        response.status(status).set(error?.headers ?? { });

        if( request.originalUrl.startsWith('/api/') )
            response.json({ error: text });

        else
            response.type('text/plain').send(text);
    });

    return app;
}


async function isFile(filePath) {
    try {
        return ( await fs.stat(filePath) ).isFile();
    }

    catch {
        return false;
    }
}

/**
 * What a file is known by: it changes whenever the file does. (The time of the change, ctime, belongs to it:
 * a program that unpacks an archive can give a file of the next version the size and the date of the one that
 * it replaces, and a browser would go on with that one.)
 */
function signatureOf(stats) {
    return [stats.size, stats.mtimeMs, stats.ctimeMs].map(value => Math.round(value).toString(16)).join('-');
}

/**
 * Names by which Windows opens a file that is called something else: GIT~1 is .git, and "notes.txt." and
 * "notes.txt::$DATA" are notes.txt.
 */
const OTHER_NAME = /~\d|[. ]$|:/;

/** Whether the path of an address reaches a file of a folder by a name that is not the file's own. */
async function isOtherName(directory, addressPath) {
    let parts;

    try {
        parts = path.posix.normalize(decodeURIComponent(addressPath).replaceAll('\\', '/')).split('/').filter(part => part !== '' && part !== '.' && part !== '..');
    }

    catch {
        return false;
    }

    // (a file can really be called so: then its folder has it under this name)
    try {
        for( const [index, part] of parts.entries() ) {
            if( !OTHER_NAME.test(part) )
                continue;

            const names = await fs.readdir(path.join(directory, ...parts.slice(0, index)));

            if( !names.some(name => name.toLowerCase() === part.toLowerCase()) )
                return true;
        }
    }

    catch {
        // (there is no such folder)
    }

    return false;
}

const hashOf = content => crypto.createHash('sha256').update(content).digest('hex').substring(0, 16);

/**
 * What a folder has for browsers to keep: the list of the files, and the service worker (null without one).
 * @throws with the code NO_PAGE or NO_WORKER when the page is missing or the worker is not all there
 */
async function readVersion(webDirectory) {
    const list = await listOfflineFiles(webDirectory);
    const file = path.join(webDirectory, 'sw.js');
    const isThere = await fs.stat(file).then(() => true, () => false);
    const worker = isThere ? await fs.readFile(file) : null;

    // A service worker that is not all there (it is being copied, or its copy broke off) is a valid one for a
    // browser, and would replace the one that keeps CSEntry Web: so it has to have its last line.
    if( worker !== null && !worker.toString().trimEnd().endsWith(END_OF_WORKER) )
        throw Object.assign(new Error(`The service worker is not all there: ${file}`), { code: 'NO_WORKER' });

    return { list, worker, id: `${list.version} ${worker && hashOf(worker)}` };
}

/** What there is in a folder: a print of the names, the sizes and the times of all its files. */
async function stateOfFolder(directory) {
    const files = [];

    // (one folder after the other: one that the server may not read, or that has gone in the meantime, counts as empty)
    const look = async folder => {
        for( const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => []) ) {
            if( entry.isDirectory() )
                await look(path.join(folder, entry.name));

            else if( entry.isFile() )
                files.push(path.join(folder, entry.name));
        }
    };

    await look(directory);
    files.sort();

    // (a file that has gone in the meantime)
    const signatures = await Promise.all(files.map(file => fs.stat(file).then(signatureOf, () => '')));

    return hashOf(files.map((file, index) => `${file}\n${signatures[index]}\n`).join(''));
}

/**
 * The version of the web application that browsers are offered to keep, for a folder that can be updated while
 * the server runs.
 *
 * While a new version is copied into the folder, some of its files are of that version and some of the one
 * before. A browser that kept them would have a version that can never start. So another version than the last
 * one counts only when nothing has changed in the folder for a while (restTime); until then the browsers are
 * offered the last one again, which is no news for them.
 *
 * What counts is what this server has seen in the folder, and not the times of the files. On Windows a copy has
 * those of the file that it is a copy of, also the time of its last change (ctime), so a folder that is being
 * filled can look as if nothing had changed in it for days.
 *
 * And it counts what happens to any file of the folder. A program that copies can write a large file under
 * another name first (CSPro.wasm.filepart), and until it has its own name nothing changes in the files that
 * browsers are offered.
 *
 * @param {function(string): void} onProblem is told what is wrong with what is there, once
 * @returns {function(): Promise<object>} gives what is offered now (see readVersion)
 */
function createVersions(webDirectory, restTime, onProblem) {
    let offered = null;
    let told = null;

    // what was seen last, and since when: the files for the browsers, and all that is in the folder
    let version = { id: null, since: 0 };
    let folder = { id: null, since: 0 };

    // (not by the clock of the computer, which somebody can set back)
    const now = () => performance.now();
    const whenSeen = (last, id) => ( last.id === id ) ? last : { id, since: now() };

    const currentVersion = async () => {
        let found = null;
        let failure = null;

        try {
            found = await readVersion(webDirectory);
        }

        // (the page or the worker is missing, or it is being replaced; or the server cannot read a file, for a moment or for good)
        catch( error ) {
            failure = error;
        }

        const state = ( restTime > 0 ) ? await stateOfFolder(webDirectory) : null;

        version = whenSeen(version, found?.id ?? failure.code);
        folder = whenSeen(folder, state);

        const rest = now() - version.since;
        const isAtRest = rest >= restTime && ( now() - folder.since >= restTime || rest >= UNREST_LIMIT * restTime );

        if( isAtRest || offered === null ) {
            offered = found ?? offered;

            const problem = ( failure === null ) ? describeProblem(found) :
                            ( failure.code === 'NO_PAGE' || failure.code === 'NO_WORKER' ) ? failure.message :
                            `The server cannot read all files of CSEntry Web, and offers browsers no new version until it can: ${failure.message}`;

            if( problem !== told ) {
                told = problem;

                if( problem !== null )
                    onProblem(problem);
            }
        }

        if( offered === null )
            throw failure;

        return offered;
    };

    // the version that is there when the server starts; and from now on it looks now and then by itself, so that a change
    // counts from when it was made and not from when the next browser asks
    currentVersion().catch(() => { });

    if( restTime > 0 )
        setInterval(() => currentVersion().catch(() => { }), Math.min(restTime / 4, LOOK_INTERVAL)).unref();

    return currentVersion;
}

/**
 * Keeps the compressed copies of what a server sends, in memory. Each one is made once, off the
 * thread that answers the requests (for the engine it takes a second or two), and used until the
 * content changes.
 * @returns {function(string, string, string, function(): Promise<Buffer>): Promise<Buffer|null>}
 *          compressedCopy(name, signature, encoding, load): the content that load gives, compressed
 *          with "br" or "gzip"; null when that is not smaller. The name says what the content is,
 *          and the signature changes whenever the content does.
 */
function createCompressedCopies() {
    const copies = new Map();
    let total = 0;

    const forget = key => {
        total -= copies.get(key)?.size ?? 0;
        copies.delete(key);
    };

    return (name, signature, encoding, load) => {
        const key = `${encoding}\n${name}`;
        const known = copies.get(key);

        if( known?.signature === signature )
            return known.content;

        // (a moderate effort: the highest takes ten times as long for a few percent)
        const content = load().then(async original => {
            const compressed = ( encoding === 'br' ) ?
                await compressWithBrotli(original, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: original.length } }) :
                await compressWithGzip(original, { level: 6 });

            return ( compressed.length < original.length ) ? compressed : null;
        });

        // (the promise is kept, so requests that arrive together compress the content once)
        const copy = { signature, content, size: 0 };

        forget(key);
        copies.set(key, copy);

        content.then(compressed => {
            if( copies.get(key) !== copy )
                return;

            copy.size = compressed?.length ?? 0;
            total += copy.size;

            // the oldest copies make room
            for( const oldKey of [...copies.keys()] ) {
                if( total <= COMPRESSED_MEMORY_LIMIT )
                    break;

                if( oldKey !== key )
                    forget(oldKey);
            }
        }, () => {
            if( copies.get(key) === copy )
                copies.delete(key);
        });

        return content;
    };
}

/**
 * Answers a request with content in its compressed form (brotli, or else gzip), or with "not
 * modified" when the browser has that form already.
 * @param {object} what name, signature, load and compressedCopy: see createCompressedCopies;
 *        type: the Content-Type; modified: when the content last changed (a Date), if that is known
 * @returns {Promise<boolean>} false when nothing was sent: the browser does not accept compressed
 *          content or asks for a part of it, or the content does not get smaller. The caller then
 *          sends it as it is.
 */
async function sendCompressed(request, response, { name, signature, type, modified = null, load, compressedCopy }) {
    // (a part is counted in the bytes of the content as it is)
    if( request.headers.range )
        return false;

    const encoding = request.acceptsEncodings('br') ? 'br' : request.acceptsEncodings('gzip') ? 'gzip' : null;

    if( encoding === null )
        return false;

    const headers = {
        'Content-Type': type,
        'Cache-Control': 'no-cache',

        // (the compressed form is another thing to have than the content as it is)
        'ETag': `W/"${signature}-${encoding}"`,
        ...( modified ? { 'Last-Modified': modified.toUTCString() } : { } )
    };

    response.set(headers);
    response.vary('Accept-Encoding');

    // the browser has it, which is answered without compressing anything
    if( request.fresh ) {
        response.removeHeader('Content-Type');
        response.status(304).end();
        return true;
    }

    const content = await compressedCopy(name, signature, encoding, load).catch(() => null);

    if( content === null ) {
        for( const header of Object.keys(headers) )
            response.removeHeader(header);

        return false;
    }

    response.setHeader('Content-Encoding', encoding);
    response.setHeader('Content-Length', content.length);
    response.end(( request.method === 'HEAD' ) ? undefined : content);

    return true;
}

/**
 * Answers a request for a file of a folder with its compressed form, when the file is of a kind
 * that is sent compressed (COMPRESSED_TYPES). Returns false when nothing was sent.
 */
async function sendFileCompressed(request, response, directory, compressedCopy) {
    if( request.method !== 'GET' && request.method !== 'HEAD' )
        return false;

    let relativePath;

    try {
        relativePath = decodeURIComponent(request.path);
    }

    catch {
        return false;
    }

    // a folder is answered with its page
    if( relativePath.endsWith('/') )
        relativePath += 'index.html';

    const type = COMPRESSED_TYPES[path.extname(relativePath).substring(1).toLowerCase()];
    const parts = relativePath.split('/').slice(1);

    // (nothing that leaves the folder, and no file or folder whose name starts with a dot: those
    // are not served at all)
    if( !type || /[\\\0]/.test(relativePath) || parts.some(part => part === '' || part.startsWith('.')) )
        return false;

    const filePath = path.join(directory, ...parts);
    const stats = await fs.stat(filePath).catch(() => null);

    if( !stats?.isFile() || stats.size < COMPRESSED_FILE_MINIMUM || stats.size > COMPRESSED_FILE_LIMIT )
        return false;

    return sendCompressed(request, response, {
        // (where capitals do not matter, one file has many addresses; its own name is always the same)
        name: await fs.realpath(filePath).catch(() => filePath),
        signature: signatureOf(stats),
        type,
        modified: stats.mtime,
        compressedCopy,

        load: async () => {
            const content = await fs.readFile(filePath);
            const now = await fs.stat(filePath);

            // (a file that is being written is sent as it is, and compressed the next time)
            if( content.length !== stats.size || signatureOf(now) !== signatureOf(stats) )
                throw new Error(`${filePath} changed while it was read.`);

            return content;
        }
    });
}

/** The names of the folders that may be applications. */
async function listApplicationNames(applicationsDirectory) {
    let entries;

    try {
        entries = await fs.readdir(applicationsDirectory, { withFileTypes: true });
    }

    catch( error ) {
        if( error.code === 'ENOENT' )
            return [];

        throw error;
    }

    // (also the folders that somebody has put here as a link)
    const areFolders = await Promise.all(entries.map(entry => entry.isDirectory() || ( entry.isSymbolicLink() &&
        fs.stat(path.join(applicationsDirectory, entry.name)).then(stats => stats.isDirectory(), () => false) )));

    return entries.filter((entry, index) => areFolders[index] && !entry.name.startsWith('.'))
                  .map(entry => entry.name)
                  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/**
 * What was read from the files of the applications: { signature, digest } by the path. It is used again as long
 * as nothing says that a file has changed.
 */
const digests = new Map();

/**
 * The SHA-256 of what is in a file; null when it cannot be read at the moment (another program has it for itself).
 * The size and the date of a file do not say whether it is another one: a program that unpacks an archive can give a
 * file of the next version those of the one that it replaces, and a copy of the same files has other dates.
 */
async function digestOf(filePath, stats) {
    const signature = signatureOf(stats);

    // (the promise is remembered, so two requests that arrive together read the file once)
    if( digests.get(filePath)?.signature !== signature ) {
        const digest = (async () => {
            const hash = crypto.createHash('sha256');

            for await( const part of createReadStream(filePath) )
                hash.update(part);

            return hash.digest('hex');
        })();

        digests.set(filePath, { signature, digest });
    }

    try {
        return await digests.get(filePath).digest;
    }

    catch {
        digests.delete(filePath);
        return null;
    }
}

/**
 * The files of a folder, with paths that are relative to it and use forward slashes. Files and
 * folders whose names start with a dot are left out (they are not served either), as are links.
 */
async function listFiles(directory, prefix = '', depth = 0) {
    const files = [];

    if( depth > MAX_DEPTH )
        return files;

    const entries = await fs.readdir(path.join(directory, prefix), { withFileTypes: true });

    for( const entry of entries.sort((a, b) => a.name.localeCompare(b.name)) ) {
        if( entry.name.startsWith('.') )
            continue;

        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

        if( entry.isDirectory() ) {
            files.push(...await listFiles(directory, relativePath, depth + 1));
        }

        else if( entry.isFile() ) {
            const filePath = path.join(directory, relativePath);
            const stats = await fs.stat(filePath);

            files.push({ path: relativePath, size: stats.size, modified: Math.round(stats.mtimeMs), sha256: await digestOf(filePath, stats) });
        }
    }

    return files;
}

/** Changes whenever what is in a file of the application changes: how a browser knows that it has an old version. */
function revisionOf(files) {
    const hash = crypto.createHash('sha256');

    for( const file of files )
        hash.update(`${file.path}\n${file.size}\n${file.sha256 ?? file.modified}\n`);

    return hash.digest('hex').substring(0, 16);
}

/** The PFF files that start the application (ShowInApplicationListing is not "Never" or "Hidden"). */
async function findEntryPoints(directory, files) {
    const entryPoints = [];
    const hidden = [];

    for( const file of files ) {
        if( !/\.pff$/i.test(file.path) || file.size > 1024 * 1024 )
            continue;

        const pff = readPff(await fs.readFile(path.join(directory, file.path)));

        if( pff.appType !== 'Entry' )
            continue;

        const fileName = path.posix.basename(file.path).replace(/\.pff$/i, '');

        ( pff.listing === 'Always' ? entryPoints : hidden ).push({ path: file.path, label: pff.description || fileName });
    }

    return ( entryPoints.length > 0 ) ? entryPoints : hidden;
}

/**
 * The files that a deployment specification marks as only for the first installation (data files): their
 * paths in small letters. (The specification is where the application begins, which can be one folder
 * further down.)
 */
async function findFirstInstallOnlyPaths(directory, files) {
    const paths = new Set();

    for( const file of files.filter(candidate => isSpecificationPath(candidate.path)) ) {
        const specification = parseSpecification(decodeText(await fs.readFile(path.join(directory, file.path))));

        for( const marked of specification?.onlyOnFirstInstall ?? [] )
            paths.add(path.posix.join(path.posix.dirname(file.path), marked).toLowerCase());
    }

    return paths;
}
