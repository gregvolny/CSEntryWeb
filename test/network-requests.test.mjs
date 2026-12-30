// The engine's network requests (wasm/src/WebHttpConnection.cpp and CSWeb.http in wasm/src/pre.js):
// their time limits, how they are cancelled, and what a request that goes wrong leaves behind.
//
// The first tests make the requests from a page of the engine with the Action Invoker
// (CS.Network.fetchText and the others). That is the shortest way from a test to the engine's HTTP
// client, which also carries the synchronization: no application has to be open, the engine only
// asks whether the page may use it.
//
// The tests after them synchronize as the logic of an application does, with the progress window that
// the engine shows meanwhile and its Cancel button. The application is test/fixtures/Sync, made for
// these tests: its logic has functions that call syncconnect and syncdata, and a page runs them. The
// last ones are about the synchronization that an application has of its own, without logic (the
// command "Synchronize" of the menu): test/fixtures/Levels has one.
//
// The servers are the tests' own, on this computer. The engine's own time limits are three minutes;
// the tests set short ones (session.networkLimits). The waits of the tests are generous because a
// busy computer runs timers late.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';

import { packBzip2, unpackBzip2 } from './helpers/bzip2.mjs';
import { Operator } from './helpers/entry.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';

const syncFixtureDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Sync');
const SYNC_PFF = '/CSPro/csentry/Sync/Sync.pff';

const YES = 6;

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** What a promise came to: { value } or { error }. */
const outcomeOf = promise => promise.then(value => ({ value }), error => ({ error }));

