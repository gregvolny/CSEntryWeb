// What a session promises the page that uses it (web/engine/cspro-engine.js and web-views.js), whatever application is open:
//
//   Commands    are carried out one after the other; the session says whether the engine is busy, and stores what the
//               engine has written before the operator is asked something
//   Actions     of one page are carried out one after the other, and those of a page that has gone not at all
//   Movements   that the logic of a page asks for are made when the engine does nothing else, and once
//   Windows     which window is which page, and which one may use the engine
//   The end     an engine that has failed, or is given up, does nothing any more
//   The start   from the files of the engine as they are
//
// What becomes of the commands when the engine fails is in engine-failure.test.mjs. What the storage of the browser can do
// wrong is in session-files.test.mjs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { createEngineSession, PERSISTENT_DIRECTORY } from '../web/engine/cspro-engine.js';
import { memoryDatabase } from '../web/engine/file-store.js';
import { Operator, YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { createRecordingUi, isEngineBuilt, repositoryDirectory, where } from './helpers/session.mjs';
import { assertStored } from './helpers/storage.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/** A moment in which something could happen that must not. */
const moment = () => new Promise(resolve => setTimeout(resolve, 50));

/** A question that stays open until the test answers it. */
function openQuestion() {
    const question = { };

    question.asked = new Promise(resolve => {
        question.ask = () => {
            resolve();

            return new Promise(answer => question.answer = answer);
        };
    });

    return question;
}

/** Has the engine fail when it is asked something; returns its error. */
async function makeFail(session, ask = session => session.query('failForTests', 'trap')) {
    const error = await ask(session).then(() => null, reason => reason);

    assert.ok(error, 'the engine was not made to fail');

    return error;
}

/** Opens pages that have the Action Invoker as CS. */
function pagesOf(session) {
    const browser = new PretendBrowser(session);

    return () => {
        const page = browser.openPage('http://localhost/e/test/some/page.html');

        page.run('var CS = new CSProActionInvoker();');

        return page;
    };
}


describe('The commands of a session', needsTheEngine, () => {
    it('are carried out in their order, also behind one that waits for the operator', async t => {
        // (logic asks something when the number of the case is 999)
        const question = openQuestion();
        const operator = await Operator.open(t, 'Keep', { answers: { choiceDialog: question.ask } });

        // an operator who types faster than the application answers
        const number = operator.session.command('setFieldValueAndAdvance', '999');
        const text = operator.session.command('setFieldValueAndAdvance', 'TYPED');

        await question.asked;
        await moment();
        assert.deepEqual(operator.values(), { KEEP_ID: '999', KEEP_TEXT: '' }, 'the second value did not wait for its field');

        question.answer(0);

        assert.equal(where(await number), 'KEEP_TEXT[1]');
        assert.equal(await text, null, 'the case does not end after its last field');

        const stored = await operator.stored();

        assert.deepEqual([stored['level-1'][0].keep_id, stored.keep_rec[0].keep_text], [999, 'TYPED']);
    });

    it('that the engine does not have or cannot take are refused, and those behind them are carried out', async t => {
        const operator = await Operator.open(t, 'Keep');
        const { session } = operator;
        const isUnknown = /^Error: The engine has no function named fly\.$/;
        const refused = [assert.rejects(session.command('fly', 1), isUnknown), assert.rejects(session.command('setFieldNote', 5), /Cannot pass non-string/)];

        await operator.fill({ KEEP_ID: 1 });
        await Promise.all(refused);

        assert.throws(() => session.query('fly'), isUnknown);
        assert.equal(session.failure, null, 'the engine counts as one that has failed');
        assert.equal(await operator.fill({ KEEP_TEXT: 'A' }), null);
    });

    it('what logic has written is stored before the operator is asked something, who may never come back', async t => {
        // (logic makes the data file with the places, and asks at once which of them it is)
        const database = memoryDatabase();
        let problem = 'the operator was asked nothing';

        const operator = await Operator.open(t, 'Choices', { database, answers: {
            selectDialog() {
                try {
                    assert.ok(operator.session.exists(operator.file('Places.csdb')));
                    assertStored(operator.session.FS, PERSISTENT_DIRECTORY, database);
                    problem = null;
                }

                catch( error ) {
                    problem = error.message;
                }

                return [];
            }
        } });

        await operator.fill({ CH_ID: 1, INCOME: 10, CONTENT: 1 });
        assert.equal(problem, null);
    });

    it('what a page has written is stored before the page goes on, and soon when the page does not wait', async t => {
        const database = memoryDatabase();
        const { session } = await Operator.open(t, 'Keep', { database, answers: { modalDialog: () => YES, 'notify:blockingDialog': () => YES } });
        const page = pagesOf(session)();

        // (a browser takes its time to store something)
        database.delay = 20;
        await page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`);
        assert.equal(session.hasUnsavedWrites, false, 'the page goes on, and its setting is not stored');

        database.delay = 0;
        page.run(`CS.Settings.putValue({ key: 'lamp', value: 'off' })`);
        assert.equal(session.hasUnsavedWrites, true, 'the setting is in no file');

        // (this is over long before the session looks by itself whether there is something to store, which it does every three seconds)
        for( let turn = 0; turn < 100 && session.hasUnsavedWrites; ++turn )
            await new Promise(setImmediate);

        assert.equal(session.hasUnsavedWrites, false, 'the setting is not stored');
    });
});


describe('A session says whether the engine is busy', needsTheEngine, () => {
    it('with a command, from the moment when it is given, and with the one behind it', async t => {
        // (logic asks something, and then the engine: what is to become of the case)
        const [ofLogic, ofTheEngine] = [openQuestion(), openQuestion()];
        const asked = [ofLogic, ofTheEngine];
        const { session } = await Operator.open(t, 'Keep', { answers: { choiceDialog: () => asked.shift().ask() } });

        assert.equal(session.busy, false);

        const number = session.command('setFieldValueAndAdvance', '999');

        assert.equal(session.busy, true, 'a command has been given');

        let isIdle = false;
        const idle = session.whenIdle().then(() => isIdle = true);
        const stop = session.command('requestStop');

        await ofLogic.asked;
        await moment();
        assert.deepEqual([session.busy, isIdle], [true, false], 'the first command waits for the operator');

        ofLogic.answer(0);
        await number;
        await ofTheEngine.asked;
        await moment();
        assert.deepEqual([session.busy, isIdle], [true, false], 'the second command waits for the operator');

        ofTheEngine.answer(0);
        await stop;
        await idle;
        assert.equal(session.busy, false);
    });

    it('with an action of a page', async t => {
        const access = openQuestion();
        const { session } = await Operator.open(t, 'Keep', { answers: { modalDialog: access.ask } });
        const action = pagesOf(session)().run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`);
        let isIdle = false;
        const idle = session.whenIdle().then(() => isIdle = true);

        await access.asked;
        await moment();
        assert.deepEqual([session.busy, isIdle], [true, false], 'the action waits for the operator');

        access.answer(YES);
        await action;
        await idle;
        assert.equal(session.busy, false);
    });
});


