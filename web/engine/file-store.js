/**
 * The engine's files, kept in the browser's storage.
 *
 * The engine works on files in memory. This module keeps one directory of them (/CSPro: the
 * applications and their data) in an IndexedDB database, so that they are there again at the next
 * visit:
 *
 *     const store = new FileStore(module, '/CSPro');
 *     await store.mount();          // the files of the last visit are in the directory
 *     ...
 *     if( store.hasChanges )
 *         await store.save();       // everything that changed is in the database
 *
 * A SAVE IS ONE MOMENT, AND ALL OR NOTHING
 *
 * save looks at the files at one instant, without the engine running in between, and writes what
 * changed since the last save in ONE transaction: the database holds either the files as they were
 * before, or as they were at that instant, never something in between. That is what makes it safe
 * to save at any time, even while the engine is in the middle of something. SQLite, which the
 * engine uses for the data, keeps two files in step (the data and a journal that can undo an
 * unfinished change); a copy of both taken at the same instant is always one that SQLite can open
 * correctly, and a copy of only one of them is not.
 *
 * WHAT CHANGED
 *
 * The store notices every change itself: the directory is mounted with a file system that is the
 * engine's memory file system (Emscripten's MEMFS) plus a note of each write. The time of a file is
 * not used for this: two writes in the same millisecond would look like one.
 *
 * ONE STORE AT A TIME WORKS WITH THE DATABASE
 *
 * A store writes what changed in ITS memory since ITS last save, so two pages that work with the
 * same database would overwrite each other's files. The page keeps a second one from starting (see
 * files-lock.js), and the store makes sure by itself: mount writes a record that says that the
 * database is now this store's, and every save looks at that record first, in the same transaction.
 * When it is another store's, nothing is written and save fails with a FilesTakenOverError.
 *
 * When the record is not there, the database was emptied while the page was open (the operator
 * cleared the site's data, for example). Everything is still in memory then, and the save writes
 * all of it, not only what changed.
 *
 * WHEN THE STORAGE IS FULL
 *
 * The browser refuses a save as a whole, and with it the removals that would make room. So what was
 * removed as a whole (an application with its data: see noteRemoved) is then removed in a transaction
 * of its own, and the rest is tried again. Nothing else is stored in two steps, because the files of
 * one application belong together.
 *
 * CAPITALS AND SMALL LETTERS
 *
 * CSEntry Web's engine is built so that its file system takes "Data.csdb" and "DATA.CSDB" for the
 * same file (CSPro comes from Windows). Emscripten's memory file system then finds a file under any
 * spelling, but takes it out of the list of its directory only under the spelling that it is given:
 * a file made as "Data.csdb" and deleted as "DATA.CSDB" would stay in the list, and would be saved
 * and be there again at the next visit. The file system of this module takes it out of the list.
 *
 * THE DATABASE
 *
 * It is the one that Emscripten's IDBFS made (CSEntry Web used IDBFS before), so the files of
 * earlier visits are read as they are: one record for each file or directory, with its path as the
 * key and { timestamp, mode, contents } as the value.
 */

const DATABASE_VERSION = 21;
const STORE_NAME = 'FILE_DATA';

// The key of the record that says whose the database is. It is outside the directory that is kept,
// so it is not one of the files, and it has no timestamp, so IDBFS does not see it either.
const OWNER_KEY = 'csentry-web/owner';

/** Another store works with the files now: another tab, or a page that was opened later. */
export class FilesTakenOverError extends Error {
    constructor() {
        super('Another tab or window of this browser works with the files now.');
        this.name = 'FilesTakenOverError';
    }
}

/** The database is not the one that this store wrote: it was emptied. (save deals with it itself.) */
export class FilesLostError extends Error {
    constructor() {
        super('The stored files are gone.');
        this.name = 'FilesLostError';
    }
}

/**
 * Why the browser does not open a database, for the operator: when it is set not to let this site save anything, what helps;
 * otherwise what the browser itself says.
 * @param {Error|null} error the error of the browser
 * @param {string} otherwise what is said when it gives none
 */
export function refusalOfBrowser(error, otherwise) {
    if( !error )
        return new Error(otherwise);

    // (Chrome says that the user denied it, also when the one who looks after the computer has set it so)
    if( error.name !== 'SecurityError' && error.name !== 'NotAllowedError' && !/\b(denied|permission)\b/i.test(error.message) )
        return error;

    return new Error('This browser is set not to let CSEntry Web save anything on this device, so applications and cases could not be kept. ' +
                     `Allow this address to save data (site data, cookies) in the settings of the browser, and load the page again. (${error.message})`, { cause: error });
}

