// What an update of an application replaces on the device, and what it keeps: nothing that was collected there
// may be lost, and everything else has to be that of the new version. (The rules are at the top of
// web/engine/app-library.js.)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { contentsOf, filesOf, libraryWithServer, pffOf, text } from './helpers/applications.mjs';
import { isEngineBuilt, openSession, readFolder, repositoryDirectory, where } from './helpers/session.mjs';

const ENGINE = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 120000 };

const DIRECTORY = '/CSPro/csentry/Survey';
const PFF = pffOf({ data: ['.\\Data\\Survey.csdb', '.\\cases'] });

/** The files of the version with a number; some of them are as they were in the other versions. */
const version = (number, others = { }) => ({ 'Survey.pff': PFF, 'Survey.pen': `program ${number}`, 'same.txt': 'the same in every version', ...others });

describe('an update', ENGINE, () => {
    let session, library;

    before(async () => {
        ({ session, library } = await openSession());
    });

    beforeEach(() => {
        session.remove(DIRECTORY);
        session.writeFile('/CSPro/web-library.json', '{ }');
    });

    after(async () => {
        await session?.close();
    });

    const install = files => library.installFiles('Survey', filesOf(files));
    const inMemory = () => contentsOf(session, DIRECTORY);
    const write = (file, contents) => session.writeFile(`${DIRECTORY}/${file}`, text(contents));

    it('replaces what nobody has changed, and leaves what is as it was', async () => {
        await install(version(1, { 'Lookups/Areas.txt': 'areas 1', 'Lookups/areas.csdb': 'geocodes 1', 'only in version 1.txt': 'x' }));

        const versionTwo = version(2, { 'Lookups/AREAS.txt': 'areas 2', 'Lookups/areas.csdb': 'geocodes 2', 'Help/new.txt': 'new' });
        const result = await install(versionTwo);

        assert.equal(result.isUpdate, true);
        assert.deepEqual(result.kept, []);
        assert.deepEqual(result.written, ['Survey.pff', 'Survey.pen', 'Lookups/AREAS.txt', 'Lookups/areas.csdb', 'Help/new.txt']);

        // (what the new version does not have any more stays: the application can still use it)
        assert.deepEqual(inMemory(), { ...versionTwo, 'only in version 1.txt': 'x' });
    });

    it('keeps what was collected or changed on the device, whatever its type, and names it', async () => {
        const data = ['Data/Survey.csdb', 'Data/more.json', 'Data/package.json', 'Data/survey.dat', 'secret.csdbe', 'answers.txt', 'cases', 'Photos/house.jpg', 'Survey.cslog'];
        const withData = contents => Object.fromEntries(data.map(file => [file, `${file} ${contents}`]));

        await install(version(1, withData('of the developer')));
        data.forEach(file => write(file, `${file} of the device`));

        const result = await install(version(2, withData('of the developer, version 2')));

        assert.deepEqual(result.kept, data);
        assert.deepEqual(result.written, ['Survey.pff', 'Survey.pen']);
        assert.deepEqual(inMemory(), version(2, withData('of the device')));

        // the next version has the same files: there is nothing new to tell
        assert.deepEqual(( await install(version(3, withData('of the developer, version 2'))) ).kept, []);

        // … and then others again
        assert.deepEqual(( await install(version(4, withData('of the developer, version 4'))) ).kept, data);
        assert.deepEqual(inMemory(), version(4, withData('of the device')));
        assert.deepEqual(library.dataFiles('Survey').map(file => file.relativePath).sort(), [...data].sort());
    });

    it('sees a change of a file whatever it is: another end, another order, nothing but zeros at the end', async () => {
        for( const changed of ['one two six 2', 'two one six 1', 'one two six 1\0\0\0'] ) {
            session.remove(DIRECTORY);
            await install(version(1, { 'answers.txt': 'one two six 1' }));
            write('answers.txt', changed);

            assert.deepEqual(( await install(version(2, { 'answers.txt': 'of the developer' })) ).kept, ['answers.txt'], JSON.stringify(changed));
        }
    });

    it('keeps what logic or the operator has written under a name that only the new version has', async () => {
        await install(version(1));
        write('trail.txt', 'what the logic wrote');
        write('photo.jpg', 'what the camera took');
        write('equal.txt', 'the same by chance');

        const result = await install(version(2, { 'trail.txt': 'of the developer', 'photo.jpg': 'of the developer', 'equal.txt': 'the same by chance' }));

        assert.deepEqual(result.kept, ['trail.txt', 'photo.jpg']);
        assert.equal(inMemory()['trail.txt'], 'what the logic wrote');
        assert.equal(inMemory()['photo.jpg'], 'what the camera took');
    });

    it('always brings the program, the .pff files and the specification of its deployment', async () => {
        const deployed = number => version(number, { 'package.json': JSON.stringify({ name: 'Survey', version: number, files: [{ path: 'Survey.pff' }] }) });

        await install(deployed(1));
        write('Survey.pff', pffOf({ description: 'changed on the device' }));
        write('Survey.pen', 'changed on the device');
        write('package.json', '{ }');

        const result = await install(deployed(2));

        assert.deepEqual(result.kept, []);
        assert.deepEqual(inMemory(), deployed(2));
    });

    it('takes back what the operator has replaced by the file of the version', async () => {
        await install(version(1, { 'settings.txt': 'settings 1' }));
        write('settings.txt', 'changed');
        assert.deepEqual(( await install(version(2, { 'settings.txt': 'settings 2' })) ).kept, ['settings.txt']);

        // the file on the device is that of version 2 now, whoever put it there: version 3 replaces it
        write('settings.txt', 'settings 2');
        assert.deepEqual(( await install(version(3, { 'settings.txt': 'settings 3' })) ).written, ['Survey.pff', 'Survey.pen', 'settings.txt']);
        assert.equal(inMemory()['settings.txt'], 'settings 3');
    });

    it('brings back a file that is missing on the device', async () => {
        await install(version(1, { 'help.txt': 'help' }));
        session.remove(`${DIRECTORY}/help.txt`);
        session.remove(`${DIRECTORY}/same.txt`);

        assert.deepEqual(( await install(version(2, { 'help.txt': 'help' })) ).written, ['Survey.pff', 'Survey.pen', 'same.txt', 'help.txt']);
        assert.deepEqual(inMemory(), version(2, { 'help.txt': 'help' }));
    });

    it('puts nothing beside a data file that is kept, and leaves nothing of the old one beside one that is replaced', async () => {
        const beside = ['Data/Survey.csdb.csnot', 'Data/Survey.csdb.sts', 'Data/Survey.csdb-journal', 'Data/Survey.csdb-wal'];

        // (what is beside the data comes first: a browser gives the files of a folder in any order)
        const developer = number => Object.fromEntries([...beside, 'Data/Survey.csdb'].map(file => [file, `${file} ${number}`]));

        // the data has changed: the notes, and what is left of an unfinished change, belong to other data
        await install(version(1));
        write('Data/Survey.csdb', '3 cases');
        write('Data/Survey.csdb.csnot', 'notes of the 3 cases');

        const kept = await install(version(2, developer(2)));

        assert.deepEqual(kept.kept, ['Data/Survey.csdb']);
        assert.deepEqual(inMemory(), version(2, { 'Data/Survey.csdb': '3 cases', 'Data/Survey.csdb.csnot': 'notes of the 3 cases' }));

        // the new version has notes only, whatever for: they do not belong to the data that is here
        assert.deepEqual(( await install(version(3, { 'Data/Survey.csdb.sts': 'statuses of the developer' })) ).kept, []);
        assert.deepEqual(inMemory(), version(3, { 'Data/Survey.csdb': '3 cases', 'Data/Survey.csdb.csnot': 'notes of the 3 cases' }));

        // only the notes have changed: that is a change of the data
        session.remove(DIRECTORY);
        await install(version(1, developer(1)));
        write('Data/Survey.csdb.csnot', 'a note of the operator');
        assert.deepEqual(( await install(version(2, developer(2))) ).kept, ['Data/Survey.csdb']);
        assert.deepEqual(inMemory(), version(2, { ...developer(1), 'Data/Survey.csdb.csnot': 'a note of the operator' }));

        // nobody has worked with it: the new data comes with what is beside it, and without what was
        session.remove(DIRECTORY);
        await install(version(1, developer(1)));
        write('Data/Survey.csdb.csidx', 'an index');

        const replaced = await install(version(2, { 'Data/Survey.csdb': 'other data', 'Data/Survey.csdb.sts': 'statuses 2' }));

        assert.deepEqual(replaced.kept, []);
        assert.deepEqual(inMemory(), version(2, { 'Data/Survey.csdb': 'other data', 'Data/Survey.csdb.sts': 'statuses 2' }));
    });

    it('goes by what is there when it writes, not by what was there when the download began', async () => {
        await libraryWithServer(session, version(1)).installFromServer('Survey');

        // the operator opens the application while the new version is on its way, and collects the first cases
        const result = await libraryWithServer(session, {
            ...version(2, { 'Data/Survey.csdb': 'no cases', 'Data/Survey.csdb.csnot': 'no notes' }),
            'large.txt': () => {
                write('Data/Survey.csdb', 'the first case');

                return new Response('large');
            }
        }).installFromServer('Survey');

        assert.deepEqual(result.kept, ['Data/Survey.csdb']);
        assert.deepEqual(inMemory(), version(2, { 'Data/Survey.csdb': 'the first case', 'large.txt': 'large' }));
    });

    it('writes a file that is only for the first installation once, also when the application has deleted it', async () => {
        const specification = JSON.stringify({ name: 'Survey', files: [{ path: 'Survey.pff' }, { path: '.\\Lookups\\Areas.txt', onlyOnFirstInstall: true }, { path: './welcome.txt', onlyOnFirstInstall: true },
                                                                       { path: 'later.txt', onlyOnFirstInstall: true }, { path: 'Training.pff', onlyOnFirstInstall: true }] });
        const training = number => pffOf({ description: `training ${number}` });

        for( const name of ['package.json', 'package.csds'] ) {
            session.remove(DIRECTORY);
            session.writeFile('/CSPro/web-library.json', '{ }');

            await install(version(1, { [name]: specification, 'Lookups/Areas.txt': 'areas 1', 'welcome.txt': 'welcome', 'Training.pff': training(1) }));
            session.remove(`${DIRECTORY}/welcome.txt`);

            const result = await install(version(2, { [name]: specification, 'Lookups/Areas.txt': 'areas 2', 'welcome.txt': 'welcome 2', 'later.txt': 'new in version 2',
                                                      'Training.pff': training(2) }));

            // (that is what the designer wants: there is nothing to tell)
            assert.deepEqual([result.kept, result.absent], [[], []]);
            assert.deepEqual(inMemory(), version(2, { [name]: specification, 'Lookups/Areas.txt': 'areas 1', 'later.txt': 'new in version 2', 'Training.pff': training(1) }));
        }

        // the same from the server, which says so in its list
        session.remove(DIRECTORY);

        const once = { onlyOnFirstInstall: ['Lookups/Areas.txt'] };

        await libraryWithServer(session, version(1, { 'Lookups/Areas.txt': 'areas 1' }), once).installFromServer('Survey');

        const server = libraryWithServer(session, version(2, { 'Lookups/Areas.txt': 'areas 2' }), once);

        assert.deepEqual(( await server.installFromServer('Survey') ).kept, []);
        assert.equal(inMemory()['Lookups/Areas.txt'], 'areas 1');
        assert.ok(!server.asked.includes('Lookups/Areas.txt'), 'nobody pays for what is not used');
    });

    it('does not ask the server for what the device has', async () => {
        const files = number => version(number, { 'map.txt': 'a large map', 'notes.txt': `notes ${number}` });

        await libraryWithServer(session, files(1)).installFromServer('Survey');

        const server = libraryWithServer(session, files(2));

        await server.installFromServer('Survey');

        // (the programs are always those of the server)
        assert.deepEqual(server.asked.sort(), ['Survey.pen', 'Survey.pff', 'notes.txt']);
        assert.deepEqual(inMemory(), files(2));

        // a file of the same size can be another one; and what is missing here is asked for, as is what the server could not read
        session.remove(`${DIRECTORY}/same.txt`);

        const third = { ...files(2), 'map.txt': 'another map' };
        const again = libraryWithServer(session, third, { withoutDigest: ['notes.txt'] });

        assert.equal(third['map.txt'].length, files(2)['map.txt'].length);

        await again.installFromServer('Survey');
        assert.deepEqual(again.asked.sort(), ['Survey.pen', 'Survey.pff', 'map.txt', 'notes.txt', 'same.txt']);
        assert.deepEqual(inMemory(), third);
    });

    it('of an application of which there is no record keeps what can be data, and replaces the rest', async () => {
        const specification = { 'package.json': JSON.stringify({ files: [{ path: 'once.txt', onlyOnFirstInstall: true }] }) };

        await install(version(1, { ...specification, 'Data/Survey.csdb': 'geocodes', 'cases': 'cases', 'readme.txt': 'read me', 'once.txt': 'once' }));
        session.remove('/CSPro/web-library.json');

        const result = await install(version(2, { ...specification, 'Data/Survey.csdb': 'geocodes 2', 'cases': 'no cases', 'readme.txt': 'read me 2', 'once.txt': 'once 2' }));

        assert.deepEqual(result.kept, ['Data/Survey.csdb', 'cases']);
        assert.deepEqual(inMemory(), version(2, { ...specification, 'Data/Survey.csdb': 'geocodes', 'cases': 'cases', 'readme.txt': 'read me 2', 'once.txt': 'once' }));

        // from now on it is known: that the data was changed (it is not what the version has)
        assert.deepEqual(( await install(version(3, { 'Data/Survey.csdb': 'geocodes 3', 'cases': 'no cases', 'readme.txt': 'read me 3' })) ).kept, ['Data/Survey.csdb']);

        // a record that cannot be read is none
        session.writeFile('/CSPro/web-library.json', '{ "applications": ');
        assert.deepEqual(( await install(version(4, { 'Data/Survey.csdb': 'geocodes 4' })) ).kept, ['Data/Survey.csdb']);
    });
});

