/**
 * The applications on this device: what the Android CSEntry shows in "Entry Applications".
 *
 * Applications live in the engine's file system, one folder each under /CSPro/csentry, which the
 * browser keeps between visits. They get there from the server's library (the folders of
 * storage/applications), from a folder of this computer, or from a .zip archive.
 *
 * AN INSTALLATION IS ALL OR NOTHING
 *
 * Every file is loaded before the first one is written, and then all of them are written without
 * anything else running in between: a download that fails, or a page that is closed meanwhile, leaves
 * the application on this device as it was. The same goes for a program that the engine does not run
 * (a newer CSPro compiled it, or one before CSPro 7.7): it is not installed, so that an update never
 * takes away a program that runs.
 *
 * WHAT AN UPDATE DOES NOT REPLACE
 *
 * Installing over an application that is already there updates it. Its programs and PFF files are then
 * those of the new version. Any other file can hold what was collected on this device, whatever its
 * type: the cases, but also a photo, or a text that the logic wrote. So the record of an installation
 * says what every file was like, and an update replaces a file only when it is still like that:
 *
 *   - a file that the new version has as the last one had it is left as it is (CSEntry does the same),
 *     and so is one that the deployment specification marks "onlyOnFirstInstall", also when the
 *     application has deleted it;
 *   - a file that nothing has changed on this device is replaced. (To open a data file changes a few
 *     bytes of it. What counts is what it contains: see fingerprintDataFile of the engine.) So is one
 *     that is as the deployment specification says: logic can renew its application too (syncapp), and
 *     the record knows nothing of that;
 *   - a file that has changed on this device, and is another one in the new version, is kept. The
 *     result names it, so that the operator can be told.
 */

import { decodeText, describeAppType, extensionOf, isSpecificationPath, normalizeRelativePath, parseSpecification, readPff, resolvePffPath,
         resolvePffProgram, SPECIFICATION_NAMES } from './application-files.js';
import { APPLICATIONS_DIRECTORY } from './cspro-engine.js';
import { readZip } from './zip.js';

const RECORDS_PATH = '/CSPro/web-library.json';

/** Where the files that an update replaces are while the new ones are written (it exists only then). */
const REPLACED_DIRECTORY = '/CSPro/.web-library-replaced';

/** Where a program is while the engine is asked whether it runs it (not a place that the browser keeps). */
const CHECKED_PROGRAM_PATH = '/tmp/csentry-web-program.pen';

/** Files of these types are data, whoever wrote them. */
const DATA_EXTENSIONS = new Set(['csdb', 'csdbe', 'dat', 'csnot', 'sts', 'cslog']);

/** What the engine makes again when it needs it. */
const DISPOSABLE_EXTENSIONS = new Set(['csidx', 'lst']);

/**
 * A data file can have others beside it, which are nothing without it: the notes and the statuses of its
 * cases, what is left of an unfinished change, an index.
 */
const COMPANION_ENDINGS_WITH_DATA = ['.csnot', '.sts', '-journal', '-wal'];
const COMPANION_ENDINGS = [...COMPANION_ENDINGS_WITH_DATA, '.csidx', '-shm'];
const COMPANION = /^(.+?)(?:\.(?:csnot|sts|csidx)|-(?:journal|wal|shm))$/i;

/** A server that has sent nothing for so many milliseconds is given up. */
const SILENCE_LIMIT = 30000;

export class AppLibraryError extends Error {
    /**
     * @param {string} message
     * @param {object} [options]
     * @param {boolean} [options.isDone] what was asked for has been done, but the browser did not store
     *        it, so that it lasts only as long as the page is open
     * @param {boolean} [options.isCanceled] the caller did not want it any more
     * @param {string|null} [options.refusal] what the engine says about a program that it does not run
     *        (app/load-problems.js explains it)
     */
    constructor(message, { isDone = false, isCanceled = false, refusal = null } = { }) {
        super(message);
        this.name = 'AppLibraryError';
        this.isDone = isDone;
        this.isCanceled = isCanceled;
        this.refusal = refusal;
    }
}

export class AppLibrary {
    /**
     * @param {import('./cspro-engine.js').EngineSession} session
     * @param {object} [options]
     * @param {string} [options.serverUrl] where the server is; the page's own server by default
     * @param {typeof fetch} [options.fetch]
     * @param {number} [options.silenceLimit] instead of SILENCE_LIMIT
     */
    constructor(session, options = {}) {
        this.session = session;
        this.serverUrl = ( options.serverUrl || '' ).replace(/\/+$/, '');
        this._fetch = options.fetch || ( (...parameters) => globalThis.fetch(...parameters) );
        this._silenceLimit = options.silenceLimit ?? SILENCE_LIMIT;
    }


    // ----------------------------------------------------------------------------------------------
    // what is installed
    // ----------------------------------------------------------------------------------------------

