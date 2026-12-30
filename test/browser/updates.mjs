#!/usr/bin/env node
// What becomes of the copy of CSEntry Web that a browser keeps, and of the operator who works with it, when
// something is wrong with the network, the server or the browser, in a real browser. (That CSEntry Web is
// kept and starts without a network, and how an update goes when nothing is wrong, is seen by pwa.mjs.)
//
//     npm run test:updates                        all of it
//     node test/browser/updates.mjs asking room   some of it, by the names below
//
//   asking      "Restart to update" while the server does not answer: the new version takes over at once, and
//               not later, in the middle of a case.
//   found       A new version is offered although nobody has looked for it. "Restart to update" while the browser
//               does not store the last case: the page stays, and says why. While it is stored, nothing else can be begun.
//   looking     CSEntry Web starts while the browser's look for a new version hangs, and while a new version
//               is being downloaded.
//   mixed       The server gave a version whose files do not belong together: the page is loaded once more, and then
//               says that it cannot start instead of staying empty. Its button gets the right version.
//   builds      The server has files of two builds of the engine, as "git pull" leaves them: a browser that has CSEntry Web
//               goes on with its version, and one that comes for the first time is told in plain words. When the
//               server has files that belong together, both go on.
//   own         A web server does not say how long its files are good for, and the browser has kept some of them of its own accord when the
//               server gets a new version: CSEntry Web does not start with files of two versions, and "Try again" gets those of the server.
//   repaired    A page that came from the server and cannot start gives up nothing of what is kept: its button uses that. And when
//               the version that is kept cannot start and the repaired one has been downloaded, the button has that one take over.
//   first       The first download of CSEntry Web broke off, and at the next visit the server has a newer version: the start page
//               says that this device starts without a network, and that is so.
//   back        A new version waits, and the server has the one before it again: it is not offered any more. "Restart to
//               update" at the moment in which a still newer version takes the place of the one that waits.
//   again       A new version waits, and CSEntry Web is left for another page and opened again in the same tab: its
//               files are all of one version, also when the browser got one of them past the service worker.
//   twice       A new version waits, and F5 is pressed twice: "Restart to update" works at once all the same.
//   broken      The engine of a version does not start: "Try again" gets the version that the server has by
//               now, or the files of CSEntry Web again when the kept ones are at fault, and only then.
//   windows     Two windows and an update: the one that starts later has all its files of the new version.
//   late        A page that came from the server goes on with its own engine when the server has a newer one.
//   versions    A page that stays open during several updates: never more than two versions are kept, and the
//               one that is being downloaded keeps its files when the one before it takes over.
//   newer       A new version waits, the server has a newer one still, and the operator loads the page with
//               shift + reload: all of it is of the version that the server has. Until it is there, the page says that
//               it is being loaded.
//   password    The site has a password, and the operator opens CSEntry Web with an address that has it in front: it
//               starts, is kept, and can be installed.
//   slow        A download that is broken off goes on where it ended.
//   room        A new version that does not fit leaves nothing behind.
//   nolist      The list of the files is missing on the server for a while: what is kept stays. Only when that lasts
//               is it given up, and the page says so before. When the list is back, CSEntry Web is kept in the same visit.
//   refused     The server does not give one of the files: the page says which one.
//   why         CSEntry Web is not kept because of the network, the server, the room in the browser, the address, a
//               private window or its service worker: the page says which of these it is.
//   dates       A server that takes a file for the same because it is not newer: the version arrives anyway.
//   stale       A server that does not say how long its files are good for: the page gets no old ones out of
//               the browser's own cache, and the browser finds the new version.
//   damaged     The browser cannot read the kept copy any more: it is kept anew.
//   cleared     Somebody clears the data of the site while CSEntry Web is open: it goes on, and says what it cannot do
//               meanwhile. Everything is kept and stored again as soon as the server answers.
//   busy        The engine computes for twelve seconds: the pages of the application wait for it, also when the server has no
//               list of the files to keep, and CSEntry Web is not kept.
//   sound       A page of an application plays a sound: its length is known, and the operator can jump in it.
//   old         A browser that is too old is told so.
//
// It starts servers of its own on free ports and headless Chromes (or Edges) with empty profiles; nothing of
// yours is touched. What the parts have in common, and how they are run, is in parts.mjs.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ENGINE_FILES, nameFilesOfBuild } from '../../server/engine-files.js';
import { listOfflineFiles, toWorkerScript } from '../../server/precache.js';
import { numbersOf, Operator, PWA, QUESTION_TEXT, ROOT, sleep, Suite } from './parts.mjs';

const suite = new Suite({ name: 'updates', minutes: 30 });

// The applications of the server. (All of them are there before the first part begins: the parts run at the same time, and a card that
// comes into the list moves the others, while the operator of another part is about to press a button there.)
suite.addApplication('Keep');
suite.addApplication('Large', { 'map.bin': crypto.randomBytes(5 * 1024 * 1024) });
suite.addApplication('Sound', { 'tone.wav': wav(30) });
suite.offer('Kinds', { files: { 'page.html': '<!DOCTYPE html><title>A page</title><p>The page of the application.</p>' } });

const NOT_ALL_DOWNLOADED = 'A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.';
const NEW_VERSION = 'A new version of CSEntry Web is ready. It is used from the next start on. The applications and the data stay as they are. Restart to update';
const CANNOT_START = 'CSEntry Web could not start: some of its files did not arrive, or they do not belong together. The applications and the data on this device are not affected.';

// (what follows is the reason)
const DIFFERENT_VERSIONS = /CSEntry Web could not start\. CSPro\.js and CSPro\.wasm, two parts of the CSPro engine, are of different versions and do not work together\. Try again, because this browser can have kept an old one of them\. When that does not help, whoever looks after the server has to put in CSPro\.js, CSPro\.wasm and CSPro\.data of one version\./;

// the module that the page names; it loads all the others
const FIRST_MODULE = 'components/csentry-mfc-view/index.js';

// how long CSEntry Web may take to start on a computer that has much else to do (its engine is a large program)
const START = 120000;

// what the browser reports when nobody answers at the address of the server
const NO_SERVER = /net::ERR_(CONNECTION_[A-Z]+|SOCKET_NOT_CONNECTED|INTERNET_DISCONNECTED|FAILED|EMPTY_RESPONSE|ABORTED)|^\[warning\] \[CSEntry Web\] (TypeError: Failed to fetch|Error: The server cannot be reached)/;


// --------------------------------------------------------------------------------------------------
// versions of CSEntry Web
// --------------------------------------------------------------------------------------------------

let changes = 0;

/** Changes a file of a web folder. (Its time is another one each time, also for a server that knows a file by the second.) */
function change(web, file, edit) {
    const name = path.join(web, file);
    const before = fs.readFileSync(name, 'utf8');
    const after = edit(before);

    assert.notEqual(after, before, `${file} is changed`);
    fs.writeFileSync(name, after);
    fs.utimesSync(name, new Date(), new Date(Date.now() + 2000 * ++changes));
}

/**
 * Makes the version of CSEntry Web with a letter in a copy of the web folder: a function gets another name in the
 * module that exports it and in the one that imports it, and the engine says of which version it is. As with
 * every real update, the two modules only work together.
 */
function makeVersion(web, letter, files = ['engine/zip.js', 'engine/app-library.js', 'CSPro.js']) {
    for( const file of files ) {
        change(web, file, text => ( file === 'CSPro.js' ) ?
            `${text.replace(/\nglobalThis\.versionOfEngine = .*\n$/, '')}\nglobalThis.versionOfEngine = '${letter}';\n` :
            text.replace(/\breadZip\w*/g, `readZip${letter}`));
    }
}

/** The script of the engine in a web folder says which files belong to it: those that are there, or others (server/engine-files.js). */
function nameFiles(web, others = { }) {
    fs.writeFileSync(path.join(web, 'CSPro.js'), nameFilesOfBuild({
        ...Object.fromEntries(ENGINE_FILES.map(name => [name, fs.readFileSync(path.join(web, name))])),
        ...others
    }));
}

/** Of which version the modules of a page are, and its engine: "BB" when both are of version B. */
const versionOf = operator => operator.evaluate(`import('/engine/zip.js').then(module =>
    ( /readZip(\\w*)/.exec(Object.keys(module).join())[1] || 'A' ) + ( globalThis.versionOfEngine ?? 'A' ))`);

/** How a version is called by the worker: in the list of its files, and in the name of its cache. */
const nameOf = async web => ( await listOfflineFiles(web) ).version;
const cacheOf = async web => `csentry-web-${await nameOf(web)}`;

/** Changes a time that the service worker waits, or another number of it, in a copy of the web folder. */
function setInWorker(web, constant, value) {
    change(web, 'sw.js', text => text.replace(new RegExp(`^const ${constant} = .*;$`, 'm'), `const ${constant} = ${value};`));
}

/** The caches that hold versions of CSEntry Web. */
const versionsKept = async operator => ( await operator.workers() ).caches.filter(name => name.startsWith('csentry-web-'));

/** Opens CSEntry Web, and waits for what the server offers. */
async function open(operator, url) {
    await operator.page.goto(url);
    await operator.library(START);
}

