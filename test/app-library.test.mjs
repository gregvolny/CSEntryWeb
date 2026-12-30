// The applications of the device: installing them from files, from an archive and from the server, and removing them.
// (What an update replaces and what it keeps is in test/app-updates.test.mjs.)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { FilesTakenOverError, memoryDatabase } from '../web/engine/file-store.js';
import { AppLibrary, AppLibraryError, sanitizeName } from '../web/engine/app-library.js';
import { createApp } from '../server/app.js';
import { LibraryView } from '../web/components/csentry-mfc-view/app/library-view.js';
import { contentsOf, filesOf, libraryWithServer, pffOf, storedOf, text } from './helpers/applications.mjs';
import { makeProgram } from './helpers/programs.mjs';
import { isEngineBuilt, openSession, readFolder, repositoryDirectory, samplesDirectory, withoutSamples } from './helpers/session.mjs';
import { quotaExceeded } from './helpers/storage.mjs';
import { writeZip } from './helpers/zip.mjs';

const ENGINE = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

const PFF = pffOf();

describe('the name of an application', () => {
    it('is that of one folder', () => {
        assert.equal(sanitizeName('  My Survey  '), 'My Survey');
        assert.equal(sanitizeName('a/b\\c:d'), 'a b c d');
        assert.equal(sanitizeName('..hidden..'), 'hidden');
        assert.equal(sanitizeName('Survey\t2\n(new)'), 'Survey 2 (new)');
        assert.throws(() => sanitizeName('../..'), AppLibraryError);
        assert.throws(() => sanitizeName(''), AppLibraryError);
        assert.throws(() => sanitizeName(null), AppLibraryError);
    });

    it('stays the same when it is asked for again', () => {
        for( const name of ['a'.repeat(99) + ' b', 'a'.repeat(99) + '.b', 'a'.repeat(98) + '. b', 'é'.repeat(200), '😀'.repeat(120), 'x' + '😀'.repeat(120), 'Enque\u0302te', 'Two  spaces', '. . a . .'] ) {
            const usable = sanitizeName(name);

            assert.equal(sanitizeName(usable), usable, name);
            assert.ok(Array.from(usable).length <= 100 && usable.isWellFormed(), name);
        }

        assert.equal(sanitizeName('Enque\u0302te'), 'Enqu\u00EAte');
    });
});