describe('The actions of a page', needsTheEngine, () => {
    /** A page that has begun two actions, one right after the other, while the operator is asked whether it may use CSPro. */
    async function beginTwoActions(t) {
        const access = openQuestion();
        const { session, ui } = await Operator.open(t, 'Keep', { answers: { modalDialog: access.ask, 'notify:blockingDialog': () => YES } });
        const openPage = pagesOf(session);
        const page = openPage();
        const actions = ['lamp', 'door'].map(key => page.run(`CS.Settings.putValueAsync({ key: '${key}', value: 'kept' })`));

        await access.asked;
        await moment();

        /** What another page finds under a key. */
        const settingOf = key => openPage().run(`CS.Settings.getValue({ key: '${key}', value: 'nothing' })`);

        return { session, ui, page, access, actions, settingOf };
    }

    it('are carried out one after the other, so the operator is asked once whether the page may use CSPro', async t => {
        const { ui, access, actions, settingOf } = await beginTwoActions(t);

        assert.equal(ui.requestsOfType('modalDialog').length, 1);

        access.answer(YES);
        await Promise.all(actions);
        assert.deepEqual(['lamp', 'door'].map(settingOf), ['kept', 'kept']);
        assert.equal(ui.requestsOfType('modalDialog').length, 1);
    });

    it('that wait for their turn are not carried out any more when the page has gone', async t => {
        const { session, page, access, settingOf } = await beginTwoActions(t);

        page.close();
        access.answer(YES);
        await session.whenIdle();
        await moment();
        assert.equal(settingOf('door'), 'nothing');
    });

    it('that wait for their turn are refused when the engine has failed meanwhile', async t => {
        const { session, ui, actions } = await beginTwoActions(t);
        const outcomes = Promise.all(actions.map(action => action.then(() => 'carried out', error => error.message)));
        const error = await makeFail(session);

        assert.deepEqual(await Promise.race([outcomes, moment()]), [error.message, error.message]);
        assert.deepEqual(ui.failures.splice(0), [error], 'the page is told once');
    });
});