/** Waits for the start screen, whatever the server says or does not say. */
const startScreen = (operator, what = 'the start screen') => operator.settle(current => current.phase === 'library', what, START);

/** Opens CSEntry Web for the first time, and has it kept. */
async function keepFirst(operator, server) {
    await open(operator, server.url);
    await operator.keepsAll();
}

/**
 * Looks for the new version that the server has, until it waits. (A busy computer can make the server so slow that the
 * worker or the page give it up. They say so, and an operator tries again. And a browser looks by itself some time after
 * it has opened a page or a frame: when it has begun before the version was there, the look of the page is that one.)
 */
async function findsUpdate(operator, version = 'the new version') {
    let found = null;

    for( let attempt = 0; attempt < 4 && found !== true; ++attempt )
        found = await operator.lookForUpdate();

    assert.equal(found, true, `whether ${version} was found`);
}

/** Has the new version that waits take over, and waits for the start screen. */
async function restartToUpdate(operator) {
    await operator.evaluate('window.loadedBefore = true');
    await operator.press('.cs-library .pwa-notice', 'Restart to update');

    const end = await operator.page.waitFor(`!window.loadedBefore ? 'the page is loaded again' :
        /The update did not start.*/.exec(${ROOT}?.querySelector('.cs-library .pwa-notice')?.innerText)?.[0]`, { timeout: 60000, what: 'the page to be loaded again' });

    assert.equal(end, 'the page is loaded again', 'what comes of "Restart to update"');
    await operator.library(START);
}

/** Closes CSEntry Web and opens it again. */
async function closeAndOpen(operator, server) {
    await operator.page.goto('about:blank');
    await operator.page.waitFor(`location.href === 'about:blank'`, { what: 'CSEntry Web to be closed' });
    await operator.page.goto(server.url);
}