describe('an installation is all or nothing', ENGINE, () => {
    const DIRECTORY = '/CSPro/csentry/Survey';

    let session, library, database;

    before(async () => {
        database = memoryDatabase();
        ({ session, library } = await openSession({ database }));
    });

    after(async () => {
        await session?.close();
    });

    beforeEach(async () => {
        session.remove(DIRECTORY);
        session.writeFile('/CSPro/web-library.json', '{ "applications": { } }');
        await session.persist();
    });

    const inMemory = () => contentsOf(session, DIRECTORY);
    const stored = () => storedOf(database, DIRECTORY);
    const record = () => JSON.parse(session.readTextFile('/CSPro/web-library.json')).applications.survey ?? null;

    const serverWith = (files, options) => libraryWithServer(session, files, options);
    const install = files => library.installFiles('Survey', filesOf(files));

    const versionOne = { 'Survey.pen': 'program 1', 'Data/Survey.csdb': 'no cases', 'Survey.pff': PFF };

    it('of a new application: a download that fails leaves nothing behind', async () => {
        for( const [answer, message] of [
            [() => new Response('no', { status: 503 }), 'Survey.pff could not be downloaded (503). Nothing was installed.'],
            [() => { throw new TypeError('Failed to fetch'); }, 'Survey.pff could not be downloaded: the server cannot be reached. Nothing was installed.'],
            [() => new Response(new ReadableStream({ pull: stream => stream.error(new TypeError('network error')) })),
             'Survey.pff could not be downloaded: the server cannot be reached. Nothing was installed.']
        ] ) {
            await assert.rejects(serverWith({ ...versionOne, 'Survey.pff': answer }).installFromServer('Survey'), { name: 'AppLibraryError', message, isDone: false, isCanceled: false });

            assert.equal(session.exists(DIRECTORY), false);
            assert.equal(session.hasUnsavedWrites, false);
            assert.equal(library.isInstalled('Survey'), false);
        }
    });

    it('of an update: a download that fails leaves the version that is there, in memory and in the browser', async () => {
        await serverWith(versionOne).installFromServer('Survey');

        const recordBefore = record();

        await assert.rejects(serverWith({ 'Survey.pen': 'program 2', 'New.txt': 'new', 'Survey.pff': () => new Response('no', { status: 503 }) }).installFromServer('Survey'),
                             { message: 'Survey.pff could not be downloaded (503). The version on this device was not changed.' });

        assert.deepEqual(inMemory(), versionOne);
        assert.equal(session.hasUnsavedWrites, false, 'nothing was written');
        assert.deepEqual(stored(), versionOne);
        assert.deepEqual(record(), recordBefore);
    });

    it('while the files are on their way nothing of the new version can be saved', async () => {
        await serverWith(versionOne).installFromServer('Survey');

        const versionTwo = { 'Survey.pen': 'program 2', 'Help/New.txt': 'new', 'Survey.pff': pffOf({ description: 'Survey 2' }) };
        const seen = [];

        const result = await serverWith(versionTwo).installFromServer('Survey', { onProgress: () => seen.push(inMemory()) });

        assert.ok(seen.length >= 3);
        assert.ok(seen.every(files => files['Survey.pen'] === 'program 1' && !( 'Help/New.txt' in files )), JSON.stringify(seen));

        assert.equal(result.isUpdate, true);
        assert.deepEqual(result.written, ['Survey.pen', 'Help/New.txt', 'Survey.pff']);
        assert.deepEqual(result.kept, []);

        assert.deepEqual(inMemory(), { ...versionOne, ...versionTwo });
        assert.deepEqual(stored(), { ...versionOne, ...versionTwo });
        assert.equal(library.list()[0].entryPoints[0].label, 'Survey 2');

        // the files that were replaced are gone
        assert.deepEqual(session.list('/CSPro').filter(name => name.startsWith('.')), []);
    });

    it('a file that is not what the list of the server says is not installed', async () => {
        for( const other of ['another program that is longer', 'x', ''] ) {
            const server = serverWith(versionOne);
            const fetchFile = server._fetch;

            server._fetch = async (url, ...parameters) => url.endsWith('Survey.pen') ? new Response(other) : fetchFile(url, ...parameters);

            await assert.rejects(server.installFromServer('Survey'), { message: 'Survey.pen was changed on the server during the download. Try again. Nothing was installed.' });
            assert.equal(session.exists(DIRECTORY), false);
        }
    });

    it('a file whose path leads out of the folder is not written, and no other one either', async () => {
        for( const path of ['../Other/Data.csdb', 'C:\\CSPro\\settings.db'] ) {
            await assert.rejects(serverWith({ [path]: 'x', ...versionOne }).installFromServer('Survey'), error => {
                assert.ok(error.message.startsWith(`The application has a file with a path that cannot be used: ${path}`), error.message);
                assert.match(error.message, / Nothing was installed\.$/);

                return true;
            });

            assert.deepEqual([DIRECTORY, '/CSPro/csentry/Other'].filter(folder => session.exists(folder)), []);
        }
    });

    it('a program that the engine does not run is not installed, and an update leaves the one that is there', async () => {
        const damaged = makeProgram('program 2');

        damaged.fill(0xFF, 20, 40);

        const refused = [
            [makeProgram('program 2', { version: 8.2 }), /^This application was created using version 8\.2\. /],
            [makeProgram('program 2', { serializer: 9_999_999 }), /^This application was compiled using a newer version of the software /],
            [makeProgram('program 2', { serializer: 760001, version: 7.6 }), / can no longer run applications created using old versions of CSPro \(7\.6\)\.$/],
            [text('program 2'), /^Error reading from the serialization archive/],
            [damaged, /serialization archive/]
        ];

        const refusal = (message, said) => error => {
            assert.equal(error.name, 'AppLibraryError');
            assert.equal(error.message, message);
            assert.match(error.refusal, said);

            return true;
        };

        for( const [program, said] of refused ) {
            await assert.rejects(serverWith({ ...versionOne, 'Survey.pen': program }).installFromServer('Survey'),
                                 refusal('This CSEntry Web does not run Survey.pen. Nothing was installed.', said));

            assert.equal(session.exists(DIRECTORY), false);
        }

        await serverWith(versionOne).installFromServer('Survey');

        const recordBefore = record();

        for( const [program, said] of refused ) {
            await assert.rejects(serverWith({ ...versionOne, 'New.txt': 'new', 'Survey.pen': program }).installFromServer('Survey'),
                                 refusal('This CSEntry Web does not run Survey.pen. The version on this device was not changed.', said));

            assert.deepEqual(inMemory(), versionOne);
            assert.equal(session.hasUnsavedWrites, false, 'nothing was written');
            assert.deepEqual(record(), recordBefore);
        }

        // the PFF on this device names the program when the new files have none that does
        await assert.rejects(install({ 'Other.pff': pffOf({ application: '.\\Other.ent' }), 'survey.pen': refused[0][0] }),
                             refusal('This CSEntry Web does not run survey.pen. The version on this device was not changed.', refused[0][1]));

        assert.deepEqual(inMemory(), versionOne);

        // a program that nothing needs is no obstacle, and nothing of the question is left
        const { unusable } = await serverWith({ ...versionOne, 'Old/Survey.pen': refused[2][0] }).installFromServer('Survey');

        assert.deepEqual(unusable, ['Old/Survey.pen']);
        assert.equal(session.exists(`${DIRECTORY}/Old/Survey.pen`), true);
        assert.deepEqual(session.list('/tmp'), []);
    });

    it('a program that no PFF names has to run too when its deployment names it, or when it takes the place of one that runs', async () => {
        // (a menu can write the PFF of its questionnaire when it needs it)
        const older = makeProgram('too old', { serializer: 760001, version: 7.6 });
        const menu = { 'Survey.pen': 'the menu', 'Survey.pff': PFF };
        const specification = JSON.stringify({ name: 'Survey', files: [{ path: 'Survey.pen' }, { path: 'Survey.pff' }, { path: 'Forms\\household.pen' }] });

        const refusal = consequence => ({ message: `This CSEntry Web does not run Forms/Household.pen. ${consequence}` });

        for( const name of ['package.json', 'package.csds'] ) {
            await assert.rejects(install({ ...menu, [name]: specification, 'Forms/Household.pen': older }), refusal('Nothing was installed.'));
            assert.equal(session.exists(DIRECTORY), false);

            // (the new files can lack the specification, which is on this device)
            await install({ ...menu, [name]: specification });
            await assert.rejects(install({ ...menu, 'Forms/Household.pen': older }), refusal('The version on this device was not changed.'));
            assert.deepEqual(inMemory(), { ...menu, [name]: specification });
            await library.remove('Survey');
        }

        await install({ ...menu, 'Forms/Household.pen': 'the questionnaire' });
        await assert.rejects(install({ ...menu, 'Forms/Household.pen': older }), refusal('The version on this device was not changed.'));
        assert.deepEqual(inMemory(), { ...menu, 'Forms/Household.pen': 'the questionnaire' });

        // one that did not run before is a leftover in every version
        for( const text of ['one', 'another'] )
            assert.deepEqual(( await install({ ...menu, 'Old/Household.pen': makeProgram(text, { serializer: 760001, version: 7.6 }) }) ).unusable, ['Old/Household.pen']);

        assert.deepEqual(( await install(menu) ).unusable, []);
    });

    it('when a file cannot be written, those written before it are taken back', async () => {
        await install({ 'Survey.pff': PFF, 'Survey.pen': 'program 1', 'Notes': 'a file' });

        const before1 = inMemory();
        const recordBefore = record();

        // "Notes" is a folder in the new version
        await assert.rejects(install({ 'survey.PEN': 'program 2', 'More/Files/x.txt': 'x', 'Survey.pff': PFF, 'Notes/y.txt': 'y' }),
                             { message: 'Notes/y.txt could not be written (Notes is a file here, not a folder). The version on this device was not changed.' });

        assert.deepEqual(inMemory(), before1);
        assert.equal(session.exists(`${DIRECTORY}/More`), false);
        assert.deepEqual(record(), recordBefore);

        // and the other way round: a folder with data is never replaced by a file
        session.writeFile(`${DIRECTORY}/Data/Survey.csdb`, text('3 cases'));

        await assert.rejects(install({ 'Survey.pff': PFF, 'Data': 'a file' }),
                             { message: 'Data could not be written (there is a folder of this name). The version on this device was not changed.' });

        assert.equal(session.readTextFile(`${DIRECTORY}/Data/Survey.csdb`), '3 cases');

        await session.persist();

        assert.deepEqual(stored(), { ...before1, 'Data/Survey.csdb': '3 cases' });

        // a new application that cannot be written leaves nothing
        await assert.rejects(library.installFiles('Broken', filesOf({ 'Broken.pff': PFF, 'a': 'file', 'a/b': 'b' })),
                             { message: 'a/b could not be written (a is a file here, not a folder). Nothing was installed.' });

        assert.equal(session.exists('/CSPro/csentry/Broken'), false);
    });

    it('whatever step of the writing fails, the application is as it was', async () => {
        const versionTwo = { 'survey.PEN': 'program 2', 'Survey.pff': pffOf({ description: 'Survey 2' }), 'Lookups/Areas.txt': 'areas 2', 'New/Folder/x.txt': 'x', 'y.txt': 'y' };
        const { FS } = session;
        const steps = ['mkdir', 'rename', 'writeFile'];

        for( const before1 of [{ }, { ...versionOne, 'Lookups/Areas.txt': 'areas 1' }] ) {
            const isUpdate = Object.keys(before1).length > 0;
            let failures = 0;

            for( let failing = 1; ; ++failing ) {
                session.remove(DIRECTORY);

                if( isUpdate )
                    await install(before1);

                await session.persist();

                const recordBefore = record();
                const originals = steps.map(name => FS[name]);
                let count = 0;

                steps.forEach((name, index) => FS[name] = (...parameters) => {
                    // (the files of the engine that the installation has nothing to do with)
                    if( parameters.some(parameter => /^\/CSPro\/(csentry|\.web-library-replaced)/.test(parameter)) && ++count === failing )
                        throw new Error(`step ${failing}`);

                    return originals[index].apply(FS, parameters);
                });

                let error = null;

                try {
                    await install(versionTwo);
                }

                catch( caught ) {
                    error = caught;
                }

                finally {
                    steps.forEach((name, index) => FS[name] = originals[index]);
                }

                if( error === null )
                    break;

                ++failures;
                assert.match(error.message, new RegExp(`step ${failing}.* ${isUpdate ? 'The version on this device was not changed' : 'Nothing was installed'}\\.$`));
                assert.deepEqual(inMemory(), before1, `after step ${failing}`);
                assert.equal(session.exists(DIRECTORY), isUpdate);
                assert.deepEqual(session.list('/CSPro').filter(name => name.startsWith('.')), []);
                assert.deepEqual(record(), recordBefore);
            }

            // (as many as there are files at least, and then it worked)
            assert.ok(failures >= 5, `${failures} steps`);
            assert.equal(inMemory()['Lookups/Areas.txt'], 'areas 2');
        }
    });

    it('when there is no memory for a file, those written before it are taken back', async () => {
        await install({ 'Survey.pff': PFF, 'Survey.pen': 'program 1' });

        const before1 = inMemory();
        const { FS } = session;
        const { writeFile } = FS;

        // (the file is there when its contents do not fit)
        FS.writeFile = (target, contents) => {
            if( target.endsWith('large.dat2') ) {
                writeFile.call(FS, target, new Uint8Array(0));
                throw new RangeError('Array buffer allocation failed');
            }

            return writeFile.call(FS, target, contents);
        };

        try {
            await assert.rejects(install({ 'Survey.pff': pffOf({ description: 'new' }), 'large.dat2': 'large' }),
                                 { message: 'large.dat2 could not be written (Array buffer allocation failed). The version on this device was not changed.' });
        }

        finally {
            FS.writeFile = writeFile;
        }

        assert.deepEqual(inMemory(), before1);
    });

    it('a folder that has only data is not an application, and its data is kept', async () => {
        // (what an installation left behind that was interrupted, before installations were all or nothing)
        session.writeFile(`${DIRECTORY}/Data/Survey.csdb`, text('3 cases'));
        session.writeFile(`${DIRECTORY}/Lookups.txt`, text('old'));

        assert.equal(library.isInstalled('Survey'), false);

        const files = {
            'package.json': JSON.stringify({ files: [{ path: 'Lookups.txt', onlyOnFirstInstall: true }] }),
            'Survey.pff': PFF, 'Survey.pen': 'program 1', 'Lookups.txt': 'new', 'Data/Survey.csdb': 'no cases'
        };

        // the browser refuses: the data that was there stays
        database.failure = quotaExceeded();

        await assert.rejects(install(files), {
            isDone: true,
            message: 'Survey was installed, but the browser did not store the new files (its storage is full). ' +
                     'If this page is closed or loaded again before the browser stores files again, they are gone.'
        });

        assert.equal(inMemory()['Data/Survey.csdb'], '3 cases');

        database.failure = null;
        session.remove(`${DIRECTORY}/Survey.pff`);

        const result = await install({ ...files, 'Data/Survey.csdb': 'other cases' });

        assert.equal(result.isUpdate, false);
        assert.deepEqual(result.kept, ['Data/Survey.csdb']);
        assert.equal(inMemory()['Data/Survey.csdb'], '3 cases');
        assert.equal(inMemory()['Lookups.txt'], 'new', 'this is the first installation');
        assert.equal(library.isInstalled('survey'), true);
    });

    it('a removal that the browser does not store is a removal all the same, and the message says what it means', async () => {
        await install({ 'Survey.pff': PFF, 'Data/Survey.csdb': '3 cases' });

        database.failure = quotaExceeded();

        await assert.rejects(library.remove('Survey'), {
            isDone: true,
            message: 'Survey was removed, but the browser did not store that (its storage is full). ' +
                     'If this page is closed or loaded again before the browser stores files again, the application comes back with its data.'
        });

        assert.equal(session.exists(DIRECTORY), false);
        assert.equal(library.isInstalled('Survey'), false);
        assert.equal(record(), null);
        assert.deepEqual(Object.keys(stored()).sort(), ['Data/Survey.csdb', 'Survey.pff']);

        database.failure = null;
        await session.persist();

        assert.deepEqual(stored(), { });
    });

    it('says why the browser did not store an application', async () => {
        const failures = [
            [Object.assign(new Error('The browser does not answer.'), { name: 'TimeoutError' }), 'it does not answer'],
            [new FilesTakenOverError(), 'another tab or window works with the files now'],
            [Object.assign(new Error('Failed to write blobs (IOError)'), { name: 'DataError' }), 'Failed to write blobs (IOError)']
        ];

        const { persist } = session;

        try {
            for( const [error, reason] of failures ) {
                session.persist = () => Promise.reject(error);

                await assert.rejects(install({ 'Survey.pff': PFF }), { isDone: false, message: `Survey was not installed: the browser did not store its files (${reason}).` });

                assert.equal(session.exists(DIRECTORY), false);
            }
        }

        finally {
            session.persist = persist;
        }
    });

    describe('its download', () => {
        /** A file that arrives in parts; the last one waits for a promise. */
        const inParts = (parts, last = null) => () => new Response(new ReadableStream({
            async start(stream) {
                for( const [index, part] of parts.entries() ) {
                    if( index === parts.length - 1 )
                        await last;

                    stream.enqueue(text(part));
                    await new Promise(resolve => setTimeout(resolve, 5));
                }

                stream.close();
            }
        }));

        it('says how much has arrived, also of a file that is not complete', async () => {
            const steps = [];
            const result = await serverWith({ 'Survey.pff': PFF, 'map.txt': inParts(['12345', '67', '890']), 'empty.txt': '' }).installFromServer('Survey', { onProgress: step => steps.push(step) });

            assert.deepEqual(result.written, ['Survey.pff', 'map.txt', 'empty.txt']);
            assert.equal(inMemory()['map.txt'], '1234567890');
            assert.equal(inMemory()['empty.txt'], '');

            assert.deepEqual(steps.filter(step => step.path === 'map.txt'), [5, 7, 10, 10].map((bytes, index) => ({ done: ( index === 3 ) ? 2 : 1, total: 3, path: 'map.txt', bytes: PFF.length + bytes })));
            assert.deepEqual(steps.at(-1), { done: 3, total: 3, path: 'empty.txt', bytes: PFF.length + 10 });
        });

        it('can be canceled, and nothing has changed then', async () => {
            await serverWith(versionOne).installFromServer('Survey');

            for( const when of ['before', 'while a file is on its way', 'between two files'] ) {
                const controller = new AbortController();
                const server = serverWith({ 'Survey.pff': pffOf({ description: 'Survey 2' }), 'map.txt': inParts(['12345', '67890'], new Promise(() => { })), 'Survey.pen': 'program 2' });

                if( when === 'before' )
                    controller.abort();

                await assert.rejects(server.installFromServer('Survey', {
                    signal: controller.signal,
                    onProgress: ({ path: file, done }) => {
                        if( when === 'while a file is on its way' ? file === 'map.txt' : done === 1 )
                            controller.abort();
                    }
                }), error => {
                    assert.equal(error.name, 'AppLibraryError');
                    assert.equal(error.isCanceled, true);

                    // (the page says nothing about it: whoever canceled knows)
                    assert.match(error.message, /^The installation was canceled\./);

                    return true;
                }, when);

                assert.deepEqual(inMemory(), versionOne);
                assert.equal(session.hasUnsavedWrites, false);
                assert.ok(!server.asked.includes('Survey.pen'));
            }

            // (also when its files are read from this computer, and when all of them are there but not written yet)
            for( const last of [1, 2] ) {
                const controller = new AbortController();
                let steps = 0;

                await assert.rejects(library.installFiles('Survey', filesOf({ 'Survey.pff': PFF, 'New.txt': 'new' }), {
                    signal: controller.signal,
                    onProgress: ({ done }) => {
                        ++steps;

                        if( done === last )
                            controller.abort();
                    }
                }), { isCanceled: true });

                assert.equal(steps, last, 'no other file is read');
                assert.deepEqual(inMemory(), versionOne);
            }
        });

        it('is given up when nothing arrives any more, and not while something does', async () => {
            const never = new Promise(() => { });

            await assert.rejects(serverWith({ 'Survey.pff': PFF, 'map.txt': inParts(['12345', '67890'], never) }, { silenceLimit: 60 }).installFromServer('Survey'),
                                 { isCanceled: false, message: 'map.txt could not be downloaded: the server does not answer any more. Nothing was installed.' });

            await assert.rejects(serverWith({ 'Survey.pff': () => never }, { silenceLimit: 60 }).installFromServer('Survey'),
                                 { message: 'Survey.pff could not be downloaded: the server does not answer any more. Nothing was installed.' });

            assert.equal(session.exists(DIRECTORY), false);

            // a slow one that takes longer than the limit altogether
            const parts = Array.from({ length: 40 }, (_, index) => `${index} `);
            const started = Date.now();

            await serverWith({ 'Survey.pff': PFF, 'map.txt': inParts(parts) }, { silenceLimit: 150 }).installFromServer('Survey');

            assert.ok(Date.now() - started > 150);
            assert.equal(inMemory()['map.txt'], parts.join(''));
        });

        it('says so when another page answers for the server, or an answer that is not one', async () => {
            const withAnswer = answer => new AppLibrary(session, { serverUrl: 'http://server.test', fetch: async () => answer() });
            const SIGN_IN = 'Something else than the server of CSEntry Web answered. A network that asks its users to sign in does that: open another page and sign in.';

            for( const answer of [() => new Response('<!DOCTYPE html><title>Hotel</title>', { headers: { 'Content-Type': 'text/html' } }), () => Response.json({ }), () => Response.json(null), () => new Response('')] ) {
                await assert.rejects(withAnswer(answer).listServer(), { name: 'AppLibraryError', message: SIGN_IN });
                await assert.rejects(withAnswer(answer).installFromServer('Survey'), { message: SIGN_IN });
            }

            await assert.rejects(withAnswer(() => Response.json({ error: 'There is no application named Survey.' }, { status: 404 })).installFromServer('Survey'), { message: 'There is no application named Survey.' });
            await assert.rejects(withAnswer(() => new Response('<h1>Bad gateway</h1>', { status: 502 })).listServer(), { message: 'The server answered 502.' });
            await assert.rejects(withAnswer(() => { throw new TypeError('Failed to fetch'); }).listServer(), { message: 'The server cannot be reached.' });
        });
    });
});