export class FileStore {
    /**
     * @param {object} module the engine's module (its FS and MEMFS are used)
     * @param {string} directory the directory of the engine's file system that is kept, "/CSPro"
     * @param {object} [database] where the files are kept: indexedDatabase(directory) by default;
     *        memoryDatabase() keeps them in memory (the tests use it)
     */
    constructor(module, directory, database = indexedDatabase(directory)) {
        this.module = module;
        this.directory = directory;
        this.database = database;

        this._root = null;

        // every change gets the next number; a file knows the number of its last change (csChange)
        // and the number that its copy in the database has (csSaved)
        this._changes = 0;
        this._savedChanges = 0;

        // whether the database may be another one than the one that this store wrote: it was opened
        // again, and no save has succeeded since
        this._isUncertain = false;

        // What the database holds: path -> node. A path without a node (null) is a record that is not
        // the record of a file as it is now: the next save removes it, or writes it again.
        this._saved = new Map();

        // the save that is on its way, and the paths that it writes or removes
        this._saving = null;
        this._onTheirWay = new Set();

        // what was removed as a whole, and may still be in the database: paths (see noteRemoved)
        this._removed = new Set();

        // whether another store has the files now (see handOver)
        this._isHandedOver = false;

        // who this store is, and whether the database knows it
        this._owner = randomName();
        this._isOwner = false;

        /** How long the last save took, in milliseconds. */
        this.lastSaveDuration = 0;

        /** The size of what the save that is on its way writes, in bytes. */
        this.bytesOnTheirWay = 0;

        /**
         * What the database holds that could not be put into the directory: [{ path, error }]. It is
         * left in the database as it is.
         */
        this.unreadable = [];

        /** Called after a save that found the database emptied and wrote everything again. */
        this.onRestored = null;

        // whether the engine's file system takes "A" and "a" for the same name
        this._ignoresCase = false;
    }

    /** Whether something is not in the database: it changed, or the browser took the database away. */
    get hasChanges() {
        return this._changes !== this._savedChanges || this._isUncertain || ( this._root !== null && !this.database.isOpen );
    }

    /**
     * Puts the files of the database into the directory and starts to follow what changes there.
     *
     * @param {object} [handedOver] the files of another store (its handOver) with which this one goes
     *        on: they are taken from there and not from the database
     */
    async mount(handedOver = null) {
        const { FS } = this.module;

        let entries;

        if( handedOver ) {
            this._owner = handedOver.owner;
            this._isOwner = handedOver.isOwner;
            this._isUncertain = handedOver.isUncertain;
            this._removed = new Set(handedOver.removed);
            this.lastSaveDuration = handedOver.lastSaveDuration;
            this.unreadable = handedOver.unreadable;

            entries = handedOver.entries;
        }

        else {
            await this.database.open();

            // from here on no other store changes what is read next
            try {
                await this.database.claim(this._owner);
                this._isOwner = true;
            }

            catch( error ) {
                // (the storage can be so full that not even this fits; the files can be read all the
                // same, and the first save that succeeds writes the record)
                console.warn('The storage of the files could not be marked as in use:', error);
            }

            const isOurs = path => typeof path === 'string' && path.startsWith(`${this.directory}/`);
            const stored = await this.database.readAll();

            entries = new Map([...stored.entries].filter(([path]) => isOurs(path)));
            this.unreadable = stored.unreadable.filter(({ path }) => isOurs(path));
        }

        FS.mkdirTree(this.directory);
        FS.mount(this._createFileSystem(), { }, this.directory);

        this._root = FS.lookupPath(this.directory).node;
        this._ignoresCase = this._findWhetherCaseIsIgnored();

        this._saved = new Map();
        this._create(this._arrange(entries), this.directory);

        if( handedOver ) {
            for( const path of handedOver.unsaved )
                this._saved.set(path, null);
        }

        // what was read is what the database has ...
        this._savedChanges = this._changes;

        // ... unless something is to be put right, which the next save does: a record that is not (or
        // not under the right name) the record of a file, and a file or directory without a record
        let isDifferent = [...this._saved.values()].includes(null);

        this._walk((node, path) => {
            isDifferent ||= !this._isSaved(node, path);
        });

        if( isDifferent )
            ++this._changes;
    }

    /**
     * Writes what changed to the database. The files are looked at now, before this function returns
     * (unless the database has to be opened again, or another save is on its way: then as soon as
     * that is over). The promise resolves when the database has them, and rejects when the browser
     * refused (the storage is full, for example): the database is then as it was, and what changed
     * is still to be saved.
     *
     * @returns {Promise<{ written: number, removed: number, bytes: number }>}
     */
    save() {
        // one save at a time: the next one starts from what this one has stored
        if( this._saving )
            return this._saving.then(() => this.save(), () => this.save());

        const saving = this._save();
        const over = () => { this._saving = null; };

        this._saving = saving;
        saving.then(over, over);

        return saving;
    }

