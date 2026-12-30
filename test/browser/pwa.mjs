#!/usr/bin/env node
// CSEntry Web as an application that a browser installs and starts without a network, in a real
// browser.
//
//     npm run test:pwa            (or: node test/browser/pwa.mjs)
//
// It starts a server of its own on a free port, with a copy of the Simple CAPI sample without its
// data, and a headless Chrome or Edge with an empty profile; nothing of yours is touched. Then:
//
//   - the first visit: the browser finds CSEntry Web installable, the service worker keeps every
//     file of its list, and everything that the start loaded is in that list;
//   - the page offers the installation where the browser lets it, and asks the browser to keep its
//     storage when the operator installs an application (not before);
//   - a page of an application that asks for a file with an address that starts at the root gets the
//     engine's file; only what the engine does not have is asked of the server;
//   - the server is stopped: the page starts, shows the applications of the device, opens one, takes
//     a case with the keyboard and saves it, has it after another start, and starts a new engine;
//   - the server comes back, first as it was and then with one file changed (in a copy of the web
//     folder): the page finds the new version, which waits while the page goes on with the old
//     files, also when it is loaded again; "Restart to update" loads the page with the new files,
//     and what the old version kept is removed;
//   - the server has the next version, and the page is loaded with shift + reload before the browser
//     has looked for it: all of its files are the server's, and an engine that it starts later is
//     made of the same ones;
//   - a file is missing from what is kept (somebody deleted it): the page comes from the server as a
//     whole, and the file is kept again;
//   - a new version whose file is another one than its list says is not installed;
//   - a second browser comes while the server says that it has no list of the files to keep (as a
//     plain web server without sw-files.js): nothing is kept; once the server has the list, the
//     files are kept from the next visit on.
//
// The way to the new version starts with an application of the server that was compiled anew, by a
// newer CSPro: the .pen of the sample, marked as one of a later CSPro (as in
// test/pen-versions.test.mjs). The page does not take that update, and the version on the device goes
// on running. The same .pen on the device (an earlier CSEntry Web can have installed it) is refused by
// the engine when the operator opens the application. What happens when something goes wrong on the way
// to a new version of CSEntry Web is seen by updates.mjs.
//
// The browser's own window that asks whether to install cannot be seen without a screen. What is
// seen instead: the browser reports nothing that keeps CSEntry Web from being installed, and the
// page shows its entry for the browser's offer and passes the click on to it.
//
// The browser's program is found by itself; the CHROME environment variable names another one.
// When a step fails, a picture of the page is left in the temporary folder and its path is printed.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { createApp } from '../../server/app.js';
import { listOfflineFiles } from '../../server/precache.js';
import { packBzip2, unpackBzip2 } from '../helpers/bzip2.mjs';
import { findChrome, launchChrome, sleep } from './chrome.mjs';

const repositoryDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const webDirectory = path.join(repositoryDirectory, 'web');
const sampleDirectory = path.join(repositoryDirectory, 'storage', 'applications', 'SimpleCAPI');

const DATA_FILE = /\.(csdb|csdbe|dat|csnot|sts|csidx|cslog)$/i;

// the file of the web application that the new version changes, and what it adds to it
const CHANGED_FILE = 'engine/zip.js';
const CHANGE = '\n// changed by test/browser/pwa.mjs\n';

// expressions that are evaluated in the page
const VIEW = `document.querySelector('csentry-mfc-view')`;
const ROOT = `${VIEW}.shadowRoot`;
const QUESTION_TEXT = `${ROOT}.querySelector('.cs-capi iframe')`;
const DIALOG_FRAME = `${ROOT}.querySelector('.cs-overlay iframe')`;
const PWA = `import('/engine/pwa.js')`;

// the start screen, once the server has said what it offers or has not answered
const LIBRARY = `${VIEW} && ${VIEW}.phase === 'library' && !${VIEW}.isBusy && !/Asking the server/.test(${ROOT}.querySelector('.cs-library').innerText)`;

const STATE = `(() => {
    const view = ${VIEW}, root = view.shadowRoot;
    const current = root.querySelector('.cs-field.current');

    return {
        phase: view.phase,
        busy: view.isBusy,
        field: view.page ? view.page.fieldName + '[' + view.page.occurrence + ']' : null,
        mode: view.page ? view.page.mode : null,
        value: current ? current.value : null,
        focused: !!current && root.activeElement === current,
        dialogs: root.querySelectorAll('.cs-overlay').length,
        cases: [...root.querySelectorAll('.cs-case')].map(row => row.innerText.replace(/\\s+/g, ' ').trim()),
        title: document.title
    };
})()`;

if( !fs.existsSync(path.join(webDirectory, 'CSPro.wasm')) ) {
    console.error('The engine has not been built: run "npm run build:wasm" first (see wasm/README.md).');
    process.exit(1);
}

if( !findChrome() ) {
    console.error('Chrome or Edge was not found. Set the CHROME environment variable to the browser\'s program.');
    process.exit(1);
}

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-pwa-test-'));
const applicationsDirectory = path.join(temporaryDirectory, 'applications');
const changedWebDirectory = path.join(temporaryDirectory, 'web');

fs.cpSync(sampleDirectory, path.join(applicationsDirectory, 'SimpleCAPI'), { recursive: true, filter: source => !DATA_FILE.test(source) });

// A second application: the program of the sample under another name. Later the server has it from a
// newer CSPro: a .pen starts with the number of what wrote it, here the third round of CSPro-DS on top
// of the format of CSPro 8.2.
const secondProgram = path.join(applicationsDirectory, 'Second', 'Second.pen');

fs.mkdirSync(path.dirname(secondProgram));
fs.copyFileSync(path.join(sampleDirectory, 'Simple CAPI.pen'), secondProgram);
fs.writeFileSync(path.join(applicationsDirectory, 'Second', 'Second.pff'),
                 '[Run Information]\r\nVersion=CSPro 8.0\r\nAppType=Entry\r\n\r\n[Files]\r\nApplication=.\\Second.pen\r\nInputData=.\\Second.csdb\r\n');

const newerProgram = (() => {
    const program = unpackBzip2(fs.readFileSync(secondProgram));

    new DataView(program.buffer, program.byteOffset).setInt32(0, -30820001, true);

    return packBzip2(program);
})();

let server = null;
let port = 0;
let page = null;

