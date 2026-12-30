// The engine's files in the browser's storage (web/engine/file-store.js). How a session uses it is in
// session-files.test.mjs.
//
// The browser's database is replaced by one in memory (memoryDatabase), which copies what it is
// given at the moment of the call, as IndexedDB does, and which can be told to refuse, not to answer,
// to lose everything or to fail to deliver a record. What the real database does is checked in the
// browser (test/browser/storage.mjs).

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { FilesTakenOverError, FileStore, indexedDatabase, memoryDatabase } from '../web/engine/file-store.js';
import { isEngineBuilt, openSession } from './helpers/session.mjs';
import { assertStored, quotaExceeded } from './helpers/storage.mjs';

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

const text = bytes => new TextDecoder().decode(bytes);

// (When the operator has the data of the site cleared at the moment at which the page asks for something, Chrome closes the
// database and never ends the transaction.)
describe('The database of the browser, when that takes it away', { timeout: 20000 }, () => {
    /** Puts a browser there whose database answers nothing; returns what takes the database away. */
    function putBrowser(t) {
        const files = Object.fromEntries(['get', 'getAllKeys', 'put', 'delete'].map(name => [name, () => ({ })]));
        const connection = { transaction: () => ({ objectStore: () => files, abort() { } }), close() { } };

        globalThis.indexedDB = {
            open() {
                const request = { result: connection };

                setImmediate(() => request.onsuccess());

                return request;
            }
        };

        t.after(() => { delete globalThis.indexedDB; });

        return () => connection.onclose();
    }

    for( const [what, ask] of [
        ['a save', database => database.write([['/a file', { contents: new Uint8Array(1) }]], [], { owner: 'this page', expected: 'mine' })],
        ['the reading of the files', database => database.readAll()],
        ['the question whose the files are', database => database.claim('this page')]
    ] ) {
        it(`ends ${what} with an error: nobody waits for ever`, async t => {
            const takeAway = putBrowser(t);
            const database = indexedDatabase('/CSPro');

            await database.open();

            const asked = ask(database);

            // (it is on its way then)
            await new Promise(resolve => setImmediate(resolve));
            takeAway();

            await assert.rejects(asked, { message: 'The browser closed the storage for the files.' });
            assert.equal(database.isOpen, false, 'it is opened again for the next one');
        });
    }
});

describe('The database of the browser, when that does not open it', () => {
    const REFUSED = /^This browser is set not to let CSEntry Web save anything on this device, so applications and cases could not be kept\. Allow this address to save data \(site data, cookies\) in the settings of the browser, and load the page again\. \((.+)\)$/;

    for( const [name, words, expected] of [
        // (Chrome, and what the standard has for it)
        ['UnknownError', 'The user denied permission to access the database.', REFUSED],
        ['SecurityError', 'The operation is insecure.', REFUSED],
        ['NotAllowedError', 'A mutation operation was attempted on a database that did not allow mutations.', REFUSED],

        // (something else is wrong: the browser's own words say what)
        ['UnknownError', 'Internal error opening backing store for indexedDB.open.', /^Internal error opening backing store for indexedDB\.open\.$/],
        [null, '', /^The browser did not open the storage for the files\.$/]
    ] ) {
        it(`says ${expected === REFUSED ? 'how to change that' : 'why'}: ${name ?? 'no reason'} ${words}`, async t => {
            globalThis.indexedDB = {
                open() {
                    const request = { error: name && new DOMException(words, name) };

                    setImmediate(() => request.onerror());

                    return request;
                }
            };

            t.after(() => { delete globalThis.indexedDB; });

            await assert.rejects(indexedDatabase('/CSPro').open(), error => {
                assert.match(error.message, expected);

                if( expected === REFUSED )
                    assert.equal(expected.exec(error.message)[1], words);

                return true;
            });
        });
    }
});

