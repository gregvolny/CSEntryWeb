// What the engine's pages are served: the lookups of web/engine/file-server.js, and how it starts.
//
// The service worker needs a browser (pwa.test.mjs runs it in a pretended one). What is tested here is
// the part that decides which bytes answer a request, because it is what keeps a page inside the folders
// that it may read; and what the page does when the browser is slow with the service worker.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { canServeFiles, contentTypeOf, findFile, startFileServer } from '../web/engine/file-server.js';
import { isEngineBuilt, openSession } from './helpers/session.mjs';

const text = content => new TextDecoder().decode(content);

/** A pretend session with a few files; asked: the paths that the file server looked at. */
function pretendSession(files, virtualFiles = {}) {
    const asked = [];

    return {
        asked,
        exists: path => { asked.push(path); return Object.hasOwn(files, path); },
        isDirectory: path => files[path] === null,
        readFile: path => new TextEncoder().encode(files[path]),
        module: { getVirtualFile: url => virtualFiles[url] ?? null }
    };
}

describe('the file server', () => {
    it('knows the content types of the files that pages use', () => {
        assert.equal(contentTypeOf('/dialogs/errmsg.html'), 'text/html; charset=utf-8');
        assert.equal(contentTypeOf('/action-invoker.js'), 'text/javascript; charset=utf-8');
        assert.equal(contentTypeOf('/css/COMMON.CSS'), 'text/css; charset=utf-8');
        assert.equal(contentTypeOf('/images/photo.JPG'), 'image/jpeg');
        assert.equal(contentTypeOf('/external/bootstrap/fonts/bootstrap-icons.woff2'), 'font/woff2');
        assert.equal(contentTypeOf('/reports/summary.pdf'), 'application/pdf');
    });

    it('serves a file of an unknown kind as bytes, not as something a browser would run', () => {
        assert.equal(contentTypeOf('/CSPro/data/survey.csdb'), 'application/octet-stream');
        assert.equal(contentTypeOf('/no-extension'), 'application/octet-stream');
        assert.equal(contentTypeOf('/folder.html/file'), 'application/octet-stream');
        assert.equal(contentTypeOf(''), 'application/octet-stream');
    });

    it('looks up an address that starts at the root in the HTML folder of the engine', () => {
        const session = pretendSession({
            '/Assets/html/dialogs/errmsg.html': '<html>message</html>',
            '/Assets/html/questionnaire-view/My Templates.html': '<script type="text/template"></script>'
        });

        const file = findFile(session, { rootPath: '/dialogs/errmsg.html' });

        assert.equal(text(file.content), '<html>message</html>');
        assert.equal(file.contentType, 'text/html; charset=utf-8');

        // the path of a URL is encoded
        assert.equal(text(findFile(session, { rootPath: '/questionnaire-view/My%20Templates.html' }).content), '<script type="text/template"></script>');
    });

    it('has nothing for a file that does not exist, or for a folder', () => {
        const session = pretendSession({ '/Assets/html/dialogs': null, '/Assets/html/dialogs/errmsg.html': 'x' });

        assert.equal(findFile(session, { rootPath: '/dialogs/missing.html' }), null);
        assert.equal(findFile(session, { rootPath: '/dialogs' }), null);
        assert.equal(findFile(session, { rootPath: '/' }), null);
    });

    it('does not let an address leave the HTML folder', () => {
        // what a page must not reach: the data that the operator collected
        const session = pretendSession({
            '/CSPro/csentry/Survey/data.csdb': 'the data',
            '/Assets/html/../../CSPro/csentry/Survey/data.csdb': 'the data',
            '/Assets/html/dialogs/errmsg.html': 'x'
        });

        const attempts = [
            '/../../CSPro/csentry/Survey/data.csdb',
            '/%2e%2e/%2e%2e/CSPro/csentry/Survey/data.csdb',
            '/dialogs/..%2f..%2f..%2fCSPro/csentry/Survey/data.csdb',
            '/dialogs/..\\..\\..\\CSPro\\csentry\\Survey\\data.csdb',
            '/dialogs/%2e%2e%5c%2e%2e%5cCSPro',
            '/dialogs/..',
            '/dialogs/errmsg.html%00.png',
            'dialogs/errmsg.html',
            '',
            '/%E0%A4%A'
        ];

        for( const rootPath of attempts )
            assert.equal(findFile(session, { rootPath }), null, rootPath);

        // refused before the file system is looked at
        assert.deepEqual(session.asked, []);

        // two dots inside a name are not a way out
        assert.equal(findFile(session, { rootPath: '/dialogs/errmsg..html' }), null);
        assert.deepEqual(session.asked, ['/Assets/html/dialogs/errmsg..html']);
    });

    it('answers an address of the session with what the engine has for it', () => {
        const page = new TextEncoder().encode('<p>How old are you?</p>');
        const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

        const session = pretendSession({}, {
            'http://localhost/e/abc/wlfs/1/CSPro/csentry/Survey/.CS1.html': { content: page, contentType: 'text/html' },
            'http://localhost/e/abc/wlfs/1/CSPro/csentry/Survey/images/map.png': { content: picture, contentType: '' }
        });

        // the content type is the engine's when it gives one
        assert.deepEqual(findFile(session, { url: 'http://localhost/e/abc/wlfs/1/CSPro/csentry/Survey/.CS1.html' }),
                         { content: page, contentType: 'text/html' });

        // and comes from the name otherwise
        assert.deepEqual(findFile(session, { url: 'http://localhost/e/abc/wlfs/1/CSPro/csentry/Survey/images/map.png' }),
                         { content: picture, contentType: 'image/png' });

        assert.equal(findFile(session, { url: 'http://localhost/e/abc/wlfs/9/nothing.html' }), null);
        assert.deepEqual(session.asked, []);
    });

    it('has nothing for a request that is neither', () => {
        const session = pretendSession({ '/Assets/html/undefined': 'x' });

        assert.equal(findFile(session, {}), null);
        assert.equal(findFile(session, { rootPath: 42, url: null }), null);
    });

    it('says why it cannot work where there are no service workers', async t => {
        // Node has none; neither has a page that is not on https or on localhost
        assert.equal(canServeFiles(), false);
        await assert.rejects(startFileServer(), /needs a secure address/);

        // where the address is one, it is the window: some browsers have none in a private one
        globalThis.isSecureContext = true;
        t.after(() => delete globalThis.isSecureContext);
        await assert.rejects(startFileServer(), /needs a window of the browser that is not a private one/);
    });
});