// every browser that the test started (page is the one that the steps work with)
const browsers = [];
let failed = false;
let stepCount = 0;

// what arrived at the server and how the content of each address was encoded when it was last sent,
// and what the test answers itself instead of the server
const arrived = [];
const encodings = new Map();
let answerInstead = null;

/**
 * What arrived at the server since a count of it, without the browser's own look for a newer
 * service worker: that comes when the browser likes, some time after a page was opened.
 */
const arrivedSince = count => arrived.slice(count).filter(line => line !== 'GET /sw.js' && line !== 'GET /sw-files.js');

// what the page asked for, as the browser tells it: by the identifier of each request
const asked = new Map();

// (a step that waits forever must not keep the browser open forever)
const watchdog = setTimeout(() => {
    console.error('\nThe test took too long and was stopped.');
    finish(1);
}, 8 * 60 * 1000);

/** Starts the server with a web folder, at the port that it had before. */
async function startServer(directory) {
    // (a changed web folder is offered at once: test/pwa.test.mjs sees how long that takes otherwise)
    const app = createApp({ webDirectory: directory, applicationsDirectory, version: 'pwa-test', restTime: 0 });

    const handle = (request, response) => {
        arrived.push(`${request.method} ${request.url}`);

        response.once('finish', () => {
            if( response.statusCode === 200 )
                encodings.set(request.url, response.getHeader('Content-Encoding') ?? null);
        });


        if( !answerInstead?.(request, response) )
            app(request, response);
    };

    for( let attempt = 0; ; ++attempt ) {
        try {
            server = await new Promise((resolve, reject) => {
                const listening = http.createServer(handle).listen(port, '127.0.0.1', () => resolve(listening));
                listening.once('error', reject);
            });

            break;
        }

        catch( error ) {
            // (the port is given back a moment after the server before this one was stopped)
            if( attempt === 25 )
                throw error;

            await sleep(200);
        }
    }

    port = server.address().port;
}

/** Stops the server: nothing answers at its address any more. */
async function stopServer() {
    const stopping = server;

    server = null;

    if( stopping ) {
        stopping.closeAllConnections();
        await new Promise(resolve => stopping.close(resolve));
    }
}

async function finish(exitCode) {
    clearTimeout(watchdog);

    for( const browser of browsers )
        await browser.quit().catch(() => { });

    await stopServer();

    // the picture of a failure stays, with the folder
    if( exitCode === 0 ) {
        for( let attempt = 0; attempt < 240 && fs.existsSync(temporaryDirectory); ++attempt ) {
            try {
                fs.rmSync(temporaryDirectory, { recursive: true, force: true });
            }

            catch {
                // the browser's processes still have files of its profile open
                await sleep(250);
            }
        }

        if( fs.existsSync(temporaryDirectory) )
            console.error(`The temporary folder could not be removed: ${temporaryDirectory}`);
    }

    process.exit(exitCode);
}

const state = () => page.evaluate(STATE);

/** Waits until the page does nothing and a condition on its state holds; returns the state. */
async function settle(condition, what, timeout = 30000) {
    const start = Date.now();

    for(;;) {
        const current = await state().catch(() => null);

        if( current && !current.busy && condition(current) )
            return current;

        if( Date.now() - start > timeout )
            throw new Error(`Timed out waiting for ${what}. The page: ${JSON.stringify(current)}`);

        await sleep(60);
    }
}

const atField = (field, what = field) => settle(current => current.field === field && current.focused && current.dialogs === 0, what);

/** To the list of the cases of an application that is being opened: one that has no cases begins with the first one by itself, and nothing is entered in it. */
async function toList() {
    const { phase } = await settle(current => current.dialogs === 0 && ( current.phase === 'listing' || ( current.phase === 'entry' && current.focused ) ), 'the list of cases, or the first case');

    if( phase === 'entry' )
        await page.press('Escape');

    return settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
}

async function step(name, work) {
    if( failed )
        return;

    const start = Date.now();

    try {
        await work();
        ++stepCount;
        console.log(`✔ ${name} (${Date.now() - start} ms)`);
    }

    catch( error ) {
        failed = true;

        console.error(`✖ ${name}\n\n  ${String(error?.message || error).replaceAll('\n', '\n  ')}\n`);
        console.error(`  The page: ${JSON.stringify(await state().catch(() => null))}`);
        console.error(`  The console: ${JSON.stringify(page?.problems)}`);

        const picture = path.join(temporaryDirectory, 'failure.png');

        if( await page?.screenshot(picture).then(() => true, () => false) )
            console.error(`  A picture of the page: ${picture}`);
    }
}

const clickButton = (text, scope) => page.clickElement(`[...${ROOT}.querySelectorAll('${scope} button')].find(button => button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled)`);

const clickMenu = async (menu, command) => {
    await page.clickElement(`[...${ROOT}.querySelectorAll('.mfc-menubar .menu-item')].find(item => item.querySelector('.menu-label').textContent === ${JSON.stringify(menu)})`);
    await page.clickElement(`${ROOT}.querySelector('.menu-item.open .menu-dropdown-item[data-action="${command}"]')`);
};

/** A button of the card of an application in the library, when it can be pressed. */
const cardButton = (application, caption) =>
    `[...${ROOT}.querySelectorAll('.cs-library .card')].flatMap(card => card.innerText.includes(${JSON.stringify(application)}) ? [...card.querySelectorAll('button')] : []).find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled)`;

const libraryText = () => page.evaluate(`${ROOT}.querySelector('.cs-library').innerText`);

/** The text of a window of the page itself (not a page of the engine). */
const windowText = () => page.evaluate(`${ROOT}.querySelector('.cs-overlay .cs-dialog').innerText.replace(/\\s+/g, ' ').trim()`);

/** Waits for a dialog that the engine shows with a page of its own; returns its text. */
async function engineDialog(what) {
    await page.waitFor(`${DIALOG_FRAME} && !${ROOT}.querySelector('.cs-dialog.frame').classList.contains('waiting') && ${DIALOG_FRAME}.contentDocument.body.innerText.trim() !== ''`, { what });

    return page.evaluate(`${DIALOG_FRAME}.contentDocument.body.innerText.replace(/\\s+/g, ' ').trim()`);
}