describe('which files are an application', ENGINE, () => {
    let session, library;

    before(async () => {
        ({ session, library } = await openSession());
    });

    beforeEach(() => {
        session.list('/CSPro/csentry').forEach(name => session.remove(`/CSPro/csentry/${name}`));
    });

    after(async () => {
        await session?.close();
    });

    it('those that have a PFF', async () => {
        await assert.rejects(library.installFiles('Photos', filesOf({ 'a.jpg': 'x' })), /no \.pff file/);
        await assert.rejects(library.installFiles(null, filesOf({ 'Survey.pff': PFF })), /needs a name/);
        await assert.rejects(library.installFiles('Nothing', []), /no files/);
        await assert.rejects(library.installFiles('Outside', [{ path: '../a.pff', data: text(PFF) }]), /no files/);
        assert.deepEqual(library.list(), []);
    });

    it('a PFF that starts CSEntry, and not only other tools of CSPro', async () => {
        const batch = pffOf({ application: '.\\Edit.bch', appType: 'Batch' });

        for( const [files, message] of [
            [{ 'Edit.pff': batch }, 'Edit.pff starts a batch edit'],
            [{ 'Edit.pff': batch, 'Tables/Tables.pff': pffOf({ application: '.\\Tables.xtb' }), 'Send.pff': pffOf({ application: '', appType: 'Sync' }) },
             'Edit.pff starts a batch edit, Tables/Tables.pff starts a tabulation, Send.pff starts a synchronization'],
            [{ 'Odd.pff': pffOf({ application: '', appType: 'Something' }) }, 'Odd.pff starts something unknown']
        ] ) {
            await assert.rejects(library.installFiles('Tools', filesOf(files)), { message: `This is not an application for CSEntry: ${message}. Nothing was installed.` });
            assert.equal(session.exists('/CSPro/csentry/Tools'), false);
        }

        await library.installFiles('Both', filesOf({ 'Edit.pff': batch, 'Survey.pff': PFF }));

        // an update of it has to have one too, when it takes the one that was there
        await assert.rejects(library.installFiles('Both', filesOf({ 'Survey.pff': batch })),
                             { message: 'This is not an application for CSEntry: Survey.pff starts a batch edit, Edit.pff starts a batch edit. The version on this device was not changed.' });
        assert.deepEqual(library.list().map(application => [application.name, ...application.entryPoints.map(entryPoint => entryPoint.relativePath)]), [['Both', 'Survey.pff']]);
    });

    it('wherever their PFF is, and the start screen shows those that the designer did not hide', async () => {
        const listed = async files => {
            await library.installFiles('Survey', filesOf(files));

            const [{ entryPoints, otherPffs }] = library.list();

            await library.remove('Survey');

            return { entryPoints: entryPoints.map(pff => pff.label), otherPffs: otherPffs.map(pff => pff.label) };
        };

        const hidden = pffOf({ description: 'Hidden', more: ['[DataEntryInit]', 'ShowInApplicationListing=Hidden'] });
        const never = pffOf({ description: '', more: ['ShowInApplicationListing=Never'] });

        // (in the order of what the operator reads)
        assert.deepEqual(await listed({ 'Menu.pff': pffOf({ description: 'Menu' }), 'Parts/2/3/4/5/6/7/8/Survey.pff': PFF }), { entryPoints: ['A Survey', 'Menu'], otherPffs: [] });
        assert.deepEqual(await listed({ 'Survey.pff': PFF, 'Hidden.pff': hidden, 'Household.pff': never }), { entryPoints: ['A Survey'], otherPffs: ['Hidden', 'Household'] });

        // (an application that has nothing to start could not be used)
        assert.deepEqual(await listed({ 'Hidden.pff': hidden, 'Household.pff': never }), { entryPoints: ['Hidden'], otherPffs: ['Household'] });
        assert.deepEqual(await listed({ 'Household.pff': never }), { entryPoints: ['Household'], otherPffs: [] });
    });

    it('without the folders around them, which give the application its name', async () => {
        const inside = { 'Survey.pff': PFF, 'Data/Areas.txt': 'areas' };
        const specification = JSON.stringify({ name: 'Popstan Census', files: [{ path: 'Survey.pff' }] });

        for( const [files, name, paths] of [
            [filesOf(inside, 'My Survey/'), 'My Survey', ['Data/Areas.txt', 'Survey.pff']],

            // ("Extract all" of Windows makes a folder with the name of the archive around the folder that is in it)
            [filesOf(inside, 'My Survey/My Survey/'), 'My Survey', ['Data/Areas.txt', 'Survey.pff']],
            [filesOf(inside, 'My Survey (1)/My Survey/'), 'My Survey', ['Data/Areas.txt', 'Survey.pff']],
            [filesOf({ ...inside, 'package.json': specification }, 'Downloads/Census/'), 'Census', ['Data/Areas.txt', 'Survey.pff', 'package.json']],

            // (this one is a part of the application, also when a file like that of a deployment is further down)
            [filesOf(inside, 'My Survey/Menu/'), 'My Survey', ['Menu/Data/Areas.txt', 'Menu/Survey.pff']],
            [filesOf({ ...inside, 'Pages/package.json': specification }, 'My Survey/Menu/'), 'My Survey', ['Menu/Data/Areas.txt', 'Menu/Pages/package.json', 'Menu/Survey.pff']],

            // without a folder: what the deployment calls it
            [filesOf({ ...inside, 'package.json': specification }), 'Popstan Census', ['Data/Areas.txt', 'Survey.pff', 'package.json']],
            [filesOf({ ...inside, 'Package.csds': specification }), 'Popstan Census', ['Data/Areas.txt', 'Package.csds', 'Survey.pff']],

            // (with both of its names, the newer one counts; but one of them can be the file of somebody's JavaScript)
            [filesOf({ ...inside, 'package.csds': specification.replace('Popstan', 'Old'), 'package.json': specification }), 'Popstan Census',
             ['Data/Areas.txt', 'Survey.pff', 'package.csds', 'package.json']],
            [filesOf({ ...inside, 'package.csds': specification, 'package.json': '{ "name": "a script" }' }), 'Popstan Census', ['Data/Areas.txt', 'Survey.pff', 'package.csds', 'package.json']]
        ] ) {
            const result = await library.installFiles(null, files);

            assert.equal(result.name, name);
            assert.deepEqual(Object.keys(contentsOf(session, `/CSPro/csentry/${name}`)).sort(), paths);

            await library.remove(name);
        }
    });

    it('are the same application when they are a copy that the browser or Windows has numbered', async () => {
        const nameOf = async files => ( await library.installFiles(null, files, { otherName: 'Popstan Census (1)' }) ).name;

        // (nobody knows an application of this name without the number)
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF }, 'Survey (2)/')), 'Survey (2)');
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF }, 'Survey/')), 'Survey');
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF }, 'survey (3)/')), 'survey');
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF, 'package.json': JSON.stringify({ name: 'Census', files: [{ path: 'Survey.pff' }] }) }, 'Census (1)/')), 'Census');

        // an archive without a folder has the name that its file has
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF })), 'Popstan Census (1)');
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF, 'package.json': JSON.stringify({ name: 'Popstan Census', files: [{ path: 'Survey.pff' }] }) })), 'Popstan Census');
        assert.equal(await nameOf(filesOf({ 'Survey.pff': PFF })), 'Popstan Census');

        // (what the deployment calls it goes before what somebody has called the archive; its specification is beside the .pff files)
        for( const [place, expected] of [['package.json', 'Census'], ['Pages/package.json', 'last version']] ) {
            const files = filesOf({ 'Survey.pff': PFF, [place]: JSON.stringify({ name: 'Census', files: [{ path: 'Survey.pff' }] }) });

            assert.equal(( await library.installFiles(null, files, { otherName: 'last version' }) ).name, expected);
        }

        assert.deepEqual(library.list().map(application => application.name), ['Census', 'last version', 'Popstan Census', 'Popstan Census (1)', 'Survey', 'Survey (2)']);
    });

    it('but for those whose paths lead out of the folder, which the result names', async () => {
        const result = await library.installFiles('Survey', [...filesOf({ 'Survey.pff': PFF, '../escape.txt': 'never written', 'C:\\Windows\\system.ini': 'x' }), { path: null, data: text('x') }]);

        assert.deepEqual(result.written, ['Survey.pff']);
        assert.deepEqual(result.omitted, ['../escape.txt', 'C:\\Windows\\system.ini', 'null']);
        assert.equal(session.exists('/CSPro/csentry/escape.txt'), false);
    });

    it('and says which compiled programs are not there: the folder of an application in CSPro Designer has none', async () => {
        const sources = {
            'Survey.pff': pffOf({ application: '.\\Survey.ent' }), 'Again.pff': pffOf({ application: '.\\survey.ent' }), 'Menu.pff': pffOf({ application: '.\\Menu.ent' }),
            'Report.pff': '[Run Information]\r\nVersion=CSPro 8.0\r\nAppType=View\r\n[Files]\r\nApplication=.\\report.html\r\n', 'Survey.ent': 'source', 'Menu.ent': 'source',

            // (what is wrong with this one is said when it is opened)
            'Nameless.pff': '[Run Information]\r\nVersion=CSPro 8.0\r\nAppType=Entry\r\n'
        };

        const { isUpdate, missing } = await library.installFiles('Survey', filesOf(sources));

        assert.equal(isUpdate, false);
        assert.deepEqual(missing.map(name => name.toLowerCase()).sort(), ['menu.pen', 'survey.pen']);

        // one of them comes later
        assert.deepEqual(( await library.installFiles('Survey', filesOf({ ...sources, 'Survey.pen': 'compiled' })) ).missing, ['Menu.pen']);
        assert.deepEqual(( await library.installFiles('Survey', filesOf({ ...sources, 'Survey.pen': 'compiled', 'Menu.pen': 'compiled' })) ).missing, []);
    });

    it('and says which files of its deployment are neither among them nor on this device', async () => {
        const named = ['Survey.pen', 'Survey.pff', 'Menu\\Menu.pen', 'Data\\Areas.csdb', 'Help\\Manual.html'];
        const files = { 'Survey.pff': PFF, 'package.json': JSON.stringify({ name: 'Survey', files: named.map(file => ({ path: file })) }) };

        const install = async others => {
            const { missing, absent } = await library.installFiles('Survey', filesOf({ ...files, ...others }));

            return { missing, absent };
        };

        // (the program that a PFF starts is named once)
        assert.deepEqual(await install({ }), { missing: ['Survey.pen'], absent: ['Menu/Menu.pen', 'Data/Areas.csdb', 'Help/Manual.html'] });
        assert.deepEqual(await install({ 'Survey.pen': 'program', 'MENU/menu.pen': 'menu', 'Data/Areas.csdb': 'areas' }), { missing: [], absent: ['Help/Manual.html'] });

        // what is on this device stays there, with the specification, when the new files lack it
        assert.deepEqual(await library.installFiles('Survey', filesOf({ 'Survey.pff': PFF })).then(({ absent }) => absent), ['Help/Manual.html']);
        assert.deepEqual(await install({ 'Help/Manual.html': 'help' }), { missing: [], absent: [] });

        // (a package.json of JavaScript names nothing)
        await library.remove('Survey');
        assert.deepEqual(await install({ 'Survey.pen': 'program', 'package.json': '{ "name": "a script", "files": ["dist"] }' }), { missing: [], absent: [] });
    });

    it('with the names that the PFF has for them: accents that a Mac wrote in two pieces', async () => {
        await library.installFiles(null, filesOf({ 'Enque\u0302te.pff': pffOf({ application: '.\\Enqu\u00EAte.pen' }), 'Enque\u0302te.pen': 'program', 'Re\u0301gions/a.txt': 'a' }, 'E\u0301tude/'));

        assert.deepEqual(library.list().map(application => application.name), ['\u00C9tude']);
        assert.deepEqual(Object.keys(contentsOf(session, '/CSPro/csentry/\u00C9tude')).sort(), ['Enqu\u00EAte.pen', 'Enqu\u00EAte.pff', 'R\u00E9gions/a.txt']);
    });

    it('in the form in which a browser has them; one that cannot be read is named', async () => {
        const result = await library.installFiles('Survey', [
            { path: 'Survey.pff', data: new Blob([PFF]) }, { path: 'a.txt', data: text('a').buffer }, { path: 'b.txt', data: text('xb').subarray(1) }
        ]);

        assert.deepEqual(result.written, ['Survey.pff', 'a.txt', 'b.txt']);
        assert.deepEqual(contentsOf(session, '/CSPro/csentry/Survey'), { 'Survey.pff': PFF, 'a.txt': 'a', 'b.txt': 'b' });

        // (another program has it open, or the stick was pulled out)
        const unreadable = { arrayBuffer: () => Promise.reject(new DOMException('The requested file could not be read.', 'NotReadableError')) };

        await assert.rejects(library.installFiles('Survey', [...filesOf({ 'Survey.pff': PFF, 'a.txt': 'new' }), { path: 'b.txt', data: unreadable }]),
                             { message: 'b.txt could not be read: The requested file could not be read. The version on this device was not changed.' });
        assert.equal(contentsOf(session, '/CSPro/csentry/Survey')['a.txt'], 'a');
    });
});