    async _save() {
        if( !this.database.isOpen ) {
            await this.database.open();

            // (it may be another database than before)
            this._isUncertain = true;
        }

        // (where this store's record never was, its absence does not tell that the database was emptied)
        if( this._isUncertain && !this._isOwner )
            this._forgetWhatIsStored();

        const expected = this._isOwner ? 'mine' : 'any';

        try {
            return await this._write(expected);
        }

        catch( error ) {
            // (see WHEN THE STORAGE IS FULL)
            if( error?.name === 'QuotaExceededError' && await this._writeRemovals(expected) )
                return this._write(expected);

            if( !( error instanceof FilesLostError ) )
                throw error;
        }

        // The database was emptied. All the files are in memory: they are written again, now or, when the
        // browser refuses that, by the next save that it accepts.
        this._isUncertain = true;
        this._forgetWhatIsStored();
        this.unreadable = [];

        const result = await this._write('none');

        this.onRestored?.();

        return result;
    }

    /** Has the next save write every file, and remove every other record that the database had. */
    _forgetWhatIsStored() {
        for( const path of this._saved.keys() )
            this._saved.set(path, null);
    }

    /**
     * To be told when files or directories were removed as a whole that no other file belongs to: an
     * application with its data. (See WHEN THE STORAGE IS FULL. The next save removes them in any case.)
     * @param {string[]} paths
     */
    noteRemoved(paths) {
        for( const path of paths )
            this._removed.add(path);
    }

    /**
     * Removes from the database what was removed as a whole, and nothing else.
     * @returns {Promise<boolean>} whether the database had something of it
     */
    async _writeRemovals(expected) {
        if( this._removed.size === 0 || this._isUncertain )
            return false;

        // (what was made again since is not gone as a whole any more)
        const gone = new Set(this._removed);

        this._walk((node, path) => {
            for( const root of gone ) {
                if( this._isAt(path, root) )
                    gone.delete(root);
            }
        });

        const removals = [...this._saved.keys()].filter(path => [...gone].some(root => this._isAt(path, root)));

        if( removals.length === 0 )
            return false;

        // (the record that says whose the database is may not fit either: it stays as it is)
        await this.database.write([], removals, { owner: ( expected === 'mine' ) ? this._owner : null, expected });

        for( const path of removals )
            this._saved.delete(path);

        return true;
    }

    /**
     * Looks at the files and writes what the database does not have, in one transaction.
     * @param {string} expected whose the database has to be: "mine", "none" (nobody's: it was emptied)
     *        or "any"
     */
    _write(expected) {
        // (the next store has the files, with what this one has not stored)
        if( this._isHandedOver )
            return Promise.reject(new Error('Another engine works with the files now.'));

        const { FS } = this.module;
        const started = now();
        const changes = this._changes;
        const removed = [...this._removed];

        // --- the instant: from here to the call of database.write nothing else runs

        const found = new Map();
        const puts = [];
        const nodes = [];
        let bytes = 0;

        this._walk((node, path) => {
            // (a device, a pipe: the engine makes none here, and they cannot be kept)
            if( !FS.isDir(node.mode) && !FS.isFile(node.mode) && !FS.isLink(node.mode) )
                return;

            found.set(path, node);

            if( !this._isSaved(node, path) ) {
                const entry = this._entryOf(node);

                puts.push([path, entry]);
                nodes.push([node, node.csChange ?? 0]);
                bytes += entry.contents?.length ?? 0;
            }
        });

        const removals = [...this._saved.keys()].filter(path => !found.has(path));

        if( puts.length === 0 && removals.length === 0 && !this._isUncertain ) {
            this._savedChanges = changes;
            return Promise.resolve({ written: 0, removed: 0, bytes: 0 });
        }

        const written = this.database.write(puts, removals, { owner: this._owner, expected });

        // --- the end of the instant

        this._onTheirWay = new Set([...puts.map(([path]) => path), ...removals]);
        this.bytesOnTheirWay = bytes;

        return written.then(() => {
            for( const [node, change] of nodes )
                node.csSaved = change;

            this._saved = found;
            this._savedChanges = changes;
            this._isUncertain = false;
            this._isOwner = true;

            for( const path of removed )
                this._removed.delete(path);

            this.lastSaveDuration = now() - started;

            // (a file that took the place of one that could not be read)
            this.unreadable = this.unreadable.filter(({ path }) => !found.has(path));

            return { written: puts.length, removed: removals.length, bytes };
        }).finally(() => {
            this._onTheirWay = new Set();
            this.bytesOnTheirWay = 0;
        });
    }

    /** Whether the database has this file as it is now. */
    _isSaved(node, path) {
        return this._saved.get(path) === node && ( node.csChange ?? 0 ) === ( node.csSaved ?? 0 );
    }