/** Loads the page again and waits for the start screen. (What was saved has arrived in the browser's storage first.) */
async function loadAgain() {
    await page.waitFor(`!${VIEW}.session || !${VIEW}.session.hasUnsavedWrites`, { what: 'the files to be saved in the browser' });
    await page.evaluate(`window.notLoadedAgain = true`);
    await page.reload();
    await page.waitFor(`!window.notLoadedAgain && ${LIBRARY}`, { timeout: 90000, what: 'the library after loading the page again' });
}

/** What the page's module says about the files that are kept. */
const kept = () => page.evaluate(`${PWA}.then(pwa => pwa.getState())`);

/** The service worker and its caches, as the page sees them. */
const workers = () => page.evaluate(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();

    return {
        active: registration?.active?.state ?? null,
        waiting: registration?.waiting?.state ?? null,
        installing: registration?.installing?.state ?? null,
        controlled: !!navigator.serviceWorker.controller,
        caches: ( await caches.keys() ).sort()
    };
})()`);

/** A file of the web application, as the page gets it now. */
const fileOfPage = name => page.evaluate(`fetch(${JSON.stringify('/' + name)}).then(response => response.text())`);

/** How often the page has asked the browser to keep its storage since it was loaded. */
const persistCalls = () => page.evaluate(`window.persistCalls`);

/** What the console and the browser reported since the last time, without what the test expects. */
function unexpected(...expected) {
    const reported = [...page.problems.splice(0), ...page.failedRequests.splice(0)];

    return reported.filter(line => !expected.some(pattern => pattern.test(line)));
}

/**
 * Enters a household with one person in Simple CAPI, from the list of cases, with the keyboard; the
 * link of the question text ends the interview (it runs logic, which asks in a dialog of the
 * engine). In the middle, a page of the application is there for check.
 */
async function enterCase(household, firstName, lastName, check) {
    await clickMenu('Mode', 'addCase');
    await atField('HOUSEHOLD_ID[1]');

    await page.type(household);
    await page.press('Enter');
    await atField('FIRST_NAME[1]');

    await page.type(firstName);
    await page.press('Enter');
    await atField('LAST_NAME[1]');

    await page.type(lastName);
    await page.press('Tab');
    await atField('SEX[1]');

    // the question of the field is a page of the application, which the service worker answers
    await page.waitFor(`/${firstName.toUpperCase()} ${lastName.toUpperCase()}/.test(${QUESTION_TEXT}.contentDocument.body.innerText)`, { what: 'the question text of the field' });

    await check();

    await page.type('2');
    await atField('AGE[1]');

    await page.type('34');
    await page.press('Enter');
    await atField('RELATIONSHIP[1]');

    // (with or without Enter, as the application decides for each field)
    for( const [field, value] of [['RELATIONSHIP[1]', '1'], ['LITERATE[1]', '2']] ) {
        await atField(field);
        await page.type(value);
        await sleep(300);

        if( ( await settle(() => true, 'the engine to have taken the value') ).field === field )
            await page.press('Enter');
    }

    await atField('FIRST_NAME[2]', 'the second row of the roster');

    await page.waitFor(`${QUESTION_TEXT}.contentDocument.querySelector('a')`, { what: 'the link in the question text' });
    await page.clickElement(`${QUESTION_TEXT}.contentDocument.querySelector('a')`, { frame: QUESTION_TEXT });

    assert.match(await engineDialog('the dialog that the logic of the application shows'), /Are you finished entering household members\?/);

    await page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button, a, li, td, div')].filter(element => element.innerText && element.innerText.trim() === 'End Interview').pop()`, { frame: DIALOG_FRAME });
    await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });

    // the application adds cases one after the other; nothing was entered in the next one, so stopping asks nothing
    await atField('HOUSEHOLD_ID[1]', 'the next case');
    await page.press('Escape');

    return settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
}

/**
 * What a page of an application gets for addresses that start at the root: a file of the engine, a
 * file that nobody has, and something else of the same site (the server's list of applications).
 * @returns {Promise<Array>} the status of the last two, or the name of the error when nothing answered
 */
async function askFromApplicationPage() {
    const answers = await page.evaluate(`(async () => {
        const frame = ${QUESTION_TEXT}.contentWindow;
        const get = address => frame.fetch(address).then(async response => ({ status: response.status, size: ( await response.arrayBuffer() ).byteLength }), error => ({ status: error.name }));

        return {
            page: frame.location.pathname.substring(0, 3),
            ofEngine: await get('/action-invoker.js'),
            unknown: await get('/no-such-file.js'),
            ofSite: await get('/api/applications')
        };
    })()`);

    assert.equal(answers.page, '/e/', 'the question text is a page of the engine');

    // a file of the engine: its own, not the older file of the same name in the web folder
    assert.equal(answers.ofEngine.status, 200);
    assert.notEqual(answers.ofEngine.size, fs.statSync(path.join(webDirectory, 'action-invoker.js')).size);

    return [answers.unknown.status, answers.ofSite.status];
}

// what the browser reports about the file that nobody has
const NO_SUCH_FILE = /^(404|\[browser\] Failed to load resource: the server responded with a status of 404 \(.*\)|(\[browser\] Failed to load resource: )?net::ERR_(FAILED|CONNECTION_[A-Z]+|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE)) http:\/\/localhost:\d+\/no-such-file\.js$/;

// and about the list of the server's applications, when there is no server (the service worker
// passes the request on, and the browser reports that this failed)
const NO_SERVER = /^(\[browser\] Failed to load resource: )?net::ERR_(FAILED|CONNECTION_[A-Z]+|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE) http:\/\/localhost:\d+\/api\/applications$/;

try {
    await startServer(webDirectory);

    page = await launchChrome({ profileDirectory: path.join(temporaryDirectory, 'profile') });
    browsers.push(page);

    page.socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);

        if( message.method === 'Network.requestWillBeSent' )
            asked.set(message.params.requestId, { url: message.params.request.url, method: message.params.request.method });

        else if( message.method === 'Network.responseReceived' )
            Object.assign(asked.get(message.params.requestId) ?? { }, { status: message.params.response.status, byWorker: !!message.params.response.fromServiceWorker });

        // (the browser asks before a page with unsaved work goes away; the test waits for the save instead)
        else if( message.method === 'Page.javascriptDialogOpening' )
            page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => { });
    });

    // Before the first script of a page: counts how often the page asks the browser to keep its
    // storage; and lets the test hold back the browser's own offers to install CSEntry Web, which
    // come when the browser likes (the test makes offers of its own, which it can answer).
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.persistCalls = 0;

        if( navigator.storage && navigator.storage.persist ) {
            const persist = navigator.storage.persist.bind(navigator.storage);

            navigator.storage.persist = () => {
                ++window.persistCalls;
                return persist();
            };
        }

        window.addEventListener('beforeinstallprompt', event => {
            if( event.isTrusted && window.holdBackOffers )
                event.stopImmediatePropagation();
        }, true);
    ` });
}

catch( error ) {
    console.error(error.message);
    await finish(1);
}

// (localhost: a page needs a secure address for its service worker)
const address = `http://localhost:${port}/`;

