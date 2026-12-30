// What an engine that writes, or that fails, inside an action of a page must not do to the page and to the operator:
//
//   Writing at once   Some actions of a page make SQLite write. The engine waits for the browser's storage then (inside
//                     fsync), but a call that a page makes at once (CS.Settings.putValue, as opposed to putValueAsync)
//                     cannot wait. It has to give its value all the same, and the engine has to work afterwards.
//   Two calls         at the same time, the first one inside such a write. The calls share one stack, so the first one
//                     may go on only when the one that started after it has ended.
//   A failure         The engine ends its program, or stops on a fault of its own code. Not only the page that called has
//                     to know: the session says so, and the operator does not go on with an engine that cannot be relied on.
//
// Node does not have the storage of a browser. test/browser/defects.mjs has the same with that storage; it calls the
// three D1, D2 and D4.
//
// The application is test/fixtures/Keep, made for these tests: a case of two fields, a question that
// logic asks when the number of the case is 999, and two functions of logic that a page can call.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';

const fixtureDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Keep');

const DIRECTORY = '/CSPro/csentry/Keep';
const PFF = `${DIRECTORY}/Keep.pff`;

// the buttons of a message box, as the engine numbers them
const OK = 1, YES = 6;

/** How long one step may take. An engine that is stuck in a call must fail a test, not stop it. */
const LIMIT = 15000;

const NO_EXIT = 'the page got no error; if the JavaScript of logic cannot end the engine\'s program any more, this test needs another way to make the engine fail';

/** What a promise came to: { value } or { error }. */
const outcomeOf = promise => promise.then(value => ({ value }), error => ({ error }));

/** The same for a call of a pretend page (an action called at once throws; the other kind gives a promise). */
const outcomeOfCall = (page, code) => outcomeOf(( async () => page.run(code) )());

