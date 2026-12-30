// CSEntry Web as an application that a browser installs and starts without a network: the web app
// manifest and the icons, the list of the files that a browser keeps (server/precache.js), how the
// server sends them (server/app.js), and what becomes of them in a browser: the service worker (web/sw.js)
// and the page's module about it (web/engine/pwa.js) run in one that exists only in this test. Real browsers
// are seen by test/browser/pwa.mjs and updates.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';

import { createApp } from '../server/app.js';
import { listOfflineFiles, toWorkerScript } from '../server/precache.js';
import { isEngineBuilt, repositoryDirectory } from './helpers/session.mjs';
import { stopClock } from './helpers/time.mjs';

const webDirectory = path.join(repositoryDirectory, 'web');

const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');

/** What a list says, read from the script that the service worker loads. */
function listOfScript(script) {
    const self = { };

    new Function('self', script)(self);

    return self.CSENTRY_FILES;
}

/** The width and the height that a PNG file states at its start. */
function sizeOfPng(file) {
    const content = fs.readFileSync(file);

    assert.equal(content.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} is a PNG file`);
    assert.equal(content.subarray(12, 16).toString('latin1'), 'IHDR', file);

    return `${content.readUInt32BE(16)}x${content.readUInt32BE(20)}`;
}

/** Writes the files of a folder: { 'a/b.js': 'content', … }. */
function writeFiles(directory, files) {
    for( const [name, content] of Object.entries(files) ) {
        fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
        fs.writeFileSync(path.join(directory, name), content);
    }
}

/**
 * Changes a file. (The time of the change is set too, each time to another one: there are file
 * systems that only keep it to the second, and the server knows a changed file by its size and time.)
 */
function changeFile(file, content) {
    fs.writeFileSync(file, content);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 2000 * ++changes));
}

let changes = 0;

/** A text of at least a size that compresses well. */
const filler = (line, size) => `${line}\n`.repeat(Math.ceil(size / ( line.length + 1 )));

/** A request as a browser sends it: what comes back is neither decoded nor followed. */
function request(url, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
        http.request(url, { method, headers }, response => {
            const chunks = [];

            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        }).on('error', reject).end();
    });
}

function decoded(response) {
    const encoding = response.headers['content-encoding'];

    return ( encoding === 'br' ) ? zlib.brotliDecompressSync(response.body) :
           ( encoding === 'gzip' ) ? zlib.gunzipSync(response.body) :
           response.body;
}

function listen(app) {
    return new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
}


describe('the web app manifest and the icons', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(webDirectory, 'manifest.webmanifest'), 'utf8'));
    const page = fs.readFileSync(path.join(webDirectory, 'index.html'), 'utf8');

    it('says what a browser needs to know to install CSEntry Web', () => {
        assert.equal(manifest.name, 'CSEntry Web');
        assert.equal(manifest.short_name, 'CSEntry');
        assert.equal(manifest.lang, 'en');
        assert.equal(manifest.display, 'standalone');

        // CSEntry Web only works at the root of its site
        assert.equal(manifest.id, '/');
        assert.equal(manifest.start_url, '/');
        assert.equal(manifest.scope, '/');

        assert.match(manifest.background_color, /^#[0-9a-f]{6}$/);
        assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/);
    });

    it('has an icon of 192 and one of 512 pixels, and one of 512 that a device may cut to its own shape', () => {
        const icons = manifest.icons.map(icon => `${icon.sizes} ${icon.type} ${icon.purpose}`).sort();

        assert.deepEqual(icons, ['192x192 image/png any', '512x512 image/png any', '512x512 image/png maskable']);
    });

    it('has the files of its icons, in the sizes that it states', () => {
        for( const icon of manifest.icons )
            assert.equal(sizeOfPng(path.join(webDirectory, icon.src)), icon.sizes, icon.src);
    });

    it('is linked by the page, with the color of the browser\'s bars and the icons of the tab and of the home screen', () => {

        // (a site with a password gives the manifest only when the browser asks for it with the password)
        assert.match(page, /<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials">/);
        assert.match(page, new RegExp(`<meta name="theme-color" content="${manifest.theme_color}">`));

        const links = [...page.matchAll(/<link rel="(icon|apple-touch-icon)" href="([^"]+)"(?: type="([^"]+)")?(?: sizes="([^"]+)")?>/g)]
            .map(([, rel, href, type, sizes]) => ({ rel, href, type, sizes }));

        assert.deepEqual(links.map(link => `${link.rel} ${link.sizes ?? link.type}`).sort(),
                         ['apple-touch-icon 180x180', 'icon 32x32', 'icon 48x48', 'icon image/svg+xml']);

        for( const link of links ) {
            if( link.sizes )
                assert.equal(sizeOfPng(path.join(webDirectory, link.href)), link.sizes, link.href);

            else
                assert.match(fs.readFileSync(path.join(webDirectory, link.href), 'utf8'), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
        }
    });
});


describe('the list of the files that a browser keeps', () => {
    let directory, webFolder;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-pwa-test-'));
        webFolder = path.join(directory, 'web');

        // a small page with every kind of reference, and with things that only look like one
        writeFiles(webFolder, {
            'index.html': `<!DOCTYPE html>
                <html>
                <head>
                    <link rel="manifest" href="site.webmanifest">
                    <link rel='icon' href='icons/tab.png' sizes='32x32'>
                    <link rel="stylesheet" href="css/site.css">
                    <link rel="help" href="help.html">
                    <!-- <script src="commented-out.js"></script> -->
                </head>
                <body>
                    <a href="elsewhere.html">elsewhere</a>
                    <script type=module src=app/main.js></script>
                    <script type="module">import './app/inline.js';</script>
                    <script src="https://example.org/other-site.js"></script>
                </body>
                </html>`,

            'site.webmanifest': JSON.stringify({ name: 'Test', icons: [{ src: 'icons/home.png', sizes: '192x192' }] }),
            'css/site.css': '@import "more.css"; body { background: url("../icons/sea & sky.png"); } /* url(commented-out.png) */',
            'css/more.css': 'p { color: black; }',

            'app/main.js': `
                import one from './one.js';
                import { two } from "./two.js";
                import './three.js';
                import './traps.js';
                import * as four from '../lib/four.js';
                export * from './five.js';
                export { six } from './six.js';
                import fs from 'node:fs';
                import express from 'express';

                // import './in-a-comment.js';
                /* import('./in-a-block-comment.js') */
                const text = "import './in-a-text.js'";
                const template = \`import('./in-a-template.js') \${ import('./lazy.js') }\`;
                const pattern = /import '.\\/in-a-pattern.js'/;
                const half = 4 / 2; const other = import('./after-a-division.js'); const x = 1 / 2;

                const computed = name => import(name);
                const elsewhere = new URL('./not-relative-to-the-module.js', location.href);
                const data = new URL('./data.bin', import.meta.url);
                const worker = new URL('../sw.js', import.meta.url);
                const folder = new URL('./', import.meta.url), start = new URL('/', import.meta.url);
                const part = name => import('./part-' + name + '.js');
                const loader = { import: () => { } };

                loader.import('./a-method.js');
            `,

            'app/inline.js': 'export default 0;',
            'app/one.js': 'export default 1;',
            'app/two.js': 'export const two = 2;',
            'app/three.js': 'import "./seven.js";',
            'app/five.js': 'export const five = 5;',
            'app/six.js': 'export const six = 6;',
            'app/seven.js': 'export const seven = 7;',
            'app/lazy.js': 'export const lazy = true;',
            'app/after-a-division.js': 'export const divided = true;',
            'app/data.bin': Buffer.from([0, 1, 2, 3]),

            // (quotation marks, slashes and braces that mean something else than they seem to, and a module after them)
            'app/traps.js': [
                String.raw`const quotes = ['it\'s', "\"", 'ends with \\']; import('./after-quotes.js');`,
                String.raw`const found = /[/"]\/'/.test(quotes); import('./after-a-pattern.js');`,
                String.raw`const isQuote = text => { return /'/.test(text); }; import('./after-a-word.js');`,
                String.raw`const half = quotes.length / 2; import('./after-a-half.js'); const third = quotes.length / 3;`,
                "const price = `$ isn't \\` ${ { a: `${ 1 }` }.a + `\"` }`; import('./after-a-template.js');",
                '// the end'
            ].join('\n'),
            'app/after-quotes.js': '', 'app/after-a-pattern.js': '', 'app/after-a-word.js': '', 'app/after-a-half.js': '', 'app/after-a-template.js': '',
            'lib/four.js': 'export const four = 4;',
            'icons/tab.png': 'tab',
            'icons/home.png': 'home',
            'icons/sea & sky.png': 'background',

            // what the page does not load, however much it looks like a part of it
            'app/old.js': 'import "./older.js";',
            'app/older.js': '',
            'app/main.js.bak': 'import "./older.js";',
            'app/in-a-comment.js': '', 'app/in-a-block-comment.js': '', 'app/in-a-text.js': '', 'app/in-a-template.js': '',
            'app/in-a-pattern.js': '', 'app/not-relative-to-the-module.js': '', 'app/a-method.js': '',
            'commented-out.js': '', 'css/commented-out.png': '', 'help.html': '', 'elsewhere.html': '',
            'sw.js': 'importScripts("sw-files.js");',

            // the engine
            'CSPro.js': 'export default function createCSProModule() { return new URL("CSPro.wasm", import.meta.url).href; }',
            'CSPro.wasm': Buffer.from([0, 0x61, 0x73, 0x6D]),
            'CSPro.data': 'import "./in-the-data-of-the-engine.js";'
        });
    });

    after(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('follows what the page loads, and nothing else', async () => {
        const list = await listOfflineFiles(webFolder);

        assert.deepEqual(list.files.map(file => file.url), [
            '/',
            '/CSPro.data', '/CSPro.js', '/CSPro.wasm',
            '/app/after-a-division.js', '/app/after-a-half.js', '/app/after-a-pattern.js', '/app/after-a-template.js', '/app/after-a-word.js', '/app/after-quotes.js',
            '/app/data.bin', '/app/five.js', '/app/inline.js', '/app/lazy.js', '/app/main.js', '/app/one.js', '/app/seven.js', '/app/six.js', '/app/three.js',
            '/app/traps.js', '/app/two.js',
            '/css/more.css', '/css/site.css',
            '/icons/home.png', '/icons/sea%20%26%20sky.png', '/icons/tab.png',
            '/lib/four.js',
            '/site.webmanifest'
        ]);

        assert.deepEqual(list.missing, []);
    });

    it('gives the size and the SHA-256 of each file', async () => {
        const list = await listOfflineFiles(webFolder);

        for( const file of list.files ) {
            const content = fs.readFileSync(path.join(webFolder, ( file.url === '/' ) ? 'index.html' : decodeURIComponent(file.url.substring(1))));

            assert.equal(file.size, content.length, file.url);
            assert.equal(file.sha256, sha256(content), file.url);
        }
    });

    it('has a version that changes with any file of the list, and with no other file', async () => {
        const version = async () => ( await listOfflineFiles(webFolder) ).version;
        const start = await version();

        assert.match(start, /^[0-9a-f]{16}$/);
        assert.equal(await version(), start);

        // a file that the page does not load
        changeFile(path.join(webFolder, 'app', 'old.js'), 'import "./older.js"; // changed');
        assert.equal(await version(), start);

        // a file of the list, changed to something of the same size
        changeFile(path.join(webFolder, 'app', 'seven.js'), 'export const seven = 8;');

        const changed = await version();

        assert.notEqual(changed, start);

        changeFile(path.join(webFolder, 'app', 'seven.js'), 'export const seven = 7;');
        assert.equal(await version(), start);
    });

    it('says what the page refers to and the folder does not have', async () => {
        const complete = await listOfflineFiles(webFolder);

        fs.renameSync(path.join(webFolder, 'app', 'six.js'), path.join(webFolder, 'app', 'six.js.away'));

        try {
            const list = await listOfflineFiles(webFolder);

            assert.deepEqual(list.missing, ['app/six.js']);
            assert.ok(!list.files.some(file => file.url === '/app/six.js'));
            assert.notEqual(list.version, complete.version);
            assert.deepEqual(listOfScript(toWorkerScript(list)).missing, ['app/six.js']);
        }

        finally {
            fs.renameSync(path.join(webFolder, 'app', 'six.js.away'), path.join(webFolder, 'app', 'six.js'));
        }
    });

    it('refuses a folder without a page', async () => {
        await assert.rejects(listOfflineFiles(path.join(webFolder, 'app')), { code: 'NO_PAGE' });
    });

    it('is right again as soon as a file can be read that another program had for itself', async t => {
        const { readFile } = fsPromises;
        const { version } = await listOfflineFiles(webFolder);
        let problem = null;

        t.mock.method(fsPromises, 'readFile', async (file, ...options) => {
            if( problem !== null && String(file).endsWith('two.js') )
                throw Object.assign(new Error(`${problem}: the file cannot be read`), { code: problem });

            return readFile(file, ...options);
        });

        const listWhile = code => {
            problem = code;
            changeFile(path.join(webFolder, 'app', 'two.js'), 'export const two = 2;');

            return listOfflineFiles(webFolder);
        };

        // (a list without the file would be another version; a file that has just been deleted is missing)
        await assert.rejects(listWhile('EBUSY'), { code: 'EBUSY' });
        assert.deepEqual(( await listWhile('ENOENT') ).missing, ['app/two.js']);

        problem = null;
        assert.equal(( await listOfflineFiles(webFolder) ).version, version);
    });

    it('is written as a script for the service worker, always the same for the same files', async () => {
        const list = await listOfflineFiles(webFolder);
        const script = toWorkerScript(list);

        assert.deepEqual(listOfScript(script), { version: list.version, missing: [], files: list.files });

        // (web/sw.js reads the list from the text of the script as well, when the list arrives
        // after the worker was installed: what follows the assignment, to the last brace, is JSON)
        const assignment = /\bself\.CSENTRY_FILES\s*=\s*/.exec(script);

        assert.deepEqual(JSON.parse(script.substring(assignment.index + assignment[0].length, script.lastIndexOf('}') + 1)), listOfScript(script));
        assert.equal(toWorkerScript(await listOfflineFiles(webFolder)), script);
    });

    it('is written into a web folder for a plain web server by tools/build-pwa.mjs, unless something is missing', async () => {
        const tool = path.join(repositoryDirectory, 'tools', 'build-pwa.mjs');
        const listFile = path.join(webFolder, 'sw-files.js');
        const run = () => spawnSync(process.execPath, [tool, webFolder], { encoding: 'utf8' });

        try {
            const built = run();

            assert.equal(built.status, 0, built.stderr);
            assert.equal(fs.readFileSync(listFile, 'utf8'), toWorkerScript(await listOfflineFiles(webFolder)));
            assert.match(built.stdout, /version [0-9a-f]{16}, 28 files, \d+ bytes/);

            // (the list is no file of the list)
            assert.equal(run().status, 0);
            assert.equal(fs.readFileSync(listFile, 'utf8'), toWorkerScript(await listOfflineFiles(webFolder)));

            fs.rmSync(listFile);
            fs.renameSync(path.join(webFolder, 'CSPro.wasm'), path.join(webFolder, 'CSPro.wasm.away'));

            const incomplete = run();

            assert.equal(incomplete.status, 1);
            assert.match(incomplete.stderr, /CSPro\.wasm/);
            assert.equal(fs.existsSync(listFile), false);
        }

        finally {
            fs.rmSync(listFile, { force: true });

            if( fs.existsSync(path.join(webFolder, 'CSPro.wasm.away')) )
                fs.renameSync(path.join(webFolder, 'CSPro.wasm.away'), path.join(webFolder, 'CSPro.wasm'));
        }
    });

    it('for CSEntry Web: is the page, its modules, the engine, the manifest and the icons, without the old files of the web folder',
       { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)' }, async () => {
        const list = await listOfflineFiles(webDirectory);
        const addresses = list.files.map(file => file.url);

        assert.deepEqual(list.missing, []);

        for( const address of [
            '/', '/CSPro.js', '/CSPro.wasm', '/CSPro.data', '/manifest.webmanifest',
            '/components/csentry-mfc-view/index.js', '/components/csentry-mfc-view/app/library-view.js', '/components/csentry-mfc-view/app/pwa-view.js',
            '/components/csentry-mfc-view/tickMarks/styles.js',
            '/engine/cspro-engine.js', '/engine/file-server.js', '/engine/app-library.js', '/engine/pwa.js',
            '/icons/icon.svg', '/icons/icon-32.png', '/icons/icon-48.png', '/icons/icon-192.png', '/icons/icon-512.png',
            '/icons/icon-maskable-512.png', '/icons/apple-touch-icon-180.png'
        ] )
            assert.ok(addresses.includes(address), `${address} is in the list`);

        // the web folder holds older files that the page does not load, some of them with the names
        // of files of the engine's own pages
        for( const address of addresses ) {
            assert.doesNotMatch(address, /^\/(action-invoker\.js|csentry-mfc-view-modular\.js|cspro-api-client\.js|cspro-runtime\.js|sqlite-settings-store\.js)$/, address);
            assert.doesNotMatch(address, /^\/(dialogs|external|css|sqlite3)\//, address);
            assert.doesNotMatch(address, /\.bak$|\.map$/, address);
            assert.doesNotMatch(address, /^\/sw(-files)?\.js$/, 'the browser keeps the worker and its list itself');
        }

        // every file of the list is in the folder, as the list says
        for( const file of list.files ) {
            const content = fs.readFileSync(path.join(webDirectory, ( file.url === '/' ) ? 'index.html' : decodeURIComponent(file.url.substring(1))));

            assert.equal(file.size, content.length, file.url);
            assert.equal(file.sha256, sha256(content), file.url);
        }

        // and every module among them is one that another file of the list names
        const names = new Set(list.files.map(file => file.url.substring(file.url.lastIndexOf('/') + 1)));
        const texts = list.files.filter(file => /\.js$|^\/$/.test(file.url) && file.url !== '/CSPro.js')
                                .map(file => fs.readFileSync(path.join(webDirectory, ( file.url === '/' ) ? 'index.html' : file.url.substring(1)), 'utf8')).join('\n');

        for( const name of names ) {
            if( /\.js$/.test(name) && name !== 'CSPro.js' )
                assert.ok(texts.includes(`/${name}'`) || texts.includes(`/${name}"`), `${name} is named by the page or by a module of the list`);
        }
    });
});


