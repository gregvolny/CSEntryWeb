// What happens when the engine fails: an exception that the engine did not raise itself goes through
// it, its program ends, its code does something that WebAssembly stops, or the browser has no room for
// what it does. Nobody knows in what state that leaves the engine, so the session says that it failed,
// takes no more commands, and sees to it that nothing of this engine goes on. The page then starts
// another engine (test/browser/smoke.mjs and storage.mjs check that part).
//
// The engine has a function that makes it fail (failForTests in wasm/src/Bindings.cpp). The application
// is test/fixtures/Keep: its logic asks a question in the middle of a command when the number of the
// case is 999.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { memoryDatabase } from '../web/engine/file-store.js';
import { createEngineSession } from '../web/engine/cspro-engine.js';
import { YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where, withoutNextCase } from './helpers/session.mjs';
import { quotaExceeded } from './helpers/storage.mjs';

const PFF = '/CSPro/csentry/Keep/Keep.pff';

/** An engine that has the application open, and a user interface that records what it is told. */
async function openKeep(database) {
    const ui = createRecordingUi();

    ui.failures = [];
    ui.engineFailed = error => ui.failures.push(error);

    // the engine asks whether a page that it does not know may use it
    ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => YES;

    const { session, library } = await openSession({ ui, database });

    // what a device gets: the program and the file that starts it
    await library.installFiles('Keep', readFolder(path.join(repositoryDirectory, 'test', 'fixtures', 'Keep')).filter(file => /\.(pen|pff)$/i.test(file.path)).map(withoutNextCase));

    assert.equal(await session.command('initApplication', PFF), true);

    return { session, ui };
}

/** What a promise came to: { value } or { error }. */
const outcomeOf = promise => promise.then(value => ({ value }), error => ({ error }));

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Makes the engine fail beside the commands, as an action of a page does. */
const failBesideCommands = (session, kind = 'exception') => outcomeOf(session._guarded(() => session.engine.failForTests(kind)));

const errorsLogged = ui => ui.messages.filter(message => message.level === 'error').map(message => message.text);

/** Opens a page of the application, with what a page needs to call the engine. */
function openPage(session, browser = new PretendBrowser(session)) {
    const page = browser.openPage(currentField(session.engine.getCurrentPage()).questionTextUrl);

    page.run('var CS = new CSProActionInvoker();');

    return page;
}

/** Enters a case, the way the page does: the case before it, which has come to its end, is left first. */
async function enterCase(session, number, text) {
    if( session.engine.getState().started )
        await session.command('onStop');

    assert.equal(await session.command('start'), true);
    await session.command('setFieldValueAndAdvance', String(number));
    assert.equal(await session.command('setFieldValueAndAdvance', text), null);
}

/** The numbers of the cases of the application that is open. */
const casesOf = session => session.engine.getCases(true).map(summary => summary.key);