/** What a promise came to, or null when it has not settled in time. */
function within(promise, milliseconds = 5000) {
    let timer;
    const late = new Promise(resolve => timer = setTimeout(resolve, milliseconds, null));

    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Waits until a condition holds; false when it does not in time. */
async function until(condition, milliseconds = 5000) {
    for( const end = Date.now() + milliseconds; Date.now() < end; await sleep(20) ) {
        if( condition() )
            return true;
    }

    return condition();
}

/** The bytes that the server sends for /big: a pattern, so that what arrived can be checked. */
function patternBytes(length) {
    const bytes = Buffer.allocUnsafe(length);

    for( let i = 0; i < length; ++i )
        bytes[i] = i % 251;

    return bytes;
}

/**
 * A server on 127.0.0.1 whose answers come at once (/hello, /big?bytes=; /moved sends to /hello), never
 * (/hang), half (/stall, /drop), slowly (/slow?pieces=&interval=) or some time after what was sent has
 * arrived (/take?after=).
 */
async function startServer() {
    const requests = [];
    const sockets = new Set();
    const timers = new Set();

    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://placeholder');
        const entry = { path: url.pathname, closed: false };

        requests.push(entry);

        // the client let go of the connection before the response was complete
        response.on('close', () => entry.closed = !response.writableFinished);

        const number = name => parseInt(url.searchParams.get(name) || '0', 10);

        switch( url.pathname ) {
            case '/hello':
                response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                response.end('hello from the test server');
                return;

            case '/moved':
                response.writeHead(302, { Location: '/hello' }).end();
                return;

            case '/hang':
                return;

            case '/stall':
                response.writeHead(200, { 'Content-Type': 'text/plain' });
                response.write('a beginning, and then nothing more');
                return;

            case '/drop':
                response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '100000' });
                response.write('a beginning', () => request.socket.destroy());
                return;

            case '/slow': {
                response.writeHead(200, { 'Content-Type': 'text/plain' });

                let left = number('pieces');

                const timer = setInterval(() => {
                    response.write('B'.repeat(1000));

                    if( --left <= 0 ) {
                        clearInterval(timer);
                        timers.delete(timer);
                        response.end();
                    }
                }, number('interval'));

                timers.add(timer);
                return;
            }

            case '/big':
                response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(number('bytes')) });
                response.end(patternBytes(number('bytes')));
                return;

            case '/take':
                entry.received = 0;
                request.on('data', data => entry.received += data.length);
                request.on('end', () => setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/plain' }).end('taken'), number('after')));
                return;

            default:
                response.writeHead(404, { 'Content-Type': 'text/plain' });
                response.end('no such page');
        }
    });

    server.on('connection', socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}`,

        /** The newest request for a path; its closed says whether the client gave it up. */
        last: path => requests.findLast(entry => entry.path === path),

        /** How many requests have arrived. */
        count: () => requests.length,

        /** Resolves when a request for the path has arrived (false: none in 5 s). */
        arrived: (path, count = 1) => until(() => requests.filter(entry => entry.path === path).length >= count),

        /** Drops every connection, so that an engine that is still waiting gets an error. */
        dropConnections() {
            for( const socket of sockets )
                socket.destroy();
        },

        async close() {
            for( const timer of timers )
                clearInterval(timer);

            this.dropConnections();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

/**
 * A pretend CSWeb, with the smallest answers that the engine's sync client accepts. behaviour says
 * what it does with the first request of a connection (token) and with a request for cases:
 * 'answer', 'hang' (no answer ever), 'drop' (the connection is dropped without an answer), 'refuse' (the
 * user may not do that), or a function that gives one of these for each request; and which password it
 * wants (any without one).
 */
async function startPretendCSWeb() {
    const requests = [];
    const sockets = new Set();
    const behaviour = { token: 'answer', cases: 'answer', password: null };

    const server = http.createServer(async (request, response) => {
        // (an application gives the address of the API as it is: at the root of the server, or in a folder)
        const url = new URL(request.url.replace(/^\/csweb\//, '/'), 'http://placeholder');
        const entry = { path: url.pathname, method: request.method, device: request.headers['x-csw-device'], closed: false, sent: null };

        requests.push(entry);
        response.on('close', () => entry.closed = !response.writableFinished);

        // what the engine sends: JSON, which it packs when it is long
        const parts = await request.toArray().catch(() => []);
        const body = Buffer.concat(parts);

        if( body.length > 0 )
            entry.sent = JSON.parse(( body[0] === 0x78 ) ? zlib.inflateSync(body) : body);

        const json = (status, value, headers = {}) => {
            response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
            response.end(JSON.stringify(value));
        };

        /** Whether the request is to be answered; a request that is to be dropped or refused ends here. */
        const isAnswered = how => {
            const what = ( typeof how === 'function' ) ? how() : how;

            if( what === 'drop' )
                request.socket.destroy();

            if( what === 'refuse' )
                json(403, { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'This user may not send cases.', code: 'forbidden' });

            return what === 'answer';
        };

        if( url.pathname === '/api/token' ) {
            if( behaviour.password !== null && entry.sent.password !== behaviour.password ) {
                json(401, { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'invalid_credentials', code: 'invalid_credentials' });
            }

            else if( isAnswered(behaviour.token) ) {
                json(200, { credentials: { access_token: 'ACCESS-TOKEN', expires_in: 3600, token_type: 'Bearer', scope: null, refresh_token: 'REFRESH-TOKEN' },
                            user: { id: '7', roleName: 'Standard User' } });
            }
        }

        else if( url.pathname === '/api/server' ) {
            json(200, { deviceId: 'pretend-csweb', apiVersion: 3 });
        }

        else if( /^\/api\/dictionaries\/[^/]+\/cases$/.test(url.pathname) ) {
            if( isAnswered(behaviour.cases) )
                json(200, ( request.method === 'POST' ) ? { code: 200, description: 'Success' } : [],
                     { 'x-csw-current-revision': '0', 'x-csw-chunk-max-revision': '0', 'x-csw-case-range-count': '0/0' });
        }

        else {
            json(404, { code: 'not_found', message: `The pretend CSWeb has no ${url.pathname}` });
        }
    });

    server.on('connection', socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}/api`,
        port: server.address().port,
        behaviour,

        /** The requests for a path, in the order in which they arrived; device: who sends the cases; closed: the engine gave it up; sent: the JSON that it carried. */
        requestsFor: path => requests.filter(entry => entry.path === path),

        async close() {
            for( const socket of sockets )
                socket.destroy();

            await new Promise(resolve => server.close(resolve));
        }
    };
}