describe('the server and the list', () => {
    let directory, webFolder, server, url;

    before(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-pwa-test-'));
        webFolder = path.join(directory, 'web');

        writeFiles(webFolder, {
            'index.html': '<!DOCTYPE html><script type="module" src="main.js"></script>',
            'main.js': 'import "./part.js";',
            'part.js': 'export const part = 1;',
            'unused.js': 'export const unused = true;',
            'CSPro.js': '', 'CSPro.wasm': '', 'CSPro.data': ''
        });

        // (a changed folder is offered at once here; how long that takes otherwise is seen below)
        server = await listen(createApp({ webDirectory: webFolder, applicationsDirectory: path.join(directory, 'applications'), restTime: 0 }));
        url = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        await new Promise(resolve => server?.close(resolve));
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('serves the list as a script that the browser asks for again every time', async () => {
        const response = await request(`${url}/sw-files.js`);

        assert.equal(response.status, 200);
        assert.match(response.headers['content-type'], /^application\/javascript/);
        assert.equal(response.headers['cache-control'], 'no-cache');
        assert.equal(response.body.toString(), toWorkerScript(await listOfflineFiles(webFolder)));

        assert.deepEqual(listOfScript(response.body.toString()).files.map(file => file.url),
                         ['/', '/CSPro.data', '/CSPro.js', '/CSPro.wasm', '/main.js', '/part.js']);
    });

    it('answers "not modified" while no file has changed, and with another list when one has', async () => {
        const first = await request(`${url}/sw-files.js`);
        const again = await request(`${url}/sw-files.js`, { 'If-None-Match': first.headers.etag });

        assert.equal(again.status, 304);
        assert.equal(again.body.length, 0);

        changeFile(path.join(webFolder, 'part.js'), 'export const part = 2;');

        const changed = await request(`${url}/sw-files.js`, { 'If-None-Match': first.headers.etag });

        assert.equal(changed.status, 200);

        const before = listOfScript(first.body.toString());
        const now = listOfScript(changed.body.toString());

        assert.notEqual(now.version, before.version);
        assert.equal(now.files.find(file => file.url === '/part.js').sha256, sha256('export const part = 2;'));
        assert.notEqual(before.files.find(file => file.url === '/part.js').sha256, sha256('export const part = 2;'));

        // a file that the page does not load changes nothing
        changeFile(path.join(webFolder, 'unused.js'), 'export const unused = false;');

        assert.equal(( await request(`${url}/sw-files.js`, { 'If-None-Match': changed.headers.etag }) ).status, 304);
    });

    it('makes the list from the files as they are, also when the folder has a list that was written for another server', async () => {
        fs.writeFileSync(path.join(webFolder, 'sw-files.js'), 'self.CSENTRY_FILES = { "version": "0000000000000000", "missing": [], "files": [] };\n');

        try {
            const response = await request(`${url}/sw-files.js`);

            assert.equal(response.body.toString(), toWorkerScript(await listOfflineFiles(webFolder)));
            assert.notEqual(listOfScript(response.body.toString()).version, '0000000000000000');
        }

        finally {
            fs.rmSync(path.join(webFolder, 'sw-files.js'));
        }
    });

    it('sends the list compressed to a browser that accepts it', async () => {
        const plain = await request(`${url}/sw-files.js`);
        const compressed = await request(`${url}/sw-files.js`, { 'Accept-Encoding': 'gzip, deflate, br' });

        assert.equal(compressed.headers['content-encoding'], 'br');
        assert.equal(compressed.headers['content-type'], plain.headers['content-type']);
        assert.equal(compressed.headers['cache-control'], 'no-cache');
        assert.deepEqual(decoded(compressed), plain.body);

        // (so that nothing between the server and a browser hands the wrong form to it)
        for( const { headers } of [plain, compressed] )
            assert.match(String(headers.vary), /Accept-Encoding/);

        assert.equal(( await request(`${url}/sw-files.js`, { 'Accept-Encoding': 'gzip, deflate, br', 'If-None-Match': compressed.headers.etag }) ).status, 304);
    });

    it('has no list for a folder without a page', async () => {
        const empty = path.join(directory, 'empty');

        fs.mkdirSync(empty);

        const other = await listen(createApp({ webDirectory: empty, applicationsDirectory: path.join(directory, 'applications') }));

        try {
            assert.equal(( await request(`http://127.0.0.1:${other.address().port}/sw-files.js`) ).status, 404);
        }

        finally {
            await new Promise(resolve => other.close(resolve));
        }
    });
});


describe('a web folder that changes while the server runs', () => {
    const WORKER = `${filler('// what a service worker does', 2000)}// the end of the service worker\n`;

    // two modules that belong together: neither works with the other one of another version
    const VERSION_A = {
        'index.html': '<!DOCTYPE html><title>A</title><script type="module" src="main.js"></script>',
        'main.js': 'import { nameA } from "./part.js";',
        'part.js': 'export const nameA = 1;',
        'sw.js': WORKER,
        'CSPro.js': '', 'CSPro.wasm': '', 'CSPro.data': ''
    };

    const MAIN_B = 'import { nameB } from "./part.js";';
    const PART_B = 'export const nameB = 1;';

    /** A server for one test, with a web folder of its own. */
    async function serve(t, files, options = { }) {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-pwa-test-'));
        const webFolder = path.join(directory, 'web');
        const applicationsDirectory = path.join(directory, 'applications');

        fs.mkdirSync(webFolder);
        writeFiles(webFolder, files);

        const server = await listen(createApp({ webDirectory: webFolder, applicationsDirectory, ...options }));
        const url = `http://127.0.0.1:${server.address().port}`;

        t.after(async () => {
            await new Promise(resolve => server.close(resolve));
            fs.rmSync(directory, { recursive: true, force: true });
        });

        return {
            webFolder, applicationsDirectory, url,

            /** The version that browsers are offered. */
            offered: async () => {
                const response = await request(`${url}/sw-files.js`);

                assert.equal(response.status, 200);

                return listOfScript(response.body.toString()).version;
            },

            /** The service worker that they are offered. */
            worker: async (headers = { }) => {
                const response = await request(`${url}/sw.js`, headers);

                return ( response.status === 200 ) ? decoded(response).toString() : response.status;
            },

            /** The version that the folder has. */
            there: async () => ( await listOfflineFiles(webFolder) ).version
        };
    }

    /** Watches what the server reads from now on: gives a function that waits until it has looked at the whole folder. */
    function watchServer(t) {
        let hasLooked = false;
        let underWay = 0;

        // (first it reads the files for the browsers, then the names and the times of all files)
        for( const name of ['readFile', 'readdir', 'stat'] ) {
            const original = fs.promises[name];

            t.mock.method(fs.promises, name, async (...parameters) => {
                ++underWay;

                try {
                    return await original(...parameters);
                }

                finally {
                    --underWay;
                    hasLooked ||= name === 'readdir';
                }
            });
        }

        return () => until(() => hasLooked && underWay === 0, 'the server to look at the folder');
    }

    it('is offered to browsers when nothing has changed in it for a minute: until then they are offered the version before', async t => {
        const { webFolder, offered, there } = await serve(t, VERSION_A);

        const pass = stopClock(t);

        const versionA = await there();

        assert.equal(await offered(), versionA);

        // one of the two modules has arrived, and the copy stands still for a while
        changeFile(path.join(webFolder, 'part.js'), PART_B);

        const half = await there();

        assert.notEqual(half, versionA);
        assert.equal(await offered(), versionA);
        pass(30 * 1000);
        assert.equal(await offered(), versionA);

        // the other one: from now on the folder rests
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);

        const versionB = await there();

        assert.ok(![versionA, half].includes(versionB));
        assert.equal(await offered(), versionA);

        pass(59 * 1000);
        assert.equal(await offered(), versionA);
        pass(1000);
        assert.equal(await offered(), versionB);
    });

    it('is not offered while a large file is still being copied under another name', async t => {
        const { webFolder, offered, there } = await serve(t, VERSION_A);

        const pass = stopClock(t);

        const versionA = await offered();

        // the small files have arrived: nothing changes any more in what browsers are offered
        changeFile(path.join(webFolder, 'part.js'), PART_B);
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);

        const copy = path.join(webFolder, 'CSPro.wasm.filepart');

        for( let part = 1; part <= 5; ++part ) {
            changeFile(copy, 'a part of the engine '.repeat(part));
            assert.equal(await offered(), versionA, `part ${part} of the file`);
            pass(30 * 1000);
        }

        assert.equal(await offered(), versionA);
        fs.renameSync(copy, path.join(webFolder, 'CSPro.wasm'));

        const versionB = await there();

        assert.equal(await offered(), versionA);
        pass(59 * 1000);
        assert.equal(await offered(), versionA);
        pass(1000);
        assert.equal(await offered(), versionB);
    });

    it('is offered after half an hour when something else in it never comes to rest', async t => {
        const { webFolder, offered, there } = await serve(t, VERSION_A);

        const pass = stopClock(t);

        const versionA = await offered();

        changeFile(path.join(webFolder, 'part.js'), PART_B);
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);

        const versionB = await there();

        // (a log that another program writes there, for example)
        for( let minutes = 0; minutes < 30; minutes += 5 ) {
            changeFile(path.join(webFolder, 'visits.log'), `${minutes} minutes`);
            assert.equal(await offered(), versionA, `after ${minutes} minutes`);
            pass(5 * 60 * 1000);
        }

        changeFile(path.join(webFolder, 'visits.log'), '30 minutes');
        assert.equal(await offered(), versionB);
    });

    /** Lets the server not read what has this name until somebody calls the function that it returns with null, or with another name. */
    function lockForServer(t, method, name) {
        const original = fsPromises[method];

        t.mock.method(fsPromises, method, async (file, ...options) => {
            if( path.basename(String(file)) === name )
                throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${name}'`), { code: 'EBUSY' });

            return original(file, ...options);
        });

        return other => { name = other; };
    }

    const CANNOT_READ = name => `The server cannot read all files of CSEntry Web, and offers browsers no new version until it can: EBUSY: resource busy or locked, open '${name}'`;

    it('is not offered while the server cannot read all of it: browsers go on with the version before, and the administrator is told when that lasts', async t => {
        const told = [];
        const { webFolder, offered, worker, there } = await serve(t, VERSION_A, { onProblem: problem => told.push(problem) });

        const pass = stopClock(t);

        const versionA = await offered();
        const lock = lockForServer(t, 'readFile', null);

        // another program looks through the new files, and has one after the other for itself
        for( const [name, content] of [['part.js', PART_B], ['main.js', MAIN_B]] ) {
            changeFile(path.join(webFolder, name), content);
            lock(name);
            assert.equal(await offered(), versionA);
            pass(40 * 1000);
            lock(null);
            assert.equal(await offered(), versionA);
        }

        pass(60 * 1000);

        const versionB = await offered();

        assert.equal(versionB, await there());
        assert.deepEqual(told, []);

        // one of the next files stays closed to the server (and the worker is one that it reads every time)
        for( const [name, content] of [['main.js', 'import { nameC } from "./part.js";'], ['sw.js', `// of version C\n${WORKER}`]] ) {
            changeFile(path.join(webFolder, name), content);
            lock(name);
            await offered();
            pass(59 * 1000);
            assert.equal(await offered(), versionB);
            assert.deepEqual(told, []);

            for( let minutes = 0; minutes < 3; ++minutes ) {
                pass(60 * 1000);
                assert.equal(await offered(), versionB);
                assert.equal(await worker(), WORKER);
            }

            assert.deepEqual(told.splice(0), [CANNOT_READ(name)]);
            changeFile(path.join(webFolder, name), VERSION_A[name].replace('nameA', 'nameB'));
            lock(null);
            await offered();
            pass(60 * 1000);
            assert.equal(await offered(), versionB);
            assert.deepEqual(told, []);
        }
    });

    it('is offered as soon as the server can read it, when it could not from the beginning', async t => {
        const told = [];
        const lock = lockForServer(t, 'readFile', 'main.js');
        const { url, offered, there } = await serve(t, VERSION_A, { onProblem: problem => told.push(problem) });
        const { mock } = t.mock.method(console, 'error', () => { });

        // (404 would tell a browser that this server has no list)
        for( const address of ['/sw-files.js', '/sw.js'] )
            assert.equal(( await request(url + address) ).status, 500);

        assert.deepEqual(told, [CANNOT_READ('main.js')]);
        assert.equal(mock.callCount(), 2);

        lock(null);
        assert.equal(await offered(), await there());
    });

    it('is offered although the server cannot look into one of the folders', async t => {
        const told = [];
        const { webFolder, offered, there } = await serve(t, { ...VERSION_A, 'of others/notes.txt': 'notes' }, { onProblem: problem => told.push(problem) });

        const pass = stopClock(t);

        lockForServer(t, 'readdir', 'of others');

        const versionA = await offered();

        changeFile(path.join(webFolder, 'part.js'), PART_B);
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);
        assert.equal(await offered(), versionA);
        pass(60 * 1000);
        assert.equal(await offered(), await there());
        assert.notEqual(await offered(), versionA);
        assert.deepEqual(told, []);
    });

    it('looks at it by itself: a version counts from when it came, and not from when the next browser asks', async t => {
        const pass = stopClock(t);

        t.mock.timers.enable({ apis: ['setInterval'] });

        const { webFolder, offered, there } = await serve(t, VERSION_A);
        const versionA = await offered();
        const serverHasLooked = watchServer(t);

        changeFile(path.join(webFolder, 'part.js'), PART_B);
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);

        pass(15 * 1000);
        t.mock.timers.tick(15 * 1000);
        await serverHasLooked();
        pass(60 * 1000);
        t.mock.timers.tick(60 * 1000);

        const versionB = await offered();

        assert.equal(versionB, await there());
        assert.notEqual(versionB, versionA);
    });

    it('is offered with the service worker that belongs to it', async t => {
        const { webFolder, offered, worker, there } = await serve(t, VERSION_A);
        const workerB = `// of version B\n${WORKER}`;

        const pass = stopClock(t);

        const versionA = await offered();

        // the worker of the next version has arrived, and its files are on their way
        changeFile(path.join(webFolder, 'sw.js'), workerB);
        assert.equal(await worker(), WORKER);
        assert.equal(await worker({ 'Accept-Encoding': 'br' }), WORKER);
        assert.equal(await offered(), versionA);

        changeFile(path.join(webFolder, 'part.js'), PART_B);
        changeFile(path.join(webFolder, 'main.js'), MAIN_B);
        pass(30 * 1000);
        assert.equal(await worker(), WORKER);
        assert.equal(await offered(), versionA);

        pass(60 * 1000);
        assert.equal(await worker(), workerB);
        assert.equal(await worker({ 'Accept-Encoding': 'gzip' }), workerB);
        assert.equal(await offered(), await there());

        // a version that differs only in its worker is one, too
        const versionB = await offered();

        changeFile(path.join(webFolder, 'sw.js'), WORKER);
        assert.equal(await worker(), workerB);
        pass(60 * 1000);
        assert.equal(await worker(), WORKER);
        assert.equal(await offered(), versionB);
    });

    it('is offered at once when the server starts: what is there then is the version', async t => {
        const serverHasLooked = watchServer(t);
        const { webFolder, offered, there } = await serve(t, VERSION_A);
        const versionA = await there();

        await serverHasLooked();

        // (also when half of the next one is there before the first browser asks)
        changeFile(path.join(webFolder, 'part.js'), PART_B);
        assert.equal(await offered(), versionA);
    });

    // (On Windows, a copy has the times of what it is a copy of; a folder on another computer goes by the clock of that; and
    // somebody can set the clock of this one while the server runs.)
    for( const [when, minutes] of [['an hour ago', 60], ['an hour from now', -60]] ) {
        it(`is offered a minute after the server has seen it, also when its files are of ${when}`, async t => {
            const pass = stopClock(t);
            const { webFolder, offered, there } = await serve(t, VERSION_A);
            const versionA = await there();

            assert.equal(await offered(), versionA);
            t.mock.timers.enable({ apis: ['Date'], now: Date.now() + minutes * 60 * 1000 });

            changeFile(path.join(webFolder, 'part.js'), PART_B);
            changeFile(path.join(webFolder, 'main.js'), MAIN_B);

            assert.equal(await offered(), versionA);
            pass(59 * 1000);
            assert.equal(await offered(), versionA);
            pass(1000);
            assert.equal(await offered(), await there());
            assert.notEqual(await offered(), versionA);
        });
    }

    it('still has the version before while its page is missing', async t => {
        const { webFolder, offered, there } = await serve(t, VERSION_A);

        const pass = stopClock(t);

        const versionA = await offered();

        fs.rmSync(path.join(webFolder, 'index.html'));
        pass(60 * 60 * 1000);
        assert.equal(await offered(), versionA);

        writeFiles(webFolder, { 'index.html': VERSION_A['index.html'].replace('<title>A', '<title>B') });
        assert.notEqual(await there(), versionA);
        assert.equal(await offered(), versionA);
        pass(60 * 1000);
        assert.equal(await offered(), await there());
    });

    it('has no list yet, instead of none at all, while it is being filled for the first time', async t => {
        const { webFolder, url, offered, worker, there } = await serve(t, { 'sw.js': WORKER });

        // (a browser takes 404 for "this server has no list", and gives up what it keeps in the end)
        for( const address of ['/sw-files.js', '/sw.js'] ) {
            const response = await request(url + address);

            assert.equal(response.status, 503, address);
            assert.equal(response.body.toString(), 'CSEntry Web is not complete on this server.');
        }

        writeFiles(webFolder, VERSION_A);
        assert.equal(await offered(), await there());
        assert.equal(await worker(), WORKER);

        // without the worker, too, nothing here is CSEntry Web
        const other = await serve(t, { 'notes.txt': 'another folder' });

        assert.equal(( await request(`${other.url}/sw-files.js`) ).status, 404);
        assert.equal(await other.worker(), 404);
    });

    it('never gives browsers a service worker that is not all there', async t => {
        const parts = [WORKER.substring(0, 1500), '', WORKER.substring(0, WORKER.lastIndexOf('//'))];
        const { webFolder, url, worker } = await serve(t, VERSION_A, { restTime: 0 });
        const whole = await request(`${url}/sw.js`);

        assert.equal(whole.status, 200);
        assert.match(whole.headers['content-type'], /^application\/javascript/);
        assert.equal(whole.headers['cache-control'], 'no-cache');
        assert.equal(whole.body.toString(), WORKER);
        assert.equal(( await request(`${url}/sw.js`, { 'If-None-Match': whole.headers.etag }) ).status, 304);

        // it is being replaced, and only a part of the new one is there: browsers are given the one before
        for( const part of parts ) {
            fs.writeFileSync(path.join(webFolder, 'sw.js'), part);

            assert.equal(await worker(), WORKER);
            assert.equal(await worker({ 'Accept-Encoding': 'br' }), WORKER);
        }

        // (a file from Windows ends its lines with two characters, and a last empty line does not matter)
        const other = `// another one\r\n${WORKER.replaceAll('\n', '\r\n')}\r\n`;

        fs.writeFileSync(path.join(webFolder, 'sw.js'), other);
        assert.equal(await worker({ 'Accept-Encoding': 'br' }), other);
        assert.equal(await worker({ 'If-None-Match': whole.headers.etag }), other);

        fs.rmSync(path.join(webFolder, 'sw.js'));
        assert.equal(await worker(), 404);

        // a server that has never seen it whole has none
        for( const part of parts ) {
            const started = await serve(t, { ...VERSION_A, 'sw.js': part });

            for( const address of ['/sw.js', '/sw-files.js'] ) {
                const response = await request(started.url + address);

                assert.equal(response.status, 503, address);
                assert.equal(response.body.toString(), 'The service worker of CSEntry Web is not complete on this server.');
            }
        }
    });

    it('ends its service worker with the line that the server looks for', async t => {
        const own = fs.readFileSync(path.join(webDirectory, 'sw.js'), 'utf8');
        const { worker } = await serve(t, { ...VERSION_A, 'sw.js': own });

        assert.equal(await worker(), own);
    });

    it('gives a file that was replaced by another one of the same size and date as a changed one', async t => {
        const { webFolder, applicationsDirectory, url, offered } = await serve(t, { ...VERSION_A, 'part.js': filler('export const nameA = 1;', 4000) }, { restTime: 0 });

        writeFiles(applicationsDirectory, { 'Survey/Survey.pen': 'compiled once' });

        for( const [address, file, content] of [
            ['/part.js', path.join(webFolder, 'part.js'), filler('export const nameA = 2;', 4000)],
            ['/applications/Survey/Survey.pen', path.join(applicationsDirectory, 'Survey', 'Survey.pen'), 'compiled more']
        ] ) {
            // (a date without a part of a millisecond: that is all that can be given to a file here)
            const date = new Date(2026, 0, 1);

            fs.utimesSync(file, date, date);

            const { size, mtimeMs } = fs.statSync(file);
            const version = await offered();
            const before = [];

            for( const encoding of ['identity', 'br'] )
                before.push([encoding, await request(url + address, { 'Accept-Encoding': encoding })]);

            // (as a program does that unpacks an archive, or a build that gives every file the same date)
            await new Promise(resolve => setTimeout(resolve, 30));
            fs.writeFileSync(file, content);
            fs.utimesSync(file, date, date);
            assert.deepEqual([fs.statSync(file).size, fs.statSync(file).mtimeMs], [size, mtimeMs]);

            for( const [encoding, has] of before ) {
                const now = await request(url + address, { 'Accept-Encoding': encoding, 'If-None-Match': has.headers.etag, 'If-Modified-Since': has.headers['last-modified'] });

                assert.equal(now.status, 200, `${address} as ${encoding}`);
                assert.equal(decoded(now).toString(), content, address);
                assert.notEqual(now.headers.etag, has.headers.etag, address);

                // and a browser that has the new one is told so
                assert.equal(( await request(url + address, { 'Accept-Encoding': encoding, 'If-None-Match': now.headers.etag, 'If-Modified-Since': now.headers['last-modified'] }) ).status, 304, address);
            }

            assert.equal(await offered() !== version, address === '/part.js', `the version after a change of ${address}`);
        }
    });
});