/** From now on a tab counts how often it loads CSEntry Web; the function that is returned says it. */
async function countLoads(operator) {
    await operator.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        if( self === top && location.protocol === 'http:' )
            sessionStorage.setItem('loads', Number(sessionStorage.getItem('loads')) + 1);
    ` });

    return () => operator.evaluate(`Number(sessionStorage.getItem('loads'))`);
}

/**
 * Closes the browser of a part, and waits until it has given its files back: on Windows, a folder keeps its name as long
 * as somebody has a file of it open. (A browser that is started before that ends at once.)
 */
async function closeBrowser(operator) {
    const profile = suite.profileOf(operator.page.partName);

    await suite.quitBrowser(operator.page);

    for( const start = Date.now(); ; await sleep(200) ) {
        try {
            fs.renameSync(profile, `${profile}-closed`);
            fs.renameSync(`${profile}-closed`, profile);

            return;
        }

        catch( error ) {
            if( Date.now() - start > 60000 )
                throw error;
        }
    }
}

/**
 * A plain web server for a web folder, as nginx and others are: it knows nothing of CSEntry Web, and the list of
 * the files is one that was written into the folder ("npm run build:pwa").
 * @param {object} options cacheControl: what it says how long a file is good for (null: nothing);
 *        isSame: when it takes a file for the one that the browser has: (its time, that of the browser's) => …
 */
function plainServer(web, { cacheControl = 'no-cache', isSame = (now, before) => now === before } = { }) {
    const TYPES = { html: 'text/html', js: 'text/javascript', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json' };

    return (request, response) => {
        const { pathname } = new URL(request.url, 'http://localhost');
        const file = path.join(web, decodeURIComponent(pathname.endsWith('/') ? `${pathname}index.html` : pathname));
        const stats = fs.statSync(file, { throwIfNoEntry: false });

        if( !stats?.isFile() ) {
            response.writeHead(404, { 'Content-Type': 'text/html' });
            response.end('<html><body><h1>404 Not Found</h1></body></html>');
            return;
        }

        const modified = Math.floor(stats.mtimeMs / 1000) * 1000;
        const since = Date.parse(request.headers['if-modified-since'] ?? '');

        const headers = {
            'Content-Type': TYPES[path.extname(file).substring(1)] ?? 'application/octet-stream',
            'Last-Modified': new Date(modified).toUTCString(),
            ...( cacheControl !== null ? { 'Cache-Control': cacheControl } : { } )
        };

        if( isSame(modified, since) ) {
            response.writeHead(304, headers);
            response.end();
            return;
        }

        response.writeHead(200, { ...headers, 'Content-Length': stats.size });
        fs.createReadStream(file).pipe(response);
    };
}

const writeList = async web => fs.writeFileSync(path.join(web, 'sw-files.js'), toWorkerScript(await listOfflineFiles(web)));

/** Sets the times of all files of a web folder, in days before today. */
function setAge(web, days) {
    for( const name of fs.readdirSync(web, { recursive: true }) ) {
        const file = path.join(web, name);

        if( fs.statSync(file).isFile() )
            fs.utimesSync(file, new Date(), new Date(Date.now() - days * 24 * 3600 * 1000));
    }
}

/** Requests that a part does not answer: they come when they are awaited, and end when the part says so. */
class Hanging {
    constructor(server, isOne) {
        this.server = server;
        this.responses = [];

        server.answerInstead = (request, response) => {
            if( !isOne(request.url) )
                return false;

            this.responses.push({ url: request.url, response });

            return true;
        };
    }

    has(url) {
        return this.responses.some(one => ( url instanceof RegExp ? url.test(one.url) : url === one.url ) && !one.response.destroyed);
    }

    /** @param {string|RegExp} url */
    async waitFor(url) {
        for( const start = Date.now(); !this.has(url); await sleep(50) ) {
            if( Date.now() - start > 30000 )
                throw new Error(`Nobody asked for ${url}.`);
        }
    }

    /** From now on the server answers; what hangs is broken off, or answered. */
    end(answer = response => response.destroy()) {
        this.server.answerInstead = null;
        this.responses.splice(0).forEach(({ response }) => answer(response));
    }
}

/** A sound: a tone of some seconds. */
function wav(seconds) {
    const count = 8000 * seconds;
    const file = Buffer.alloc(44 + count * 2);

    file.write('RIFF', 0);
    file.writeUInt32LE(36 + count * 2, 4);
    file.write('WAVEfmt ', 8);
    file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20);
    file.writeUInt16LE(1, 22);
    file.writeUInt32LE(8000, 24);
    file.writeUInt32LE(16000, 28);
    file.writeUInt16LE(2, 32);
    file.writeUInt16LE(16, 34);
    file.write('data', 36);
    file.writeUInt32LE(count * 2, 40);

    for( let index = 0; index < count; ++index )
        file.writeInt16LE(Math.round(8000 * Math.sin(index / 8000 * 440 * 2 * Math.PI)), 44 + index * 2);

    return file;
}


// --------------------------------------------------------------------------------------------------
// the parts (the longest ones first: the others run meanwhile)
// --------------------------------------------------------------------------------------------------

const parts = {
    async again() {
        const web = await suite.copyWeb('again');

        // (a page that waits for long until its former self has given the files back is loaded once more, which would count here)
        change(web, 'engine/files-lock.js', text => text.replace(/^const PATIENCE = .*;$/m, 'const PATIENCE = 3600 * 1000;'));

        let server = await suite.serve({ web });
        const { port } = server;
        const operator = await suite.operator('again');
        const { page } = operator;

        const versionOfPage = letter => `\nglobalThis.versionOfPage = '${letter}';\n`;

        /** Goes to another page and comes back in the same tab after a time: the first module, another one and the engine are of one version. */
        const leaveAndComeBack = async (milliseconds, open = () => page.goto(server.url)) => {
            const failure = `document.getElementById('cannotStart')`;

            await page.goto('about:blank');
            await sleep(milliseconds);
            await open();
            await page.waitFor(`${failure} || document.querySelector('csentry-mfc-view')?.phase === 'library'`, { timeout: START, what: 'CSEntry Web' });
            assert.equal(await operator.evaluate(`${failure}?.innerText ?? null`), null, `what the page says after ${milliseconds} ms on another one`);

            const versions = `${await operator.evaluate(`globalThis.versionOfPage ?? 'A'`)}${await versionOf(operator)}`;

            assert.match(versions, /^(.)\1\1$/, `of which versions the files of the page are: ${versions}`);
        };

        await keepFirst(operator, server);

        // --- the next version: its first module says as well of which version it is, and its worker gives the end of the
        // page, which names that module, only after the server has answered for something else
        makeVersion(web, 'B');
        change(web, FIRST_MODULE, text => `${text}${versionOfPage('B')}`);
        change(web, 'sw.js', text => text.replace('event.respondWith(answerWithKeptFile(request, url));', `event.respondWith(answerWithKeptFile(request, url).then(async response => {
                const [start, end] = ( await response.text() ).split(/(?=<script type="module")/).map(part => new TextEncoder().encode(part));

                return new Response(new ReadableStream({
                    async start(page) {
                        page.enqueue(start);
                        await fetch('/wait').catch(() => { });
                        page.enqueue(end);
                        page.close();
                    }
                }), { headers: response.headers });
            }));`));
        await findsUpdate(operator);

        // --- without a network: mostly the version before goes on; but as long as no page of CSEntry Web is open, the
        // browser can give the version that waits its turn, and then all of the page is of that one
        await server.stop();

        for( const milliseconds of [300, 700, 1100] )
            await leaveAndComeBack(milliseconds);

        server = await suite.serve({ web, port });
        await operator.loadAgain();
        await operator.library(START);

        if( ( await operator.workers() ).waiting !== null )
            await restartToUpdate(operator);

        // --- the browser can stop a worker while a page is on its way, and gets the next file from the server, which can have
        // another version: the page sees that its files come from two places, and is loaded once more
        const loads = await countLoads(operator);

        const openPastWorker = async () => {
            const end = new Hanging(server, url => url === '/wait');

            await page.goto(server.url);
            await end.waitFor('/wait');
            await page.send('Network.setBypassServiceWorker', { bypass: true });
            end.end();

            const module = new Hanging(server, url => url === `/${FIRST_MODULE}`);

            await module.waitFor(`/${FIRST_MODULE}`);
            await page.send('Network.setBypassServiceWorker', { bypass: false });
            module.end(response => {
                response.writeHead(200, { 'Content-Type': 'text/javascript' });
                response.end(`${fs.readFileSync(path.join(web, FIRST_MODULE), 'utf8')}${versionOfPage('C')}`);
            });
        };

        for( const count of [2, 4] ) {
            await leaveAndComeBack(0, openPastWorker);
            assert.equal(await loads(), count, 'how often the page was loaded: once more by itself, the second time as well as the first');
        }

        operator.assertNothingElse(NO_SERVER);
    },

    async busy() {
        await Promise.all([true, false].map(async hasList => {
            const name = hasList ? 'busy' : 'busy without a list';
            const server = await suite.serve({ web: await suite.copyWeb(name) });
            const operator = await suite.operator(name);

            if( hasList )
                await keepFirst(operator, server);

            else {
                server.answerInstead = (request, response) => {
                    if( !request.url.startsWith('/sw-files.js') )
                        return false;

                    response.writeHead(404).end();

                    return true;
                };

                await open(operator, server.url);
                await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().problem === 'no-list')`, { what: 'the page to know that nothing is kept' });
            }

            await operator.install();
            await operator.start();
            await operator.beginCase(1);
            await operator.questionText();

            // the page is asked for again, and the engine works for a long time before anybody can answer
            const text = await operator.evaluate(`(async () => {
                const frame = ${QUESTION_TEXT};
                const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));

                frame.contentWindow.location.replace(frame.contentWindow.location.href.replace(/#.*/, '') + '?again');
                await new Promise(resolve => setTimeout(resolve, 0));

                for( const end = Date.now() + 12000; Date.now() < end; );

                await loaded;

                return frame.contentDocument.body.innerText.trim();
            })()`);

            assert.equal(text, 'Any text. The case is saved when it is accepted.', name);
            operator.assertNothingElse(...( hasList ? [] : [/404/, /^\[warning\] \[CSEntry Web\] /] ));
        }));
    },

    async looking(say) {
        const web = await suite.copyWeb('looking');
        const server = await suite.serve({ web });
        const operator = await suite.operator('looking');

        await keepFirst(operator, server);
        await operator.prepareKeep();

        // --- nothing answers any more (the edge of a mobile network); each start has the browser look for a new version
        const nothing = new Hanging(server, () => true);

        for( const [how, open] of [['loaded again', () => operator.loadAgain()], ['loaded again', () => operator.loadAgain()], ['closed and opened', () => closeAndOpen(operator, server)]] ) {
            const started = Date.now();

            await open();
            await startScreen(operator, `the start screen (${how})`);
            say(`${how} while nothing answers: the start screen after ${Date.now() - started} ms`);

            // (the look can have begun when there were answers still: then it waits for the second of its files)
            await nothing.waitFor(/^\/sw(-files)?\.js$/);
        }

        assert.deepEqual(numbersOf(await operator.start()), [1]);
        assert.deepEqual(numbersOf(await operator.enterCase(2, 'without an answer')), [1, 2]);
        nothing.end();

        // --- a new version is there, and one of its files is on its way for long
        await operator.loadAgain();
        await operator.library(START);
        makeVersion(web, 'B');

        const file = new Hanging(server, url => url === '/engine/zip.js');

        // (what finds it goes when the page is loaded again; the first look can be one that the browser had begun before)
        operator.evaluate(`${PWA}.then(async pwa => { while( !( await pwa.checkForUpdate() ) ); })`).catch(() => { });
        await file.waitFor('/engine/zip.js');

        const started = Date.now();

        await operator.loadAgain();
        await startScreen(operator, 'the start screen while a new version is downloaded');
        say(`loaded again while a new version is downloaded: the start screen after ${Date.now() - started} ms`);
        assert.equal(await versionOf(operator), 'AA');

        // the file arrives: the version waits, and is used when the operator says so
        file.end(response => {
            response.writeHead(200, { 'Content-Type': 'text/javascript' });
            response.end(fs.readFileSync(path.join(web, 'engine', 'zip.js')));
        });

        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'update-waiting')`, { what: 'the new version' });
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(numbersOf(await operator.start()), [1, 2]);
        operator.assertNothingElse(NO_SERVER);
    },

    async asking(say) {
        const web = await suite.copyWeb('asking');
        const server = await suite.serve({ web });
        const operator = await suite.operator('asking');

        await keepFirst(operator, server);
        await operator.prepareKeep();
        makeVersion(web, 'B');
        await findsUpdate(operator);

        // --- the network gets bad: the start screen waits for the list of the server's applications
        const services = new Hanging(server, url => url.startsWith('/api/'));

        await operator.loadAgain();
        await operator.settle(current => current.phase === 'library' && /A new version of CSEntry Web is ready.*Asking the server/.test(current.library),
                              'the start screen, which asks the server', START);
        await services.waitFor('/api/applications');

        const clicked = Date.now();

        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));
        say(`"Restart to update" while the server does not answer: loaded again after ${Date.now() - clicked} ms`);
        await startScreen(operator, 'the start screen of the new version');
        assert.equal(await versionOf(operator), 'BB');

        // --- the operator works, and what the server owes comes to an end meanwhile: the case goes on
        await operator.start();
        await operator.beginCase(2);
        await operator.page.type('in the middle ');
        await operator.evaluate('window.loadedBefore = true');
        services.end(response => {
            if( !response.destroyed )
                response.writeHead(503).end();
        });
        await sleep(1500);

        assert.equal(await operator.evaluate('window.loadedBefore'), true, 'the page was not loaded again');
        assert.equal(operator.askedToStay, 0, 'nobody wanted to leave the page');

        await operator.page.type('of a case');
        await operator.page.press('Enter');
        await operator.atField('KEEP_ID');
        await operator.page.press('Escape');

        assert.deepEqual(numbersOf(await operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases')), [1, 2]);
        operator.assertNothingElse(NO_SERVER, /503/);
    },

    async found() {
        const web = await suite.copyWeb('found');
        const server = await suite.serve({ web });
        const operator = await suite.operator('found');

        await keepFirst(operator, server);
        await operator.prepareKeep();
        makeVersion(web, 'B');

        // --- the operator only opens CSEntry Web
        await closeAndOpen(operator, server);
        await operator.page.waitFor(`${ROOT}?.querySelector('.cs-library .pwa-notice')`, { timeout: 60000, what: 'the new version to be offered' });
        assert.deepEqual(await operator.notices(), [NEW_VERSION]);
        assert.equal(await versionOf(operator), 'AA');

        // --- a case is only in the memory of this page: the page that would come next does not have it
        await operator.library(START);
        await operator.start();
        await operator.evaluate(`(() => {
            const { put } = IDBObjectStore.prototype;

            IDBObjectStore.prototype.put = () => { throw new DOMException('Encountered full disk.', 'QuotaExceededError'); };
            window.storeAgain = () => { IDBObjectStore.prototype.put = put; };
        })()`);
        await operator.enterCase(2, 'not stored');
        await operator.leave();
        await operator.evaluate('window.loadedBefore = true');
        await operator.press('.cs-library .pwa-notice', 'Restart to update');
        await operator.page.waitFor(`/did not start/.test(${ROOT}?.querySelector('.cs-library .pwa-notice')?.innerText)`, { what: 'the page to say that it was not updated' });
        assert.deepEqual(await operator.notices(), ['A new version of CSEntry Web is ready. The update did not start. Encountered full disk. Restart to update']);
        assert.equal(await operator.evaluate('window.loadedBefore'), true, 'the page was not loaded again');

        // --- there is room again, and storing the case takes a while: whatever the operator began now would be lost
        await operator.evaluate('window.storeAgain()');
        await operator.holdStorage();

        await operator.isLoadedAgain(async () => {
            await operator.press('.cs-library .pwa-notice', 'Restart to update');
            await operator.page.waitFor(`/It is being started/.test(${ROOT}.querySelector('.cs-library .pwa-notice').innerText)`, { what: 'the page to say that it starts the new version' });
            assert.deepEqual(await operator.usable(), []);
            assert.equal(await operator.evaluate(`${ROOT}.querySelectorAll('.cs-library .pwa-notice button:enabled').length`), 0, 'whether it can be started a second time');
            await operator.releaseStorage();
        });

        await operator.library(START);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(numbersOf(await operator.start()), [1, 2]);
        operator.assertNothingElse(/^\[error\] \[(engine|CSEntry Web)\] the browser did not store the files: /i);
    },

    async versions() {
        const web = await suite.copyWeb('versions');
        const server = await suite.serve({ web });
        const operator = await suite.operator('versions');

        await keepFirst(operator, server);

        const versionA = await cacheOf(web);

        for( const letter of ['B', 'C', 'D'] ) {
            makeVersion(web, letter);
            await findsUpdate(operator, `version ${letter}`);
            assert.deepEqual(await versionsKept(operator), [versionA, await cacheOf(web)].sort(), `what is kept when ${letter} waits`);
        }

        const versionD = await cacheOf(web);

        // --- E is being downloaded when the operator has D take over
        makeVersion(web, 'E');

        const count = server.arrived.length;
        const file = new Hanging(server, url => url === '/engine/zip.js');

        operator.evaluate(`${PWA}.then(pwa => pwa.checkForUpdate())`).catch(() => { });
        await file.waitFor('/engine/zip.js');
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'DD');

        file.end(response => {
            response.writeHead(200, { 'Content-Type': 'text/javascript' });
            response.end(fs.readFileSync(path.join(web, 'engine', 'zip.js')));
        });

        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'update-waiting')`, { timeout: 60000, what: 'version E' });
        assert.deepEqual(await versionsKept(operator), [versionD, await cacheOf(web)].sort());

        // (D took nothing away from it: the browser would have downloaded all of it again, and nobody would see that on the screen)
        assert.equal(server.arrived.slice(count).filter(line => line === 'GET /CSPro.wasm').length, 1, 'how often the server was asked for the engine of version E');

        // --- it has all its files: it starts without a network
        await server.stop();
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'EE');
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);
        operator.assertNothingElse(NO_SERVER);
    },

    async newer() {
        const web = await suite.copyWeb('newer');
        const server = await suite.serve({ web });
        const operator = await suite.operator('newer');

        await keepFirst(operator, server);
        await operator.prepareKeep();
        makeVersion(web, 'B');
        await findsUpdate(operator);
        makeVersion(web, 'C');

        // --- no page of version A is left, so B takes over by itself, while the modules of this page arrive
        const module = new Hanging(server, url => url === `/${FIRST_MODULE}`);

        await operator.loadAgain({ hard: true });
        await module.waitFor(`/${FIRST_MODULE}`);
        assert.equal(await operator.evaluate('document.body.innerText.trim()'), 'CSEntry Web is being loaded. If this takes longer than a minute, load the page again.');

        await operator.page.waitFor(`navigator.serviceWorker.getRegistration().then(registration => registration.active?.state === 'activated' && !registration.waiting)`,
                                    { what: 'version B to take over' });

        module.end(response => {
            response.writeHead(200, { 'Content-Type': 'text/javascript' });
            response.end(fs.readFileSync(path.join(web, FIRST_MODULE)));
        });

        await operator.library(START);
        assert.equal(await operator.evaluate(`document.getElementById('loading').checkVisibility()`), false, 'the page does not say any more that it is being loaded');
        assert.equal(await versionOf(operator), 'CC');

        // --- that version is kept as well, and used from the next start on
        // (the offer comes at the top of the start page and moves what is below it: nothing is pressed before that)
        await operator.page.waitFor(`${ROOT}.querySelector('.cs-library .pwa-notice')`, { timeout: 60000, what: 'version C to be offered' });
        assert.deepEqual(numbersOf(await operator.start()), [1]);
        await operator.leave();
        await server.stop();
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'CC');
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);
        operator.assertNothingElse(NO_SERVER);
    },

    async mixed() {
        const web = await suite.copyWeb('mixed');
        let server = await suite.serve({ web });
        const { port } = server;
        const operator = await suite.operator('mixed');
        const message = () => operator.evaluate(`document.getElementById('cannotStart')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
        const button = `document.querySelector('#cannotStart button')`;

        await keepFirst(operator, server);
        await operator.prepareKeep();

        // --- one of the two modules is of the next version (this server gives at once what is there)
        makeVersion(web, 'B', ['engine/zip.js']);
        await findsUpdate(operator);
        await server.stop();

        const loads = await countLoads(operator);

        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));

        await operator.page.waitFor(`document.getElementById('cannotStart')`, { what: 'the page to say that it cannot start' });
        assert.equal(await message(), `${CANNOT_START} Load CSEntry Web from the server again`);
        assert.equal(await loads(), 2, 'how often the page was loaded: once more by itself, because that can help');

        // the button gives up nothing as long as the server does not answer
        await operator.page.clickElement(button);
        await operator.page.waitFor(`/The server does not answer/.test(${button}.textContent)`, { what: 'the answer to the button' });
        assert.equal(await message(), `${CANNOT_START} The server does not answer. Try again`);
        assert.equal(( await versionsKept(operator) ).length, 1);

        // --- the server has all of the version: the button gets it, and it is kept
        makeVersion(web, 'B', ['engine/app-library.js', 'CSPro.js']);
        server = await suite.serve({ web, port });

        await operator.isLoadedAgain(() => operator.page.clickElement(button));
        await operator.library(START);
        assert.equal(await versionOf(operator), 'BB');
        assert.equal(await loads(), 3, 'how often the page was loaded');

        // (it is kept at once, or offered as a new version: the offer moves what is below it, so nothing is pressed before that)
        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState()).then(({ status }) => status === 'ready' || ( status === 'update-waiting' && ${ROOT}.querySelector('.cs-library .pwa-notice') !== null ))`,
                                    { timeout: 60000, what: 'the version to be kept' });
        assert.deepEqual(numbersOf(await operator.start()), [1]);
        await operator.leave();

        if( ( await operator.kept() ).status === 'update-waiting' )
            await restartToUpdate(operator);

        await server.stop();
        await operator.loadAgain();
        await operator.library(START);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);

        operator.page.errors.splice(0).forEach(error => assert.match(error, /does not provide an export named 'readZip'/));
        operator.assertNothingElse(NO_SERVER);
    },

    async builds() {
        const web = await suite.copyWeb('builds');
        const script = path.join(web, 'CSPro.js');

        nameFiles(web);

        let server = await suite.serve({ web });
        const { port } = server;
        const operator = await suite.operator('builds');

        await keepFirst(operator, server);
        await operator.prepareKeep();

        // --- git brings the modules of the page and the script of a newer engine. The program of that engine, which git does
        // not keep, still is the one of before, and does not get from the script what it asks for
        makeVersion(web, 'B');
        nameFiles(web);

        const fitting = fs.readFileSync(script);

        nameFiles(web, { 'CSPro.wasm': Buffer.from('the program of the newer engine') });

        assert.equal(await operator.lookForUpdate(), NOT_ALL_DOWNLOADED);
        assert.deepEqual(await operator.notices(), []);

        // --- CSEntry Web is closed and opened again: with its version, whether the server answers or not
        for( const answers of [true, false] ) {
            if( !answers )
                await server.stop();

            await closeAndOpen(operator, server);
            await startScreen(operator);
            assert.equal(await versionOf(operator), 'AA');
            assert.deepEqual(numbersOf(await operator.start()), [1]);
            await operator.leave();
        }

        // --- another device, on which CSEntry Web is opened for the first time
        server = await suite.serve({ web, port });

        const other = await suite.operator('builds-other');

        await other.page.goto(server.url);
        await other.waitFor(current => current?.phase === 'failed', 'the page to say that it cannot start', START);
        assert.match(( await other.state() ).library, new RegExp(`${DIFFERENT_VERSIONS.source} \\(CSPro\\.wasm is of another build of the engine than CSPro\\.js on this server\\.\\)`));

        // --- the server gets files that belong together: "Try again" is enough there, and the first device finds a new version
        fs.writeFileSync(script, fitting);

        await other.isLoadedAgain(() => other.press('.cs-library', 'Try again'));
        await other.library(START);
        assert.equal(await versionOf(other), 'BB');

        await findsUpdate(operator);
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(numbersOf(await operator.start()), [1]);

        operator.assertNothingElse(NO_SERVER);
        other.assertNothingElse(/do not work together/, /503/);
    },

    async own() {
        const web = await suite.copyWeb('own');
        const program = path.join(web, 'CSPro.wasm');

        nameFiles(web);
        await writeList(web);

        // (a browser takes a file for good for a tenth of its age then: here a month)
        setAge(web, 365);

        // The browser cannot install the service worker from this server. And of two of the files it has kept nothing itself: it
        // throws away what it has not used for a while, or when there is much of it.
        const giveFile = plainServer(web, { cacheControl: null });

        const server = await suite.serve({ handle: (request, response) => {
            if( request.url === '/CSPro.wasm' || request.url === '/engine/zip.js' )
                response.setHeader('Cache-Control', 'no-store');

            if( request.url === '/sw.js' )
                response.writeHead(200, { 'Content-Type': 'text/plain' }).end('a kind of file that this server does not know');

            else
                giveFile(request, response);
        } });

        const operator = await suite.operator('own');

        await operator.page.goto(server.url);
        await startScreen(operator);
        assert.equal(await versionOf(operator), 'AA');

        // --- another build of the engine. (Its program would start with the script of the one before; what follows it here is a
        // part that a browser passes over.)
        await operator.page.goto('about:blank');
        makeVersion(web, 'B', ['CSPro.js']);
        fs.appendFileSync(program, Buffer.from([0, 2, 1, 0x42]));
        nameFiles(web);
        setAge(web, 100);

        await operator.page.goto(server.url);
        await operator.waitFor(current => current?.phase === 'failed', 'the page to say that it cannot start', START);
        assert.match(( await operator.state() ).library, new RegExp(`${DIFFERENT_VERSIONS.source} \\(CSPro\\.wasm is not the file that CSPro\\.js names\\)`));

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), START);
        await startScreen(operator);
        assert.equal(await versionOf(operator), 'AB');

        // --- other modules of the page
        await operator.page.goto('about:blank');
        makeVersion(web, 'C', ['engine/zip.js', 'engine/app-library.js']);
        setAge(web, 50);

        await operator.page.goto(server.url);
        await operator.page.waitFor(`document.getElementById('cannotStart')`, { what: 'the page to say that it cannot start' });
        await operator.isLoadedAgain(() => operator.page.clickElement(`document.querySelector('#cannotStart button')`), START);
        await startScreen(operator);
        assert.equal(await versionOf(operator), 'CB');

        operator.page.errors.splice(0).forEach(error => assert.match(error, /does not provide an export named 'readZip'/));
        operator.assertNothingElse(/404/, /do not work together/, /unsupported MIME type|^\[warning\] \[CSEntry Web\] /);
    },

    async repaired() {
        const web = await suite.copyWeb('repaired');
        const server = await suite.serve({ web });
        const operator = await suite.operator('repaired');
        const button = `document.querySelector('#cannotStart button')`;
        const cannotStart = () => operator.page.waitFor(button, { timeout: START, what: 'the page to say that it cannot start' });

        await keepFirst(operator, server);
        await operator.prepareKeep();

        const versionA = await cacheOf(web);

        // --- the server has files that do not belong together, and the page is loaded with shift + reload: it comes from there
        makeVersion(web, 'B', ['engine/zip.js']);
        await operator.loadAgain({ hard: true });
        await cannotStart();
        await operator.isLoadedAgain(() => operator.page.clickElement(button), START);
        await operator.library(START);
        assert.equal(await versionOf(operator), 'AA', 'the version that is kept has started');
        assert.equal(( await versionsKept(operator) ).includes(versionA), true);

        // --- the browser finds that version, and the operator has it take over
        await findsUpdate(operator);
        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));
        await cannotStart();

        // --- the server gets the right files. The browser has downloaded them when the operator has loaded the page once more, and
        // the page still is the one that cannot start
        makeVersion(web, 'B', ['engine/app-library.js', 'CSPro.js']);
        await operator.loadAgain();
        await operator.page.waitFor(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.state === 'installed')`, { timeout: START, what: 'the repaired version' });
        await cannotStart();

        // (nothing of it has to be downloaded again, so it is there without the server at once)
        await server.stop();
        await operator.isLoadedAgain(() => operator.page.clickElement(button), START);
        await operator.library(START);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);
        assert.deepEqual(numbersOf(await operator.start()), [1]);

        operator.page.errors.splice(0).forEach(error => assert.match(error, /does not provide an export named 'readZip'/));
        operator.assertNothingElse(NO_SERVER);
    },

    async first() {
        const web = await suite.copyWeb('first');
        const server = await suite.serve({ web });
        const operator = await suite.operator('first');

        // (the page gets the file, and the service worker does not: that one asks whether it still is the one that the page has got)
        server.answerInstead = (request, response) => {
            if( request.url !== '/CSPro.wasm' || !request.headers['if-none-match'] )
                return false;

            response.destroy();

            return true;
        };

        await open(operator, server.url);
        await operator.waitFor(current => current.library.includes('CSEntry Web needs its server to start: the download did not finish, and will be tried again.'),
                               'the start page to say that CSEntry Web is not kept', 60000);

        // --- CSEntry Web is closed, and the server gets a newer version
        await operator.page.goto('about:blank');
        makeVersion(web, 'B');
        server.answerInstead = null;
        await open(operator, server.url);
        await operator.waitFor(current => current.library.includes(NEW_VERSION), 'the new version to be offered', 60000);
        assert.match(await operator.offlineLine(), /^CSEntry Web starts without a network on this device\./);
        assert.equal(await versionOf(operator), 'BB', 'this page came from the server');

        await server.stop();
        await closeAndOpen(operator, server);
        await startScreen(operator, 'the start screen without a network');
        assert.equal(await versionOf(operator), 'BB');
        operator.assertNothingElse(NO_SERVER);
    },

    async back() {
        const web = await suite.copyWeb('back');

        makeVersion(web, 'A');

        const server = await suite.serve({ web });
        const operator = await suite.operator('back');

        await keepFirst(operator, server);

        // --- a version is offered, and then the server has the one before it again
        makeVersion(web, 'B');
        await findsUpdate(operator);
        assert.deepEqual(await operator.notices(), [NEW_VERSION]);

        makeVersion(web, 'A');
        assert.equal(await operator.lookForUpdate(), false);
        assert.deepEqual(await operator.notices(), []);

        await operator.loadAgain();
        await operator.library(START);
        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().status !== 'unknown')`, { what: 'the page to know what is kept' });
        assert.equal(( await operator.kept() ).status, 'ready');
        assert.deepEqual(await operator.notices(), []);
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);

        // --- C waits. The operator has it take over at the moment in which the browser gives it up, because D has all its files,
        // and before D waits
        makeVersion(web, 'C');
        await findsUpdate(operator, 'version C');
        makeVersion(web, 'D');

        await operator.isLoadedAgain(() => operator.evaluate(`navigator.serviceWorker.getRegistration().then(registration => {
            const { waiting } = registration;

            waiting.addEventListener('statechange', () => {
                if( waiting.state === 'redundant' )
                    ${ROOT}.querySelector('.cs-library .pwa-notice button').click();
            });

            registration.update();
        })`));

        await operator.library(START);
        assert.equal(await versionOf(operator), 'DD');
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);
        operator.assertNothingElse(NO_SERVER);
    },

    async twice() {
        const web = await suite.copyWeb('twice');

        // (this worker does not give up waiting for a page that never comes, so that nothing here depends on the speed of the computer)
        setInWorker(web, 'OPENING_PATIENCE', 3600 * 1000);

        const server = await suite.serve({ web });
        const operator = await suite.operator('twice');

        await keepFirst(operator, server);
        makeVersion(web, 'B');
        await findsUpdate(operator);

        await operator.isLoadedAgain(async () => {
            await operator.page.reload();
            await sleep(50);

            // (while one page gives way to the next, the browser takes no orders)
            for( const start = Date.now(); Date.now() - start < 10000 && await operator.page.reload().then(() => false, () => true); )
                await sleep(10);
        });

        await operator.library(START);
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'BB');
        operator.assertNothingElse();
    },

    async broken() {
        const web = await suite.copyWeb('broken');
        const server = await suite.serve({ web });
        const operator = await suite.operator('broken');
        const engine = fs.readFileSync(path.join(web, 'CSPro.js'));

        await keepFirst(operator, server);
        await operator.prepareKeep();

        // --- version B has an engine that does not start
        fs.writeFileSync(path.join(web, 'CSPro.js'), `export default () => Promise.reject(new Error('this engine does not start'));\n`);
        await findsUpdate(operator);
        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));

        const failed = () => operator.waitFor(current => current.phase === 'failed', 'the page to say that it could not start');

        assert.match(( await failed() ).library, /CSEntry Web could not start\. .*this engine does not start.*Try again/);

        // --- the server is put right: "Try again" gets that version
        fs.writeFileSync(path.join(web, 'CSPro.js'), engine);
        makeVersion(web, 'C');
        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        await operator.library(START);
        assert.equal(await versionOf(operator), 'CC');
        assert.deepEqual(numbersOf(await operator.start()), [1]);
        await operator.leave();
        await operator.keepsAll();

        // --- the browser does not open its storage: that is not the fault of what is kept of CSEntry Web, which stays
        const { identifier } = await operator.page.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `indexedDB.open = () => { throw new DOMException('This storage does not open.', 'UnknownError'); };`
        });

        await operator.loadAgain();
        assert.match(( await failed() ).library, /CSEntry Web could not start\. .*This storage does not open\..*Try again/);
        await operator.page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

        const count = server.arrived.length;

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        await operator.library(START);
        assert.ok(!server.arrived.slice(count).includes('GET /CSPro.wasm'), 'the engine is the one that is kept');

        // --- something is wrong with a file that is kept, and the server has no newer version
        await operator.evaluate(`caches.open(${JSON.stringify(await cacheOf(web))}).then(cache => cache.put('/CSPro.wasm', new Response('not an engine', { headers: { 'Content-Type': 'application/wasm' } })))`);
        await operator.loadAgain();
        await failed();

        // without the server nothing is given up
        server.answerInstead = (request, response) => {
            response.destroy();
            return true;
        };

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        await failed();
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);

        // with the server the files come again
        server.answerInstead = null;
        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        await operator.library(START);
        assert.equal(await versionOf(operator), 'CC');
        await operator.keepsAll();
        await server.stop();
        await operator.loadAgain();
        await operator.library(START);
        assert.deepEqual(numbersOf(await operator.start()), [1]);

        operator.assertNothingElse(NO_SERVER, /^\[error\] \[CSEntry Web\] /, /^\[(warning|error)\] (wasm streaming compile failed|falling back to ArrayBuffer|failed to asynchronously prepare wasm|Aborted\()/);
    },

    async windows() {
        const web = await suite.copyWeb('windows');
        const server = await suite.serve({ web });
        const first = await suite.operator('windows');

        await keepFirst(first, server);
        await first.prepareKeep();

        const second = new Operator(await first.page.openTab());

        await second.page.goto(server.url);
        await second.waitFor(current => current.phase === 'waiting', 'the second window to wait');

        /** The window that runs and the one that waits, once it stays like that. */
        const settled = async () => {
            let before = '';

            for( const start = Date.now(); Date.now() - start < 60000; await sleep(1500) ) {
                const phases = await Promise.all([first, second].map(operator => operator.state().then(state => state.busy ? 'busy' : state.phase, () => null)));

                if( phases.join() === before && phases.includes('library') && phases.includes('waiting') )
                    return ( phases[0] === 'library' ) ? { running: first, waiting: second } : { running: second, waiting: first };

                before = phases.join();
            }

            throw new Error(`The two windows do not come to rest: ${before}`);
        };

        // (the window that is loaded again gives up the files for a moment, so the other one can be the next to run)
        await first.loadAgain();

        let { running, waiting } = await settled();

        // --- the window that runs is updated: whichever starts has the modules and the engine of the new version
        makeVersion(web, 'B');
        await findsUpdate(running);
        await running.isLoadedAgain(() => running.press('.cs-library .pwa-notice', 'Restart to update'));

        ( { running, waiting } = await settled() );
        assert.equal(await versionOf(running), 'BB');
        await running.start();
        await running.enterCase(2, 'in the new version');

        await waiting.evaluate('window.loadedBefore = true');
        await running.page.evaluate(`setTimeout(() => window.close(), 0)`).catch(() => { });
        await Promise.race([running.page.send('Page.close').catch(() => { }), sleep(2000)]);
        await waiting.library();
        assert.equal(await versionOf(waiting), 'BB');
        assert.deepEqual(numbersOf(await waiting.start()), [1, 2]);
        waiting.assertNothingElse();
    },

    async late() {
        const web = await suite.copyWeb('late');
        const server = await suite.serve({ web });
        const operator = await suite.operator('late');

        // a page comes from the server when it is not kept yet (here one of the files is still missing) …
        server.answerInstead = (request, response) => {
            if( request.url !== '/icons/icon-512.png' )
                return false;

            response.writeHead(503).end();

            return true;
        };

        await open(operator, server.url);
        await operator.prepareKeep();
        await operator.loadAgain();
        await operator.library(START);
        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'online-only')`, { what: 'the page to know what is kept' });
        await goesOnWithItsEngine(2);

        // … and when it is kept, and loaded with shift + reload
        server.answerInstead = null;
        await operator.loadAgain();
        await operator.library(START);
        await operator.keepsAll();
        await operator.loadAgain({ hard: true });
        await operator.library(START);
        await goesOnWithItsEngine(3);

        operator.assertNothingElse(/503/, /^\[error\] \[engine\] The engine stopped because of an unexpected error: /, /^\[error\] \[CSEntry Web\] the engine ended: /);

        /** The server gets a newer version, the engine of the page fails, and the page starts another one. */
        async function goesOnWithItsEngine(number) {
            const files = ['CSPro.js', 'CSPro.wasm', 'CSPro.data'].map(name => path.join(web, name));
            const contents = files.map(file => fs.readFileSync(file));

            // (The browser may look for a newer version at any moment. It is not to find this one, which is gone again soon.)
            const { answerInstead } = server;

            server.answerInstead = (request, response) => {
                if( !/^\/sw(-files)?\.js/.test(request.url) )
                    return answerInstead?.(request, response);

                response.writeHead(503).end();

                return true;
            };

            // (the engine of the newer version is nothing for the modules of this page)
            files.forEach(file => fs.writeFileSync(file, 'of another version'));

            const count = server.arrived.length;

            await operator.evaluate(`(() => {
                const { session } = document.querySelector('csentry-mfc-view');

                session._guarded(() => session.engine.failForTests('trap')).catch(() => { });
            })()`);

            await operator.settle(current => current.phase === 'library' && /could not recover from/.test(current.library), 'the start screen, with a new engine', START);
            assert.deepEqual(server.arrived.slice(count).filter(line => /CSPro.*network/.test(line)), [], 'what the page asked of the server for the new engine');
            assert.equal(await versionOf(operator), 'AA');
            await operator.start();

            const cases = numbersOf(await operator.enterCase(number, 'with the new engine'));

            assert.deepEqual(cases, Array.from({ length: number }, (_, index) => index + 1));
            await operator.leave();
            files.forEach((file, index) => fs.writeFileSync(file, contents[index]));
            server.answerInstead = answerInstead;
        }
    },

    async slow() {
        const web = await suite.copyWeb('slow');

        // (the worker of this part loses its patience sooner)
        setInWorker(web, 'DOWNLOAD_PATIENCE', 200);
        setInWorker(web, 'PART_SIZE', 64 * 1024);

        const server = await suite.serve({ web });
        const operator = await suite.operator('slow');

        await keepFirst(operator, server);
        makeVersion(web, 'B');

        // --- a file arrives slowly, and the browser or the network breaks the download off
        const content = fs.readFileSync(path.join(web, 'CSPro.js'));
        const asked = [];
        let isSlow = true;

        assert.ok(content.length > 160 * 1024, 'the size of the file that is downloaded');

        server.answerInstead = (request, response) => {
            if( request.url !== '/CSPro.js' )
                return false;

            asked.push(request.headers.range ?? 'all of it');

            if( !isSlow )
                return false;

            response.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': content.length });

            // 32 KB every 100 ms, up to 160 KB
            let sent = 0;

            const timer = setInterval(() => {
                if( sent < 160 * 1024 )
                    response.write(content.subarray(sent, sent += 32 * 1024));

                else {
                    clearInterval(timer);
                    response.destroy();
                }
            }, 100);

            return true;
        };

        assert.equal(await operator.lookForUpdate(), NOT_ALL_DOWNLOADED);
        isSlow = false;
        await findsUpdate(operator);

        // (how much of it was kept depends on how it arrived)
        assert.match(asked.join(), /^all of it,bytes=[1-9]\d+-$/, 'the second time only the rest is asked for');

        // --- the file is whole, and nothing of its parts is left
        assert.deepEqual(await operator.evaluate(`caches.open(${JSON.stringify(await cacheOf(web))}).then(async cache => ({
            size: ( await ( await cache.match('/CSPro.js') ).arrayBuffer() ).byteLength,
            others: ( await cache.keys() ).map(request => new URL(request.url).search).filter(search => search !== '')
        }))`), { size: content.length, others: ['?complete'] });

        await server.stop();
        await restartToUpdate(operator);
        assert.equal(await versionOf(operator), 'BB');
        operator.assertNothingElse(NO_SERVER);
    },

    async room() {
        const web = await suite.copyWeb('room');
        const server = await suite.serve({ web });
        const operator = await suite.operator('room');

        // The device has room for some megabytes besides CSEntry Web: enough for the application, and not for another version. (The
        // browser is told so before it stores anything: it believes for half a minute what it has found out about its room.)
        const size = ( await listOfflineFiles(web) ).files.reduce((total, file) => total + file.size, 0);

        await operator.page.send('Storage.overrideQuotaForOrigin', { origin: new URL(server.url).origin, quotaSize: size + 12 * 1024 * 1024 });
        await keepFirst(operator, server);
        await operator.prepareKeep();

        const versionA = await cacheOf(web);

        for( const letter of ['B', 'C'] ) {
            makeVersion(web, letter);

            const count = server.arrived.length;

            assert.equal(await operator.lookForUpdate(), NOT_ALL_DOWNLOADED);
            assert.deepEqual(await versionsKept(operator), [versionA]);

            // (it is found out with the first file: nobody pays for the others)
            assert.equal(server.arrived.slice(count).filter(line => !/ \/sw(-files)?\.js$/.test(line)).length, 1, 'how many files were asked for');
        }

        // the room is there for the operator's application, and the version before goes on
        await operator.install('Large');
        assert.equal(await versionOf(operator), 'AA');
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);
        operator.assertNothingElse();
    },

    async nolist() {
        const web = await suite.copyWeb('nolist');

        await writeList(web);

        // (a plain web server: CSEntry Web's own one knows when its folder is being filled)
        let server = await suite.serve({ handle: plainServer(web) });
        const { port } = server;
        const operator = await suite.operator('nolist');

        await operator.page.goto(server.url);
        await startScreen(operator);
        await operator.keepsAll();

        const versionA = await cacheOf(web);

        // --- another service worker is there, and the list is not yet
        setInWorker(web, 'LIST_PATIENCE', '3600 * 1000');
        fs.rmSync(path.join(web, 'sw-files.js'));
        assert.equal(await operator.lookForUpdate(), NOT_ALL_DOWNLOADED);
        assert.deepEqual(await versionsKept(operator), [versionA]);
        assert.deepEqual(await operator.notices(), []);

        await server.stop();
        await operator.loadAgain();
        await startScreen(operator, 'the start screen without a network');
        assert.equal(await versionOf(operator), 'AA');

        // --- that lasts: this server has no list any more (and the hour that a worker waits for it is over, here)
        setInWorker(web, 'LIST_PATIENCE', 0);
        server = await suite.serve({ handle: plainServer(web), port });
        await findsUpdate(operator);
        assert.deepEqual(await operator.notices(), [NEW_VERSION]);
        await operator.waitFor(current => current.library.includes('CSEntry Web needs its server the next time it starts: the new version has no list of the files to keep.'),
                               'the start page to say what comes with the new version');

        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));
        await startScreen(operator);
        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'online-only')`, { what: 'the page to know what is kept' });
        assert.deepEqual(await operator.kept(), {
            status: 'online-only', version: null, files: 0, complete: false, keeping: false, problem: 'no-list', endsWithUpdate: false, nextIsComplete: false
        });
        assert.deepEqual(( await operator.workers() ).caches, []);

        // --- the list is there again: CSEntry Web is kept from this visit on, while the operator goes on with it
        await writeList(web);
        await operator.loadAgain();
        await startScreen(operator);
        await operator.evaluate('window.loadedBefore = true');
        await operator.keepsAll();
        assert.equal(( await operator.kept() ).status, 'ready');
        assert.deepEqual(await operator.notices(), []);
        assert.equal(await operator.evaluate('window.loadedBefore'), true, 'the page was not loaded again');

        await server.stop();
        await operator.loadAgain();
        await startScreen(operator, 'the start screen without a network');
        assert.equal(await versionOf(operator), 'AA');

        // (the worker with the list has another address, so the browser asks for the one that the page names, which nobody waits for)
        operator.assertNothingElse(NO_SERVER, /404/, /^\[warning\] \[CSEntry Web\] /, /An unknown error occurred when fetching the script/);
    },

    async password() {
        const web = await suite.copyWeb('password');
        const server = await suite.serve({ web });
        const operator = await suite.operator('password');
        const refused = [];

        server.answerInstead = (request, response) => {
            if( request.headers.authorization === `Basic ${Buffer.from('anna:secret').toString('base64')}` )
                return false;

            refused.push(request.url);
            response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Survey"' }).end();

            return true;
        };

        await open(operator, server.url.replace('//', '//anna:secret@'));
        assert.equal(await operator.evaluate('document.baseURI'), server.url, 'the address at which the page goes on');
        await operator.keepsAll();

        // (what a browser needs for that is asked for with the password as well)
        assert.deepEqual(( await operator.page.send('Page.getInstallabilityErrors') ).installabilityErrors, []);
        assert.deepEqual(refused.filter(url => url !== '/'), []);

        await server.stop();
        await operator.loadAgain();
        await operator.library(START);
        operator.assertNothingElse(NO_SERVER, /401/);
    },

    async refused() {
        const web = await suite.copyWeb('refused');
        const server = await suite.serve({ web });
        const operator = await suite.operator('refused');

        // a web server that does not know the ending of a file
        server.answerInstead = (request, response) => {
            if( request.url !== '/manifest.webmanifest' )
                return false;

            response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');

            return true;
        };

        await open(operator, server.url);
        await operator.page.waitFor(`${PWA}.then(pwa => pwa.getState().problem)`, { timeout: 60000, what: 'the page to know why it is not kept' });

        const { status, problem } = await operator.kept();

        assert.deepEqual({ status, problem }, { status: 'online-only', problem: 'not-as-listed /manifest.webmanifest' });
        assert.match(await operator.offlineLine(), /^CSEntry Web needs its server to start: the server does not give the file \/manifest\.webmanifest as its list of the files says\./);
        assert.deepEqual(await operator.notices(), []);

        // what is kept already stays, and the rest comes when the server gives it
        assert.deepEqual(await versionsKept(operator), [await cacheOf(web)]);

        const count = server.arrived.length;

        server.answerInstead = null;
        await operator.loadAgain();
        await operator.library(START);
        await operator.keepsAll();
        assert.match(await operator.offlineLine(), /^CSEntry Web starts without a network on this device\./);
        assert.ok(server.arrived.slice(count).includes('GET /manifest.webmanifest'));
        operator.assertNothingElse(/404/, /^\[browser\] Manifest fetch from .* failed, code 404/);
    },

    async why() {
        const web = await suite.copyWeb('why');
        const OTHER_NAME = 'lan.test';
        const operator = await suite.operator('why', { flags: [`--host-resolver-rules=MAP ${OTHER_NAME} 127.0.0.1 , MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1`] });

        /**
         * Opens CSEntry Web at a new address, of which the browser has nothing yet, and waits for a line at the bottom of the start page.
         * Without its worker the page has to say as well that applications run without the text of their questions.
         */
        const opensAndSays = async (line, prepare = () => { }, { hasWorker = true } = { }) => {
            const server = await suite.serve({ web });

            await open(operator, await prepare(server) ?? server.url);

            const { library } = await operator.waitFor(current => current.library.includes(line), `the start page to say "${line}"`, 60000);

            assert.equal(library.includes('Applications run, but what they show as pages (question text, their own dialogs, reports) is left out.'), !hasWorker, line);
            assert.equal(await operator.hasCard('Keep', 'Install'), true, 'the applications are there all the same');

            return server;
        };

        await opensAndSays('CSEntry Web needs its server to start: the download did not finish, and will be tried again.', server => {
            server.answerInstead = (request, response) => request.url === '/icons/icon-512.png' && ( response.writeHead(503).end(), true );
        });

        await opensAndSays('CSEntry Web needs its server to start: the browser did not store the files (the device may be short of space). ' +
                           'It is tried again the next time that CSEntry Web is opened.', async ({ url }) => {
            await operator.page.send('Storage.overrideQuotaForOrigin', { origin: new URL(url).origin, quotaSize: 5000000 });
        });

        await opensAndSays('CSEntry Web needs its server every time it starts here: a browser keeps it only at an https address, or at localhost on its own computer.',
                           ({ url }) => url.replace('localhost', OTHER_NAME), { hasWorker: false });

        const server = await opensAndSays('CSEntry Web needs its server to start: the browser could not install the part of it that keeps its files. ' +
                                          'It is tried again the next time that CSEntry Web is opened.', server => {
            server.answerInstead = (request, response) => request.url === '/sw.js' && ( response.writeHead(503).end(), true );
        }, { hasWorker: false });

        server.answerInstead = null;
        await operator.loadAgain();
        await operator.library(START);
        await operator.keepsAll();

        // (in a private window, some browsers have no service workers)
        const { identifier } = await operator.page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete Navigator.prototype.serviceWorker;' });

        await opensAndSays('CSEntry Web needs its server every time it starts here: the browser does not keep it in a window like this one (a private window, for example).',
                           undefined, { hasWorker: false });
        await operator.page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

        fs.rmSync(path.join(web, 'icons', 'icon-512.png'));
        await opensAndSays('CSEntry Web needs its server to start: the server lacks files of CSEntry Web.');

        operator.assertNothingElse(/503|404/, /needs a (secure address|window of the browser that is not a private one)/);
    },

    async dates() {
        const web = await suite.copyWeb('dates');

        await writeList(web);

        // (Python's http.server and other small ones go by "is it newer than what the browser has")
        const server = await suite.serve({ handle: plainServer(web, { isSame: (now, before) => now <= before }) });
        const operator = await suite.operator('dates');

        await operator.page.goto(server.url);
        await startScreen(operator);
        await operator.keepsAll();

        // --- the server goes back to a version of last week
        makeVersion(web, 'B');
        await writeList(web);
        setAge(web, 7);
        fs.utimesSync(path.join(web, 'sw-files.js'), new Date(), new Date(Date.now() + 5000));

        await findsUpdate(operator);
        await server.stop();
        await operator.isLoadedAgain(() => operator.press('.cs-library .pwa-notice', 'Restart to update'));
        await startScreen(operator);
        assert.equal(await versionOf(operator), 'BB');
        operator.assertNothingElse(NO_SERVER, /404/);
    },

    async stale() {
        const web = await suite.copyWeb('stale');

        await writeList(web);

        // (a browser takes a file for good for a tenth of its age, when the server does not say how long: here a month)
        setAge(web, 365);

        const server = await suite.serve({ handle: plainServer(web, { cacheControl: null }) });
        const operator = await suite.operator('stale');

        await operator.page.goto(server.url);
        await startScreen(operator);
        await operator.keepsAll();
        await operator.loadAgain({ hard: true });
        await startScreen(operator, 'the start screen, from the server');

        // --- the server is updated while CSEntry Web is closed; then it is opened with shift + reload
        await operator.page.goto('about:blank');
        makeVersion(web, 'B');
        await writeList(web);
        await operator.page.goto(server.url);
        await operator.waitFor(() => true, 'the page');
        await operator.loadAgain({ hard: true });
        await startScreen(operator, 'the start screen of the new version');
        assert.equal(await versionOf(operator), 'BB');

        // the browser finds that version, too: it does not take the old list for the one that the server has
        await operator.page.waitFor(`caches.has(${JSON.stringify(await cacheOf(web))})`, { timeout: 60000, what: 'the new version to be found' });
        operator.assertNothingElse(/404/);
    },

    async damaged() {
        const web = await suite.copyWeb('damaged');
        const server = await suite.serve({ web });
        let operator = await suite.operator('damaged');

        await keepFirst(operator, server);
        await operator.prepareKeep();
        await closeBrowser(operator);

        // --- the browser's own file about the kept copy is empty (a battery that ran out, a failing disk)
        const storage = path.join(suite.profileOf('damaged'), 'Default', 'Service Worker', 'CacheStorage');
        const indexes = !fs.existsSync(storage) ? [] :
                        fs.readdirSync(storage, { recursive: true }).map(name => path.join(storage, String(name))).filter(file => path.basename(file) === 'index' && fs.statSync(file).isFile());

        if( indexes.length !== 1 )
            throw suite.leftOut(`this browser keeps its caches in another way (${indexes.length} files)`);

        fs.writeFileSync(indexes[0], '');

        operator = await suite.operator('damaged');
        await open(operator, server.url);
        assert.deepEqual(numbersOf(await operator.start()), [1]);
        await operator.leave();
        await operator.keepsAll(60000);

        // --- it is kept anew
        await server.stop();
        await operator.loadAgain();
        await operator.library(START);
        await operator.keepsAll(60000);
        assert.equal(( await operator.kept() ).status, 'ready');
        operator.assertNothingElse(NO_SERVER);
    },

    async cleared() {
        const web = await suite.copyWeb('cleared');
        let server = await suite.serve({ web });
        const { port } = server;
        const operator = await suite.operator('cleared');
        const { page } = operator;
        const held = [];

        const clear = () => page.send('Storage.clearDataForOrigin', { origin: new URL(server.url).origin, storageTypes: 'all' });
        const setOffline = offline => page.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        const isTextShown = () => operator.evaluate(`${QUESTION_TEXT}.getBoundingClientRect().height > 0`);

        await keepFirst(operator, server);
        await operator.install('Kinds');
        await operator.prepareKeep();
        await operator.start();
        await operator.menu('Mode', 'addCase');
        await operator.atField('KEEP_ID');
        assert.equal(await isTextShown(), true, 'whether the question is shown');

        // --- in the middle of a case; the server takes its time to give the service worker again
        server.answerInstead = (request, response) => request.url === '/sw.js' && held.push([request, response]) > 0;
        await clear();
        await page.waitFor('!navigator.serviceWorker.controller', { what: 'the page to lose its service worker' });
        await page.type('2');
        await page.press('Enter');
        await operator.atField('KEEP_TEXT');
        assert.equal(await isTextShown(), false, 'whether something is shown in the place of the question');

        server.answerInstead = null;
        held.splice(0).forEach(([request, response]) => server.emit('request', request, response));
        await page.waitFor(`${QUESTION_TEXT}.getBoundingClientRect().height > 0`, { what: 'the question to be shown again' });
        await operator.questionText();
        await page.type('afterwards');
        await page.press('Enter');
        await operator.atField('KEEP_ID');
        await page.press('Escape');
        await operator.settle(current => current.phase === 'listing', 'the list of cases');
        await operator.leave();
        await operator.keepsAll();
        assert.deepEqual(await operator.notices(), []);

        // --- without a network, and while a new version waits, which is deleted as well
        makeVersion(web, 'B');
        await findsUpdate(operator);
        await server.stop();
        await setOffline(true);
        await operator.loadAgain();
        await page.waitFor(`${ROOT}?.querySelector('.cs-library .pwa-notice')`, { timeout: START, what: 'the new version to be offered' });
        await startScreen(operator);
        assert.equal(await versionOf(operator), 'AA');
        await clear();
        await operator.waitFor(current => current.library.includes('CSEntry Web needs its server to start: the browser has deleted the files that it kept. ' +
                                                                   'They are kept again as soon as the server answers.'), 'the start page to say what has happened');
        assert.deepEqual(await operator.notices(), []);

        await operator.start('Kinds');
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([
            ['KIND_ID', '1'], ['D_NUM', '20200610'], ['D_ALPHA', '10062020'], ['D_SHORT', '100620'], ['D_BLANKS', '10062020'], ['D_MONTH', '062020'], ['S_AGE', '30'],
            ['S_TEMP', '20.5'], ['C_GOODS', 'AC'], ['T_AGREE', '1'], ['L_DROP', '1'], ['L_COMBO', '12'], ['T_UPPER', 'abc'], ['T_MEMO', 'memo'], ['WHAT', '10']
        ]);
        await operator.window('a window in the place of the page',
            /The page cannot be shown now: the browser has deleted the part of CSEntry Web that shows it\. It is there again as soon as the server answers\./);
        await page.press('Enter');
        await operator.at('RESULT');

        // --- the server is back, with the new version
        server = await suite.serve({ web, port });
        await setOffline(false);
        await operator.keepsAll();
        await operator.menu('Navigation', 'previousField');
        await operator.fill('WHAT', '10');
        await operator.window('the page of the application', /The page of the application\./);

        await operator.loadAgain();
        await operator.library(START);
        assert.equal(await versionOf(operator), 'BB');
        assert.deepEqual(numbersOf(await operator.start()), [1, 2]);
        operator.assertNothingElse(NO_SERVER, /An unknown error occurred when fetching the script/);
    },

    async sound() {
        const server = await suite.serve();
        const operator = await suite.operator('sound', { flags: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });

        await open(operator, server.url);
        await operator.install('Sound');
        await operator.start('Sound');
        await operator.beginCase(1);
        await operator.questionText();

        // (what a page of the application does, next to the file)
        const inPage = script => operator.evaluate(`${QUESTION_TEXT}.contentWindow.eval(${JSON.stringify(script)})`);

        assert.deepEqual(await inPage(`(async () => {
            const audio = new Audio('tone.wav');
            const event = name => new Promise((resolve, reject) => {
                audio.addEventListener(name, resolve, { once: true });
                audio.addEventListener('error', () => reject(new Error(audio.error.message)), { once: true });
            });

            document.body.append(audio);
            await Promise.all([event('canplay'), audio.load()]);

            const { duration } = audio;
            const jumped = event('seeked');

            audio.currentTime = 20;
            await jumped;

            return { duration, at: audio.currentTime };
        })()`), { duration: 30, at: 20 });

        // parts of the file, as a browser asks for them
        const size = 44 + 30 * 16000;
        const answerTo = range => inPage(`fetch('tone.wav', ${range === null ? '{ }' : `{ headers: { Range: '${range}' } }`}).then(async response => {
            const content = new Uint8Array(await response.arrayBuffer());

            return [response.status, response.headers.get('Content-Range'), content.length, String.fromCharCode(...content.subarray(0, 4))];
        })`);

        assert.deepEqual(await answerTo(null), [200, null, size, 'RIFF']);
        assert.deepEqual(await answerTo('bytes=0-'), [206, `bytes 0-${size - 1}/${size}`, size, 'RIFF']);
        assert.deepEqual(await answerTo('bytes=8-11'), [206, `bytes 8-11/${size}`, 4, 'WAVE']);
        assert.deepEqual(( await answerTo('bytes=-10') ).slice(0, 3), [206, `bytes ${size - 10}-${size - 1}/${size}`, 10]);
        assert.deepEqual(( await answerTo(`bytes=8-${size * 2}`) ).slice(0, 3), [206, `bytes 8-${size - 1}/${size}`, size - 8]);

        // (what is no part of the file is answered with the file)
        assert.deepEqual(await answerTo(`bytes=${size}-`), [200, null, size, 'RIFF']);
        assert.deepEqual(await answerTo('lines=1-2'), [200, null, size, 'RIFF']);
        operator.assertNothingElse();
    },

    async old() {
        const server = await suite.serve();
        const operator = await suite.operator('old');

        // (a browser that knows no modules does not run those of the page, and says nothing about it)
        server.answerInstead = (request, response) => {
            if( request.url !== `/${FIRST_MODULE}` )
                return false;

            response.writeHead(404).end();

            return true;
        };

        await operator.page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete HTMLScriptElement.prototype.noModule;' });
        await operator.page.goto(server.url);
        await operator.page.waitFor(`document.getElementById('cannotStart')`, { what: 'the message' });
        assert.equal(await operator.evaluate(`document.getElementById('cannotStart').innerText`), 'This browser is too old for CSEntry Web. Use a current version of Chrome or Edge.');
        assert.equal(await operator.evaluate(`${ROOT.replace('.shadowRoot', '')}.checkVisibility()`), false);
        operator.assertNothingElse(/404/);
    }
};

await suite.run(parts);