// the list of the files to keep, as the server gives it for the web folder
let list = await listOfflineFiles(webDirectory);

await step('the first visit: the browser can install CSEntry Web, and the service worker keeps every file of its list', async () => {
    await page.goto(address);
    await page.waitFor(LIBRARY, { timeout: 90000, what: 'the library' });

    // nothing was kept when the page started, so everything that it loaded came from the server
    const loaded = [...asked.values()].filter(request => request.method === 'GET' && request.url.startsWith(address)).map(request => new URL(request.url).pathname);

    await page.waitFor(`${PWA}.then(pwa => pwa.getState().complete)`, { timeout: 180000, what: 'the files to be kept' });

    assert.deepEqual(( await page.send('Page.getInstallabilityErrors') ).installabilityErrors, [], 'what keeps the browser from installing CSEntry Web');

    const now = await workers();

    assert.deepEqual(now, { active: 'activated', waiting: null, installing: null, controlled: true, caches: [`csentry-web-${list.version}`] });
    assert.deepEqual(await kept(), { status: 'ready', version: list.version, files: list.files.length, complete: true, keeping: false, problem: null, endsWithUpdate: false, nextIsComplete: false });

    // every file of the list is in the cache, as the list says, as what it is and not compressed
    const inCache = await page.evaluate(`(async () => {
        const cache = await caches.open(${JSON.stringify(`csentry-web-${list.version}`)});
        const files = { };

        for( const request of await cache.keys() ) {
            const response = await cache.match(request);
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer()));

            files[new URL(request.url).pathname + new URL(request.url).search] = {
                size: ( await response.arrayBuffer() ).byteLength,
                sha256: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''),
                type: response.headers.get('Content-Type'),
                encoding: response.headers.get('Content-Encoding')
            };
        }

        return files;
    })()`);

    assert.deepEqual(Object.keys(inCache).sort(), [...list.files.map(file => file.url), '/sw-files.js?complete'].sort());

    for( const file of list.files )
        assert.deepEqual({ size: inCache[file.url].size, sha256: inCache[file.url].sha256, encoding: inCache[file.url].encoding }, { size: file.size, sha256: file.sha256, encoding: null }, file.url);

    assert.equal(inCache['/CSPro.wasm'].type, 'application/wasm');
    assert.equal(inCache['/'].type, 'text/html; charset=utf-8');
    assert.equal(inCache['/manifest.webmanifest'].type, 'application/manifest+json');

    // everything that the start loaded is in the list, except what the server only answers when it is there
    const addresses = new Set(list.files.map(file => file.url));
    const notListed = loaded.filter(pathname => !addresses.has(pathname) && !pathname.startsWith('/api/') && pathname !== '/sw.js' && pathname !== '/sw-files.js');

    assert.deepEqual(notListed, [], 'what the start loaded and the list does not have');
    assert.ok(loaded.includes('/api/applications'));

    // and the list has no page, module or part of the engine that the start did not load
    assert.deepEqual(list.files.map(file => file.url).filter(url => /^\/$|\.(js|wasm|data)$/.test(url) && !loaded.includes(url)), [], 'what the list has and the start did not load');

    // the server sent the engine compressed
    assert.match(String(encodings.get('/CSPro.wasm')), /^(br|gzip)$/);
    assert.match(String(encodings.get('/CSPro.data')), /^(br|gzip)$/);

    assert.match(await libraryText(), /CSEntry Web starts without a network on this device\./);
    assert.deepEqual(unexpected(), []);
});

await step('offers the installation where the browser lets a page do that, and passes the click on to the browser', async () => {
    // (a browser decides by itself whether and when it makes its offer; this one may have made it by now)
    const offered = await page.evaluate(`${PWA}.then(pwa => pwa.canInstall())`);

    console.log(`  – the browser ${offered ? 'has offered' : 'has not offered'} the installation by itself`);

    await page.evaluate(`window.holdBackOffers = true`);

    // an offer as a browser makes it, which the test can answer
    const taken = await page.evaluate(`(() => {
        const offer = new Event('beforeinstallprompt', { cancelable: true });

        window.prompted = 0;
        window.installed = 0;

        offer.prompt = () => {
            ++window.prompted;
            return Promise.resolve({ outcome: 'accepted' });
        };

        offer.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });

        ${PWA}.then(pwa => pwa.events.addEventListener('appinstalled', () => ++window.installed));

        window.dispatchEvent(offer);

        return offer.defaultPrevented;
    })()`);

    assert.equal(taken, true, 'the page keeps the offer for its own entry');
    assert.equal(await page.evaluate(`${PWA}.then(pwa => pwa.canInstall())`), true);

    const entryOfMenu = `${ROOT}.querySelector('.menu-dropdown-item[data-action="installApp"]')`;
    const button = `[...${ROOT}.querySelectorAll('.cs-library .pwa-status button')].find(button => button.textContent.trim() === 'Install CSEntry Web')`;

    await page.waitFor(`${button} && !${entryOfMenu}.classList.contains('hidden')`, { what: 'the entries that install CSEntry Web' });

    assert.equal(await persistCalls(), 0, 'the browser was not asked to keep the storage when the page loaded');

    await page.clickElement(button);
    await page.waitFor(`window.prompted === 1 && !( ${button} ) && ${entryOfMenu}.classList.contains('hidden')`, { what: 'the browser\'s question, and the entries to go away' });

    assert.equal(await page.evaluate(`${PWA}.then(pwa => pwa.canInstall())`), false, 'an offer is used once');

    // the operator agreed: now there is a reason to ask the browser to keep the storage
    await page.waitFor(`window.persistCalls === 1`, { what: 'the request to keep the storage' });

    await page.evaluate(`window.dispatchEvent(new Event('appinstalled'))`);
    await page.waitFor(`window.installed === 1`, { what: 'the news that CSEntry Web was installed' });

    assert.equal(await page.evaluate(`${PWA}.then(pwa => pwa.isStandalone())`), false, 'this is a tab of the browser');
    assert.deepEqual(unexpected(), []);
});