describe('an update of an application with files that the browser could not deliver', ENGINE, () => {
    let session, library, database;

    afterEach(async () => {
        await session?.close();
    });

    it('leaves the data as the browser has it, and brings the programs back', async () => {
        const data = { 'Data/Survey.csdb': 'no cases', 'Data/Survey.csdb.csnot': 'no notes', 'Data/Areas.csdb': 'areas', 'Data/Areas.csdb.csnot': 'notes about areas' };

        database = memoryDatabase();
        ({ session, library } = await openSession({ database }));
        await library.installFiles('Survey', filesOf(version(1, { ...data, 'once.txt': 'once', 'old.txt': 'old' })));
        session.writeFile(`${DIRECTORY}/Data/Survey.csdb`, text('3 cases'));
        await session.persist();
        await session.close();

        for( const file of ['Survey.pen', 'Data/Survey.csdb', 'Data/Areas.csdb.csnot', 'once.txt', 'old.txt'] )
            database.undeliverable.set(`${DIRECTORY}/${file}`, new Error('the browser did not deliver it'));

        ({ session, library } = await openSession({ database }));

        const specification = JSON.stringify({ files: [{ path: 'once.txt', onlyOnFirstInstall: true }, { path: 'Survey.pen', onlyOnFirstInstall: true }, { path: 'old.txt' }] });
        const result = await library.installFiles('Survey', filesOf(version(2, {
            'package.json': specification, ...data, 'Data/Survey.csdb': 'no cases 2', 'Data/Areas.csdb': 'areas 2', 'once.txt': 'once 2'
        })));

        assert.deepEqual(result.kept, ['Data/Survey.csdb', 'Data/Areas.csdb']);
        assert.deepEqual(result.written, ['Survey.pff', 'Survey.pen', 'package.json']);
        assert.deepEqual(result.absent, [], 'what the browser has is there, although nobody can read it now');
        assert.deepEqual(session.unreadableFiles.map(file => file.path).sort(), ['Data/Areas.csdb.csnot', 'Data/Survey.csdb', 'old.txt', 'once.txt'].map(file => `${DIRECTORY}/${file}`));
        await session.close();

        // the browser delivers them again at the next visit (as it does when it was only busy)
        database.undeliverable.clear();
        ({ session, library } = await openSession({ database }));

        assert.deepEqual(contentsOf(session, DIRECTORY), version(2, { 'package.json': specification, ...data, 'Data/Survey.csdb': '3 cases', 'once.txt': 'once', 'old.txt': 'old' }));
    });
});