describe('the server and compression', () => {
    let directory, webFolder, server, url;

    // a file of each kind that is sent compressed, and some that are not
    const files = {
        'index.html': `<!DOCTYPE html>\n${filler('<p>CSEntry Web</p>', 4000)}`,
        'module.js': filler('export const value = 1;', 4000),
        'module.mjs': filler('export const value = 2;', 4000),
        'styles.css': filler('p { margin: 0; }', 4000),
        'data.json': JSON.stringify({ text: filler('some text', 4000) }),
        'module.js.map': JSON.stringify({ mappings: filler('AAAA', 4000) }),
        'drawing.svg': `<svg xmlns="http://www.w3.org/2000/svg">${filler('<rect width="1" height="1"/>', 4000)}</svg>`,
        'site.webmanifest': JSON.stringify({ name: filler('CSEntry Web', 4000) }),
        'engine.wasm': Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6D]), Buffer.alloc(4000, 7)]),
        'engine.data': Buffer.alloc(4000, 9),

        'picture.png': Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4000, 5)]),
        'notes.txt': filler('not one of the kinds', 4000),
        'small.js': 'export const small = true;',
        'noise.js': crypto.randomBytes(4000),
        '.hidden.js': filler('export const hidden = true;', 4000),
        '.git/config': filler('hidden = true', 4000)
    };

    const compressedKinds = ['index.html', 'module.js', 'module.mjs', 'styles.css', 'data.json', 'module.js.map', 'drawing.svg', 'site.webmanifest', 'engine.wasm', 'engine.data'];

    before(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-pwa-test-'));
        webFolder = path.join(directory, 'web');

        writeFiles(webFolder, files);
        fs.writeFileSync(path.join(directory, 'outside.js'), filler('export const outside = true;', 4000));

        server = await listen(createApp({ webDirectory: webFolder, applicationsDirectory: path.join(directory, 'applications') }));
        url = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        await new Promise(resolve => server?.close(resolve));
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('sends the files that get smaller compressed, with brotli or gzip as the browser accepts, and they decode to the file', async () => {
        for( const name of compressedKinds ) {
            const file = fs.readFileSync(path.join(webFolder, name));
            const plain = await request(`${url}/${name}`);

            assert.equal(plain.status, 200, name);
            assert.equal(plain.headers['content-encoding'], undefined, name);
            assert.deepEqual(plain.body, file, name);

            for( const [accepted, encoding] of [['gzip, deflate, br, zstd', 'br'], ['gzip, deflate', 'gzip'], ['br;q=0, gzip', 'gzip'], ['*', 'br']] ) {
                const compressed = await request(`${url}/${name}`, { 'Accept-Encoding': accepted });

                assert.equal(compressed.status, 200, name);
                assert.equal(compressed.headers['content-encoding'], encoding, `${name} for ${accepted}`);
                assert.ok(compressed.body.length < file.length, `${name} is smaller as ${encoding}`);
                assert.equal(Number(compressed.headers['content-length']), compressed.body.length, name);
                assert.deepEqual(decoded(compressed), file, `${name} as ${encoding}`);

                // what the browser is told about the file is the same in both forms
                assert.equal(compressed.headers['content-type'], plain.headers['content-type'], name);
                assert.equal(compressed.headers['cache-control'], 'no-cache', name);
                assert.equal(compressed.headers['x-content-type-options'], 'nosniff', name);
                assert.equal(compressed.headers['last-modified'], plain.headers['last-modified'], name);
            }

            // (so that nothing between the server and a browser hands the wrong form to it)
            assert.match(plain.headers.vary, /Accept-Encoding/, name);
            assert.match(( await request(`${url}/${name}`, { 'Accept-Encoding': 'br' }) ).headers.vary, /Accept-Encoding/, name);
        }
    });

    it('says what the files are: the engine is WebAssembly and the manifest a web app manifest, compressed or not', async () => {
        for( const [name, type] of [['engine.wasm', 'application/wasm'], ['site.webmanifest', 'application/manifest+json'], ['engine.data', 'application/octet-stream'],
                                    ['drawing.svg', 'image/svg+xml'], ['module.js', 'application/javascript; charset=UTF-8'], ['index.html', 'text/html; charset=UTF-8']] ) {
            assert.equal(( await request(`${url}/${name}`) ).headers['content-type'], type, name);
            assert.equal(( await request(`${url}/${name}`, { 'Accept-Encoding': 'br' }) ).headers['content-type'], type, `${name}, compressed`);
            assert.equal(( await request(`${url}/${name}`, { 'Accept-Encoding': 'br' }, 'HEAD') ).headers['content-type'], type, `${name}, asked for without its content`);
        }

        assert.equal(( await request(`${url}/`, { 'Accept-Encoding': 'br' }) ).headers['content-encoding'], 'br', 'the page at /');
    });

    it('answers "not modified" to a browser that has the file, in the form that it has', async () => {
        for( const name of ['module.js', 'engine.wasm'] ) {
            const plain = await request(`${url}/${name}`);
            const brotli = await request(`${url}/${name}`, { 'Accept-Encoding': 'gzip, br' });
            const gzip = await request(`${url}/${name}`, { 'Accept-Encoding': 'gzip' });

            assert.equal(new Set([plain.headers.etag, brotli.headers.etag, gzip.headers.etag]).size, 3, 'each form has a tag of its own');

            for( const [has, accepted] of [[plain, 'identity'], [brotli, 'gzip, br'], [gzip, 'gzip']] ) {
                const again = await request(`${url}/${name}`, { 'Accept-Encoding': accepted, 'If-None-Match': has.headers.etag });

                assert.equal(again.status, 304, `${name} as ${accepted}`);
                assert.equal(again.body.length, 0);
                assert.equal(again.headers.etag, has.headers.etag);
                assert.equal(again.headers['content-encoding'], undefined);
            }

            // (a browser that has the file as it is, and now accepts the compressed form, gets that)
            const other = await request(`${url}/${name}`, { 'Accept-Encoding': 'br', 'If-None-Match': plain.headers.etag });

            assert.equal(other.status, 200);
            assert.equal(other.headers['content-encoding'], 'br');

            // and by its date, as before
            assert.equal(( await request(`${url}/${name}`, { 'Accept-Encoding': 'br', 'If-Modified-Since': brotli.headers['last-modified'] }) ).status, 304);
        }
    });

    it('sends a part of a file as it is', async () => {
        const part = await request(`${url}/module.js`, { 'Accept-Encoding': 'gzip, br', Range: 'bytes=10-19' });

        assert.equal(part.status, 206);
        assert.equal(part.headers['content-encoding'], undefined);
        assert.equal(part.headers['content-range'], `bytes 10-19/${files['module.js'].length}`);
        assert.equal(part.body.toString(), files['module.js'].substring(10, 20));
    });

    it('sends the rest as it is: other kinds of files, small ones, and what does not get smaller', async () => {
        for( const name of ['picture.png', 'notes.txt', 'small.js', 'noise.js'] ) {
            const response = await request(`${url}/${name}`, { 'Accept-Encoding': 'gzip, deflate, br, zstd' });

            assert.equal(response.status, 200, name);
            assert.equal(response.headers['content-encoding'], undefined, name);
            assert.deepEqual(response.body, fs.readFileSync(path.join(webFolder, name)), name);
            assert.equal(response.headers['cache-control'], 'no-cache', name);
        }

        // (nor does the compressed form open a way to what is not served at all)
        for( const address of [
            '/.hidden.js', '/..%2Fweb/module.js', '/..%2Foutside.js', '/any%5C..%5C..%5Coutside.js', '/no-such-file.js', '/module.js%00', '/.git/config', '/.git/', '/%2Egit/config'
        ] ) {
            for( const encoding of ['identity', 'br'] )
                assert.equal(( await request(url + address, { 'Accept-Encoding': encoding }) ).status, 404, `${address} as ${encoding}`);
        }
    });

    it('compresses a file once, whatever capitals its address has', async t => {
        const read = t.mock.method(fsPromises, 'readFile');
        const readings = () => read.mock.calls.filter(call => /drawing\.svg$/i.test(String(call.arguments[0]))).length;

        // (the file has not been sent as gzip in another spelling yet)
        changeFile(path.join(webFolder, 'drawing.svg'), `${files['drawing.svg']}<!-- changed -->`);

        const own = await request(`${url}/drawing.svg`, { 'Accept-Encoding': 'gzip' });

        assert.equal(own.headers['content-encoding'], 'gzip');
        assert.equal(readings(), 1);

        for( const address of ['/DRAWING.svg', '/Drawing.SVG', '/drawing.Svg', '/drawin%67.svg'] ) {
            const other = await request(url + address, { 'Accept-Encoding': 'gzip' });

            // (a file system for which capitals matter has no such file)
            if( other.status === 404 && !/%/.test(address) )
                continue;

            assert.equal(other.status, 200, address);
            assert.deepEqual(other.body, own.body, address);
        }

        assert.equal(readings(), 1, 'how often the file was read to be compressed');
    });

    it('says what is wrong with a request that asks for what a file is not, and takes it for no failure of its own', async t => {
        const logged = t.mock.method(console, 'error', () => { });
        const size = files['picture.png'].length;

        // a part that the file does not have; and "only if it is still the file that I have"
        const answers = [
            [await request(`${url}/picture.png`, { Range: `bytes=${size + 1}-` }), 416],
            [await request(`${url}/picture.png`, { 'If-Match': '"another"' }), 412],
            [await request(`${url}/module.js`, { 'Accept-Encoding': 'br', Range: 'bytes=999999-' }), 416]
        ];

        for( const [answer, status] of answers ) {
            assert.equal(answer.status, status);
            assert.equal(answer.body.toString(), 'The server cannot answer such a request.');
        }

        assert.equal(answers[0][0].headers['content-range'], `bytes */${size}`);
        assert.equal(logged.mock.callCount(), 0, 'nothing is written to the log of the server');
    });

    it('sends the new content when a file has changed', async () => {
        const first = await request(`${url}/styles.css`, { 'Accept-Encoding': 'br' });
        const content = filler('p { margin: 1px; }', 5000);

        changeFile(path.join(webFolder, 'styles.css'), content);

        const second = await request(`${url}/styles.css`, { 'Accept-Encoding': 'br', 'If-None-Match': first.headers.etag });

        assert.equal(second.status, 200);
        assert.notEqual(second.headers.etag, first.headers.etag);
        assert.equal(decoded(second).toString(), content);
    });

    it('sends the engine of CSEntry Web compressed, as WebAssembly', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)' }, async () => {
        const real = await listen(createApp({ webDirectory, applicationsDirectory: path.join(directory, 'applications') }));

        try {
            const address = `http://127.0.0.1:${real.address().port}/CSPro.wasm`;
            const file = fs.readFileSync(path.join(webDirectory, 'CSPro.wasm'));
            const compressed = await request(address, { 'Accept-Encoding': 'gzip, deflate, br, zstd' });

            assert.equal(compressed.headers['content-type'], 'application/wasm');
            assert.equal(compressed.headers['content-encoding'], 'br');
            assert.ok(compressed.body.length < file.length / 2, `${compressed.body.length} of ${file.length} bytes`);
            assert.equal(sha256(decoded(compressed)), sha256(file));

            assert.equal(( await request(address, { 'Accept-Encoding': 'gzip, deflate, br, zstd', 'If-None-Match': compressed.headers.etag }) ).status, 304);
        }

        finally {
            await new Promise(resolve => real.close(resolve));
        }
    });
});