await step('says in "About" what is kept and what the browser stores', async () => {
    await clickMenu('Help', 'about');
    await page.waitFor(`${ROOT}.querySelector('.cs-overlay .cs-dialog')`, { what: 'the window' });

    const text = await windowText();

    assert.match(text, new RegExp(`Kept for starting without a network: version ${list.version}, ${list.files.length} files\\.`));
    assert.match(text, /The browser's storage for this site: \d+(\.\d+)? (MB|KB|bytes) used\. The browser (has promised not to clear it|may clear it when the device runs short of space)\./);

    await clickButton('OK', '.cs-overlay');
    await page.waitFor(`!${ROOT}.querySelector('.cs-overlay')`, { what: 'the window to close' });
});

await step('installs an application, and asks the browser to keep its storage now that there is something to lose', async () => {
    const before = await persistCalls();

    await page.clickElement(cardButton('SimpleCAPI', 'Install'));
    await page.waitFor(cardButton('Simple CAPI', 'Open'), { timeout: 60000, what: 'the application to be installed' });

    assert.equal(await persistCalls(), before + 1);

    await page.clickElement(cardButton('Second', 'Install'));
    await page.waitFor(cardButton('Second', 'Open'), { timeout: 60000, what: 'the second application to be installed' });
});

await step('a page of an application gets the files of the engine, and what the engine does not have from the server', async () => {
    await page.clickElement(cardButton('Simple CAPI', 'Open'));
    await toList();

    let count = arrived.length;

    const listing = await enterCase('11', 'pia', 'soto', async () => {
        count = arrived.length;

        assert.deepEqual(await askFromApplicationPage(), [404, 200]);
        assert.deepEqual(arrivedSince(count), ['GET /no-such-file.js', 'GET /api/applications'], 'what arrived at the server meanwhile');

        count = arrived.length;
    });

    assert.deepEqual(listing.cases, ['Household #11 | Head: PIA SOTO']);

    // the pages of the application and what they loaded were answered in the browser
    assert.deepEqual(arrivedSince(count), [], 'what arrived at the server during the case');
    assert.deepEqual(unexpected(NO_SUCH_FILE), []);
});

await step('without the server: the page starts and shows the applications of this device', async () => {
    await stopServer();
    await loadAgain();

    // (the page says it once the service worker has answered what it keeps)
    await page.waitFor(`/CSEntry Web starts without a network on this device\\./.test(${ROOT}.querySelector('.cs-library').innerText)`, { what: 'the page to say that it starts without a network' });

    const text = await libraryText();

    assert.match(text, /Simple CAPI/);
    assert.match(text, /The server's applications cannot be listed/);
    assert.ok(await page.evaluate(`!!( ${cardButton('Simple CAPI', 'Open')} )`), 'the application can be opened');

    assert.equal(( await workers() ).controlled, true);
    assert.equal(await persistCalls(), 0);

    // the page and everything that it loaded came from the service worker
    assert.deepEqual(unexpected(NO_SERVER), []);
});

await step('without the server: opens the application, takes a case with the keyboard and saves it', async () => {
    await page.clickElement(cardButton('Simple CAPI', 'Open'));

    const before = await settle(current => current.phase === 'listing', 'the list of cases');

    assert.deepEqual(before.cases, ['Household #11 | Head: PIA SOTO'], 'the case of before is there');
    assert.equal(await persistCalls(), 1, 'opening an application asks the browser to keep the storage');

    // (the engine's files are there without a network)
    const listing = await enterCase('21', 'ana', 'diaz', async () => assert.deepEqual(await askFromApplicationPage(), ['TypeError', 'TypeError']));

    assert.deepEqual(listing.cases, ['Household #11 | Head: PIA SOTO', 'Household #21 | Head: ANA DIAZ']);
    assert.deepEqual(unexpected(NO_SUCH_FILE, NO_SERVER), []);
});

await step('without the server: the case is there after the page was loaded again', async () => {
    await loadAgain();
    await page.clickElement(cardButton('Simple CAPI', 'Open'));

    const listing = await settle(current => current.phase === 'listing', 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #11 | Head: PIA SOTO', 'Household #21 | Head: ANA DIAZ']);
    assert.deepEqual(unexpected(NO_SERVER), []);
});

await step('without the server: a new engine starts, with the applications and the data', async () => {
    await page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { what: 'the files to be saved in the browser' });

    asked.clear();

    // what the page does when the engine has failed (test/browser/smoke.mjs makes an engine fail)
    await page.evaluate(`(() => {
        const view = ${VIEW};

        window.engineBefore = view.session;
        view._restartEngine('The test asked for a new engine.');
    })()`);

    await page.waitFor(`${VIEW}.session && ${VIEW}.session !== window.engineBefore && ${LIBRARY}`, { timeout: 90000, what: 'the library, with a new engine' });

    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-library [role=alert]')?.innerText ?? ''`), /The test asked for a new engine\./);

    // it is made of the files that the page has loaded for the one before
    assert.deepEqual([...asked.values()].filter(request => /\/CSPro\./.test(request.url)), []);

    await page.clickElement(cardButton('Simple CAPI', 'Open'));

    const listing = await settle(current => current.phase === 'listing', 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #11 | Head: PIA SOTO', 'Household #21 | Head: ANA DIAZ']);

    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');

    assert.deepEqual(unexpected(NO_SERVER), []);
});

// what the page says about an application that a newer CSPro compiled
const TOO_NEW = /This application was compiled by a newer CSPro than this CSEntry Web can run\. There may be a newer CSEntry Web: on the start page, choose "Check for an update"\./;

const notices = () => page.evaluate(`[...${ROOT}.querySelectorAll('.cs-library .pwa-notice')].map(notice => notice.innerText.replace(/\\s+/g, ' ').trim())`);

const problemOfLibrary = () => page.evaluate(`${ROOT}.querySelector('.cs-library [role=alert]')?.innerText ?? ''`);

// what had arrived when the server was started again
let serverIsBack = 0;

await step('the server is back, and has an application anew, from a newer CSPro: the update is not taken, and the version on the device runs', async () => {
    fs.writeFileSync(secondProgram, newerProgram);

    // (asked too early, and then once more)
    await clickButton('Ask again', '.cs-library');
    await page.waitFor(LIBRARY, { what: 'the start screen to say that the server does not answer' });

    serverIsBack = arrived.length;
    await startServer(webDirectory);
    await clickButton('Ask again', '.cs-library');
    await page.clickElement(cardButton('Second', 'Update'));
    await page.waitFor(`${ROOT}.querySelector('.cs-library .pwa-notice button')`, { timeout: 60000, what: 'the offer to look for an update' });

    const problem = await problemOfLibrary();

    assert.match(problem, /^Installing Second did not work\. This CSEntry Web does not run Second\.pen\. The version on this device was not changed\.\n\n/);
    assert.match(problem, TOO_NEW);
    assert.ok(await page.evaluate(`!!( ${cardButton('Second', 'Update')} )`), 'the update is still offered');

    await page.clickElement(cardButton('Second', 'Open'));
    await toList();
    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');

    assert.deepEqual(await notices(), [], 'the application that was opened has nothing to do with it');

    // (the start page had asked for the server's list before the server was back)
    assert.deepEqual(unexpected(NO_SERVER), []);
});

/** The engine refuses the application that a newer CSPro compiled: the page explains it, then shows the start screen. */
async function refuseApplication() {
    await page.evaluate(`( bytes => ${VIEW}.session.writeFile('/CSPro/csentry/Second/Second.pen', bytes) )(Uint8Array.from(atob('${Buffer.from(newerProgram).toString('base64')}'), character => character.charCodeAt(0)))`);

    await page.clickElement(cardButton('Second', 'Open'));
    await page.waitFor(`${ROOT}.querySelector('.cs-overlay .cs-dialog')`, { what: 'the message about the application' });

    const text = await windowText();

    assert.match(text, TOO_NEW);
    assert.match(text, /The engine said: This application was compiled using a newer version of the software \(serializer 820001\.3\) than .+ can run \(serializer 820001\.\d+\)/);

    await clickButton('OK', '.cs-overlay');
    await page.waitFor(`${ROOT}.querySelector('.cs-library .pwa-notice button')`, { what: 'the offer to look for an update' });

    // the start screen still says it when the window is closed
    const line = await problemOfLibrary();

    assert.match(line, /^Second\.pff could not be opened\. /);
    assert.match(line, TOO_NEW);
}

await step('the engine refuses such an application: asked for an update, the page says that CSEntry Web is up to date', async () => {
    await refuseApplication();

    assert.match(( await notices() ).join('\n'), /A newer CSPro compiled that application than the engine of this CSEntry Web, CSPro \d+\.\d+.*, can run\./);

    await clickButton('Check for an update', '.cs-library .pwa-notice');
    await page.waitFor(`/CSEntry Web is up to date\\./.test(${ROOT}.querySelector('.cs-library .pwa-notice .detail')?.innerText ?? '')`, { timeout: 60000, what: 'the answer' });

    assert.match(( await notices() ).join('\n'), /CSEntry Web is up to date\. The engine on the server, CSPro \d+\.\d+.*, is older than the CSPro that compiled the application/);
    assert.deepEqual(await workers(), { active: 'activated', waiting: null, installing: null, controlled: true, caches: [`csentry-web-${list.version}`] });

    // (the browser looks by itself, too, some time after a page was opened: when that is at the same moment, the server is asked once for both)
    assert.ok(arrived.slice(serverIsBack).includes('GET /sw.js'), 'the browser asked the server for the service worker');
    assert.deepEqual(unexpected(), []);
});

// the file of the web application that the next versions change
const original = fs.readFileSync(path.join(webDirectory, CHANGED_FILE), 'utf8');
const oldVersion = list.version;

await step('the server has a new version: the page finds it; it waits, and the page goes on with the old files, also when it is loaded again', async () => {
    await stopServer();

    // (a copy: the web folder itself is not changed)
    fs.cpSync(webDirectory, changedWebDirectory, { recursive: true });
    fs.writeFileSync(path.join(changedWebDirectory, CHANGED_FILE), original + CHANGE);

    await startServer(changedWebDirectory);

    list = await listOfflineFiles(changedWebDirectory);

    assert.notEqual(list.version, oldVersion);

    await clickButton('Check for an update', '.cs-library .pwa-notice');
    await page.waitFor(`[...${ROOT}.querySelectorAll('.cs-library .pwa-notice button')].some(button => button.textContent.trim() === 'Restart to update')`, { timeout: 120000, what: 'the notice of the new version' });

    // (there is nothing more to look for)
    assert.match(( await notices() ).join('\n'), /A new version of CSEntry Web was found\. Restart to update, and then open the application again\.\nA new version of CSEntry Web is ready\./);

    // the new version has all its files and waits; the old one still answers the page
    assert.deepEqual(await workers(), { active: 'activated', waiting: 'installed', installing: null, controlled: true, caches: [`csentry-web-${oldVersion}`, `csentry-web-${list.version}`].sort() });
    assert.equal(( await kept() ).status, 'update-waiting');
    assert.equal(( await kept() ).version, oldVersion);
    assert.equal(await fileOfPage(CHANGED_FILE), original, 'the page gets the old file');

    // loading the page again does not change that: nothing but the operator starts the new version
    await loadAgain();
    await page.waitFor(`[...${ROOT}.querySelectorAll('.cs-library .pwa-notice button')].some(button => button.textContent.trim() === 'Restart to update')`, { what: 'the notice of the new version, after the page was loaded again' });

    assert.equal(await fileOfPage(CHANGED_FILE), original, 'the page still gets the old file');
    assert.equal(( await workers() ).waiting, 'installed');
    assert.equal(( await kept() ).version, oldVersion);
    assert.deepEqual(unexpected(), []);
});

await step('"Restart to update" loads the page again with the new files, and what the old version kept is removed', async () => {
    await page.evaluate(`window.notLoadedAgain = true`);
    await clickButton('Restart to update', '.cs-library .pwa-notice');
    await page.waitFor(`!window.notLoadedAgain && ${LIBRARY}`, { timeout: 90000, what: 'the page to be loaded again' });

    assert.equal(await fileOfPage(CHANGED_FILE), original + CHANGE, 'the page gets the new file');

    await page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'ready')`, { what: 'the page to know what is kept' });

    assert.deepEqual(await kept(), { status: 'ready', version: list.version, files: list.files.length, complete: true, keeping: false, problem: null, endsWithUpdate: false, nextIsComplete: false });
    assert.deepEqual(await workers(), { active: 'activated', waiting: null, installing: null, controlled: true, caches: [`csentry-web-${list.version}`] });
    assert.deepEqual(await notices(), []);

    // the applications and the data are as they were
    await page.clickElement(cardButton('Simple CAPI', 'Open'));

    const listing = await settle(current => current.phase === 'listing', 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #11 | Head: PIA SOTO', 'Household #21 | Head: ANA DIAZ']);

    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');

    assert.deepEqual(unexpected(), []);
});

/** The files of the engine as a page asks for them that came from the server although a worker was there. */
const ENGINE_FROM_SERVER = ['GET /CSPro.js?network', 'GET /CSPro.wasm?network', 'GET /CSPro.data?network'];

await step('loaded with shift + reload, the page has all of its files from the server, also the engine that it starts later; opened again, it is the kept version', async () => {
    const before = list.version;
    let count = arrived.length;

    // the server has the next version, and nobody has looked for it
    fs.writeFileSync(path.join(changedWebDirectory, CHANGED_FILE), original + CHANGE.repeat(2));

    await page.evaluate(`window.notLoadedAgain = true`);
    await page.reload({ ignoreCache: true });
    await page.waitFor(`!window.notLoadedAgain && ${LIBRARY}`, { timeout: 90000, what: 'the library after shift + reload' });

    const fromServer = arrived.slice(count);

    for( const line of ['GET /', 'GET /components/csentry-mfc-view/index.js', `GET /${CHANGED_FILE}`, ...ENGINE_FROM_SERVER] )
        assert.ok(fromServer.includes(line), `${line} came to the server: ${JSON.stringify(fromServer)}`);

    // an engine that this page starts later is made of the same files
    count = arrived.length;

    await page.evaluate(`(() => {
        const view = ${VIEW};

        window.engineBefore = view.session;
        view._restartEngine('The test asked for a new engine.');
    })()`);

    await page.waitFor(`${VIEW}.session && ${VIEW}.session !== window.engineBefore && ${LIBRARY}`, { timeout: 90000, what: 'the library, with a new engine' });

    for( const line of ENGINE_FROM_SERVER )
        assert.ok(!arrived.slice(count).includes(line), `${line} came to the server for the second engine`);

    // the worker answers this page too, for the pages of applications, and finds the new version by itself
    await page.waitFor(`[...${ROOT}.querySelectorAll('.cs-library .pwa-notice button')].some(button => button.textContent.trim() === 'Restart to update')`, { timeout: 60000, what: 'the notice of the new version' });

    list = await listOfflineFiles(changedWebDirectory);

    assert.notEqual(list.version, before);
    assert.deepEqual(await workers(), { active: 'activated', waiting: 'installed', installing: null, controlled: true, caches: [`csentry-web-${before}`, `csentry-web-${list.version}`].sort() });

    // opened as usual, the page is the kept version again, engine and all
    count = arrived.length;

    await loadAgain();

    assert.deepEqual(arrivedSince(count).filter(line => !line.startsWith('GET /api/')), []);
    assert.equal(await fileOfPage(CHANGED_FILE), original + CHANGE);

    // and then the operator takes the new one
    await page.waitFor(`[...${ROOT}.querySelectorAll('.cs-library .pwa-notice button')].some(button => button.textContent.trim() === 'Restart to update')`, { what: 'the notice of the new version' });
    await page.evaluate(`window.notLoadedAgain = true`);
    await clickButton('Restart to update', '.cs-library .pwa-notice');
    await page.waitFor(`!window.notLoadedAgain && ${LIBRARY}`, { timeout: 90000, what: 'the page to be loaded again' });

    assert.equal(await fileOfPage(CHANGED_FILE), original + CHANGE.repeat(2));
    await page.waitFor(`${PWA}.then(pwa => pwa.getState().status === 'ready')`, { what: 'the page to know what is kept' });
    assert.deepEqual(unexpected(), []);
});

await step('a file is missing from what is kept: the page comes from the server as a whole, and what is missing is kept again', async () => {
    const cacheName = `csentry-web-${list.version}`;

    assert.equal(await page.evaluate(`caches.open(${JSON.stringify(cacheName)}).then(cache => cache.delete('/${CHANGED_FILE}'))`), true);

    const count = arrived.length;

    await loadAgain();

    // no file of the page is the kept one: the server could have another version by now
    const fromServer = arrived.slice(count).map(line => line.replace(/\?network$/, ''));
    const missing = list.files.map(file => file.url).filter(url => /^\/$|\.(js|wasm|data)$/.test(url) && !fromServer.includes(`GET ${url}`));

    assert.deepEqual(missing, [], 'what did not come from the server');

    // and the file is kept again, so the next start does not need the server
    await page.waitFor(`${PWA}.then(pwa => pwa.getState().complete)`, { timeout: 60000, what: 'the missing file to be kept' });
    assert.equal(await page.evaluate(`caches.open(${JSON.stringify(cacheName)}).then(cache => cache.match('/${CHANGED_FILE}')).then(response => response.text())`), original + CHANGE.repeat(2));

    await stopServer();
    await loadAgain();

    assert.ok(await page.evaluate(`!!( ${cardButton('Simple CAPI', 'Open')} )`), 'the application can be opened');
    assert.deepEqual(unexpected(NO_SERVER), []);

    // the server is back: the start screen is asked to look again
    await startServer(changedWebDirectory);
    await clickButton('Ask again', '.cs-library');
    await page.waitFor(cardButton('SimpleCAPI', 'Install again'), { what: 'the applications of the server' });
    assert.deepEqual(unexpected(), []);
});

await step('a new version whose file is not what its list says is not installed; it is when the server has settled', async () => {
    const current = list.version;
    const count = arrived.length;

    // the server is being updated: its list is of the new file already, and it still sends another one
    answerInstead = (request, response) => {
        if( request.url !== `/${CHANGED_FILE}` )
            return false;

        response.writeHead(200, { 'Content-Type': 'application/javascript; charset=UTF-8', 'Cache-Control': 'no-cache' });
        response.end(original + CHANGE.repeat(2) + '\n// not the file of the list\n');

        return true;
    };

    fs.writeFileSync(path.join(changedWebDirectory, CHANGED_FILE), original + CHANGE.repeat(3));

    const next = await listOfflineFiles(changedWebDirectory);

    assert.notEqual(next.version, current);

    /** Looks for the new version, and says what is to come of it. (When the browser had begun to look before, by itself, the look of the page is that one.) */
    const checkForUpdate = async expected => {
        let outcome = null;

        for( let attempt = 0; attempt < 3 && !isDeepStrictEqual(outcome, expected); ++attempt )
            outcome = await page.evaluate(`${PWA}.then(pwa => pwa.checkForUpdate()).then(found => ({ found }), error => ({ problem: error.message }))`);

        assert.deepEqual(outcome, expected);
    };

    await checkForUpdate({ problem: 'A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.' });
    assert.ok(arrived.slice(count).includes(`GET /${CHANGED_FILE}`), 'the new version asked for the file');

    // it is not installed, and the version before goes on; what has arrived of it stays for the next attempt
    await page.waitFor(`navigator.serviceWorker.getRegistration().then(registration => !registration.installing && !registration.waiting)`, { what: 'the new version to be given up' });

    assert.deepEqual(await workers(), { active: 'activated', waiting: null, installing: null, controlled: true, caches: [`csentry-web-${current}`, `csentry-web-${next.version}`].sort() });
    assert.deepEqual(await kept(), { status: 'ready', version: current, files: list.files.length, complete: true, keeping: false, problem: null, endsWithUpdate: false, nextIsComplete: false });
    assert.equal(await fileOfPage(CHANGED_FILE), original + CHANGE.repeat(2));
    assert.deepEqual(await notices(), []);

    // the server has settled: the next look finds the new version, and it is kept; what had arrived before that file
    // (the list is gone through in its order) is not asked for again
    answerInstead = null;

    const settled = arrived.length;

    await checkForUpdate({ found: true });
    assert.deepEqual(arrivedSince(settled), next.files.slice(next.files.findIndex(file => file.url === `/${CHANGED_FILE}`)).map(file => `GET ${file.url}`));
    assert.deepEqual(await workers(), { active: 'activated', waiting: 'installed', installing: null, controlled: true, caches: [`csentry-web-${current}`, `csentry-web-${next.version}`].sort() });
    assert.equal(await fileOfPage(CHANGED_FILE), original + CHANGE.repeat(2), 'the page goes on with the files that it has');
    assert.deepEqual(unexpected(), []);
});

// what the browser reports when the test asks for a page of an engine that does not exist
const NO_SUCH_ENGINE_PAGE = /^(404|\[browser\] Failed to load resource: the server responded with a status of 404 \(.*\)) http:\/\/localhost:\d+\/e\/none\/page\.html$/;

await step('a browser that came when the server had no list keeps CSEntry Web from the next visit on, once the server has one', async () => {
    const first = page;
    const current = await listOfflineFiles(changedWebDirectory);

    // (the server of this test always has a list; for a while it says that it has none, as a
    // plain web server does whose folder has no sw-files.js)
    answerInstead = (request, response) => {
        if( request.url !== '/sw-files.js' )
            return false;

        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not found');

        return true;
    };

    page = await launchChrome({ profileDirectory: path.join(temporaryDirectory, 'profile-2') });
    browsers.push(page);

    await page.goto(address);
    await page.waitFor(LIBRARY, { timeout: 120000, what: 'the start screen in the second browser' });
    await page.waitFor(`${PWA}.then(pwa => pwa.getState().status !== 'unknown')`, { what: 'the page to know what is kept' });

    const nothingKept = { active: 'activated', waiting: null, installing: null, controlled: true, caches: [] };

    assert.deepEqual(await kept(), { status: 'online-only', version: null, files: 0, complete: false, keeping: false, problem: 'no-list', endsWithUpdate: false, nextIsComplete: false });
    assert.deepEqual(await workers(), nothingKept);
    assert.match(await libraryText(), /CSEntry Web needs its server to start: the server gave no list of the files to keep\./);

    // The server has the list now. The browser does not ask for it by itself: it looks for newer
    // copies only of what the worker loaded when it was installed, so it finds no update.
    answerInstead = null;

    const count = arrived.length;

    assert.equal(await page.evaluate(`${PWA}.then(pwa => pwa.checkForUpdate())`), false);
    assert.ok(arrived.slice(count).includes('GET /sw.js'), 'the browser looked for a new worker');
    assert.ok(!arrived.slice(count).includes('GET /sw-files.js'), 'and did not ask for the list');
    assert.deepEqual(await workers(), nothingKept);

    // The worker itself sees the list when the page starts the next time. The browser then installs another one, which has
    // it, and which takes over in the same visit: it is not a new version of CSEntry Web, and nobody has to start it again.
    await loadAgain();
    await page.waitFor(`${PWA}.then(pwa => pwa.getState().complete)`, { timeout: 180000, what: 'the files to be kept' });

    assert.deepEqual(await kept(), { status: 'ready', version: current.version, files: current.files.length, complete: true, keeping: false, problem: null, endsWithUpdate: false, nextIsComplete: false });
    assert.deepEqual(await workers(), { ...nothingKept, caches: [`csentry-web-${current.version}`] });
    assert.match(await libraryText(), /CSEntry Web starts without a network on this device\./);
    assert.doesNotMatch(await libraryText(), /new version/);

    // (it answers for the pages of applications)
    assert.equal(await page.evaluate(`fetch('/e/none/page.html').then(response => response.text())`), 'CSEntry has no such page.');

    // and it stays that way
    await loadAgain();
    await page.waitFor(`${PWA}.then(pwa => pwa.getState().status !== 'unknown')`, { what: 'the page to know what is kept' });

    assert.deepEqual(await kept(), { status: 'ready', version: current.version, files: current.files.length, complete: true, keeping: false, problem: null, endsWithUpdate: false, nextIsComplete: false });
    assert.deepEqual(unexpected(NO_SUCH_ENGINE_PAGE), []);
    assert.deepEqual(page.errors, [], 'exceptions in the second browser');

    page = first;
});

await step('nothing else failed in the page along the way', async () => {
    assert.deepEqual(page.errors, [], 'exceptions in the page or in the pages of the engine');
    assert.equal(fs.readFileSync(path.join(webDirectory, CHANGED_FILE), 'utf8'), original, 'the web folder is as it was');
});

console.log(failed ? '\nFAILED' : `\nAll ${stepCount} steps passed.`);

await finish(failed ? 1 : 0);