describe('The network requests of the engine', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 120000 }, () => {
    /**
     * An engine, a page of it and a server. call(code) runs a call of the page and gives { value }
     * or { error }, with the time that it took.
     */
    async function openEngineWithPage() {
        const server = await startServer();
        const ui = createRecordingUi();

        // the engine asks whether a page that it does not know may use it
        ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => YES;

        const { session } = await openSession({ ui });
        const browser = new PretendBrowser(session);

        const openPage = name => {
            const page = browser.openPage(`http://localhost/e/test/${name}.html`);

            page.run('var CS = new CSProActionInvoker();');

            page.call = code => {
                const started = Date.now();

                return outcomeOf(( async () => page.run(code) )()).then(outcome => ({
                    value: outcome.value,
                    error: outcome.error ? String(outcome.error.message ?? outcome.error) : undefined,
                    milliseconds: Date.now() - started
                }));
            };

            return page;
        };

        /** Ends the server and the session; a request that the engine still waits for then fails. */
        const close = async () => {
            await server.close();
            await within(session.whenIdle(), 10000);
            await session.close();
        };

        return { session, ui, server, openPage, page: openPage('network'), close };
    }

    it('has time limits of three minutes, which the page can change', async () => {
        const { session, close } = await openEngineWithPage();

        try {
            assert.deepEqual(session.networkLimits(), { response: 180000, stall: 180000, uploadSpeed: 4096 });

            // only the limits that are named change; what is not a limit, or not a time, is ignored
            assert.deepEqual(session.networkLimits({ response: 2000, somethingElse: 5, stall: -1, uploadSpeed: 'fast' }),
                             { response: 2000, stall: 180000, uploadSpeed: 4096 });

            assert.deepEqual(session.networkLimits({ stall: 0 }), { response: 2000, stall: 0, uploadSpeed: 4096 });
        }

        finally {
            await close();
        }
    });

    it('a request is for the server and not for what the browser has kept, and follows the server to another address', async t => {
        const { page, server, close } = await openEngineWithPage();
        const { fetch } = globalThis;
        const caches = [];

        t.mock.method(globalThis, 'fetch', (url, options) => {
            caches.push(options.cache);
            return fetch(url, options);
        });

        try {
            assert.equal(( await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/moved" })`) ).value, 'hello from the test server');
            assert.deepEqual(caches, ['no-store']);
        }

        finally {
            await close();
        }
    });

    it('a request that the server never answers ends at the time limit, with an error that says so', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            session.networkLimits({ response: 1000 });

            const outcome = await within(page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hang" })`), 15000);

            assert.ok(outcome, 'the request had not ended after 15 s (its limit was 1 s)');
            assert.match(outcome.error, /The server did not answer within 1 second\./);
            assert.ok(outcome.milliseconds >= 900, `it ended after ${outcome.milliseconds} ms`);

            // the engine is free again, and it let go of the connection
            assert.equal(session.busy, false);
            assert.ok(await until(() => server.last('/hang').closed), 'the server still has the connection');

            // the next request is an ordinary one
            assert.equal(( await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hello" })`) ).value, 'hello from the test server');
        }

        finally {
            await close();
        }
    });

    it('a response whose body stalls ends at the time limit', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            session.networkLimits({ stall: 1000 });

            const outcome = await within(page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/stall" })`), 15000);

            assert.ok(outcome, 'the request had not ended after 15 s (its limit was 1 s)');
            assert.match(outcome.error, /The response stopped arriving: no data for 1 second\./);
            assert.equal(session.busy, false);
            assert.ok(await until(() => server.last('/stall').closed), 'the server still has the connection');
        }

        finally {
            await close();
        }
    });

    it('a response that keeps arriving is not ended, however long it takes', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            session.networkLimits({ response: 2000, stall: 2000 });

            // 14 pieces, one every 300 ms: 4.2 s in all, more than twice each limit
            const outcome = await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/slow?pieces=14&interval=300" })`);

            assert.equal(outcome.error, undefined);
            assert.equal(outcome.value, 'B'.repeat(14000));
            assert.ok(outcome.milliseconds >= 4000, `it took ${outcome.milliseconds} ms`);
        }

        finally {
            await close();
        }
    });

    it('the page can end the requests: one that is never answered ends at once', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            const pending = page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hang" })`);

            assert.ok(await server.arrived('/hang'));
            assert.equal(session.busy, true);

            assert.equal(session.cancelRequests(), 1);

            const outcome = await within(pending);

            assert.ok(outcome, 'the request goes on after it was cancelled');
            assert.match(outcome.error, /cancell?ed/i);
            assert.equal(session.busy, false);
            assert.ok(await until(() => server.last('/hang').closed), 'the server still has the connection');

            // nothing is left to end, and the engine goes on working
            assert.equal(session.cancelRequests(), 0);
            assert.equal(( await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hello" })`) ).value, 'hello from the test server');
        }

        finally {
            await close();
        }
    });

    it('a page that goes away ends its own requests, and not those of another page', async () => {
        const { session, page, server, openPage, close } = await openEngineWithPage();

        try {
            const other = openPage('other');

            // the first page asks for something that never comes; then the other page asks for something slow
            const abandoned = page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hang" })`);
            assert.ok(await server.arrived('/hang'));

            const wanted = other.call(`CS.Network.fetchTextAsync({ url: "${server.url}/slow?pieces=5&interval=200" })`);
            assert.ok(await server.arrived('/slow'));

            page.close();

            assert.ok(await until(() => server.last('/hang').closed), 'the request of the page that went away was not ended');

            const outcome = await within(wanted, 20000);

            assert.ok(outcome, 'the request of the other page had not ended after 20 s');
            assert.equal(outcome.error, undefined);
            assert.equal(outcome.value, 'B'.repeat(5000));

            // with both requests over, the engine is free
            assert.ok(await within(session.whenIdle().then(() => true)), 'the engine is still busy');
            assert.ok(( await within(abandoned) )?.error, 'the call of the page that went away did not fail');
        }

        finally {
            await close();
        }
    });

    it('a page that goes away before its request was made: it is not made', async () => {
        const { session, ui, page, server, openPage, close } = await openEngineWithPage();

        try {
            // the operator thinks about whether the page may use the engine
            const question = new Promise(resolve => ui.answers.modalDialog = () => new Promise(answer => resolve(answer)));

            page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hang" })`);

            const answer = await question;

            page.close();
            answer(YES);

            assert.ok(await within(session.whenIdle().then(() => true)), 'the engine is still busy after the answer');
            assert.equal(server.count(), 0, 'nobody waits for what was asked of the server');

            // the engine goes on working for another page
            ui.answers.modalDialog = () => YES;
            assert.equal(( await openPage('other').call(`CS.Network.fetchTextAsync({ url: "${server.url}/hello" })`) ).value, 'hello from the test server');
        }

        finally {
            await close();
        }
    });

    it('a request that carries data gets more time for its answer, as much as the data needs', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            // one second, and one more for each 1000 bytes: 21 seconds in all
            session.networkLimits({ response: 1000, uploadSpeed: 1000 });

            const outcome = await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/take?after=2000",
                method: "POST", body: "x".repeat(20000), bodyFormat: "text" })`);

            assert.equal(server.last('/take').received, 20000);
            assert.equal(outcome.error, undefined);
            assert.equal(outcome.value, 'taken');
        }

        finally {
            await close();
        }
    });

    it('a large download arrives whole', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            const size = 32 * 1024 * 1024;
            const outcome = await page.call(`CS.Network.fetchFileAsync({ url: "${server.url}/big?bytes=${size}", path: "/CSPro/downloads/big.bin" })`);

            assert.equal(outcome.error, undefined);

            const file = session.readFile('/CSPro/downloads/big.bin');

            assert.equal(file.length, size);
            assert.equal(sha256(file), sha256(patternBytes(size)));
            assert.equal(session.busy, false);
        }

        finally {
            await close();
        }
    });

    it('a request that fails leaves the engine free', async () => {
        const { session, page, server, close } = await openEngineWithPage();

        try {
            // an address where nothing listens: a server that has been closed
            const closed = await startServer();
            await closed.close();

            const refused = await within(page.call(`CS.Network.fetchTextAsync({ url: "${closed.url}/hello" })`), 60000);

            assert.ok(refused, 'the request had not ended after 60 s');
            assert.match(refused.error, /^Error running action 'Network\.fetchText': ./);
            assert.equal(session.busy, false);
            assert.equal(session.module.csproActivationCount(), 0);

            // a response that breaks off
            const broken = await within(page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/drop" })`), 60000);

            assert.ok(broken, 'the request had not ended after 60 s');
            assert.match(broken.error, /^Error running action 'Network\.fetchText': ./);
            assert.equal(session.busy, false);

            // the engine has not failed, and it goes on working
            assert.equal(session.failure, null);
            assert.equal(( await page.call(`CS.Network.fetchTextAsync({ url: "${server.url}/hello" })`) ).value, 'hello from the test server');
        }

        finally {
            await close();
        }
    });
});


