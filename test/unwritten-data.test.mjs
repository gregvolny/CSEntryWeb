// What the engine has been told to store and still holds in its own memory: the events of the paradata
// log, lines that logic writes to a text file, cases that it adds to another data file without an
// index, persistent variables. On a computer all of that is written when the operator closes the
// application. A browser page can go away at any time, and the browser then has only what is in the
// engine's files, so the session has the engine write it earlier (_writeUnwrittenData in
// web/engine/cspro-engine.js, wasm/src/UnwrittenData.cpp).
//
// The application is test/fixtures/Trail, made for these tests: when a case ends, its logic writes in
// all of these ways. What "the next visit" has is read from the stored files themselves, as if the
// page had gone away without another word.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where, withoutNextCase } from './helpers/session.mjs';

const DIRECTORY = '/CSPro/csentry/Trail';
const PFF = `${DIRECTORY}/Trail.pff`;

describe('What the engine still holds in memory', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 180000 }, () => {
    let DatabaseSync;
    let temporaryDirectory;

    before(async () => {
        ({ DatabaseSync } = await import('node:sqlite'));
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentry-web-trail-'));
    });

    after(() => fs.rmSync(temporaryDirectory, { recursive: true, force: true }));

    /** @param {function(EngineSession, object)} [duringDialog] what happens while a dialog of the engine is on the screen */
    async function open(database, duringDialog = () => { }) {
        const ui = createRecordingUi();

        // the engine asks whether a page that it does not know may use it
        ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => YES;

        const { session, library } = await openSession({ ui, database });
        const browser = new PretendBrowser(session);

        // a question gets its first answer, and a message its button
        ui.answers.htmlDialog = payload => browser.showDialog(payload, async input => {
            await duringDialog(session, input);

            return { index: ( input.choices ?? input.buttons )[0].index };
        });

        if( !session.exists(PFF) ) {
            // what a device gets: the program and the file that starts it
            await library.installFiles('Trail', readFolder(path.join(repositoryDirectory, 'test', 'fixtures', 'Trail')).filter(file => /\.(pen|pff)$/i.test(file.path)).map(withoutNextCase));
        }

        assert.equal(await session.command('initApplication', PFF), true);

        return { session, ui };
    }

    /** Enters a case, the way the page does: the case before it, which has come to its end, is left first. */
    async function enterCase(session, number, text) {
        if( session.engine.getState().started )
            await session.command('onStop');

        assert.equal(await session.command('start'), true);
        assert.equal(where(await session.command('setFieldValueAndAdvance', String(number))), 'TRAIL_TEXT[1]');
        assert.equal(await session.command('setFieldValueAndAdvance', text), null, 'the case has ended');
    }

    /** What the page does when the operator looks at another tab. */
    async function hidePage(session) {
        session.saveBeforeLeaving();
        await session.persist();
    }

    /** Calls a function of the application's logic, as a page of it does. */
    function callLogic(session, name) {
        const page = new PretendBrowser(session).openPage(currentField(session.engine.getCurrentPage()).questionTextUrl);

        page.run('var CS = new CSProActionInvoker();');

        return page.run(`CS.Logic.evalAsync({ logic: '${name}();' })`);
    }

    let visits = 0;

    /** What the stored files hold now: { lines, cases, copies, events, endedCases, count }. */
    function stored(database) {
        const directory = path.join(temporaryDirectory, String(++visits));

        fs.mkdirSync(directory);

        // (with the journals: SQLite undoes what was not finished, as it does at the next visit)
        for( const [file, entry] of database.entries ) {
            if( entry.contents )
                fs.writeFileSync(path.join(directory, path.basename(file)), entry.contents);
        }

        const rows = (file, sql) => {
            if( !fs.existsSync(path.join(directory, file)) )
                return null;

            const sqlite = new DatabaseSync(path.join(directory, file));

            try {
                assert.deepEqual(sqlite.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok'], file);
                return sqlite.prepare(sql).all();
            }

            finally {
                sqlite.close();
            }
        };

        const textFile = path.join(directory, 'trail.txt');

        return {
            lines: fs.existsSync(textFile) ? fs.readFileSync(textFile, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line !== '') : [],
            cases: rows('Trail Data.csdb', 'select key from cases order by key').map(row => row.key),
            copies: rows('Trail Copy.csdb', 'select key from cases order by key').map(row => row.key),
            events: rows('Trail.cslog', 'select count(*) as number from event')[0].number,
            endedCases: rows('Trail.cslog', 'select count(*) as number from case_event')[0].number
        };
    }

    it('is stored when a case has ended, and once only', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        try {
            let events = 0;

            for( let number = 1; number <= 12; ++number ) {
                await enterCase(session, number, `text ${number}`);

                assert.equal(session.hasUnsavedWrites, false);

                const now = stored(database);
                const numbers = Array.from({ length: number }, (_, index) => String(index + 1).padStart(3, '0'));

                assert.deepEqual(now.lines, numbers.map(value => `case ${value}: text ${Number(value)}`), 'the text file of logic');
                assert.deepEqual(now.cases, numbers, 'the data file');
                assert.deepEqual(now.copies, numbers, 'the data file that logic adds to');
                assert.ok(now.events > events, 'the events of this case are in the paradata log');

                events = now.events;
            }

            await session.command('onStop');
            assert.equal(await session.command('closeApplication'), true);

            // closing the application adds the events of the end, and nothing twice
            const closed = stored(database);

            assert.equal(closed.lines.length, 12);
            assert.equal(closed.cases.length, 12);
            assert.equal(closed.copies.length, 12);
            assert.ok(closed.events > events);

            assert.deepEqual(ui.messages.filter(message => message.level === 'error'), []);
        }

        finally {
            await session.close();
        }

        // the next visit: the persistent variable has counted the cases
        const next = await open(database);

        try {
            assert.equal(await next.session.command('start'), true);

            assert.equal(await callLogic(next.session, 'TrailCaseCount'), 12);
        }

        finally {
            await next.session.close();
        }
    });

    it('is stored when no case is open any more, though the case was not saved', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        try {
            await enterCase(session, 1, 'kept');
            await session.command('onStop');

            // (what an answer of saveBeforeLeaving means: the page asks the operator to stay)
            assert.equal(session.saveBeforeLeaving(), false, 'the engine holds something although the operator has left the case');

            const before = stored(database);

            // a case that the operator gives up
            assert.equal(await session.command('start'), true);
            await session.command('setFieldValueAndAdvance', '2');

            ui.answers.choiceDialog = payload => payload.choices.findIndex(choice => /discard/i.test(choice)) + 1;

            assert.equal(await session.command('requestStop'), null);

            const afterwards = stored(database);

            assert.deepEqual(afterwards.cases, ['001']);
            assert.ok(afterwards.events > before.events, 'what happened in the case that was given up is in the paradata log');
            assert.ok(afterwards.endedCases > before.endedCases);

            // to close the session closes the application, and the log then has that too
            await session.close();
            assert.ok(stored(database).events > afterwards.events);
        }

        finally {
            await session.close();
        }
    });

    it('is not written after every field: the paradata log would be stored whole each time', async () => {
        const database = memoryDatabase();
        const { session } = await open(database);

        try {
            assert.equal(await session.command('start'), true);

            // to begin a case, the engine writes another file, and the events of the beginning go with it
            assert.equal(session.saveBeforeLeaving(), false, 'whoever has only opened a case is asked to stay');
            await session.persist();

            const saves = database.writes.length;

            await session.command('setFieldValueAndAdvance', '1');
            await session.command('previousField');

            assert.equal(database.writes.length, saves);

            // when the page may be about to go away it is written, though the case goes on
            const before = stored(database);

            assert.equal(session.saveBeforeLeaving(), true, 'something is not stored yet');
            await session.persist();

            assert.ok(stored(database).events > before.events);
            assert.equal(session.saveBeforeLeaving(), false, 'nothing has changed since, so the operator is not asked to stay');

            // the case was not disturbed
            assert.equal(where(session.engine.getCurrentPage()), 'TRAIL_ID[1]');
            assert.equal(where(await session.command('setFieldValueAndAdvance', '1')), 'TRAIL_TEXT[1]');
            assert.equal(await session.command('setFieldValueAndAdvance', 'the end'), null);

            assert.deepEqual(stored(database).lines, ['case 001: the end']);
        }

        finally {
            await session.close();
        }
    });

    it('can be written while a command waits for the operator', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        try {
            await enterCase(session, 1, 'one');
            await session.command('onStop');

            assert.equal(await session.command('start'), true);
            await session.command('setFieldValueAndAdvance', '2');

            const before = stored(database);
            let duringTheQuestion = null;

            // the page is hidden, or about to be closed, while the engine asks what to do with the case
            ui.answers.choiceDialog = async payload => {
                session.saveBeforeLeaving();
                await session.persist();
                duringTheQuestion = stored(database);

                return payload.choices.findIndex(choice => /partial save/i.test(choice)) + 1;
            };

            assert.equal(await session.command('requestStop'), null);

            assert.ok(duringTheQuestion, 'the engine did not ask');
            assert.ok(duringTheQuestion.events > before.events);
            assert.deepEqual(duringTheQuestion.cases, ['001']);
            assert.deepEqual(stored(database).cases, ['001', '002']);
            assert.equal(session.failure, null);
        }

        finally {
            await session.close();
        }
    });

    it('can be written while logic asks for the value of a setting: the setting is kept all the same', async () => {
        const { session } = await open(memoryDatabase(), hidePage);

        try {
            assert.equal(await session.command('start'), true);

            // (what logic has kept, and has read again)
            assert.equal(await callLogic(session, 'TrailAsk'), 'answer 1');
        }

        finally {
            await session.close();
        }
    });

    it('is not written over persistent variables that the engine has yet to read, when it says something while it opens the application', async () => {
        const database = memoryDatabase();
        const first = await open(database);

        try {
            assert.equal(await first.session.command('start'), true);
            assert.equal(await callLogic(first.session, 'TrailAsk'), 'answer 1');
        }

        finally {
            await first.session.close();
        }

        // an older version of the application kept a text under the name of the first variable, which is a number now
        const store = database.entries.get('/CSPro/CommonStore.db');
        const file = path.join(temporaryDirectory, 'CommonStore.db');

        fs.writeFileSync(file, store.contents);

        const sqlite = new DatabaseSync(file);

        sqlite.exec(`insert or replace into PersistentVariables (Key, Value) values ('trailCases', '"three"')`);
        sqlite.close();
        store.contents = new Uint8Array(fs.readFileSync(file));

        const messages = [];

        const next = await open(database, async (session, input) => {
            messages.push(input.message);
            await hidePage(session);
        });

        try {
            assert.equal(messages.length, 1);
            assert.match(messages[0], /trailCases/i);

            assert.equal(await next.session.command('start'), true);
            assert.equal(await callLogic(next.session, 'TrailLastAnswer'), 'answer 1');
        }

        finally {
            await next.session.close();
        }
    });

    it('does not stop the operator when it cannot be written: that is said once, and tried again after every case', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);

        const problem = 'The paradata log could not be written.';
        const said = () => ui.messages.filter(({ level, text }) => level === 'error' && text.includes(problem)).length;

        try {
            session.engine.writeUnwrittenData = () => [problem];

            await enterCase(session, 1, 'one');
            await enterCase(session, 2, 'two');

            const without = stored(database);

            assert.deepEqual(without.cases, ['001', '002'], 'the cases are stored all the same');
            assert.equal(session.hasUnsavedWrites, false);
            assert.equal(said(), 1);

            // it works again: nothing of what happened meanwhile is missing
            delete session.engine.writeUnwrittenData;

            await enterCase(session, 3, 'three');

            assert.deepEqual(stored(database).lines, ['case 001: one', 'case 002: two', 'case 003: three']);
            assert.ok(stored(database).events > without.events);

            session.engine.writeUnwrittenData = () => [problem];

            await enterCase(session, 4, 'four');

            assert.equal(said(), 2, 'that it does not work again is said again');
            assert.equal(session.failure, null);
        }

        finally {
            delete session.engine.writeUnwrittenData;
            await session.close();
        }
    });

    it('can make the engine fail when the page is about to go away: the page is told, and the files are stored', async () => {
        const database = memoryDatabase();
        const { session, ui } = await open(database);
        const error = new WebAssembly.RuntimeError('unreachable');
        const told = [];

        ui.engineFailed = failure => told.push(failure);

        try {
            await enterCase(session, 1, 'one');

            session.writeFile(`${DIRECTORY}/report.txt`, 'what a page wrote');
            session.engine.writeUnwrittenData = () => { throw error; };

            assert.equal(session.saveBeforeLeaving(), true);
            assert.deepEqual(told, [error]);

            await session.persist();

            assert.ok(database.entries.has(`${DIRECTORY}/report.txt`));
        }

        finally {
            await session.abandon();
        }
    });
});