    /** Whether a path is that of another file or directory, or under it. */
    _isAt(path, other) {
        const comparable = text => this._ignoresCase ? text.toLowerCase() : text;

        return comparable(path) === comparable(other) || comparable(path).startsWith(`${comparable(other)}/`);
    }

    /** What could not be read (see unreadable) at a path and under it. */
    unreadableUnder(path) {
        return this.unreadable.filter(record => this._isAt(record.path, path));
    }

    /**
     * Has the next save remove what could not be read at a path and under it. The page calls it when
     * the operator removes what those files belonged to.
     */
    discardUnreadable(path) {
        const discarded = this.unreadableUnder(path);

        if( discarded.length === 0 )
            return;

        for( const record of discarded ) {
            if( !this._saved.has(record.path) )
                this._saved.set(record.path, null);
        }

        this.unreadable = this.unreadable.filter(record => !discarded.includes(record));

        ++this._changes;
    }

    /**
     * Everything that another store needs to go on with these files, whether the database has them or
     * not: the store of the engine that replaces this one (see mount). It gets its own copy of the
     * files. This store must not be used afterwards.
     */
    handOver() {
        this._isHandedOver = true;

        const entries = new Map();
        const unsaved = new Set();

        this._walk((node, path) => {
            const entry = this._entryOf(node);

            // (what is left of the old engine cannot write into the files of the new one)
            if( entry.contents && entry.contents.buffer === node.contents.buffer )
                entry.contents = entry.contents.slice();

            entries.set(path, entry);

            if( !this._isSaved(node, path) )
                unsaved.add(path);
        });

        // what the database has though the file is gone; and what a save that has not been answered
        // writes or removes, of which nobody knows whether the database will have it
        for( const path of this._saved.keys() ) {
            if( !entries.has(path) )
                unsaved.add(path);
        }

        for( const path of this._onTheirWay )
            unsaved.add(path);

        return {
            database: this.database,
            owner: this._owner,
            isOwner: this._isOwner,
            isUncertain: this._isUncertain || !this.database.isOpen,
            removed: [...this._removed],
            lastSaveDuration: this.lastSaveDuration,
            unreadable: this.unreadable,
            entries,
            unsaved
        };
    }

    /** Stops using the database (the files stay in memory). */
    close() {
        this.database.close();
    }


    // ----------------------------------------------------------------------------------------------
    // the files
    // ----------------------------------------------------------------------------------------------

    /** Calls visit(node, path) for every file, directory and link under the directory. */
    _walk(visit) {
        const { FS } = this.module;

        const walk = (directory, directoryPath) => {
            for( const name of Object.keys(directory.contents) ) {
                const node = directory.contents[name];
                const path = `${directoryPath}/${name}`;

                visit(node, path);

                // (another file system mounted inside this one is not ours)
                if( FS.isDir(node.mode) && !FS.isMountpoint(node) )
                    walk(node, path);
            }
        };

        walk(this._root, this.directory);
    }

    /** What the database keeps of a file, a directory or a link. */
    _entryOf(node) {
        const { FS } = this.module;
        const timestamp = new Date(node.mtime);

        if( FS.isDir(node.mode) )
            return { timestamp, mode: node.mode };

        if( FS.isLink(node.mode) )
            return { timestamp, mode: node.mode, link: node.link };

        let contents = node.contents.subarray(0, node.usedBytes);

        // The memory file system keeps a file in a buffer that is often larger than the file (so
        // that it can grow), and a browser stores the whole buffer of what it is given: up to twice
        // the size of a small file. It gets a buffer of the size of the file.
        if( contents.buffer.byteLength !== contents.length )
            contents = contents.slice();

        return { timestamp, mode: node.mode, contents };
    }

    /**
     * Arranges stored records as the tree of directories and files that they describe.
     *
     * Where capitals do not matter, records whose paths differ only in capitals are the same file.
     * IDBFS stored such records: a file that was deleted as "DATA.CSDB" and made again was stored
     * under both names. The newest one is the file; the others are superseded, and the next save
     * removes them.
     *
     * @param {Map<string, object>} entries path -> entry
     * @returns {object} { name, path, entry, children: Map, superseded: [path] }; path and entry are
     *          null for a directory that has no record of its own
     */
    _arrange(entries) {
        const { FS } = this.module;

        const createPlace = name => ({ name, path: null, entry: null, children: new Map(), superseded: [] });
        const root = createPlace('');

        // (a directory comes before what it contains)
        for( const path of [...entries.keys()].sort() ) {
            const entry = entries.get(path);
            const names = path.substring(this.directory.length + 1).split('/');

            let place = root;

            for( const name of names ) {
                const id = this._ignoresCase ? name.toLowerCase() : name;

                if( !place.children.has(id) )
                    place.children.set(id, createPlace(name));

                place = place.children.get(id);
            }

            if( place.entry !== null ) {
                if( FS.isDir(entry.mode) !== FS.isDir(place.entry.mode) ) {
                    this.unreadable.push({ path, error: new Error('a file and a directory have this name') });
                    continue;
                }

                if( !( timeOf(entry) > timeOf(place.entry) ) ) {
                    place.superseded.push(path);
                    continue;
                }

                place.superseded.push(place.path);
            }

            place.name = names.at(-1);
            place.path = path;
            place.entry = entry;
        }

        return root;
    }