// --------------------------------------------------------------------------------------------------
// what a browser keeps: the service worker (web/sw.js) and the page's module about it (web/engine/pwa.js)
// --------------------------------------------------------------------------------------------------

// The browser of these tests has what the two scripts need: caches, the workers of a site, one of which takes the place of the
// other, and pages. So a server that fails in any way, a device without room and an hour that passes are there at once.

const SITE = 'http://csentry.test';
const WORKER_SCRIPT = fs.readFileSync(path.join(webDirectory, 'sw.js'), 'utf8');
const PAGE_MODULE = fs.readFileSync(path.join(webDirectory, 'engine', 'pwa.js'), 'utf8');

/** An answer of a server that is not there. */
const NOBODY = () => null;

/** Waits until something is so, whatever the clock of the test says. */
async function until(condition, what) {
    for( const start = performance.now(); !( await condition() ); await new Promise(resolve => setImmediate(resolve)) ) {
        if( performance.now() - start > 10000 )
            throw new Error(`Timed out waiting for ${what}.`);
    }
}

/** How many checksums another thread computes at the moment, which has nothing to do with the clock of a test. */
let checksums = 0;

const countedCrypto = { subtle: { digest: async (...parameters) => {
    ++checksums;

    try {
        return await crypto.subtle.digest(...parameters);
    }

    finally {
        --checksums;
    }
} } };

/** Lets everything happen that is due now. The checksums belong to it: a busy computer needs longer for them. */
async function settle(rounds = 1) {
    for( let round = 0; round < rounds || checksums > 0; ++round )
        await new Promise(resolve => setImmediate(resolve));
}

/** Which clock a timer is from. (What is left of a test that failed would take a timer of the next one away.) */
const clearedBy = new WeakMap();

/** Runs a script whose globals are what scope has and what every browser has; returns what its last line gives. */
function runScript(script, scope, name) {
    const begin = ( kind, end, parameters ) => {
        const timer = kind(...parameters).unref();

        clearedBy.set(timer, end);
        return timer;
    };

    const end = timer => {
        if( timer !== null && typeof timer === 'object' )
            clearedBy.get(timer)?.(timer);
    };

    vm.createContext(Object.assign(scope, {
        Response, URL, Blob, Event, EventTarget, DOMException, console,

        // (Looked up when they are called: a test can have put a clock of its own in their place. And none of them keeps
        // the program running when a test has ended, or waits for something that never comes.)
        setTimeout: (...parameters) => begin(setTimeout, clearTimeout, parameters), clearTimeout: end,
        setInterval: (...parameters) => begin(setInterval, clearInterval, parameters), clearInterval: end,

        AbortSignal: { timeout: milliseconds => {
            const controller = new AbortController();

            setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), milliseconds).unref();

            return controller.signal;
        } }
    }));

    Object.defineProperty(scope, 'Date', { get: () => Date });
    vm.runInContext('var self = globalThis;', scope);

    return vm.runInContext(script, scope, { filename: name });
}

/** The two ends of a channel. (Those of Node keep the program running until somebody closes them.) */
class PretendChannel {
    constructor() {
        const endOf = other => ({
            onmessage: null,
            close() { },

            postMessage: data => {
                const copy = structuredClone(data);

                queueMicrotask(() => other().onmessage?.({ data: copy }));
            }
        });

        this.port1 = endOf(() => this.port2);
        this.port2 = endOf(() => this.port1);
    }
}

/** The caches of a site. */
class PretendCaches {
    constructor() {
        this.stored = new Map();

        /** How many bytes fit, and the names of the caches that the browser cannot read any more. */
        this.room = Infinity;
        this.unreadable = new Set();
    }

    async open(name) {
        if( !this.stored.has(name) )
            this.stored.set(name, new Map());

        const entries = this.stored.get(name);
        const addressOf = request => new URL(request.url ?? request, SITE).href;

        const read = () => {
            if( this.unreadable.has(name) )
                throw new DOMException('Unexpected internal error.', 'UnknownError');

            return entries;
        };

        return {
            match: async request => {
                const entry = read().get(addressOf(request));

                return entry && new Response(entry.content, entry.options);
            },

            put: async (request, response) => {
                const content = await response.arrayBuffer();
                const used = [...this.stored.values()].flatMap(cache => [...cache.values()]).reduce((total, entry) => total + entry.content.byteLength, 0);

                if( used + content.byteLength > this.room )
                    throw new DOMException('Quota exceeded.', 'QuotaExceededError');

                read().set(addressOf(request), { content, options: { status: response.status, headers: Object.fromEntries(response.headers) } });
            },

            delete: async request => entries.delete(addressOf(request)),
            keys: async () => [...read().keys()].map(url => ({ url }))
        };
    }

    async match(request, { cacheName }) {
        return this.stored.has(cacheName) ? ( await this.open(cacheName) ).match(request) : undefined;
    }

    async has(name) {
        return this.stored.has(name);
    }

    async keys() {
        return [...this.stored.keys()];
    }

    async delete(name) {
        this.unreadable.delete(name);

        return this.stored.delete(name);
    }

    /** The addresses in a cache; null when there is no cache of this name. */
    addressesIn(name) {
        return this.stored.has(name) ? [...this.stored.get(name).keys()].map(address => address.substring(SITE.length)).sort() : null;
    }
}

/** The server: the files of CSEntry Web, the service worker and the list of the files. */
class PretendServer {
    constructor() {
        this.files = { '/': '', '/icons/a%26b.png': 'a picture', '/notes.odd': 'of a kind that nobody knows' };
        this.worker = WORKER_SCRIPT;
        this.change('A');

        /**
         * The answers of the test instead of its own: { address: request => … }; '*': to everything. An answer is { status, type,
         * content, headers }, or a promise for one; null: nobody answers; undefined: the server's own.
         */
        this.answers = { };

        /** The addresses that were asked for since somebody looked last. */
        this._asked = [];
    }

    /** From now on it has another version of CSEntry Web. (All of them are of the same size.) */
    change(letter) {
        Object.assign(this.files, { '/': `the page ${letter};`, '/main.js': `the script ${letter};`, '/CSPro.wasm': `the engine ${letter}; `.repeat(20) });
    }

    get list() {
        const files = Object.entries(this.files).map(([url, content]) => ({ url, size: Buffer.byteLength(content), sha256: sha256(content) }));

        return { version: sha256(JSON.stringify(files)).substring(0, 16), missing: [], files };
    }

    /** The cache of the version that it has. */
    get cacheName() {
        return `csentry-web-${this.list.version}`;
    }

    answerTo(address, request = { }) {
        this._asked.push(address);

        const answer = ( this.answers[address] ?? this.answers['*'] )?.({ address, ...request });

        return ( answer instanceof Promise ) ? answer.then(later => this._completed(address, later)) : this._completed(address, answer);
    }

    _completed(address, answer) {
        if( answer !== undefined )
            return answer && { status: 200, type: 'text/javascript', content: '', ...answer };

        const content = { '/sw.js': this.worker, '/sw-files.js': toWorkerScript(this.list), ...this.files }[address.split('?')[0]];

        return ( content === undefined ) ? { status: 404, type: 'text/plain', content: 'There is no such file.' } :
                                           { status: 200, type: /\.js(\?|$)/.test(address) ? 'text/javascript' : 'text/of-the-server', content };
    }

    asked() {
        return this._asked.splice(0);
    }
}

/** A service worker: the script (web/sw.js) and what it calls. */
class PretendWorker extends EventTarget {
    constructor(site, script, address) {
        super();

        this.site = site;
        this.script = script;
        this.scriptURL = SITE + address;
        this.state = 'parsed';
        this.isToTakeOver = false;

        // how much of what it does is not over yet
        this.works = 0;

        // (null when it could not be loaded: a browser then does not look for another one)
        this.list = null;

        this._start(() => {
            const { status, type, content } = site.server.answerTo('/sw-files.js') ?? { };

            if( status === 200 && /javascript/.test(type) )
                this.list = content;
        });
    }

    /** A browser ends a worker that has had nothing to do for half a minute, and starts it again for the next request, with the list that it was installed with. */
    startAgain() {
        this._start(() => { });
    }

    _start(loadList) {
        const { site } = this;
        const clientOf = page => ({ id: page.id, url: page.url, frameType: page.frameType, postMessage: (message, [port]) => page.receive(message, port) });

        this._listeners = { };

        const scope = {
            caches: site.caches, crypto: countedCrypto, location: new URL(this.scriptURL), registration: site.registration,
            fetch: site.fetch, MessageChannel: PretendChannel,

            addEventListener: (type, listener) => ( this._listeners[type] ??= [] ).push(listener),

            importScripts: () => {
                loadList();

                if( this.list === null )
                    throw new DOMException('The script failed to load.', 'NetworkError');

                vm.runInContext(this.list, scope, { filename: 'sw-files.js' });
            },

            skipWaiting: async () => {
                this.isToTakeOver = true;
                site.changeWorker();
            },

            clients: {
                claim: async () => site.pages.filter(page => page.controller !== this).forEach(page => page.control(this)),

                // (for a page that is on its way, the browser waits until it has arrived or is given up)
                get: async id => {
                    await site.onTheirWay.get(id);
                    return site.pages.filter(page => page.id === id).map(clientOf)[0];
                },

                matchAll: async () => site.pages.map(clientOf)
            }
        };

        runScript(this.script, scope, 'web/sw.js');
    }

    become(state) {
        this.state = state;
        this.dispatchEvent(new Event('statechange'));
    }

    /**
     * Gives an event to the script. Returns its answer to a request (undefined when it lets the request pass), and when
     * everything is done that the event had to wait for (done; it is rejected when some of that fails).
     */
    begin(type, properties = { }) {
        const work = [];
        let answer;

        for( const listener of this._listeners[type] ?? [] )
            listener({ type, ...properties, waitUntil: promise => work.push(promise), respondWith: promise => { answer = promise; } });

        ++this.works;

        const done = Promise.all(work).finally(() => {
            --this.works;
            return this.site.changeWorker();
        });

        return { answer, done };
    }

    /** The same; returns the answer once everything is done. */
    async handle(type, properties) {
        const { answer, done } = this.begin(type, properties);

        await done;

        return answer;
    }

    postMessage(message, ports = [], source = null) {
        const data = structuredClone(message);

        queueMicrotask(() => this.handle('message', { data, ports, source }));
    }

    /** The browser has deleted it: from now on it answers nobody. */
    end() {
        this._listeners = { };
        this.become('redundant');
    }
}

/** A window with CSEntry Web, or a page of an application in it. */
class PretendPage {
    constructor(site, address, frameType = 'top-level') {
        this.site = site;
        this.id = `${address} ${++site.opened}`;
        this.url = SITE + address;
        this.frameType = frameType;
        this.controller = null;
        this.serviceWorker = Object.defineProperty(new EventTarget(), 'controller', { get: () => this.controller });
        this.serviceWorker.getRegistration = async () => site.registration ?? undefined;
        this.serviceWorker.register = address => site.look(new URL(address, SITE)).then(() => site.registration);
        this.reloads = 0;

        /** The addresses of what it has loaded, as the browser lists them for it. */
        this.loaded = [];

        /** What it says when the worker asks for a file of its engine; undefined: nothing yet. */
        this.answer = () => ({ found: false, mine: false });
    }

    control(worker) {
        this.controller = worker;
        this.serviceWorker.dispatchEvent(new Event('controllerchange'));
    }

    async receive(message, port) {
        const answer = await this.answer(message);

        if( answer !== undefined )
            port.postMessage(answer);
    }

    /** What it gets when it asks for something: from the worker, or from the server when the worker lets the request pass. */
    async get(address, { mode = 'no-cors', method = 'GET', headers = { }, referrer = this.url, clientId = ( mode === 'navigate' ) ? '' : this.id } = { }) {
        const request = { url: new URL(address, SITE).href, method, mode, referrer, headers: new Headers(headers) };
        const answer = await this.controller.handle('fetch', { request, clientId });
        const response = answer ?? await this.site.fetch(request);

        return { byWorker: answer !== undefined, status: response.status, type: response.headers.get('Content-Type'), text: await response.text(), headers: response.headers };
    }

    /** Sends a message to a worker, and returns its answer. */
    ask(type, worker = this.controller) {
        return new Promise(resolve => {
            const channel = new PretendChannel();

            channel.port1.onmessage = event => resolve(event.data);
            worker.postMessage({ type }, [channel.port2], this);
        });
    }

    /**
     * Runs web/engine/pwa.js in this page; returns what the module exports, and window.
     * @param {object} [browser] what the browser has besides (navigator.storage …)
     * @param {object} [options] isSecure: whether the address is one at which a browser has service workers, and caches
     */
    run(browser = { }, { isSecure = true } = { }) {
        const window = new EventTarget();
        const navigator = isSecure ? { serviceWorker: this.serviceWorker, ...browser } : browser;
        const names = [...PAGE_MODULE.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map(([, name]) => name);

        // (as a script, it cannot ask for its own address)
        const script = PAGE_MODULE.replace(/^export /gm, '').replaceAll('import.meta.url', JSON.stringify(`${SITE}/engine/pwa.js`));

        const module = runScript(`'use strict';\n${script}\n({ ${names.join(', ')} });`, {
            window, document: { }, navigator, ...( isSecure ? { caches: this.site.caches } : { } ), fetch: this.site.fetch,
            MessageChannel: PretendChannel, location: { href: this.url, origin: SITE, reload: () => { ++this.reloads; } },
            performance: { getEntriesByType: type => ( type === 'resource' ) ? this.loaded.map(name => ({ name })) : [] }
        }, 'web/engine/pwa.js');

        return { ...module, window };
    }
}

/** A browser at the address of a server. */
class PretendSite {
    constructor(server = new PretendServer()) {
        this.server = server;
        this.caches = new PretendCaches();
        this.pages = [];
        this.onTheirWay = new Map();
        this.opened = 0;
        this.installed = 0;
        this.registration = null;

        // (settles when the browser has done what it was asked last about the worker)
        this.isDone = Promise.resolve();

        this.fetch = async (request, options = { }) => {
            const { origin, pathname, search } = new URL(request.url ?? request, SITE);

            assert.equal(origin, SITE, 'nothing is asked of another site');

            const answer = await Promise.race([server.answerTo(pathname + search, options), new Promise((resolve, reject) => {
                options.signal?.addEventListener('abort', () => reject(options.signal.reason));
            })]);

            if( answer === null )
                throw new TypeError('Failed to fetch');

            return new Response(answer.content, { status: answer.status, headers: { 'Content-Type': answer.type, ...answer.headers } });
        };
    }

    /**
     * Opens CSEntry Web, as far as the service worker sees it: the page gets the worker that runs, unless it is loaded with
     * shift + reload (hard), and the browser looks for a newer one. A page registers the worker, and without one asks to be
     * taken over, as web/engine/file-server.js does.
     */
    async open({ hard = false } = { }) {
        const page = new PretendPage(this, '/');

        if( !hard )
            page.controller = this.registration?.active ?? null;

        this.pages.push(page);
        await this.look(new URL('/sw.js', SITE)).catch(() => null);
        await until(() => this.registration.active?.state === 'activated', 'a service worker');

        if( page.controller === null ) {
            this.registration.active.postMessage({ type: 'csentry-claim' }, [], page);
            await until(() => page.controller !== null, 'the page to be taken over');
        }

        return page;
    }

    async close(page) {
        this.pages.splice(this.pages.indexOf(page), 1);
        await this.changeWorker();
    }

    /** Somebody clears the data of the site: the browser ends the workers and deletes the caches, and the pages stay as they are. */
    clear() {
        const { registration } = this;
        const workers = [registration.installing, registration.waiting, registration.active].filter(worker => worker !== null);

        this.registration = null;
        this.isDone = Promise.resolve();
        this.caches.stored.clear();
        Object.assign(registration, { installing: null, waiting: null, active: null });
        workers.forEach(worker => worker.end());
        this.pages.forEach(page => page.control(null));
    }

    /**
     * Begins to open CSEntry Web: the worker that runs is asked for the page, which is not there before that is answered.
     * Returns the page; its answer; and two functions, of which one is called when it is there, and the other one when it is
     * given up (the operator has gone on, or loads CSEntry Web again before it has come).
     */
    beginToOpen() {
        const page = new PretendPage(this, '/');
        const request = { url: page.url, method: 'GET', mode: 'navigate', referrer: '', headers: new Headers() };
        let giveUp;

        page.controller = this.registration.active;
        this.onTheirWay.set(page.id, new Promise(resolve => giveUp = resolve));

        const { answer, done } = page.controller.begin('fetch', { request, clientId: '', resultingClientId: page.id });
        const arrive = () => {
            this.pages.push(page);
            giveUp();
        };

        return { page, answer, done, arrive, giveUp };
    }

    /**
     * The browser looks whether the server has another worker, and installs that: one after the other, when it is asked again
     * meanwhile. Returns the worker, or null.
     * @param {URL} [address] of the worker; the one of the newest worker when a page does not say it
     */
    look(address = null) {
        const looking = this.isDone.then(() => this._look(address));

        this.isDone = looking.then(worker => worker?.installation, () => { });

        return looking;
    }