describe('the start of the file server', () => {
    /** Has the page find a browser with service workers. Returns its worker, and navigator.serviceWorker, which a test can change. */
    function pretendBrowser(t, { isRegistered = false } = { }) {
        const worker = { messages: [], postMessage: message => worker.messages.push(message) };
        const registration = { active: worker, waiting: null, installing: null };
        const registered = [];

        const container = Object.assign(new EventTarget(), {
            controller: isRegistered ? worker : null,
            ready: Promise.resolve(registration),
            getRegistration: async () => isRegistered ? registration : undefined,
            register: async (address, options) => { registered.push([String(address), options]); return registration; }
        });

        for( const [name, value] of [['navigator', { serviceWorker: container }], ['location', new URL('http://localhost/')]] ) {
            const before = Object.getOwnPropertyDescriptor(globalThis, name);

            Object.defineProperty(globalThis, name, { configurable: true, value });
            t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
        }

        return { worker, container, registered };
    }

    /** Lets everything happen that waits for nothing. */
    const calm = () => new Promise(resolve => setImmediate(resolve));

    it('registers the service worker at the first visit, and has it take the page over', async t => {
        const { worker, container, registered } = pretendBrowser(t);
        let files = null;

        startFileServer('/sw.js').then(started => files = started);
        await calm();

        // (the browser asks the server for a newer one every time: "none")
        assert.deepEqual(registered, [['/sw.js', { scope: '/', updateViaCache: 'none' }]]);
        assert.deepEqual(worker.messages, [{ type: 'csentry-claim' }]);
        assert.equal(files, null, 'the pages of an application cannot be shown before the worker has the page');

        container.controller = worker;
        container.dispatchEvent(new Event('controllerchange'));
        await calm();
        assert.match(files.baseUrl, /^http:\/\/localhost\/e\/[0-9a-f]+\/$/);
    });

    it('does not wait for a server that does not answer when the browser has the worker already', async t => {
        const { worker, container } = pretendBrowser(t, { isRegistered: true });

        container.register = () => new Promise(() => { });

        assert.match(( await startFileServer('/sw.js') ).baseUrl, /^http:\/\/localhost\/e\//);
        assert.deepEqual(worker.messages, []);
    });

    it('says so when the worker has not started after a minute, or does not take the page over', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        for( const [milliseconds, isReady] of [[60000, false], [10000, true]] ) {
            const { container } = pretendBrowser(t);
            let problem = null;

            if( !isReady )
                container.ready = new Promise(() => { });

            startFileServer('/sw.js').catch(error => problem = error.message);
            await calm();
            t.mock.timers.tick(milliseconds - 1);
            await calm();
            assert.equal(problem, null, `before ${milliseconds} ms are over`);

            t.mock.timers.tick(1);
            await calm();
            assert.equal(problem, 'The service worker of CSEntry Web did not start. Reload the page.');
        }
    });
});

describe('the file server with the engine', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 }, () => {
    let session;

    before(async () => {
        ({ session } = await openSession());
    });

    after(async () => {
        await session?.close();
    });

    it('serves the script that the pages of the engine start with, with the bridge of CSEntry Web in front', () => {
        const file = findFile(session, { rootPath: '/action-invoker.js' });

        assert.equal(file.contentType, 'text/javascript; charset=utf-8');

        const script = text(file.content);
        const bridge = script.indexOf('__csproWebViewHost');
        const engine = script.indexOf('class CSProActionInvoker');

        assert.ok(bridge >= 0, 'the bridge is there');
        assert.ok(engine > bridge, 'the script of the engine follows the bridge');
    });

    it('serves what the questionnaire viewer and the dialogs ask for', () => {
        for( const rootPath of ['/questionnaire-view/Templates.html', '/questionnaire-view/CaseViewFactory.js',
                                '/external/jquery/jquery.min.js', '/dialogs/errmsg.html', '/css/case-view2.css'] ) {
            const file = findFile(session, { rootPath });

            assert.ok(file, rootPath);
            assert.ok(file.content.length > 0, rootPath);
            assert.notEqual(file.contentType, 'application/octet-stream', rootPath);
        }
    });

    it('serves neither a folder nor a file outside the HTML folder', () => {
        // the folder of the applications is there, next to the HTML folder
        assert.equal(session.isDirectory('/CSPro'), true);
        assert.equal(session.isDirectory('/Assets/html/dialogs'), true);

        assert.equal(findFile(session, { rootPath: '/dialogs' }), null);
        assert.equal(findFile(session, { rootPath: '/../../CSPro' }), null);
        assert.equal(findFile(session, { rootPath: '/..%2f..%2fAssets/html/action-invoker.js' }), null);
        assert.equal(findFile(session, { rootPath: '/no-such-file.js' }), null);
    });
});