    /**
     * Makes the files and directories of a tree (see _arrange) in a directory, and notes what the
     * database has. One record that cannot be used does not keep the other files away. (No save of
     * this module makes such a record: a file where a directory is expected, for example.)
     */
    _create(tree, directoryPath) {
        const { FS } = this.module;

        for( const place of tree.children.values() ) {
            const { entry } = place;
            const path = `${directoryPath}/${place.name}`;

            let node;

            try {
                if( place.name === '' || place.name === '.' || place.name === '..' )
                    throw new Error('it has no usable name');

                if( entry === null || FS.isDir(entry.mode) )
                    FS.mkdir(path);

                else if( FS.isLink(entry.mode) )
                    FS.symlink(entry.link, path);

                else if( FS.isFile(entry.mode) )
                    FS.writeFile(path, ( entry.contents instanceof Uint8Array ) ? entry.contents : new Uint8Array(entry.contents ?? 0), { canOwn: true });

                else
                    throw new Error('it is not a file, a directory or a link');

                node = FS.lookupPath(path).node;
            }

            catch( error ) {
                for( const record of recordsOf(place) )
                    this.unreadable.push({ path: record, error });

                continue;
            }

            if( FS.isDir(node.mode) ) {
                this._create(place, path);
            }

            else {
                for( const child of place.children.values() ) {
                    for( const record of recordsOf(child) )
                        this.unreadable.push({ path: record, error: new Error('it is inside something that is a file') });
                }
            }

            // (last: making a file changes the time of its directory, and needs the permission to
            // write there)
            if( entry !== null ) {
                const time = timeOf(entry);

                node.mode = entry.mode;

                if( Number.isFinite(time) )
                    node.atime = node.mtime = node.ctime = time;
            }

            node.csSaved = node.csChange;

            if( place.path === path )
                this._saved.set(path, node);

            // (the record is under another spelling of a directory)
            else if( place.path !== null )
                this._saved.set(place.path, null);

            for( const superseded of place.superseded )
                this._saved.set(superseded, null);
        }
    }

    /**
     * Whether the engine's file system takes "A" and "a" for the same name (see the top of the file).
     * Called when the directory has just been mounted and is empty.
     */
    _findWhetherCaseIsIgnored() {
        const { FS } = this.module;
        const name = '.cs-file-store-probe';

        FS.mkdir(`${this.directory}/${name}`);

        try {
            return FS.analyzePath(`${this.directory}/${name.toUpperCase()}`).exists;
        }

        finally {
            FS.rmdir(`${this.directory}/${name}`);
        }
    }