describe('the data of an application', ENGINE, () => {
    const DIRECTORY = '/CSPro/csentry/Survey';
    let session, library, database;

    beforeEach(async () => {
        database = memoryDatabase();
        ({ session, library } = await openSession({ database }));
    });

    afterEach(async () => {
        await session?.close();
    });

    const dataFiles = name => library.dataFiles(name).map(file => ( file.usedBy.length > 0 ) ? [file.relativePath, file.size, file.usedBy] : [file.relativePath, file.size]);
    const write = (file, contents) => session.writeFile(file.startsWith('/') ? file : `${DIRECTORY}/${file}`, text(contents));

    it('is what the operator has collected, and what the application has written', async () => {
        await library.installFiles('Survey', filesOf({
            'Survey.pff': pffOf({ data: ['.\\Data\\cases', '.\\More.json'] }), 'Survey.pen': 'program', 'Survey.csidx': 'index', 'Lookup.csdb': 'lookup', 'Notes.txt': 'notes', 'Photo.jpg': 'photo'
        }));

        // (a data file can hold cases, whoever wrote it; the text and the picture came with the application)
        assert.deepEqual(dataFiles('Survey'), [['Lookup.csdb', 6]]);

        write('Data/cases', 'cases without an extension');
        write('More.json', '[1]');
        write('Lookup.csdb.csnot', 'a note');
        write('Data/cases.csidx', 'an index');
        write('Survey.lst', 'a listing');
        write('Photo.jpg', 'another photo');
        write('trail.txt', 'what the logic wrote');

        assert.deepEqual(dataFiles('Survey').sort(), [['Data/cases', 26], ['Lookup.csdb', 6], ['Lookup.csdb.csnot', 6], ['More.json', 3], ['Photo.jpg', 13], ['trail.txt', 20]]);
        assert.deepEqual(dataFiles('survey'), dataFiles('Survey'), 'whatever the capitals of its name');
        assert.deepEqual(dataFiles('Another'), []);
    });

    it('of which nobody knows how it was installed: at least what is data by its name', async () => {
        // (an earlier CSEntry Web installed it)
        write('Survey.pff', pffOf({ data: ['.\\cases'] }));
        const data = ['cases', 'a.csdb', 'b.csdbe', 'c.dat', 'd.csdb.csnot', 'e.sts', 'f.CSLOG'];

        [...data, 'Notes.txt', 'Survey.pen'].forEach(file => write(file, '1'));

        assert.deepEqual(dataFiles('Survey').sort(), data.map(file => [file, 1]).sort());
    });

    it('can be beside its folder, and removing the application removes it with what belongs to it', async () => {
        // (it also names the folder, which is a mistake and no reason to take what others have in there)
        await library.installFiles('Survey', filesOf({ 'Survey.pff': pffOf({ data: ['..\\Data\\Survey.csdb', '..\\Data'], more: ['Paradata=..\\Data\\Survey.cslog'] }), 'Survey.pen': 'program' }));

        assert.deepEqual(dataFiles('Survey'), []);

        // (what the engine makes again is not worth a word)
        const data = { 'Survey.csdb': '3 cases', 'Survey.csdb.csnot': 'notes', 'Survey.csdb.sts': 'statuses', 'Survey.csdb-journal': 'journal', 'Survey.csdb-wal': 'the last changes' };
        const others = { 'Survey.csdb.csidx': 'index', 'Survey.csdb-shm': 'where the last changes are', 'Other.csdb': 'somebody else\'s' };

        Object.entries({ ...data, ...others }).forEach(([file, contents]) => write(`/CSPro/csentry/Data/${file}`, contents));
        assert.deepEqual(dataFiles('Survey'), Object.entries(data).map(([file, contents]) => [`../Data/${file}`, contents.length]));

        await library.remove('Survey');

        assert.equal(session.exists(DIRECTORY), false);
        assert.deepEqual(contentsOf(session, '/CSPro/csentry/Data'), { 'Other.csdb': 'somebody else\'s' });
        assert.deepEqual(storedOf(database, '/CSPro/csentry'), { 'Data/Other.csdb': 'somebody else\'s' });
    });

    it('stays as long as another application works with it', async () => {
        // (Windows takes capitals and small letters for the same, and so do people who write a .pff)
        await library.installFiles('Survey', filesOf({ 'Survey.pff': pffOf({ data: ['..\\..\\CSENTRY\\Data\\*.csdb', '..\\Data\\Round (?).dat', '..\\REPORT\\Results.csdb'] }) }));
        await library.installFiles('Report', filesOf({ 'Report.pff': pffOf({ data: ['..\\DATA\\survey.CSDB'] }) }));
        await library.installFiles('Third', filesOf({ 'Third.pff': PFF }));

        // (what is in the same folder, and is not named, belongs to somebody else)
        const others = { 'Extra.csdb.txt': 'a text', 'Round (10).dat': 'the tenth round' };

        Object.entries({ ...others, 'Survey.csdb': '3 cases', 'Extra.csdb': '1 case', 'Round (1).dat': 'the first round' })
              .forEach(([file, contents]) => write(`/CSPro/csentry/Data/${file}`, contents));
        write('/CSPro/csentry/Report/Results.csdb', 'results');

        assert.deepEqual(dataFiles('Survey').sort(),
                         [['../Data/Extra.csdb', 6], ['../Data/Round (1).dat', 15], ['../Data/Survey.csdb', 7, ['Report']], ['../REPORT/Results.csdb', 7, ['Report']]]);
        assert.deepEqual(dataFiles('Report').sort(), [['../DATA/survey.CSDB', 7, ['Survey']], ['Results.csdb', 7, ['Survey']]]);

        await library.remove('Survey');

        assert.deepEqual(contentsOf(session, '/CSPro/csentry/Data'), { ...others, 'Survey.csdb': '3 cases' });
        assert.equal(session.readTextFile('/CSPro/csentry/Report/Results.csdb'), 'results');

        // now nobody else does
        assert.deepEqual(dataFiles('Report').sort(), [['../DATA/survey.CSDB', 7], ['Results.csdb', 7]]);
        await library.remove('Report');
        assert.deepEqual(contentsOf(session, '/CSPro/csentry/Data'), others);
        assert.deepEqual(library.list().map(application => application.name), ['Third']);
    });

    it('stays where it is when that is the folder of the application that is removed, and another one works with it', async () => {
        await library.installFiles('Survey', filesOf({ 'Survey.pff': pffOf({ data: ['..\\REPORT\\Data\\results.csdb'] }) }));
        await library.installFiles('Report', filesOf({ 'Report.pff': PFF, 'Help/manual.txt': 'help', 'Data/Areas.csdb': 'areas', 'Data/2026/more.csdb': 'more' }));

        const shared = { 'Data/Results.csdb': 'results', 'Data/Results.csdb.csidx': 'an index', 'Data/Results.csdb.csnot': 'a note' };

        Object.entries(shared).forEach(([file, contents]) => write(`/CSPro/csentry/Report/${file}`, contents));

        assert.deepEqual(dataFiles('Report').sort(), [['Data/2026/more.csdb', 4], ['Data/Areas.csdb', 5], ['Data/Results.csdb', 7, ['Survey']], ['Data/Results.csdb.csnot', 6, ['Survey']]]);

        await library.remove('Report');

        assert.deepEqual(contentsOf(session, '/CSPro/csentry/Report'), shared);
        assert.deepEqual(storedOf(database, '/CSPro/csentry/Report'), shared);
        assert.deepEqual(session.list('/CSPro/csentry/Report/Data').sort(), ['Results.csdb', 'Results.csdb.csidx', 'Results.csdb.csnot'], 'the folder in it that has none of this is gone');
        assert.deepEqual(library.list().map(application => application.name), ['Survey']);

        // it goes with the last application that works with it
        await library.remove('Survey');
        assert.deepEqual(storedOf(database, '/CSPro/csentry'), { });
    });

    it('is removed too when the browser could not deliver it, unless another application works with it', async () => {
        await library.installFiles('Survey', filesOf({ 'Survey.pff': PFF, 'Survey.csdb': 'cases', 'Shared.csdb': 'cases of both' }));
        await library.installFiles('Other', filesOf({ 'Other.pff': pffOf({ data: ['..\\Survey\\Shared.csdb'] }), 'Other.csdb': 'cases' }));
        await session.close();

        const others = ['/CSPro/csentry/Other/Other.csdb', `${DIRECTORY}/Shared.csdb`];

        for( const file of [`${DIRECTORY}/Survey.csdb`, ...others] )
            database.undeliverable.set(file, new Error('the browser did not deliver it'));

        ({ session, library } = await openSession({ database }));

        assert.equal(session.unreadableFiles.length, 3);

        // the operator is told which of them go and which ones stay
        const questions = [];
        const options = {
            run: work => work(), getLibrary: () => library,
            dialogs: { message: async (title, text) => { questions.push(text); return 1; } }
        };

        await LibraryView.prototype._remove.call({ options }, library.list().find(({ name }) => name === 'Survey'));

        assert.deepEqual(questions.map(question => question.split('\n\n')), [[
            'Remove Survey from this device?',
            'This data stays, because other applications work with it: Shared.csdb (also of Other).',
            'Files of it that the browser has stored but could not read will be removed too (Survey.csdb).'
        ]]);

        await library.remove('Survey');
        assert.deepEqual(session.unreadableFiles.map(file => file.path).sort(), others);
        assert.deepEqual([...database.entries.keys()].filter(file => file.startsWith(`${DIRECTORY}/`)), [`${DIRECTORY}/Shared.csdb`]);
        assert.ok(database.entries.has(others[0]), 'what belongs to another application is left as it is');
    });
});