    /**
     * The installed applications.
     *
     * An application can have several PFF files (a menu, the questionnaires that the menu starts);
     * those that the user can start are its entry points. A PFF says with ShowInApplicationListing
     * whether it is one: "Always" (the default), "Hidden" or "Never".
     *
     * @returns {Array<{ name: string, directory: string, source: string|null, revision: string|null,
     *                   installedAt: string|null, entryPoints: Array<object>, otherPffs: Array<object> }>}
     */
    list() {
        const records = this._readRecords().applications;
        const applications = [];

        for( const name of this.session.list(APPLICATIONS_DIRECTORY) ) {
            const directory = `${APPLICATIONS_DIRECTORY}/${name}`;

            if( !this.session.isDirectory(directory) )
                continue;

            const pffs = this._findEntryPffs(directory);

            if( pffs.length === 0 )
                continue;

            let entryPoints = pffs.filter(pff => pff.listing === 'Always');

            // an application whose PFFs are all hidden could not be started otherwise
            if( entryPoints.length === 0 )
                entryPoints = pffs.filter(pff => pff.listing === 'Hidden');

            if( entryPoints.length === 0 )
                entryPoints = pffs;

            const record = records[name.toLowerCase()] || null;

            applications.push({
                name,
                directory,
                source: record?.source ?? null,
                revision: record?.revision ?? null,
                installedAt: record?.installedAt ?? null,
                entryPoints,
                otherPffs: pffs.filter(pff => !entryPoints.includes(pff))
            });
        }

        return applications.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    /** Whether an application of this name is installed (and not merely a folder with some of its files). */
    isInstalled(name) {
        return this._findEntryPffs(directoryOf(name)).length > 0;
    }

    /**
     * The files of an application that hold data, or that are not as its installation left them: what
     * removing the application loses. They are in its folder, except those that its PFFs have elsewhere
     * ("..\Data\Survey.csdb").
     *
     * @returns {Array<{ path: string, relativePath: string, size: number, usedBy: string[] }>} usedBy: the
     *          other applications that work with the file, which removing this one therefore leaves
     */
    dataFiles(name) {
        const directory = directoryOf(name);
        const installed = this._readRecords().applications[sanitizeName(name).toLowerCase()]?.files ?? null;
        const named = this._dataPathsOf(directory);
        const usersOf = this._otherUsers(directory);
        const isAsDeployed = this._asDeployed(directory);
        const files = [];

        for( const relativePath of this._walk(directory) ) {
            const path = `${directory}/${relativePath}`;

            if( this._holdsData(path, relativePath, installed, named, isAsDeployed) )
                files.push({ path, relativePath, size: this.session.viewFile(path).length, usedBy: usersOf(path) });
        }

        for( const path of dataElsewhere(directory, named) ) {
            for( const file of [path, ...COMPANION_ENDINGS_WITH_DATA.map(ending => path + ending)].filter(candidate => this._isFile(candidate)) )
                files.push({ path: file, relativePath: pathFrom(directory, file), size: this.session.viewFile(file).length, usedBy: usersOf(path) });
        }

        return files;
    }

    /**
     * The files of an application that the browser has stored but could not deliver.
     *
     * @returns {Array<{ path: string, relativePath: string, usedBy: string[] }>} usedBy: see dataFiles()
     */
    unreadableFiles(name) {
        const directory = directoryOf(name);
        const usersOf = this._otherUsers(directory);

        return this.session.unreadableUnder(directory).map(({ path }) => ({ path, relativePath: pathFrom(directory, path), usedBy: usersOf(path) }));
    }

    /**
     * Removes an application with its data, also what the browser has stored of it but could not
     * deliver (unreadableFiles). Data that another application works with stays where it is.
     */
    async remove(name) {
        name = sanitizeName(name);

        const directory = directoryOf(name);
        const usersOf = this._otherUsers(directory);
        const isShared = path => usersOf(path).length > 0;

        const elsewhere = dataElsewhere(directory, this._dataPathsOf(directory)).filter(path => !isShared(path))
                              .flatMap(path => [path, ...COMPANION_ENDINGS.map(ending => path + ending)])
                              .filter(path => !this.session.isDirectory(path));

        const own = [...this._walk(directory)].map(relativePath => `${directory}/${relativePath}`);
        const unreadable = this.session.unreadableUnder(directory).map(file => file.path);
        const shared = [...own, ...unreadable].filter(isShared);

        this.session.removeWhole([...elsewhere, ...( ( shared.length === 0 ) ? [directory] : [...this._allBut(directory, shared), ...unreadable.filter(path => !isShared(path))] )]);
        this._writeRecord(name, null);

        try {
            await this.session.persist();
        }

        catch( error ) {
            throw new AppLibraryError(`${name} was removed, but the browser did not store that (${reasonOf(error)}). ` +
                                      'If this page is closed or loaded again before the browser stores files again, the application comes back with its data.',
                                      { isDone: true });
        }
    }

    _isFile(path) {
        return this.session.exists(path) && !this.session.isDirectory(path);
    }

    /** What is in a folder besides some files: folders that have none of them, and files. */
    *_allBut(directory, files) {
        for( const path of this.session.list(directory).map(entry => `${directory}/${entry}`) ) {
            if( !files.some(file => file.toLowerCase() === path.toLowerCase() || isInside(path, file)) )
                yield path;

            else if( this.session.isDirectory(path) )
                yield* this._allBut(path, files);
        }
    }

    /** The files of a folder and of its folders, as paths from it. */
    *_walk(directory, prefix = '') {
        for( const entry of this.session.list(directory) ) {
            const path = `${directory}/${entry}`;

            if( this.session.isDirectory(path) )
                yield* this._walk(path, `${prefix}${entry}/`);

            else
                yield prefix + entry;
        }
    }

    /** The PFF files of a folder that start CSEntry. */
    _findEntryPffs(directory) {
        return this._findPffs(directory).filter(pff => pff.appType === 'Entry');
    }

    _findPffs(directory) {
        const pffs = [];

        for( const relativePath of this._walk(directory) ) {
            if( extensionOf(relativePath) !== 'pff' )
                continue;

            const path = `${directory}/${relativePath}`;
            const pff = readPff(this.session.viewFile(path));

            pffs.push({ ...pff, path, relativePath, label: pff.description || fileNameOf(relativePath).replace(/\.pff$/i, '') });
        }

        return pffs.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    }

    /**
     * The data files that the PFFs of a folder name, whether they exist or not: from the root, by their
     * paths in small letters.
     * @returns {Map<string, string>}
     */
    _dataPathsOf(directory) {
        const paths = new Map();

        for( const pff of this._findPffs(directory) ) {
            for( const dataFile of pff.dataFiles ) {
                for( const path of this._expandWildcards(resolvePffPath(pff.path, dataFile)) )
                    paths.set(path.toLowerCase(), path);
            }
        }

        return paths;
    }

    /** (A PFF can name all the data files of a folder: "..\Data\*.csdb".) */
    _expandWildcards(path) {
        const name = fileNameOf(path);

        if( !/[*?]/.test(name) )
            return [path];

        const directory = path.substring(0, path.length - name.length - 1);
        const pattern = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`, 'i');

        return this.session.list(directory).filter(entry => pattern.test(entry)).map(entry => `${directory}/${entry}`);
    }

    /**
     * Who else works with the data of an application.
     * @param {string} directory the folder of the application
     * @returns {function(string): string[]} gives the names of the other applications that have a file (or the data
     *          file that it is beside) in their folder, or that name it in a PFF
     */
    _otherUsers(directory) {
        const others = this.list().filter(application => application.directory.toLowerCase() !== directory.toLowerCase())
                                  .map(application => ({ ...application, named: this._dataPathsOf(application.directory) }));

        return path => others.filter(other => isInside(other.directory, path) || other.named.has(( baseOfCompanion(path) ?? path ).toLowerCase()))
                             .map(other => other.name);
    }

    /**
     * Whether a file of an application holds data, or something else that did not come with it.
     * @param {string} path
     * @param {string} relativePath the same from the folder of the application
     * @param {object|null} installed what the installation wrote (see _install); null when nobody knows
     * @param {Map<string, string>} named the data files that the PFFs name (_dataPathsOf)
     * @param {function(string): boolean} isAsDeployed see _asDeployed
     */
    _holdsData(path, relativePath, installed, named, isAsDeployed) {
        const extension = extensionOf(relativePath);

        if( isProgramFile(relativePath) || DISPOSABLE_EXTENSIONS.has(extension) )
            return false;

        if( DATA_EXTENSIONS.has(extension) || named.has(path.toLowerCase()) )
            return true;

        return installed !== null && installed[relativePath.toLowerCase()]?.print !== fingerprintOf(this.session.viewFile(path)) && !isAsDeployed(relativePath);
    }


    // ----------------------------------------------------------------------------------------------
    // the server's library
    // ----------------------------------------------------------------------------------------------

    /**
     * The applications that the server offers, each with whether it is installed here, where that came
     * from ("server", "folder", "zip", or null when nobody knows), and whether the server has a newer
     * version than the one that came from it.
     */
    async listServer() {
        const { applications } = await this._getJson('/api/applications', 'applications');

        return this.compareWithDevice(applications);
    }

    /** What listServer says of the applications of the server, for the applications that this device has now. */
    compareWithDevice(applications) {
        const records = this._readRecords().applications;

        return applications.map(application => {
            const installed = isUsableName(application.name) && this.isInstalled(application.name);
            const record = installed ? records[sanitizeName(application.name).toLowerCase()] : null;

            return {
                ...application,
                installed,
                installedFrom: record?.source ?? null,
                updateAvailable: record?.source === 'server' && record.revision !== application.revision
            };
        });
    }

    /**
     * Installs or updates an application from the server.
     * @param {string} name the name of the application on the server
     * @param {object} [options] onProgress and signal: see _install
     * @returns {Promise<object>} see _install
     */
    async installFromServer(name, options = {}) {
        const manifest = await this._getJson(`/api/applications/${encodeURIComponent(name)}/manifest`, 'files', options);
        const base = `${this.serverUrl}/applications/${encodeURIComponent(manifest.name)}/`;

        const files = manifest.files.map(file => ({
            path: file.path,
            size: file.size,
            sha256: file.sha256,
            onlyOnFirstInstall: !!file.onlyOnFirstInstall,
            load: async received => {
                let response;
                let data;

                try {
                    ( { response, data } = await this._download(base + file.path.split('/').map(encodeURIComponent).join('/'),
                                                                { signal: options.signal, size: file.size, received }) );
                }

                catch( error ) {
                    throw error.isCanceled ? error : new AppLibraryError(`${file.path} could not be downloaded: ${error.message}.`);
                }

                if( !response.ok )
                    throw new AppLibraryError(`${file.path} could not be downloaded (${response.status}).`);

                if( typeof file.size === 'number' && data.length !== file.size )
                    throw new AppLibraryError(`${file.path} was changed on the server during the download. Try again.`);

                return data;
            }
        }));

        return this._install(manifest.name, files, { ...options, source: 'server', revision: manifest.revision });
    }

    /** Asks the server for an object that has a list under a name. */
    async _getJson(path, listName, { signal } = { }) {
        let response;
        let data;

        try {
            ( { response, data } = await this._download(this.serverUrl + path, { signal, headers: { Accept: 'application/json' } }) );
        }

        catch( error ) {
            throw error.isCanceled ? error : new AppLibraryError(`${error.message.charAt(0).toUpperCase()}${error.message.substring(1)}.`);
        }

        let answer = null;

        try {
            answer = JSON.parse(decodeText(data));
        }

        catch {
            // not JSON
        }

        if( !response.ok )
            throw new AppLibraryError(answer?.error || `The server answered ${response.status}.`);

        // (a network that wants its users to sign in answers every request with its own page)
        if( !Array.isArray(answer?.[listName]) )
            throw new AppLibraryError('Something else than the server of CSEntry Web answered. A network that asks its users to sign in does that: open another page and sign in.');

        return answer;
    }

    /**
     * Loads something from the server.
     * @param {string} url
     * @param {object} [options]
     * @param {AbortSignal} [options.signal]
     * @param {object} [options.headers]
     * @param {number} [options.size] how large it is, when that is known
     * @param {function(number): void} [options.received] called as it arrives, with how much has
     * @returns {Promise<{ response: Response, data: Uint8Array }>} rejected with an error whose message is
     *          a part of a sentence
     */
    async _download(url, { signal, headers, size = 0, received } = { }) {
        const controller = new AbortController();
        const stop = () => controller.abort();
        const stopped = new Promise((resolve, reject) => controller.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
        let isSilent = false;
        let timer = null;

        // (a device that leaves the network is not always told that nothing comes any more)
        const listen = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                isSilent = true;
                stop();
            }, this._silenceLimit);
        };

        const load = async () => {
            const response = await this._fetch(url, { headers, signal: controller.signal });

            listen();

            if( !response.body )
                return { response, data: new Uint8Array(await response.arrayBuffer()) };

            const reader = response.body.getReader();
            let data = new Uint8Array(response.ok ? size : 0);
            let length = 0;

            for( ;; ) {
                const { done, value } = await reader.read();

                if( done )
                    break;

                if( length + value.length > data.length ) {
                    const larger = new Uint8Array(Math.max(length + value.length, 2 * data.length));

                    larger.set(data.subarray(0, length));
                    data = larger;
                }

                data.set(value, length);
                length += value.length;

                listen();
                received?.(length);
            }

            return { response, data: ( length === data.length ) ? data : data.slice(0, length) };
        };

        stopped.catch(() => { });
        signal?.addEventListener('abort', stop);
        listen();

        try {
            throwIfCanceled(signal);

            return await Promise.race([load(), stopped]);
        }

        catch( error ) {
            throwIfCanceled(signal);

            if( isSilent )
                throw new Error('the server does not answer any more');

            // (a TypeError is how a browser says that the network failed)
            throw ( error instanceof TypeError ) ? new Error('the server cannot be reached') : error;
        }

        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
        }
    }


    // ----------------------------------------------------------------------------------------------
    // a folder or an archive of this computer
    // ----------------------------------------------------------------------------------------------

    /**
     * Installs or updates an application from files.
     *
     * @param {string|null} name the name of the application; when null, the name of the folder that
     *        contains all the files or, without one, the name that the deployment specification has
     * @param {Array<{ path: string, data: Uint8Array|ArrayBuffer|Blob }>} files the paths are relative
     *        (those of a folder that the user chose start with the name of that folder)
     * @param {object} [options] onProgress and signal: see _install; source: what the record says;
     *        otherName: the name when nothing else gives one
     * @returns {Promise<object>} see _install; omitted: the files whose paths lead out of the folder
     */
    async installFiles(name, files, options = {}) {
        const entries = [];
        const omitted = [];

        for( const { path, data } of files ) {
            const relativePath = normalizeRelativePath(path);

            if( relativePath !== null )
                entries.push({ path: relativePath, data });

            else
                omitted.push(String(path));
        }

        if( entries.length === 0 )
            throw new AppLibraryError('There are no files to install.');

        if( !entries.some(entry => extensionOf(entry.path) === 'pff') )
            throw new AppLibraryError('This is not a CSPro application: it has no .pff file. Choose the folder that CSPro\'s "Deploy Application" made, or one with the .pff and .pen files.');

        const folder = stripFolders(entries);

        // the deployment specification says which files are only for the first installation
        const specification = await readSpecification(entries);
        const onlyOnFirstInstall = new Set(specification?.onlyOnFirstInstall.map(path => path.toLowerCase()));

        name ??= this._withoutNumberOfCopy(folder ?? ( specification?.name || options.otherName ), specification);

        const result = await this._install(name, entries.map(entry => ({
            path: entry.path,
            onlyOnFirstInstall: onlyOnFirstInstall.has(entry.path.toLowerCase()),
            load: () => readEntry(entry)
        })), { ...options, source: options.source || 'folder', revision: null });

        return { ...result, omitted };
    }

    /**
     * Installs or updates an application from a .zip archive.
     * @param {Uint8Array|ArrayBuffer|Blob} archive
     * @param {object} [options] name: the name of the archive, for an application that has no other name
     *        (see installFiles); onProgress and signal: see _install
     */
    async installZip(archive, { name, ...options } = {}) {
        const files = await readZip(archive);

        // archives made on a Mac carry a folder of the Finder's own files
        const useful = files.filter(file => !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(file.path.replaceAll('\\', '/')));

        return this.installFiles(null, useful, { ...options, source: 'zip', otherName: name });
    }

    /**
     * A browser that downloads an archive a second time names it "Survey (1).zip", and Windows a folder
     * likewise. Such a name is that of the application without the number when the application is known
     * under that name.
     */
    _withoutNumberOfCopy(name, specification) {
        const original = /^(.*\S)\s*\(\d+\)$/.exec(name ?? '')?.[1];

        if( original !== undefined && ( original.toLowerCase() === specification?.name.toLowerCase() || ( isUsableName(original) && this.isInstalled(original) ) ) )
            return original;

        return name;
    }


    // ----------------------------------------------------------------------------------------------
    // installing
    // ----------------------------------------------------------------------------------------------

    /**
     * Installs or updates an application.
     *
     * @param {string} name
     * @param {Array<object>} files path; load: loads the contents, and is given a function that it can
     *        tell how many bytes it has; onlyOnFirstInstall; size and sha256, when the server tells them
     * @param {object} options
     * @param {string} options.source where the files come from: "server", "folder" or "zip"
     * @param {string|null} options.revision the version of the server
     * @param {function({ done: number, total: number, path: string, bytes: number }): void} [options.onProgress]
     *        called as the files are loaded: how many there are and how many have been loaded, and how many
     *        bytes that is
     * @param {AbortSignal} [options.signal] cancels the installation while its files are loaded
     * @returns {Promise<{ name: string, directory: string, isUpdate: boolean, written: string[], kept: string[], missing: string[],
     *                     absent: string[], unusable: string[] }>}
     *          written: the files that were written; kept: those that the new version has in another version,
     *          and that stayed as they are because they were changed on this device; missing: the compiled
     *          programs that the application needs and that are not on this device; absent: other files that its
     *          deployment specification names and that nobody has; unusable: programs that the engine does not run
     *          and that nothing seems to need
     */
    async _install(name, files, options) {
        name = sanitizeName(name);

        const directory = directoryOf(name);
        const isUpdate = this.isInstalled(name);

        // (the folder can be there without an application: with data only, for example)
        const isNewFolder = !this.session.isDirectory(directory);

        // what the last installation had: { path in small letters: { print, size, sha256, contents } }
        const installed = this._readRecords().applications[name.toLowerCase()]?.files ?? null;

        const targets = files.map(file => ({ ...file, path: normalizeRelativePath(file.path), content: null, action: null }));
        const invalid = targets.findIndex(target => target.path === null);

        // (what is beside a data file depends on what happens to the data file)
        const inOrder = [...targets].sort((a, b) => ( baseOfCompanion(a.path ?? '') !== null ) - ( baseOfCompanion(b.path ?? '') !== null ));

        let written;
        let unusable;

        try {
            if( invalid >= 0 )
                throw new AppLibraryError(`The application has a file with a path that cannot be used: ${files[invalid].path}.`);

            await this._loadTargets(directory, inOrder, { isUpdate, installed, ...options });

            throwIfCanceled(options.signal);

            // From here to the call of persist nothing else runs.
            const update = this._createUpdate(directory, targets, { isUpdate, installed });

            // (looked at once more: a data file can have come into being while the files were loaded)
            for( const target of inOrder.filter(candidate => candidate.content !== null) )
                target.action = update.actionFor(target);

            written = targets.filter(target => target.action === 'write');

            unusable = this._checkPrograms(directory, written);
            this._writeFiles(directory, written, update.companionsToRemove(written));
        }

        catch( error ) {
            const consequence = isUpdate ? 'The version on this device was not changed.' : 'Nothing was installed.';

            throw new AppLibraryError(`${error?.message || error} ${consequence}`, { isCanceled: !!error?.isCanceled, refusal: error?.refusal ?? null });
        }

        this._writeRecord(name, {
            name,
            source: options.source,
            revision: options.revision ?? null,
            installedAt: new Date().toISOString(),
            files: this._describeTargets(directory, targets, installed)
        });

        try {
            await this.session.persist();
        }

        catch( error ) {
            // The new files are in memory. The browser is asked again to store them; until it does, its
            // storage has what was there before.
            if( !isNewFolder ) {
                throw new AppLibraryError(`${name} was ${isUpdate ? 'updated' : 'installed'}, but the browser did not store the new files (${reasonOf(error)}). ` +
                                          'If this page is closed or loaded again before the browser stores files again, ' +
                                          ( isUpdate ? 'the version before the update comes back.' : 'they are gone.' ), { isDone: true });
            }

            // Nothing of a new application is in the browser's storage: it is taken out of memory
            // too, so that it is not shown as installed.
            this.session.remove(directory);
            this._writeRecord(name, null);

            await this.session.persist().catch(() => { });

            throw new AppLibraryError(`${name} was not installed: the browser did not store its files (${reasonOf(error)}).`);
        }

        const missing = this._missingPrograms(directory);

        return {
            name, directory, isUpdate, missing, unusable,
            written: written.map(target => target.path),
            kept: targets.filter(target => target.action === 'keep').map(target => target.path),
            absent: this._absentFiles(directory, targets).filter(path => !missing.includes(fileNameOf(path)))
        };
    }

    /**
     * The files that are as the deployed application has them, whoever has written them: the installation, or the
     * engine when logic renewed the application (syncapp).
     * @returns {function(string): boolean} whether a file is one of those, by its path from the folder of the application
     */
    _asDeployed(directory) {
        const signatures = this._specificationOf(directory)?.signatures ?? { };

        return relativePath => {
            const signature = signatures[relativePath.toLowerCase()];

            return signature !== undefined && this.session.query('md5OfFile', `${directory}/${relativePath}`).toLowerCase() === signature;
        };
    }

    /** What the specification of the deployment names, and what is neither on this device nor among the new files. */
    _absentFiles(directory, targets) {
        const isNew = path => targets.some(target => target.path.toLowerCase() === path.toLowerCase());

        return ( this._specificationOf(directory)?.files ?? [] ).filter(path =>
            !isNew(path) && !this._isFile(`${directory}/${path}`) && this.session.unreadableUnder(`${directory}/${path}`).length === 0);
    }

    /**
     * The specification of the deployment of an application, read; null when there is none.
     * @param {string} directory
     * @param {Array<{ path: string, content: Uint8Array }>} [written] the files that it is going to have
     */
    _specificationOf(directory, written = []) {
        for( const name of SPECIFICATION_NAMES ) {
            const path = `${directory}/${name}`;
            const content = written.find(target => target.path.toLowerCase() === name)?.content ?? ( this._isFile(path) ? this.session.viewFile(path) : null );
            const specification = ( content !== null ) ? parseSpecification(decodeText(content)) : null;

            if( specification !== null )
                return specification;
        }

        return null;
    }

    /** The compiled programs that the PFFs of a folder start and that are not there, by their names. */
    _missingPrograms(directory) {
        const missing = new Map();

        for( const pff of this._findEntryPffs(directory) ) {
            const program = resolvePffProgram(pff.path, pff);

            if( program !== null && !this._isFile(program) )
                missing.set(program.toLowerCase(), fileNameOf(program));
        }

        return [...missing.values()];
    }

    /** Loads the contents of the files of an installation that are needed, and says what to do with each. */
    async _loadTargets(directory, targets, { isUpdate, installed, onProgress, signal }) {
        const update = this._createUpdate(directory, targets, { isUpdate, installed });
        let done = 0;
        let bytes = 0;

        for( const target of targets ) {
            throwIfCanceled(signal);

            target.action = update.actionFor(target);

            if( target.action === null || target.action === 'write' ) {
                target.content = await target.load(received => onProgress?.({ done, total: targets.length, path: target.path, bytes: bytes + received }));
                target.print = fingerprintOf(target.content);
                target.action = update.actionFor(target);

                bytes += target.content.length;
            }

            onProgress?.({ done: ++done, total: targets.length, path: target.path, bytes });
        }
    }

    /**
     * The rules of an update (see WHAT AN UPDATE DOES NOT REPLACE at the top of this file).
     */
    _createUpdate(directory, targets, { isUpdate, installed }) {
        const named = this._dataPathsOf(directory);
        const isAsDeployed = this._asDeployed(directory);
        const byPath = new Map(targets.map(target => [target.path.toLowerCase(), target]));

        const pathOf = relativePath => `${directory}/${relativePath}`;
        const installedAs = relativePath => installed?.[relativePath.toLowerCase()] ?? null;
        const isUnreadable = relativePath => this.session.unreadableUnder(pathOf(relativePath)).length > 0;
        const isThere = relativePath => this.session.exists(pathOf(relativePath)) || isUnreadable(relativePath);

        /** Whether a file on this device is as the last installation left it. */
        const isUntouched = relativePath => {
            const before = installedAs(relativePath);

            if( !this._isFile(pathOf(relativePath)) )
                return false;

            return ( before !== null && ( fingerprintOf(this.session.viewFile(pathOf(relativePath))) === before.print ||
                                          ( typeof before.contents === 'string' && this._contentsOf(pathOf(relativePath)) === before.contents ) ) ) ||
                   isAsDeployed(relativePath);
        };

        /** The same for a data file with what is beside it. */
        const isUntouchedData = relativePath =>
            COMPANION_ENDINGS_WITH_DATA.every(ending => !isThere(relativePath + ending) || isUntouched(relativePath + ending)) && isUntouched(relativePath);

        /**
         * What is to be done with a file of the new version: "write" it; "leave" the one that is there; or
         * "keep" the one that is there, although the new version has another one. Null when the answer
         * depends on the contents, and the file is not loaded yet.
         */
        const actionFor = ({ path, sha256, onlyOnFirstInstall, content, print }) => {
            const base = baseOfCompanion(path);
            const before = installedAs(path);

            // it goes with its data file: with the one of the new version, or with the one that is there
            if( base !== null ) {
                const target = byPath.get(base.toLowerCase());

                if( target )
                    return ( target.action === 'write' ) ? 'write' : 'leave';

                if( isThere(base) )
                    return 'leave';
            }

            // (a program that the browser has lost is always to be had again)
            if( isUpdate && onlyOnFirstInstall && ( isThere(path) || before !== null ) && !( isProgramFile(path) && isUnreadable(path) ) )
                return 'leave';

            if( !isThere(path) || isProgramFile(path) )
                return 'write';

            // (the server says that it has the file as it had it)
            if( typeof sha256 === 'string' && sha256 === before?.sha256 )
                return 'leave';

            if( content === null )
                return null;

            // (nobody knows what is in it, but it is the operator's)
            if( isUnreadable(path) )
                return 'keep';

            // (an error for the installation: _writeFiles)
            if( !this._isFile(pathOf(path)) )
                return 'write';

            if( print === before?.print || print === fingerprintOf(this.session.viewFile(pathOf(path))) )
                return 'leave';

            const canBeReplaced = ( installed !== null ) ? isUntouchedData(path) : !DATA_EXTENSIONS.has(extensionOf(path)) && !named.has(pathOf(path).toLowerCase());

            return canBeReplaced ? 'write' : 'keep';
        };

        /** What is beside the data files that are going to be replaced, and does not belong to the new ones. */
        const companionsToRemove = written => written.flatMap(({ path }) => COMPANION_ENDINGS.map(ending => path + ending))
            .filter(path => !byPath.has(path.toLowerCase()) && this._isFile(pathOf(path)));

        return { actionFor, companionsToRemove };
    }

    /** What the next update has to know of the files of this installation. */
    _describeTargets(directory, targets, installed) {
        const described = { ...installed };

        // (of what was not loaded, what is known is still right)
        for( const { path, content, print, sha256, action } of targets.filter(target => target.content !== null) ) {
            const key = path.toLowerCase();
            const before = installed?.[key];
            const description = { print, size: content.length };

            if( typeof sha256 === 'string' )
                description.sha256 = sha256;

            // Of a data file also what it contains, because opening it changes other parts of it. (What a
            // file contains that was not written is not asked: it is another one than that on this device.)
            const contents = ( before?.print === print ) ? before.contents : ( action !== 'keep' ) ? this._contentsOf(`${directory}/${path}`) : null;

            if( typeof contents === 'string' )
                description.contents = contents;

            described[key] = description;
        }

        return described;
    }

    /**
     * What a CSPro DB file contains, as a short text that stays the same when the engine only opens the
     * file; null for a file that the engine cannot read this way.
     */
    _contentsOf(path) {
        if( extensionOf(path) !== 'csdb' )
            return null;

        try {
            return this.session.query('fingerprintDataFile', path);
        }

        catch( error ) {
            if( this.session.isFatalError(error) )
                throw error;

            return null;
        }
    }

    /**
     * Looks at the PFFs and the programs that the application is going to have. One of the PFFs has to start CSEntry,
     * and the engine is asked whether it runs the programs among the new files.
     *
     * Not every program is named by a PFF that is there: a menu can write the PFF of its questionnaire when it needs
     * it. So the engine also has to run a program that the specification of the deployment names, and one that takes
     * the place of a program that it runs. Any other can be a leftover.
     *
     * @returns {string[]} the leftovers that the engine does not run
     */
    _checkPrograms(directory, written) {
        const isNew = path => written.some(target => target.path.toLowerCase() === path.toLowerCase());

        const pffs = [
            ...written.filter(target => extensionOf(target.path) === 'pff')
                      .map(target => ({ ...readPff(target.content), path: `${directory}/${target.path}`, relativePath: target.path })),
            ...this._findPffs(directory).filter(pff => !isNew(pff.relativePath))
        ];

        if( !pffs.some(pff => pff.appType === 'Entry') ) {
            const found = pffs.slice(0, 5).map(pff => `${pff.relativePath} starts ${describeAppType(pff.appType)}`);

            throw new AppLibraryError(`This is not an application for CSEntry: ${found.join(', ') || 'it has no .pff file'}.`);
        }

        const pathOf = relativePath => `${directory}/${relativePath}`;

        const needed = new Set([
            ...pffs.map(pff => resolvePffProgram(pff.path, pff)?.toLowerCase()),
            ...( this._specificationOf(directory, written)?.files ?? [] ).map(path => pathOf(path).toLowerCase())
        ]);

        const unusable = [];

        for( const { path, content } of written.filter(target => extensionOf(target.path) === 'pen') ) {
            const refusal = this._refusalOf(content);

            if( refusal === null )
                continue;

            if( needed.has(pathOf(path).toLowerCase()) || ( this._isFile(pathOf(path)) && this._refusalOf(this.session.viewFile(pathOf(path))) === null ) )
                throw new AppLibraryError(`This CSEntry Web does not run ${path}.`, { refusal });

            unusable.push(path);
        }

        return unusable;
    }

    /** What the engine says about a program that it does not run; null when it runs it. */
    _refusalOf(program) {
        try {
            this.session.writeFile(CHECKED_PROGRAM_PATH, program);
            this.session.query('checkCompiledApplication', CHECKED_PROGRAM_PATH);

            return null;
        }

        catch( error ) {
            if( !this.session.isEngineError(error) || this.session.isFatalError(error) )
                throw error;

            return error.message;
        }

        finally {
            this.session.remove(CHECKED_PROGRAM_PATH);
        }
    }

    /**
     * Writes files into the folder of an application, and removes others: all of that or, when one cannot
     * be written, nothing. Nothing else runs meanwhile, so the browser never stores a part of it (see
     * file-store.js).
     */
    _writeFiles(directory, files, removals) {
        const { FS } = this.session;
        const undo = [];

        const createDirectory = path => {
            if( this.session.isDirectory(path) )
                return;

            if( this.session.exists(path) )
                throw new Error(`${path.substring(path.lastIndexOf('/') + 1)} is a file here, not a folder`);

            createDirectory(path.substring(0, path.lastIndexOf('/')));

            FS.mkdir(path);
            undo.push(() => FS.rmdir(path));
        };

        const putAside = path => {
            const replaced = `${REPLACED_DIRECTORY}/${undo.length}`;

            // (its name can have other capitals than that of the new file)
            const original = FS.getPath(FS.lookupPath(path).node);

            FS.rename(original, replaced);
            undo.push(() => FS.rename(replaced, original));
        };

        try {
            createDirectory(directory);
            createDirectory(REPLACED_DIRECTORY);

            for( const path of removals )
                putAside(`${directory}/${path}`);

            for( const { path, content } of files ) {
                const target = `${directory}/${path}`;

                try {
                    createDirectory(target.substring(0, target.lastIndexOf('/')));

                    if( this.session.isDirectory(target) )
                        throw new Error('there is a folder of this name');

                    if( this.session.exists(target) )
                        putAside(target);

                    // (it can fail when the file has been made: there is no memory for its contents)
                    undo.push(() => this.session.remove(target));
                    FS.writeFile(target, content);
                }

                catch( error ) {
                    throw new AppLibraryError(`${path} could not be written (${messageOf(error)}).`);
                }
            }
        }

        catch( error ) {
            for( const step of undo.reverse() )
                step();

            throw error;
        }

        this.session.remove(REPLACED_DIRECTORY);
    }


    // ----------------------------------------------------------------------------------------------
    // the records: where each application came from, which version it is, and what its files were like
    // ----------------------------------------------------------------------------------------------

    _readRecords() {
        try {
            const records = JSON.parse(this.session.readTextFile(RECORDS_PATH));

            if( records && typeof records.applications === 'object' && records.applications !== null )
                return records;
        }

        catch {
            // nothing was installed yet
        }

        return { version: 1, applications: { } };
    }

    /** Writes the record of an application, or removes it (null). */
    _writeRecord(name, record) {
        const records = this._readRecords();

        if( record )
            records.applications[name.toLowerCase()] = record;

        else
            delete records.applications[name.toLowerCase()];

        this.session.writeFile(RECORDS_PATH, JSON.stringify(records));
    }
}


// --------------------------------------------------------------------------------------------------
// helpers
// --------------------------------------------------------------------------------------------------

/** The name of a folder for an application: one path part, without characters that file systems refuse. */
export function sanitizeName(name) {
    const usable = String(name ?? '').normalize('NFC').replace(/[\\/:*?"<>|\0-\x1F]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, '');
    const sanitized = Array.from(usable).slice(0, 100).join('').replace(/[. ]+$/, '');

    if( sanitized === '' )
        throw new AppLibraryError('The application needs a name.');

    return sanitized;
}

function isUsableName(name) {
    try {
        return sanitizeName(name) !== '';
    }

    catch {
        return false;
    }
}

/** The folder of an application. */
function directoryOf(name) {
    return `${APPLICATIONS_DIRECTORY}/${sanitizeName(name)}`;
}

/** Why the browser did not store the files, as a part of a sentence about the browser. */
function reasonOf(error) {
    switch( error?.name ) {
        case 'QuotaExceededError':
            return 'its storage is full';

        case 'TimeoutError':
            return 'it does not answer';

        case 'FilesTakenOverError':
            return 'another tab or window works with the files now';

        default:
            return error?.message || String(error);
    }
}

/** What went wrong when a file was written. */
function messageOf(error) {
    // (the engine's file system has only numbers for its errors)
    if( error?.name === 'ErrnoError' )
        return `error ${error.errno} of the file system`;

    return error?.message || String(error);
}

function throwIfCanceled(signal) {
    if( signal?.aborted )
        throw new AppLibraryError('The installation was canceled.', { isCanceled: true });
}

function fileNameOf(path) {
    return path.substring(path.lastIndexOf('/') + 1);
}

/** What an update always replaces: the programs, the PFFs, and the specification of the deployment. */
function isProgramFile(relativePath) {
    return ['pen', 'pff'].includes(extensionOf(relativePath)) || ( isSpecificationPath(relativePath) && !relativePath.includes('/') );
}

/** The data file that a file belongs to (see COMPANION_ENDINGS), or null. */
function baseOfCompanion(path) {
    return COMPANION.exec(path)?.[1] ?? null;
}

function isInside(directory, path) {
    return path.toLowerCase().startsWith(`${directory.toLowerCase()}/`);
}

/** The data files that the PFFs of an application have outside its folder, whether they exist or not. */
function dataElsewhere(directory, named) {
    return [...named.values()].filter(path => !isInside(directory, path));
}

/** The path of a file from a folder that it is not in: "../Data/Survey.csdb". */
function pathFrom(directory, path) {
    const from = directory.split('/');
    const to = path.split('/');
    let shared = 0;

    while( shared < from.length && from[shared].toLowerCase() === to[shared]?.toLowerCase() )
        ++shared;

    return [...from.slice(shared).map(() => '..'), ...to.slice(shared)].join('/');
}

/** The folder that contains everything, or null. */
function commonTopFolder(entries) {
    const [first] = entries[0].path.split('/', 1);

    return entries.every(entry => entry.path.startsWith(`${first}/`)) ? first : null;
}

/**
 * Takes the folders that contain everything out of the paths of the files: such a folder is the
 * application's own, not a part of it.
 * @returns {string|null} the name of that folder
 */
function stripFolders(entries) {
    let folder = null;

    for( ;; ) {
        const top = commonTopFolder(entries);

        // Inside its folder an application can have one folder only: "Survey/Menu/Menu.pff". It is another
        // case when Windows extracts Survey.zip, which has a folder "Survey", into a folder of that name,
        // and when the specification of the deployment is further down.
        const isApplicationItself = folder === null ||
                                    top?.toLowerCase() === folder.replace(/\s*\(\d+\)$/, '').toLowerCase() ||
                                    ( !entries.some(entry => isSpecificationPath(entry.path) && !entry.path.includes('/')) &&
                                      entries.some(entry => isSpecificationPath(entry.path) && entry.path.split('/').length === 2) );

        if( top === null || !isApplicationItself )
            return folder;

        for( const entry of entries )
            entry.path = entry.path.substring(top.length + 1);

        folder = top;
    }
}

/** The deployment specification among the files of an application, read; null when there is none. */
async function readSpecification(entries) {
    // (package.json, the newer name, before package.csds)
    const candidates = entries.filter(entry => isSpecificationPath(entry.path) && !entry.path.includes('/'))
                              .sort((a, b) => extensionOf(b.path).localeCompare(extensionOf(a.path)));

    for( const entry of candidates ) {
        const specification = parseSpecification(decodeText(await readEntry(entry)));

        if( specification !== null )
            return specification;
    }

    return null;
}

/** The contents of a file that the caller gave. */
async function readEntry({ path, data }) {
    if( data instanceof Uint8Array )
        return data;

    if( data instanceof ArrayBuffer )
        return new Uint8Array(data);

    try {
        return new Uint8Array(await data.arrayBuffer());
    }

    catch( error ) {
        throw new AppLibraryError(`${path} could not be read: ${error?.message || error}`);
    }
}

/**
 * A short text about some bytes: others have another one. (Not for somebody who wants to deceive: it is
 * there to find out whether a file has changed.)
 */
export function fingerprintOf(bytes) {
    // (words have to begin at a multiple of four)
    const aligned = ( bytes.byteOffset % 4 === 0 ) ? bytes : bytes.slice();
    const wordCount = aligned.length >>> 2;
    const words = new Uint32Array(aligned.buffer, aligned.byteOffset, wordCount);

    let a = 0x9E3779B1;
    let b = 0xC2B2AE3D;

    // (each step gives another result for another state and for another word)
    const add = word => {
        a = Math.imul(a ^ word, 0x85EBCA77);
        a = ( a << 13 ) | ( a >>> 19 );
        b = ( b + Math.imul(word, 0x27D4EB2F) ) | 0;
        b = Math.imul(( b << 17 ) | ( b >>> 15 ), 0x165667B1);
    };

    for( let i = 0; i < wordCount; ++i )
        add(words[i]);

    for( let i = wordCount * 4; i < aligned.length; ++i )
        add(aligned[i]);

    add(aligned.length);

    return `${( a >>> 0 ).toString(16).padStart(8, '0')}${( b >>> 0 ).toString(16).padStart(8, '0')}`;
}