    /**
     * The file system that the directory is mounted with: the memory file system, which notes each
     * change. Every node under the directory gets operations that do what MEMFS does and then note
     * that the node changed.
     */
    _createFileSystem() {
        const store = this;
        const { FS, MEMFS } = this.module;

        let operations = null;

        const changed = node => {
            node.csChange = ++store._changes;
        };

        // Takes a name out of the list of a directory under every spelling (see the top of the file).
        // When the file system distinguishes capitals, another spelling is another file.
        const forget = (directory, name, except) => {
            if( !store._ignoresCase )
                return;

            const lowered = name.toLowerCase();

            for( const key of Object.keys(directory.contents) ) {
                if( key !== except && key.toLowerCase() === lowered )
                    delete directory.contents[key];
            }
        };

        // (MEMFS makes its tables of operations when its first node is made, which has happened long before)
        const createOperations = () => {
            const memory = MEMFS.ops_table;

            const setattr = (node, attributes) => {
                memory.file.node.setattr(node, attributes);

                // (the time of the last reading alone is not a change)
                if( attributes.mode != null || attributes.mtime != null || attributes.ctime != null || attributes.size !== undefined )
                    changed(node);
            };

            return {
                // (what is made in a directory, or leaves it, also changes the time of the directory)
                directoryNode: {
                    ...memory.dir.node,
                    setattr,

                    mknod(parent, name, mode, device) {
                        const node = memory.dir.node.mknod(parent, name, mode, device);
                        adopt(node);
                        changed(node);
                        changed(parent);
                        return node;
                    },

                    symlink(parent, newName, oldPath) {
                        const node = memory.dir.node.symlink(parent, newName, oldPath);
                        adopt(node);
                        changed(node);
                        changed(parent);
                        return node;
                    },

                    // (what is under another path afterwards is found by its path when the files are saved)
                    rename(node, newDirectory, newName) {
                        const oldDirectory = node.parent;

                        // (a file that it replaces can be listed under another spelling of the new name)
                        const replacesExactName = Object.hasOwn(newDirectory.contents, newName);

                        memory.dir.node.rename(node, newDirectory, newName);

                        if( !replacesExactName )
                            forget(newDirectory, newName, newName);

                        changed(node);
                        changed(oldDirectory);
                        changed(newDirectory);
                    },

                    unlink(parent, name) {
                        const listed = Object.hasOwn(parent.contents, name);

                        memory.dir.node.unlink(parent, name);

                        if( !listed )
                            forget(parent, name);

                        changed(parent);
                    },

                    rmdir(parent, name) {
                        const listed = Object.hasOwn(parent.contents, name);

                        memory.dir.node.rmdir(parent, name);

                        if( !listed )
                            forget(parent, name);

                        changed(parent);
                    }
                },

                fileNode: { ...memory.file.node, setattr },
                linkNode: { ...memory.link.node, setattr },

                fileStream: {
                    ...memory.file.stream,

                    write(stream, buffer, offset, length, position, canOwn) {
                        const written = memory.file.stream.write(stream, buffer, offset, length, position, canOwn);

                        if( length )
                            changed(stream.node);

                        return written;
                    },

                    // (what was written to a file through memory that maps it)
                    msync(stream, buffer, offset, length, flags) {
                        const result = memory.file.stream.msync(stream, buffer, offset, length, flags);
                        changed(stream.node);
                        return result;
                    }
                }
            };
        };

        const adopt = node => {
            operations ??= createOperations();

            if( FS.isDir(node.mode) ) {
                node.node_ops = operations.directoryNode;
            }

            else if( FS.isFile(node.mode) ) {
                node.node_ops = operations.fileNode;
                node.stream_ops = operations.fileStream;
            }

            else if( FS.isLink(node.mode) ) {
                node.node_ops = operations.linkNode;
            }
        };

        return {
            mount(mount) {
                const root = MEMFS.mount(mount);
                adopt(root);
                return root;
            }
        };
    }
}


function now() {
    return ( typeof performance === 'object' ) ? performance.now() : Date.now();
}

/** The time of a stored file, in milliseconds (NaN when it has none). */
function timeOf(entry) {
    return ( entry.timestamp instanceof Date ) ? entry.timestamp.getTime() : Number(entry.timestamp ?? NaN);
}

/** The paths of the records of a place in the tree (see FileStore._arrange) and of everything under it. */
function recordsOf(place) {
    const paths = [...place.superseded];

    if( place.path !== null )
        paths.push(place.path);

    for( const child of place.children.values() )
        paths.push(...recordsOf(child));

    return paths;
}

