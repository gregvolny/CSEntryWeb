// What an application gets when it asks for something that a browser does not have (a socket, an FTP
// server, a sign-in to Dropbox, a watch of the position, a serial port, ...), and how a wait on the
// message bus goes in an engine that has one thread; and what a page gets for a map that is none.
//
// The rule for all of them: the application is told no with a sentence that an operator understands,
// nothing pretends to have worked, and the case that is being entered goes on.
//
// The applications are test/fixtures/Limits, made for these tests (the number entered in its first
// field chooses what the logic of the second field asks for, and the second field shows what logic
// got), and test/fixtures/Watch.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';

const YES = 6;

// what the second field of Limits asks for (see Limits.ent.apc)
const GETOS = '1', FTP_WITH_PASSWORD = '2', FTP = '3', DROPBOX = '4', BUS_WAIT = '5', SOCKET = '6';

const NO_SOCKETS = 'Sockets are not available in the browser.';
const NO_FTP = 'Synchronization error: FTP is not available in the browser.';
const NO_SIGN_IN = 'Synchronization error: Signing in to this service is not available in the browser.';
const NO_WATCH = 'Watching the position is not available in the browser. Geolocation.getCurrentPosition reads one position at a time.';

/** What a promise came to: { value } or { error }. */
const outcomeOf = promise => promise.then(value => ({ value }), error => ({ error }));

/** What a call that a page makes came to, whether the call throws at once or gives a promise. */
const outcomeOfCall = (page, code) => outcomeOf(( async () => page.run(code) )());

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/**
 * An engine that has an application of test/fixtures open and a case started, a user interface that
 * records what it is told, and the messages that the engine showed (the operator closes each one).
 */
async function openApplication(name) {
    const ui = createRecordingUi();

    ui.failures = [];
    ui.engineFailed = error => ui.failures.push(error);

    const { session, library } = await openSession({ ui });
    const browser = new PretendBrowser(session);
    const messages = [];

    ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
        if( payload.name !== 'errmsg' )
            throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);

        messages.push(input.message);

        return { index: input.buttons[input.defaultButtonIndex ?? 0].index };
    });

    // the engine asks whether a page that it does not know may use it
    ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => YES;

    // what a device gets: the program and the file that starts it
    await library.installFiles(name, readFolder(path.join(repositoryDirectory, 'test', 'fixtures', name)).filter(file => /\.(pen|pff)$/i.test(file.path)));

    assert.equal(await session.command('initApplication', `/CSPro/csentry/${name}/${name}.pff`), true);
    assert.equal(await session.command('start'), true);

    const field = () => currentField(session.engine.getCurrentPage());

    /** A page of the application (the question text of the first field), with CS ready to use. */
    const openPage = () => {
        const page = browser.openPage(field().questionTextUrl);
        page.run('var CS = new CSProActionInvoker();');
        return page;
    };

    /**
     * Checks that the engine did not fail and that it still takes a command: the case is still open,
     * and it is saved when something was entered in it (entered: true).
     */
    const assertUsable = async ({ entered = false } = {}) => {
        assert.equal(session.failure, null);
        assert.deepEqual(ui.failures, []);
        assert.notEqual(session.engine.getCurrentPage(), null, 'no case is open any more');
        assert.equal(await session.command('partialSave'), entered);
        browser.assertNoFailures();
    };

    return { session, ui, browser, messages, field, openPage, assertUsable };
}

const options = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