describe('An engine that fails', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 180000 }, () => {
    it('is not one that refuses something', async () => {
        const { session, ui } = await openKeep();

        try {
            // no case has been started
            const { error } = await outcomeOf(session.command('setFieldValueAndAdvance', '1'));

            assert.ok(session.isEngineError(error), `expected an error of the engine, got ${error}`);
            assert.equal(error.message, 'No case is open.');
            assert.equal(error.unexpected, false);
            assert.equal(session.isUnexpectedError(error), false);
            assert.equal(session.isFatalError(error), false);

            // nor is it one that refuses what it is given before it does anything: here, a path that is none
            const { error: refusal } = await outcomeOf(session.command('initApplication', null));

            assert.equal(refusal?.name, 'BindingError');
            assert.equal(session.isFatalError(refusal), false);

            // the engine is as it was
            assert.equal(session.failure, null);
            assert.deepEqual(ui.failures, []);
            assert.equal(await session.command('start'), true);
            assert.equal(where(session.engine.getCurrentPage()), 'KEEP_ID[1]');
        }

        finally {
            await session.close();
        }
    });

    it('is not one whose page fails at what the engine asks for: the page is told, and the engine goes on without an answer', async () => {
        const { session, ui } = await openKeep(memoryDatabase());
        const mistake = new TypeError('the dialog is missing');
        const told = [];

        // (a page with such a mistake can fail at this too)
        ui.requestFailed = (type, error) => {
            told.push([type, error]);
            throw new TypeError('the status line is missing');
        };

        try {
            assert.equal(await session.command('start'), true);

            // what the engine waits for: the question of logic
            ui.answers.htmlDialog = () => { throw mistake; };

            const { value: page, error } = await outcomeOf(session.command('setFieldValueAndAdvance', '999'));

            assert.equal(error, undefined);
            assert.equal(where(page), 'KEEP_TEXT[1]');
            assert.equal(currentField(page).dataBuffer.trim(), 'answer 0', 'logic has what it gets when the operator closes the question');
            assert.deepEqual(told, [['htmlDialog', mistake]]);

            // what it needs answered at once: whether a page may use it
            ui.answers['notify:blockingDialog'] = () => { throw mistake; };

            const refusal = await outcomeOf(( async () => openPage(session).run('CS.Path.getSpecialPaths()') )());

            assert.ok(refusal.error, 'a page may use the engine although nobody has allowed it');
            assert.deepEqual(told.slice(1), [['blockingDialog', mistake]]);

            // the case goes on, and is stored
            assert.equal(session.failure, null);
            assert.deepEqual(ui.failures, []);
            assert.equal(await session.command('setFieldValueAndAdvance', 'kept'), null);
            assert.deepEqual(casesOf(session), ['999']);
            assert.equal(session.hasUnsavedWrites, false);
        }

        finally {
            await session.abandon();
        }
    });

    it('is known by its error, also when the error reaches the page another way than through a command', async () => {
        const { session } = await openKeep();

        try {
            // what ends every engine ...
            for( const error of [new WebAssembly.RuntimeError('unreachable'), new WebAssembly.SuspendError('trying to suspend JS frames'),
                                 Object.assign(new Error('Program terminated with exit(1)'), { name: 'ExitStatus' }),
                                 new session.module.CSProEngineError('An error that nothing foresaw.', true)] )
                assert.equal(session.isFatalError(error), true, `${error.name}: ${error.message}`);

            // ... and what does not, because the engine or the page has said no
            for( const error of [new session.module.CSProEngineError('No case is open.', false), new TypeError('a mistake of the page'), null, undefined] )
                assert.equal(session.isFatalError(error), false, String(error));

            // (of an error that the engine and the page can both have, the session knows whether it was the engine's)
            const { error } = await outcomeOf(( async () => session._guarded(() => { throw new RangeError('Maximum call stack size exceeded'); }) )());

            assert.equal(session.isFatalError(error), true);
            assert.equal(session.isFatalError(new RangeError('Invalid array length')), false);
        }

        finally {
            await session.abandon();
        }
    });

    it('tells the session itself about an exception that nothing foresaw, and about the end of its program, whoever called the engine', async () => {
        for( const kind of ['exception', 'abort'] ) {
            const { session, ui } = await openKeep();

            try {
                // (the page asks the engine many things directly, and does not look at every error)
                const { error } = await outcomeOf(session.engine.failForTests(kind));

                assert.ok(error, kind);
                assert.ok(session.failure, `${kind}: the session goes on with this engine`);
                assert.equal(session.isFatalError(session.failure), true);
                assert.deepEqual(ui.failures, [session.failure]);
                assert.equal(( await outcomeOf(session.command('start')) ).error, session.failure);
            }

            finally {
                await session.abandon();
            }
        }
    });

    for( const [kind, what, isUnexpected] of [['exception', 'an exception that nothing foresaw', true],
                                              ['abort', 'the end of its program', false],
                                              ['trap', 'a fault of its code', false]] ) {
        it(`in a command, with ${what}: the command fails, the page is told once, and no more commands are taken`, async () => {
            const { session, ui } = await openKeep();

            try {
                assert.equal(await session.command('start'), true);

                const { error } = await outcomeOf(session.command('failForTests', kind));

                assert.ok(error, 'the command did not fail');
                assert.equal(session.isFatalError(error), true);
                assert.equal(session.isUnexpectedError(error), isUnexpected);
                assert.equal(session.isBusyError(error), false);
                assert.ok(error.message.length > 0);

                if( kind === 'exception' )
                    assert.equal(error.message, 'The engine was made to fail by a test.');

                // (an abort is told while the program ends, and the command then fails with an error of
                // its own that says the same)
                assert.ok(session.failure);
                assert.deepEqual(ui.failures, [session.failure]);
                assert.deepEqual(errorsLogged(ui).filter(text => text.startsWith('The engine stopped')),
                                 [`The engine stopped because of an unexpected error: ${session.failure.message}`]);

                // a later command is not run: it fails with the same error
                for( const command of ['requestStop', 'partialSave', 'start'] ) {
                    const later = await outcomeOf(session.command(command));
                    assert.equal(later.error, session.failure, `${command} was not refused`);
                }

                assert.equal(ui.failures.length, 1);

                // the page gives the engine up (this session keeps no files, so there are none to hand over)
                assert.equal(await session.abandon(), null);

                const afterwards = await outcomeOf(session.command('start'));
                assert.equal(afterwards.error?.message, 'The engine has been closed.');
            }

            finally {
                await session.abandon();
            }
        });
    }

    it('when it is asked something beside the commands: the page is told, and the engine is not asked again', async () => {
        const { session, ui } = await openKeep();

        try {
            // what the engine does when it lists the cases of a data file that is damaged
            const error = new WebAssembly.RuntimeError('memory access out of bounds');

            session.engine.getCases = () => { throw error; };

            assert.throws(() => session.query('getCases', true), thrown => thrown === error);
            assert.equal(session.failure, error);
            assert.deepEqual(ui.failures, [error]);

            assert.throws(() => session.query('getState'), thrown => thrown === error);
            assert.equal(( await outcomeOf(session.command('start')) ).error, error);
            assert.deepEqual(ui.failures, [error]);
        }

        finally {
            await session.abandon();
        }
    });

    it('before it has started: the error says whether its files are at fault, and the next attempt can succeed', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentry-web-engine-'));
        const install = name => fs.copyFileSync(path.join(repositoryDirectory, 'web', name), path.join(directory, name));
        const start = () => outcomeOf(createEngineSession({ ui: createRecordingUi(), moduleUrl: pathToFileURL(path.join(directory, 'CSPro.js')) }));

        const { instantiate } = WebAssembly;

        try {
            fs.writeFileSync(path.join(directory, 'package.json'), '{ "type": "module" }');
            install('CSPro.js');
            install('CSPro.wasm');

            // CSPro.data is missing, as when the network or the browser has lost it
            const { error: missing } = await start();

            assert.equal(missing?.isOfProgram, true);

            install('CSPro.data');

            // the browser has not enough memory for the program
            WebAssembly.instantiate = () => Promise.reject(new RangeError('WebAssembly.instantiate(): Out of memory'));

            const { error: noMemory } = await start();

            assert.match(noMemory?.message ?? 'none', /Out of memory/);
            assert.equal(noMemory.isOfProgram, false);

            WebAssembly.instantiate = instantiate;

            const { value: session, error } = await start();

            assert.equal(error, undefined);
            assert.ok(session.info, 'this engine works');
            await session.close();
        }

        finally {
            WebAssembly.instantiate = instantiate;
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('while a command waits for the operator: the command ends at once, and never goes on', async () => {
        const { session, ui } = await openKeep();

        try {
            assert.equal(await session.command('start'), true);

            // the question of logic stays open until the test answers it
            let answer = null;
            const asked = new Promise(resolve => {
                ui.answers.choiceDialog = ui.answers.htmlDialog = () => {
                    resolve();
                    return new Promise(resolveAnswer => answer = resolveAnswer);
                };
            });

            const command = outcomeOf(session.command('setFieldValueAndAdvance', '999'));
            const queued = outcomeOf(session.command('partialSave'));

            await asked;

            assert.equal(session.busy, true);

            const { error } = await failBesideCommands(session);

            assert.equal(error, session.failure);
            assert.equal(( await command ).error, session.failure, 'the command that waited for the answer ends with the failure');
            assert.equal(( await queued ).error, session.failure);
            assert.deepEqual(ui.failures, [session.failure]);

            await session.whenIdle();
            assert.equal(session.busy, false);

            // the answer comes too late: nothing of the engine reacts to it (the call that asked stays in the
            // engine for ever)
            const requests = ui.requests.length;
            const notices = ui.notices.length;

            assert.equal(session.module.csproActivationCount(), 1);

            answer(1);
            await pause(100);

            assert.equal(session.module.csproActivationCount(), 1, 'the engine went on with the command after it had failed');
            assert.equal(ui.requests.length, requests, 'the engine asked something after it had failed');
            assert.equal(ui.notices.length, notices, 'the engine told something after it had failed');
        }

        finally {
            await session.abandon();
        }
    });

    it('while its files are being saved before a question: the question is not shown any more', async () => {
        const database = memoryDatabase();
        const { session, ui } = await openKeep(database);

        try {
            assert.equal(await session.command('start'), true);
            await session.persist();

            // what has changed is stored before logic asks its question, and the browser takes its time
            const { write } = database;
            const isSaving = new Promise(resolve => {
                database.write = (...parameters) => {
                    resolve();
                    return write(...parameters);
                };
            });

            database.silent = true;
            session.writeFile('/CSPro/downloads/note.txt', new TextEncoder().encode('note'));

            const command = outcomeOf(session.command('setFieldValueAndAdvance', '999'));

            await isSaving;
            await failBesideCommands(session);

            database.silent = false;
            assert.equal(( await command ).error, session.failure);
            await session.persist();
            await pause(100);

            assert.deepEqual(ui.requests, [], 'the operator is asked by an engine that takes no answer');
        }

        finally {
            database.silent = false;
            await session.abandon();
        }
    });

    it('during a network request: the request is ended, and the engine makes no other one', async () => {
        const { session, ui } = await openKeep();

        const requests = [];

        ui.answers['notify:isNetworkConnected'] = () => true;

        // (the module's host object is the session's: the engine asks it for a fetch function)
        const { fetch } = globalThis;

        globalThis.fetch = (url, { signal } = { }) => new Promise((resolve, reject) => {
            const request = { url: String(url), aborted: false };

            requests.push(request);

            signal?.addEventListener('abort', () => {
                request.aborted = true;
                reject(new DOMException('aborted', 'AbortError'));
            });
        });

        try {
            assert.equal(await session.command('start'), true);

            const page = openPage(session);
            const connecting = outcomeOf(page.run(`CS.Sync.connectAsync({ connection: { url: "http://server.test/api", username: "u", password: "p" } })`));

            for( let attempt = 0; attempt < 200 && requests.length === 0; ++attempt )
                await pause(10);

            assert.equal(requests.length, 1, 'the engine asked the server');
            assert.equal(requests[0].aborted, false);

            await failBesideCommands(session);

            assert.equal(( await connecting ).error?.message, session.failure.message);

            await pause(50);

            assert.equal(requests[0].aborted, true);
            assert.equal(requests.length, 1);
        }

        finally {
            globalThis.fetch = fetch;
            await session.abandon();
        }
    });

    // A page's action runs outside every command, so only what the session tells the page says that
    // the engine failed. A page calls an action in two ways; the engine handles them differently.
    for( const [way, call, name, isPromise] of [['at once', 'CS.Path.getSpecialPaths()', 'processWebMessage', false],
                                                ['with a promise', 'CS.Path.getSpecialPathsAsync()', 'processWebMessageAsync', true]] ) {
        it(`in an action that a page calls ${way}: the page gets the error and the user interface is told`, async () => {
            const { session, ui } = await openKeep();
            const browser = new PretendBrowser(session);

            try {
                assert.equal(await session.command('start'), true);

                const page = openPage(session, browser);

                // the action works ... (one called at once throws; outcomeOf needs a promise either way)
                assert.equal(( await outcomeOf(( async () => page.run(call) )()) ).error, undefined);

                // ... until the function that the web views call ends as one does when an exception that
                // the engine did not raise went through it
                const made = new session.module.CSProEngineError('An error that nothing foresaw.', true);
                let calls = 0;

                session.engine[name] = () => {
                    ++calls;
                    session.module.csproOnUnexpectedError(made);

                    if( isPromise )
                        return Promise.reject(made);

                    throw made;
                };

                const { error } = await outcomeOf(( async () => page.run(call) )());

                // the page gets an error of its own, with what the engine said
                assert.equal(error?.message, made.message);
                assert.equal(session.failure, made);
                assert.deepEqual(ui.failures, [made]);

                // the engine was waiting on a field; it takes nothing more, neither from the operator nor from the page
                assert.equal(( await outcomeOf(session.command('setFieldValueAndAdvance', '1')) ).error, made);
                assert.equal(( await outcomeOf(( async () => page.run(call) )()) ).error?.message, made.message);
                assert.equal(calls, 1, 'the page called an engine that has failed');

                browser.assertNoFailures();
            }

            finally {
                await session.abandon();
            }
        });
    }

    it('because logic calls itself without an end: the page is told, and nothing waits for the engine for ever', async () => {
        for( const action of ['CS.Logic.eval', 'CS.Logic.evalAsync'] ) {
            const { session, ui } = await openKeep();

            try {
                assert.equal(await session.command('start'), true);

                const page = openPage(session);
                const logic = 'RunJs("(function again() { return 1 + again(); })()");';
                const { error } = await outcomeOf(( async () => page.run(`${action}({ logic: ${JSON.stringify(logic)} })`) )());

                // (what the browser says when a program has used up its stack)
                assert.equal(session.failure?.name, 'RangeError', action);
                assert.equal(error?.message, session.failure.message);
                assert.deepEqual(ui.failures, [session.failure]);

                // the operator goes on, and hears of it at once instead of being told that the engine is busy
                assert.equal(( await outcomeOf(session.command('setFieldValueAndAdvance', '1')) ).error, session.failure);
                assert.equal(session.busy, false);
                await session.whenIdle();
            }

            finally {
                await session.abandon();
            }
        }
    });

    it('because there is no memory left for a file: the next engine has every case but the one that was being saved', async () => {
        const database = memoryDatabase();
        const { session, ui } = await openKeep(database);

        let next = null;

        try {
            await enterCase(session, 21, 'saved');
            await session.command('onStop');
            assert.equal(await session.command('start'), true);
            await session.command('setFieldValueAndAdvance', '22');

            // A file is in memory, and gets another piece of it when it grows. The browser has none, just once, in the
            // middle of what SQLite writes.
            const { MEMFS } = session.module;
            const { expandFileStorage } = MEMFS;
            let growths = 0;

            MEMFS.expandFileStorage = (node, capacity) => {
                if( node.contents.length < capacity && /\.csdb/i.test(node.name) && ++growths === 1 )
                    throw new RangeError('Array buffer allocation failed');

                expandFileStorage.call(MEMFS, node, capacity);
            };

            const { error } = await outcomeOf(session.command('setFieldValueAndAdvance', 'not saved'));

            assert.equal(growths >= 1, true, 'the test needs a file that grows');
            assert.equal(error?.message, 'Array buffer allocation failed');
            assert.equal(session.failure, error);
            assert.deepEqual(ui.failures, [error]);

            const files = await session.abandon();

            next = await createEngineSession({ ui, files, persistent: true, baseUrl: 'http://localhost/e/next/' });

            assert.equal(await next.command('initApplication', PFF), true);
            assert.deepEqual(casesOf(next), ['021']);

            await enterCase(next, 22, 'entered again');
            assert.deepEqual(casesOf(next), ['021', '022']);
            assert.equal(next.hasUnsavedWrites, false);
        }

        finally {
            await session.abandon();
            await next?.close();
        }
    });

    it('hands its files over to the next engine, with what the browser refused to store', async () => {
        const database = memoryDatabase();
        const { session, ui } = await openKeep(database);

        const told = [];

        ui.storageFailed = error => told.push(error.name);
        ui.storageSaved = () => told.push('saved');

        const refusal = quotaExceeded();

        let next = null;

        try {
            await enterCase(session, 21, 'stored');

            // the storage is full, and the operator goes on
            database.failure = refusal;
            await enterCase(session, 22, 'only in memory');

            assert.deepEqual(told, ['QuotaExceededError']);

            await outcomeOf(session.command('failForTests', 'trap'));

            const files = await session.abandon();

            assert.equal(files.storageFailure, refusal);
            assert.ok(files.unsaved.size > 0);

            // the engine that replaces it, while the browser still refuses
            next = await createEngineSession({ ui, files, persistent: true, baseUrl: 'http://localhost/e/next/' });

            assert.equal(next.storageFailure, refusal, 'the page goes on to show that the storage is full');
            assert.equal(next.hasUnsavedWrites, true);

            assert.equal(await next.command('initApplication', PFF), true);
            assert.deepEqual(casesOf(next), ['021', '022']);

            await enterCase(next, 23, 'with the new engine');

            assert.deepEqual(told, ['QuotaExceededError'], 'the page knows that already');

            // room again
            database.failure = null;
            await next.persist();

            assert.deepEqual(told, ['QuotaExceededError', 'saved']);
            assert.equal(next.hasUnsavedWrites, false);
            assert.equal(next.storageFailure, null);

            await next.close();

            // the next visit
            const later = await openSession({ ui: createRecordingUi(), database });

            try {
                assert.equal(await later.session.command('initApplication', PFF), true);
                assert.deepEqual(casesOf(later.session), ['021', '022', '023']);
            }

            finally {
                await later.session.close();
            }
        }

        finally {
            await session.abandon();
            await next?.close();
        }
    });
});