    async _look(address) {
        if( this.registration === null ) {
            this.registration = Object.assign(new EventTarget(), {
                active: null, waiting: null, installing: null,
                update: () => this.look(),
                unregister: async () => { this.registration = null; }
            });
        }

        const { registration } = this;
        const newest = registration.waiting ?? registration.active;
        const { pathname, search } = address ?? new URL(newest?.scriptURL ?? `${SITE}/sw.js`);
        const script = this.server.answerTo(pathname + search);

        if( script?.status !== 200 )
            throw new TypeError('Failed to update a ServiceWorker.');

        if( newest?.script === script.content && newest.scriptURL === SITE + pathname + search ) {
            const list = ( newest.list !== null ) ? this.server.answerTo('/sw-files.js') : null;

            if( list?.status !== 200 || list.content === newest.list )
                return null;
        }

        // (a page that never stops asking for workers would keep its test from ending)
        assert.ok(++this.installed < 100, 'a page has one worker after the other installed, without an end');

        const worker = new PretendWorker(this, script.content, pathname + search);

        worker.become('installing');
        registration.installing = worker;
        registration.dispatchEvent(new Event('updatefound'));

        worker.installation = worker.handle('install').then(() => {
            const { waiting: before } = registration;

            registration.installing = null;
            registration.waiting = worker;
            before?.become('redundant');
            worker.become('installed');

            return this.changeWorker();
        }, () => {
            registration.installing = null;
            worker.become('redundant');
        });

        return worker;
    }

    /** Whether there is a new version, which waits then. */
    async update() {
        await ( await this.look() )?.installation;

        return this.isWaiting;
    }

    /** Whether a version waits for the one that runs to give way. */
    get isWaiting() {
        return this.registration.waiting !== null;
    }

    /** The worker that waits takes over when the one before has nothing to do, and has no page any more or was asked to give way. */
    async changeWorker() {
        const { registration } = this;
        const { active: before = null, waiting: next = null } = registration ?? { };

        if( next === null || before?.works > 0 || ( !next.isToTakeOver && this.pages.some(page => page.controller === before && before !== null) ) )
            return;

        registration.waiting = null;
        registration.active = next;
        before?.become('redundant');
        next.become('activating');
        this.pages.filter(page => page.controller === before && before !== null).forEach(page => page.control(next));
        await next.handle('activate');
        next.become('activated');
    }
}

/** A browser that keeps version A of CSEntry Web, with a page. */
async function keepVersionA() {
    const site = new PretendSite();
    const { server } = site;
    const page = await site.open();

    assert.equal(( await page.ask('csentry-keep') ).complete, true);
    server.asked();

    return { site, server, page, versionA: server.cacheName };
}

const NO_LIST = () => ({ status: 404, type: 'text/plain' });

/** A browser at a server that has no list of the files, with a page. */
async function openWithoutList() {
    const site = new PretendSite();

    site.server.answers['/sw-files.js'] = NO_LIST;

    return { site, server: site.server, page: await site.open() };
}

/** Has a worker with another script look for an update. (Without a change in the script, the browser itself passes by a list that it cannot load.) */
function updateWithOtherScript(site) {
    site.server.worker += '\n';

    return site.update();
}

/** Lets a time go by, step by step, where the timers are those of the test. */
async function pass(t, milliseconds) {
    for( let time = 0; time < milliseconds; time += 100 ) {
        t.mock.timers.tick(100);
        await settle();
    }
}

/** In which version CSEntry Web starts when nobody answers at the address of the server: "A", or null when it does not start. */
async function startsWithoutServer(site) {
    const { answers } = site.server;

    site.server.answers = { '*': NOBODY };

    try {
        const page = new PretendPage(site, '/');

        page.controller = site.registration.active;

        const letters = new Set();

        for( const [address, mode] of [['/', 'navigate'], ['/main.js'], ['/CSPro.wasm']] )
            letters.add(await page.get(address, { mode }).then(({ text }) => / (\w);/.exec(text)[1], () => null));

        return ( letters.size === 1 ) ? [...letters][0] : `a mixture: ${[...letters]}`;
    }

    finally {
        site.server.answers = answers;
    }
}


describe('the service worker', () => {
    /** The list of the server, changed. */
    const listWith = ( server, properties ) => () => ({ content: toWorkerScript({ ...server.list, ...properties }) });

    const activate = site => {
        site.registration.waiting.postMessage({ type: 'csentry-activate' });
        return until(() => site.registration.waiting === null && site.registration.active.state === 'activated', 'the new version to take over');
    };

    it('lets the first visit run with the files of the server, and keeps them when the page asks for that', async () => {
        const site = new PretendSite();
        const { server } = site;
        const page = await site.open();
        const { version } = server.list;

        assert.deepEqual(server.asked(), ['/sw.js', '/sw-files.js'], 'the first visit does not wait for the files');
        assert.deepEqual(await page.ask('csentry-version'), { type: 'csentry-version', version, files: 5, complete: false, problem: null });
        assert.equal(await startsWithoutServer(site), null);

        assert.deepEqual(await page.ask('csentry-keep'), { type: 'csentry-keep', version, files: 5, complete: true, problem: null });
        assert.equal(await startsWithoutServer(site), 'A');
    });

    it('answers with a kept file for every address of it, as what it is, and does not ask the server', async () => {
        const { server, page } = await keepVersionA();

        for( const [address, file, type, mode] of [
            ['/', '/', 'text/html; charset=utf-8', 'navigate'],
            ['/index.html', '/', 'text/html; charset=utf-8', 'navigate'],
            ['/?source=home', '/', 'text/html; charset=utf-8', 'navigate'],
            ['/main.js', '/main.js', 'text/javascript; charset=utf-8'],
            ['/main.js?v=2', '/main.js', 'text/javascript; charset=utf-8'],
            ['/CSPro.wasm', '/CSPro.wasm', 'application/wasm'],

            // (a browser leaves characters in an address that the list writes in another way)
            ['/icons/a&b.png', '/icons/a%26b.png', 'image/png'],
            ['/notes.odd', '/notes.odd', 'text/of-the-server']
        ] ) {
            const answer = await page.get(address, { mode });

            assert.equal(answer.text, server.files[file], address);
            assert.equal(answer.type, type, address);
            assert.equal(answer.headers.get('X-Content-Type-Options'), 'nosniff', address);
        }

        // (also when the browser does not say which page asks: something of a page that is only beginning)
        assert.equal(( await page.get('/main.js', { clientId: '' }) ).text, server.files['/main.js']);
        assert.deepEqual(server.asked(), []);
    });

    it('goes on with the kept files when the browser has ended it and starts it again, in the middle of the work of a page', async () => {
        const { server, page } = await keepVersionA();

        server.change('B');

        for( const address of ['/main.js', '/CSPro.wasm'] ) {
            page.controller.startAgain();
            assert.match(( await page.get(address) ).text, / A;/);
        }

        page.controller.startAgain();
        assert.equal(( await page.ask('csentry-version') ).complete, true);
        assert.deepEqual(server.asked(), []);
    });

    it('leaves to the browser what is asked of another site, whatever its address is there, and the other pages of its own', async () => {
        const { page } = await keepVersionA();

        for( const [url, mode] of [
            ['https://other.test/', 'no-cors'], ['https://other.test/main.js', 'no-cors'], ['https://other.test/e/0123456789ab/question.html', 'no-cors'],
            [`${SITE}/csweb/`, 'navigate'], [`${SITE}/main.js`, 'navigate']
        ] ) {
            const request = { url, method: 'GET', mode, referrer: page.url, headers: new Headers() };

            assert.equal(page.controller.begin('fetch', { request, clientId: page.id }).answer, undefined, url);
        }
    });

    it('gives a page all files of the kept version or none of them', async () => {
        const { site, server, page, versionA } = await keepVersionA();

        // one of them is gone, and the server has another version
        site.caches.stored.get(versionA).delete(`${SITE}/main.js`);
        server.change('B');

        for( const [address, mode] of [['/', 'navigate'], ['/main.js'], ['/CSPro.wasm']] )
            assert.equal(( await page.get(address, { mode }) ).text, server.files[address], `${address} comes from the server`);

        // when the server has it again, only that one is downloaded, and what is not what the list says
        server.change('A');
        server.asked();
        site.caches.stored.get(versionA).get(`${SITE}/CSPro.wasm`).content = await new Response('spoiled').arrayBuffer();

        assert.equal(( await page.ask('csentry-keep') ).complete, true);
        assert.deepEqual(server.asked(), ['/main.js', '/CSPro.wasm']);
        assert.equal(await startsWithoutServer(site), 'A');
    });

    it('asks the server for a file that is not kept, whatever the browser itself has of it', async () => {
        const site = new PretendSite();
        const page = await site.open();
        const caches = [];

        site.server.answers['*'] = ({ address, cache }) => { caches.push(`${address} ${cache}`); };

        for( const address of ['/main.js', '/CSPro.wasm?network'] )
            await page.get(address);

        assert.deepEqual(caches, ['/main.js no-cache', '/CSPro.wasm?network no-cache']);
    });

    it('asks the server first when the page wants that, and has the kept file when there is no network', async () => {
        const { server, page } = await keepVersionA();
        const engineA = server.files['/CSPro.wasm'];

        server.change('B');

        assert.equal(( await page.get('/CSPro.wasm?network') ).text, server.files['/CSPro.wasm']);
        assert.equal(( await page.get('/CSPro.wasm') ).text, engineA);

        server.answers['*'] = NOBODY;

        assert.equal(( await page.get('/CSPro.wasm?network') ).text, engineA);
    });

    it('keeps no file that is not the one of the list, even when it has the same size', async () => {
        const site = new PretendSite();
        const { server } = site;
        const page = await site.open();

        server.answers['/main.js'] = () => ({ content: 'the script X;' });

        // the server has the same list: something is wrong with this file, and the others can stay
        const { complete, problem } = await page.ask('csentry-keep');

        assert.deepEqual({ complete, problem }, { complete: false, problem: 'not-as-listed /main.js' });
        assert.deepEqual(site.caches.addressesIn(server.cacheName), ['/', '/icons/a%26b.png', '/notes.odd']);
        assert.equal(await startsWithoutServer(site), null);

        // (it is the same when the server does not have the file at all)
        server.answers['/main.js'] = () => ({ status: 404 });
        assert.equal(( await page.ask('csentry-keep') ).problem, 'not-as-listed /main.js');

        // it has another list: this version can never be complete, and nothing of it is kept
        const before = server.cacheName;

        server.change('B');
        delete server.answers['/main.js'];

        assert.equal(( await page.ask('csentry-keep') ).problem, 'changed');
        assert.equal(site.caches.addressesIn(before), null);
    });

    it('asks for the whole file when the server takes another one for the same', async () => {
        const site = new PretendSite();
        const { server } = site;
        const page = await site.open();
        const caches = [];

        server.answers['/main.js'] = ({ cache }) => {
            caches.push(cache);
            return ( cache === 'reload' ) ? undefined : { content: 'the script 0;' };
        };

        assert.equal(( await page.ask('csentry-keep') ).complete, true);
        assert.deepEqual(caches, ['no-cache', 'reload']);
        assert.equal(await startsWithoutServer(site), 'A');
    });

    for( const { what, problem, spoil, stays } of [
        { what: 'the server fails to give a file', problem: 'network', stays: ['/', '/icons/a%26b.png', '/main.js', '/notes.odd'],
          spoil: ({ server }) => { server.answers['/CSPro.wasm'] = () => ({ status: 503 }); } },

        { what: 'nobody answers', problem: 'network', stays: [], spoil: ({ server }) => { server.answers['*'] = NOBODY; } },

        { what: 'the device has no room for all of them', problem: 'storage', stays: null, spoil: ({ caches }) => { caches.room = 100; } },

        { what: 'the room is used up meanwhile', problem: 'storage', stays: null,
          spoil: ({ caches, server }) => { server.answers['/CSPro.wasm'] = () => { caches.room = 0; }; } },

        { what: 'the browser stores nothing', problem: 'storage', stays: null,
          spoil: ({ caches }) => { caches.open = () => Promise.reject(new DOMException('The operation is insecure.', 'SecurityError')); } }
    ] ) {
        it(`says why the files are not kept when ${what}, and the page has those of the server`, async () => {
            const site = new PretendSite();
            const { caches, server } = site;
            const page = await site.open();

            spoil(site);

            const answer = await page.ask('csentry-keep');

            assert.deepEqual({ complete: answer.complete, problem: answer.problem }, { complete: false, problem });
            assert.deepEqual(caches.addressesIn(server.cacheName), stays, 'what is kept for the next attempt');

            server.answers = { };

            assert.equal(( await page.get('/main.js') ).text, server.files['/main.js']);

            // everything is all right again: only what has not arrived yet is downloaded, and needs room
            delete caches.open;
            caches.room = server.list.files.reduce((total, file) => total + file.size, 20);
            server.asked();

            assert.equal(( await page.ask('csentry-keep') ).complete, true);
            assert.deepEqual(server.asked(), Object.keys(server.files).filter(address => !stays?.includes(address)));
        });
    }

    it('downloads one file, and not most of them, to find out that a device has no room for all', async () => {
        const site = new PretendSite();
        const page = await site.open();

        site.caches.room = 200;
        site.server.asked();

        assert.equal(( await page.ask('csentry-keep') ).problem, 'storage');
        assert.deepEqual(site.server.asked(), ['/']);
    });

    for( const [problem, what, answer] of [
        ['files-missing', 'a server that lacks files of CSEntry Web', server => listWith(server, { missing: ['css/site.css'] })],
        ['no-list', 'a server without a list', () => NO_LIST],
        ['no-list', 'a list without the page', server => listWith(server, { files: server.list.files.slice(1) })]
    ] ) {
        it(`keeps nothing of ${what}, and says so`, async () => {
            const site = new PretendSite();
            const { server } = site;

            server.answers['/sw-files.js'] = answer(server);

            const page = await site.open();

            assert.deepEqual(await page.ask('csentry-keep'), { type: 'csentry-keep', version: null, files: 0, complete: false, problem });
            assert.equal(( await page.get('/main.js') ).text, server.files['/main.js']);
            assert.deepEqual(await site.caches.keys(), []);
        });
    }

    it('downloads the files once when several pages ask for them at the same time', async () => {
        const site = new PretendSite();
        const { server } = site;
        const pages = [await site.open(), await site.open()];

        server.asked();

        const answers = await Promise.all([...pages, ...pages].map(page => page.ask('csentry-keep')));

        assert.deepEqual(answers.map(answer => answer.complete), [true, true, true, true]);
        assert.deepEqual(server.asked(), Object.keys(server.files));
    });

    it('keeps the files anew when the browser cannot read them any more', async () => {
        const { site, server, page, versionA } = await keepVersionA();

        site.caches.unreadable.add(versionA);

        for( const [address, mode] of [['/main.js'], ['/', 'navigate'], ['/main.js']] )
            assert.equal(( await page.get(address, { mode }) ).text, server.files[address]);
        assert.equal(( await page.ask('csentry-version') ).complete, false);

        assert.equal(( await page.ask('csentry-keep') ).complete, true);
        assert.equal(await startsWithoutServer(site), 'A');
    });

    describe('a download that takes long', () => {
        const BLOCK = 600 * 1024;
        const film = Buffer.alloc(3 * BLOCK, 'the engine and all its data; ');
        const minute = 60 * 1000;

        /** An answer with the film from a byte on. The connection breaks after some blocks, each of which takes a minute. */
        const slowly = ( t, from, blocks = Infinity ) => {
            let position = from;

            return new ReadableStream({
                pull(controller) {
                    t.mock.timers.tick(minute);

                    if( blocks-- === 0 )
                        controller.error(new TypeError('network error'));

                    else if( position < film.length )
                        controller.enqueue(new Uint8Array(film.subarray(position, position += BLOCK)));

                    else
                        controller.close();
                }
            }, { highWaterMark: 0 });
        };

        /** A page in a browser that has got the first blocks of the film, and what the server was asked for since then. */
        async function breakOff(t, blocks) {
            t.mock.timers.enable({ apis: ['Date'] });

            const server = new PretendServer();

            server.files['/film.bin'] = film;

            const site = new PretendSite(server);
            const page = await site.open();

            server.answers['/film.bin'] = () => ({ content: slowly(t, 0, blocks) });

            assert.equal(( await page.ask('csentry-keep') ).problem, 'network');

            const ranges = [];

            const answerRangesWith = ( answer, whole = () => undefined ) => {
                server.answers['/film.bin'] = ({ headers }) => {
                    ranges.push(headers?.Range ?? 'all of it');
                    return headers?.Range ? answer(Number(/^bytes=(\d+)-$/.exec(headers.Range)[1])) : whole();
                };
            };

            return { site, server, page, ranges, answerRangesWith };
        }

        const partsIn = ( site, server ) => site.caches.addressesIn(server.cacheName).filter(address => address.includes('part='));

        for( const [what, answer, ranges] of [
            ['goes on where it ended', start => ({ status: 206, content: film.subarray(start) }), [`bytes=${2 * BLOCK}-`]],
            ['takes the whole file from a server that gives no parts', () => ({ content: film }), [`bytes=${2 * BLOCK}-`]],
            ['begins anew when the server has no such part', () => ({ status: 416 }), [`bytes=${2 * BLOCK}-`, 'all of it']],
            ['begins anew when the rest is not of the same file', start => ({ status: 206, content: film.subarray(start).map(byte => byte ^ 1) }), [`bytes=${2 * BLOCK}-`, 'all of it']]
        ] ) {
            it(what, async t => {
                const { site, server, page, ranges: asked, answerRangesWith } = await breakOff(t, 2);

                assert.equal(partsIn(site, server).length, 2, 'what has arrived is kept');
                answerRangesWith(answer);

                assert.equal(( await page.ask('csentry-keep') ).complete, true);
                assert.deepEqual(asked, ranges);
                assert.equal(( await page.get('/film.bin') ).text, film.toString());
                assert.deepEqual(partsIn(site, server), [], 'the parts are not needed any more');
            });
        }

        it('gets further with every attempt', async t => {
            const { site, server, page, ranges, answerRangesWith } = await breakOff(t, 1);

            answerRangesWith(start => ({ status: 206, content: slowly(t, start, 1) }));

            assert.equal(( await page.ask('csentry-keep') ).problem, 'network');
            assert.equal(partsIn(site, server).length, 2);

            answerRangesWith(start => ({ status: 206, content: film.subarray(start) }));

            assert.equal(( await page.ask('csentry-keep') ).complete, true);
            assert.deepEqual(ranges, [`bytes=${BLOCK}-`, `bytes=${2 * BLOCK}-`]);
            assert.equal(( await page.get('/film.bin') ).text, film.toString());
        });

        for( const status of [200, 416] ) {
            it(`puts no parts of two downloads together when the server answers with ${status}, and the whole file breaks off too`, async t => {
                const { site, server, page, answerRangesWith } = await breakOff(t, 2);
                const brokenOff = () => ({ content: slowly(t, 0, 1) });

                answerRangesWith(() => ( status === 200 ) ? brokenOff() : { status }, brokenOff);

                assert.equal(( await page.ask('csentry-keep') ).problem, 'network');
                assert.equal(partsIn(site, server).length, 1);
            });
        }

        it('needs nothing from the server when all parts had arrived', async t => {
            const { page, ranges, answerRangesWith } = await breakOff(t, 3);

            answerRangesWith(() => ({ status: 500 }));

            assert.equal(( await page.ask('csentry-keep') ).complete, true);
            assert.deepEqual(ranges, []);
        });

        it('takes nothing for a part of the file that says that something is wrong', async t => {
            const { site, server, page, answerRangesWith } = await breakOff(t, 2);

            answerRangesWith(() => ({ status: 503, content: slowly(t, 0) }));

            assert.equal(( await page.ask('csentry-keep') ).problem, 'network');
            assert.equal(partsIn(site, server).length, 2);

            answerRangesWith(start => ({ status: 206, content: film.subarray(start) }));

            assert.equal(( await page.ask('csentry-keep') ).complete, true);
        });
    });

    for( const [what, spoil] of [
        ['a file cannot be downloaded', ({ server }) => { server.answers['/CSPro.wasm'] = () => ({ status: 503 }); }],
        ['a file is not the one of its list', ({ server }) => { server.answers['/CSPro.wasm'] = () => ({ content: server.files['/CSPro.wasm'].replaceAll('B', 'X') }); }],
        ['the server lacks files of it', ({ server }) => { server.answers['/sw-files.js'] = listWith(server, { missing: ['css/site.css'] }); }],
        ['its list cannot be loaded', ({ server }) => { server.answers['/sw-files.js'] = () => ({ status: 503 }); }],
        ['its list is only there in part', ({ server }) => { server.answers['/sw-files.js'] = () => ({ content: toWorkerScript(server.list).slice(0, 300) }); }],
        ['a page of the network came instead of its list', ({ server }) => { server.answers['/sw-files.js'] = () => ({ type: 'text/html', content: '<h1>Sign in</h1>' }); }],
        ['the server says that it has no list any more', ({ server }) => { server.answers['/sw-files.js'] = NO_LIST; }],
        ['the device has no room for it', ({ caches }) => { caches.room = 500; }]
    ] ) {
        it(`does not install a new version when ${what}: the one that is kept stays`, async () => {
            const { site, server, page } = await keepVersionA();

            server.change('B');
            spoil(site);

            assert.equal(await updateWithOtherScript(site), false);
            assert.equal(( await page.ask('csentry-version') ).complete, true);
            assert.equal(await startsWithoutServer(site), 'A');

            // the next attempt, when everything is all right
            server.answers = { };
            site.caches.room = Infinity;

            assert.equal(await site.update(), true);
            await activate(site);
            assert.equal(await startsWithoutServer(site), 'B');
        });
    }

    it('gives up what is kept only when the server has had no list for an hour', async t => {
        const minutes = 60 * 1000;

        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

        const { site, server, page } = await keepVersionA();

        server.answers['/sw-files.js'] = NO_LIST;
        assert.equal(await updateWithOtherScript(site), false);

        t.mock.timers.tick(50 * minutes);
        assert.equal(await updateWithOtherScript(site), false);

        // the list was there in between, so the hour begins anew
        server.answers = { };
        server.change('B');
        assert.equal(await site.update(), true);
        server.answers['/sw-files.js'] = NO_LIST;

        t.mock.timers.tick(20 * minutes);
        await updateWithOtherScript(site);
        await activate(site);
        assert.equal(await startsWithoutServer(site), 'B');

        t.mock.timers.tick(50 * minutes);
        assert.equal(await updateWithOtherScript(site), false);
        assert.equal(await startsWithoutServer(site), 'B');

        // (that CSEntry Web is opened meanwhile changes nothing, and neither does another attempt of the browser)
        await page.ask('csentry-version', site.registration.active);
        await until(() => site.registration.active.works === 0, 'the worker to be done');

        t.mock.timers.tick(50 * minutes);
        assert.equal(await updateWithOtherScript(site), false);

        t.mock.timers.tick(11 * minutes);
        assert.equal(await updateWithOtherScript(site), true);
        await activate(site);
        assert.deepEqual(await site.caches.keys(), []);
    });

    it('counts that hour anew when the list was there in between, also when nothing was installed because it was the one of the version that runs', async t => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

        const { site, server, page } = await keepVersionA();
        const { worker } = server;

        server.answers['/sw-files.js'] = NO_LIST;
        assert.equal(await updateWithOtherScript(site), false);

        // the version before is put back, and CSEntry Web is opened
        server.answers = { };
        server.worker = worker;
        assert.equal(await site.update(), false);
        await page.ask('csentry-version');
        await until(() => page.controller.works === 0, 'the worker to be done');

        t.mock.timers.tick(24 * 3600 * 1000);
        server.answers['/sw-files.js'] = NO_LIST;
        assert.equal(await updateWithOtherScript(site), false);
        assert.equal(await startsWithoutServer(site), 'A');
    });

    it('answers a page within seconds although the server does not say whether it has a list by now', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const site = new PretendSite();

        site.server.answers['/sw-files.js'] = NO_LIST;

        const page = await site.open();
        let answer = null;

        site.server.answers['/sw-files.js'] = () => new Promise(() => { });
        page.ask('csentry-version').then(given => answer = given);

        // (a page takes a worker that is silent for longer for one that is not of CSEntry Web)
        await pass(t, 4500);
        assert.equal(answer?.problem, 'no-list');
    });