describe('A movement that the logic of a page asks for', needsTheEngine, () => {
    it('is made when the engine does nothing else, and once', async t => {
        const operator = await Operator.open(t, 'Lines', { answers: { modalDialog: () => YES } });
        const { session, ui } = operator;
        const openPage = pagesOf(session);
        const page = openPage();

        await operator.fill({ LN_ID: 1 });
        await page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`);

        // another page waits for the operator, and the engine with it
        const access = openQuestion();

        ui.answers.modalDialog = access.ask;

        const action = openPage().run(`CS.Settings.getValueAsync({ key: 'lamp' })`);

        await access.asked;
        await page.run(`CS.Logic.evalAsync({ logic: 'GoToLast();' })`);
        await page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'off' })`);
        await moment();
        assert.deepEqual(ui.pages, [], 'the case moves while the other page waits');

        access.answer(YES);
        await action;
        await session.whenIdle();
        assert.deepEqual(ui.pages.map(where), ['LAST[1]']);

        // what a page does later moves nothing
        await page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`);
        await moment();
        assert.equal(ui.pages.length, 1, 'the page draws the field again, in which the operator may be typing');
    });
});


describe('The windows of the pages', needsTheEngine, () => {
    /** A page, and which windows of pages the engine knows from it. */
    async function openWindows(t) {
        const { session } = await Operator.open(t, 'Keep', { answers: { 'notify:blockingDialog': () => YES } });
        const openPage = pagesOf(session);
        const known = page => {
            const { webViewId, webViews } = JSON.parse(page.run('JSON.stringify(CS.UI.enumerateWebViews())'));

            return { own: webViewId, all: webViews.map(view => view.webViewId).sort((a, b) => a - b) };
        };

        return { session, openPage, known };
    }

    it('one that CSEntry Web has not opened, or has closed, cannot use the engine', async t => {
        const { session, openPage, known } = await openWindows(t);
        const page = openPage();
        const other = openPage();
        const isRefused = /^Error: This page was not opened by CSEntry, so it cannot use the Action Invoker\.$/;

        assert.deepEqual(known(page), { own: page.view.id, all: [page.view.id, other.view.id] });

        other.close();
        assert.throws(() => known(other), isRefused);
        await assert.rejects(other.run('CS.UI.enumerateWebViewsAsync()'), isRefused);
        assert.deepEqual(known(page), { own: page.view.id, all: [page.view.id] });

        // the engine itself is closed
        await session.close();
        assert.throws(() => known(page), isRefused);
    });

    it('a frame in a page belongs to that page', async t => {
        const { openPage, known } = await openWindows(t);
        const page = openPage();
        const frame = openPage();

        frame.close();
        frame.window.parent = page.window;
        assert.equal(known(frame).own, page.view.id);
    });

    it('one that gets another page has nothing to do with the page before', async t => {
        const { session, openPage, known } = await openWindows(t);
        const page = openPage();
        const next = session.attachWebView(page.window, { });

        await null;
        assert.notEqual(next.id, page.view.id);
        assert.deepEqual(known(page), { own: next.id, all: [next.id] });

        // whoever closes the page before does not close the one that is there now
        page.close();
        await null;
        assert.deepEqual(known(page), { own: next.id, all: [next.id] });
    });
});


describe('An engine that has come to its end', needsTheEngine, () => {
    // (the page asks the engine itself for much, past the session: the fields and the values of a form, for example)
    for( const [how, ask] of [
        ['a fault of its code, when the session asked it something', session => session.query('failForTests', 'trap')],
        ['an exception, when the page itself asked it something', session => session.engine.failForTests('exception')],
        ['the end of its program, when the page itself asked it something', session => session.engine.failForTests('abort')]
    ] ) {
        it(`because of ${how}: the page is told once, and nothing more is asked`, async t => {
            const failures = [];
            const session = await createEngineSession({ ui: { ...createRecordingUi(), engineFailed: error => failures.push(error) } });

            t.after(() => session.abandon());

            await makeFail(session, ask);

            assert.ok(session.failure, 'the session does not know it');
            assert.deepEqual(failures, [session.failure]);
            assert.throws(() => session.query('getState'), reason => reason === session.failure);
        });
    }

    it('because it was given up asks nothing any more, also when its question was waiting until the files are stored', async t => {
        const database = memoryDatabase();
        const { session, ui } = await Operator.open(t, 'Keep', { database, answers: { choiceDialog: () => 0 } });
        const write = t.mock.method(database, 'write');

        // (logic asks something when the number of the case is 999)
        database.silent = true;
        session.writeFile('/CSPro/note.txt', 'to be stored first');

        const number = assert.rejects(session.command('setFieldValueAndAdvance', '999'));

        while( write.mock.callCount() === 0 )
            await moment();

        const end = session.abandon();

        database.silent = false;
        await Promise.all([number, end]);
        await moment();
        assert.deepEqual(ui.requests, []);
    });
});


describe('A session starts', needsTheEngine, () => {
    it('from the files of the engine, says when they are at fault, and looks for them again the next time', async t => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'csentry-engine-'));
        const copy = name => fs.copyFileSync(path.join(repositoryDirectory, 'web', name), path.join(folder, name));
        const start = () => createEngineSession({ ui: createRecordingUi(), moduleUrl: pathToFileURL(path.join(folder, 'CSPro.js')) });

        t.after(() => fs.rmSync(folder, { recursive: true, force: true }));

        fs.writeFileSync(path.join(folder, 'package.json'), '{ "type": "module" }');
        copy('CSPro.js');
        copy('CSPro.wasm');

        await assert.rejects(start(), error => {
            assert.match(error.message, /CSPro\.data/);
            assert.equal(error.isOfProgram, true, 'nobody says that it is the program that has to be loaded again');

            return true;
        });

        copy('CSPro.data');

        const session = await start();

        assert.match(session.info.version, /^\d+\.\d+\.\d+/);
        await session.close();
    });

    it('from the same files as the one before, whatever that one did with them', async t => {
        const file = '/Assets/html/action-invoker.js';
        const first = await createEngineSession({ ui: createRecordingUi() });

        t.after(() => first.close());

        const script = first.readTextFile(file);

        // (written over, not written anew)
        const stream = first.FS.open(file, 'r+');

        first.FS.write(stream, new Uint8Array(100), 0, 100, 0);
        first.FS.close(stream);
        assert.notEqual(first.readTextFile(file), script);

        const second = await createEngineSession({ ui: createRecordingUi() });

        t.after(() => second.close());
        assert.equal(second.readTextFile(file), script, 'the next engine has a file that the one before has changed');
    });

    it('with the limits for the network that the page wants', async t => {
        const session = await createEngineSession({ ui: createRecordingUi(), networkLimits: { response: 5000, uploadSpeed: 0 } });

        t.after(() => session.close());
        assert.deepEqual(session.networkLimits(), { response: 5000, stall: 180000, uploadSpeed: 0 });
    });
});