describe('a data file of CSPro', ENGINE, () => {
    const KEEP = '/CSPro/csentry/Keep';
    const DATA = `${KEEP}/Keep Data.csdb`;
    let session, library, program;

    /** Data files with no, one and two cases, as another version of CSPro made them. */
    const made = { };

    before(async () => {
        const { DatabaseSync } = await import('node:sqlite');

        ({ session, library } = await openSession());
        program = readFolder(path.join(repositoryDirectory, 'test', 'fixtures', 'Keep')).filter(file => /\.(pen|pff)$/i.test(file.path));

        for( const numbers of [[], [1], [1, 2]] ) {
            session.remove(KEEP);
            await library.installFiles('Keep', program);
            await work(...numbers);
            made[numbers.length] = asOfAnotherVersion(session.readFile(DATA), DatabaseSync);
        }
    });

    after(async () => {
        await session?.close();
    });

    /**
     * The data file as another version of CSPro would have made it: that version has written its own number, its own
     * text of the dictionary and another time in the table meta. When this engine opens such a file, it puts its own
     * in their place, whether a case is entered or not.
     */
    function asOfAnotherVersion(bytes, DatabaseSync) {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentry-web-updates-'));

        try {
            const file = path.join(directory, 'data.csdb');

            fs.writeFileSync(file, bytes);

            const sqlite = new DatabaseSync(file);
            const { changes } = sqlite.prepare(`update meta set cspro_version = 'CSPro 8.0.1', dictionary = ' ' || dictionary,
                                                dictionary_timestamp = dictionary_timestamp - 86400`).run();

            sqlite.close();
            assert.equal(Number(changes), 1);

            return new Uint8Array(fs.readFileSync(file));
        }

        finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }

    /** Opens the application, enters cases, and closes it. */
    async function work(...numbers) {
        assert.equal(await session.command('initApplication', `${KEEP}/Keep.pff`), true);

        for( const number of numbers ) {
            if( session.engine.getState().started )
                await session.command('onStop');

            assert.equal(await session.command('start'), true);
            assert.equal(where(await session.command('setFieldValueAndAdvance', String(number))), 'KEEP_TEXT[1]');
            await session.command('setFieldValueAndAdvance', `case ${number}`);
        }

        if( session.engine.getState().started )
            await session.command('onStop');

        assert.equal(await session.command('closeApplication'), true);
    }

    const casesOf = async () => {
        assert.equal(await session.command('initApplication', `${KEEP}/Keep.pff`), true);

        const cases = session.engine.getSequentialCaseIds().map(caseSummary => Number(caseSummary.key));

        assert.equal(await session.command('closeApplication'), true);

        return cases;
    };

    const update = data => library.installFiles('Keep', [...program, { path: 'Keep Data.csdb', data }]);

    beforeEach(() => {
        session.remove(KEEP);
    });

    it('is replaced when it was only opened, although that has changed some of its bytes', async () => {
        await update(made[1]);

        // the file of each version is replaced by that of the next one, after it was opened
        for( const [next, cases] of [[2, [1]], [0, [1, 2]], [1, []]] ) {
            const delivered = session.readFile(DATA);

            assert.deepEqual(await casesOf(), cases);
            assert.notDeepEqual(session.readFile(DATA), delivered, 'opening it has changed it');

            const result = await update(made[next]);

            assert.deepEqual(result.kept, []);
            assert.ok(result.written.includes('Keep Data.csdb'));
            assert.deepEqual(session.readFile(DATA), made[next]);
        }
    });

    it('is kept when a case was added or deleted', async () => {
        for( const change of [
            () => work(7),
            async () => {
                assert.equal(await session.command('initApplication', `${KEEP}/Keep.pff`), true);

                const [first] = session.engine.getSequentialCaseIds();

                await session.command('deleteCase', first.position);
                assert.equal(await session.command('closeApplication'), true);
            }
        ] ) {
            session.remove(KEEP);
            await update(made[1]);
            await change();

            const mine = session.readFile(DATA);

            // (by every version that comes, also after one with the same file as before, about which there is nothing to
            // tell: what is on the device now is not taken for what the last one had)
            for( const next of [1, 2, 0, 2] ) {
                assert.deepEqual(( await update(made[next]) ).kept, ( next === 1 ) ? [] : ['Keep Data.csdb']);
                assert.deepEqual(session.readFile(DATA), mine);
            }
        }
    });
});
