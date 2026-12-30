#!/usr/bin/env node
// What happens to the applications and the data when something is wrong with the browser's storage,
// or somebody opens CSEntry Web twice, in a real browser.
//
//     npm run test:storage                          all of it
//     node test/browser/storage.mjs full silent     some of it, by the names below
//
//   tabs        A second tab waits, says so, and starts by itself when the first one is closed, with
//               what was entered there (at localhost, where the browser's locks do it).
//   http        The same at a plain http address of another computer: there a browser has no locks
//               and no service worker. And loading the page again never makes it wait for itself.
//   left        The first window is not closed but goes to another address, and the browser keeps its page
//               for the "Back" button: the second one starts all the same, and "Back" makes the first one wait.
//   passing     A window that waits goes to another address, and the browser keeps its page: the next
//               one starts all the same, at both kinds of address.
//   takenover   Another tab has got the files although this one works with them: this one says that
//               it does not save any more, and does not write over the other one's files.
//   full        The storage is full: the page says so and goes on, also with a new engine after the
//               engine has failed; it asks before it is left; once there is room, everything is saved.
//   silent      The browser does not answer: the page says so and goes on, and saves by itself when
//               the browser answers.
//   room        The browser first does not answer, and then says that its storage is full: the page then says
//               that. Removing an application makes room for what is not stored yet.
//   refused     The browser refuses to store the files for any other reason: the page names it and goes on, the
//               data can be downloaded, and "Try again" saves everything when the browser is well again.
//   notallowed  The browser is set to let the site save nothing: the page says so before anything is entered, and how to change that.
//   cleared     The stored files are deleted while the page is open: they are stored again, once, and the page says
//               so. Also when that happens in the middle of a save, or while the engine computes.
//   strict      Each save is one transaction, and the browser is asked to have it on the disk before it says
//               that it is done. When it refuses one of the files, none of them is stored.
//   earlier     What CSEntry Web stored when it still used Emscripten's IDBFS is there, and is used from then on.
//   start       The browser does not answer when CSEntry Web is opened, its storage or its locks: after a while
//               the page says what helps, and it starts by itself when the browser answers.
//   hidden      Another tab comes to the front in the middle of a case: what the engine holds in its memory is
//               stored at that moment, because a browser can give up a hidden page without another word.
//   leaving     The browser asks before the page goes away with a case that was changed, or with files of an
//               engine that failed which are not stored yet, and not when nothing would be lost.
//   damaged     A stored file that the browser cannot deliver: the start page names it, and the
//               application is opened without it only when the operator says so.
//   install     The server breaks off while an application is installed or updated: nothing is
//               installed, or the application stays as it was.
//   engine      A part of the engine cannot be loaded at the start: the page says which and why, and "Try
//               again" loads it, also from a server that does not say what kind of file the program is. Every
//               later engine of the page starts without the server.
//   failed      The engine fails: no window of it stays on the screen, and the page says what became of the
//               case that was open: there was none, it was a new one, or it was changed. The same when no
//               application is open, while one is being opened, and while the page itself asks the operator.
//   again       The engine fails, and the next one cannot be started: the page keeps what the browser has not
//               stored, says so (also when nobody can tell what is stored), and goes on with everything when "Try
//               again" works.
//
// As test/browser/smoke.mjs does, it starts a server of its own on a free port and headless Chromes
// (or Edges) with empty profiles; nothing of yours is touched. What the parts have in common, and how
// they are run, is in parts.mjs.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { numbersOf, Operator, ROOT, sleep, Suite, VIEW } from './parts.mjs';

/** The name under which the test's browser finds this computer, as if it were another one. */
const OTHER_NAME = 'lan.test';
const FLAGS_FOR_OTHER_NAME = [`--host-resolver-rules=MAP ${OTHER_NAME} 127.0.0.1 , MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1`];

// (without a service worker the pages of applications cannot be shown, and the page says so)
const NO_WORKER = /^\[warning\] \[CSEntry Web\] Error: CSEntry Web needs a secure address \(https, or localhost on this computer\) to show the pages of an application/;

// (for a picture that is opened by itself, the browser asks for an icon of the site)
const NO_ICON = /404 .*\/favicon\.ico$/;

const suite = new Suite({ name: 'storage', minutes: 30 });

const startBrowser = (name, options) => suite.startBrowser(name, options);
const quitBrowser = page => suite.quitBrowser(page);

suite.addApplication('Keep');
suite.offer('Trail');

/** The address of a file on the server that breaks off in the middle of it; null when none does. */
let breaksOffAt = null;

// what the console has when the browser did not store the files
const NOT_STORED = /^\[error\] (\[CSEntry Web\] the browser did not store the files: |\[engine\] The browser did not store the files: )/;

// ... and when the engine failed
const ENGINE_FAILED = /^\[error\] (\[engine\] The engine stopped because of an unexpected error: |\[CSEntry Web\] the engine ended: )/;


// --------------------------------------------------------------------------------------------------
// what goes wrong
// --------------------------------------------------------------------------------------------------

/**
 * The browser does not answer any more when it is to store files, until window.storageAnswers is true: another
 * connection of the page holds the storage with a transaction that goes on asking, so every other one waits.
 */
async function silenceStorage(operator) {
    await operator.evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open('/CSPro');

        window.storageAnswers = false;

        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const store = database.transaction(['FILE_DATA'], 'readwrite').objectStore('FILE_DATA');

            const ask = () => {
                if( window.storageAnswers )
                    database.close();

                else
                    store.count().onsuccess = ask;
            };

            ask();
            resolve();
        };

        // (the session gives up after half a minute; here after five seconds, to see "Saving…" first)
        const session = document.querySelector('csentry-mfc-view')?.session;

        if( session )
            session._saveTimeLimit = 5000;
    })`);
}

/**
 * The browser refuses to store files, until window.storageRefusal is null: it names the reason.
 * @param {number} [taken] how many files of each save it takes before it refuses the next one
 */
async function refuseToStore(operator, name, message, taken = 0) {
    await operator.evaluate(`{
        const { put } = IDBObjectStore.prototype;
        const counts = new WeakMap();

        window.storageRefusal = new DOMException(${JSON.stringify(message)}, ${JSON.stringify(name)});

        IDBObjectStore.prototype.put = function(...parameters) {
            const count = counts.get(this.transaction) ?? 0;

            if( window.storageRefusal && count >= ${taken} )
                throw window.storageRefusal;

            counts.set(this.transaction, count + 1);

            return put.apply(this, parameters);
        };
    }`);
}

/** Waits until the browser has everything that the page has. */
const allStored = page => page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { what: 'everything to be stored' });

/** Has every page that is opened from now on note what it writes to the storage, and how (see writesOf). */
async function watchWrites(page) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.writes = [];

        for( const method of ['put', 'delete'] ) {
            const write = IDBObjectStore.prototype[method];

            IDBObjectStore.prototype[method] = function(...parameters) {
                const path = ( method === 'put' ) ? parameters[1] : parameters[0];
                let written = window.writes.find(({ transaction }) => transaction === this.transaction);

                if( !written )
                    window.writes.push(written = { transaction: this.transaction, durability: this.transaction.durability, paths: [] });

                written.paths.push(path);

                return write.apply(this, parameters);
            };
        }` });
}