describe('The files that are kept between visits', { skip, timeout: 180000 }, () => {
    let session, FS;
    let directories = 0;

    before(async () => {
        ({ session } = await openSession());
        FS = session.FS;
    });

    after(async () => {
        await session?.close();
    });

    /** A directory of its own that is kept in a database. */
    async function keep(database = memoryDatabase(), directory = `/Kept${++directories}`) {
        const store = new FileStore(session.module, directory, database);

        await store.mount();

        return { store, database, directory };
    }

    /** What the next visit finds: the directory as a new store reads it from the database. */
    function nextVisit({ database, directory }) {
        FS.unmount(directory);

        return keep(database, directory);
    }

    /** What the next engine has, when one has failed: a new store goes on with the files that the old one hands over. */
    async function nextEngine({ store, directory }) {
        const handedOver = store.handOver();

        FS.unmount(directory);

        const next = new FileStore(session.module, directory, handedOver.database);

        await next.mount(handedOver);

        return { store: next, database: handedOver.database, directory };
    }

    /** Resolves when what was just written has reached the database, which may be one that does not answer. */
    const onItsWay = () => new Promise(resolve => setTimeout(resolve, 20));

    /**
     * Gives a database an end, as that of Chrome has one: what a write stores has to fit beside all that is there
     * already, also when the same write removes more than that (which its capacity does not mind). Only a write that
     * stores nothing always fits.
     */
    function limitRoom(database, bytes) {
        const room = { bytes };
        const { write } = database;
        const sizeOf = entries => entries.reduce((sum, [, entry]) => sum + ( entry.contents?.length ?? 0 ), 0);

        database.write = (puts, removals, options) => {
            // (whose the database is, is a record too)
            const isMarked = options.expected !== 'mine' && options.owner !== null;
            const isFull = sizeOf([...database.entries, ...puts]) + ( isMarked ? 1 : 0 ) > room.bytes;

            return ( isFull && ( puts.length > 0 || isMarked ) ) ? Promise.reject(quotaExceeded()) : write(puts, removals, options);
        };

        return room;
    }

    /**
     * The engine's file system takes names that differ only in capitals for the same file, because CSPro comes from
     * Windows. The tests that are about this ask the engine, and not the store, which they are to check.
     */
    function assertCapitalsDoNotMatter() {
        FS.mkdir('/Capitals');

        assert.equal(FS.analyzePath('/CAPITALS').exists, true, 'the engine takes "Capitals" and "CAPITALS" for the same name');
        FS.rmdir('/Capitals');
    }

    /** Numbers that look random and are the same at every run: random(6) is a number from 0 to 5. */
    function randomNumbers(state) {
        return limit => {
            state = ( Math.imul(state, 1103515245) + 12345 ) >>> 0;
            return ( state >>> 8 ) % limit;
        };
    }

    /** Has the database answer at once in a test: it waits for a timer each time, which takes long on Windows. */
    const answerAtOnce = t => t.mock.method(globalThis, 'setTimeout', callback => setImmediate(callback));

    /** What is stored: { "path in the directory": text of the file, or null for a directory }. */
    function stored({ database, directory }) {
        return Object.fromEntries([...database.entries].sort(([a], [b]) => a < b ? -1 : 1).map(([file, entry]) =>
            [file.substring(directory.length + 1), entry.contents ? text(entry.contents) : null]));
    }

    /** What is in memory, in the same form. */
    function inMemory({ directory }) {
        const files = { };

        const walk = parent => {
            for( const name of FS.readdir(parent) ) {
                if( name === '.' || name === '..' )
                    continue;

                const child = `${parent}/${name}`;
                const isDirectory = FS.isDir(FS.lstat(child).mode);

                // (FS.readFile with an encoding stops at a byte that is zero)
                files[child.substring(directory.length + 1)] = isDirectory ? null : text(FS.readFile(child));

                if( isDirectory )
                    walk(child);
            }
        };

        walk(directory);

        return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1));
    }

    /** A record as IDBFS or the store wrote it. */
    const record = (contents, time = Date.UTC(2020, 0, 2)) => ( contents === null ) ?
        { timestamp: new Date(time), mode: 0o40777 } :
        { timestamp: new Date(time), mode: 0o100666, contents: new TextEncoder().encode(contents) };

    /** A database that holds records: { "path in the directory": contents, null or a record }. */
    function databaseWith(directory, records) {
        const database = memoryDatabase();

        for( const [name, contents] of Object.entries(records) )
            database.entries.set(`${directory}/${name}`, ( contents !== null && typeof contents === 'object' ) ? contents : record(contents));

        return database;
    }

    it('has nothing to save when nothing changed', async () => {
        const { store, database } = await keep();

        assert.equal(store.hasChanges, false);
        assert.deepEqual(await store.save(), { written: 0, removed: 0, bytes: 0 });
        assert.deepEqual(database.writes, []);
    });

    it('saves a new file with the directories that hold it, all in one transaction', async () => {
        const { store, database, directory } = await keep();

        FS.mkdirTree(`${directory}/a/b`);
        FS.writeFile(`${directory}/a/b/one.txt`, 'one');

        assert.equal(store.hasChanges, true);
        assert.deepEqual(await store.save(), { written: 3, removed: 0, bytes: 3 });
        assert.equal(store.hasChanges, false);

        assert.deepEqual(database.writes, [{ puts: [`${directory}/a`, `${directory}/a/b`, `${directory}/a/b/one.txt`], removals: [] }]);
        assert.equal(text(database.entries.get(`${directory}/a/b/one.txt`).contents), 'one');
        assertStored(FS, directory, database);
    });

    it('writes only what changed', async () => {
        const { store, database, directory } = await keep();

        FS.writeFile(`${directory}/one.txt`, 'one');
        FS.writeFile(`${directory}/two.txt`, 'two');
        await store.save();

        FS.writeFile(`${directory}/two.txt`, 'two, again');

        assert.deepEqual(await store.save(), { written: 1, removed: 0, bytes: 10 });
        assert.deepEqual(database.writes.at(-1), { puts: [`${directory}/two.txt`], removals: [] });

        // reading a file is not a change
        FS.readFile(`${directory}/one.txt`);
        FS.stat(`${directory}/one.txt`);

        assert.equal(store.hasChanges, false);

        // a link to it is one
        FS.symlink('one.txt', `${directory}/link`);

        assert.equal(store.hasChanges, true);
        await store.save();
        assert.equal(database.entries.get(`${directory}/link`)?.link, 'one.txt');
    });

    it('notices a second write of the same length, even one that leaves the time of the file as it was', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/data.bin`;

        FS.writeFile(file, 'aaaa');
        await store.save();

        const { node } = FS.lookupPath(file);
        const time = node.mtime;

        FS.writeFile(file, 'bbbb');

        // what two writes within one millisecond look like
        node.mtime = time;

        assert.equal(store.hasChanges, true);

        await store.save();

        assert.equal(text(database.entries.get(file).contents), 'bbbb');
    });

    it('notices a change of the permissions or of the time of a file alone', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/one.txt`;

        FS.writeFile(file, 'one');
        await store.save();

        for( const change of [() => FS.chmod(file, 0o444), () => FS.utime(file, 1000, 2000)] ) {
            change();

            assert.equal(store.hasChanges, true);
            assert.deepEqual(await store.save(), { written: 1, removed: 0, bytes: 3 });
            assertStored(FS, directory, database);
        }
    });

    it('follows a file that is written piece by piece, cut and written through mapped memory', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/pieces.bin`;
        const stored = () => text(database.entries.get(file).contents);

        const stream = FS.open(file, 'w+');

        FS.write(stream, Buffer.from('0123456789'), 0, 10, 0);
        await store.save();
        assert.equal(stored(), '0123456789');

        // in the middle of the file, as a database writes a page
        FS.write(stream, Buffer.from('xy'), 0, 2, 4);
        assert.equal(store.hasChanges, true);
        await store.save();
        assert.equal(stored(), '0123xy6789');

        // a write of nothing is no change
        FS.write(stream, Buffer.from(''), 0, 0, 0);
        assert.equal(store.hasChanges, false);

        FS.msync(stream, Buffer.from('AB'), 0, 2, 0);
        assert.equal(store.hasChanges, true);
        await store.save();
        assert.equal(stored(), 'AB23xy6789');

        FS.close(stream);

        FS.truncate(file, 4);
        assert.equal(store.hasChanges, true);
        await store.save();
        assert.equal(stored(), 'AB23');

        // opened to be written again from the start: the file is empty at once
        FS.close(FS.open(file, 'w'));
        await store.save();
        assert.equal(stored(), '');
    });

    it('stores a file in a buffer of the size of the file', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/grown.bin`;
        const stream = FS.open(file, 'w');

        // a file that grows gets room to grow in memory
        for( let position = 0; position < 1000; position += 100 )
            FS.write(stream, new Uint8Array(100).fill(7), 0, 100, position);

        FS.close(stream);

        assert.ok(FS.lookupPath(file).node.contents.length > 1000, 'the test needs a file whose buffer is larger than the file');

        await store.save();

        const { contents } = database.entries.get(file);

        assert.equal(contents.length, 1000);
        assert.equal(contents.buffer.byteLength, 1000);
        assert.ok(contents.every(byte => byte === 7));
    });

    it('takes the files as they are at the moment of the call', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/moment.txt`;

        database.delay = 30;

        FS.writeFile(file, 'first');

        const saving = store.save();

        // while the database is writing
        FS.writeFile(file, 'second');
        FS.writeFile(`${directory}/later.txt`, 'later');

        await saving;

        assert.equal(text(database.entries.get(file).contents), 'first');
        assert.equal(database.entries.has(`${directory}/later.txt`), false);
        assert.equal(store.hasChanges, true, 'what was written during the save is still to be saved');

        await store.save();

        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('leaves out what cannot be kept, a device and what another file system has there, and stores the rest', async () => {
        const { store, database, directory } = await keep();

        FS.mkdir(`${directory}/elsewhere`);
        FS.mount(session.module.MEMFS, { }, `${directory}/elsewhere`);

        try {
            FS.writeFile(`${directory}/elsewhere/other.txt`, 'other');
            FS.mkdev(`${directory}/device`, 0o666, FS.makedev(1, 3));
            FS.writeFile(`${directory}/one.txt`, 'one');

            await store.save();

            assert.deepEqual(stored({ database, directory }), { elsewhere: null, 'one.txt': 'one' });
            assert.equal(store.hasChanges, false);
        }

        finally {
            FS.unmount(`${directory}/elsewhere`);
        }
    });

    it('moves a file or a directory: the old names go and the new ones come in the same transaction', async () => {
        const { store, database, directory } = await keep();

        FS.mkdirTree(`${directory}/a/b`);
        FS.writeFile(`${directory}/a/b/one.txt`, 'one');
        FS.writeFile(`${directory}/two.txt`, 'two');
        await store.save();

        FS.rename(`${directory}/two.txt`, `${directory}/a/three.txt`);
        await store.save();

        // (the time of the directory that it moved to changed too)
        assert.deepEqual(database.writes.at(-1), { puts: [`${directory}/a`, `${directory}/a/three.txt`], removals: [`${directory}/two.txt`] });
        assertStored(FS, directory, database);

        FS.rename(`${directory}/a`, `${directory}/z`);
        await store.save();

        const { puts, removals } = database.writes.at(-1);

        assert.deepEqual(puts.sort(), [`${directory}/z`, `${directory}/z/b`, `${directory}/z/b/one.txt`, `${directory}/z/three.txt`]);
        assert.deepEqual(removals.sort(), [`${directory}/a`, `${directory}/a/b`, `${directory}/a/b/one.txt`, `${directory}/a/three.txt`]);
        assertStored(FS, directory, database);
    });

    it('stores the file or the directory that took the place of another one', async () => {
        const { store, database, directory } = await keep();
        const file = `${directory}/data.csdb`;

        FS.writeFile(file, 'old!');
        await store.save();

        // a new file is written under another name and then given the name of the old one
        FS.writeFile(`${file}.tmp`, 'new!');
        FS.rename(`${file}.tmp`, file);
        await store.save();

        assert.deepEqual(database.writes.at(-1), { puts: [file], removals: [] });
        assert.equal(text(database.entries.get(file).contents), 'new!');

        // the same when the temporary file was stored in between
        FS.writeFile(`${file}.tmp`, 'newer');
        await store.save();
        FS.rename(`${file}.tmp`, file);
        await store.save();

        assert.deepEqual(database.writes.at(-1), { puts: [file], removals: [`${file}.tmp`] });
        assert.equal(text(database.entries.get(file).contents), 'newer');

        // and a file that is deleted and made again between two saves
        FS.unlink(file);
        FS.writeFile(file, 'again');
        await store.save();

        assert.equal(text(database.entries.get(file).contents), 'again');

        // a directory with files that are stored already, and that do not change when it gets another name
        for( const name of ['Survey', 'Update'] ) {
            FS.mkdir(`${directory}/${name}`);
            FS.writeFile(`${directory}/${name}/program.pen`, `from ${name}`);
        }

        await store.save();
        FS.rename(`${directory}/Survey`, `${directory}/Before`);
        FS.rename(`${directory}/Update`, `${directory}/Survey`);
        await store.save();

        assert.equal(text(database.entries.get(`${directory}/Survey/program.pen`).contents), 'from Update');
        assertStored(FS, directory, database);
    });

    it('removes what was deleted', async () => {
        const { store, database, directory } = await keep();

        FS.mkdirTree(`${directory}/a/b`);
        FS.writeFile(`${directory}/a/b/one.txt`, 'one');
        FS.writeFile(`${directory}/a/two.txt`, 'two');
        await store.save();

        FS.unlink(`${directory}/a/two.txt`);

        assert.equal(store.hasChanges, true);
        assert.deepEqual(await store.save(), { written: 1, removed: 1, bytes: 0 });
        assert.deepEqual(database.writes.at(-1), { puts: [`${directory}/a`], removals: [`${directory}/a/two.txt`] });
        assertStored(FS, directory, database);

        FS.unlink(`${directory}/a/b/one.txt`);
        FS.rmdir(`${directory}/a/b`);
        FS.rmdir(`${directory}/a`);
        await store.save();

        assert.deepEqual([...database.entries.keys()], []);
    });

    it('forgets a file that is deleted or replaced under a name with other capitals', async () => {
        assertCapitalsDoNotMatter();

        const { store, database, directory } = await keep();

        FS.writeFile(`${directory}/Data.csdb`, 'one');
        FS.mkdir(`${directory}/Folder`);
        await store.save();

        // deleted
        FS.unlink(`${directory}/DATA.CSDB`);
        FS.rmdir(`${directory}/FOLDER`);

        assert.deepEqual(FS.readdir(directory), ['.', '..']);

        await store.save();

        assert.deepEqual([...database.entries.keys()], []);

        // replaced
        FS.writeFile(`${directory}/Data.csdb`, 'old');
        await store.save();

        FS.writeFile(`${directory}/data.tmp`, 'new');
        FS.rename(`${directory}/data.tmp`, `${directory}/DATA.CSDB`);

        assert.deepEqual(FS.readdir(directory), ['.', '..', 'DATA.CSDB']);

        await store.save();

        assert.deepEqual([...database.entries.keys()], [`${directory}/DATA.CSDB`]);
        assert.equal(text(database.entries.get(`${directory}/DATA.CSDB`).contents), 'new');

        // the next visit does not bring the old file back
        await nextVisit({ database, directory });

        assert.deepEqual(FS.readdir(directory), ['.', '..', 'DATA.CSDB']);
        assert.equal(FS.readFile(`${directory}/data.csdb`, { encoding: 'utf8' }), 'new');
    });

    it('when the browser refuses, nothing is stored and everything is still to be saved', async () => {
        const { store, database, directory } = await keep();

        FS.writeFile(`${directory}/kept.txt`, 'kept');
        FS.writeFile(`${directory}/gone.txt`, 'gone');
        await store.save();

        const before = new Map(database.entries);

        database.failure = quotaExceeded();
        database.delay = 20;

        FS.writeFile(`${directory}/kept.txt`, 'kept, and changed');
        FS.writeFile(`${directory}/new.txt`, 'new');
        FS.unlink(`${directory}/gone.txt`);

        const refused = assert.rejects(store.save(), { name: 'QuotaExceededError' });

        // (something that changes while the save is on its way to be refused)
        FS.writeFile(`${directory}/during.txt`, 'during');

        await refused;

        assert.deepEqual([...database.entries], [...before], 'the database is as it was');
        assert.equal(store.hasChanges, true);

        // refused again: still nothing
        await assert.rejects(store.save(), { name: 'QuotaExceededError' });
        assert.deepEqual([...database.entries], [...before]);

        database.failure = null;

        assert.deepEqual(await store.save(), { written: 3, removed: 1, bytes: 'kept, and changed'.length + 'new'.length + 'during'.length });
        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('makes room in a full storage with what was removed as a whole, and then stores the rest', async t => {
        t.mock.method(console, 'warn', () => { });

        // (when the storage was full already at the start, the store could not mark the files as its own)
        for( const isFullAtTheStart of [false, true] ) {
            const directory = `/Kept${++directories}`;
            const database = databaseWith(directory, { Old: null, 'Old/film.bin': 'x'.repeat(800), Survey: null, 'Survey/data.csdb': 'x'.repeat(200) });

            database.storage.owner = 'the last visit';
            database.failure = isFullAtTheStart ? quotaExceeded() : null;

            const { store } = await keep(database, directory);

            database.failure = null;
            limitRoom(database, 1000);

            FS.writeFile(`${directory}/Survey/data.csdb`, 'y'.repeat(300));
            await assert.rejects(store.save(), { name: 'QuotaExceededError' });

            // the operator removes the other application
            FS.unlink(`${directory}/Old/film.bin`);
            FS.rmdir(`${directory}/Old`);
            store.noteRemoved([`${directory}/Old`]);

            await store.save();

            assert.equal(store.hasChanges, false);
            assert.deepEqual(stored({ database, directory }), { Survey: null, 'Survey/data.csdb': 'y'.repeat(300) });
            assertStored(FS, directory, database);
        }
    });

    it('removes nothing else from a full storage before the rest is stored, because files belong together', async () => {
        const directory = `/Kept${++directories}`;

        const database = databaseWith(directory, {
            'data.csdb': 'x'.repeat(500),
            'data.csdb-journal': 'x'.repeat(100),
            Survey: null,
            'Survey/cases.csdb': 'x'.repeat(400)
        });

        const { store } = await keep(database, directory);
        const before = stored({ database, directory });
        const room = limitRoom(database, 1000);

        // SQLite deletes its journal when it has written the data
        FS.writeFile(`${directory}/data.csdb`, 'y'.repeat(600));
        FS.unlink(`${directory}/data.csdb-journal`);

        // an application that was removed as a whole is there again, with its data
        FS.rename(`${directory}/Survey/cases.csdb`, `${directory}/kept.csdb`);
        FS.rmdir(`${directory}/Survey`);
        store.noteRemoved([`${directory}/Survey`]);
        FS.mkdir(`${directory}/Survey`);
        FS.rename(`${directory}/kept.csdb`, `${directory}/Survey/cases.csdb`);

        await assert.rejects(store.save(), { name: 'QuotaExceededError' });

        assert.deepEqual(stored({ database, directory }), before, 'the database is as it was');
        assert.equal(store.hasChanges, true);

        room.bytes = Infinity;
        await store.save();

        assertStored(FS, directory, database);
    });

    it('does not make room with an application that has taken the place of a removed one', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { Survey: null, 'Survey/data.csdb': 'x'.repeat(100) });
        const { store } = await keep(database, directory);

        FS.unlink(`${directory}/Survey/data.csdb`);
        FS.rmdir(`${directory}/Survey`);
        store.noteRemoved([`${directory}/Survey`]);
        await store.save();

        // it is installed again, and has cases
        FS.mkdir(`${directory}/Survey`);
        FS.writeFile(`${directory}/Survey/data.csdb`, 'y'.repeat(100));
        await store.save();

        const before = stored({ database, directory });

        // its directory has another name for a moment, and then there is no room for what it has
        limitRoom(database, 150);
        FS.rename(`${directory}/Survey`, `${directory}/Moved`);
        FS.writeFile(`${directory}/Moved/data.csdb`, 'z'.repeat(200));

        await assert.rejects(store.save(), { name: 'QuotaExceededError' });

        assert.deepEqual(stored({ database, directory }), before, 'the stored cases are gone');
        assert.equal(store.hasChanges, true);
    });

    it('makes room with what was removed as a whole while another save was on its way', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { Old: null, 'Old/film.bin': 'x'.repeat(800), 'data.csdb': 'x'.repeat(100) });
        const { store } = await keep(database, directory);

        limitRoom(database, 1000);

        FS.writeFile(`${directory}/data.csdb`, 'y'.repeat(100));

        const saving = store.save();

        // (too late for this save)
        FS.unlink(`${directory}/Old/film.bin`);
        FS.rmdir(`${directory}/Old`);
        store.noteRemoved([`${directory}/Old`]);

        await saving;
        assert.ok(database.entries.has(`${directory}/Old/film.bin`));

        FS.writeFile(`${directory}/data.csdb`, 'z'.repeat(300));
        await store.save();

        assertStored(FS, directory, database);
    });

    it('hands over what was removed as a whole: the next store makes room with it', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { Old: null, 'Old/film.bin': 'x'.repeat(800), 'data.csdb': 'x'.repeat(200) });
        const visit = await keep(database, directory);

        limitRoom(database, 1000);

        FS.unlink(`${directory}/Old/film.bin`);
        FS.rmdir(`${directory}/Old`);
        visit.store.noteRemoved([`${directory}/Old`]);

        // the engine fails before that is stored
        const { store: next } = await nextEngine(visit);

        FS.writeFile(`${directory}/data.csdb`, 'y'.repeat(300));
        await next.save();

        assertStored(FS, directory, database);
    });

    it('opens the database again when it was closed', async () => {
        const { store, database, directory } = await keep();

        store.close();

        assert.equal(database.isOpen, false);

        FS.writeFile(`${directory}/one.txt`, 'one');
        await store.save();

        assert.equal(text(database.entries.get(`${directory}/one.txt`).contents), 'one');
    });

    it('gives the next visit the files, with their contents, permissions and times', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        const big = new Uint8Array(1024 * 1024 + 17);

        for( let index = 0; index < big.length; ++index )
            big[index] = ( index * 31 + ( index >> 8 ) ) & 0xFF;

        FS.mkdirTree(`${directory}/app/data`);
        FS.mkdir(`${directory}/empty`);
        FS.writeFile(`${directory}/app/data/big.bin`, big);
        FS.writeFile(`${directory}/app/nothing.txt`, '');
        FS.writeFile(`${directory}/app/readonly.txt`, 'read me');
        FS.chmod(`${directory}/app/readonly.txt`, 0o444);
        FS.symlink('data/big.bin', `${directory}/app/link`);

        const then = Date.UTC(2021, 4, 6, 7, 8, 9);

        FS.utime(`${directory}/app/data/big.bin`, then, then);
        FS.utime(`${directory}/app/data`, then + 1000, then + 1000);

        await store.save();

        const { store: second } = await nextVisit(first);

        assert.equal(second.hasChanges, false, 'what was read is not written again');
        assert.deepEqual(second.unreadable, []);
        assert.deepEqual(await second.save(), { written: 0, removed: 0, bytes: 0 });

        assert.ok(Buffer.from(FS.readFile(`${directory}/app/data/big.bin`)).equals(Buffer.from(big)));
        assert.equal(FS.stat(`${directory}/app/nothing.txt`).size, 0);
        assert.equal(FS.readFile(`${directory}/app/readonly.txt`, { encoding: 'utf8' }), 'read me');
        assert.equal(FS.stat(`${directory}/app/readonly.txt`).mode & 0o777, 0o444);
        assert.equal(FS.readlink(`${directory}/app/link`), 'data/big.bin');
        assert.deepEqual(FS.readdir(`${directory}/empty`), ['.', '..']);

        assert.equal(FS.stat(`${directory}/app/data/big.bin`).mtime.getTime(), then);
        assert.equal(FS.stat(`${directory}/app/data`).mtime.getTime(), then + 1000);

        assertStored(FS, directory, database);

        // and what changes now is saved as before
        FS.writeFile(`${directory}/app/nothing.txt`, 'something');
        FS.unlink(`${directory}/app/link`);

        // (the file, and the directory that the link was in)
        assert.deepEqual(await second.save(), { written: 2, removed: 1, bytes: 9 });
        assertStored(FS, directory, database);
    });

    it('reads what Emscripten\'s IDBFS stored, which CSEntry Web used before', async () => {
        const database = memoryDatabase();
        const directory = `/Kept${++directories}`;
        const then = new Date(Date.UTC(2020, 0, 2, 3, 4, 5));

        // (IDBFS stored a file as a view of the buffer that the file had in memory)
        const buffer = new Uint8Array(64).fill(0x2E);
        buffer.set(new TextEncoder().encode('a case'));

        database.entries.set(`${directory}/csentry`, { timestamp: then, mode: 0o40777 });
        database.entries.set(`${directory}/csentry/Survey`, { timestamp: then, mode: 0o40777 });
        database.entries.set(`${directory}/csentry/Survey/Survey.csdb`, { timestamp: then, mode: 0o100666, contents: buffer.subarray(0, 6) });

        // a file whose directory has no record of its own
        database.entries.set(`${directory}/lost/found.txt`, { timestamp: then, mode: 0o100666, contents: new TextEncoder().encode('found') });

        // what belongs to another directory is not touched
        database.entries.set('/Other/file.txt', { timestamp: then, mode: 0o100666, contents: new Uint8Array(1) });

        const { store } = await keep(database, directory);

        assert.deepEqual(store.unreadable, []);
        assert.equal(FS.readFile(`${directory}/csentry/Survey/Survey.csdb`, { encoding: 'utf8' }), 'a case');
        assert.equal(FS.stat(`${directory}/csentry/Survey/Survey.csdb`).mtime.getTime(), then.getTime());
        assert.equal(FS.readFile(`${directory}/lost/found.txt`, { encoding: 'utf8' }), 'found');

        // only the directory that had no record is written
        assert.equal(store.hasChanges, true);
        await store.save();

        assert.deepEqual(database.writes, [{ puts: [`${directory}/lost`], removals: [] }]);
        assert.equal(database.entries.has('/Other/file.txt'), true);
    });

    it('leaves a record that it cannot use where it is, and reads the others', async () => {
        const database = memoryDatabase();
        const directory = `/Kept${++directories}`;
        const timestamp = new Date();

        database.entries.set(`${directory}/good.txt`, { timestamp, mode: 0o100666, contents: new TextEncoder().encode('good') });

        // a file inside something that is a file
        database.entries.set(`${directory}/thing`, { timestamp, mode: 0o100666, contents: new TextEncoder().encode('a file') });
        database.entries.set(`${directory}/thing/inside.txt`, { timestamp, mode: 0o100666, contents: new TextEncoder().encode('inside') });

        // something that is not a file
        database.entries.set(`${directory}/device`, { timestamp, mode: 0o20666 });

        const { store } = await keep(database, directory);

        assert.deepEqual(store.unreadable.map(record => record.path), [`${directory}/device`, `${directory}/thing/inside.txt`]);
        assert.equal(FS.readFile(`${directory}/good.txt`, { encoding: 'utf8' }), 'good');
        assert.equal(FS.readFile(`${directory}/thing`, { encoding: 'utf8' }), 'a file');

        FS.writeFile(`${directory}/good.txt`, 'better');
        await store.save();

        assert.deepEqual(database.writes, [{ puts: [`${directory}/good.txt`], removals: [] }]);
        assert.equal(database.entries.has(`${directory}/thing/inside.txt`), true);
        assert.equal(database.entries.has(`${directory}/device`), true);
    });

    it('reads the other files when the browser cannot deliver one of them, and leaves that one alone', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { app: null, 'app/app.pen': 'pen', 'app/data.csdb': 'cases', 'app/more.txt': 'more' });

        // (Chrome's words when the file in which it keeps a large record is gone)
        const lost = new Error('Data lost due to missing file. Affected record should be considered irrecoverable');

        database.undeliverable.set(`${directory}/app/data.csdb`, lost);

        const { store } = await keep(database, directory);

        assert.deepEqual(inMemory({ directory }), { app: null, 'app/app.pen': 'pen', 'app/more.txt': 'more' });
        assert.deepEqual(store.unreadable, [{ path: `${directory}/app/data.csdb`, error: lost }]);
        assert.equal(store.hasChanges, false);

        // what is written afterwards does not touch it ...
        FS.writeFile(`${directory}/app/more.txt`, 'and more');
        await store.save();

        assert.equal(database.entries.has(`${directory}/app/data.csdb`), true);
        assert.deepEqual(store.unreadable.map(({ path }) => path), [`${directory}/app/data.csdb`]);

        // ... until another file takes its place
        FS.writeFile(`${directory}/app/data.csdb`, 'new cases');
        await store.save();

        assert.deepEqual(store.unreadable, []);
        assert.equal(database.undeliverable.size, 0);
        assertStored(FS, directory, database);
    });

    it('removes what could not be read when it is told to, with everything under a directory', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { one: null, 'one/a.csdb': 'a', 'one/b.csdb': 'b', oneMore: null, 'oneMore/c.csdb': 'c' });

        for( const name of ['one/a.csdb', 'oneMore/c.csdb'] )
            database.undeliverable.set(`${directory}/${name}`, new Error('damaged'));

        const { store } = await keep(database, directory);

        assert.deepEqual(store.unreadableUnder(`${directory}/one`).map(({ path }) => path), [`${directory}/one/a.csdb`]);

        store.discardUnreadable(`${directory}/two`);

        assert.equal(store.hasChanges, false, 'there is nothing to remove');

        store.discardUnreadable(`${directory}/one`);

        assert.equal(store.hasChanges, true);
        assert.deepEqual(store.unreadable.map(({ path }) => path), [`${directory}/oneMore/c.csdb`]);

        assert.deepEqual(await store.save(), { written: 0, removed: 1, bytes: 0 });
        assert.deepEqual(stored({ database, directory }), { one: null, 'one/b.csdb': 'b', oneMore: null, 'oneMore/c.csdb': 'c' });
    });

    it('reads a file that is stored under two spellings once, the newest one, and removes the other', async () => {
        assertCapitalsDoNotMatter();

        const directory = `/Kept${++directories}`;
        const then = Date.UTC(2022, 0, 1);

        // what IDBFS stored when an application was removed as "SURVEY" and installed again
        const database = databaseWith(directory, {
            SURVEY: null,
            'SURVEY/Data.csdb': record('old', then),
            'SURVEY/only.txt': 'only here',
            Survey: null,
            'Survey/DATA.CSDB': record('new', then + 1000)
        });

        const first = await keep(database, directory);
        const { store } = first;

        assert.deepEqual(store.unreadable, []);
        assert.deepEqual(inMemory(first), { SURVEY: null, 'SURVEY/DATA.CSDB': 'new', 'SURVEY/only.txt': 'only here' });

        // the next save puts the database right
        assert.equal(store.hasChanges, true);
        await store.save();
        assert.equal(store.hasChanges, false);

        assert.deepEqual(stored(first), inMemory(first));
        assertStored(FS, directory, database);

        // and what is removed then stays away
        FS.unlink(`${directory}/survey/data.csdb`);
        FS.unlink(`${directory}/survey/only.txt`);
        FS.rmdir(`${directory}/survey`);
        await store.save();

        assert.deepEqual(stored(first), { });
        assert.deepEqual(inMemory(await nextVisit(first)), { });
    });

    it('leaves a file alone whose name, with other capitals, is that of a directory', async () => {
        assertCapitalsDoNotMatter();

        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { DATA: null, 'DATA/one.txt': 'one', data: 'a file' });
        const visit = await keep(database, directory);

        assert.deepEqual(inMemory(visit), { DATA: null, 'DATA/one.txt': 'one' });
        assert.deepEqual(visit.store.unreadable.map(({ path }) => path), [`${directory}/data`]);

        FS.writeFile(`${directory}/DATA/one.txt`, 'one, again');
        await visit.store.save();

        assert.deepEqual(stored(visit), { DATA: null, 'DATA/one.txt': 'one, again', data: 'a file' });
    });

    it('reads the files of a directory that may not be written to', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.mkdir(`${directory}/fixed`);
        FS.writeFile(`${directory}/fixed/one.txt`, 'one');
        FS.chmod(`${directory}/fixed`, 0o555);
        await store.save();

        const { store: second } = await nextVisit(first);

        assert.deepEqual(second.unreadable, []);
        assert.equal(second.hasChanges, false);
        assert.equal(FS.stat(`${directory}/fixed`).mode & 0o777, 0o555);
        assert.equal(FS.readFile(`${directory}/fixed/one.txt`, { encoding: 'utf8' }), 'one');
        assertStored(FS, directory, database);
    });

    it('makes one save at a time, so that two calls leave what one would', async () => {
        const { store, database, directory } = await keep();

        database.delay = 20;

        FS.writeFile(`${directory}/one.txt`, 'one');

        const first = store.save();

        // the database does not have one.txt yet
        FS.unlink(`${directory}/one.txt`);
        FS.writeFile(`${directory}/two.txt`, 'two');

        const second = store.save();
        const third = store.save();

        await Promise.all([first, second, third]);

        assert.equal(store.hasChanges, false);
        assert.deepEqual(stored({ database, directory }), { 'two.txt': 'two' });

        // a refused save does not keep the next one from being made
        database.failure = quotaExceeded();
        FS.writeFile(`${directory}/three.txt`, 'three');

        const refused = assert.rejects(store.save(), { name: 'QuotaExceededError' });

        database.failure = null;

        await Promise.all([refused, store.save()]);

        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('writes nothing once another store has taken over the files', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.writeFile(`${directory}/one.txt`, 'one');
        await store.save();

        // a second page: the same files, another connection to them
        const other = `/Kept${++directories}`;
        const otherDatabase = memoryDatabase(database.storage);

        FS.mkdir(other);

        const otherStore = new FileStore(session.module, other, otherDatabase);

        await otherStore.mount();

        FS.writeFile(`${directory}/one.txt`, 'what the first page has');

        await assert.rejects(store.save(), FilesTakenOverError);
        await assert.rejects(store.save(), { name: 'FilesTakenOverError', message: 'Another tab or window of this browser works with the files now.' });

        assert.deepEqual(stored(first), { 'one.txt': 'one' });
        assert.equal(store.hasChanges, true);

        // the second one saves
        FS.writeFile(`${other}/two.txt`, 'two');
        await otherStore.save();

        assert.equal(text(database.entries.get(`${other}/two.txt`).contents), 'two');
    });

    it('has what another store wrote at the last moment before the files became its own', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.writeFile(`${directory}/one.txt`, 'one');
        await store.save();
        FS.writeFile(`${directory}/one.txt`, 'one, at the last moment');

        // the first page is still able to save while the second one opens the database, and until it has marked it
        const second = memoryDatabase(database.storage);
        const { claim } = second;

        second.claim = async owner => {
            await store.save();
            await claim(owner);
        };

        FS.unmount(directory);
        await keep(second, directory);

        assert.deepEqual(inMemory({ directory }), { 'one.txt': 'one, at the last moment' });
        assertStored(FS, directory, second);
    });

    it('works with a database that could not be marked as its own when it was opened', async t => {
        const warnings = t.mock.method(console, 'warn', () => { });

        // (every visit leaves its name in the database; only one of IDBFS has none)
        for( const lastOwner of ['the last visit', undefined] ) {
            const directory = `/Kept${++directories}`;
            const database = databaseWith(directory, { 'one.txt': 'one' });

            database.storage.owner = lastOwner;
            database.failure = quotaExceeded();
            warnings.mock.resetCalls();

            const { store } = await keep(database, directory);

            assert.equal(warnings.mock.callCount(), 1);
            assert.deepEqual(inMemory({ directory }), { 'one.txt': 'one' });
            assert.equal(database.owner, lastOwner);

            database.failure = null;

            FS.writeFile(`${directory}/two.txt`, 'two');
            await store.save();

            assert.notEqual(database.owner, lastOwner);
            assert.deepEqual(stored({ database, directory }), { 'one.txt': 'one', 'two.txt': 'two' });

            // from now on it notices another one
            await memoryDatabase(database.storage).claim('another store');

            FS.writeFile(`${directory}/two.txt`, 'two, again');
            await assert.rejects(store.save(), FilesTakenOverError);
        }
    });

    it('stores everything when the browser empties a storage that it could not mark as its own', async t => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { Survey: null, 'Survey/data.csdb': 'cases', 'note.txt': 'note' });

        t.mock.method(console, 'warn', () => { });

        // the storage was full before the page was opened, and what is entered now does not fit either
        database.storage.owner = 'the last visit';
        database.failure = quotaExceeded();

        const { store } = await keep(database, directory);

        FS.writeFile(`${directory}/note.txt`, 'note, again');
        await assert.rejects(store.save(), { name: 'QuotaExceededError' });

        // the operator makes room by clearing the data of the site: what was read at the start is gone too
        database.clear();
        database.failure = null;

        await store.save();

        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('also removes what was deleted when it cannot say whether its storage is still the same one', async t => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { 'one.txt': 'one', 'two.txt': 'two' });

        t.mock.method(console, 'warn', () => { });

        database.storage.owner = 'the last visit';
        database.failure = quotaExceeded();

        const { store } = await keep(database, directory);

        // the browser closes the database, which is not emptied and has no mark of this store
        database.failure = null;
        database.isOpen = false;
        FS.unlink(`${directory}/two.txt`);

        await store.save();

        assert.deepEqual(stored({ database, directory }), { 'one.txt': 'one' });
        assertStored(FS, directory, database);
    });

    it('stores everything again when the browser has emptied its storage', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        let restored = 0;
        store.onRestored = () => ++restored;

        FS.mkdirTree(`${directory}/one/data`);
        FS.writeFile(`${directory}/one/data/a.csdb`, 'a');
        FS.writeFile(`${directory}/two.txt`, 'two');
        await store.save();

        assert.equal(store.hasChanges, false);

        // the operator clears the data of the site: the database is closed, and the next one is empty
        database.clear();

        assert.equal(store.hasChanges, true, 'nothing of it is stored any more');

        assert.deepEqual(await store.save(), { written: 4, removed: 0, bytes: 4 });

        assert.equal(restored, 1);
        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);

        // the same while the connection stays open, with a file that was deleted in between, and with a
        // browser that refuses at first
        database.clear();
        database.isOpen = true;

        FS.unlink(`${directory}/two.txt`);
        FS.writeFile(`${directory}/one/data/a.csdb`, 'a, again');

        database.failure = quotaExceeded();

        await assert.rejects(store.save(), { name: 'QuotaExceededError' });

        assert.equal(restored, 1);
        assert.equal(store.hasChanges, true);

        database.failure = null;
        await store.save();

        assert.equal(restored, 2);
        assert.equal(store.hasChanges, false);
        assertStored(FS, directory, database);

        // what is saved after that is again only what changed
        FS.writeFile(`${directory}/one/data/a.csdb`, 'a, for the last time');
        assert.deepEqual(await store.save(), { written: 1, removed: 0, bytes: 20 });
        assert.equal(restored, 2);
    });

    it('still has everything to save when the browser has emptied its storage and then refuses the files', async () => {
        const visit = await keep();
        const { store, database, directory } = visit;

        let restored = 0;
        store.onRestored = () => ++restored;

        FS.mkdir(`${directory}/Survey`);
        FS.writeFile(`${directory}/Survey/data.csdb`, 'cases');
        FS.writeFile(`${directory}/note.txt`, 'note');
        await store.save();

        // Nothing changes in memory from here on. There is less room than before, and the browser finds that out
        // after it has seen that its storage is empty, or before.
        for( const refuse of [() => { database.capacity = 3; }, () => { database.failure = quotaExceeded(); }] ) {
            const restoredBefore = restored;

            database.clear();
            refuse();

            for( const attempt of ['first', 'second'] ) {
                await assert.rejects(store.save(), { name: 'QuotaExceededError' });
                assert.equal(store.hasChanges, true, `nothing is stored after the ${attempt} attempt, and that is not forgotten`);
            }

            assert.deepEqual(stored(visit), { });
            assert.equal(restored, restoredBefore);

            database.capacity = Infinity;
            database.failure = null;

            await store.save();

            assert.equal(store.hasChanges, false);
            assert.equal(restored, restoredBefore + 1);
            assertStored(FS, directory, database);
        }
    });

    it('forgets which files it could not read when the browser has emptied its storage', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { 'one.txt': 'one', 'lost.csdb': 'lost' });

        database.undeliverable.set(`${directory}/lost.csdb`, new Error('damaged'));

        const { store } = await keep(database, directory);

        assert.equal(store.unreadable.length, 1);

        database.clear();
        await store.save();

        assert.deepEqual(store.unreadable, [], 'the browser has no such file any more');
        assertStored(FS, directory, database);
    });

    it('does not take the files from another store that has filled the emptied storage', async () => {
        const { store, database, directory } = await keep();
        const { write } = database;
        const fill = () => memoryDatabase(database.storage).claim('another store');

        FS.writeFile(`${directory}/one.txt`, 'one');
        await store.save();

        // the other one is there before this one looks ...
        database.clear();
        await fill();
        await assert.rejects(store.save(), FilesTakenOverError);

        // ... or when it has just seen that everything is gone, and is about to store it again
        database.clear();
        database.write = (...parameters) => {
            database.write = write;
            return write(...parameters).finally(fill);
        };
        await assert.rejects(store.save(), FilesTakenOverError);

        assert.deepEqual(stored({ database, directory }), { });
    });

    it('hands its files over to another store, with what the database does not have yet', async () => {
        const first = await keep();
        const { store, database, directory } = first;
        const then = Date.UTC(2021, 4, 6);

        FS.mkdirTree(`${directory}/app`);
        FS.writeFile(`${directory}/app/kept.txt`, 'kept');
        FS.chmod(`${directory}/app/kept.txt`, 0o444);
        FS.utime(`${directory}/app/kept.txt`, then, then);
        FS.writeFile(`${directory}/app/changed.txt`, 'before');
        FS.writeFile(`${directory}/app/deleted.txt`, 'deleted');
        FS.writeFile(`${directory}/app/grown.txt`, 'grown');
        await store.save();

        // the browser refuses, and the operator goes on working
        database.failure = quotaExceeded();

        FS.writeFile(`${directory}/app/changed.txt`, 'after');
        FS.writeFile(`${directory}/app/new.txt`, 'new');
        FS.unlink(`${directory}/app/deleted.txt`);
        await assert.rejects(store.save());

        const before = inMemory(first);
        const stream = FS.open(`${directory}/app/grown.txt`, 'r+');
        const { store: second } = await nextEngine(first);

        // (what is left of the old engine writes into a file: that is not in the files of the new one)
        FS.write(stream, Buffer.from('GROWN'), 0, 5, 0);
        FS.close(stream);

        assert.deepEqual(inMemory(first), before);
        assert.equal(FS.stat(`${directory}/app/kept.txt`).mode & 0o777, 0o444);
        assert.equal(FS.stat(`${directory}/app/kept.txt`).mtime.getTime(), then);

        assert.equal(second.hasChanges, true);
        await assert.rejects(second.save(), { name: 'QuotaExceededError' });

        database.failure = null;

        // only what the database does not have is written, and it is still the same store for the database
        const { puts, removals } = ( await second.save(), database.writes.at(-1) );

        assert.deepEqual(puts.sort(), [`${directory}/app`, `${directory}/app/changed.txt`, `${directory}/app/new.txt`]);
        assert.deepEqual(removals, [`${directory}/app/deleted.txt`]);
        assert.equal(second.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('hands over a save that has not been answered: the next store writes it again', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.writeFile(`${directory}/one.txt`, 'one');
        FS.writeFile(`${directory}/two.txt`, 'two');
        await store.save();

        database.silent = true;

        FS.writeFile(`${directory}/one.txt`, 'one, again');
        FS.unlink(`${directory}/two.txt`);

        const unanswered = store.save();

        await onItsWay();

        assert.equal(store.bytesOnTheirWay, 'one, again'.length);

        const { store: second } = await nextEngine(first);

        assert.equal(second.hasChanges, true);

        const saved = second.save();

        await onItsWay();

        database.silent = false;

        await Promise.all([unanswered, saved]);

        assert.deepEqual(database.writes.at(-1), { puts: [`${directory}/one.txt`], removals: [`${directory}/two.txt`] });
        assert.equal(second.hasChanges, false);
        assertStored(FS, directory, database);
    });

    it('hands over a save that has not been answered: a file that was deleted since then does not come back', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        database.silent = true;
        FS.writeFile(`${directory}/new.txt`, 'new');

        const unanswered = store.save();

        await onItsWay();
        FS.unlink(`${directory}/new.txt`);

        const { store: second } = await nextEngine(first);
        const saved = second.save();

        await onItsWay();
        database.silent = false;
        await Promise.all([unanswered, saved]);

        assert.equal(second.hasChanges, false);
        assert.deepEqual(stored(first), { });
    });

    it('hands over a save that has not been answered: what was moved away then, and is back, stays', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.mkdir(`${directory}/Survey`);
        FS.writeFile(`${directory}/Survey/data.csdb`, 'cases');
        await store.save();

        database.silent = true;
        FS.rename(`${directory}/Survey`, `${directory}/Elsewhere`);

        const unanswered = store.save();

        await onItsWay();
        FS.rename(`${directory}/Elsewhere`, `${directory}/Survey`);

        const { store: second } = await nextEngine(first);
        const saved = second.save();

        await onItsWay();
        database.silent = false;
        await Promise.all([unanswered, saved]);

        assert.equal(second.hasChanges, false);
        assert.deepEqual(stored(first), { Survey: null, 'Survey/data.csdb': 'cases' });
        assertStored(FS, directory, database);
    });

    it('writes nothing any more once it has handed over its files', async () => {
        const first = await keep();
        const { store, database, directory } = first;
        const file = `${directory}/one.txt`;

        FS.writeFile(file, 'one');
        await store.save();

        const stream = FS.open(file, 'r+');

        // the storage was emptied, and the store does not know it yet: it would write all of its files then
        database.clear();
        database.silent = true;

        const unanswered = assert.rejects(store.save(), { message: 'Another engine works with the files now.' });

        await onItsWay();

        const { store: second } = await nextEngine(first);

        // (what is left of the old engine writes into one of its files)
        FS.write(stream, Buffer.from('ONE'), 0, 3, 0);
        FS.close(stream);

        const writes = database.writes.length;

        database.silent = false;
        await unanswered;
        await assert.rejects(store.save(), { message: 'Another engine works with the files now.' });

        assert.equal(database.writes.length, writes);

        // everything is still to be stored, and the next one does that
        assert.equal(second.hasChanges, true);
        await second.save();

        assert.deepEqual(stored(first), { 'one.txt': 'one' });
        assertStored(FS, directory, database);
    });

    it('hands over whose the database is: the next store writes nothing when another page has taken the files', async () => {
        const first = await keep();
        const { store, database, directory } = first;

        FS.writeFile(`${directory}/one.txt`, 'one');
        await store.save();

        const { store: second } = await nextEngine(first);

        await memoryDatabase(database.storage).claim('another page');

        FS.writeFile(`${directory}/one.txt`, 'one, of the next engine');
        await assert.rejects(second.save(), FilesTakenOverError);

        assert.deepEqual(stored(first), { 'one.txt': 'one' });
    });

    it('hands over what could not be read', async () => {
        const directory = `/Kept${++directories}`;
        const database = databaseWith(directory, { 'one.txt': 'one', 'lost.csdb': 'lost' });

        database.undeliverable.set(`${directory}/lost.csdb`, new Error('damaged'));

        const { store: second } = await nextEngine(await keep(database, directory));

        assert.equal(second.hasChanges, false);
        assert.deepEqual(second.unreadable.map(({ path }) => path), [`${directory}/lost.csdb`]);

        FS.writeFile(`${directory}/one.txt`, 'one, again');
        await second.save();

        assert.deepEqual(stored({ database, directory }), { 'lost.csdb': 'lost', 'one.txt': 'one, again' });
    });

    it('has the same files in memory, in the database and at the next visit after any series of changes', async t => {
        answerAtOnce(t);

        let visit = await keep();
        const { database, directory } = visit;
        const random = randomNumbers(20261228);
        const names = ['a', 'A', 'b', 'data.csdb', 'DATA.CSDB', 'c.tmp'];

        const anyPath = () => {
            let path = directory;

            for( let depth = 1 + random(3); depth > 0; --depth )
                path += `/${names[random(names.length)]}`;

            return path;
        };

        let saves = 0;
        let visits = 0;

        for( let step = 0; step < 4000; ++step ) {
            try {
                switch( random(12) ) {
                    case 0:
                    case 1:
                    case 2:
                        FS.writeFile(anyPath(), `content ${step}`.repeat(1 + random(20)));
                        break;

                    case 3: {
                        const stream = FS.open(anyPath(), 'r+');
                        FS.write(stream, Buffer.from(`${step}`), 0, String(step).length, random(30));
                        FS.close(stream);
                        break;
                    }

                    case 4:
                        FS.mkdir(anyPath());
                        break;

                    case 5:
                        FS.unlink(anyPath());
                        break;

                    case 6:
                        FS.rmdir(anyPath());
                        break;

                    case 7:
                    case 8:
                        FS.rename(anyPath(), anyPath());
                        break;

                    case 9:
                        FS.truncate(anyPath(), random(40));
                        break;

                    case 10: {
                        // (sometimes the browser refuses)
                        database.failure = random(4) ? null : quotaExceeded();
                        await visit.store.save().then(() => {
                            ++saves;
                            assertStored(FS, directory, database);
                        }, error => assert.equal(error.name, 'QuotaExceededError'));
                        database.failure = null;
                        break;
                    }

                    case 11:
                        if( random(5) )
                            break;

                        await visit.store.save();

                        {
                            const before = inMemory(visit);

                            visit = await nextVisit(visit);
                            ++visits;

                            assert.deepEqual(inMemory(visit), before);
                            assert.equal(visit.store.hasChanges, false);
                            assert.deepEqual(visit.store.unreadable, []);
                        }

                        break;
                }
            }

            catch( error ) {
                // (most of the names do not exist, or are a directory where a file is wanted)
                if( error?.name !== 'ErrnoError' )
                    throw error;
            }

            if( !visit.store.hasChanges )
                assert.deepEqual(stored(visit), inMemory(visit), `step ${step}`);
        }

        assert.ok(saves > 100 && visits > 20, `${saves} saves, ${visits} visits`);
    });

    it('stores what is in memory after any series of engines that fail and browsers that refuse, do not answer or lose everything', async t => {
        answerAtOnce(t);

        let visit = await keep();
        const { database, directory } = visit;
        const room = limitRoom(database, Infinity);
        const random = randomNumbers(20261229);
        const names = ['a', 'A', 'b', 'c'];
        const pick = list => list[random(list.length)];
        const anyPath = () => `${directory}/${pick(names)}${random(2) ? `/${pick(names)}` : ''}`;

        // what has happened since the storage was last seen to be right: it is what one needs to know when it is wrong
        let log = [];
        let saves = [];
        let lastMove = null;

        const counts = { refused: 0, unanswered: 0, emptied: 0, engines: 0, removals: 0, checks: 0 };

        const save = () => saves.push(visit.store.save().then(() => log.push('(stored)'), error => {
            ++counts.refused;
            log.push(`(${error.name}: ${error.message})`);
        }));

        const changes = [
            ...Array(3).fill(step => {
                const path = anyPath();
                log.push(`write ${path}`);
                FS.writeFile(path, `${step} `.repeat(1 + random(20)));
            }),

            () => {
                const path = anyPath();
                log.push(`make the directory ${path}`);
                FS.mkdir(path);
            },

            () => {
                const path = anyPath();
                log.push(`delete ${path}`);
                FS.unlink(path);
            },

            // (what was moved is often moved back)
            ...Array(3).fill(() => {
                const move = ( lastMove && random(2) ) ? [lastMove[1], lastMove[0]] : [anyPath(), anyPath()];
                log.push(`move ${move[0]} to ${move[1]}`);
                FS.rename(...move);
                lastMove = move;
            }),

            // an application is removed with its data
            () => {
                const applications = FS.readdir(directory).filter(name => !name.startsWith('.') && FS.isDir(FS.lstat(`${directory}/${name}`).mode));

                if( applications.length > 0 ) {
                    const path = `${directory}/${pick(applications)}`;
                    log.push(`remove ${path} as a whole`);
                    session.remove(path);
                    visit.store.noteRemoved([path]);
                    ++counts.removals;
                }
            }
        ];

        const events = [
            ...Array(4).fill(() => {
                log.push('save');
                save();
            }),

            () => {
                log.push('the browser does not answer');
                database.silent = true;
                ++counts.unanswered;
            },

            ...Array(2).fill(() => {
                room.bytes = random(120);
                log.push(`the storage has room for ${room.bytes} bytes`);
            }),

            () => {
                log.push('the storage is emptied');
                database.clear();
                ++counts.emptied;
            },

            async () => {
                log.push('the engine fails');

                const before = inMemory(visit);

                visit = await nextEngine(visit);
                ++counts.engines;

                assert.deepEqual(inMemory(visit), before, 'the next engine has the files');
            }
        ];

        for( let round = 0; round < 800; ++round ) {
            for( let step = 0; step < 12; ++step ) {
                try {
                    await pick(random(3) ? changes : events)(step);
                }

                catch( error ) {
                    // (most of the names do not exist, or are a directory where a file is wanted)
                    if( error?.name !== 'ErrnoError' )
                        throw error;

                    log.push('(that is not possible)');
                }
            }

            // the browser is well again, and answers everything that it was asked
            database.silent = false;
            room.bytes = Infinity;

            await Promise.all(saves);
            await visit.store.save();

            assert.equal(visit.store.hasChanges, false);
            assert.deepEqual(stored(visit), inMemory(visit), `what was stored after this: ${log.join('; ')}`);

            ++counts.checks;
            log = [];
            saves = [];

            if( random(4) === 0 ) {
                const before = inMemory(visit);

                visit = await nextVisit(visit);
                assert.deepEqual(inMemory(visit), before, 'the next visit has the files');
            }
        }

        assert.ok(Object.values(counts).every(count => count > 100), `everything has happened often: ${JSON.stringify(counts)}`);
    });
});