    it('is replaced without a list at once where nothing is kept', async () => {
        const site = new PretendSite();

        site.server.answers['/sw-files.js'] = NO_LIST;
        await site.open();

        // (the server has to say that it has none: anything else can be over in a moment)
        site.server.answers['/sw-files.js'] = () => ({ status: 503 });
        assert.equal(await updateWithOtherScript(site), false);

        site.server.answers['/sw-files.js'] = NO_LIST;
        assert.equal(await updateWithOtherScript(site), true);
    });

    it('says so when it had to start without the list and the server has one now that can be used', async () => {
        const site = new PretendSite();
        const { server } = site;

        server.answers['/sw-files.js'] = NO_LIST;

        const page = await site.open();
        const problemNow = async () => ( await page.ask('csentry-version') ).problem;

        for( const [answer, problem] of [[NO_LIST, 'no-list'], [NOBODY, 'no-list'], [listWith(server, { missing: ['css/site.css'] }), 'no-list'], [undefined, 'list-arrived']] ) {
            server.answers['/sw-files.js'] = answer;
            assert.equal(await problemNow(), problem);
        }

        // (it goes on answering for the pages of an application: a page without a worker could not show them)
        assert.ok(page.controller === site.registration.active, 'the worker is still there');
    });

    it('waits with a new version until it is asked to take over, and removes the one before then', async () => {
        const { site, server, page, versionA } = await keepVersionA();

        server.change('B');
        assert.equal(await site.update(), true);

        const second = await site.open();

        for( const each of [page, second] )
            assert.equal(( await each.get('/main.js') ).text, 'the script A;', 'every page has the version that runs');

        assert.deepEqual(await site.caches.keys(), [versionA, server.cacheName]);

        await activate(site);

        assert.equal(await startsWithoutServer(site), 'B');
        assert.deepEqual(await site.caches.keys(), [server.cacheName]);
    });

    it('does not give way to a version that waits while CSEntry Web is being opened, so that all files of the page are of one version', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();

        server.change('B');
        assert.equal(await site.update(), true);

        // the operator follows a link in the only window, and comes back at once: no page is there when the browser asks for the next one
        const first = site.beginToOpen();

        await site.close(page);
        assert.equal(await ( await first.answer ).text(), 'the page A;');
        await pass(t, 5000);
        assert.equal(site.isWaiting, true);

        first.arrive();
        await pass(t, 1000);
        await first.done;
        assert.equal(( await first.page.get('/main.js') ).text, 'the script A;');
        assert.equal(site.isWaiting, true, 'the page has the version before as long as it is open');

        // one that is given up does not hold up the next version …
        const second = site.beginToOpen();

        await site.close(first.page);
        await pass(t, 1000);
        assert.equal(site.isWaiting, true);
        second.giveUp();
        await pass(t, 1000);
        assert.equal(site.isWaiting, false);
        assert.equal(await startsWithoutServer(site), 'B');

        // … and one of which the browser says nothing does not do so for long
        server.change('C');
        site.beginToOpen();
        assert.equal(await site.update(), true);
        await pass(t, 10000);
        assert.equal(site.isWaiting, true);
        await pass(t, 50000);
        assert.equal(site.isWaiting, false);
        assert.equal(await startsWithoutServer(site), 'C');
    });

    it('does not take a page over that has not asked for it: the rest of its modules comes from the server', async () => {
        const { site, server, page } = await keepVersionA();

        server.change('B');
        assert.equal(await site.update(), true);

        // the page is loaded with shift + reload, so no page of version A is left, and version B takes over
        const loading = new PretendPage(site, '/');

        site.pages.push(loading);
        await site.close(page);

        assert.equal(site.isWaiting, false);
        assert.ok(loading.controller === null, 'the page has no worker');

        site.registration.active.postMessage({ type: 'csentry-claim' }, [], loading);
        await until(() => loading.controller === site.registration.active, 'the page to be taken over');
    });

    it('takes no orders from a page of an application', async () => {
        const { site, server, page } = await keepVersionA();

        server.change('B');
        assert.equal(await site.update(), true);

        const frame = new PretendPage(site, '/e/0123456789ab/question.html', 'nested');
        const answers = [];

        site.pages.push(frame);

        for( const worker of [site.registration.active, site.registration.waiting] ) {
            for( const type of ['csentry-activate', 'csentry-claim', 'csentry-keep', 'csentry-version', 'csentry-cache'] )
                frame.ask(type, worker).then(answer => answers.push(answer));

            // (what was asked before this has been dealt with when this is answered)
            await page.ask('csentry-keep', worker);
        }

        assert.deepEqual(answers, []);
        assert.ok(frame.controller === null, 'the page of the application has no worker');
        assert.equal(site.isWaiting, true, 'the new version still waits');
    });

    describe('what it removes', () => {
        const OTHER = 'reports-of-somebody-else';
        const UNUSED = 'csentry-web-0123456789abcdef';

        it('is what no worker has any more, and nothing of others', async () => {
            const { site, server, versionA } = await keepVersionA();

            await site.caches.open(OTHER);
            await site.caches.open(UNUSED);
            server.change('B');

            assert.equal(await site.update(), true);

            const versionB = server.cacheName;

            assert.deepEqual(await site.caches.keys(), [versionA, OTHER, versionB]);

            // a newer version that does not arrive as a whole takes nothing from the one that waits
            server.change('C');
            server.answers['/CSPro.wasm'] = NOBODY;
            await site.update();

            const versionC = server.cacheName;

            assert.deepEqual(await site.caches.keys(), [versionA, OTHER, versionB, versionC], 'what has arrived stays for the next attempt');

            // when one arrives, what was left of the others makes room
            server.answers = { };
            server.change('D');
            assert.equal(await site.update(), true);
            assert.deepEqual(await site.caches.keys(), [versionA, OTHER, server.cacheName]);

            await activate(site);
            assert.deepEqual(await site.caches.keys(), [OTHER, server.cacheName]);
            assert.equal(await startsWithoutServer(site), 'D');
        });

        it('makes room for a new version', async () => {
            const { site, server } = await keepVersionA();
            const size = server.list.files.reduce((total, file) => total + file.size, 20);

            await ( await site.caches.open(UNUSED) ).put('/main.js', new Response('x'.repeat(size)));
            site.caches.room = 2 * size;
            server.change('B');

            assert.equal(await site.update(), true);
        });

        it('is nothing of a version that is still being downloaded when the one before it takes over', async () => {
            const { site, server } = await keepVersionA();

            server.change('B');
            assert.equal(await site.update(), true);

            let arrive;

            server.change('C');
            server.answers['/CSPro.wasm'] = () => new Promise(resolve => arrive = () => resolve(undefined));

            const updating = site.update();

            await until(() => arrive !== undefined, 'version C to be downloaded');
            await activate(site);
            assert.equal(await startsWithoutServer(site), 'B');

            arrive();
            assert.equal(await updating, true);
            await activate(site);
            assert.equal(await startsWithoutServer(site), 'C');
        });

        it('is nothing at all while a worker does not say what it has', async t => {
            t.mock.timers.enable({ apis: ['setTimeout'] });

            const { site, server } = await keepVersionA();
            const { active } = site.registration;

            await site.caches.open(UNUSED);
            active.postMessage = () => { };
            server.change('B');

            const updating = site.update();

            // (it is asked before the download and after it)
            await until(() => {
                t.mock.timers.tick(1000);
                return site.registration.waiting !== null;
            }, 'the new version to be there all the same');

            await updating;
            assert.ok(( await site.caches.keys() ).includes(UNUSED));
            assert.equal(await startsWithoutServer(site), 'A');
        });
    });

    describe('for the pages of an application', () => {
        /** A page that runs an engine, a page of its application, and what the engine is asked for. */
        async function openApplication(files, { site, server, page } = { }) {
            if( !site )
                ({ site, server, page } = await keepVersionA());

            const frame = new PretendPage(site, '/e/0123456789ab/question.html', 'nested');
            const asked = [];

            frame.controller = page.controller;
            frame.answer = () => { asked.push('of a page that has no engine'); };
            site.pages.push(new PretendPage(site, '/'), frame);

            page.answer = ({ engineId, url, rootPath }) => {
                if( engineId !== '0123456789ab' )
                    return { found: false, mine: false };

                const name = rootPath ?? new URL(url).pathname.replace(`/e/${engineId}`, '');

                asked.push(`${engineId} ${name}`);

                return ( name in files ) ? { found: true, content: new TextEncoder().encode(files[name]).buffer, contentType: 'text/of-the-engine' } : { found: false, mine: true };
            };

            return { site, server, page, frame, asked };
        }

        it('answers with the files of the engine, also for addresses that the server has too', async () => {
            const { server, frame, asked } = await openApplication({ '/question.html': 'Name?', '/main.js': 'of the engine', '/logo.svg': 'a logo' });

            const answers = [
                await frame.get('/e/0123456789ab/question.html', { mode: 'navigate' }),
                await frame.get('/main.js'),

                // (a page can be written so that its requests do not say where they come from)
                await frame.get('/logo.svg', { referrer: '' })
            ];

            assert.deepEqual(answers.map(({ status, type, text }) => `${status} ${type} ${text}`),
                             ['200 text/of-the-engine Name?', '200 text/of-the-engine of the engine', '200 text/of-the-engine a logo']);

            // (the next time, the engine can have something else there)
            for( const { headers } of answers )
                assert.deepEqual([headers.get('Cache-Control'), headers.get('X-Content-Type-Options')], ['no-store', 'nosniff']);

            assert.deepEqual(asked, ['0123456789ab /question.html', '0123456789ab /main.js', '0123456789ab /logo.svg']);
            assert.deepEqual(server.asked(), []);
        });

        it('asks the server only for what the engine says that it does not have', async () => {
            const { site, server, page, frame } = await openApplication({ });

            server.files['/api/today'] = 'Monday';

            assert.equal(( await frame.get('/api/today') ).text, 'Monday');
            assert.equal(( await frame.get('/e/0123456789ab/none.html') ).status, 404);

            // no page has the engine any more: a file of the server with the same name is another one
            server.asked();
            await site.close(page);

            assert.equal(( await frame.get('/main.js') ).status, 404);
            assert.deepEqual(server.asked(), []);
        });

        for( const [where, hasList] of [['', true], [', also when nothing is kept because the server has no list of the files', false]] ) {
            it(`waits for an engine that is busy, and not for a page that is gone${where}`, async t => {
                const { site, page, frame } = await openApplication({ }, hasList ? undefined : await openWithoutList());
                let finish;

                t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
                page.answer = () => new Promise(resolve => finish = resolve);

                for( const isGone of [false, true] ) {
                    finish = undefined;

                    let answer = null;

                    frame.get('/e/0123456789ab/question.html').then(result => { answer = result; });
                    await until(() => finish !== undefined, 'the engine to be asked');

                    for( let look = 0; look < 20; ++look ) {
                        t.mock.timers.tick(5000);
                        await new Promise(resolve => setImmediate(resolve));
                    }

                    assert.equal(answer, null, 'the page of the application waits');

                    if( isGone ) {
                        await site.close(page);
                        t.mock.timers.tick(5000);
                    }

                    else
                        finish({ found: true, content: new ArrayBuffer(3), contentType: 'text/html' });

                    await until(() => answer !== null, 'the answer');
                    assert.equal(answer.status, isGone ? 404 : 200);
                }
            });
        }

        it('takes no other page of the same server for one of an application: its files come from the server', async () => {
            const { site, server, page } = await openApplication({ '/csweb/style.css': 'of the engine' });
            const other = new PretendPage(site, '/csweb/reports.html');

            other.controller = page.controller;
            site.pages.push(other);
            server.files['/csweb/style.css'] = 'of the server';

            assert.equal(( await other.get('/csweb/style.css') ).text, 'of the server');
        });

        it('gives up another page of the same server after ten seconds: it does not know what it is asked', async t => {
            const { site, page, frame } = await openApplication({ });
            const other = new PretendPage(site, '/csweb/reports.html');
            let answer = null;

            t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
            other.answer = () => { };
            site.pages.push(other);
            await site.close(page);

            frame.get('/e/0123456789ab/question.html').then(result => { answer = result; });
            await pass(t, 9900);
            assert.equal(answer, null, 'it could be one that has the element of CSEntry Web in it');
            await pass(t, 200);
            await until(() => answer !== null, 'the answer');
            assert.equal(answer.status, 404);
        });

        it('gives the parts of a file that a browser asks for when it plays a sound', async () => {
            const { frame } = await openApplication({ '/sound.wav': '0123456789' });

            for( const [range, status, text, contentRange] of [
                [undefined, 200, '0123456789', null],
                ['bytes=0-', 206, '0123456789', 'bytes 0-9/10'],
                ['bytes=2-5', 206, '2345', 'bytes 2-5/10'],
                ['bytes=7-99', 206, '789', 'bytes 7-9/10'],
                ['bytes=4-4', 206, '4', 'bytes 4-4/10'],
                ['bytes=-3', 206, '789', 'bytes 7-9/10'],
                ['bytes=-99', 206, '0123456789', 'bytes 0-9/10'],
                ['bytes=10-', 200, '0123456789', null],
                ['bytes=0-1,4-5', 200, '0123456789', null]
            ] ) {
                const answer = await frame.get('/e/0123456789ab/sound.wav', { headers: range ? { Range: range } : { } });

                assert.deepEqual([answer.status, answer.text, answer.headers.get('Content-Range')], [status, text, contentRange], String(range));
                assert.equal(answer.headers.get('Accept-Ranges'), 'bytes');
            }
        });

        it('lets the page itself talk to the services of the server alone, so that an answer that does not come holds up no update', async () => {
            const { page, frame } = await openApplication({ });

            assert.equal(( await page.get('/api/applications') ).byWorker, false);
            assert.equal(( await page.get('/main.js', { method: 'POST' }) ).byWorker, false);
            assert.equal(( await frame.get('/api/applications') ).byWorker, true, 'what an application asks for may be a file of its engine');
        });
    });
});


