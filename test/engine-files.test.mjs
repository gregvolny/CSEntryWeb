// The three files of the engine belong together (server/engine-files.js): what the build writes down about them, what
// the server offers to browsers, what it says to the person who looks after it, and what the page says, when they are
// of two builds.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { createApp } from '../server/app.js';
import { describeEngineProblem, ENGINE_FILES, nameFilesOfBuild, readFilesOfBuild } from '../server/engine-files.js';
import { listOfflineFiles } from '../server/precache.js';
import { createEngineSession } from '../web/engine/cspro-engine.js';
import { isEngineBuilt, repositoryDirectory } from './helpers/session.mjs';
import { stopClock } from './helpers/time.mjs';

/** The rest of a web folder: a page, and a service worker that is all there. */
const REST = { 'index.html': '<!doctype html><title>page</title>', 'sw.js': '// the end of the service worker\n' };

/** What the compiler has made for a pretended engine. (For the second and the third it has made the same script.) */
const compile = (script, program, data) => ({
    'CSPro.js': Buffer.from(`export default function createCSProModule() { }\n// ${script}: \u00e9\n`),
    'CSPro.wasm': Buffer.from([0, 0x61, 0x73, 0x6D, 1, 0, 0, 0, program]),
    'CSPro.data': Buffer.from(`${data}\r\n`)
});

/** The same as the build leaves it: the script names the other two files. */
const build = (...parts) => {
    const files = compile(...parts);

    return { ...files, 'CSPro.js': nameFilesOfBuild(files) };
};

const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');

const FIRST = build('first', 1, 'pages');
const SECOND = build('second', 2, 'pages');
const THIRD = build('second', 3, 'pages');