/** The paths that each transaction has written since the last time, once everything is stored. */
async function writesOf(operator) {
    await allStored(operator.page);

    return operator.evaluate('window.writes.splice(0).map(({ paths }) => paths)');
}

/** What the browser has stored of a file, as the next visit finds it, and not what the page has in its memory. */
async function storedFile(operator, file) {
    return Buffer.from(await operator.evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open('/CSPro');

        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const asking = database.transaction(['FILE_DATA']).objectStore('FILE_DATA').get(${JSON.stringify(file)});

            asking.onerror = () => reject(asking.error);
            asking.onsuccess = () => {
                database.close();
                resolve(btoa(Array.from(asking.result.contents, byte => String.fromCharCode(byte)).join('')));
            };
        };
    })`), 'base64');
}

/** Opens a page of the site that is not CSEntry Web. */
async function openOtherPage(page, address) {
    await page.goto(`${address}icons/icon.svg`);
    await page.waitFor(`location.pathname === '/icons/icon.svg' && document.readyState === 'complete'`, { what: 'another page of the site' });
}

/** What a file of SQLite answers to a question. */
async function askSqlite(file, sql) {
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(file);

    try {
        return database.prepare(sql).all();
    }

    finally {
        database.close();
    }
}

/**
 * The engine fails, as it does when there is a fault in its program. Returns the start screen, with the next engine.
 * @param {function(): Promise} [next] what the operator does then
 */
async function failNow(operator, next = null) {
    await operator.evaluate(`{
        window.failedEngine = ${VIEW}.session;
        void window.failedEngine.query('failForTests', 'trap').catch(() => { });
    }`);

    await next?.();
    await operator.page.waitFor(`${VIEW}.session !== null && ${VIEW}.session !== window.failedEngine`, { timeout: 60000, what: 'another engine to start' });

    return operator.settle(current => current.phase === 'library', 'the start screen, with a new engine');
}

/**
 * The operator loads the page again by mistake, and stays when the browser asks.
 * @param {string} [when] a condition in the page: this is done as soon as it holds
 * @returns {Promise<boolean>} whether the browser asked
 */
async function asksBeforeLeaving(operator, when = 'true') {
    operator.askedToStay = 0;
    operator.leaves = false;

    await operator.evaluate(`{
        const look = () => ( ${when} ) ? location.reload() : void setTimeout(look, 10);

        window.loadedBefore = true;
        setTimeout(look, 0);
    }`);

    for( const start = Date.now(); operator.askedToStay === 0; await sleep(60) ) {
        if( !( await operator.evaluate('window.loadedBefore === true').catch(() => true) ) )
            break;

        if( Date.now() - start > 60000 )
            throw new Error('The page neither goes away nor does the browser ask.');
    }

    operator.leaves = true;

    if( operator.askedToStay > 0 )
        assert.equal(await operator.evaluate('window.loadedBefore'), true, 'the page stayed');

    return operator.askedToStay > 0;
}


// --------------------------------------------------------------------------------------------------
// the parts
// --------------------------------------------------------------------------------------------------

/**
 * Two tabs at an address: the second one waits for the first.
 * @param {object} whatThePageHas what the browser gives a page of this address
 * @param {...RegExp} expected what is in the console of every page of this address
 */
async function twoTabs(say, name, address, options, whatThePageHas, ...expected) {
    const page = await startBrowser(name, options);
    const first = new Operator(page);

    await first.open(address);

    assert.deepEqual(await page.evaluate(`({ secure: isSecureContext, locks: 'locks' in navigator, worker: 'serviceWorker' in navigator })`), whatThePageHas);

    await first.install('Keep');
    await first.start('Keep');
    await first.enterCase(1, 'first tab');

    // --- the second tab, while the first one works
    const second = new Operator(await page.openTab());
    const waits = Date.now();

    await second.page.goto(address);

    const waiting = await second.waitFor(current => current.phase === 'waiting', 'the second tab to wait');

    say(`the second tab says after ${Date.now() - waits} ms that it waits`);
    assert.match(waiting.library, /CSEntry Web is already open in another tab or window of this browser\. Use that one\. When it is closed, CSEntry Web starts here by itself\./);
    assert.equal(await second.page.evaluate(`${VIEW}.session === null`), true, 'the second tab has no engine');

    // the first one goes on, and it is not told that anybody waits
    const listing = await first.enterCase(2, 'first tab again');

    assert.deepEqual(numbersOf(listing), [1, 2]);
    assert.equal(listing.warning, null);
    first.assertNothingElse(...expected);

    // --- the first one is closed: the second one starts, with what was entered in the first
    await second.page.evaluate('window.loadedBefore = true');

    const closed = Date.now();

    await page.evaluate(`setTimeout(() => window.close(), 0)`).catch(() => { });
    await Promise.race([page.send('Page.close').catch(() => { }), sleep(2000)]);
    await second.library(120000);

    say(`it starts ${Date.now() - closed} ms after the first one was closed`);

    // (it was loaded again first: the other tab could have updated CSEntry Web)
    assert.equal(await second.page.evaluate(`window.loadedBefore ?? false`), false);
    assert.equal(await second.page.evaluate(`sessionStorage.getItem('csentry-web.waited')`), null);

    assert.deepEqual(numbersOf(await second.start('Keep')), [1, 2]);
    assert.deepEqual(numbersOf(await second.enterCase(3, 'second tab')), [1, 2, 3]);

    // --- a page that is loaded again does not wait for itself
    for( let count = 0; count < 5; ++count ) {
        await second.loadAgain();
        await second.library();
    }

    assert.deepEqual(numbersOf(await second.start('Keep')), [1, 2, 3]);

    second.assertNothingElse(...expected);
    await quitBrowser(page);
}

// (the longest one first: the others run meanwhile)
const parts = {
    async full(say, address) {
        const page = await startBrowser('full');
        const operator = new Operator(page);
        const origin = new URL(address).origin;

        await operator.open(address);
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'there was room');

        assert.equal(( await operator.state() ).warning, null);

        // --- no room is left
        await page.waitFor(`import('/engine/pwa.js').then(pwa => pwa.getState().complete)`, { timeout: 120000, what: 'the files of CSEntry Web to be kept' });

        const { usage } = await page.send('Storage.getUsageAndQuota', { origin });

        await page.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: Math.floor(usage) });

        // (for half a minute after it has looked how much room is left, Chrome goes by what it found then)
        await sleep(31000);

        let { warning, unsaved, cases } = await operator.enterCase(2, 'there was none');

        assert.equal(cases.length, 2, 'the operator can go on');
        assert.equal(unsaved, true);
        assert.match(warning, /^The storage of this browser is full: what you enter is NOT being saved\. It is kept only while this page stays open, so do not close or reload it\. Make room on this device, then choose Try again\./);

        await operator.press('.cs-storage-warning', 'Try again');
        await operator.waitFor(current => current.status === 'The browser still does not store the files.', 'the answer to "Try again"');

        // --- the browser asks before the page is left
        assert.equal(await asksBeforeLeaving(operator), true, 'the browser asked whether to leave the page');

        // --- the engine fails: the new one goes on with everything that was entered
        const restarted = await failNow(operator);

        assert.match(restarted.warning, /^The storage of this browser is full/);
        assert.equal(restarted.unsaved, true);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);
        assert.deepEqual(numbersOf(await operator.enterCase(3, 'with the new engine')), [1, 2, 3]);

        // --- there is room again
        await page.send('Storage.overrideQuotaForOrigin', { origin });
        await operator.press('.cs-storage-warning', 'Try again');

        const saved = await operator.waitFor(current => current.warning === null, 'the warning to go');

        assert.equal(saved.status, 'Everything is saved in this browser again.');
        assert.equal(saved.unsaved, false);

        operator.askedToStay = 0;

        await operator.loadAgain();
        await operator.library();

        assert.equal(operator.askedToStay, 0, 'the browser did not ask when everything was saved');
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2, 3]);

        operator.assertNothingElse(NOT_STORED, ENGINE_FAILED);
        await quitBrowser(page);
    },

    tabs(say, address) {
        return twoTabs(say, 'tabs', address, { }, { secure: true, locks: true, worker: true });
    },

    http(say, address) {
        return twoTabs(say, 'http', address.replace('localhost', OTHER_NAME), { flags: FLAGS_FOR_OTHER_NAME }, { secure: false, locks: false, worker: false }, NO_WORKER);
    },

    async left(say, address) {
        const page = await startBrowser('left');
        const first = new Operator(page);

        await first.open(address);
        await first.prepareKeep();

        const second = new Operator(await page.openTab());

        await second.page.goto(address);
        await second.waitFor(current => current.phase === 'waiting', 'the second window to wait');
        await second.evaluate('window.loadedBefore = true');

        const left = Date.now();

        await page.goto(`${address}icons/icon.svg`);
        await second.library(120000);

        say(`the second window starts ${Date.now() - left} ms after the first one went to another address`);
        assert.deepEqual(numbersOf(await second.start('Keep')), [1]);

        await page.evaluate('history.back()');
        await first.waitFor(current => current.phase === 'waiting', 'the first window to wait');

        assert.deepEqual(numbersOf(await second.enterCase(2, 'in the second')), [1, 2]);
        assert.equal(( await second.state() ).unsaved, false);

        first.assertNothingElse(NO_ICON);
        second.assertNothingElse();

        await quitBrowser(page);
    },

    async passing(say, address) {
        const page = await startBrowser('passing', { flags: FLAGS_FOR_OTHER_NAME });

        await Promise.all([address, address.replace('localhost', OTHER_NAME)].map(async site => {
            const first = new Operator(await page.openTab());

            await first.open(site);

            const second = new Operator(await page.openTab());

            await second.page.goto(site);
            await second.waitFor(current => current.phase === 'waiting', 'the second window to wait');

            const third = new Operator(await page.openTab());

            await third.page.goto(site);
            await third.waitFor(current => current.phase === 'waiting', 'the third window to wait');

            // the second one has asked before the third one, and the browser keeps its page
            await second.page.goto(`${site}icons/icon.svg`);

            const closed = Date.now();

            await first.page.close();
            await third.library(120000);

            say(`${new URL(site).hostname}: the third window starts ${Date.now() - closed} ms after the first one was closed`);

            await second.page.evaluate('history.back()');
            await second.waitFor(current => current.phase === 'waiting', 'the second window to wait again');

            assert.equal(( await third.state() ).phase, 'library');
            second.assertNothingElse(NO_WORKER, NO_ICON);
            third.assertNothingElse(NO_WORKER);
        }));

        await quitBrowser(page);
    },

    async takenover(say, address) {
        const page = await startBrowser('takenover');
        const first = new Operator(page);

        await first.open(address);
        await first.install('Keep');
        await first.start('Keep');
        await first.enterCase(1, 'before');

        // a second tab whose browser has no locks: nothing tells it that the first one works with the files
        const second = new Operator(await page.openTab());

        await second.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined });` });
        await second.open(address);

        assert.deepEqual(numbersOf(await second.start('Keep')), [1]);
        assert.deepEqual(numbersOf(await second.enterCase(2, 'in the second')), [1, 2]);
        assert.equal(( await second.state() ).unsaved, false);

        // the first one goes on, and learns it when it saves
        const { warning, unsaved, cases } = await first.enterCase(3, 'in the first');

        assert.match(warning, /^CSEntry Web was opened in another tab or window of this browser, which has the files now: what you enter HERE is NOT being saved any more\./);
        assert.doesNotMatch(warning, /Try again/);
        assert.equal(unsaved, true);
        assert.equal(cases.length, 2);
        first.assertNothingElse(NOT_STORED);

        // nothing of it got into the stored files
        await second.loadAgain();
        await second.library();

        assert.deepEqual(numbersOf(await second.start('Keep')), [1, 2]);
        second.assertNothingElse();

        await quitBrowser(page);
    },

    async silent(say, address) {
        const page = await startBrowser('silent');
        const operator = new Operator(page);

        await operator.open(address);
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'before');

        await silenceStorage(operator);

        const entering = operator.enterCase(2, 'meanwhile');

        await operator.waitFor(current => current.status === 'Saving…', 'the page to say that it is saving');

        const { warning, unsaved, status } = await operator.waitFor(current => current.warning !== null, 'the warning');

        assert.match(warning, /^This browser does not answer when it is to store files: what you enter is NOT being saved\. .*It is saved as soon as the browser answers\./);
        assert.doesNotMatch(warning, /Try again/);
        assert.equal(unsaved, true);
        assert.equal(status, '', 'the page no longer says that it is saving');

        // the operator goes on
        assert.deepEqual(numbersOf(await entering), [1, 2]);
        assert.deepEqual(numbersOf(await operator.enterCase(3, 'still silent')), [1, 2, 3]);

        // --- the browser answers: everything is saved without anybody's doing
        await page.evaluate('window.storageAnswers = true');
        await operator.waitFor(current => current.warning === null && !current.unsaved, 'everything to be saved');

        await operator.loadAgain();
        await operator.library();

        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2, 3]);
        operator.assertNothingElse(NOT_STORED);
        await quitBrowser(page);
    },

    async room(say, address) {
        const MEGABYTE = 1024 * 1024;

        suite.addApplication('Old', { 'pictures.bin': randomBytes(8 * MEGABYTE) });

        const page = await startBrowser('room', { flags: FLAGS_FOR_OTHER_NAME });
        const operator = new Operator(page);

        // (an address without a service worker: nothing but the applications is in the storage of the site)
        const site = address.replace('localhost', OTHER_NAME);

        await page.send('Storage.overrideQuotaForOrigin', { origin: new URL(site).origin, quotaSize: 20 * MEGABYTE });
        await operator.open(site);
        await operator.install('Old');
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'there was room');

        // --- a large file, for which there is no room; but the browser does not answer at first
        await silenceStorage(operator);
        await page.evaluate(`(() => {
            const photos = new Uint8Array(14 * ${MEGABYTE});

            for( let offset = 0; offset < photos.length; offset += 65536 )
                crypto.getRandomValues(photos.subarray(offset, offset + 65536));

            ${VIEW}.session.writeFile('/CSPro/csentry/Keep/photos.bin', photos);
            ${VIEW}.session.schedulePersist();
        })()`);

        const { warning: silent } = await operator.waitFor(current => current.warning !== null, 'the warning');

        assert.match(silent, /^This browser does not answer when it is to store files: /);
        assert.doesNotMatch(silent, /Try again/);

        await page.evaluate('window.storageAnswers = true');

        const { warning: full } = await operator.waitFor(current => !current.warning?.startsWith('This browser does not answer'),
                                                         'the warning to say what the browser answered');

        assert.match(full, /^The storage of this browser is full: .* Make room on this device, then choose Try again\. Try again$/);

        // --- room is made in the way that CSEntry Web itself has
        await operator.leave();
        await page.clickElement(operator.card('Old', 'Remove'));
        await operator.dialog('the question before removing');
        await operator.press('.cs-overlay', 'Remove');

        // (this message goes away after some seconds, and what the start page says stays)
        await operator.waitFor(current => current.status === 'Everything is saved in this browser again.', 'everything to be saved');

        const { library, warning, unsaved } = await operator.settle(current => /Old was removed/.test(current.library), 'the application to be removed');

        assert.match(library, /Old was removed\. /, 'the browser has stored the removal');
        assert.equal(warning, null);
        assert.equal(unsaved, false);

        await operator.loadAgain();
        await operator.library();

        assert.equal(await operator.hasCard('Old', 'Open'), false);
        assert.equal(await page.evaluate(`${VIEW}.session.viewFile('/CSPro/csentry/Keep/photos.bin').length`), 14 * MEGABYTE);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);

        operator.assertNothingElse(NOT_STORED, NO_WORKER);
        await quitBrowser(page);
    },

    async refused(say, address) {
        const page = await startBrowser('refused');
        const operator = new Operator(page);

        await operator.open(address);
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'stored');

        // (what Chrome says when it cannot write to the disk)
        await refuseToStore(operator, 'UnknownError', 'Internal error committing transaction.');

        const { warning, unsaved } = await operator.enterCase(2, 'only in this page');

        assert.equal(warning, 'This browser is NOT saving what you enter (Internal error committing transaction.). It is kept only while this page ' +
                              'stays open, so do not close or reload it. Choose Try again; if it keeps failing, the data can be downloaded from ' +
                              'the start page (Data…). Try again');
        assert.equal(unsaved, true);

        // --- what the warning advises: the data is downloaded, with the case that is not stored
        const downloads = await suite.downloads(page);

        await operator.leave();
        await page.clickElement(operator.card('Keep', 'Data…'));
        await operator.dialog('the list of the data files');
        await page.press('ArrowDown');
        await page.press('Enter');

        await suite.downloaded(downloads, 'Keep Data.csdb');

        const cases = await askSqlite(path.join(downloads, 'Keep Data.csdb'), 'select key from cases order by key');

        assert.deepEqual(cases.map(({ key }) => key), ['001', '002']);

        // --- and the browser is well again
        await page.evaluate('void ( window.storageRefusal = null )');
        await operator.press('.cs-storage-warning', 'Try again');
        await operator.waitFor(current => current.warning === null && !current.unsaved, 'everything to be saved');

        await operator.loadAgain();
        await operator.library();

        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);
        operator.assertNothingElse(NOT_STORED);
        await quitBrowser(page);
    },

    async notallowed(say, address) {
        for( const other of [false, true] ) {
            const name = `notallowed${other ? '-http' : ''}`;

            // ("Sites are not allowed to save data on your device" in the settings of Chrome, or a policy of the one who looks after the computer)
            const settings = path.join(suite.profileOf(name), 'Default', 'Preferences');

            fs.mkdirSync(path.dirname(settings), { recursive: true });
            fs.writeFileSync(settings, JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }));

            const page = await startBrowser(name, other ? { flags: FLAGS_FOR_OTHER_NAME } : { });
            const operator = new Operator(page);

            await page.goto(other ? address.replace('localhost', OTHER_NAME) : address);

            const { library } = await operator.waitFor(current => current?.phase === 'failed', 'the page to say that it cannot start', 120000);

            assert.match(library, /^CSEntry Web CSEntry Web could not start\. This browser is set not to let CSEntry Web save anything on this device, so applications and cases could not be kept\. Allow this address to save data \(site data, cookies\) in the settings of the browser, and load the page again\. \(.+\) Try again$/);

            operator.assertNothingElse(NO_WORKER, /^\[error\] \[CSEntry Web\] Error: This browser is set not to let CSEntry Web save anything/, /^\[warning\] The locks of the browser cannot be used: SecurityError/);
            await quitBrowser(page);
        }
    },

    async cleared(say) {
        const page = await startBrowser('cleared');
        const operator = new Operator(page);
        const site = await suite.serve();
        const program = '/CSPro/csentry/Keep/Keep.pen';
        const whatHappened = 'The browser had deleted the applications and data that it stored. They were still in this page, and were stored again.';

        /** The operator has the browser delete the data of the site. */
        const clear = () => page.send('Storage.clearDataForOrigin', { origin: new URL(site.url).origin, storageTypes: 'indexeddb' });

        /** Waits until the page has stored everything again and says so, and nothing else. */
        const storesAgain = async () => {
            await operator.waitFor(current => !current.unsaved && current.warning === null && current.status === whatHappened,
                                   'the page to store everything again');

            assert.ok(( await writesOf(operator) ).flat().includes(program), 'the program of the application was stored again');

            // (the next time, it has to say it anew)
            await page.evaluate(`void ( ${ROOT}.querySelector('#statusInfo').textContent = '' )`);
        };

        await watchWrites(page);
        await operator.open(site.url);
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'before');

        // --- nothing is being saved at that moment: the page notices it by itself
        await writesOf(operator);
        await clear();
        await storesAgain();

        // --- from then on only what changed is stored, as ever
        assert.deepEqual(numbersOf(await operator.enterCase(2, 'afterwards')), [1, 2]);

        const later = await writesOf(operator);

        assert.ok(later.length > 0, 'the second case was stored');
        assert.ok(!later.flat().includes(program), `everything was stored a second time: ${later.flat().join(', ')}`);

        // --- the operator is on the start page, which says it too
        await operator.leave();
        await writesOf(operator);
        await clear();
        await storesAgain();
        assert.ok(( await operator.state() ).library.includes(whatHappened), 'the start page says what happened');
        operator.assertNothingElse();

        // --- a save is on its way, and fails: the page says that it does not save, and soon afterwards what the reason was
        await silenceStorage(operator);
        await page.evaluate(`{
            const { session } = ${VIEW};

            session.writeFile('/CSPro/downloads/note.txt', 'on its way');
            void ( window.saving = session.persist().then(() => 'stored', () => 'refused') );
        }`);
        await clear();

        assert.equal(await page.evaluate('window.saving'), 'refused');
        await storesAgain();

        // --- The engine computes: the page hears of nothing before that is over, and then saves what the engine has
        // written. (Here the page waits for an answer of the server, which gives it when the data has been deleted.)
        site.answerInstead = (request, response) => {
            if( request.url !== '/computing' )
                return false;

            clear().then(() => response.end(), () => response.destroy());

            return true;
        };

        await page.evaluate(`{
            const request = new XMLHttpRequest();

            request.open('GET', '/computing', false);
            request.send();
            ${VIEW}.session.writeFile('/CSPro/downloads/note.txt', 'computed');
            ${VIEW}.session.schedulePersist();
        }`);
        await storesAgain();

        await operator.loadAgain();
        await operator.library();

        assert.equal(await page.evaluate(`${VIEW}.session.readTextFile('/CSPro/downloads/note.txt')`), 'computed');
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);
        operator.assertNothingElse(NOT_STORED);
        await quitBrowser(page);
    },

    async strict(say, address) {
        const page = await startBrowser('strict');
        const operator = new Operator(page);

        await watchWrites(page);
        await operator.open(address);
        await operator.install('Keep');
        await writesOf(operator);

        await page.evaluate(`(() => {
            const { session } = ${VIEW};

            for( const name of ['one', 'two', 'three'] )
                session.writeFile(\`/CSPro/downloads/\${name}.txt\`, name);

            session.remove('/CSPro/csentry/Keep/Keep.pff');

            return session.persist();
        })()`);

        const saves = await page.evaluate('window.writes.splice(0).map(({ durability, paths }) => ({ durability, paths: paths.sort() }))');

        assert.deepEqual(saves, [{
            durability: 'strict',
            paths: ['/CSPro/csentry/Keep', '/CSPro/csentry/Keep/Keep.pff',
                    '/CSPro/downloads', '/CSPro/downloads/one.txt', '/CSPro/downloads/three.txt', '/CSPro/downloads/two.txt']
        }]);

        operator.assertNothingElse();

        // --- the browser takes two of three files that belong together, and refuses the last one
        await refuseToStore(operator, 'UnknownError', 'Internal error committing transaction.', 2);

        const taken = await page.evaluate(`(async () => {
            const { session } = ${VIEW};

            for( const name of ['one', 'two', 'three'] )
                session.writeFile(\`/CSPro/downloads/\${name}.txt\`, name + ' of the next save');

            await session.persist().catch(() => { });

            return window.writes.splice(0).flatMap(({ paths }) => paths);
        })()`);

        assert.deepEqual(taken, ['/CSPro/downloads/one.txt', '/CSPro/downloads/two.txt']);

        for( const name of ['one', 'two', 'three'] )
            assert.equal(String(await storedFile(operator, `/CSPro/downloads/${name}.txt`)), name, 'the stored files are those of the save before');

        operator.assertNothingElse(NOT_STORED);
        await quitBrowser(page);
    },

    async earlier(say, address) {
        const page = await startBrowser('earlier');
        const operator = new Operator(page);

        await operator.open(address);
        await operator.prepareKeep();
        await allStored(page);

        // --- Another page of the site makes the same files into a database as IDBFS made it: with this version, this index,
        // and a record for each file and directory, but without one that says whose the files are.
        await openOtherPage(page, address);
        await page.evaluate(`(async () => {
            const done = request => new Promise((resolve, reject) => {
                request.onsuccess = request.oncomplete = () => resolve(request.result);
                request.onerror = request.onabort = () => reject(request.error);
            });

            const before = await done(indexedDB.open('/CSPro'));
            const files = before.transaction(['FILE_DATA']).objectStore('FILE_DATA');
            const [paths, records] = await Promise.all([done(files.getAllKeys()), done(files.getAll())]);

            before.close();
            await done(indexedDB.deleteDatabase('/CSPro'));

            const opening = indexedDB.open('/CSPro', 21);

            opening.onupgradeneeded = () => opening.result.createObjectStore('FILE_DATA').createIndex('timestamp', 'timestamp', { unique: false });

            const database = await done(opening);
            const storing = database.transaction(['FILE_DATA'], 'readwrite');

            paths.forEach((path, index) => {
                if( path.startsWith('/CSPro/') )
                    storing.objectStore('FILE_DATA').put(records[index], path);
            });

            await done(storing);
            database.close();
        })()`);

        // --- the operator goes on with it
        await operator.open(address);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);
        assert.deepEqual(numbersOf(await operator.enterCase(2, 'afterwards')), [1, 2]);

        await operator.loadAgain();
        await operator.library();
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);

        operator.assertNothingElse(NO_ICON);
        await quitBrowser(page);
    },

    async start(say, address) {
        const page = await startBrowser('start');
        const other = await suite.serve();

        // --- a page of the site that is not CSEntry Web holds the storage
        const before = new Operator(await page.openTab());

        await before.open(address);
        await before.prepareKeep();
        await before.page.close();

        const holder = new Operator(page);

        await openOtherPage(page, address);
        await silenceStorage(holder);

        const withoutStorage = new Operator(await page.openTab());

        await withoutStorage.page.goto(address);
        await withoutStorage.waitFor(current => current.phase === 'starting', 'the page to start');

        // --- and at another address the locks of the browser are silent
        const withoutLocks = new Operator(await page.openTab());

        await withoutLocks.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
            const { request } = LockManager.prototype;
            const waiting = [];

            LockManager.prototype.request = function(...parameters) {
                return new Promise((resolve, reject) => waiting.push(() => request.apply(this, parameters).then(resolve, reject)));
            };

            window.letLocksAnswer = () => {
                LockManager.prototype.request = request;
                waiting.forEach(answer => answer());
            };
        }` });

        await withoutLocks.page.goto(other.url);

        // --- a window that waits for its turn has another reason, and goes on to say it
        const waiting = new Operator(await page.openTab());

        await waiting.page.goto(address);
        await waiting.waitFor(current => current.phase === 'waiting', 'the third window to wait');

        const waitsSince = await waiting.evaluate('performance.now()');

        for( const operator of [withoutStorage, withoutLocks] ) {
            const { phase, library } = await operator.waitFor(current => /unusually long/.test(current.library), 'the page to say that this takes long', 60000);

            assert.equal(phase, 'starting');
            assert.match(library, /Starting the CSPro engine… This takes unusually long\. .* close all of its windows, start it again and open CSEntry Web again\. /);
            assert.match(library, / What this browser has stored stays as it is\.$/);
        }

        say(`the page says it ${Math.round(await withoutLocks.evaluate('performance.now()'))} ms after it was opened`);

        // (as long as the others took, and a little: it began to count before it said that it waits)
        await waiting.page.waitFor(`performance.now() > ${waitsSince + 22000}`, { timeout: 60000, what: 'the third window to have waited as long' });

        assert.match(( await waiting.state() ).library, /CSEntry Web is already open in another tab or window of this browser\. Use that one\./);
        await waiting.page.close();

        // --- the browser answers after all
        await holder.evaluate('window.storageAnswers = true');
        await withoutStorage.library();
        assert.deepEqual(numbersOf(await withoutStorage.start('Keep')), [1]);

        await withoutLocks.evaluate('letLocksAnswer()');
        await withoutLocks.library();

        withoutStorage.assertNothingElse();
        withoutLocks.assertNothingElse();
        await quitBrowser(page);
    },

    async hidden(say, address) {
        // (Chrome gives the program of a hidden page a low priority, which is next to nothing on a busy computer)
        const page = await startBrowser('hidden', { flags: ['--disable-renderer-backgrounding'] });
        const operator = new Operator(page);

        await operator.open(address);
        await operator.install('Trail');
        await operator.start('Trail');
        await operator.menu('Mode', 'addCase');
        await operator.fill('TRAIL_ID', '1');
        await operator.at('TRAIL_TEXT');

        // While a case is open, the engine keeps what happens in it (for the paradata log) in its own memory: so far
        // the stored log does not have it.
        const copy = path.join(suite.directory, 'hidden.cslog');

        const storedEvents = async () => {
            fs.writeFileSync(copy, await storedFile(operator, '/CSPro/csentry/Trail/Trail.cslog'));

            return ( await askSqlite(copy, 'select count(*) as number from event') )[0].number;
        };

        await allStored(page);

        const before = await storedEvents();

        // --- another tab of the same window comes to the front
        const { targetId } = await page.send('Target.createTarget', { url: 'about:blank' });

        await page.waitFor(`document.visibilityState === 'hidden'`, { what: 'the page to be hidden' });

        for( const start = Date.now(); await storedEvents() <= before; await sleep(100) ) {
            if( Date.now() - start > 60000 )
                throw new Error(`The page is hidden, and what happened in the open case is not stored: the log has ${before} events, as before.`);
        }

        // --- the operator comes back, and the case goes on
        await page.send('Target.closeTarget', { targetId });
        await page.waitFor(`document.visibilityState === 'visible'`, { what: 'the page to be seen again' });
        await operator.fill('TRAIL_TEXT', 'after a look at something else');
        await operator.at('TRAIL_ID');
        await page.press('Escape');

        assert.deepEqual(numbersOf(await operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases')), [1]);

        operator.assertNothingElse();
        await quitBrowser(page);
    },

    async leaving(say, address) {
        const page = await startBrowser('leaving');
        const operator = new Operator(page);

        await operator.open(address);
        await operator.install('Keep');
        await operator.start('Keep');

        // --- a case that was changed is only in this page
        await operator.beginCase(1);
        await allStored(page);

        assert.equal(await asksBeforeLeaving(operator), true, 'the browser asked with a case that was changed');
        assert.equal(( await operator.state() ).field, 'KEEP_TEXT', 'the case is still open');

        // --- it is saved: nothing would be lost
        await page.type('saved');
        await page.press('Enter');
        await operator.atField('KEEP_ID');
        await page.press('Escape');
        await operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
        await allStored(page);

        assert.equal(await asksBeforeLeaving(operator), false, 'the browser did not ask when everything was saved');

        // --- nor with a case that the operator only looks at
        await operator.library();
        await operator.start('Keep');
        await page.clickElement(`${ROOT}.querySelector('.cs-case')`, { count: 2 });
        await operator.atField('KEEP_ID');

        assert.equal(await asksBeforeLeaving(operator), false, 'the browser did not ask with a case in which nothing was changed');

        // --- The engine fails while the browser is slow to store what a page of the application wrote. Until the next
        // engine has it, it is only in what is left of the first one.
        await operator.library();
        await operator.start('Keep');
        await silenceStorage(operator);

        const isAsking = asksBeforeLeaving(operator, `${VIEW}.phase === 'starting'`);

        await page.evaluate(`{
            const { session } = ${VIEW};

            session.writeFile('/CSPro/csentry/Keep/report.txt', 'what a page wrote');
            session.schedulePersist();
            session.query('failForTests', 'trap').catch(() => { });
        }`);

        assert.equal(await isAsking, true, 'the browser asked while the next engine was being started');

        await page.evaluate('window.storageAnswers = true');
        await operator.library();
        await operator.waitFor(current => !current.unsaved, 'everything to be stored');

        assert.equal(await asksBeforeLeaving(operator), false, 'the browser did not ask when the next engine had stored everything');
        await operator.library();

        assert.equal(await page.evaluate(`${VIEW}.session.readTextFile('/CSPro/csentry/Keep/report.txt')`), 'what a page wrote');

        operator.assertNothingElse(NOT_STORED, ENGINE_FAILED);
        await quitBrowser(page);
    },

    async damaged(say, address) {
        let page = await startBrowser('damaged');
        let operator = new Operator(page);

        await operator.open(address);
        await operator.install('Keep');
        await operator.start('Keep');
        await operator.enterCase(1, 'before');

        // a large file of the application, which Chrome keeps in a file of its own
        await page.evaluate(`(() => {
            const picture = new Uint8Array(1024 * 1024);

            for( let offset = 0; offset < picture.length; offset += 65536 )
                crypto.getRandomValues(picture.subarray(offset, offset + 65536));

            ${VIEW}.session.writeFile('/CSPro/csentry/Keep/picture.jpg', picture);

            return ${VIEW}.session.persist();
        })()`);

        await quitBrowser(page);
        await page.whenGone();

        // --- that file gets lost
        const { port } = new URL(address);
        const folder = path.join(suite.profileOf('damaged'), 'Default', 'IndexedDB', `http_localhost_${port}.indexeddb.blob`);
        const large = !fs.existsSync(folder) ? [] :
                      fs.readdirSync(folder, { recursive: true }).map(name => path.join(folder, String(name))).filter(file => fs.statSync(file).isFile() && fs.statSync(file).size >= 1024 * 1024);

        if( large.length === 1 )
            fs.rmSync(large[0]);

        page = await startBrowser('damaged');
        operator = new Operator(page);

        // A browser that keeps large records in another way: here it does with this one what Chrome does when the
        // file is gone. It gives up the transaction that asks for the record.
        if( large.length !== 1 ) {
            say(`this browser keeps its large records in another way (${large.length} files): it is made not to deliver one`);

            await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
                const { get } = IDBObjectStore.prototype;

                IDBObjectStore.prototype.get = function(key) {
                    const request = get.call(this, key);

                    if( key === '/CSPro/csentry/Keep/picture.jpg' )
                        queueMicrotask(() => this.transaction.abort());

                    return request;
                };
            }` });
        }

        await operator.open(address);

        assert.match(( await operator.state() ).library, /A file that this browser has stored could not be read\. It was left as it is: \/CSPro\/csentry\/Keep\/picture\.jpg Close the browser completely and open CSEntry Web again/);

        // --- opening the application asks
        const question = async () => {
            await page.clickElement(operator.card('Keep', 'Open'));

            return ( await operator.waitFor(current => current.dialogs === 1, 'the question') ).dialog;
        };

        assert.match(await question(), /^Files that could not be read .*picture\.jpg.*If the application is opened without them, a new and empty data file can take the place of the stored one, whose cases are then lost\./);

        await operator.press('.cs-overlay', 'Do not open');
        await operator.library();
        await question();
        await operator.press('.cs-overlay', 'Open anyway');

        assert.deepEqual(numbersOf(await operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases')), [1]);

        // (asked once)
        await operator.leave();
        await operator.start('Keep');
        await operator.leave();

        // --- removing the application removes what is left of the file
        await page.clickElement(operator.card('Keep', 'Remove'));

        const removing = await operator.waitFor(current => current.dialogs === 1, 'the question before removing');

        assert.match(removing.dialog, /Files of it that the browser has stored but could not read will be removed too \(picture\.jpg\)\./);

        await operator.press('.cs-overlay', 'Remove');
        await operator.settle(current => /Keep was removed\./.test(current.library), 'the application to be removed');

        assert.doesNotMatch(( await operator.state() ).library, /could not be read/);

        await operator.loadAgain();

        assert.doesNotMatch(( await operator.library() ).library, /could not be read/);

        operator.assertNothingElse(/^\[error\] \[engine\] A file that the browser has stored could not be used: \/CSPro\/csentry\/Keep\/picture\.jpg /);
        await quitBrowser(page);
    },

    async install(say, address) {
        suite.addApplication('Parts', { 'notes.txt': 'first '.repeat(50000) });

        const page = await startBrowser('install');
        const operator = new Operator(page);
        const notes = () => page.evaluate(`${VIEW}.session.exists('/CSPro/csentry/Parts/notes.txt') ? ${VIEW}.session.readTextFile('/CSPro/csentry/Parts/notes.txt').substring(0, 6) : null`);

        await operator.open(address);

        // --- the server breaks off in the middle of a file
        breaksOffAt = '/applications/Parts/notes.txt';

        await page.clickElement(operator.card('Parts', 'Install'));

        let { library } = await operator.settle(current => /did not work/.test(current.library), 'the page to say that it did not work');

        assert.match(library, /Installing Parts did not work\. notes\.txt could not be downloaded: the server cannot be reached\. Nothing was installed\./);
        assert.equal(await operator.hasCard('Parts', 'Open'), false);
        assert.deepEqual(await page.evaluate(`${VIEW}.session.list('/CSPro/csentry')`), []);

        // --- it works again
        breaksOffAt = null;

        await operator.install('Parts');
        assert.equal(await notes(), 'first ');
        await operator.start('Parts');
        await operator.enterCase(1, 'with the first version');
        await operator.leave();

        // --- an update breaks off
        suite.addApplication('Parts', { 'notes.txt': 'second '.repeat(50000), 'more.txt': 'more' });
        breaksOffAt = '/applications/Parts/notes.txt';

        await operator.loadAgain();
        await operator.library();
        await page.clickElement(operator.card('Parts', 'Update'));

        ( { library } = await operator.settle(current => /did not work/.test(current.library), 'the page to say that the update did not work') );

        assert.match(library, /notes\.txt could not be downloaded: the server cannot be reached\. The version on this device was not changed\./);
        assert.equal(await notes(), 'first ');
        assert.equal(await page.evaluate(`${VIEW}.session.exists('/CSPro/csentry/Parts/more.txt')`), false);
        assert.deepEqual(numbersOf(await operator.start('Parts')), [1]);
        await operator.leave();

        // --- and works
        breaksOffAt = null;

        await page.clickElement(operator.card('Parts', 'Update'));
        await operator.settle(current => /Parts was updated: 4 files written\. Its data was kept as it was\./.test(current.library), 'the update');

        assert.equal(await notes(), 'second');
        assert.deepEqual(numbersOf(await operator.start('Parts')), [1]);

        await operator.loadAgain();
        await operator.library();

        assert.equal(await notes(), 'second');
        assert.deepEqual(numbersOf(await operator.start('Parts')), [1]);

        operator.assertNothingElse(/net::ERR_.*\/applications\/Parts\/notes\.txt$/);
        await quitBrowser(page);
    },

    async engine(say) {
        const page = await startBrowser('engine', { flags: FLAGS_FOR_OTHER_NAME });
        const operator = new Operator(page);
        const site = await suite.serve();

        /** What the server does with the files of the engine: "refuses", "breaks off", or null: it is well. */
        let trouble = 'refuses';
        let pattern = /^\/CSPro\.data$/;

        site.answerInstead = (request, response) => {
            const file = request.url.split('?')[0];

            // (this server never says that the program is one: a browser then refuses to compile it while it arrives)
            if( file === '/CSPro.wasm' ) {
                const { setHeader } = response;

                response.setHeader = (name, value) => setHeader.call(response, name, ( name === 'Content-Type' ) ? 'application/octet-stream' : value);
            }

            if( trouble === null || !pattern.test(file) )
                return false;

            if( trouble === 'refuses' ) {
                response.writeHead(503, { 'Content-Type': 'text/plain' }).end('no');
            }

            else {
                response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 4000000, 'Cache-Control': 'no-store' });
                response.write(Buffer.alloc(100000), () => setTimeout(() => response.destroy(), 50));
            }

            return true;
        };

        const cannotStart = () => operator.waitFor(current => current.phase === 'failed', 'the page to say that it could not start', 60000);

        // --- (an address without a service worker: everything comes from the server)
        await page.goto(site.url.replace('localhost', OTHER_NAME));

        assert.match(( await cannotStart() ).library,
                     /CSEntry Web could not start\. CSPro\.data, a part of the CSPro engine, could not be loaded: the server answered 503\. Try again$/);

        trouble = 'breaks off';

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'));

        assert.match(( await cannotStart() ).library,
                     /CSPro\.data, a part of the CSPro engine, could not be loaded: the server cannot be reached, or the connection was lost\. Try again$/);

        trouble = null;

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'));
        await operator.library();
        assert.equal(await page.evaluate(`fetch('/CSPro.wasm').then(response => response.headers.get('Content-Type'))`), 'application/octet-stream');
        await operator.prepareKeep();

        // --- the next engine is made of the files that the page has
        trouble = 'refuses';
        pattern = /^\/CSPro\.(js|wasm|data)$/;

        await operator.start('Keep');
        await failNow(operator);

        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);

        operator.assertNothingElse(NO_WORKER, ENGINE_FAILED, /\/CSPro\.data$/,
                                   /^\[error\] \[CSEntry Web\] Error: CSPro\.data, a part of the CSPro engine, could not be loaded: /);
        await quitBrowser(page);
    },

    async failed(say, address) {
        const page = await startBrowser('failed');
        const operator = new Operator(page);

        await operator.open(address);
        await operator.install('Keep');

        // --- no case is open; and the page itself asks the operator something, which comes to its end first
        await operator.start('Keep');
        await operator.enterCase(1, 'saved');
        await operator.menu('Edit', 'findCase');
        await operator.dialog('the question which case to find');

        const { library: withoutCase } = await failNow(operator, () => page.press('Escape'));

        assert.match(withoutCase, /Keep ended with an error that the engine could not recover from\. What was saved is kept\. ON THIS DEVICE/);

        // --- a new case, while the engine asks what is to be done with it: its answer would reach nobody
        await operator.start('Keep');
        await operator.beginCase(2);
        await page.press('Escape');
        await operator.dialog('the question what to do with the case');

        const { dialogs, library } = await failNow(operator);

        assert.equal(dialogs, 0, 'no question of the engine that failed is on the screen');
        assert.match(library, /What was saved is kept; the new case that was open has to be entered again, unless it was saved partially\. ON THIS DEVICE/);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);

        // --- a saved case that was changed since
        await page.clickElement(`${ROOT}.querySelector('.cs-case')`, { count: 2 });
        await operator.fill('KEEP_ID', '3');
        await operator.window('the warning about the new number', /Old ids were '001'/);
        await operator.pressInWindow('OK');
        await operator.at('KEEP_TEXT');

        assert.match(( await failNow(operator) ).library, /What was saved is kept; the case that was open is as it was when it was last saved\. ON THIS DEVICE/);

        // --- no application is open any more
        assert.match(( await failNow(operator) ).library, /The engine ended with an error that it could not recover from\. What was saved is kept\. ON THIS DEVICE/);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);
        await operator.leave();

        // --- while it opens an application
        await page.evaluate(`{
            const { session } = ${VIEW};

            session.command = () => {
                delete session.command;

                return session.command('failForTests', 'trap');
            };
        }`);
        await page.clickElement(operator.card('Keep', 'Open'));

        const opening = await operator.settle(current => /ended with an error/.test(current.library), 'the start screen, with a new engine', 60000);

        assert.match(opening.library, /Keep\.pff ended with an error that the engine could not recover from\. What was saved is kept\. ON THIS DEVICE/);
        assert.equal(opening.status, '', 'nothing says that the application is still being opened');
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1]);

        operator.assertNothingElse(ENGINE_FAILED);
        await quitBrowser(page);
    },

    async again(say) {
        const page = await startBrowser('again');
        const operator = new Operator(page);
        const site = await suite.serve();

        /** The engine fails, and no other one can be started: the browser has no memory left for it. */
        const failForGood = async () => {
            await page.evaluate(`{
                const { instantiate } = WebAssembly;

                window.freeMemory = () => { WebAssembly.instantiate = instantiate; };
                WebAssembly.instantiate = () => Promise.reject(new RangeError('Out of memory'));

                ${VIEW}.session.query('failForTests', 'trap').catch(() => { });
            }`);

            return operator.waitFor(current => current.phase === 'failed', 'the page to say that no engine starts');
        };

        await operator.open(site.url);
        await operator.install('Keep');

        // --- the server takes long to say which applications it has
        const applications = await fetch(`${site.url}api/applications`).then(response => response.text());
        const unanswered = [];

        site.answerInstead = (request, response) => ( request.url === '/api/applications' ) && unanswered.push(response) > 0;

        await operator.loadAgain();
        await page.waitFor(operator.card('Keep', 'Open'), { timeout: 60000, what: 'the start screen' });
        await operator.start('Keep');
        await operator.enterCase(1, 'stored');
        await allStored(page);

        // --- the browser stores nothing any more
        await refuseToStore(operator, 'QuotaExceededError', 'The quota has been exceeded.');
        await operator.enterCase(2, 'only in this page');

        const { library } = await failForGood();

        const said = 'Keep ended with an error that the engine could not recover from. What was saved is kept. ' +
                     'The engine could not be started again: Out of memory Some of what was saved is not in the storage of the browser yet. ' +
                     'It is in the memory of this page: do not close or reload it. Try again';

        assert.ok(library.endsWith(said), library);

        // --- the server answers now: that is no reason to show something else
        assert.ok(unanswered.length > 0, 'the page has asked the server');

        site.answerInstead = null;

        // (the page asked after the installation too, before it was loaded again: nobody waits for that answer)
        for( const response of unanswered.filter(({ destroyed }) => !destroyed) )
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(applications);

        // (another answer, which comes after that one; and a moment for the page to do something with the first)
        await page.evaluate(`fetch('/api/applications').then(response => response.text())`);
        await sleep(500);

        assert.equal(( await operator.state() ).library, library);
        assert.equal(await asksBeforeLeaving(operator), true, 'the browser asked with files that only this page has');

        // --- "Try again", in vain and then not
        await operator.press('.cs-library', 'Try again');
        await operator.waitFor(current => current.phase === 'failed' && current.library === library, 'the page to say the same again');

        await page.evaluate('window.freeMemory()');
        await operator.press('.cs-library', 'Try again');

        const { warning, unsaved } = await operator.library();

        assert.match(warning, /^The storage of this browser is full/);
        assert.equal(unsaved, true);
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);

        await page.evaluate('void ( window.storageRefusal = null )');
        await operator.press('.cs-storage-warning', 'Try again');
        await operator.waitFor(current => current.warning === null && !current.unsaved, 'everything to be saved');

        // --- with everything stored, there is nothing to keep in the page
        assert.match(( await failForGood() ).library, /The engine could not be started again: Out of memory Reload$/);

        operator.askedToStay = 0;

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Reload'));
        await operator.library();

        assert.equal(operator.askedToStay, 0, 'the browser did not ask when everything was stored');
        assert.deepEqual(numbersOf(await operator.start('Keep')), [1, 2]);

        // --- the browser deletes the stored files, and does not even let the page look whether it has: nobody knows then that
        // something is missing in the storage, and only this page has it
        await page.evaluate(`IDBFactory.prototype.open = () => { throw new DOMException('Internal error.', 'UnknownError'); }; undefined`);
        await page.send('Storage.clearDataForOrigin', { origin: new URL(site.url).origin, storageTypes: 'indexeddb' });
        await operator.waitFor(current => current.warning !== null, 'the page to say that nothing is saved');

        assert.ok(( await failForGood() ).library.endsWith(said));

        operator.assertNothingElse(NOT_STORED, ENGINE_FAILED, /^\[error\] \[CSEntry Web\] RangeError: Out of memory/);
        await quitBrowser(page);
    }
};


const server = await suite.serve();

server.answerInstead = (request, response) => {
    if( request.method !== 'GET' || request.url.split('?')[0] !== breaksOffAt )
        return false;

    // the first half of the file, and then nothing
    const content = fs.readFileSync(path.join(suite.directory, decodeURIComponent(breaksOffAt)));

    response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': content.length, 'Cache-Control': 'no-store' });
    response.write(content.subarray(0, content.length / 2), () => setTimeout(() => response.destroy(), 50));

    return true;
};

// (localhost: a secure address)
await suite.run(Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, say => part(say, server.url)])));
