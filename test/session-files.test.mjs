// How a session keeps the engine's files in the browser's storage: what is stored when a command has
// ended, and what the page is told when the browser refuses to store files, does not answer, gives them
// to another page, deletes them, or cannot deliver one of them.
//
// The browser's database is one in memory that can be told to do all that (memoryDatabase), and most of the
// time that a session waits is pretended (helpers/time.mjs). The store itself is tested in file-store.test.mjs; what
// the engine keeps in its own memory in unwritten-data.test.mjs; what the page shows in test/browser/storage.mjs.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { FilesTakenOverError, memoryDatabase } from '../web/engine/file-store.js';
import { YES } from './helpers/entry.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, samplesDirectory, select, where } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { assertStored, quotaExceeded } from './helpers/storage.mjs';
import { pretendTime } from './helpers/time.mjs';

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

const text = bytes => new TextDecoder().decode(bytes);
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Waits until a condition is met; fails when it is not after some seconds. */
async function until(what, condition, seconds = 10) {
    const limit = performance.now() + seconds * 1000;

    while( !condition() ) {
        assert.ok(performance.now() < limit, `waited ${seconds} seconds until ${what}`);
        await pause(10);
    }
}

describe('A session that keeps its files', { skip, timeout: 180000 }, () => {
    const APPLICATION = '/CSPro/csentry/SimpleCAPI';
    const PFF = `${APPLICATION}/Simple CAPI.pff`;
    const NOTE = '/CSPro/downloads/note.txt';

    // the application without its data file, so that every run starts with no cases
    const applicationFiles = () => readFolder(path.join(samplesDirectory, 'SimpleCAPI')).filter(file => !/\.csdb$/i.test(file.path));

    /** A session with a user interface that records what it is told about the storage. */
    async function open(database, options = { }) {
        const ui = options.ui || createRecordingUi();

        ui.storageFailures = [];
        ui.storageSaves = 0;
        ui.storageRestores = 0;
        ui.savings = [];
        ui.storageFailed = error => ui.storageFailures.push(error);
        ui.storageSaved = () => ++ui.storageSaves;
        ui.storageRestored = () => ++ui.storageRestores;
        ui.saving = isSaving => ui.savings.push(isSaving);

        return { ...await openSession({ ...options, ui, database }), ui };
    }

    /** What a page does that keeps something: here, a small file. */
    const writeNote = (session, note) => session.writeFile(NOTE, new TextEncoder().encode(note));
    const storedNote = database => database.entries.has(NOTE) ? text(database.entries.get(NOTE).contents) : null;

    it('has stored what a command wrote when the command has ended, and the next session has it', async () => {
        const database = memoryDatabase();
        let { session, library, ui } = await open(database);

        /** Runs a command; when it has ended, the database has every file as it is in memory. */
        const run = async (name, ...parameters) => {
            const result = await session.command(name, ...parameters);

            assert.equal(session.hasUnsavedWrites, false, `after ${name}`);
            assertStored(session.FS, '/CSPro', database);

            return result;
        };

        try {
            await library.installFiles('SimpleCAPI', applicationFiles());

            assert.equal(session.hasUnsavedWrites, false);
            assertStored(session.FS, '/CSPro', database);
            assert.ok(database.entries.has(PFF));

            assert.equal(await run('initApplication', PFF), true);
            assert.equal(await run('start'), true);

            let page = await run('setFieldValueAndAdvance', 7);

            assert.equal(where(page), 'FIRST_NAME[1]');

            page = await run('setFieldValueAndAdvance', 'LUIS');

            assert.equal(where(page), 'LAST_NAME[1]');

            // the operator stops, and has the case saved as far as it is
            ui.answers.choiceDialog = payload => payload.choices.indexOf('Partial Save') + 1;

            await run('requestStop');

            if( session.engine.getState().started )
                await run('onStop');

            assert.deepEqual(session.engine.getSequentialCaseIds().map(caseSummary => [caseSummary.key, caseSummary.isPartial]), [['0007', true]]);

            // the data file with the case is in the database
            const dataFiles = [...database.entries.keys()].filter(file => /\.csdb$/i.test(file));

            assert.equal(dataFiles.length, 1);

            assert.equal(await run('closeApplication'), true);
        }

        finally {
            await session.close();
        }

        assert.deepEqual(ui.storageFailures, []);

        // the next visit
        ({ session, library, ui } = await open(database));

        try {
            assert.deepEqual(library.list().map(application => application.name), ['SimpleCAPI']);
            assert.equal(session.hasUnsavedWrites, false, 'reading the files is not a change');

            assert.equal(await session.command('initApplication', PFF), true);
            assert.deepEqual(session.engine.getSequentialCaseIds().map(caseSummary => [caseSummary.key, caseSummary.isPartial]), [['0007', true]]);
        }

        finally {
            await session.close();
        }
    });

    it('has the directories in which the engine and the applications keep things, whatever is stored', async () => {
        const database = memoryDatabase();
        const directories = ['/CSPro/csentry', '/CSPro/app', '/CSPro/downloads'];

        for( const visit of ['the first visit', 'the next one'] ) {
            const { session } = await open(database);

            try {
                assert.deepEqual(directories.filter(directory => !session.exists(directory)), [], `missing at ${visit}`);
                await session.persist();
                assert.deepEqual(directories.filter(directory => !database.entries.has(directory)), [], `not stored at ${visit}`);
            }

            finally {
                await session.close();
            }

            // (what a visit leaves that ends before they are stored)
            directories.forEach(directory => database.entries.delete(directory));
        }
    });

    it('has stored what changed when a question of the engine reaches the operator', async () => {
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        try {
            await library.installFiles('SimpleCAPI', applicationFiles());
            assert.equal(await session.command('initApplication', PFF), true);
            assert.equal(await session.command('start'), true);
            await session.command('setFieldValueAndAdvance', 7);

            let storedAtTheQuestion;

            ui.answers.choiceDialog = payload => {
                storedAtTheQuestion = storedNote(database);

                return payload.choices.findIndex(choice => /discard/i.test(choice)) + 1;
            };

            // (the operator can take long for the answer, or never give one; and the browser takes longer to store
            // something than the page to show the question)
            database.delay = 50;
            writeNote(session, 'written before the question');
            await session.command('requestStop');

            assert.equal(storedAtTheQuestion, 'written before the question');
        }

        finally {
            await session.close();
        }
    });

    it('stores what a page of an application writes at once, and before the page has the answer when it waits for one', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        // (the engine asks whether a page that is not one of the application may use it)
        ui.answers['notify:blockingDialog'] = () => YES;

        try {
            const page = new PretendBrowser(session).openPage('http://localhost/e/test/page.html');

            page.run('var CS = new CSProActionInvoker();');
            await time.passUntil(session.persist());

            const writes = database.writes.length;

            page.run(`CS.Settings.putValue({ key: 'interviewer', value: 'seven' })`);

            // (long before the session looks for changes by itself)
            await time.pass(100);
            assert.equal(database.writes.length, writes + 1, 'the setting is stored');
            assert.equal(session.hasUnsavedWrites, false);

            // the browser takes its time: so does the answer
            database.delay = 500;

            let isAnswered = false;
            const answer = page.run(`CS.Settings.putValueAsync({ key: 'interviewer', value: 'eight' })`).then(() => { isAnswered = true; });

            await time.pass(400);
            assert.equal(isAnswered, false, 'the page is not told that it is done before the setting is stored');

            await time.passUntil(answer);
            assert.equal(database.writes.length, writes + 2);
        }

        finally {
            database.delay = 0;
            await time.passUntil(session.close());
        }
    });

    it('stores the case that a page of the application ends, also when the engine has not finished yet with another page', async () => {
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);
        const browser = new PretendBrowser(session);

        try {
            await library.installFiles('SimpleCAPI', applicationFiles());
            assert.equal(await session.command('initApplication', PFF), true);
            assert.equal(await session.command('start'), true);

            // the question text of the second person has a link with which the interview ends
            const answers = {
                HOUSEHOLD_ID: 21,
                FIRST_NAME: 'ANA', LAST_NAME: 'DIAZ', SEX: { label: 'Female' }, AGE: 34, RELATIONSHIP: { label: 'Head' }, LITERATE: { label: 'No' }
            };

            let current = session.engine.getCurrentPage();

            while( where(current) !== 'FIRST_NAME[2]' ) {
                const answer = answers[current.fieldName];

                current = await session.command('setFieldValueAndAdvance', ( typeof answer === 'object' ) ? select(currentField(current), answer) : answer);
            }

            const questionText = browser.openPage(current.blockQuestionTextUrl);

            for( const [, script] of text(session.module.getVirtualFile(current.blockQuestionTextUrl).content).matchAll(/<script>([\s\S]*?)<\/script>/g) )
                questionText.run(script);

            // another page wants to keep a setting, and the engine asks whether it may
            let allow = null;

            ui.answers.modalDialog = () => new Promise(resolve => { allow = () => resolve(YES); });

            const other = browser.openPage('http://localhost/e/test/page.html');

            other.run('var CS = new CSProActionInvoker();');

            const setting = other.run(`CS.Settings.putValueAsync({ key: 'interviewer', value: 'seven' })`);

            await until('the engine asks', () => allow !== null, 30);

            // meanwhile the operator uses the link, and answers what its logic asks
            let isMoved = false;

            ui.answers.htmlDialog = payload => browser.showDialog(payload, ({ choices }) => {
                return { index: choices.find(({ caption }) => caption === 'End Interview').index };
            });

            ui.onPageChanged = () => { isMoved = true; };
            questionText.run('endRoster()');

            await until('the logic of the link has ended', () => browser.dialogs.length === 1 && session.module.csproActivationCount() === 1, 30);

            // (time for a movement that would come too early)
            await pause(50);
            assert.equal(isMoved, false);

            allow();
            await setting;
            await until('the case has ended', () => isMoved, 30);
            await session.whenIdle();

            assert.deepEqual(session.engine.getSequentialCaseIds().map(caseSummary => [caseSummary.key, caseSummary.isPartial]), [['0021', false]]);
            assert.equal(session.hasUnsavedWrites, false);
            assertStored(session.FS, '/CSPro', database);
            browser.assertNoFailures();
        }

        finally {
            await session.close();
        }
    });

    it('tells the page once when the browser refuses to store the files, and once when it stores them again', async () => {
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        try {
            await library.installFiles('SimpleCAPI', applicationFiles());

            const stored = new Map(database.entries);

            database.failure = quotaExceeded();

            // a command that writes ends as it would otherwise
            assert.equal(await session.command('initApplication', PFF), true);
            assert.equal(await session.command('start'), true);

            const page = await session.command('setFieldValueAndAdvance', 7);

            assert.equal(where(page), 'FIRST_NAME[1]');

            assert.equal(ui.storageFailures.length, 1, 'the page is told once');
            assert.equal(ui.storageFailures[0].name, 'QuotaExceededError');
            assert.equal(session.storageFailure, ui.storageFailures[0]);
            assert.equal(session.hasUnsavedWrites, true);
            assert.deepEqual([...database.entries.keys()], [...stored.keys()], 'the database is as it was');

            // who asks for a save is told that it failed
            await assert.rejects(session.persist(), { name: 'QuotaExceededError' });

            assert.equal(ui.storageFailures.length, 1);
            assert.equal(ui.storageSaves, 0);

            // the browser has room again
            database.failure = null;

            await session.persist();

            assert.equal(ui.storageSaves, 1);
            assert.equal(session.storageFailure, null);
            assert.equal(session.hasUnsavedWrites, false);
            assertStored(session.FS, '/CSPro', database);

            // and a second refusal is told again
            database.failure = quotaExceeded();
            session.writeFile('/CSPro/downloads/note.txt', new TextEncoder().encode('note'));

            await assert.rejects(session.persist(), { name: 'QuotaExceededError' });

            assert.equal(ui.storageFailures.length, 2);

            database.failure = null;
        }

        finally {
            await session.close();
        }

        // closing the session saved what was left
        assert.equal(text(database.entries.get('/CSPro/downloads/note.txt').contents), 'note');
        assert.equal(ui.storageSaves, 2);
    });

    it('does not show an application as installed when the browser did not store it', async () => {
        const database = memoryDatabase();
        const { session, library } = await open(database);

        try {
            database.failure = quotaExceeded();

            await assert.rejects(library.installFiles('SimpleCAPI', applicationFiles()), error => {
                assert.equal(error.name, 'AppLibraryError');
                assert.equal(error.message, 'SimpleCAPI was not installed: the browser did not store its files (its storage is full).');
                return true;
            });

            assert.deepEqual(library.list(), []);
            assert.equal(session.isDirectory('/CSPro/csentry/SimpleCAPI'), false);

            database.failure = null;

            await session.persist();

            assert.deepEqual([...database.entries.keys()].filter(file => file.includes('SimpleCAPI')), []);
            assertStored(session.FS, '/CSPro', database);

            // with room, it is installed
            const installed = await library.installFiles('SimpleCAPI', applicationFiles());

            assert.equal(installed.isUpdate, false);
            assert.deepEqual(library.list().map(application => application.name), ['SimpleCAPI']);
            assertStored(session.FS, '/CSPro', database);

            // an update that is not stored: the new files are used, and the page is told what that means
            database.failure = quotaExceeded();

            await assert.rejects(library.installFiles('SimpleCAPI', applicationFiles()), error => {
                assert.equal(error.name, 'AppLibraryError');
                assert.match(error.message, /^SimpleCAPI was updated, but the browser did not store the new files \(its storage is full\)\. /);
                return true;
            });

            assert.deepEqual(library.list().map(application => application.name), ['SimpleCAPI']);

            database.failure = null;
        }

        finally {
            await session.close();
        }

        assert.ok(database.entries.has(PFF));
    });

    it('has room again for what the browser refused when another application is removed', async () => {
        const FILM = '/CSPro/csentry/Old/film.bin';
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        try {
            await library.installFiles('Old', [
                { path: 'Old.pff', data: new TextEncoder().encode('[Run Information]\r\nVersion=CSPro 8.0\r\nAppType=Entry\r\n') },
                { path: 'Old.pen', data: new TextEncoder().encode('program') },
                { path: 'film.bin', data: new Uint8Array(1000) }
            ]);

            // As Chrome does it: with the film in the storage there is no room for anything else, not even in a
            // write that removes the film.
            const { write } = database;

            database.write = (puts, ...rest) => ( puts.length > 0 && database.entries.has(FILM) ) ? Promise.reject(quotaExceeded()) : write(puts, ...rest);

            writeNote(session, 'a case');
            await assert.rejects(session.persist(), { name: 'QuotaExceededError' });
            assert.deepEqual(ui.storageFailures.map(error => error.name), ['QuotaExceededError']);

            await library.remove('Old');

            assert.equal(session.hasUnsavedWrites, false);
            assert.equal(ui.storageSaves, 1, 'the page is told that everything is stored');
            assert.equal(storedNote(database), 'a case');
            assertStored(session.FS, '/CSPro', database);
        }

        finally {
            await session.close();
        }
    });

    it('waits half a minute for a browser that does not answer, once, and stores everything when it does', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        try {
            await time.passUntil(library.installFiles('SimpleCAPI', applicationFiles()));

            const stored = [...database.entries.keys()];

            database.silent = true;
            writeNote(session, 'first');

            // the command that has something to store ends when the time limit is over
            const started = performance.now();

            assert.equal(await time.passUntil(session.command('initApplication', PFF)), true);

            const waited = performance.now() - started;

            assert.ok(waited >= 30000 && waited < 31000, `it waited for ${waited} ms`);
            assert.deepEqual(ui.storageFailures.map(error => [error.name, error.message]), [['TimeoutError', 'The browser does not answer.']]);
            assert.equal(session.storageFailure, ui.storageFailures[0]);
            assert.equal(session.hasUnsavedWrites, true);
            assert.deepEqual(ui.savings, [true, false], 'the page is not told any more that the files are being saved');

            // the later ones do not wait at all, and the page is not told again
            const startedLater = performance.now();

            assert.equal(await time.passUntil(session.command('start')), true);
            assert.equal(where(await time.passUntil(session.command('setFieldValueAndAdvance', 7))), 'FIRST_NAME[1]');
            writeNote(session, 'second');
            await assert.rejects(time.passUntil(session.persist()), { name: 'TimeoutError' });

            assert.ok(performance.now() - startedLater < 1000, 'a later command waited for the browser');
            assert.equal(ui.storageFailures.length, 1);
            assert.equal(ui.storageSaves, 0);
            assert.deepEqual([...database.entries.keys()], stored);

            // the browser answers: what has changed since is saved too, at once and without anybody asking for it
            database.silent = false;
            await time.pass(100);

            assert.equal(session.hasUnsavedWrites, false);
            assert.equal(storedNote(database), 'second');
            assertStored(session.FS, '/CSPro', database);
            assert.equal(session.storageFailure, null);
            assert.equal(ui.storageSaves, 1);
            assert.equal(ui.storageFailures.length, 1);
        }

        finally {
            database.silent = false;
            await time.passUntil(session.close());
        }
    });

    it('gives the browser more time for a save that is large', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        try {
            await time.passUntil(session.persist());
            database.delay = 31000;

            // ten megabytes: two seconds more than half a minute
            session.writeFile('/CSPro/csentry/Survey/film.bin', new Uint8Array(10_000_000));
            await time.passUntil(session.persist());
            assert.deepEqual(ui.storageFailures, []);

            writeNote(session, 'small');
            await assert.rejects(time.passUntil(session.persist()), { name: 'TimeoutError' });
        }

        finally {
            database.delay = 0;
            await time.passUntil(session.close());
        }
    });

    it('goes on to refuse when the late answer of the browser is that it stored nothing', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database, { saveTimeLimit: 200 });

        try {
            database.silent = true;
            database.failure = quotaExceeded();
            writeNote(session, 'first');

            await assert.rejects(session.persist(), { name: 'TimeoutError' });

            // (the answers that are due come now, and there is one more save, which is refused too)
            database.silent = false;

            await until('the session knows why', () => session.storageFailure?.name === 'QuotaExceededError');

            assert.equal(session.hasUnsavedWrites, true);
            assert.equal(storedNote(database), null);
            assert.deepEqual(ui.storageFailures.map(error => error.name), ['TimeoutError', 'QuotaExceededError'], 'the page is told again when the reason is another one');
            assert.equal(ui.storageSaves, 0);

            database.failure = null;
            await session.persist();

            assert.equal(ui.storageSaves, 1);
            assert.equal(storedNote(database), 'first');
        }

        finally {
            database.failure = null;
            await session.close();
        }
    });

    it('tells the page about a save that takes longer than a moment', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        try {
            database.delay = 800;
            writeNote(session, 'soon stored');
            await time.passUntil(session.persist());
            assert.deepEqual(ui.savings, []);

            database.delay = 1300;
            writeNote(session, 'stored after a while');
            await time.passUntil(session.persist());
            assert.deepEqual(ui.savings, [true, false]);
            assert.equal(storedNote(database), 'stored after a while');
            assert.deepEqual(ui.storageFailures, []);
        }

        finally {
            database.delay = 0;
            await time.passUntil(session.close());
        }
    });

    it('saves now and then what a command that runs for long writes, and less often when saving takes long', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session } = await open(database);

        /** Writes something every second for a minute, as a synchronization does; returns how often it was saved. */
        const writeForAMinute = async () => {
            const writes = database.writes.length;

            for( let second = 0; second < 60; ++second ) {
                writeNote(session, `after ${second} seconds`);
                await time.pass(1000);
            }

            return database.writes.length - writes;
        };

        try {
            const count = await writeForAMinute();

            assert.ok(count >= 15 && count <= 25, `${count} saves in a minute, one every three seconds is expected`);

            database.delay = 1000;
            await writeForAMinute();

            const slowCount = await writeForAMinute();

            assert.ok(slowCount >= 2 && slowCount <= 4, `${slowCount} saves of a second each in a minute, one every twenty seconds is expected`);
        }

        finally {
            database.delay = 0;
            await time.passUntil(session.close());
        }
    });

    it('looks for changes at least every five minutes, also when the device slept during a save', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session } = await open(database);

        try {
            await time.passUntil(session.persist());

            database.delay = 1000;
            writeNote(session, 'first');

            const saved = session.persist();

            await time.pass(500);
            time.sleep(8 * 60 * 60 * 1000);
            await time.passUntil(saved);
            database.delay = 0;

            // (it looks again after the usual time, and finds that the last save took eight hours)
            await time.pass(5000);

            writeNote(session, 'second');
            await time.pass(5 * 60 * 1000);

            assert.equal(storedNote(database), 'second');
        }

        finally {
            database.delay = 0;
            await time.passUntil(session.close());
        }
    });

    // (a browser whose data the user deletes closes the database, and has a new one a moment later)
    const databaseClosed = () => Object.assign(new Error('Connection is closing because of: Force close delete origin'), { name: 'UnknownError' });

    for( const [why, refusal, firstInterval] of [['the storage is full', quotaExceeded, 15], ['the browser has closed the database', databaseClosed, 2]] ) {
        for( const [which, isAsked] of [['that somebody asked for', true], ['that it made by itself', false]] ) {
            it(`tries again after ${firstInterval} seconds, and then every 15, when a save ${which} was refused because ${why}`, async t => {
                const time = pretendTime(t);
                const database = memoryDatabase();
                const { session, ui } = await open(database);

                try {
                    // (that the save before took long does not put off the next attempt)
                    await time.passUntil(session.persist());
                    database.delay = 2000;
                    writeNote(session, 'first');
                    await time.passUntil(session.persist());
                    database.delay = 0;

                    const { write } = database;
                    const attempts = [];

                    database.write = (...parameters) => {
                        attempts.push(performance.now());
                        return write(...parameters);
                    };

                    database.failure = refusal();
                    writeNote(session, 'not stored at first');

                    if( isAsked )
                        await assert.rejects(time.passUntil(session.persist()), { name: database.failure.name });

                    await time.until(() => attempts.length === 4, 'the fourth attempt');

                    assert.deepEqual(attempts.slice(1).map((attempt, index) => Math.round(( attempt - attempts[index] ) / 1000)), [firstInterval, 15, 15]);
                    assert.equal(ui.storageFailures.length, 1, 'the page is told once');

                    // the browser is well again: nobody asks for a save, and nothing is written any more
                    database.failure = null;
                    await time.pass(15100);

                    assert.equal(storedNote(database), 'not stored at first');
                    assert.equal(session.hasUnsavedWrites, false);
                    assert.equal(ui.storageSaves, 1);
                }

                finally {
                    database.failure = null;
                    await time.passUntil(session.close());
                }
            });
        }
    }

    it('stores nothing any more when another page works with the files, and says so', async () => {
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        let other = null;

        try {
            await library.installFiles('SimpleCAPI', applicationFiles());
            assert.equal(await session.command('initApplication', PFF), true);

            // another page starts, with the files as they are stored
            const otherDatabase = memoryDatabase(database.storage);

            other = await open(otherDatabase);

            assert.deepEqual(other.library.list().map(application => application.name), ['SimpleCAPI']);
            assert.equal(other.session.exists(NOTE), false);

            const writes = database.writes.length;

            // the first one does not know it before it saves something
            writeNote(session, 'of the first page');
            await assert.rejects(session.persist(), FilesTakenOverError);

            assert.deepEqual(ui.storageFailures.map(error => error.name), ['FilesTakenOverError']);
            assert.equal(session.hasUnsavedWrites, true);
            assert.equal(session.saveBeforeLeaving(), true);

            // the operator can go on there (and download the data); nothing is written over
            assert.equal(await session.command('start'), true);
            assert.equal(where(await session.command('setFieldValueAndAdvance', 7)), 'FIRST_NAME[1]');
            await assert.rejects(session.persist(), FilesTakenOverError);

            assert.equal(ui.storageFailures.length, 1);
            assert.equal(database.writes.length, writes);
            assert.equal(storedNote(database), null);

            // the other one works as if it were alone
            writeNote(other.session, 'of the second page');
            await other.session.persist();

            assert.equal(storedNote(database), 'of the second page');
            assertStored(other.session.FS, '/CSPro', database);

            // The user clears the data of the site. A page that has the files stores them again: the second one, and not
            // the first one, whose files are older. (Each page has a connection of its own, and loses it.)
            database.clear();
            otherDatabase.clear();
            await assert.rejects(session.persist(), FilesTakenOverError);
            await other.session.persist();

            assert.equal(storedNote(database), 'of the second page');
            assertStored(other.session.FS, '/CSPro', database);
            assert.deepEqual(other.ui.storageFailures, []);
            assert.equal(other.ui.storageRestores, 1);
        }

        finally {
            await session.close();
            await other?.session.close();
        }

        assert.equal(storedNote(database), 'of the second page', 'closing the first page does not write its files');
        assert.equal(ui.storageSaves, 0);
    });

    it('says that another page has taken over also when the storage was full before', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        let other = null;

        try {
            database.failure = quotaExceeded();
            writeNote(session, 'of the first page');
            await assert.rejects(session.persist(), { name: 'QuotaExceededError' });

            other = await open(memoryDatabase(database.storage));
            database.failure = null;

            await assert.rejects(session.persist(), FilesTakenOverError);

            assert.deepEqual(ui.storageFailures.map(error => error.name), ['QuotaExceededError', 'FilesTakenOverError']);
            assert.equal(ui.storageSaves, 0);
        }

        finally {
            await session.close();
            await other?.session.close();
        }
    });

    it('stores everything again, without being asked, when the browser has deleted the stored files', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, library, ui } = await open(database);

        try {
            await time.passUntil(library.installFiles('SimpleCAPI', applicationFiles()));
            writeNote(session, 'kept in memory');
            await time.passUntil(session.persist());

            assert.equal(session.hasUnsavedWrites, false);

            // the user clears the data of the site while the page is open
            database.clear();

            assert.equal(session.hasUnsavedWrites, true, 'what is only in memory is not stored');

            await time.pass(5000);

            assert.equal(session.hasUnsavedWrites, false);
            assertStored(session.FS, '/CSPro', database);
            assert.ok(database.entries.has(PFF));
            assert.equal(storedNote(database), 'kept in memory');
            assert.equal(ui.storageRestores, 1);
            assert.deepEqual(ui.storageFailures, []);
        }

        finally {
            await time.passUntil(session.close());
        }
    });

    it('says which stored files it could not read, leaves them alone, and removes them with their application', async () => {
        const database = memoryDatabase();
        const dataFile = `${APPLICATION}/Simple CAPI Data.csdb`;

        const first = await open(database);

        await first.library.installFiles('SimpleCAPI', applicationFiles());
        first.session.writeFile(dataFile, new TextEncoder().encode('cases'));
        await first.session.close();

        const record = database.entries.get(dataFile);

        database.undeliverable.set(dataFile, Object.assign(new Error('Failed to read large IndexedDB value'), { name: 'DataError' }));

        const { session, library, ui } = await open(database);

        try {
            assert.deepEqual(session.unreadableFiles.map(({ path: file, error }) => [file, error.message]), [[dataFile, 'Failed to read large IndexedDB value']]);
            assert.deepEqual(session.unreadableUnder('/CSPro/csentry/simplecapi').length, 1);
            assert.deepEqual(session.unreadableUnder('/CSPro/csentry/Simple'), []);
            assert.ok(ui.messages.some(({ level, text: message }) => level === 'error' && message.includes(dataFile)));

            // the application is there, without that file; what is saved does not touch the stored one
            assert.deepEqual(library.list().map(application => application.name), ['SimpleCAPI']);
            assert.equal(session.exists(dataFile), false);

            writeNote(session, 'something else');
            await session.persist();

            assert.equal(database.entries.get(dataFile), record);
            assert.equal(session.unreadableFiles.length, 1);

            await library.remove('SimpleCAPI');

            assert.deepEqual(session.unreadableFiles, []);
            assert.equal(session.hasUnsavedWrites, false);
            assert.deepEqual([...database.entries.keys()].filter(file => file.startsWith(APPLICATION)), []);
        }

        finally {
            await session.close();
        }
    });

    it('knows, when the page may be about to go away, whether something is not stored', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session } = await open(database);

        try {
            await time.passUntil(session.persist());
            assert.equal(session.saveBeforeLeaving(), false);

            writeNote(session, 'written a moment ago');
            assert.equal(session.saveBeforeLeaving(), true);

            // (it has begun to save, long before it would look for changes by itself)
            await time.pass(100);

            assert.equal(storedNote(database), 'written a moment ago');
            assert.equal(session.hasUnsavedWrites, false);
            assert.equal(session.saveBeforeLeaving(), false);
        }

        finally {
            await time.passUntil(session.close());
        }

        assert.equal(session.saveBeforeLeaving(), false, 'a session that is closed has nothing to save');
    });

    it('saves a last time when it is given up, and when it is closed, also after its engine has failed', async () => {
        for( const [end, hasFailed] of [['abandon', false], ['close', false], ['close', true]] ) {
            const database = memoryDatabase();
            const { session } = await open(database);

            await session.persist();

            if( hasFailed )
                await assert.rejects(session.command('failForTests', 'trap'));

            writeNote(session, 'the last thing that was written');

            const files = await session[end]();

            assert.equal(storedNote(database), 'the last thing that was written', hasFailed ? `${end}, after a failure` : end);

            if( end === 'abandon' )
                assert.equal(files.unsaved.size, 0);
        }
    });

    it('is not heard of any more when the next session has its files', async t => {
        const time = pretendTime(t);
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        let next = null;

        try {
            await time.passUntil(session.persist());

            // The browser takes long for a save. The engine fails, and nobody waits half a minute for its last save.
            database.silent = true;
            writeNote(session, 'not stored yet');
            session.persist().catch(() => { });

            const started = performance.now();
            const files = await time.passUntil(session.abandon());

            assert.ok(performance.now() - started <= 6000, `the operator waited ${performance.now() - started} ms for the next engine`);

            ( { session: next } = await openSession({ ui, files }) );

            // the time for the save of the first session is over; the second one has begun its own later
            await time.pass(27000);
            assert.deepEqual(ui.storageFailures, [], 'the page is told nothing by the session that is gone');

            database.silent = false;
            await time.pass(100);

            assert.equal(next.hasUnsavedWrites, false);
            assert.equal(storedNote(database), 'not stored yet');
            assert.deepEqual(ui.storageFailures, []);
        }

        finally {
            database.silent = false;
            await time.passUntil(session.close());

            if( next )
                await time.passUntil(next.close());
        }
    });

    it('gives the next session its files also when the browser does not answer', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database, { saveTimeLimit: 200 });

        let next = null;

        try {
            database.silent = true;
            writeNote(session, 'not stored yet');
            await assert.rejects(session.persist(), { name: 'TimeoutError' });

            const files = await session.abandon();

            assert.equal(files.storageFailure.name, 'TimeoutError');

            ( { session: next } = await openSession({ ui, files, saveTimeLimit: 200 }) );

            assert.equal(text(next.readFile(NOTE)), 'not stored yet');
            assert.equal(next.hasUnsavedWrites, true);
            assert.equal(next.storageFailure.name, 'TimeoutError');

            writeNote(next, 'written by the next one');
            await pause(300);

            assert.equal(storedNote(database), null);
            assert.deepEqual(ui.storageFailures.map(error => error.name), ['TimeoutError'], 'the page knows already');

            // the browser answers both of them; what is stored in the end is what the second one has
            database.silent = false;

            await until('everything is stored', () => !next.hasUnsavedWrites);

            assert.equal(storedNote(database), 'written by the next one');
            assertStored(next.FS, '/CSPro', database);
            assert.equal(ui.storageSaves, 1);
        }

        finally {
            database.silent = false;
            await session.close();
            await next?.close();
        }
    });
});