function randomName() {
    // (crypto.randomUUID is missing in a page that is not served over https)
    return [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}


// --------------------------------------------------------------------------------------------------
// where the files are kept
//
//     open()                    resolves when the database can be used
//     isOpen                    whether write can be called; false again when the browser has taken
//                               the database away
//     claim(owner)              writes down whose the database is; resolves when that is stored
//     readAll()                 resolves to { entries, unreadable }: a Map path -> { timestamp, mode,
//                               contents | link }, and [{ path, error }] for the records that exist
//                               but that the browser could not deliver
//     write(puts, removals, { owner, expected })
//                               puts: [[path, entry]], removals: [path]. Takes its copy of the entries
//                               before it returns; the promise resolves when all of it is stored, and
//                               rejects when none of it is: also when the database is not the
//                               expected one ("mine": the owner is this one; "none": it has no owner,
//                               and gets this one; "any": it gets this owner, whoever had it, or keeps
//                               the one that it has when this one is null)
//     close()
// --------------------------------------------------------------------------------------------------

/** The error for a database whose owner is not the expected one, or null. */
function ownerProblem(found, owner, expected) {
    if( expected === 'any' || found === owner )
        return null;

    if( found === undefined )
        return ( expected === 'none' ) ? null : new FilesLostError();

    return new FilesTakenOverError();
}

/**
 * An IndexedDB database of the browser.
 * @param {string} name the name of the database (the directory that is kept in it)
 */
export function indexedDatabase(name) {
    let connection = null;
    let opening = null;

    // Those who wait for the end of a transaction. When the browser takes the database away, it does not end those
    // any more that began at that moment, before the page has heard of it: then they are told here.
    const waiting = new Set();

    const open = () => {
        if( connection )
            return Promise.resolve();

        opening ??= new Promise((resolve, reject) => {
            if( typeof indexedDB !== 'object' || !indexedDB ) {
                reject(new Error('This browser has no storage for the files (IndexedDB). In a private window, some browsers switch it off.'));
                return;
            }

            const request = indexedDB.open(name, DATABASE_VERSION);
            let isBlocked = false;

            request.onupgradeneeded = () => {
                const database = request.result;

                const files = database.objectStoreNames.contains(STORE_NAME) ? request.transaction.objectStore(STORE_NAME) :
                                                                              database.createObjectStore(STORE_NAME);

                if( !files.indexNames.contains('timestamp') )
                    files.createIndex('timestamp', 'timestamp', { unique: false });
            };

            request.onsuccess = () => {
                const opened = request.result;

                // (the promise has been rejected: nobody waits for this connection any more)
                if( isBlocked ) {
                    opened.close();
                    return;
                }

                const forget = () => {
                    if( connection === opened )
                        connection = null;
                };

                // the browser takes the database away (the user cleared the site's data, for example)
                opened.onclose = () => {
                    forget();
                    waiting.forEach(giveUp => giveUp(new Error('The browser closed the storage for the files.')));
                };

                // another page wants to change or delete the database: let it, and open again when needed
                opened.onversionchange = () => {
                    opened.close();
                    forget();
                };

                connection = opened;
                resolve();
            };

            request.onerror = () => reject(refusalOfBrowser(request.error, 'The browser did not open the storage for the files.'));

            request.onblocked = () => {
                isBlocked = true;
                reject(new Error('The storage for the files is in use by another tab or window of this browser.'));
            };

        }).finally(() => { opening = null; });

        return opening;
    };

    /** Resolves when everything that a transaction writes is stored, and rejects when nothing of it is. */
    const completion = (transaction, reason) => {
        let giveUp;

        return new Promise((resolve, reject) => {
            giveUp = reject;
            waiting.add(giveUp);

            transaction.oncomplete = () => resolve();

            // (also when a single request failed: the transaction is given up as a whole)
            transaction.onabort = () => reject(reason?.() || transaction.error || new Error('The browser did not store the files.'));
        }).finally(() => waiting.delete(giveUp));
    };

    return {
        open,

        get isOpen() {
            return connection !== null;
        },

        async claim(owner) {
            await open();

            const transaction = connection.transaction([STORE_NAME], 'readwrite');
            const claimed = completion(transaction);

            transaction.objectStore(STORE_NAME).put({ owner }, OWNER_KEY);

            return claimed;
        },

        async readAll() {
            await open();

            const entries = new Map();
            const unreadable = [];

            /** Resolves when a transaction is over: to null, or to the error when the browser gave it up. */
            const over = transaction => completion(transaction, () => transaction.error || new Error('The browser did not read the stored files.'))
                .then(() => null, error => error);

            /** Asks for one record; done is called when it has been delivered. */
            const read = (files, path, done) => {
                const request = files.get(path);

                request.onsuccess = () => {
                    const entry = request.result;

                    if( entry && typeof entry === 'object' )
                        entries.set(path, entry);

                    done?.();
                };

                return request;
            };

            // All of them in one transaction, some at a time ...
            const RequestsAtATime = 32;

            const transaction = connection.transaction([STORE_NAME], 'readonly');
            const files = transaction.objectStore(STORE_NAME);
            const allKeys = files.getAllKeys();

            let keys = null;

            allKeys.onsuccess = () => {
                keys = allKeys.result.filter(key => key !== OWNER_KEY);

                let next = 0;

                const readNext = () => {
                    if( next < keys.length )
                        read(files, keys[next++], readNext);
                };

                for( let i = 0; i < RequestsAtATime; ++i )
                    readNext();
            };

            const problem = await over(transaction);

            if( keys === null )
                throw problem;

            // ... and then what is missing, each record in a transaction of its own. A browser can fail
            // to deliver one of them: it keeps a large one in a file of its own, which can be damaged or
            // gone. It then gives up the whole transaction, but still delivers the others when they are
            // asked for one by one.
            for( const path of keys ) {
                if( entries.has(path) )
                    continue;

                // (it closed the database: nothing can be said about the records)
                if( !connection )
                    throw problem || new Error('The browser closed the storage for the files.');

                const single = connection.transaction([STORE_NAME], 'readonly');
                const request = read(single.objectStore(STORE_NAME), path);
                const failure = await over(single);

                if( !entries.has(path) )
                    unreadable.push({ path, error: request.error || failure || new Error('the browser did not deliver it') });
            }

            return { entries, unreadable };
        },

        write(puts, removals, { owner, expected }) {
            if( !connection )
                return Promise.reject(new Error('The storage for the files is not open.'));

            let transaction = null;
            let stored = null;
            let refusal = null;

            try {
                // "strict": the browser says that the files are stored only when they are on the disk,
                // not when they have merely been handed to the operating system
                transaction = connection.transaction([STORE_NAME], 'readwrite', { durability: 'strict' });
                stored = completion(transaction, () => refusal);

                const files = transaction.objectStore(STORE_NAME);
                const ownerRequest = files.get(OWNER_KEY);

                // (this is answered before anything that follows can be stored for good)
                ownerRequest.onsuccess = () => {
                    refusal = ownerProblem(ownerRequest.result?.owner, owner, expected);

                    if( refusal )
                        transaction.abort();
                };

                if( expected !== 'mine' && owner !== null )
                    files.put({ owner }, OWNER_KEY);

                // (each put takes its copy of the file now)
                for( const [path, entry] of puts )
                    files.put(entry, path);

                for( const path of removals )
                    files.delete(path);
            }

            catch( error ) {
                stored?.catch(() => { });

                try {
                    transaction?.abort();
                }

                catch {
                    // it is no longer active
                }

                return Promise.reject(error);
            }

            return stored;
        },

        close() {
            connection?.close();
            connection = null;
        }
    };
}

/**
 * Files kept in memory: for the tests, and for trying things in Node. It copies what it is given, as
 * a database does, and can be told to misbehave.
 *
 *     const database = memoryDatabase();
 *     database.entries                          // Map: path -> entry
 *     database.owner                            // whose the files are (undefined: nobody's)
 *     database.writes                           // [{ puts: [path], removals: [path] }]
 *
 *     database.failure = new Error('full')      // every write is refused until it is null again
 *     database.capacity = 1000                  // a write after which the files have more bytes is refused
 *     database.silent = true                    // no write is answered until it is false again
 *     database.undeliverable.set(path, error)   // this record cannot be read
 *     database.clear()                          // what "clear the site's data" does
 *
 * @param {object} [storage] the storage property of another one, to work with the same files (as a
 *        second page does)
 */
export function memoryDatabase(storage = { entries: new Map(), undeliverable: new Map(), owner: undefined }) {
    let silent = false;
    let unanswered = [];

    /** (As in a browser, a write that only removes is never refused for want of room.) */
    const capacityProblem = (puts, removals) => {
        const after = new Map([...storage.entries, ...puts]);

        removals.forEach(path => after.delete(path));

        const size = [...after.values()].reduce((sum, entry) => sum + ( entry.contents?.length ?? 0 ), 0);

        return ( puts.length > 0 && size > database.capacity ) ?
            Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' }) : null;
    };

    const database = {
        storage,
        writes: [],
        failure: null,
        capacity: Infinity,
        isOpen: false,

        /** How long a write takes, in milliseconds. */
        delay: 0,

        get entries() {
            return storage.entries;
        },

        get undeliverable() {
            return storage.undeliverable;
        },

        get owner() {
            return storage.owner;
        },

        get silent() {
            return silent;
        },

        set silent(value) {
            silent = value;

            if( !silent ) {
                const answers = unanswered;
                unanswered = [];
                answers.forEach(answer => answer());
            }
        },

        clear() {
            storage.entries.clear();
            storage.undeliverable.clear();
            storage.owner = undefined;
            database.isOpen = false;
        },

        async open() {
            database.isOpen = true;
        },

        async claim(owner) {
            if( database.failure )
                throw database.failure;

            storage.owner = owner;
        },

        async readAll() {
            const readable = [...storage.entries].filter(([path]) => !storage.undeliverable.has(path));

            return {
                entries: new Map(readable.map(([path, entry]) => [path, structuredClone(entry)])),
                unreadable: [...storage.undeliverable].map(([path, error]) => ({ path, error }))
            };
        },

        write(puts, removals, { owner, expected }) {
            if( !database.isOpen )
                return Promise.reject(new Error('The storage for the files is not open.'));

            // the copies are taken now, as IndexedDB does
            const copies = puts.map(([path, entry]) => [path, structuredClone(entry)]);
            const failure = database.failure;

            return new Promise((resolve, reject) => {
                const answer = () => {
                    const problem = failure || ownerProblem(storage.owner, owner, expected) || capacityProblem(copies, removals);

                    if( problem ) {
                        reject(problem);
                        return;
                    }

                    if( owner !== null )
                        storage.owner = owner;

                    for( const [path, entry] of copies ) {
                        storage.entries.set(path, entry);
                        storage.undeliverable.delete(path);
                    }

                    for( const path of removals ) {
                        storage.entries.delete(path);
                        storage.undeliverable.delete(path);
                    }

                    database.writes.push({ puts: copies.map(([path]) => path), removals: [...removals] });

                    resolve();
                };

                setTimeout(() => {
                    if( silent )
                        unanswered.push(answer);

                    else
                        answer();
                }, database.delay);
            });
        },

        close() {
            database.isOpen = false;
        }
    };

    return database;
}