describe('the page and the copy that is kept', () => {
    const SECOND = 1000, MINUTE = 60 * SECOND;

    /** Lets everything happen that waits for nothing. */
    const calm = () => settle(50);

    /**
     * Runs pwa.js in a page, and notes its events. Its getState gives what the page shows: what the module said when it told
     * the page last that something has changed.
     */
    async function start(page) {
        const pwa = page.run();
        const { getState } = pwa;
        const events = [];
        let shown = getState();

        pwa.events.addEventListener('change', () => { shown = getState(); });
        pwa.getState = () => shown;

        for( const name of ['updatewaiting', 'workerback', 'appinstalled'] )
            pwa.events.addEventListener(name, () => events.push(name));

        await pwa.start();

        return { pwa, events };
    }

    it('tries again to keep the files when the network has failed: after 15 seconds, and then after twice as long, up to five minutes', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const site = new PretendSite();
        const page = await site.open();
        let attempts = 0;

        site.server.answers['*'] = () => { ++attempts; return null; };

        const { pwa } = await start(page);
        let isShown;

        pwa.events.addEventListener('change', () => { isShown ||= pwa.getState().keeping; });

        for( const seconds of [15, 30, 60, 120, 240, 300, 300] ) {
            await until(() => pwa.getState().problem === 'network' && !pwa.getState().keeping, 'the attempt to fail');
            await calm();
            attempts = 0;
            isShown = false;

            t.mock.timers.tick(seconds * SECOND - 1);
            await calm();
            assert.equal(attempts, 0, `nothing is asked of the server before ${seconds} seconds are over`);

            t.mock.timers.tick(1);
            await until(() => attempts > 0, `the attempt after ${seconds} seconds`);
            assert.equal(isShown, true, 'the page shows that the files are being downloaded');
        }

        site.server.answers = { };
        await until(() => !pwa.getState().keeping, 'the last attempt to fail');
        await calm();
        t.mock.timers.tick(5 * MINUTE);
        await until(() => pwa.getState().status === 'ready', 'the files to be kept');
        assert.equal(await startsWithoutServer(site), 'A');
    });

    it('tries again at once when the network is back', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const site = new PretendSite();
        const page = await site.open();

        site.server.answers['*'] = NOBODY;

        const { pwa } = await start(page);

        await until(() => pwa.getState().problem === 'network' && !pwa.getState().keeping, 'the attempt to fail');
        await calm();

        site.server.answers = { };
        pwa.window.dispatchEvent(new Event('online'));
        await until(() => pwa.getState().status === 'ready', 'the files to be kept');
        assert.equal(pwa.getState().keeping, false);
    });

    it('does not try again when the browser has no room', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const site = new PretendSite();
        const page = await site.open();

        site.caches.room = 100;

        const { pwa } = await start(page);

        await until(() => pwa.getState().problem === 'storage' && !pwa.getState().keeping, 'the attempt to fail');
        await calm();
        site.server.asked();
        t.mock.timers.tick(60 * MINUTE);
        await calm();
        assert.deepEqual(site.server.asked(), []);
        assert.equal(pwa.getState().status, 'online-only');
    });

    it('waits for a download that takes longer than a browser gives a request, and starts no second one', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const site = new PretendSite();
        const page = await site.open();
        let downloads = 0, arrive;

        site.server.answers['/CSPro.wasm'] = () => new Promise(resolve => {
            ++downloads;
            arrive = () => resolve(undefined);
        });

        const { pwa } = await start(page);

        await until(() => arrive !== undefined, 'the download');

        const asked = t.mock.method(page.controller, 'postMessage');

        for( let time = 0; time < 20 * MINUTE; time += SECOND ) {
            t.mock.timers.tick(SECOND);
            await new Promise(resolve => setImmediate(resolve));
        }

        assert.equal(asked.mock.callCount(), 4, 'how often the worker is asked again, which keeps the browser from stopping it');
        assert.equal(downloads, 1);
        assert.equal(pwa.getState().keeping, true);

        arrive();
        await until(() => pwa.getState().status === 'ready', 'the files to be kept');
    });

    for( const [problem, spoil] of [
        ['changed', server => server.change('B')],
        ['not-as-listed /CSPro.wasm', server => {
            server.answers['/CSPro.wasm'] = () => ({ content: 'something else' });

            // (while the browser looks for the next version, the server gets it)
            server.answers['/sw.js'] = () => { server.change('B'); delete server.answers['/CSPro.wasm']; };
        }]
    ] ) {
        it(`has the browser look for the next version when the files are "${problem}"`, async t => {
            t.mock.timers.enable({ apis: ['setTimeout'] });

            const site = new PretendSite();
            const page = await site.open();
            const problems = [];

            spoil(site.server);

            const { pwa, events } = await start(page);

            pwa.events.addEventListener('change', () => problems.push(pwa.getState().problem));
            await until(() => pwa.getState().status === 'update-waiting', 'the next version');

            assert.ok(problems.includes(problem), problems.join());
            assert.deepEqual(events, ['updatewaiting']);
            assert.equal(( await page.ask('csentry-version', site.registration.waiting) ).complete, true);

            assert.deepEqual([pwa.getState().complete, pwa.getState().nextIsComplete], [false, true]);

            // (it has files of its own: those of the version that runs are not tried again)
            await calm();
            site.server.asked();
            t.mock.timers.tick(60 * MINUTE);
            await calm();
            assert.deepEqual(site.server.asked(), []);

            // so CSEntry Web starts without a network from now on, although not all files of the version that runs are kept
            await site.close(page);
            assert.equal(await startsWithoutServer(site), 'B');
        });
    }

    it('tells a page of a new version that the browser has found by itself, also when it was found before the page asked', async () => {
        const { site, server, page } = await keepVersionA();
        const first = await start(page);
        const nextPage = await site.open();
        let arrive;

        const { status, files } = first.pwa.getState();

        assert.deepEqual([status, files], ['ready', 5]);

        server.change('B');
        server.answers['/CSPro.wasm'] = () => new Promise(resolve => { arrive = () => resolve(undefined); });

        const finding = site.update();

        // (the browser looks for it when CSEntry Web is opened, and the page asks once its engine runs)
        await until(() => arrive !== undefined, 'the download');

        const second = await start(nextPage);

        server.answers = { };
        arrive();
        await finding;

        const third = await start(await site.open());

        // (the page asks that version what it is before it says anything)
        for( const { pwa, events } of [first, second, third] ) {
            await until(() => pwa.getState().status === 'update-waiting', 'the page to say that a new version waits');
            assert.deepEqual(events, ['updatewaiting']);
        }

        // a newer one takes the place of the one that waits
        server.change('C');
        await site.update();
        assert.equal(first.pwa.getState().status, 'update-waiting');
    });

    it('goes on offering the version that waits when the one that waited before it never says what it is', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);
        const { worker } = server;

        // (a server that is not well can give an empty script, which is a service worker, too)
        server.worker = '';
        await site.update();
        await pass(t, SECOND);

        server.worker = worker;
        server.change('B');

        const finding = site.update();

        // (version B asks the other one as well, and does not wait for it as long as the page does)
        await pass(t, 10 * SECOND);
        await finding;
        assert.equal(pwa.getState().status, 'update-waiting', 'version B is offered');
        await pass(t, 10 * SECOND);
        assert.equal(pwa.getState().status, 'update-waiting', 'it still is when the page has given up the other one');
    });

    it('does not offer a version that waits without its files before it has got them again', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server } = await keepVersionA();

        // (the button of a page that cannot start has everything of CSEntry Web deleted: web/index.html)
        server.change('B');
        await site.update();
        await site.caches.delete(server.cacheName);
        server.answers['/CSPro.wasm'] = NOBODY;

        const { pwa, events } = await start(await site.open());

        await calm();
        assert.equal(site.isWaiting, true);
        assert.equal(pwa.getState().status, 'ready');
        await assert.rejects(pwa.checkForUpdate(), { message: 'A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.' });
        assert.deepEqual([pwa.getState().status, pwa.getState().nextIsComplete, events], ['ready', false, []]);
        assert.equal(await startsWithoutServer(site), 'A');

        server.answers = { };
        assert.equal(await pwa.checkForUpdate(), true);
        assert.deepEqual([pwa.getState().status, pwa.getState().nextIsComplete, events], ['update-waiting', true, ['updatewaiting']]);

        // (the next page finds it as it is, and has nothing downloaded)
        server.asked();

        const next = await start(await site.open());

        await until(() => next.pwa.getState().status === 'update-waiting', 'the next page to say that a new version waits');
        assert.equal(server.asked().includes('/CSPro.wasm'), false);

        pwa.applyUpdate();
        await until(() => site.registration.waiting === null && site.registration.active.state === 'activated', 'the new version to take over');
        assert.equal(await startsWithoutServer(site), 'B');
    });

    it('says whether there is a new version when it is asked, and why not', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);
        const found = [];
        const check = () => pwa.checkForUpdate({ onFound: () => found.push(site.registration.installing?.state) });

        assert.equal(await check(), false);
        assert.deepEqual(found, []);

        // it cannot be downloaded, and nothing is said to wait
        server.change('B');
        server.answers['/CSPro.wasm'] = NOBODY;
        await assert.rejects(check(), { message: 'A new version of CSEntry Web was found, but not all of it could be downloaded. It will be tried again later.' });
        assert.deepEqual(found, ['installing'], 'the operator is told before the download');
        assert.equal(pwa.getState().status, 'ready');

        // nobody answers; and the browser finds nothing out for as long as the operator likes to wait
        server.answers = { '*': NOBODY };
        await assert.rejects(check(), { message: 'The server cannot be reached, or is being updated itself.' });

        const { update } = site.registration;

        site.registration.update = () => new Promise(() => { });

        const checking = assert.rejects(check(), { message: 'The server cannot be reached, or is being updated itself.' });

        await calm();
        t.mock.timers.tick(20 * SECOND);
        await checking;

        server.answers = { };
        site.registration.update = update;
        assert.equal(await check(), true);
        assert.equal(pwa.getState().status, 'update-waiting');

        // (the operator can be quicker than the page, which starts the module when its engine runs)
        assert.equal(await ( await site.open() ).run().checkForUpdate(), true);
    });

    it('loads the page again only after the new version has taken over', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        server.change('B');
        await site.update();

        const takeOver = site.changeWorker;

        site.changeWorker = async () => { };
        pwa.applyUpdate();
        await calm();
        assert.equal(page.reloads, 0);

        site.changeWorker = takeOver;
        await site.changeWorker();
        await until(() => page.reloads > 0, 'the page to be loaded again');
        assert.equal(page.reloads, 1);
        assert.equal(await startsWithoutServer(site), 'B');
    });

    it('has the new version take over at once, too, when CSEntry Web was loaded twice in a row and the first of the two pages never came', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        server.change('B');
        await site.update();
        site.beginToOpen().giveUp();
        await pass(t, SECOND);
        pwa.applyUpdate().catch(() => { });
        await pass(t, 5 * SECOND);

        assert.equal(page.reloads, 1, 'whether the page was loaded again');
        assert.equal(await startsWithoutServer(site), 'B');
    });

    it('says so when the new version does not take over within 20 seconds, and does not load the page later, in the middle of a case', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        server.change('B');
        await site.update();

        const takeOver = site.changeWorker;

        site.changeWorker = async () => { };

        const applying = assert.rejects(pwa.applyUpdate(), { message: 'The new version did not take over. Close every window of CSEntry Web and open it again.' });

        await calm();
        t.mock.timers.tick(20 * SECOND);
        await applying;

        site.changeWorker = takeOver;
        await site.changeWorker();
        await until(() => pwa.getState().status === 'update-waiting' && site.registration.waiting === null, 'the page to know that the new version runs');
        await calm();
        assert.equal(page.reloads, 0);
    });

    it('asks the version that waits by now to take over when a newer one has taken the place of the one that was asked', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        server.change('B');
        await site.update();

        // version B has not got round to it when version C arrives
        const { waiting } = site.registration;

        waiting.postMessage = (message, ...others) => {
            if( message.type !== 'csentry-activate' )
                PretendWorker.prototype.postMessage.call(waiting, message, ...others);
        };

        pwa.applyUpdate();
        await calm();
        server.change('C');
        await site.look();

        await until(() => page.reloads > 0, 'the page to be loaded again');
        assert.equal(await startsWithoutServer(site), 'C');
    });

    it('leaves it to the operator to start a window again when another one has had the new version take over', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, server, page } = await keepVersionA();
        const other = await site.open();
        const { pwa } = await start(page);

        server.change('B');
        await site.update();
        ( await start(other) ).pwa.applyUpdate();

        await until(() => other.reloads === 1 && page.controller === site.registration.active, 'the new version to take over');
        await calm();

        assert.equal(page.reloads, 0);
        assert.equal(pwa.getState().status, 'update-waiting');
        assert.equal(await pwa.checkForUpdate(), true, 'the server has nothing newer, but this page is not up to date');

        // there is nothing to wait for any more
        pwa.applyUpdate();
        await until(() => page.reloads === 1, 'the page to be loaded again');
    });

    it('gets the engine from the server for a page that came from there although a version is kept, and looks for a newer one', async () => {
        const { site, server } = await keepVersionA();

        for( const [how, controller, address] of [
            ['as usual', site.registration.active, '/CSPro.js'],
            ['with shift + reload', null, '/CSPro.js?network']
        ] ) {
            const page = new PretendPage(site, '/');

            page.controller = controller;
            site.pages.push(page);
            server.asked();

            const pwa = page.run();

            // (web/engine/file-server.js has the page taken over before anything else)
            await calm();
            page.control(site.registration.active);

            assert.equal(await pwa.addressOf('CSPro.js'), SITE + address, how);
            await pwa.start();
            await calm();
            assert.equal(server.asked().includes('/sw.js'), controller === null, `${how}: whether the page has the browser look for a new version`);
        }

        // the first visit: nothing was kept that could be of another version
        const first = new PretendPage(new PretendSite(), '/').run();

        assert.equal(await first.addressOf('CSPro.js'), `${SITE}/CSPro.js`);
    });

    it('gives up what is kept only when the server can be reached, and nothing of others', async () => {
        const { site, server, page, versionA } = await keepVersionA();
        const { pwa } = await start(page);

        await site.caches.open('reports-of-somebody-else');

        for( const answer of [NOBODY, () => ({ status: 503 })] ) {
            server.answers['*'] = answer;
            await assert.rejects(pwa.forgetKeptCopy());
            assert.equal(await startsWithoutServer(site), 'A');
        }

        assert.deepEqual(await site.caches.keys(), [versionA, 'reports-of-somebody-else']);

        server.answers = { };
        await pwa.forgetKeptCopy();
        assert.deepEqual(await site.caches.keys(), ['reports-of-somebody-else']);
    });

    it('gives up nothing for a page that came from the server itself: what is kept can be better than what the server has', async () => {
        const { site, versionA } = await keepVersionA();

        // (shift + reload)
        const page = new PretendPage(site, '/');

        site.pages.push(page);
        page.loaded = [`${SITE}/main.js`];

        const pwa = page.run();

        await calm();
        page.control(site.registration.active);
        await pwa.start();
        await calm();
        site.server.asked();
        await pwa.forgetKeptCopy();

        assert.deepEqual(site.server.asked(), []);
        assert.deepEqual(await site.caches.keys(), [versionA]);
        assert.equal(await startsWithoutServer(site), 'A');
    });

    it('has the browser get the files of the program again then, of which it can have kept old ones of its own accord', async () => {
        for( const isSecure of [true, false] ) {
            const site = new PretendSite();
            const page = isSecure ? await site.open() : new PretendPage(site, '/');
            const { fetch } = site;
            const asked = [];

            site.fetch = (address, options) => {
                asked.push(`${address} ${options.cache}`);
                return fetch(address, options);
            };

            const pwa = page.run({ }, { isSecure });

            page.loaded = [
                ...['/main.js', '/CSPro.js', '/CSPro.wasm', '/CSPro.data', '/icons/a%26b.png', '/api/applications', '/main.js?network'].map(address => SITE + address),
                `${SITE}.example/main.js`, 'https://elsewhere.example/other.js'
            ];

            // (one does not arrive: the page asks for it again when it is loaded)
            site.server.answers['/CSPro.js'] = NOBODY;

            await pwa.forgetKeptCopy();
            assert.deepEqual(asked, ['sw.js no-store', ...['/main.js', '/CSPro.js', '/CSPro.wasm', '/CSPro.data'].map(address => `${SITE}${address} reload`)]);
        }
    });

    it('has the worker that had to start without the list replaced by one that has it, in the same visit and without a word', async () => {
        const site = new PretendSite();
        const { server } = site;

        server.answers['/sw-files.js'] = NO_LIST;

        const first = await site.open();
        const { pwa: before } = await start(first);

        assert.deepEqual([before.getState().status, before.getState().problem], ['online-only', 'no-list']);
        await site.close(first);
        server.answers = { };

        const page = await site.open();
        const { active: withoutList } = site.registration;

        // (it is still answering something, so the browser lets no other one take over for a while)
        ++withoutList.works;

        const { pwa, events } = await start(page);

        await until(() => site.isWaiting, 'the worker with the list');
        await calm();
        assert.equal(pwa.getState().keeping, true, 'the operator reads that CSEntry Web is being downloaded');
        assert.deepEqual([pwa.getState().status, events], ['online-only', []], 'it is not offered as a new version');

        --withoutList.works;
        await site.changeWorker();
        await until(() => pwa.getState().status === 'ready', 'the files to be kept');
        await calm();
        assert.deepEqual([pwa.getState().keeping, pwa.getState().version, events, page.reloads], [false, server.list.version, [], 0]);
        assert.ok(page.controller === site.registration.active, 'the page has the worker with the list');
        assert.equal(await startsWithoutServer(site), 'A');

        // it stays like that when a second window is opened, and with the next visit: nothing is downloaded, and nothing new is offered
        const second = await site.open();

        await calm();
        assert.deepEqual([pwa.getState().status, events], ['ready', []]);
        await site.close(second);
        await site.close(page);
        server.asked();

        const next = await site.open();
        const { pwa: after } = await start(next);

        await calm();
        assert.deepEqual(server.asked().filter(address => !/^\/sw(-files)?\.js(\?|$)/.test(address)), []);
        assert.equal(after.getState().status, 'ready');
        assert.equal(await startsWithoutServer(site), 'A');

        // a new version is found as ever
        server.change('B');
        await site.update();
        await until(() => after.getState().status === 'update-waiting', 'the new version');
    });

    for( const [what, address] of [['the files', '/CSPro.wasm'], ['the worker', '/sw.js?list']] ) {
        it(`has that done with the next visit when ${what} did not arrive`, async t => {
            t.mock.method(console, 'warn', () => { });

            const { site, server, page: before } = await openWithoutList();

            await site.close(before);
            server.answers = { [address]: NOBODY };

            const page = await site.open();
            const { pwa } = await start(page);

            await until(() => !pwa.getState().keeping, 'the attempt to fail');
            assert.deepEqual([pwa.getState().status, pwa.getState().problem], ['online-only', 'list-arrived']);
            assert.ok(page.controller === site.registration.active, 'the worker before goes on: it answers for the pages of an application');

            await site.close(page);
            server.answers = { };

            const { pwa: next } = await start(await site.open());

            await until(() => next.getState().status === 'ready', 'the files to be kept');
        });
    }

    it('offers later versions as ever to a page that got its worker with the list', async () => {
        const { site, server, page: before } = await openWithoutList();

        await site.close(before);
        server.answers = { };

        const { pwa, events } = await start(await site.open());

        await until(() => pwa.getState().status === 'ready', 'the files to be kept');
        server.change('B');
        await site.update();
        await until(() => pwa.getState().status === 'update-waiting', 'the new version');
        assert.deepEqual(events, ['updatewaiting']);
    });

    it('offers the next version also where nothing is kept, and says that it keeps nothing either', async () => {
        const { site, page } = await openWithoutList();
        const { pwa, events } = await start(page);

        assert.equal(await updateWithOtherScript(site), true);
        await until(() => pwa.getState().status === 'update-waiting', 'the new version');
        assert.deepEqual([pwa.getState().endsWithUpdate, events], [true, ['updatewaiting']]);
    });

    it('says when the version that waits keeps nothing, and has it replaced when the server has the list again', async t => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        // the server has lost its list, and that lasts
        server.answers['/sw-files.js'] = NO_LIST;
        await updateWithOtherScript(site);
        t.mock.timers.tick(61 * MINUTE);
        assert.equal(pwa.getState().endsWithUpdate, false);
        assert.equal(await updateWithOtherScript(site), true);
        await until(() => pwa.getState().status === 'update-waiting', 'the version without a list');

        const { complete, endsWithUpdate, nextIsComplete } = pwa.getState();

        assert.deepEqual({ complete, endsWithUpdate, nextIsComplete }, { complete: true, endsWithUpdate: true, nextIsComplete: false }, 'this version starts without a network, and the next one does not');

        // the list is there again: a page that is opened has the browser get the version anew, with its files
        server.answers = { };
        server.change('B');

        const { pwa: next } = await start(await site.open());

        for( const each of [pwa, next] )
            await until(() => each.getState().status === 'update-waiting' && !each.getState().endsWithUpdate && each.getState().nextIsComplete, 'the version with its list to wait');

        assert.equal(await startsWithoutServer(site), 'A');

        const { version, complete: isComplete, problem } = await page.ask('csentry-version', site.registration.waiting);

        assert.deepEqual({ version, isComplete, problem }, { version: server.list.version, isComplete: true, problem: null });
    });

    it('has that done only once as long as it is open, also when the server gives the list to the page and not to the browser', async t => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

        const { site, server, page } = await keepVersionA();
        const { pwa } = await start(page);

        server.answers['/sw-files.js'] = NO_LIST;
        await updateWithOtherScript(site);
        t.mock.timers.tick(61 * MINUTE);
        assert.equal(await updateWithOtherScript(site), true);

        server.answers['/sw-files.js'] = ({ cache }) => ( cache === 'no-store' ) ? undefined : NO_LIST();
        server.asked();
        assert.equal(await pwa.checkForUpdate(), true);
        await calm();
        assert.deepEqual(server.asked().filter(address => address.startsWith('/sw.js')), ['/sw.js', '/sw.js?list']);
        assert.equal(pwa.getState().endsWithUpdate, true);
    });

    it('gets the worker back when the browser has deleted it, and has everything kept again, without a word of a new version', async () => {
        const { site, server, page } = await keepVersionA();
        const windows = [await start(page), await start(await site.open())];

        // (as often as somebody does that)
        for( let count = 1; count <= 2; ++count ) {
            site.clear();

            for( const { pwa } of windows ) {
                const { status, version, complete, problem } = pwa.getState();

                assert.deepEqual({ status, version, complete, problem }, { status: 'online-only', version: null, complete: false, problem: 'deleted' });
                assert.equal(pwa.hasWorker(), false);
            }

            await until(() => windows.every(({ pwa }) => pwa.getState().status === 'ready'), 'the files to be kept again');
            await calm();

            for( const { pwa, events } of windows )
                assert.deepEqual([pwa.hasWorker(), events], [true, Array(count).fill('workerback')]);

            assert.deepEqual(site.pages.map(({ reloads }) => reloads), [0, 0]);
            assert.equal(await startsWithoutServer(site), 'A');
        }

        // new versions are found as before
        server.change('B');
        await site.update();

        for( const { pwa, events } of windows ) {
            await until(() => pwa.getState().status === 'update-waiting', 'the new version');
            assert.deepEqual(events, ['workerback', 'workerback', 'updatewaiting']);
        }
    });

    for( const [what, isRunning] of [['waited', false], ['another window had asked to take over', true]] ) {
        it(`gets it back as soon as the server answers, and does not offer the version meanwhile that ${what} and was deleted with it`, async t => {
            t.mock.timers.enable({ apis: ['setTimeout'] });
            t.mock.method(console, 'warn', () => { });

            const { site, server, page } = await keepVersionA();
            const { pwa, events } = await start(page);

            server.change('B');
            await site.update();

            if( isRunning )
                site.registration.waiting.postMessage({ type: 'csentry-activate' });

            await until(() => pwa.getState().status === 'update-waiting' && site.isWaiting !== isRunning, 'the page to know of version B');
            await calm();
            server.answers['*'] = NOBODY;
            site.clear();

            for( const seconds of [15, 30, 60, 120, 240, 300, 300] ) {
                await calm();
                server.asked();
                t.mock.timers.tick(seconds * SECOND - 1);
                await calm();
                assert.deepEqual(server.asked(), [], `nothing is asked of the server before ${seconds} seconds are over`);

                t.mock.timers.tick(1);
                await calm();
                assert.deepEqual(server.asked(), ['/sw.js'], `what it is asked after ${seconds} seconds`);
                assert.deepEqual([pwa.getState().status, pwa.getState().problem], ['online-only', 'deleted']);
            }

            // (the page runs version A, which the server has again)
            server.answers = { };
            server.change('A');
            events.length = 0;
            pwa.window.dispatchEvent(new Event('online'));
            await until(() => pwa.getState().status === 'ready', 'the files to be kept again');
            assert.deepEqual(events, ['workerback']);
        });
    }

    it('has the version kept that the server has by then, and offers it', async () => {
        const { site, server, page } = await keepVersionA();
        const { pwa, events } = await start(page);

        server.change('B');
        site.clear();
        await until(() => pwa.getState().complete, 'the files to be kept again');
        assert.equal(pwa.getState().status, 'update-waiting');
        assert.deepEqual(events, ['workerback', 'updatewaiting']);
        assert.equal(await startsWithoutServer(site), 'B');

        // (it runs already: there is nothing to wait for)
        pwa.applyUpdate();
        await until(() => page.reloads === 1, 'the page to be loaded again');
    });

    it('has everything kept, too, when the worker is deleted before that is done, or when it had no list of the files', async () => {
        for( const [what, address, answer] of [
            ['while it downloads the files', '/CSPro.wasm', () => new Promise(() => { })],
            ['when it had no list', '/sw-files.js', NO_LIST]
        ] ) {
            const site = new PretendSite();
            const { server } = site;

            server.answers[address] = answer;

            const { pwa, events } = await start(await site.open());

            await calm();
            server.answers = { };
            site.clear();

            // (that worker does not answer any more: a page that waited for it would do so for four minutes)
            await until(() => pwa.getState().status === 'ready', `the files to be kept after the worker was deleted ${what}`);
            assert.deepEqual(events, ['workerback'], what);
            assert.equal(await startsWithoutServer(site), 'A');
        }
    });

    it('does without the copy where a worker does not answer, or where there is none', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const { site, page } = await keepVersionA();

        // (a worker of before there were lists)
        site.registration.active.postMessage = () => { };

        const starting = start(page);
        let isOver = false;

        starting.then(() => { isOver = true; });

        await until(() => {
            t.mock.timers.tick(SECOND);
            return isOver;
        }, 'the page to give up asking');

        const nothing = { version: null, files: 0, complete: false, keeping: false, endsWithUpdate: false, nextIsComplete: false };
        const { pwa } = await starting;

        await calm();
        assert.deepEqual({ ...pwa.getState() }, { status: 'online-only', ...nothing, problem: 'no-list' });

        // the browser did not install the worker; and at an address that is not secure it has none, and no caches
        for( const [status, isSecure] of [['not-installed', true], ['not-supported', false]] ) {
            const other = new PretendPage(new PretendSite(), '/').run({ }, { isSecure });
            let shown = other.getState();

            assert.equal(shown.status, 'unknown');
            other.events.addEventListener('change', () => { shown = other.getState(); });
            await other.start();
            assert.deepEqual({ ...shown }, { status, ...nothing, problem: null });
            assert.equal(await other.checkForUpdate(), false);
            await assert.rejects(other.applyUpdate(), { message: 'This page has no service worker.' });
            await other.forgetKeptCopy();
        }
    });

    it('offers the installation while the browser has an offer, and uses each offer once', async () => {
        const { page } = await keepVersionA();
        const { pwa, events } = await start(page);

        /** The browser's offer, and what becomes of it. */
        const offer = prompt => Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' }) });

        // (a page looks again when it is told that something has changed)
        let isOffered = pwa.canInstall();

        pwa.events.addEventListener('change', () => { isOffered = pwa.canInstall(); });
        assert.equal(await pwa.install(), false, 'there is no offer yet');

        for( const [prompt, isInstalled] of [[async () => { }, true], [() => Promise.reject(new DOMException('The offer is not valid any more.')), false]] ) {
            const event = offer(prompt);

            pwa.window.dispatchEvent(event);
            assert.equal(event.defaultPrevented, true, 'the browser does not show its own');
            assert.equal(isOffered, true);

            const installing = pwa.install();

            assert.equal(isOffered, false);
            assert.equal(await installing, isInstalled);
        }

        // the operator installs it with the browser's own menu
        pwa.window.dispatchEvent(offer(async () => { }));
        pwa.window.dispatchEvent(new Event('appinstalled'));
        assert.equal(isOffered, false);
        assert.deepEqual(events, ['appinstalled']);
    });

    it('knows whether it is in the window of the installed application', async () => {
        const page = new PretendPage(new PretendSite(), '/');
        const pwa = page.run();

        assert.equal(pwa.isStandalone(), false);
        pwa.window.matchMedia = query => ({ matches: query === '(display-mode: standalone)' });
        assert.equal(pwa.isStandalone(), true);

        // (Safari says it in a way of its own)
        assert.equal(page.run({ standalone: true }).isStandalone(), true);
    });

    it('asks the browser to keep the storage only when it has not promised that yet', async () => {
        const { page } = await keepVersionA();

        for( const [persisted, answer, asked] of [[true, false, 0], [false, true, 1], [false, false, 1]] ) {
            let count = 0;

            const storage = { persisted: async () => persisted, persist: async () => { ++count; return answer; }, estimate: async () => ({ usage: 1000, quota: 2000 }) };
            const pwa = page.run({ storage });

            assert.deepEqual({ ...await pwa.requestPersistentStorage() }, { supported: true, persisted: persisted || answer });
            assert.equal(count, asked);
            assert.deepEqual({ ...await pwa.storageEstimate() }, { supported: true, usage: 1000, quota: 2000, persisted });
        }

        const without = page.run();

        assert.deepEqual({ ...await without.requestPersistentStorage() }, { supported: false, persisted: false });
        assert.deepEqual({ ...await without.storageEstimate() }, { supported: false, usage: null, quota: null, persisted: false });
    });
});