describe('A synchronization that logic runs', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 120000 }, () => {
    /**
     * An engine that has the application of test/fixtures/Sync open, a page of it, and a pretend
     * CSWeb. progress and messages are what the operator was shown.
     */
    async function openSyncApplication() {
        const csweb = await startPretendCSWeb();
        const ui = createRecordingUi();
        const { session, library } = await openSession({ ui });
        const browser = new PretendBrowser(session);

        /** The progress window: what the engine asked for, { action: "show" | "update" | "hide", message, percent }. */
        const progress = [];

        /** The messages that the engine showed: { title, message }. */
        const messages = [];

        ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => YES;
        ui.answers['notify:progress'] = payload => void progress.push(payload);

        ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
            if( payload.name !== 'errmsg' )
                throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);

            // a message: the operator closes it with its default button
            messages.push({ title: input.title, message: input.message });
            return { index: input.buttons[input.defaultButtonIndex ?? 0].index };
        });

        await library.installFiles('Sync', readFolder(syncFixtureDirectory).filter(file => /\.(pen|pff)$/i.test(file.path)));

        assert.equal(await session.command('initApplication', SYNC_PFF), true);
        assert.equal(await session.command('start'), true);

        const page = browser.openPage(currentField(session.engine.getCurrentPage()).questionTextUrl);

        page.run('var CS = new CSProActionInvoker();');

        /** Runs a function of the application's logic, as the script of a page does: { value } or { error }. */
        const runLogic = logic => outcomeOf(( async () => page.run(`CS.Logic.evalAsync({ logic: ${JSON.stringify(logic)} })`) )());

        /** Whether the progress window is on the screen. */
        const progressIsShown = () => progress.length > 0 && progress.at(-1).action !== 'hide';

        const close = async () => {
            await csweb.close();
            await within(session.whenIdle(), 10000);
            await session.close();
            browser.assertNoFailures();
        };

        return { session, csweb, page, progress, messages, runLogic, progressIsShown, close };
    }

    it('shows its progress window, and takes it away when it is over', async () => {
        const { session, csweb, progress, messages, runLogic, progressIsShown, close } = await openSyncApplication();

        try {
            assert.deepEqual(await runLogic(`GetVisitsFrom("${csweb.url}");`), { value: 1 });

            assert.deepEqual(progress.filter(step => step.action === 'show').map(step => step.message),
                             [`Connecting to ${csweb.url}...`, 'Synchronizing Visits.csdb...', 'Disconnecting...']);
            assert.equal(progressIsShown(), false);

            // (-1 while nobody knows how much will come, and then how many percent of it have come)
            const percents = progress.filter(step => step.action === 'update').map(step => step.percent);

            assert.equal(percents[0], -1);
            assert.ok(percents.includes(100) && percents.every(percent => percent >= -1 && percent <= 100), `the progress window shows ${percents} percent`);
            assert.deepEqual(messages, []);
            assert.equal(session.busy, false);
        }

        finally {
            await close();
        }
    });

    it('tells the operator when the server does not answer within the time limit', async () => {
        const { session, csweb, messages, runLogic, progressIsShown, close } = await openSyncApplication();

        try {
            // (no extra time for the data that the request carries)
            session.networkLimits({ response: 1000, uploadSpeed: 0 });
            csweb.behaviour.token = 'hang';

            const outcome = await within(runLogic(`ConnectTo("${csweb.url}");`), 15000);

            assert.ok(outcome, 'the synchronization had not ended after 15 s (the limit was 1 s)');
            assert.deepEqual(outcome, { value: 0 });
            assert.deepEqual(messages, [{ title: 'Error (100101)', message: 'Error connecting to sync service: The server did not answer within 1 second.' }]);
            assert.equal(progressIsShown(), false);
            assert.equal(session.busy, false);
            assert.ok(await until(() => csweb.requestsFor('/api/token')[0].closed), 'the server still has the connection');
        }

        finally {
            await close();
        }
    });

    it('ends at once when the operator chooses Cancel in the progress window, while the server does not answer', async () => {
        const { session, csweb, runLogic, progressIsShown, close } = await openSyncApplication();

        try {
            csweb.behaviour.token = 'hang';

            const pending = runLogic(`ConnectTo("${csweb.url}");`);

            assert.ok(await until(() => csweb.requestsFor('/api/token').length === 1 && progressIsShown()),
                      'the request was not made, or the progress window was not shown');

            // what the Cancel button of the progress window does
            session.engine.cancelProgress();

            const outcome = await within(pending);

            assert.ok(outcome, 'the synchronization goes on after Cancel');
            assert.deepEqual(outcome, { value: 0 });
            assert.equal(progressIsShown(), false);
            assert.equal(session.busy, false);
            assert.ok(await until(() => csweb.requestsFor('/api/token')[0].closed), 'the server still has the connection');

            // the engine goes on working, and the next synchronization is not cancelled
            csweb.behaviour.token = 'answer';
            assert.deepEqual(await runLogic(`ConnectTo("${csweb.url}");`), { value: 1 });
        }

        finally {
            await close();
        }
    });

    it('makes a request for cases again when it failed', async () => {
        const { session, csweb, messages, runLogic, close } = await openSyncApplication();

        try {
            // the first request for cases gets no answer: the connection is dropped
            let failures = 1;
            csweb.behaviour.cases = () => ( failures-- > 0 ) ? 'drop' : 'answer';

            const outcome = await within(runLogic(`GetVisitsFrom("${csweb.url}");`), 60000);

            assert.ok(outcome, 'the synchronization had not ended after 60 s');
            assert.equal(csweb.requestsFor('/api/dictionaries/VISITS_DICT/cases').length, 2, 'the request was not made again');
            assert.deepEqual(outcome, { value: 1 });
            assert.deepEqual(messages, []);
            assert.equal(session.busy, false);
        }

        finally {
            await close();
        }
    });

    it('ends at once when the page whose logic asks goes away, and asks for nothing more', async () => {
        const { session, csweb, page, runLogic, progressIsShown, close } = await openSyncApplication();

        try {
            // the connection is made; the request for the cases, which is made again when it fails, gets no answer
            csweb.behaviour.cases = 'hang';

            const pending = runLogic(`GetVisitsFrom("${csweb.url}");`);
            const cases = () => csweb.requestsFor('/api/dictionaries/VISITS_DICT/cases');

            assert.ok(await until(() => cases().length === 1), 'the request for the cases was not made');
            page.close();

            assert.ok(await within(session.whenIdle().then(() => true)), 'the engine is still busy after the page has gone');
            assert.equal(cases().length, 1, 'the request was made again, although nobody waits for it');
            assert.ok(await until(() => cases()[0].closed), 'the server still has the connection');
            assert.equal(progressIsShown(), false);
            assert.ok(await within(pending), 'the call of the page has not ended');

            // the operator goes on
            assert.equal(( await session.command('setFieldValueAndAdvance', '1') )?.fieldName, 'SYNC_COMMENT');
        }

        finally {
            await close();
        }
    });

    it('does not wait for timers while the page is not shown', async () => {
        // A browser runs the timers of such a page once in a second, or once in a minute. The engine gives the page a
        // moment between its steps, and a synchronization has several for each case.
        const { csweb, runLogic, close } = await openSyncApplication();
        const { setTimeout: startTimer } = globalThis;
        let timers = 0;

        try {
            globalThis.document = { hidden: true };

            globalThis.setTimeout = (callback, milliseconds, ...rest) => {
                // (the timers that ask for no time at all are those of the engine that give the page a moment)
                if( milliseconds === 0 && /CSPro\.js/.test(new Error().stack.split('\n')[2]) )
                    ++timers;

                return startTimer(callback, milliseconds, ...rest);
            };

            const outcome = await runLogic(`GetVisitsFrom("${csweb.url}");`);

            globalThis.setTimeout = startTimer;

            assert.deepEqual(outcome, { value: 1 });
            assert.equal(timers, 0, 'the synchronization waited for timers, each of which takes a second or more in such a page');
        }

        finally {
            globalThis.setTimeout = startTimer;
            delete globalThis.document;
            await close();
        }
    });
});