describe('the applications of the device', ENGINE, () => {
    let session, library, server, serverUrl;

    before(async () => {
        ({ session, library } = await openSession());

        server = await new Promise(resolve => {
            const listening = createApp({ webDirectory: path.join(repositoryDirectory, 'web'), applicationsDirectory: samplesDirectory })
                .listen(0, '127.0.0.1', () => resolve(listening));
        });

        serverUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        await session?.close();
        await new Promise(resolve => server?.close(resolve));
    });

    it('starts empty', () => {
        assert.deepEqual(library.list(), []);
    });

    it('installs a folder, named after the folder that contains everything', async () => {
        const result = await library.installFiles(null, filesOf({
            'Survey.pff': PFF, 'Survey.pen': 'program 1', 'Helper/Helper.pff': pffOf({ more: ['ShowInApplicationListing=Never'] }), 'Data/Survey.csdb': 'no cases'
        }, 'My Survey/'));

        assert.equal(result.name, 'My Survey');
        assert.equal(result.isUpdate, false);
        assert.deepEqual(result.written.sort(), ['Data/Survey.csdb', 'Helper/Helper.pff', 'Survey.pen', 'Survey.pff']);
        assert.deepEqual(result.omitted, []);

        const [application] = library.list();

        assert.equal(application.name, 'My Survey');
        assert.equal(application.source, 'folder');
        assert.deepEqual(application.entryPoints.map(entryPoint => [entryPoint.path, entryPoint.label]),
                         [['/CSPro/csentry/My Survey/Survey.pff', 'A Survey']]);
        assert.deepEqual(application.otherPffs.map(pff => pff.relativePath), ['Helper/Helper.pff']);
    });

    it('finds files whatever the case of their names, as CSPro applications expect', () => {
        assert.deepEqual(session.readFile('/CSPro/csentry/my survey/SURVEY.PEN'), makeProgram('program 1'));
    });

    it('installs an archive', async () => {
        const archive = writeZip([
            { path: 'Zipped Survey/' },
            { path: 'Zipped Survey/Survey.pff', data: text(PFF) },
            { path: 'Zipped Survey/Survey.pen', data: makeProgram('program') },
            { path: '__MACOSX/Zipped Survey/._Survey.pff', data: text('finder') },
            { path: '__MACOSX\\Zipped Survey\\._Survey.pen', data: text('finder') },
            { path: 'Zipped Survey/.DS_Store', data: text('finder') }
        ]);

        const result = await library.installZip(new Blob([archive]), { name: 'ignored because the archive has a folder' });

        assert.equal(result.name, 'Zipped Survey');
        assert.deepEqual(result.written.sort(), ['Survey.pen', 'Survey.pff']);
        assert.equal(library.list().find(application => application.name === 'Zipped Survey').source, 'zip');
        assert.equal(library.list().find(application => application.name === 'My Survey').source, 'folder', 'what is known of another application stays');

        // an archive of loose files gets the name that the caller gives (the name of the archive)
        const loose = await library.installZip(writeZip([{ path: 'Survey.pff', data: text(PFF) }]), { name: 'Loose' });

        assert.equal(loose.name, 'Loose');

        // one that was damaged on its way installs nothing
        const damaged = archive.slice();

        damaged[Buffer.from(archive).indexOf('Survey.pen') + 'Survey.pen'.length + 3] ^= 1;

        await assert.rejects(library.installZip(damaged, { name: 'Damaged' }), { name: 'ZipError' });
        assert.deepEqual(library.list().map(application => application.name), ['Loose', 'My Survey', 'Zipped Survey']);
    });

    it('removes an application with its data', async () => {
        await library.remove('Zipped Survey');
        await library.remove('Loose');

        assert.equal(session.exists('/CSPro/csentry/Zipped Survey'), false);
        assert.deepEqual(library.list().map(application => application.name), ['My Survey']);
    });

    it('lists what the server offers', { skip: withoutSamples('DeployLaborForceSurvey', 'DeployPSC') }, async () => {
        const serverLibrary = new AppLibrary(session, { serverUrl });
        const applications = await serverLibrary.listServer();

        assert.deepEqual(applications.map(application => application.name), ['DeployLaborForceSurvey', 'DeployPSC', 'SimpleCAPI']);
        assert.deepEqual(applications.map(application => application.label), ['Labor Force Survey', 'Popstan Census', 'Simple CAPI (Sample Questionnaire)']);
        assert.ok(applications.every(application => !application.installed && !application.updateAvailable));
    });

    it('installs from the server an application that then runs', async () => {
        const serverLibrary = new AppLibrary(session, { serverUrl });
        const progress = [];

        const result = await serverLibrary.installFromServer('SimpleCAPI', { onProgress: step => progress.push(step) });
        const expected = readFolder(path.join(samplesDirectory, 'SimpleCAPI'));

        assert.equal(result.name, 'SimpleCAPI');
        assert.deepEqual(result.written.sort(), expected.map(file => file.path).sort());
        assert.deepEqual(progress.at(-1).done, expected.length);

        // byte for byte what the server has
        for( const file of expected )
            assert.deepEqual(session.readFile(`/CSPro/csentry/SimpleCAPI/${file.path}`), file.data, file.path);

        const installed = ( await serverLibrary.listServer() ).find(application => application.name === 'SimpleCAPI');

        assert.equal(installed.installed, true);
        assert.equal(installed.updateAvailable, false);

        assert.equal(await session.command('initApplication', '/CSPro/csentry/SimpleCAPI/Simple CAPI.pff'), true);
        assert.equal(session.engine.getApplicationInfo().description, 'Simple CAPI (Sample Questionnaire)');
        assert.equal(await session.command('closeApplication'), true);
    });

    it('installs from the server files whose names mean something else in an address', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-library-test-'));
        const files = { 'Survey.pff': PFF, '50% of #1.txt': 'a', 'Maps & more/a+b;c=d.txt': 'b', 'Enquête/ménages %41.txt': 'c' };

        for( const [file, contents] of Object.entries(files) ) {
            fs.mkdirSync(path.dirname(path.join(directory, 'R&D #1 100%', file)), { recursive: true });
            fs.writeFileSync(path.join(directory, 'R&D #1 100%', file), contents);
        }

        const itsServer = await new Promise(resolve => {
            const listening = createApp({ webDirectory: path.join(repositoryDirectory, 'web'), applicationsDirectory: directory }).listen(0, '127.0.0.1', () => resolve(listening));
        });

        try {
            await new AppLibrary(session, { serverUrl: `http://127.0.0.1:${itsServer.address().port}` }).installFromServer('R&D #1 100%');

            assert.deepEqual(contentsOf(session, '/CSPro/csentry/R&D #1 100%'), files);
        }

        finally {
            await new Promise(resolve => itsServer.close(resolve));
            fs.rmSync(directory, { recursive: true, force: true });
            await library.remove('R&D #1 100%');
        }
    });

    it('knows a new version of the server, whatever the server calls the application', async () => {
        for( const name of ['Survey', 'Two  spaces', 'x'.repeat(120), 'Enque\u0302te. '] ) {
            const offered = async version => ( await libraryWithServer(session, { 'Survey.pff': PFF, 'version.txt': version }, { name }).listServer() )[0];

            await libraryWithServer(session, { 'Survey.pff': PFF, 'version.txt': '1' }, { name }).installFromServer(name);

            for( const [version, updateAvailable] of [['1', false], ['2', true]] ) {
                const { installed, installedFrom, updateAvailable: found } = await offered(version);

                assert.deepEqual({ installed, installedFrom, updateAvailable: found }, { installed: true, installedFrom: 'server', updateAvailable }, name);
            }

            // (nobody knows whether it is another version than the one that came from somewhere else)
            await library.installFiles(name, filesOf({ 'Survey.pff': PFF }));

            const { installed, installedFrom, updateAvailable } = await offered('2');

            assert.deepEqual({ installed, installedFrom, updateAvailable }, { installed: true, installedFrom: 'folder', updateAvailable: false }, name);
            await library.remove(name);
        }

        // a name that cannot be one here is no obstacle for the others
        assert.equal(library.compareWithDevice([{ name: '...', revision: '1' }])[0].installed, false);
    });

    it('says so when the server does not have the application, or cannot be reached', async () => {
        await assert.rejects(new AppLibrary(session, { serverUrl }).installFromServer('NoSuchApplication'), /no application named NoSuchApplication/);
        await assert.rejects(new AppLibrary(session, { serverUrl: 'http://127.0.0.1:9' }).listServer(), /cannot be reached/);
    });
});
