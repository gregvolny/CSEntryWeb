// The server: the web application's files and the library of applications.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { createApp } from '../server/app.js';
import { pffOf } from './helpers/applications.mjs';
import { isEngineBuilt, repositoryDirectory, samplesDirectory, withoutSamples } from './helpers/session.mjs';

describe('the server', { skip: withoutSamples('DeployPSC') }, () => {
    let server, url, temporaryDirectory;

    const get = (address, options) => fetch(url + address, options);

    /** What the server answers to an address as it is written: fetch() works out every ".." of it before it asks. */
    const getAsWritten = address => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path: address }, async response => {
            resolve({ status: response.statusCode, body: Buffer.concat(await response.toArray()).toString() });
        }).on('error', reject);
    });

    before(async () => {
        // an applications folder of the test's own, with things that must not be served
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-server-test-'));

        const applicationsDirectory = path.join(temporaryDirectory, 'applications');

        fs.cpSync(path.join(samplesDirectory, 'DeployPSC'), path.join(applicationsDirectory, 'DeployPSC'), { recursive: true });

        // (the repository leaves the data of the samples out)
        fs.mkdirSync(path.join(applicationsDirectory, 'DeployPSC', 'Data'), { recursive: true });
        fs.writeFileSync(path.join(applicationsDirectory, 'DeployPSC', 'Data', 'Staff.csdb'), 'the staff');

        fs.mkdirSync(path.join(applicationsDirectory, 'Not An Application'));
        fs.writeFileSync(path.join(applicationsDirectory, 'Not An Application', 'notes.txt'), 'no PFF here');
        fs.mkdirSync(path.join(applicationsDirectory, '.retired'));
        fs.writeFileSync(path.join(applicationsDirectory, '.retired', 'Retired.pff'), pffOf({ description: 'secret' }));
        fs.mkdirSync(path.join(applicationsDirectory, 'DeployPSC', '.git'));
        fs.writeFileSync(path.join(applicationsDirectory, 'DeployPSC', '.git', 'config'), 'secret');
        fs.writeFileSync(path.join(applicationsDirectory, 'DeployPSC', '.hidden-notes.txt'), 'secret');
        fs.writeFileSync(path.join(applicationsDirectory, 'DeployPSC', 'really~1.txt'), 'the name of this file is like that');
        fs.writeFileSync(path.join(temporaryDirectory, 'outside.txt'), 'outside the applications folder');

        server = await new Promise(resolve => {
            const listening = createApp({ webDirectory: path.join(repositoryDirectory, 'web'), applicationsDirectory, version: '9.9.9' })
                .listen(0, '127.0.0.1', () => resolve(listening));
        });

        url = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        await new Promise(resolve => server?.close(resolve));
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    });

    it('says what it is', async () => {
        const status = await ( await get('/api/status') ).json();

        assert.equal(status.name, 'CSEntry Web');
        assert.equal(status.version, '9.9.9');
        assert.equal(status.engineBuilt, isEngineBuilt());
    });

    it('lists the applications with the programs that start them', async () => {
        const { applications } = await ( await get('/api/applications') ).json();

        // (neither a folder without a PFF nor one whose name starts with a dot is an application)
        assert.deepEqual(applications.map(application => application.name), ['DeployPSC']);

        const [application] = applications;

        assert.equal(application.label, 'Popstan Census');
        assert.deepEqual(application.entryPoints, [{ path: 'Login/Login.pff', label: 'Popstan Census' }]);
        assert.match(application.revision, /^[0-9a-f]{16}$/);
        assert.ok(application.size > 0);
    });

    it('gives the files of an application, and which ones hold data', async () => {
        const manifest = await ( await get('/api/applications/DeployPSC/manifest') ).json();
        const byPath = Object.fromEntries(manifest.files.map(file => [file.path, file]));

        assert.equal(manifest.name, 'DeployPSC');
        assert.equal(byPath['Data/Staff.csdb'].onlyOnFirstInstall, true);
        assert.equal(byPath['Login/Login.pen'].onlyOnFirstInstall, false);
        assert.equal(byPath['Login/Login.pen'].size, fs.statSync(path.join(samplesDirectory, 'DeployPSC', 'Login', 'Login.pen')).size);
        assert.ok(!manifest.files.some(file => file.path.includes('.git')), 'hidden folders are left out');
    });

    it('lets nobody on the way keep what it says: it can be something else a moment later', async () => {
        for( const address of ['/api/status', '/api/applications', '/api/applications/DeployPSC/manifest', '/api/applications/NoSuchApplication/manifest'] )
            assert.equal(( await get(address) ).headers.get('cache-control'), 'no-store', address);
    });

    it('changes the revision when a file changes', async () => {
        const revision = async () => ( await ( await get('/api/applications/DeployPSC/manifest') ).json() ).revision;
        const before = await revision();

        assert.equal(await revision(), before);

        fs.appendFileSync(path.join(temporaryDirectory, 'applications', 'DeployPSC', 'Menu', 'Menu.pff'), '\r\n');

        assert.notEqual(await revision(), before);
    });

    it('serves the files of an application', async () => {
        const response = await get('/applications/DeployPSC/Login/Login.pen');

        assert.equal(response.status, 200);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()),
                         new Uint8Array(fs.readFileSync(path.join(samplesDirectory, 'DeployPSC', 'Login', 'Login.pen'))));
    });

    it('serves nothing outside the applications, whatever the address', async () => {
        for( const address of [
            '/api/applications/NoSuchApplication/manifest',
            '/api/applications/.retired/manifest',
            '/api/applications/../manifest',
            '/api/applications/..%2F..%2Fweb/manifest',
            '/api/applications/%2E%2E/manifest',
            '/api/applications/Not%20An%20Application%2F..%2FDeployPSC/manifest',
            '/applications/../outside.txt',
            '/applications/..%2Foutside.txt',
            '/applications/DeployPSC/..%2F..%2Foutside.txt',
            '/applications/DeployPSC/%2E%2E/%2E%2E/outside.txt',

            // (Windows takes these for the same)
            '/applications/..\\outside.txt',
            '/applications/DeployPSC/..%5C..%5Coutside.txt',

            '/applications/DeployPSC/.git/config',
            '/applications/.retired/Retired.pff',
            '/applications/DeployPSC/Login/',
            '/api/unknown'
        ] ) {
            const { status, body } = await getAsWritten(address);

            assert.ok([400, 403, 404].includes(status), `${address} answered ${status}`);
            assert.ok(!body.includes('outside the applications folder') && !body.includes('secret'), address);
        }
    });

    it('gives no file by another name that Windows has for it', async () => {
        const application = path.join(temporaryDirectory, 'applications', 'DeployPSC');

        // (the short names, GIT~1 for .git, are there when the drive has them: they would get around what is hidden)
        const addresses = ['/GIT~1/config', '/HIDDEN~1.TXT', '/hidden~1.txt', '/Menu/Menu.pff::$DATA', '/Menu/Menu.pff%3A%3A$DATA', '/Menu/Menu.pff.', '/Menu/Menu.pff%20', '/Menu./Menu.pff', '/.hidden-notes.txt::$DATA'];

        for( const address of addresses ) {
            const response = await get(`/applications/DeployPSC${address}`);

            assert.equal(response.status, 404, address);
            assert.equal(await response.text(), 'There is no such file.', address);
        }

        // (neither by an address with a detour, which a browser would have worked out)
        for( const address of ['/x/../DeployPSC/Menu/Menu.pff.', '/DeployPSC/x/../Menu/Menu.pff::$DATA', '/DeployPSC/Menu/x/%2E%2E/Menu.pff.', '/x%5C..%5CDeployPSC/Menu/Menu.pff%20', '/DeployPSC/x/../GIT~1/config'] ) {
            const { status, body } = await getAsWritten(`/applications${address}`);

            assert.equal(status, 404, address);
            assert.ok(!body.includes('[Files]') && !body.includes('secret'), address);
        }

        // a file whose own name looks like one of those is given
        for( const address of ['/really~1.txt', '/Menu/Menu.pff'] ) {
            const response = await get(`/applications/DeployPSC${address}`);

            assert.equal(response.status, 200, address);
            assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(application, address)), address);
        }

        // (the web application has files too)
        for( const address of ['/index.html.', '/index.html::$DATA', '/engine./pwa.js'] )
            assert.equal(( await get(address) ).status, 404, address);
    });

    it('has no service that changes anything', async () => {
        for( const method of ['POST', 'PUT', 'DELETE'] ) {
            for( const address of ['/api/applications', '/api/applications/upload', '/applications/DeployPSC/new.txt', '/api/csweb/load'] ) {
                const response = await get(address, { method, body: ( method === 'DELETE' ) ? undefined : 'x' });

                assert.equal(response.status, 404, `${method} ${address}`);
            }
        }

        assert.equal(fs.existsSync(path.join(temporaryDirectory, 'applications', 'DeployPSC', 'new.txt')), false);
    });

    it('serves the web application, with the engine as WebAssembly', async () => {
        const page = await get('/');

        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-type'), /^text\/html/);
        assert.equal(page.headers.get('cache-control'), 'no-cache');
        assert.equal(page.headers.get('x-content-type-options'), 'nosniff');

        // (a header alone: the engine may not have been built where the tests run)
        const worker = await get('/sw.js');

        assert.equal(worker.status, 200);
        assert.match(worker.headers.get('content-type'), /javascript/);

        if( fs.existsSync(path.join(repositoryDirectory, 'web', 'CSPro.wasm')) ) {
            const engine = await get('/CSPro.wasm', { method: 'HEAD' });

            assert.equal(engine.headers.get('content-type'), 'application/wasm');
        }
    });

    it('explains the addresses that only the browser answers', async () => {
        const response = await get('/e/abc/wlfs/1/page.html');

        assert.equal(response.status, 404);
        assert.match(await response.text(), /only works inside CSEntry Web/);
    });
});