/** Fails when a promise takes too long. */
function within(promise, what, milliseconds = LIMIT) {
    let timer = null;

    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} had not finished after ${milliseconds} ms`)), milliseconds);
    });

    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * An engine that has the application open and a case started, a user interface that records what
 * it is told and answers as an operator would, and pretend pages.
 */
async function openKeep() {
    const ui = createRecordingUi();

    ui.failures = [];
    ui.engineFailed = error => ui.failures.push(error);

    const { session, library } = await openSession({ ui });
    const browser = new PretendBrowser(session);

    // the dialogs of the engine: a message is closed with its button, a question gets its first answer
    ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
        if( payload.name === 'errmsg' )
            return { index: input.buttons[input.defaultButtonIndex ?? 0].index };

        if( payload.name === 'choice' )
            return { index: input.choices[0].index };

        throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);
    });

    // message boxes: the engine asks whether a page that it does not know may use it
    ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = payload => ( payload.title === 'Allow Access?' ) ? YES : OK;

    // what a device gets: the program and the file that starts it
    await library.installFiles('Keep', readFolder(fixtureDirectory).filter(file => /\.(pen|pff)$/i.test(file.path)));

    assert.equal(await session.command('initApplication', PFF), true);
    assert.equal(await session.command('start'), true);
    assert.equal(where(session.engine.getCurrentPage()), 'KEEP_ID[1]');

    return { session, ui, browser };
}

/** A pretend page at the address of the question text, with the Action Invoker as CS. */
function openPage({ session, browser }) {
    const page = browser.openPage(currentField(session.engine.getCurrentPage()).questionTextUrl);

    page.run('var CS = new CSProActionInvoker();');

    return page;
}

/** Gives up an engine that a test may have left in the middle of a call. */
const giveUp = session => within(session.abandon(), 'giving the engine up', 5000).catch(() => { });

const messagesShown = browser => browser.dialogs.filter(dialog => dialog.name === 'errmsg').map(dialog => dialog.input.message);
const questionsAsked = browser => browser.dialogs.filter(dialog => dialog.name === 'choice').map(dialog => dialog.input.title);

/**
 * What must work after an action of a page, whatever the action was: actions of both kinds, a
 * message that a page shows with the engine, and a question that logic asks in the middle of a
 * command (the case is on its first field).
 */
async function assertEngineStillWorks({ session, ui, browser }, page) {
    assert.equal(page.run('CS.Path.getSpecialPaths().application'), DIRECTORY, 'an action called at once, afterwards');
    assert.equal(await within(page.run('CS.Path.getSpecialPathsAsync().then(paths => paths.application)'), 'an action with a promise, afterwards'), DIRECTORY);

    const messagesBefore = messagesShown(browser).length;

    await within(page.run('CS.UI.alertAsync({ title: "Afterwards", text: "A message of the page" })'), 'a message of the page, afterwards');

    assert.deepEqual(messagesShown(browser).slice(messagesBefore), ['A message of the page']);

    // the logic of the second field asks a question when the number is 999, and keeps the answer
    const next = await within(session.command('setFieldValueAndAdvance', '999'), 'the command that enters the number');

    assert.equal(where(next), 'KEEP_TEXT[1]');
    assert.deepEqual(questionsAsked(browser), ['Does the engine still ask?'], 'the engine did not ask the page for the question of logic');
    assert.equal(currentField(next).alphaValue, 'answer 1');

    assert.equal(session.failure, null);
    assert.deepEqual(ui.failures, []);
    assert.deepEqual(ui.messages.filter(message => message.level === 'error'), []);
    assert.equal(session.module.csproActivationCount(), 0, 'calls into the engine that never ended');

    browser.assertNoFailures();
}

// What makes SQLite write, as a page calls it at once: what the call gives, and what a second call
// reads back.
const WRITES = [
    {
        what: 'CS.Settings.putValue',
        call: `CS.Settings.putValue({ key: "lamp", value: "kept" })`,
        gives: undefined,
        readBack: `CS.Settings.getValue({ key: "lamp" })`,
        reads: 'kept'
    },
    {
        // (the settings are made when they are first used, and nothing was saved under this key)
        what: 'the first CS.Settings.getValue',
        call: `CS.Settings.getValue({ key: "nothing", value: "the default" })`,
        gives: 'the default',
        readBack: `CS.Settings.getValue({ key: "nothing", value: "the default again" })`,
        reads: 'the default again'
    },
    {
        what: 'a CS.Sqlite.exec that writes',
        prepare: `CS.Sqlite.openAsync({ path: "notes.db", openFlags: "readWriteCreate" }).then(db => { globalThis.db = db; })`,
        call: `CS.Sqlite.exec({ db: db, sql: "create table notes(note)" }); CS.Sqlite.exec({ db: db, sql: "insert into notes values ('kept')" })`,
        gives: undefined,
        readBack: `CS.Sqlite.exec({ db: db, sql: "select note from notes" })`,
        reads: 'kept'
    },
    {
        // (KeepSetting is a function of the application: savesetting, then loadsetting)
        what: 'a CS.Logic.eval whose function saves a setting',
        call: `CS.Logic.eval({ logic: 'KeepSetting("door", "kept by logic");' })`,
        gives: 'kept by logic',
        readBack: `CS.Settings.getValue({ key: "door" })`,
        reads: 'kept by logic'
    }
];

/** The same calls with a promise: CS.Settings.putValue( becomes CS.Settings.putValueAsync(. */
const withPromise = code => code.replace(/\b(putValue|getValue|exec|eval)\(/g, '$1Async(');

describe('The engine inside an action of a page', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 120000 }, () => {
    describe('An action that a page calls at once, and that makes the engine write', () => {
        for( const write of WRITES ) {
            it(`${write.what} gives its value, what it wrote is read back, and the engine works as before`, async () => {
                const context = await openKeep();
                const page = openPage(context);

                try {
                    // an action called at once that writes nothing works (the engine asks whether the page may use it)
                    assert.equal(page.run('CS.Path.getSpecialPaths().application'), DIRECTORY);

                    if( write.prepare )
                        await within(page.run(write.prepare), 'the preparation');

                    const written = await outcomeOfCall(page, write.call);

                    assert.ok(!written.error, `${write.what} failed: ${written.error?.message}`);
                    assert.equal(written.value, write.gives);

                    assert.equal(page.run(write.readBack), write.reads);

                    await assertEngineStillWorks(context, page);
                }

                finally {
                    await giveUp(context.session);
                }
            });
        }

        it('the same four actions called with a promise give the same values', async () => {
            const context = await openKeep();
            const page = openPage(context);

            try {
                for( const write of WRITES ) {
                    if( write.prepare )
                        await within(page.run(write.prepare), 'the preparation');

                    // (two statements, for one of them: the value is the one of the last)
                    const statements = withPromise(write.call).split('; ');
                    let value;

                    for( const statement of statements )
                        value = await within(page.run(statement), write.what);

                    assert.equal(value, write.gives, write.what);
                    assert.equal(await within(page.run(withPromise(write.readBack)), write.what), write.reads, write.what);
                }

                await assertEngineStillWorks(context, page);
            }

            finally {
                await giveUp(context.session);
            }
        });
    });

    describe('A call that starts while another one is inside a write', () => {
        it('an action of a page that writes a setting and a message of another page, started in the same turn, both end', async () => {
            const context = await openKeep();
            const { session, browser } = context;

            try {
                const first = openPage(context), second = openPage(context);

                // both pages get their access first, so that the engine asks nothing in between
                for( const page of [first, second] )
                    assert.equal(await within(page.run('CS.Path.getSpecialPathsAsync().then(paths => paths.application)'), 'the first action of a page'), DIRECTORY);

                await within(session.whenIdle(), 'the engine to be idle');

                // the first call is inside its write when the second one starts
                const writing = outcomeOfCall(first, 'CS.Settings.putValueAsync({ key: "lamp", value: "kept" })');
                const showing = outcomeOfCall(second, 'CS.UI.alertAsync({ title: "Meanwhile", text: "A message of the second page" })');

                const [written, shown] = await within(Promise.all([writing, showing]), 'the two actions');

                assert.ok(!shown.error, `the message of the second page failed: ${shown.error?.message}`);
                assert.ok(!written.error, `the write of the first page failed: ${written.error?.message}`);
                assert.deepEqual(messagesShown(browser), ['A message of the second page']);

                // nothing is left in the middle of a call, and what was written is there
                await within(session.whenIdle(), 'the engine to be idle after the two actions');

                assert.equal(session.module.csproActivationCount(), 0, 'calls into the engine that never ended');
                assert.equal(await within(first.run('CS.Settings.getValueAsync({ key: "lamp" })'), 'reading the setting back'), 'kept');

                await assertEngineStillWorks(context, first);
            }

            finally {
                await giveUp(session);
            }
        });

        it('a command that saves the case and a message of a page, started in the same turn, both end', async () => {
            const context = await openKeep();
            const { session, browser } = context;

            try {
                const page = openPage(context);

                assert.equal(await within(page.run('CS.Path.getSpecialPathsAsync().then(paths => paths.application)'), 'the first action of the page'), DIRECTORY);

                // a case with something in it, on its second field
                assert.equal(where(await session.command('setFieldValueAndAdvance', '5')), 'KEEP_TEXT[1]');

                await within(session.whenIdle(), 'the engine to be idle');

                const saving = outcomeOf(session.command('partialSave'));
                const showing = outcomeOfCall(page, 'CS.UI.alertAsync({ title: "Meanwhile", text: "A message of the page" })');

                const [saved, shown] = await within(Promise.all([saving, showing]), 'the command and the action');

                assert.ok(!shown.error, `the message of the page failed: ${shown.error?.message}`);
                assert.ok(!saved.error, `the command failed: ${saved.error?.message}`);
                assert.equal(saved.value, true);
                assert.deepEqual(messagesShown(browser), ['A message of the page']);

                await within(session.whenIdle(), 'the engine to be idle after the command and the action');

                assert.equal(session.module.csproActivationCount(), 0, 'calls into the engine that never ended');

                // the case was saved, partially, and the engine takes commands
                assert.deepEqual(session.engine.getCases(true).map(summary => [summary.key, summary.isPartial]), [['005', true]]);
                assert.equal(await within(session.command('partialSave'), 'a later command'), true);

                assert.equal(session.failure, null);
                assert.deepEqual(context.ui.messages.filter(message => message.level === 'error'), []);

                browser.assertNoFailures();
            }

            finally {
                await giveUp(session);
            }
        });

        it('an action of a page that writes while a command waits for the operator ends first, and the command ends after it', async () => {
            const context = await openKeep();
            const { session, ui, browser } = context;

            try {
                const page = openPage(context);

                assert.equal(await within(page.run('CS.Path.getSpecialPathsAsync().then(paths => paths.application)'), 'the first action of the page'), DIRECTORY);

                // the question of logic stays open until the test answers it
                let answer = null;
                let whenAsked = null;

                const asked = new Promise(resolve => whenAsked = resolve);
                const showDialog = ui.answers.htmlDialog;

                ui.answers.htmlDialog = payload => ( payload.name !== 'choice' ) ? showDialog(payload) : browser.showDialog(payload, async input => {
                    whenAsked();
                    await new Promise(resolve => answer = resolve);

                    return { index: input.choices[0].index };
                });

                const order = [];
                const command = session.command('setFieldValueAndAdvance', '999').finally(() => order.push('the command'));

                await within(asked, 'the question of logic');

                await within(page.run('CS.Settings.putValueAsync({ key: "lamp", value: "kept" })').finally(() => order.push('the write')), 'the write of the page');

                assert.equal(page.run('CS.Settings.getValue({ key: "lamp" })'), 'kept');

                await within(page.run('CS.UI.alertAsync({ title: "Meanwhile", text: "A message of the page" })'), 'a message of the page');

                answer();

                assert.equal(currentField(await within(command, 'the command')).alphaValue, 'answer 1');
                assert.deepEqual(order, ['the write', 'the command']);
                assert.deepEqual(messagesShown(browser), ['A message of the page']);
                assert.equal(session.module.csproActivationCount(), 0);
                assert.equal(session.failure, null);
                assert.deepEqual(ui.messages.filter(message => message.level === 'error'), []);

                browser.assertNoFailures();
            }

            finally {
                await giveUp(session);
            }
        });
    });

    describe('An engine that fails inside an action of a page', () => {
        /** The session says that the engine failed, has told the user interface once, and takes no more commands. */
        async function assertFailureIsTold({ session, ui }) {
            // (the session may say so just after the page has its error)
            await new Promise(resolve => setImmediate(resolve));

            assert.ok(session.failure, 'the session does not say that the engine failed: session.failure is null');
            assert.deepEqual(ui.failures, [session.failure], 'ui.engineFailed was not called once, with the failure');

            // the engine was waiting on a field; it takes nothing more
            const later = await within(outcomeOf(session.command('setFieldValueAndAdvance', '1')), 'a later command');

            assert.equal(later.error, session.failure, 'a later command was not refused with the failure');
            assert.deepEqual(ui.failures, [session.failure]);
        }

        // The JavaScript that logic runs (JS.eval) has the module std of QuickJS, whose exit is the exit
        // of the engine's program: the action that ran it fails with an ExitStatus. RunJs is a function
        // of the application.
        const END_PROGRAM = `RunJs("import('std').then(std => std.exit(7)); 'asked'");`;

        for( const [way, action] of [['at once', 'eval'], ['with a promise', 'evalAsync']] ) {
            it(`because it ends its program, in an action that a page calls ${way}: the session says so, and takes no more commands`, async () => {
                const context = await openKeep();
                const page = openPage(context);

                try {
                    // the function runs JavaScript in the engine, for the page
                    assert.equal(await within(page.run(`CS.Logic.evalAsync({ logic: 'RunJs("6 * 7");' })`), 'logic that the page runs'), '42');

                    const { error } = await within(outcomeOfCall(page, `CS.Logic.${action}({ logic: ${JSON.stringify(END_PROGRAM)} })`),
                                                   'the action that ends the program');

                    // the page got an error of its own
                    assert.ok(error?.message.length > 0, NO_EXIT);

                    await assertFailureIsTold(context);

                    context.browser.assertNoFailures();
                }

                finally {
                    await giveUp(context.session);
                }
            });
        }

        // A fault of the engine's own code (a trap) throws a WebAssembly.RuntimeError out of the function
        // that was called. No action of a page is known to make one, so these two pretend it: the function
        // that the web views call is replaced by one that fails as a trap does.
        for( const [way, functionName, call] of [['at once', 'processWebMessage', 'CS.Path.getSpecialPaths()'],
                                                 ['with a promise', 'processWebMessageAsync', 'CS.Path.getSpecialPathsAsync()']] ) {
            it(`because of a fault of its own (a pretended one), in an action that a page calls ${way}: the session says so, and takes no more commands`, async () => {
                const context = await openKeep();
                const page = openPage(context);

                try {
                    assert.equal(await within(page.run('CS.Path.getSpecialPathsAsync().then(paths => paths.application)'), 'the first action of the page'), DIRECTORY);

                    const trap = new WebAssembly.RuntimeError('unreachable');
                    let calls = 0;

                    context.session.engine[functionName] = () => {
                        ++calls;

                        if( functionName === 'processWebMessage' )
                            throw trap;

                        return Promise.reject(trap);
                    };

                    const { error } = await within(outcomeOfCall(page, call), 'the action');

                    assert.equal(calls, 1, `the web views do not call engine.${functionName} any more: this test has to pretend the trap in another way`);
                    assert.ok(error, 'the page got no error');

                    await assertFailureIsTold(context);

                    context.browser.assertNoFailures();
                }

                finally {
                    await giveUp(context.session);
                }
            });
        }
    });
});