describe('What a browser does not have', options, () => {
    it('a socket: a page that opens one is told that there are none', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();

            // to a server, to wait for connections (no host), with a promise and at once
            for( const call of ['CS.Socket.openAsync({ host: "127.0.0.1", port: 9, timeout: 800 })',
                                'CS.Socket.openAsync({ port: 0 })',
                                'CS.Socket.openAsync({ protocol: "udp", port: 0 })',
                                'CS.Socket.open({ host: "127.0.0.1", port: 9, timeout: 800 })'] ) {
                const { error, value } = await outcomeOfCall(page, call);

                assert.ok(error, `${call} gave ${JSON.stringify(value)}: nothing was connected, so nothing must be given`);
                assert.equal(error.message, `Error running action 'Socket.open': ${NO_SOCKETS}`, call);
            }

            // no socket exists, so there is nothing to send to
            const { error } = await outcomeOfCall(page, 'CS.Socket.sendAsync({ socketId: 1, text: "x" })');
            assert.equal(error?.message, "Error running action 'Socket.send': No socket is associated with the ID '1'.");

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    it('a socket: logic that opens one is told, and the case goes on', async () => {
        const { session, messages, field, assertUsable } = await openApplication('Limits');

        try {
            const page = await session.command('setFieldValueAndAdvance', SOCKET);

            assert.equal(where(page), 'LIMITS_RESULT[1]');
            assert.equal(field().alphaValue, 'socket');
            assert.equal(messages.length, 1);
            assert.ok(messages[0].endsWith(`Error running action 'Socket.open': ${NO_SOCKETS}`), messages[0]);

            assert.equal(where(await session.command('setFieldValueAndAdvance', field().alphaValue)), 'LIMITS_COMMENT[1]');
            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });

    // The engine asks for the user name and the password of an FTP server before it connects. With
    // them or without them, the operator is told why there is no connection, is not asked to sign in,
    // and logic goes on with the 0 that syncconnect gives when it fails.
    for( const [how, number] of [['with a user name and a password', FTP_WITH_PASSWORD], ['without a user name', FTP]] ) {
        it(`FTP in logic, ${how}: syncconnect gives 0, the operator is told why, and the case goes on`, async () => {
            const { session, ui, messages, field, assertUsable } = await openApplication('Limits');

            try {
                const { error, value: page } = await outcomeOf(session.command('setFieldValueAndAdvance', number));

                assert.equal(error, undefined, `the command failed (${error?.message}): the refusal cut off the logic of the field`);
                assert.equal(where(page), 'LIMITS_RESULT[1]');
                assert.equal(field().alphaValue, 'ftp 0');
                assert.deepEqual(messages, [NO_FTP]);
                assert.deepEqual(ui.requestsOfType('loginDialog'), []);

                assert.equal(where(await session.command('setFieldValueAndAdvance', field().alphaValue)), 'LIMITS_COMMENT[1]');
                await assertUsable({ entered: true });
            }

            finally {
                await session.close();
            }
        });
    }

    it('Dropbox in logic: syncconnect gives 0 and the operator is told why', async () => {
        const { session, messages, field, assertUsable } = await openApplication('Limits');

        try {
            const page = await session.command('setFieldValueAndAdvance', DROPBOX);

            assert.equal(where(page), 'LIMITS_RESULT[1]');
            assert.equal(field().alphaValue, 'dropbox 0');
            assert.deepEqual(messages, [NO_SIGN_IN]);

            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });

    it('FTP and Dropbox from a page: the error of Sync.connect says why', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();

            for( const [call, sentence] of [['CS.Sync.connectAsync({ connection: { url: "ftp://127.0.0.1/", username: "u", password: "p" } })', NO_FTP],
                                            ['CS.Sync.connectAsync({ connection: { url: "ftps://127.0.0.1/", username: "u", password: "p" } })', NO_FTP],
                                            ['CS.Sync.connect({ connection: { url: "ftp://127.0.0.1/", username: "u", password: "p" } })', NO_FTP],
                                            ['CS.Sync.connectAsync({ connection: { type: "Dropbox" } })', NO_SIGN_IN]] ) {
                const { error } = await outcomeOfCall(page, call);

                assert.equal(error?.message, `Error running action 'Sync.connect': ${sentence}`, call);
            }

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    it('a watch of the position: logic that starts one is told, and the case goes on', async () => {
        const { session, messages, field, assertUsable } = await openApplication('Watch');

        try {
            // leaving the first field runs the logic of the second one, which starts the watch
            const { error, value: page } = await outcomeOf(session.command('setFieldValueAndAdvance', '1'));

            assert.equal(error, undefined, `the command failed: ${error?.message}`);
            assert.equal(where(page), 'WATCH_RESULT[1]');
            assert.equal(field().alphaValue, 'watch');
            assert.equal(messages.length, 1);
            assert.ok(messages[0].endsWith(`Error running action 'Geolocation.watchPosition': ${NO_WATCH}`), messages[0]);

            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });

    it('a watch of the position: a page that starts one is told, at once or with a promise', async () => {
        const { session, openPage, assertUsable } = await openApplication('Watch');

        try {
            const page = openPage();

            for( const call of ['CS.Geolocation.watchPositionAsync({ channel: "position", interval: 2000 })',
                                'CS.Geolocation.watchPosition({ channel: "position", interval: 2000 })'] ) {
                const { error } = await outcomeOfCall(page, call);

                assert.equal(error?.message, `Error running action 'Geolocation.watchPosition': ${NO_WATCH}`, call);
                assert.equal(session.failure, null, `${call} made the engine fail: ${session.failure?.message}`);
            }

            // no watch was started
            assert.equal(await page.run('CS.Geolocation.listWatchesAsync().then(function(watches) { return JSON.stringify(watches); })'), '[]');

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    // These already say no in a way that leaves the engine usable; the test keeps it so.
    it('WebAssembly modules, serial ports, R, databases, Wi-Fi Direct, the secure store: each says that it is not there', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();

            assert.equal(await page.run('CS.Wasm.isAvailableAsync()'), false);
            assert.equal(await page.run('CS.WifiP2p.getStateAsync().then(function(state) { return JSON.stringify(state); })'), '{"ok":true,"supported":false}');

            for( const [call, message] of [
                ['CS.Wasm.loadAsync({ path: "geo.wasm" })', "Error running action 'Wasm.load': WebAssembly modules cannot be run in this version of CSPro."],
                ['CS.Serial.listPortsAsync()', "Error running action 'Serial.listPorts': Serial ports are not available in the browser."],
                ['CS.Serial.openAsync({ port: "COM1" })', "Error running action 'Serial.open': Serial ports are not available in the browser."],
                ['CS.R.startAsync()', "Error running action 'R.start': R is not supported on this platform."],
                ['CS.Rdbms.openAsync({ connection: "postgresql://localhost/x" })',
                 "Error running action 'Rdbms.open': RDBMS access is not supported on this platform."]] ) {
                const { error } = await outcomeOfCall(page, call);

                assert.equal(error?.message, message, call);
            }

            // (secrets are not for a page that the engine does not know)
            const { error } = await outcomeOfCall(page, 'CS.SecureStore.putAsync({ alias: "probe", value: "secret" })');
            assert.match(error?.message ?? '', /^Error running action 'SecureStore\.put': The SecureStore actions cannot be used by an external caller\./);

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    // getos has two documented codes, 10 (Windows) and 20 (Android). The engine in the browser is the
    // portable engine and answers 20, so an application that asks "is this Android?" to choose a touch
    // layout gets it; the name tells the browser apart.
    it('getos: the code of the portable engine, and a name that tells the browser apart', async () => {
        const { session, field, assertUsable } = await openApplication('Limits');

        try {
            await session.command('setFieldValueAndAdvance', GETOS);

            assert.match(field().alphaValue, /^20 WASM;/);
            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });

    it('getos: a version behind the name, where logic asks for the details', async () => {
        const { session, field } = await openApplication('Limits');

        try {
            await session.command('setFieldValueAndAdvance', GETOS);

            assert.match(field().alphaValue, /^20 WASM;./);
            assert.doesNotMatch(field().alphaValue, /TODO/);
        }

        finally {
            await session.close();
        }
    });
});

describe('A wait on the message bus', options, () => {
    /** What a page gets from a call that answers with a message or with nothing, as a plain object. */
    const messageOf = async (page, call) => JSON.parse(await page.run(
        `${call}.then(function(message) { return JSON.stringify(( message === undefined ) ? null : message); })`));

    it('in logic: a message that a page posts while logic waits arrives', async () => {
        const { session, field, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();

            // (the engine asks once whether the page may use it; not while logic waits)
            assert.equal(page.run('JSON.stringify(CS.MessageBus.poll({ channel: "answers" }))'), '[]');

            // logic waits up to three seconds; the page posts after a moment
            let posted = null;
            const timer = setTimeout(() => posted = outcomeOfCall(page, 'CS.MessageBus.post({ channel: "answers", data: { answer: 42 } })'), 150);

            await session.command('setFieldValueAndAdvance', BUS_WAIT);
            clearTimeout(timer);

            assert.ok(posted, 'nothing else ran while logic waited: the page could not post');
            assert.equal(( await posted ).error, undefined);

            const message = JSON.parse(field().alphaValue || 'null');

            assert.equal(message?.channel, 'answers');
            assert.equal(message.source, 'webview');
            assert.deepEqual(message.data, { answer: 42 });

            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });

    it('in a page: the page and the engine go on while it waits, and a message that another page posts arrives', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        try {
            const waiter = openPage();
            const other = openPage();

            // (the engine asks once whether a page may use it)
            assert.equal(await other.run('CS.MessageBus.pollAsync({ channel: "late" }).then(function(messages) { return messages.length; })'), 0);

            // nothing comes: the wait ends at its timeout, and the page has gone on meanwhile
            let timerRan = false;
            setTimeout(() => timerRan = true, 50);

            assert.equal(await messageOf(waiter, 'CS.MessageBus.waitAsync({ channel: "late", timeout: 600 })'), null);
            assert.ok(timerRan, 'no timer ran during a wait of 600 ms: the wait held the only thread');

            // something comes; before it does, the operator can go on: the engine takes a command
            let ended = false;
            const waiting = messageOf(waiter, 'CS.MessageBus.waitAsync({ channel: "late", timeout: 30000 })').finally(() => ended = true);

            await pause(150);

            const { error } = await outcomeOf(session.command('partialSave'));

            assert.equal(error, undefined, `the engine took no command while a page waited: ${error?.message}`);
            assert.equal(ended, false, 'the command was only run when the wait of the page had ended');

            other.run('CS.MessageBus.post({ channel: "late", data: "from the other page" })');

            const message = await waiting;

            assert.equal(message?.data, 'from the other page');
            assert.equal(message.channel, 'late');

            // and is taken only once
            assert.equal(await waiter.run('CS.MessageBus.pollAsync({ channel: "late" }).then(function(messages) { return messages.length; })'), 0);

            await session.whenIdle();
            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    // A call that a page makes at once cannot be suspended, and while it runs nothing can post: so
    // it takes what is there, and says so instead of holding the page for the time of the wait.
    it('in a page, at once: takes a message that is there, looks once when asked to, and otherwise says how to wait', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();

            page.run('CS.MessageBus.post({ channel: "ready", data: 1 })');
            assert.equal(page.run('JSON.stringify(CS.MessageBus.wait({ channel: "ready", timeout: 400 }))').includes('"data":1'), true);

            assert.equal(page.run('CS.MessageBus.wait({ channel: "ready", timeout: 0 })'), undefined);

            const started = Date.now();
            const { error, value } = await outcomeOfCall(page, 'CS.MessageBus.wait({ channel: "ready", timeout: 400 })');

            assert.ok(error, `the wait gave ${JSON.stringify(value)} after ${Date.now() - started} ms in which nothing else could run`);
            assert.equal(error.message, "Error running action 'MessageBus.wait': MessageBus.wait can only wait for a message from an asynchronous call "
                                        + '(MessageBus.waitAsync). MessageBus.poll takes the messages that are there.');

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });

    // The wait that the engine itself carries out is the wait of logic. A page reaches it too, when it
    // runs logic that waits, or when it has not got the bridge of CSEntry Web that waits in the page:
    // the test asks the engine as such a page does. The engine finishes first what started last, and a
    // command that waits for the operator started before the wait, so the command could only go on
    // when the wait has ended: the wait gives way.
    it('in the engine: gives way to a command that the operator has just answered', async () => {
        const { session, ui, messages, field, openPage, assertUsable } = await openApplication('Limits');

        try {
            const page = openPage();
            assert.equal(page.run('JSON.stringify(CS.MessageBus.poll({ channel: "none" }))'), '[]');

            // (37099 is MessageBus.wait in the engine's table of actions)
            const waitInEngine = () => session.webViews.host.runAsync(page.window, JSON.stringify({
                action: 37099, arguments: JSON.stringify({ channel: 'none', timeout: 30000 }), requestId: 1, url: page.url }));

            // the operator reads the message of the engine for 400 ms; meanwhile the page starts to wait
            const showDialog = ui.answers.htmlDialog;
            let waiting = null;

            ui.answers.htmlDialog = async payload => {
                setTimeout(() => waiting = outcomeOf(Promise.resolve().then(waitInEngine)), 100);
                await pause(400);
                return showDialog(payload);
            };

            const started = Date.now();

            // (logic opens a socket, and the engine shows why it cannot)
            await session.command('setFieldValueAndAdvance', SOCKET);

            const milliseconds = Date.now() - started;

            assert.equal(messages.length, 1);
            assert.ok(waiting, 'the page did not start its wait');
            assert.ok(milliseconds < 15000, `the command went on after ${milliseconds} ms: it waited for the end of the wait of 30 seconds`);

            // the wait ended without a message, as it does at its timeout
            const { error, value } = await waiting;

            assert.equal(error, undefined);
            assert.equal(JSON.parse(value).type, 'undefined');
            assert.ok(Date.now() - started < 15000, 'the wait went on to its timeout');
            assert.equal(field().alphaValue, 'socket');

            await session.whenIdle();
            await assertUsable({ entered: true });
        }

        finally {
            await session.close();
        }
    });
});


describe('A map', options, () => {
    it('GeoJSON that a page read from somewhere: what is none, or is cut off, is an error, and the case goes on', async () => {
        const { session, openPage, assertUsable } = await openApplication('Limits');

        const map = JSON.stringify({
            type: 'FeatureCollection', features: [
                { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[10, 20], [11, 20], [11, 22], [10, 20]]] }, properties: { name: 'A' } },
                { type: 'Feature', geometry: { type: 'Point', coordinates: [12.5, 21] }, properties: null }
            ]
        });

        try {
            const page = openPage();

            for( const action of ['prepareGeometry', 'prepareGeometryAsync'] ) {
                const prepare = geoJson => {
                    page.window.geoJson = geoJson;

                    return outcomeOfCall(page, `CS.Map.${action}({ geoJson })`);
                };

                const { value } = await prepare(map);

                assert.equal(value?.featureCount, 2, action);
                assert.deepEqual(JSON.parse(value.geoJson).features.map(({ geometry }) => geometry.type), ['Polygon', 'Point']);

                // an empty file, an error page of a server, a file that did not arrive in full, something else
                for( const damaged of ['', '<html><body>Not found</body></html>', map.slice(0, 120), '{ "name": "A" }', null] ) {
                    const { error } = await prepare(damaged);

                    assert.match(error?.message ?? 'no error', /^Error running action 'Map\.prepareGeometry': The GeoJSON could not be read: ./,
                                 `${action} of ${damaged}`);
                    assert.equal(session.failure, null, `${action} of ${damaged} made the engine fail`);
                }
            }

            await assertUsable();
        }

        finally {
            await session.close();
        }
    });
});