describe('The files of the engine belong together', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-engine-files-'));

    /** Puts files into the web folder, and takes those away that are null. */
    const put = files => {
        for( const [name, content] of Object.entries(files) ) {
            const file = path.join(folder, name);

            if( content === null )
                fs.rmSync(file, { force: true });

            else
                fs.writeFileSync(file, content);
        }
    };

    const engineFilesOf = list => list.files.map(file => file.url.substring(1)).filter(name => ENGINE_FILES.includes(name));

    /**
     * A server for the folder, with a clock that the test sets: the server reckons with it since when nothing has changed there.
     * @returns {Promise<{ told: string[], later: function(number): Promise }>} what the person who looks after the server is told,
     *          and what lets so many seconds pass: a browser asks for the list then, and the server looks at the folder for that
     */
    const watch = async t => {
        const told = [];
        const pass = stopClock(t);

        const server = await new Promise(resolve => {
            const app = createApp({ webDirectory: folder, applicationsDirectory: folder, onProblem: problem => told.push(problem) });
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });

        t.after(() => new Promise(resolve => server.close(resolve)));

        const later = async seconds => {
            pass(seconds * 1000);
            assert.equal(( await fetch(`http://127.0.0.1:${server.address().port}/sw-files.js`, { headers: { Connection: 'close' } }) ).status, 200);
        };

        await later(0);

        return { told, later };
    };

    before(() => put(REST));
    after(() => fs.rmSync(folder, { recursive: true, force: true }));

    it('which the last line of the script says', async () => {
        const files = compile('first', 1, 'pages');
        const names = { 'CSPro.wasm': sha256(files['CSPro.wasm']), 'CSPro.data': sha256(files['CSPro.data']) };

        assert.equal(readFilesOfBuild(files['CSPro.js']), null);
        assert.deepEqual(readFilesOfBuild(FIRST['CSPro.js']), names);

        // (the page asks the script itself)
        assert.deepEqual(( await import(`data:text/javascript;base64,${FIRST['CSPro.js'].toString('base64')}`) ).filesOfBuild, names);

        // nothing else of the script has changed
        assert.ok(FIRST['CSPro.js'].toString().startsWith(files['CSPro.js'].toString()));
        assert.equal(FIRST['CSPro.js'].toString().trimEnd().split('\n').length, files['CSPro.js'].toString().trimEnd().split('\n').length + 1);

        // a build that has nothing to do leaves the script as it is, and one that makes another program replaces the line
        assert.deepEqual(nameFilesOfBuild(FIRST), FIRST['CSPro.js']);
        assert.deepEqual(nameFilesOfBuild({ ...SECOND, 'CSPro.js': FIRST['CSPro.js'] }), nameFilesOfBuild({ ...SECOND, 'CSPro.js': files['CSPro.js'] }));
    });

    it('of one build: browsers are offered them', async () => {
        put(FIRST);

        const list = await listOfflineFiles(folder);

        assert.deepEqual(engineFilesOf(list).sort(), [...ENGINE_FILES].sort());
        assert.deepEqual(list.missing, []);
        assert.deepEqual(list.foreign, []);
        assert.equal(describeEngineProblem(list), null);
    });

    it('of two builds, as "git pull" leaves them: browsers are not offered the engine', async () => {
        put(FIRST);

        const { version } = await listOfflineFiles(folder);

        // (git brings the script, and leaves the two files that it does not keep)
        put({ 'CSPro.js': SECOND['CSPro.js'] });

        const list = await listOfflineFiles(folder);

        assert.deepEqual(list.foreign, ['CSPro.wasm']);
        assert.deepEqual(list.missing, ['CSPro.wasm']);
        assert.deepEqual(engineFilesOf(list).sort(), ['CSPro.data', 'CSPro.js']);
        assert.notEqual(list.version, version);

        assert.equal(describeEngineProblem(list),
                     'The files of the engine do not belong together: CSPro.wasm is of another build than CSPro.js. ' +
                     'Copy CSPro.js, CSPro.wasm and CSPro.data of one build into the web folder, or run "npm run build:wasm" (see wasm/README.md). ' +
                     'Until then browsers go on with the version of CSEntry Web that they have, and in those that have none it does not start.');

        // the files that were missing arrive
        put(SECOND);
        assert.deepEqual(( await listOfflineFiles(folder) ).missing, []);
    });

    it('of two builds for which the compiler has made the same script: that is noticed too, and git shows a change', async () => {
        assert.deepEqual(compile('second', 2, 'pages')['CSPro.js'], compile('second', 3, 'pages')['CSPro.js']);
        assert.notDeepEqual(SECOND['CSPro.js'], THIRD['CSPro.js']);

        put({ ...SECOND, 'CSPro.wasm': THIRD['CSPro.wasm'] });
        assert.deepEqual(( await listOfflineFiles(folder) ).foreign, ['CSPro.wasm']);
    });

    it('all of another build: that is another engine, and it is offered', async () => {
        for( const other of [SECOND, THIRD, build('other', 9, 'other pages'), FIRST] ) {
            put(other);
            assert.deepEqual(( await listOfflineFiles(folder) ).missing, []);
        }

        // (a build with other pages)
        put({ 'CSPro.data': build('other', 9, 'other pages')['CSPro.data'] });
        assert.deepEqual(( await listOfflineFiles(folder) ).foreign, ['CSPro.data']);
    });

    it('with a script that was made in another way: nothing is known about them', async () => {
        const script = compile('first', 1, 'pages')['CSPro.js'].toString();
        const line = FIRST['CSPro.js'].toString().substring(script.length);

        assert.match(line, /^export const filesOfBuild = \{ "CSPro\.wasm": "[0-9a-f]{64}", "CSPro\.data": "[0-9a-f]{64}" \}; \/\/ [^\n]+\n$/);

        for( const end of ['', '//\n', line.replace(/\{.*\}/, '{ }'), line.replace(/": "/g, '", "'), line.replace(/: "[0-9a-f]{4}/g, ': "'), `// ${line}`] ) {
            put({ ...FIRST, 'CSPro.js': script + end, 'CSPro.wasm': SECOND['CSPro.wasm'] });
            assert.deepEqual(( await listOfflineFiles(folder) ).missing, [], end);
        }

        put({ 'CSPro.js': script + line });
        assert.deepEqual(( await listOfflineFiles(folder) ).missing, ['CSPro.wasm']);
    });

    it('also when git has given the script other line ends, but not when that has happened to another file', async () => {
        const withOtherLines = Buffer.from(FIRST['CSPro.js'].toString('latin1').replaceAll('\n', '\r\n'), 'latin1');

        assert.notDeepEqual(withOtherLines, FIRST['CSPro.js']);
        put({ ...FIRST, 'CSPro.js': withOtherLines });
        assert.deepEqual(( await listOfflineFiles(folder) ).missing, []);
        assert.deepEqual(readFilesOfBuild(withOtherLines), readFilesOfBuild(FIRST['CSPro.js']));

        put({ 'CSPro.data': FIRST['CSPro.data'].toString().replaceAll('\r\n', '\n') });
        assert.deepEqual(( await listOfflineFiles(folder) ).foreign, ['CSPro.data']);

        // (a build that finds such a script in its folder replaces the line, and leaves no second one)
        assert.equal(nameFilesOfBuild({ ...SECOND, 'CSPro.js': withOtherLines }).toString().match(/"CSPro\.wasm": /g).length, 1);
    });

    it('says what is wrong when they are not there', async () => {
        put({ 'CSPro.js': null, 'CSPro.wasm': null, 'CSPro.data': null });
        assert.equal(describeEngineProblem(await listOfflineFiles(folder)), 'The engine has not been built: run "npm run build:wasm" (see wasm/README.md).');

        // a clone of the repository has the script
        put({ 'CSPro.js': FIRST['CSPro.js'] });

        assert.equal(describeEngineProblem(await listOfflineFiles(folder)),
                     'The engine is not complete: CSPro.wasm and CSPro.data are missing in the web folder. ' +
                     'Copy CSPro.js, CSPro.wasm and CSPro.data of one build there, or run "npm run build:wasm" (see wasm/README.md).');

        put({ 'CSPro.wasm': FIRST['CSPro.wasm'] });
        assert.match(describeEngineProblem(await listOfflineFiles(folder)), /^The engine is not complete: CSPro\.data is missing in the web folder\. /);
    });

    it('tells the person who looks after the server, when it starts and while it runs, and each time once', async t => {
        put({ ...FIRST, 'CSPro.wasm': null });

        const { told, later } = await watch(t);

        // (what is wrong when the server starts is said at once)
        assert.equal(told.length, 1);

        /** Nothing changes in the folder for some minutes: so much is said by then, and this at last. */
        const untilTold = async number => {
            for( const seconds of [0, 60, 60, 60] )
                await later(seconds);

            assert.equal(told.length, number, told.join('\n'));

            return told.at(-1);
        };

        assert.match(await untilTold(1), /^The engine is not complete: CSPro\.wasm is missing in the web folder\. /);

        put(FIRST);
        await untilTold(1);

        // "git pull"
        put({ 'CSPro.js': SECOND['CSPro.js'] });
        assert.match(await untilTold(2), /^The files of the engine do not belong together: CSPro\.wasm is of another build than CSPro\.js\. /);

        put(SECOND);
        await untilTold(2);

        // the same again is news again
        put({ 'CSPro.js': FIRST['CSPro.js'] });
        assert.match(await untilTold(3), /^The files of the engine do not belong together: /);

        put({ ...FIRST, 'index.html': null });
        assert.match(await untilTold(4), /^The web folder has no index\.html: /);

        put(REST);
        await untilTold(4);

        // a file of the page, and the service worker
        put({ 'index.html': REST['index.html'].replace('</title>', '</title><link rel="icon" href="icon.svg">') });
        assert.equal(await untilTold(5), 'A file of CSEntry Web is missing in the web folder: icon.svg. Copy the whole web folder there again. ' +
            'Until then browsers go on with the version of CSEntry Web that they have, and in those that have none it does not start, or not all of it works.');

        put({ 'sw.js': null, 'CSPro.data': null });
        assert.match(await untilTold(6), /^The engine is not complete: CSPro\.data is missing .+\n +Files of CSEntry Web are missing in the web folder: icon\.svg, sw\.js\. /);

        put({ 'index.html': [1, 2, 3, 4, 5, 6, 7].map(number => `<link rel="icon" href="${number}.svg">`).join(''), 'sw.js': REST['sw.js'], 'CSPro.data': FIRST['CSPro.data'] });
        assert.match(await untilTold(7), /^Files of CSEntry Web are missing in the web folder: 1\.svg, 2\.svg, 3\.svg, 4\.svg, 5\.svg and 2 more\. /);

        put(REST);
        await untilTold(7);
    });

    it('says nothing of it while the files are being copied: only when nothing has changed in the folder for a minute', async t => {
        put({ ...FIRST, ...REST });

        const { told, later } = await watch(t);

        // one file has arrived, and the other one a minute later
        put({ 'CSPro.js': SECOND['CSPro.js'] });
        await later(0);
        await later(59);
        assert.deepEqual(told, []);

        put(SECOND);
        await later(0);
        await later(60);
        assert.deepEqual(told, []);

        // this copy stops half way
        put({ 'CSPro.js': FIRST['CSPro.js'] });
        await later(0);
        await later(60);
        assert.equal(told.length, 1);
        assert.match(told[0], /^The files of the engine do not belong together: /);
    });

    it('gives a file of another build to nobody, not even while the files are being copied', async t => {
        put({ ...FIRST, ...REST });

        const server = await new Promise(resolve => {
            const listening = createApp({ webDirectory: folder, applicationsDirectory: folder }).listen(0, '127.0.0.1', () => resolve(listening));
        });

        t.after(() => new Promise(resolve => server.close(resolve)));

        /** What the server answers to the ways in which a browser asks for a file. */
        const answers = async name => {
            const url = `http://127.0.0.1:${server.address().port}/${name}`;
            const ways = [
                { }, { method: 'HEAD' }, { headers: { Range: 'bytes=0-3' } }, { headers: { 'Accept-Encoding': 'identity' } }, { headers: { 'Accept-Encoding': 'br' } },
                { headers: { 'If-None-Match': '*', 'Cache-Control': 'max-age=0' } }
            ];

            return Promise.all(ways.map(way => fetch(url, way)));
        };

        for( const { status, headers } of ( await Promise.all(ENGINE_FILES.map(answers)) ).flat() ) {
            assert.ok([200, 206, 304].includes(status));
            assert.equal(headers.get('cache-control'), 'no-cache');
        }

        // one of the files has been replaced, or two of them
        for( const [files, foreign] of [
            [{ 'CSPro.wasm': THIRD['CSPro.wasm'] }, ['CSPro.wasm']], [{ 'CSPro.data': Buffer.from('other pages') }, ['CSPro.data']], [{ 'CSPro.js': SECOND['CSPro.js'] }, ['CSPro.wasm']],
            [{ 'CSPro.wasm': THIRD['CSPro.wasm'], 'CSPro.data': Buffer.from('other pages') }, ['CSPro.wasm', 'CSPro.data']]
        ] ) {
            put({ ...FIRST, ...files });

            for( const name of ENGINE_FILES ) {
                for( const response of await answers(name) ) {
                    const isForeign = foreign.includes(name);

                    assert.equal(response.status === 503, isForeign, `${name}: ${response.status}`);

                    // (nobody on the way keeps this answer, and the page finds these words in it: web/engine/cspro-engine.js)
                    if( isForeign ) {
                        assert.equal(response.headers.get('cache-control'), 'no-store');
                        assert.match(await response.text(), /^$|^CSPro\.(wasm|data) is of another build of the engine than CSPro\.js on this server\.$/);
                    }
                }
            }
        }

        // the rest of the page is given; and the engine again as soon as its files fit
        assert.equal(( await fetch(`http://127.0.0.1:${server.address().port}/`) ).status, 200);

        put(THIRD);
        assert.deepEqual(( await answers('CSPro.wasm') ).map(({ status }) => status), [200, 200, 206, 200, 200, 304]);
    });

    it('"npm start" prints it below its address', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-engine-files-'));

        // (the server uses some of the modules of the page)
        for( const name of ['server', 'server.js', 'package.json', 'web/engine'] )
            fs.cpSync(path.join(repositoryDirectory, name), path.join(root, name), { recursive: true });

        fs.symlinkSync(path.join(repositoryDirectory, 'node_modules'), path.join(root, 'node_modules'), 'junction');

        for( const [name, content] of Object.entries(REST) )
            fs.writeFileSync(path.join(root, 'web', name), content);

        // (a port that is free now)
        const port = await new Promise(resolve => {
            const server = http.createServer().listen(0, '127.0.0.1', () => {
                const { port: free } = server.address();

                server.close(() => resolve(free));
            });
        });

        // The server has read the folder before anybody can reach it: what it has found by then is said, too, and not before
        // its address. (Which of the two takes longer is left to the computer otherwise.)
        const reading = `data:text/javascript,${encodeURIComponent(`
            import { Server } from 'node:net';

            const { listen } = Server.prototype;

            Server.prototype.listen = function(...parameters) {
                const isReading = () => process.getActiveResourcesInfo().some(name => name.startsWith('FSReq'));
                const listenAfterwards = () => isReading() ? setTimeout(listenAfterwards, 10) : listen.apply(this, parameters);

                setTimeout(listenAfterwards, 10);

                return this;
            };
        `)}`;

        const program = spawn(process.execPath, ['--import', reading, path.join(root, 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', UPDATE_DELAY: '0.4' } });
        const ended = new Promise(resolve => program.once('exit', resolve));
        let printed = '';

        for( const output of [program.stdout, program.stderr] )
            output.on('data', data => { printed += data; });

        const untilPrinted = async pattern => {
            for( const end = Date.now() + 20000; !pattern.test(printed) && Date.now() < end; )
                await new Promise(resolve => setTimeout(resolve, 20));

            assert.match(printed, pattern);
        };

        try {
            await untilPrinted(/^CSEntry Web [^\n]+\n +open +http:[^\n]+\n +applications [^\n]+\n(\n[^\n]+https[^\n]+\n)?\n +The engine has not been built: run "npm run build:wasm"[^\n]*\n$/);

            for( const [name, content] of Object.entries({ ...FIRST, 'CSPro.wasm': SECOND['CSPro.wasm'] }) )
                fs.writeFileSync(path.join(root, 'web', name), content);

            // (when the computer is busy, the server can also see the folder while one of them is missing)
            await untilPrinted(/build:wasm"[^\n]*\n(\n +The engine is not complete: [^\n]+\n)*\n +The files of the engine do not belong together: CSPro\.wasm is of another build than CSPro\.js\. [^\n]+\n$/);
        }

        finally {
            program.kill();
            await ended;

            // (only the link goes, not what it leads to)
            fs.unlinkSync(path.join(root, 'node_modules'));
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('keeps tools/build-pwa.mjs from writing a list with them', async () => {
        const run = () => spawnSync(process.execPath, [path.join(repositoryDirectory, 'tools', 'build-pwa.mjs'), folder], { encoding: 'utf8' });

        put({ ...FIRST, 'CSPro.wasm': SECOND['CSPro.wasm'] });

        const refused = run();

        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /^The files of the engine do not belong together: CSPro\.wasm is of another build/);
        assert.doesNotMatch(refused.stderr, /does not have/);
        assert.equal(fs.existsSync(path.join(folder, 'sw-files.js')), false);

        put({ 'CSPro.data': null });
        assert.match(run().stderr, /does not have:\r?\n\r?\n    CSPro\.data\r?\n\r?\nThe engine is not complete: CSPro\.data is missing/);

        put(FIRST);
        assert.equal(run().status, 0);
        assert.equal(fs.existsSync(path.join(folder, 'sw-files.js')), true);
    });
});

describe('The engine of this project', { skip: !isEngineBuilt() && 'the engine has not been built' }, () => {
    const webDirectory = path.join(repositoryDirectory, 'web');

    it('is of one build, and says so', async () => {
        assert.deepEqual(Object.keys(readFilesOfBuild(fs.readFileSync(path.join(webDirectory, 'CSPro.js')))), ['CSPro.wasm', 'CSPro.data']);
        assert.deepEqual(( await listOfflineFiles(webDirectory) ).foreign, []);
    });

    it('says in plain words that its files are of different versions', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-engine-files-'));

        try {
            const own = name => fs.readFileSync(path.join(webDirectory, name));
            const script = own('CSPro.js');
            const line = script.toString('latin1').trimEnd().split('\n').at(-1);

            // a program that needs a function which the script does not have
            const text = value => [value.length, ...Buffer.from(value)];
            const imports = [1, ...text('env'), ...text('of_another_version'), 0, 0];
            const program = Buffer.from([0, 0x61, 0x73, 0x6D, 1, 0, 0, 0, /* types */ 1, 4, 1, 0x60, 0, 0, /* imports */ 2, imports.length, ...imports]);

            // (Node takes a .js file for a module when the package.json above it says so)
            fs.writeFileSync(path.join(folder, 'package.json'), '{ "type": "module" }');

            for( const [what, name, reason, files] of [
                ['a script that says which files belong to it', 'CSPro.wasm', /^CSPro\.wasm is not the file that CSPro\.js names$/, { 'CSPro.wasm': program }],
                ['pages of another version, with which the engine starts', 'CSPro.data', /^CSPro\.data is not the file that CSPro\.js names$/, { 'CSPro.data': Buffer.concat([own('CSPro.data'), Buffer.from('\n')]) }],
                ['a script that says nothing', 'CSPro.wasm', /of_another_version/, { 'CSPro.js': Buffer.from(script.toString('latin1').replace(line, ''), 'latin1'), 'CSPro.wasm': program }]
            ] ) {
                const place = fs.mkdtempSync(path.join(folder, 'engine-'));

                for( const engineFile of ENGINE_FILES )
                    fs.writeFileSync(path.join(place, engineFile), files[engineFile] ?? own(engineFile));

                await assert.rejects(createEngineSession({ moduleUrl: pathToFileURL(path.join(place, 'CSPro.js')) }), error => {
                    const [, stated, why] = /^CSPro\.js and (\S+), two parts of the CSPro engine, are of different versions and do not work together\. Try again, because this browser can have kept an old one of them\. When that does not help, whoever looks after the server has to put in CSPro\.js, CSPro\.wasm and CSPro\.data of one version\. \((.*)\)$/s.exec(error.message) ?? [];

                    assert.equal(stated, name, `${what}: ${error.message}`);
                    assert.match(why, reason, what);
                    assert.equal(error.isOfProgram, true);

                    return true;
                });
            }
        }

        finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });
});