describe('The synchronization that an application has of its own', {
    skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 120000
}, () => {
    /**
     * An operator of Levels, which synchronizes with a pretend CSWeb.
     * @param {object} t the test
     * @param {Array<string|null>} passwords what the operator types in the window for signing in, one after the other; null: Cancel
     */
    async function open(t, passwords) {
        const csweb = await startPretendCSWeb();

        t.after(() => csweb.close());
        csweb.behaviour.password = 'the right one';

        // the program has the address of the server: its port is that of this one
        const pen = Buffer.from(unpackBzip2(fs.readFileSync(path.join(repositoryDirectory, 'test', 'fixtures', 'Levels', 'Levels.pen'))));

        assert.equal(String(csweb.port).length, 5, 'the address of the server is one digit shorter than the one in the program');
        pen.write(String(csweb.port), pen.indexOf('99999'), 'latin1');

        const signIns = [];

        const operator = await Operator.open(t, 'Levels', {
            starts: false,
            extraFiles: [{ path: 'Levels.pen', data: packBzip2(new Uint8Array(pen)) }],
            answers: {
                // (no woman: the case ends)
                messageDialog: ({ message }) => ( message === 'Another woman?' ) ? 1 : 0,

                loginDialog({ server, showInvalidError }) {
                    signIns.push(`${showInvalidError ? 'the password was wrong' : 'sign in'}: ${server}`);
                    assert.ok(passwords.length > 0, 'nobody expected to be asked again');

                    const password = passwords.shift();

                    return ( password === null ) ? null : { username: 'ana', password };
                }
            }
        });

        const enterCase = async (id, head) => {
            await operator.session.command('start');
            assert.equal(await operator.fill({ HH_ID: id, HH_HEAD: head, 'P_NAME[1]': '' }), null);
            await operator.session.command('onStop');
        };

        /** The heads of the households that the server was given since this was called last: a list for each request. */
        const given = () => {
            const requests = csweb.requestsFor('/api/dictionaries/LEVELS_DICT/cases').slice(counted);

            counted += requests.length;

            return requests.map(({ sent }) => sent.map(({ HOUSE_LEVEL: level }) => level.HOUSE_REC[0].HH_HEAD.code));
        };

        let counted = 0;

        return { operator, csweb, signIns, enterCase, given };
    }

    it('the operator signs in once, and the server gets each case once', async t => {
        const { operator, csweb, signIns, enterCase, given } = await open(t, ['a wrong one', 'the right one']);

        // (whose password it is that the operator types: the address in the program)
        const server = `http://localhost:${csweb.port}/csweb/api/`;

        await enterCase(1, 'ANA');
        await enterCase(2, 'BIA');

        assert.equal(await operator.session.command('syncApp'), true);
        assert.deepEqual(signIns, [`sign in: ${server}`, `the password was wrong: ${server}`]);
        assert.deepEqual(csweb.requestsFor('/api/token').map(({ sent }) => [sent.username, sent.password]), [['ana', 'a wrong one'], ['ana', 'the right one']]);
        assert.deepEqual(given(), [['ANA', 'BIA']]);

        // (the server keeps apart what comes from each device: the page gave this one its name, see Operator.open)
        assert.deepEqual(csweb.requestsFor('/api/dictionaries/LEVELS_DICT/cases').map(({ device }) => device), ['test-device']);

        // the next time there is only what is new
        await enterCase(3, 'CID');
        given();
        assert.equal(await operator.session.command('syncApp'), true);
        assert.deepEqual(given(), [['CID']]);
        assert.equal(signIns.length, 2, 'the operator is still signed in');
    });

    it('an operator who does not sign in sends nothing', async t => {
        const { operator, enterCase, given } = await open(t, [null]);

        await enterCase(1, 'ANA');
        assert.equal(await operator.session.command('syncApp'), false);
        assert.deepEqual(given(), []);
        assert.equal(operator.session.busy, false);
        assert.deepEqual(operator.cases().map(({ key }) => key), ['001']);
    });

    it('what the server did not take is sent the next time', async t => {
        const { operator, csweb, enterCase, given } = await open(t, ['the right one']);

        await enterCase(1, 'ANA');
        csweb.behaviour.cases = 'refuse';
        operator.asked();

        assert.equal(await operator.session.command('syncApp'), false);
        assert.deepEqual(operator.asked().filter(({ type }) => type === 'messageDialog').map(({ payload }) => payload.message),
                         ['Error connecting to sync service: Error 403']);
        assert.deepEqual(given(), [['ANA']]);

        csweb.behaviour.cases = 'answer';
        assert.equal(await operator.session.command('syncApp'), true);
        assert.deepEqual(given(), [['ANA']]);
    });
});