describe('the applications that the server offers', () => {
    const PROGRAM = 'a compiled program';

    // (what the person who looks after the server is told)
    let told;

    let server, url, temporaryDirectory, applicationsDirectory;

    beforeEach(async () => {
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-server-test-'));
        applicationsDirectory = path.join(temporaryDirectory, 'applications');
        told = [];

        const onProblem = problem => /^The application /.test(problem) && told.push(problem);

        server = await new Promise(resolve => {
            const listening = createApp({ webDirectory: path.join(repositoryDirectory, 'web'), applicationsDirectory, onProblem })
                .listen(0, '127.0.0.1', () => resolve(listening));
        });

        url = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(async () => {
        await new Promise(resolve => server?.close(resolve));
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    });

    /** Writes files into the folder with the applications: { 'Survey/Survey.pff': text or bytes }. */
    const write = files => Object.entries(files).forEach(([file, contents]) => {
        fs.mkdirSync(path.dirname(path.join(applicationsDirectory, file)), { recursive: true });
        fs.writeFileSync(path.join(applicationsDirectory, file), contents);
    });

    const ask = async address => ( await fetch(url + address) ).json();
    const offered = async () => ( await ask('/api/applications') ).applications;
    const entryPoints = async () => Object.fromEntries(( await offered() ).map(({ name, entryPoints: pffs }) => [name, pffs.map(pff => pff.label)]));
    const manifestOf = name => ask(`/api/applications/${name}/manifest`);

    it('are none when there is no folder for them', async () => {
        assert.deepEqual(await offered(), []);
        assert.equal(( await ask('/api/status') ).applications, 0);

        write({ 'One/One.pff': pffOf(), 'Two/Two.pff': pffOf(), 'not a folder.txt': '' });
        assert.equal(( await ask('/api/status') ).applications, 2);
    });

    it('are listed by their names, each with its size and the .pff files that its designer did not hide', async () => {
        const HIDDEN = ['', '[DataEntryInit]', 'ShowInApplicationListing=Hidden'];

        write({
            'survey b/Menu.pff': pffOf({ description: 'The Menu' }), 'survey b/Menu.pen': PROGRAM, 'survey b/Parts/Persons.pff': pffOf({ description: 'Persons', more: HIDDEN }),
            'survey b/Edit.pff': pffOf({ application: '.\\Edit.bch', appType: 'Batch', description: 'A batch edit' }),

            // (without a description it is called like its file; and one that has nothing else shows what it hides)
            'Survey C/Household.pff': pffOf({ description: '' }),
            'Survey A/Hidden.pff': pffOf({ description: 'Hidden', more: HIDDEN }),

            'Tools/Edit.pff': pffOf({ application: '.\\Edit.bch', appType: 'Batch' }), 'Tools/Send.pff': pffOf({ application: '', appType: 'Sync' })
        });

        assert.deepEqual(Object.entries(await entryPoints()), [['Survey A', ['Hidden']], ['survey b', ['The Menu']], ['Survey C', ['Household']]]);

        const survey = ( await offered() ).find(application => application.name === 'survey b');
        const files = fs.readdirSync(path.join(applicationsDirectory, 'survey b'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());

        assert.equal(survey.fileCount, 4);
        assert.equal(survey.size, files.reduce((total, file) => total + fs.statSync(path.join(file.parentPath, file.name)).size, 0));
    });

    it('have the names that were meant, whatever program wrote the .pff', async () => {
        const pff = pffOf({ description: 'Enquête sur les ménages' });

        write({
            'Of Windows/Survey.pff': Buffer.from(pff, 'latin1'), 'Of an editor/Survey.pff': pff,
            'Of CSPro/Survey.pff': `\uFEFF${pff}`, 'In UTF-16/Survey.pff': Buffer.from(`\uFEFF${pff}`, 'utf16le')
        });

        assert.deepEqual(( await offered() ).map(application => application.label), Array(4).fill('Enquête sur les ménages'));
    });

    it('say which files are for the first installation only: those that their deployment marks', async () => {
        const specification = paths => JSON.stringify({ name: 'Survey', files: [{ path: 'Survey.pff' }, ...paths.map(file => ({ path: file, onlyOnFirstInstall: true }))] });
        const files = { 'Survey.pff': pffOf(), 'Data/Ménages.csdb': 'cases', 'Lookups/areas.csdb': 'geocodes', 'welcome.txt': 'welcome' };
        const inFolder = (folder, others) => write(Object.fromEntries(Object.entries({ ...files, ...others }).map(([file, contents]) => [`${folder}/${file}`, contents])));

        inFolder('Slashes', { 'package.json': specification(['./Data/Ménages.csdb', '.\\Lookups\\AREAS.csdb']) });

        // the name that it had in the older versions of CSPro, with the characters of Windows
        inFolder('Older', { 'package.csds': Buffer.from(specification(['.\\Data\\Ménages.csdb']), 'latin1') });

        // the folder that was deployed is in the one that has the name of the application
        inFolder('Deeper/Survey', { 'Package.json': specification(['Data/Ménages.csdb']) });

        // and a file of that name which somebody's JavaScript has
        inFolder('Script', { 'package.json': JSON.stringify({ name: 'script', files: ['welcome.txt'], onlyOnFirstInstall: true }) });

        for( const [name, marked] of [
            ['Slashes', ['Data/Ménages.csdb', 'Lookups/areas.csdb']], ['Older', ['Data/Ménages.csdb']], ['Deeper', ['Survey/Data/Ménages.csdb']], ['Script', []]
        ] ) {
            const { files: listed } = await manifestOf(name);

            assert.equal(listed.length, 5, name);
            assert.deepEqual(listed.filter(file => file.onlyOnFirstInstall).map(file => file.path), marked, name);
        }
    });

    it('have another revision when a file is another one, although it is as large and as old as before', async () => {
        const pathOf = file => path.join(applicationsDirectory, 'Survey', file);
        const contents = { 'Survey.pff': pffOf(), 'Survey.pen': 'program 1', 'Data/a.txt': 'text' };

        write(Object.fromEntries(Object.entries(contents).map(([file, content]) => [`Survey/${file}`, content])));

        /** The revision; the list of the applications and the one of the files have to say the same. */
        const revisionNow = async () => {
            const [{ revision }] = await offered();
            const { revision: ofFiles, files } = await manifestOf('Survey');

            assert.equal(ofFiles, revision);
            assert.deepEqual(files.map(file => [file.path, file.sha256]),
                             Object.keys(contents).sort().map(file => [file, crypto.createHash('sha256').update(contents[file]).digest('hex')]));

            return revision;
        };

        const revisions = [await revisionNow()];

        for( const change of [
            () => {
                // (programs that unpack an archive give a file the date that it has in there)
                const { atime, mtime } = fs.statSync(pathOf('Survey.pen'));

                fs.writeFileSync(pathOf('Survey.pen'), contents['Survey.pen'] = 'program 2');
                fs.utimesSync(pathOf('Survey.pen'), atime, mtime);
            },
            () => {
                fs.renameSync(pathOf('Data/a.txt'), pathOf('Data/b.txt'));
                contents['Data/b.txt'] = contents['Data/a.txt'];
                delete contents['Data/a.txt'];
            },
            () => {
                fs.rmSync(pathOf('Data/b.txt'));
                delete contents['Data/b.txt'];
            }
        ] ) {
            change();

            const revision = await revisionNow();

            assert.ok(!revisions.includes(revision), 'the revision is another one after each change');
            revisions.push(revision);
        }

        // (a copy of the same files has other dates, and is no new version)
        fs.utimesSync(pathOf('Survey.pen'), new Date(), new Date(Date.now() + 60000));
        assert.equal(await revisionNow(), revisions.at(-1));
    });

    it('are listed although another program has one of their files for itself', async t => {
        write({ 'Survey/Survey.pff': pffOf(), 'Survey/map.txt': 'a map', 'Other/Other.pff': pffOf() });

        const { createReadStream } = fs;
        let isLocked = true;

        fs.createReadStream = (file, ...options) => {
            const stream = createReadStream(file, ...options);

            if( isLocked && String(file).endsWith('map.txt') )
                stream.destroy(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));

            return stream;
        };

        syncBuiltinESMExports();

        t.after(() => {
            fs.createReadStream = createReadStream;
            syncBuiltinESMExports();
        });

        const mapOf = ({ files }) => files.find(file => file.path === 'map.txt');

        assert.deepEqual(( await offered() ).map(application => application.name), ['Other', 'Survey']);
        assert.deepEqual([mapOf(await manifestOf('Survey')).size, mapOf(await manifestOf('Survey')).sha256], [5, null]);

        // it is read as soon as that is possible
        isLocked = false;
        assert.equal(mapOf(await manifestOf('Survey')).sha256, crypto.createHash('sha256').update('a map').digest('hex'));
    });

    it('are listed without the one that the server may not read, and it says so once', async t => {
        write({ 'Other/Other.pff': pffOf(), 'Survey/Survey.pff': pffOf(), 'Survey/Data/cases.csdb': 'cases' });

        const refused = { path: null, code: null };

        for( const name of ['readdir', 'readFile'] ) {
            const original = fs.promises[name];

            t.mock.method(fs.promises, name, async (file, ...options) => {
                if( refused.path !== null && path.relative(applicationsDirectory, String(file)) === path.normalize(refused.path) )
                    throw Object.assign(new Error(`${refused.code}: ${refused.path} is not to be read`), { code: refused.code });

                return original(file, ...options);
            });
        }

        const names = async () => ( await offered() ).map(application => application.name);

        // (the whole folder, one of its folders, or the file that starts it)
        for( const place of ['Survey', 'Survey/Data', 'Survey/Survey.pff'] ) {
            Object.assign(refused, { path: place, code: 'EPERM' });

            for( const time of ['first', 'second'] ) {
                assert.deepEqual(await names(), ['Other'], `${place}, ${time}`);
                assert.deepEqual(told.splice(0), ( time === 'first' ) ? [`The application Survey is not offered, because the server cannot read all of it: EPERM: ${place} is not to be read`] : [], `${place}, ${time}`);
            }

            // (it was removed or replaced in this moment: that is nothing to tell)
            refused.code = 'ENOENT';
            assert.deepEqual(await names(), ['Other'], place);

            refused.path = null;
            assert.deepEqual(await names(), ['Other', 'Survey'], place);
            assert.deepEqual(told, [], place);
        }

        // what has been well meanwhile is told again
        Object.assign(refused, { path: 'Survey', code: 'EACCES' });
        await names();
        refused.path = null;
        await names();
        refused.path = 'Survey';
        await names();
        assert.equal(told.length, 2);
    });

    it('can lie in another place: the folder with the applications has a link to them then', async () => {
        const elsewhere = path.join(temporaryDirectory, 'elsewhere');
        const files = { 'Survey.pff': pffOf({ description: 'A survey' }), 'Survey.pen': PROGRAM, 'Data/cases~1.csdb': 'cases' };

        write({ 'Other/Other.pff': pffOf() });

        for( const [file, content] of Object.entries(files) ) {
            fs.mkdirSync(path.dirname(path.join(elsewhere, file)), { recursive: true });
            fs.writeFileSync(path.join(elsewhere, file), content);
        }

        fs.symlinkSync(elsewhere, path.join(applicationsDirectory, 'Linked'), 'junction');
        fs.symlinkSync(path.join(temporaryDirectory, 'nowhere'), path.join(applicationsDirectory, 'Lost'), 'junction');

        assert.deepEqual(await entryPoints(), { Linked: ['A survey'], Other: ['A Survey'] });
        assert.equal(( await ask('/api/status') ).applications, 2);
        assert.deepEqual(( await manifestOf('Linked') ).files.map(file => file.path), ['Data/cases~1.csdb', 'Survey.pen', 'Survey.pff']);
        assert.deepEqual(told, []);

        for( const [file, content] of Object.entries(files) )
            assert.equal(await ( await fetch(`${url}/applications/Linked/${file}`) ).text(), content, file);

        // (there, too, only by their own names)
        assert.equal(( await fetch(`${url}/applications/Linked/Survey.pen.`) ).status, 404);
    });

    it('have files of which a browser asks every time whether they are still the same', async () => {
        const address = '/applications/Survey/Survey.pen';
        const pen = path.join(applicationsDirectory, 'Survey', 'Survey.pen');

        write({ 'Survey/Survey.pff': pffOf(), 'Survey/Survey.pen': 'program 1' });

        const first = await fetch(url + address);
        const tag = first.headers.get('etag');

        // (a browser asks like that; without the second header Node says that it wants the whole file in any case)
        const again = () => fetch(url + address, { headers: { 'If-None-Match': tag, 'Cache-Control': 'max-age=0' } });

        assert.equal(await first.text(), 'program 1');
        assert.equal(first.headers.get('cache-control'), 'no-cache');
        assert.equal(( await again() ).status, 304);

        // a file of the same size and with the same date takes its place: programs that unpack an archive do that
        const { atime, mtime } = fs.statSync(pen);

        fs.writeFileSync(`${pen}.new`, 'program 2');
        fs.utimesSync(`${pen}.new`, atime, mtime);
        fs.renameSync(`${pen}.new`, pen);

        const changed = await again();

        assert.equal(changed.status, 200);
        assert.equal(await changed.text(), 'program 2');
    });

    it('have no links to other places of the server', async () => {
        write({ 'Survey/Survey.pff': pffOf() });
        fs.mkdirSync(path.join(temporaryDirectory, 'elsewhere'));
        fs.writeFileSync(path.join(temporaryDirectory, 'elsewhere', 'private.txt'), 'private');
        fs.symlinkSync(path.join(temporaryDirectory, 'elsewhere'), path.join(applicationsDirectory, 'Survey', 'link'), 'junction');

        assert.deepEqual(( await manifestOf('Survey') ).files.map(file => file.path), ['Survey.pff']);
    });

    it('are not to be had by an address that is none, and the answer says nothing about the server', async () => {
        write({ 'Survey/Survey.pff': pffOf() });

        for( const [address, status, answer] of [
            ['/api/applications/%E0%A4%A/manifest', 400, '{"error":"The server cannot answer such a request."}'],
            ['/applications/%E0%A4%A', 404, 'There is no such file.'],
            ['/api/nothing', 404, '{"error":"There is no such service."}'],
            ['/applications/Survey/nothing.txt', 404, 'There is no such file.']
        ] ) {
            const response = await fetch(url + address);

            assert.deepEqual([response.status, await response.text()], [status, answer], address);
        }
    });

    it('are not said to be none when their folder cannot be read: why is for the administrator, and not for the browsers', async t => {
        const { mock } = t.mock.method(console, 'error', () => { });

        // (a file is in its place; a drive that is not connected gives an error, too)
        fs.writeFileSync(applicationsDirectory, '');

        const response = await fetch(`${url}/api/applications`);

        assert.deepEqual([response.status, await response.text()], [500, '{"error":"The server could not answer."}']);
        assert.match(mock.calls.map(({ arguments: [line] }) => line).join('\n'), /^GET \/api\/applications: Error: ENOTDIR/);
    });
});
