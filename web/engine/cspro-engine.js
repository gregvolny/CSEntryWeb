/**
 * The engine session: loads the CSPro engine (CSPro.js, CSPro.wasm and CSPro.data, built from the
 * wasm folder) and gives the page one object to work with it. The same module runs in a browser and
 * in Node (the tests use it).
 *
 *     const session = await createEngineSession({ ui });
 *     await session.command('initApplication', '/CSPro/csentry/My App/My App.pff');
 *     await session.command('start');
 *     const page = session.engine.getCurrentPage();
 *
 * Two kinds of engine functions exist:
 *
 *   - commands, which may show a dialog or use the network before they finish. They return a promise
 *     and only one can run at a time, so they are called with session.command(name, ...arguments),
 *     which runs them one after the other, and none of them while an action of a page has the engine
 *     (see WEB VIEWS);
 *   - queries (getCurrentPage, getFieldValues, getCaseTree, ...), which answer at once and are called
 *     directly on session.engine.
 *
 * The engine needs a browser with JavaScript Promise Integration (see isJspiAvailable): that is how
 * it waits for a dialog without freezing the page.
 *
 * THE UI OBJECT
 *
 * While a command runs, the engine asks the page to show things. It does so through the object given
 * as options.ui, all of whose functions are optional:
 *
 *   ui.request(type, payload)   something the engine waits for (a dialog, a GPS reading). Returns the
 *                               answer or a promise for it; undefined means "not supported here" and
 *                               the engine then does what it does without a user interface.
 *   ui.notify(type, payload)    something the engine does not wait for, or needs answered at once.
 *   ui.movementWanted()         logic run by a page (question text, a dialog) wants to move the case, or to end it.
 *                               Whoever has this function carries that out, with the command
 *                               processPossibleRequests, when it is time for it: what the operator has typed in
 *                               the field can be kept first.
 *   ui.pageChanged(page)        where this function is missing, the session has carried it out: page is where the
 *                               case is now (null when it has ended).
 *   ui.valuesChanged()          logic run by a page can have changed values, and wants no movement.
 *   ui.log(level, message)      messages of the engine ('info' or 'error').
 *   ui.requestFailed(type, error)  ui.request or ui.notify failed with an error. That is a defect of the
 *                               page, not one of the engine, which goes on as with "not supported here".
 *   ui.engineFailed(error)      an unexpected error cut off what the engine was doing (see WHEN THE
 *                               ENGINE FAILS).
 *   ui.storageFailed(error)     the browser does not store the files (see THE FILES); called when that
 *                               begins, and when the reason becomes another one. The name of the error
 *                               says it: QuotaExceededError (its storage is full), TimeoutError (it does
 *                               not answer), FilesTakenOverError (another page works with the files), or
 *                               another one.
 *   ui.storageSaved()           the files are stored again.
 *   ui.storageRestored()        the browser had deleted the stored files while the page was open; they
 *                               were in memory, and are stored again.
 *   ui.saving(isSaving)         a save takes longer than a moment (true), and has ended (false).
 *
 * The types and their payloads are listed in wasm/src/WebApplicationInterface.cpp.
 *
 * WHEN THE ENGINE FAILS
 *
 * Most errors are the engine saying no ("No case is open."): the function throws a CSProEngineError
 * and the engine is as it was. After any other error that comes out of it the engine cannot be used any
 * more:
 *
 *   - the engine ends its program (logic that cannot go on): the function throws an ExitStatus;
 *   - a fault in the engine's code: the function throws a WebAssembly.RuntimeError;
 *   - the browser has no room for what the engine does (logic that calls itself without an end, a file
 *     that does not fit into the memory): the function throws a RangeError;
 *   - an exception that the engine did not raise itself went through it, or one that it did cut off the
 *     movement from field to field, so nobody knows in what state it left the engine: the function
 *     throws a CSProEngineError whose unexpected is true (isUnexpectedError).
 *
 * isFatalError tells these from the others. An action of a page can cause them too (see
 * web-views.js), and then no command is there to find out. So whichever way it happens, the session
 * keeps the error in failure, tells ui.engineFailed, and refuses every later command with it. Nothing
 * of the engine goes on after that: a command that was waiting for a dialog or for the network ends
 * with the same error.
 *
 * The page then starts another engine, which goes on with the files:
 *
 *     const files = await session.abandon();
 *     session = await createEngineSession({ ui, files });
 *
 * THE FILES
 *
 * The engine's files (the applications and their data) are in memory, and the directory /CSPro is
 * kept in the browser's storage (file-store.js). The engine itself never waits for the storage; the
 * session saves what changed, all of it in one step:
 *
 *   - before a command gives its answer: when the promise of command resolves, what the command
 *     wrote (a case, for example) is in the browser's storage, or ui.storageFailed has been called;
 *   - before the engine's question to the operator is passed on (a dialog can stay open for long);
 *   - after an action of a page, before the page gets the answer of an asynchronous one;
 *   - every few seconds during a command that runs for long, and when the page is hidden.
 *
 * Some of what the engine has been told to store stays in its own memory for a time: the events of the
 * paradata log, lines that logic writes to a text file, cases that it adds to another data file. The
 * session has the engine write them into its files when a command has written something else (a case
 * has ended), when no case is open any more, and when the page is hidden or about to go away.
 *
 * A save that the browser refuses (the storage is full) does not make the command fail: the engine
 * has done its work, and the files are still in memory. The page is told (ui.storageFailed),
 * hasUnsavedWrites stays true, and every later save tries again. A browser that does not answer at
 * all counts as one that refuses: nothing waits for it longer than SAVE_TIME_LIMIT.
 *
 * WEB VIEWS
 *
 * The engine's HTML (question text, dialogs, reports) is shown in iframes and talks to the engine with
 * CSProActionInvoker. The page tells the session about each such iframe with attachWebView; see
 * web-views.js.
 */

import { FilesTakenOverError, FileStore } from './file-store.js';
import { WebViews } from './web-views.js';

const IS_NODE = typeof process === 'object' && !!process.versions?.node && typeof window === 'undefined';

/** The directory of the engine's file system that holds the applications and their data. */
export const APPLICATIONS_DIRECTORY = '/CSPro/csentry';

/** The directory that is kept between visits (in the browser: in IndexedDB). */
export const PERSISTENT_DIRECTORY = '/CSPro';

/** Where the engine says that its pages are when nobody serves them (see baseUrl below). */
export const UNSERVED_BASE_URL = 'http://localhost/';

/**
 * During a command that runs for long (a synchronization that receives many cases), what it has
 * written so far is saved now and then: at this interval in milliseconds, or less often when a save
 * takes long, so that saving stays a small part of the time.
 */
const SAVE_INTERVAL = 3000;
const SAVE_INTERVAL_PER_SAVE_DURATION = 20;

/** (A device that slept during a save makes it look as if it had taken hours.) */
const SAVE_INTERVAL_LIMIT = 5 * 60 * 1000;

/** While the browser refuses to store the files, it is asked again at this interval. */
const SAVE_INTERVAL_AFTER_FAILURE = 15000;

/**
 * The first time it is asked again sooner, unless it is known that this would not help: a browser
 * whose data is being deleted closes the connection to the database, and has a new one soon.
 */
const SAVE_INTERVAL_AFTER_SURPRISE = 2000;
const LASTING_STORAGE_FAILURES = ['QuotaExceededError', 'TimeoutError', 'FilesTakenOverError'];

/**
 * How long a save may take before nobody waits for it any more: this many milliseconds, and one more
 * for every so many bytes. (A browser that is well stores a hundred megabytes in about a second.)
 */
const SAVE_TIME_LIMIT = 30000;
const SAVE_BYTES_PER_MILLISECOND = 5000;

/** A save that takes longer than this many milliseconds is shown to the operator (ui.saving). */
const SAVE_SHOWN_AFTER = 1000;

/** How long an engine that is given up waits for its last save (see abandon). */
const LAST_SAVE_TIME_LIMIT = 5000;

/**
 * Whether this browser (or Node) can run the engine.
 * @returns {boolean}
 */
export function isJspiAvailable() {
    return typeof WebAssembly === 'object' &&
           typeof WebAssembly.Suspending === 'function' &&
           typeof WebAssembly.promising === 'function';
}

/** What browsers call themselves, in the order in which to look: most of them also name others. */
const BROWSERS = [
    ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
    ['Opera', /\bOPR\/(\d+)/],
    ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
    ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
    ['Safari', /\bVersion\/(\d+)\S* .*\bSafari\//],
    ['Node.js', /^Node\.js\/(\d+)/]
];

const SYSTEMS = [
    ['iPhone', /\biPhone\b/],
    ['iPad', /\biPad\b/],
    ['Android', /\bAndroid\b/],
    ['Windows', /\bWindows\b/],
    ['ChromeOS', /\bCrOS\b/],
    ['macOS', /\bMac OS X\b/],
    ['Linux', /\bLinux\b/]
];

/**
 * The browser, its version and the system that it runs on, as far as the browser says it. Logic gets this from getos, and
 * the log of an application has it, where the programs for other systems give the version of the system.
 * @param {string} [userAgent] what navigator.userAgent gives
 * @returns {string} such as "Chrome 159 (Windows)"
 */
export function nameOfBrowser(userAgent = '') {
    const [browser, pattern] = BROWSERS.find(([, pattern]) => pattern.test(userAgent)) ?? ['Browser'];
    const [system] = SYSTEMS.find(([, pattern]) => pattern.test(userAgent)) ?? [];

    return [browser, pattern?.exec(userAgent)[1], system && `(${system})`].filter(Boolean).join(' ');
}

/** The size of the screen in its own dots, as the programs for other systems count it: the log of an application has it. */
function sizeOfScreen(screen, dotsPerPixel = 1) {
    return screen ? { screenWidth: Math.round(screen.width * dotsPerPixel), screenHeight: Math.round(screen.height * dotsPerPixel) } : { };
}

/**
 * The files of the engine as this page has loaded them, by the address of CSPro.js. Every later engine of
 * the page is made of the same ones: it starts sooner and without a network, and it is the one that belongs
 * to the other modules of the page, also when the server has a newer version by then.
 */
const engineFiles = new Map();

/** What is said of two files of the engine that are of two builds. */
const differentVersions = (name, problem) =>
    `CSPro.js and ${name}, two parts of the CSPro engine, are of different versions and do not work together. ` +
    'Try again, because this browser can have kept an old one of them. When that does not help, whoever looks after the server ' +
    `has to put in CSPro.js, CSPro.wasm and CSPro.data of one version. (${problem})`;

/**
 * Whether the files of the engine are of the build that its script names (server/engine-files.js). They can start together
 * when they are not, and do something wrong. (Our own server does not give such files, but others do, and a browser or
 * something on the way can have kept one of them.)
 * @param {Record<string, string>|undefined} filesOfBuild the SHA-256 of each file, which the script exports; a script that
 *        was made in another way says nothing
 * @param {Record<string, ArrayBuffer|Uint8Array>} contents
 * @returns {Promise<Error|null>} what is wrong; null also where the browser does not compute it (at a plain http address)
 */
async function problemOfBuild(filesOfBuild, contents) {
    if( !filesOfBuild || !globalThis.crypto?.subtle )
        return null;

    const digests = await Promise.all(Object.entries(contents).map(async ([name, content]) => {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));

        return [name, Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')];
    }));

    const foreign = digests.find(([name, digest]) => typeof filesOfBuild[name] === 'string' && filesOfBuild[name] !== digest);

    return foreign ? new Error(differentVersions(foreign[0], `${foreign[0]} is not the file that CSPro.js names`)) : null;
}

/**
 * @returns {Promise<{ createCSProModule: function, program: WebAssembly.Module, data: ArrayBuffer, problem: Promise<Error|null> }>}
 *          problem: see problemOfBuild. The engine can be started meanwhile, but not used.
 */
function loadEngineFiles(moduleUrl) {
    let loading = engineFiles.get(moduleUrl.href);

    if( !loading ) {
        loading = ( IS_NODE && moduleUrl.protocol === 'file:' ) ? readEngineFiles(moduleUrl) : downloadEngineFiles(moduleUrl);

        engineFiles.set(moduleUrl.href, loading);

        // (what did not work is tried again for the next engine)
        loading.catch(() => engineFiles.delete(moduleUrl.href));
    }

    return loading;
}

async function downloadEngineFiles(moduleUrl) {
    const load = async (name, use) => {
        let problem;
        let differs = null;

        try {
            // (what follows a question mark in the address of CSPro.js is for the files next to it too)
            const response = await fetch(Object.assign(new URL(name, moduleUrl), { search: moduleUrl.search }));

            if( response.ok )
                return await use(response);

            problem = `the server answered ${response.status}`;

            // (server/app.js: it does not give a file of another build than CSPro.js)
            const text = ( response.status === 503 ) ? await response.text() : '';

            if( /^\S+ is of another build of the engine\b/.test(text) )
                differs = text;
        }

        catch( error ) {
            // (a TypeError is how a browser says that the network failed, before the answer or during it)
            problem = ( error instanceof TypeError ) ? 'the server cannot be reached, or the connection was lost' : error.message;
        }

        throw new Error(differs ? differentVersions(name, differs) : `${name}, a part of the CSPro engine, could not be loaded: ${problem}.`);
    };

    // the program, and what it was compiled from
    const compile = async response => {
        // (a browser compiles the program while it arrives when the server says what it is; not every server does)
        if( /^application\/wasm\b/i.test(response.headers.get('Content-Type') ?? '') )
            return Promise.all([WebAssembly.compileStreaming(response.clone()), response.arrayBuffer()]);

        const content = await response.arrayBuffer();

        return [await WebAssembly.compile(content), content];
    };

    const [{ default: createCSProModule, filesOfBuild }, [program, content], data] = await Promise.all([
        import(moduleUrl.href).catch(() => {
            throw new Error('CSPro.js, a part of the CSPro engine, could not be loaded.');
        }),
        load('CSPro.wasm', compile),
        load('CSPro.data', response => response.arrayBuffer())
    ]);

    return { createCSProModule, program, data, problem: problemOfBuild(filesOfBuild, { 'CSPro.wasm': content, 'CSPro.data': data }) };
}

async function readEngineFiles(moduleUrl) {
    const { readFile } = await import('node:fs/promises');
    const read = name => readFile(new URL(name, moduleUrl));

    const [{ default: createCSProModule, filesOfBuild }, [program, content], data] = await Promise.all([
        import(moduleUrl.href),
        read('CSPro.wasm').then(async content => [await WebAssembly.compile(content), content]),
        read('CSPro.data').then(content => new Uint8Array(content).buffer)
    ]);

    return { createCSProModule, program, data, problem: problemOfBuild(filesOfBuild, { 'CSPro.wasm': content, 'CSPro.data': data }) };
}

/**
 * Loads the engine.
 *
 * @param {object} [options]
 * @param {object} [options.ui] the object that shows things for the engine (see above)
 * @param {string|URL} [options.moduleUrl] where CSPro.js is; CSPro.wasm and CSPro.data are next to it
 * @param {string} [options.baseUrl] the URL under which the engine's pages are served; the page's
 *        service worker answers the requests (see file-server.js). Not needed when no page is shown.
 * @param {boolean} [options.htmlDialogs] whether the page can show dialogs that are pages (the default).
 *        When it cannot, the engine asks for the same things with the requests of the plain dialogs, also
 *        in an application that is made for the others.
 * @param {string} [options.username] the name that the logic function getusername returns
 * @param {string} [options.deviceId] the identifier that the logic function getdeviceid returns
 * @param {string} [options.localeLanguage] for example "fr" or "fr-FR"; the browser's language by default. The engine asks
 *        its questions in it, and an application that has it begins in it.
 * @param {boolean} [options.persistent] keep files between visits (the default in a browser)
 * @param {object} [options.database] where the files are kept between visits: the browser's
 *        IndexedDB by default (see file-store.js)
 * @param {object} [options.files] what abandon returned for the engine that this one replaces: the
 *        session goes on with those files, and does not read the browser's storage
 * @param {number} [options.saveTimeLimit] instead of SAVE_TIME_LIMIT
 * @param {object} [options.networkLimits] time limits for the engine's network requests, when they
 *        are to differ from the engine's own (see EngineSession.networkLimits)
 * @returns {Promise<EngineSession>}
 * @throws an error whose isOfProgram is true when the engine's own files are at fault: they could not be
 *         loaded, or do not work (together)
 */
export async function createEngineSession(options = {}) {
    if( !isJspiAvailable() ) {
        throw new Error('This browser cannot run the CSPro engine: it does not support JavaScript Promise Integration ' +
                        '(WebAssembly JSPI). Use a current version of Chrome or Edge, or another browser that has it.');
    }

    const session = new EngineSession(options);
    await session._load(options);
    return session;
}

export class EngineSession {
    constructor(options) {
        /** The object that shows things for the engine; it can be replaced at any time. */
        this.ui = options.ui || {};

        this.module = null;
        this.engine = null;

        /** Version, directories and the address of the engine's pages. */
        this.info = null;

        this.webViews = null;

        /** The error after which this engine cannot be relied on; null while all is well. */
        this.failure = null;

        /** The error of the browser when it last refused to store the files; null when they are stored. */
        this.storageFailure = null;

        // whether nothing of the engine goes on any more, and what waits for the engine until then: each
        // function ends one of these waits with an error (see _giveUp)
        this.isGivenUp = false;
        this._waits = new Set();

        this._queue = Promise.resolve();
        this._commandsWaiting = 0;
        this._programControlPending = false;
        this._programControlScheduled = false;

        // the files in the browser's storage (null: nothing is kept between visits)
        this._store = null;
        this._saveTimeLimit = options.saveTimeLimit ?? SAVE_TIME_LIMIT;
        this._saveQueued = false;
        this._saveTimer = null;
        this._onPageHidden = null;

        // the save that is waited for, and the one that the browser did not answer in time
        this._saving = null;
        this._silentSave = null;

        // what the engine could not write into its files when it was last asked to
        this._unwritten = '';

        this._closed = false;
    }

    async _load(options) {
        try {
            this.module = await this._startProgram(new URL(options.moduleUrl || '../CSPro.js', import.meta.url));
            this.engine = new this.module.CSProEngine();
        }

        catch( error ) {
            // (a RangeError is how a browser says that it has no memory left)
            throw Object.assign(error, { isOfProgram: !( error instanceof RangeError ) });
        }

        this.webViews = new WebViews(this);

        if( options.networkLimits )
            this.networkLimits(options.networkLimits);

        if( options.persistent ?? !IS_NODE )
            await this._mountPersistentDirectory(options);

        this.engine.configure({
            baseUrl: options.baseUrl || UNSERVED_BASE_URL,
            username: options.username || '',
            deviceId: options.deviceId || '',
            // (the engine looks for the language that comes before an underscore)
            localeLanguage: ( options.localeLanguage || ( typeof navigator === 'object' ? navigator.language : '' ) || '' ).replaceAll('-', '_'),
            browserName: nameOfBrowser(globalThis.navigator?.userAgent),
            ...sizeOfScreen(globalThis.screen, globalThis.devicePixelRatio),
            htmlDialogs: options.htmlDialogs ?? true
        });

        this.info = this.engine.getEngineInfo();
    }

    /** Loads the engine's files and starts its program. */
    async _startProgram(moduleUrl) {
        const files = await loadEngineFiles(moduleUrl);

        let startFailed;
        const failure = new Promise((resolve, reject) => { startFailed = reject; });

        const starting = files.createCSProModule({
            // (the engine's script waits for the program, but not for an error)
            instantiateWasm: (imports, receive) => {
                WebAssembly.instantiate(files.program, imports).then(instance => receive(instance, files.program)).catch(error => {
                    // (the program asks for something that this script does not have)
                    startFailed(( error instanceof WebAssembly.LinkError ) ?
                        new Error(differentVersions('CSPro.wasm', error.message), { cause: error }) : error);
                });

                return { };
            },

            // (a copy, because the engine's file system works in it)
            getPreloadedPackage: () => files.data.slice(0),

            print: text => this._log('info', text),
            printErr: text => this._log('error', text),
            csproHost: {
                request: (type, payload) => this._request(type, payload),
                notify: (type, payload) => this._notify(type, payload)
            },
            csproOnUnexpectedError: error => this._engineFailed(error),

            // the engine's program gave up (the call that was running then ends with the same error)
            onAbort: reason => this._engineFailed(new WebAssembly.RuntimeError(`Aborted(${reason ?? ''})`))
        });

        const module = await Promise.race([starting, failure]).catch(async error => {
            throw ( await files.problem ) ?? error;
        });

        const problem = await files.problem;

        if( problem !== null )
            throw problem;

        return module;
    }


    // ----------------------------------------------------------------------------------------------
    // commands
    // ----------------------------------------------------------------------------------------------

    /**
     * Runs a command of the engine when the commands before it have finished.
     * @param {string} name the name of a function of the engine that returns a promise
     * @returns {Promise<*>} what the function returns
     */
    command(name, ...parameters) {
        const run = async () => {
            try {
                if( this._closed )
                    throw new Error('The engine has been closed.');

                if( this.failure )
                    throw this.failure;

                if( typeof this.engine[name] !== 'function' )
                    throw new Error(`The engine has no function named ${name}.`);

                // (this goes on before a page has the answer of its action, and can ask for the next one)
                while( this.module.csproActivationCount() > 0 )
                    await this._untilGivenUp(this.module.csproWhenIdle());

                return await this._guarded(() => this.engine[name](...parameters));
            }

            finally {
                // What the command wrote is in the browser's storage before its answer is given. (What
                // the engine still holds in memory changes other files, which are then saved too, so
                // that is not done after every field: see THE FILES.)
                if( this._store?.hasChanges || !this._isCaseOpen() )
                    this._writeUnwrittenData();

                await this._saveChanges();

                --this._commandsWaiting;
            }
        };

        ++this._commandsWaiting;

        const result = this._queue.then(run);
        this._queue = result.catch(() => { });

        return result;
    }

    /**
     * Asks the engine something that it answers at once. (session.engine has the same functions. Here the
     * session notices it when the engine fails, which it can when it looks at a file that is damaged.)
     */
    query(name, ...parameters) {
        if( this.failure )
            throw this.failure;

        if( typeof this.engine[name] !== 'function' )
            throw new Error(`The engine has no function named ${name}.`);

        return this._guarded(() => this.engine[name](...parameters));
    }

    /** Whether a command is running or waiting to run, or an action of a web view is running. */
    get busy() {
        return this._commandsWaiting > 0 || ( !this.isGivenUp && this.module.csproActivationCount() > 0 );
    }

    /** Resolves when the engine is doing nothing: no command, and no action of a web view. */
    async whenIdle() {
        do {
            await this._queue;

            // (an engine that has failed never becomes idle, and does nothing either)
            if( !this.isGivenUp )
                await this._untilGivenUp(this.module.csproWhenIdle()).catch(() => { });
        } while( this.busy );
    }

    /** Whether an error is one that the engine reported (as opposed to a defect of the page). */
    isEngineError(error) {
        return !!this.module && error instanceof this.module.CSProEngineError;
    }

    /**
     * Whether something was refused because the engine was in the middle of something else: an action
     * of a page (logic run from question text, for example) that has not finished. (A command waits for it.)
     */
    isBusyError(error) {
        return this.isEngineError(error) && /engine is busy/i.test(error.message);
    }

    /**
     * Whether an error is one that the engine did not raise itself: it cut off what the engine was
     * doing, and this session cannot be used any more (see failure).
     */
    isUnexpectedError(error) {
        return this.isEngineError(error) && error.unexpected === true;
    }

    /**
     * Whether an error means that this engine cannot be used any more: it is the one that ended this engine,
     * or of a kind that ends every engine (see WHEN THE ENGINE FAILS).
     */
    isFatalError(error) {
        if( this.failure !== null && error === this.failure )
            return true;

        if( this.isUnexpectedError(error) || error?.name === 'ExitStatus' )
            return true;

        if( typeof WebAssembly !== 'object' )
            return false;

        return error instanceof WebAssembly.RuntimeError ||
               ( typeof WebAssembly.SuspendError === 'function' && error instanceof WebAssembly.SuspendError );
    }

    /**
     * Calls the engine, and notes it when the call ends with an error after which the engine cannot
     * be used. Everything that can make the engine fail goes through here: the commands, and the
     * actions of the pages. The promise of a call that is still waiting when the engine fails for
     * another reason is rejected with that failure.
     * @param {function(): *} call calls the engine and nothing else; returns a value or a promise
     */
    _guarded(call) {
        const failed = error => {
            // The engine says no with an error of its own, and refuses what it is given before it does
            // anything with a BindingError. Every other error cut off what it was doing.
            const isAnswer = ( this.isEngineError(error) && !error.unexpected ) || error?.name === 'BindingError';

            if( !isAnswer )
                this._engineFailed(error);

            throw error;
        };

        let result;

        try {
            result = call();
        }

        catch( error ) {
            failed(error);
        }

        return ( result && typeof result.then === 'function' ) ? this._untilGivenUp(result.then(undefined, failed)) : result;
    }

    /**
     * A promise that is settled as another one is, or rejected when the engine is given up first: the
     * other one may then never be settled.
     */
    _untilGivenUp(promise) {
        return new Promise((resolve, reject) => {
            this._waits.add(reject);

            promise.then(resolve, reject).finally(() => this._waits.delete(reject));
        });
    }

    /** Sees to it that nothing of the engine goes on, and tells everything that waits for it. */
    _giveUp(error) {
        if( this.isGivenUp )
            return;

        this.isGivenUp = true;

        // (the engine can fail while its module is still starting)
        this.module?.csproAbandon();

        const waits = [...this._waits];

        this._waits.clear();
        waits.forEach(reject => reject(error));
    }

    _engineFailed(error) {
        if( this.failure || this._closed )
            return;

        this.failure = error;

        this._giveUp(error);

        this._log('error', `The engine stopped because of an unexpected error: ${error?.message || error}`);
        this._tell('engineFailed', error);
    }


    // ----------------------------------------------------------------------------------------------
    // what the engine asks of the page
    // ----------------------------------------------------------------------------------------------

    async _request(type, payload) {
        // The engine waits for the operator now, perhaps for long: what it has written so far is
        // put into the browser's storage first.
        if( this._store?.hasChanges )
            await this._saveChanges();

        // (the page shows nothing for an engine that was given up meanwhile, which waits for no answer)
        if( this.isGivenUp )
            return undefined;

        try {
            return ( typeof this.ui.request === 'function' ) ? await this.ui.request(type, payload) : undefined;
        }

        catch( error ) {
            return this._requestFailed(type, error);
        }
    }

    _notify(type, payload) {
        if( this.isGivenUp )
            return undefined;

        // what concerns a web view is handled here
        if( type === 'engineProgramControlExecuted' ) {
            // (this comes in the middle of the action)
            if( typeof this.ui.movementWanted === 'function' )
                this._tell('movementWanted');

            else
                this._programControlPending = true;

            return true;
        }

        const handled = this.webViews.notify(type, payload);

        if( handled !== undefined )
            return handled;

        try {
            return ( typeof this.ui.notify === 'function' ) ? this.ui.notify(type, payload) : undefined;
        }

        catch( error ) {
            return this._requestFailed(type, error);
        }
    }

    /** The page failed at what the engine asked for: the engine gets the answer of a page that cannot do it. */
    _requestFailed(type, error) {
        this._log('error', `The page failed at "${type}": ${error?.stack || error}`);
        this._tell('requestFailed', type, error);

        return undefined;
    }

    /** Tells the page something, if its user interface has a function for it. */
    _tell(name, ...parameters) {
        if( typeof this.ui[name] !== 'function' )
            return;

        try {
            this.ui[name](...parameters);
        }

        catch( error ) {
            this._log('error', `ui.${name} failed: ${error?.message || error}`);
        }
    }

    _log(level, text) {
        if( typeof this.ui.log === 'function' )
            this.ui.log(level, text);

        else if( level === 'error' )
            console.error('[engine]', text);

        else
            console.log('[engine]', text);
    }

    /**
     * Called by the web views when an action of a page has finished. Logic that a page runs can ask
     * for a movement (skip, advance, endgroup, stop ...); unless the page does that itself (see
     * ui.movementWanted), the engine carries it out here, once it is doing nothing else, and the page is told
     * where the case is now.
     * @param {boolean} [ranLogic] whether the action ran logic, or changed a value itself
     */
    _afterWebMessage(ranLogic = false) {
        // what the action wrote (a setting, for example) goes to the browser's storage
        this._saveSoon();

        if( this.isGivenUp )
            return;

        if( ranLogic && !this._programControlPending )
            this._tell('valuesChanged');

        if( !this._programControlPending || this._programControlScheduled )
            return;

        this._programControlScheduled = true;

        Promise.resolve().then(async () => {
            let page;

            try {
                await this.whenIdle();
                this._programControlPending = false;
                page = await this.command('processPossibleRequests');
            }

            catch( error ) {
                this._log('error', `The movement that a page asked for failed: ${error?.message || error}`);
                return;
            }

            finally {
                this._programControlScheduled = false;
            }

            if( typeof this.ui.pageChanged === 'function' )
                this.ui.pageChanged(page);
        });
    }


    // ----------------------------------------------------------------------------------------------
    // web views
    // ----------------------------------------------------------------------------------------------

    /**
     * Tells the engine about an iframe that shows one of its pages.
     * @param {Window} frameWindow the window of the iframe (iframe.contentWindow)
     * @param {object} [options] see WebViews.attach
     * @returns {object} the web view; call its detach function when the iframe is removed
     */
    attachWebView(frameWindow, options) {
        return this.webViews.attach(frameWindow, options);
    }


    // ----------------------------------------------------------------------------------------------
    // network requests
    // ----------------------------------------------------------------------------------------------

    /**
     * The time limits of the engine's network requests (synchronization, CS.Network), in milliseconds;
     * 0 means no limit. A request that reaches one ends with an error that says so.
     *
     *   response      from the start of a request until the status and the headers have arrived
     *   stall         the longest time that the body of a response may stand still
     *   uploadSpeed   bytes per second: a request that carries data gets, on top of the response
     *                 limit, the time that its data takes at this speed
     *
     * @param {object} [limits] the limits to change
     * @returns {object} the limits as they are then
     */
    networkLimits(limits) {
        return this.module.csproNetworkLimits(limits);
    }

    /**
     * Ends the network requests that the engine is waiting for; the engine takes them as cancelled.
     * @param {number} [webViewId] only the requests that the actions of this web view made
     * @returns {number} how many requests were ended
     */
    cancelRequests(webViewId = 0) {
        return this.module.csproCancelRequests(webViewId);
    }


    // ----------------------------------------------------------------------------------------------
    // files
    // ----------------------------------------------------------------------------------------------

    get FS() {
        return this.module.FS;
    }

    exists(path) {
        return this.FS.analyzePath(path).exists;
    }

    isDirectory(path) {
        const details = this.FS.analyzePath(path);
        return details.exists && this.FS.isDir(details.object.mode);
    }

    /** The names in a directory (not "." and ".."), or an empty list when it does not exist. */
    list(path) {
        if( !this.isDirectory(path) )
            return [];

        return this.FS.readdir(path).filter(name => name !== '.' && name !== '..');
    }

    /** @returns {Uint8Array} */
    readFile(path) {
        return this.FS.readFile(path);
    }

    /**
     * The contents of a file as they are in memory. They are not a copy: they are to be looked at before
     * anything else runs, and not to be changed.
     * @returns {Uint8Array}
     */
    viewFile(path) {
        const { node } = this.FS.lookupPath(path, { follow: true });

        return node.contents.subarray(0, node.usedBytes);
    }

    readTextFile(path) {
        return this.FS.readFile(path, { encoding: 'utf8' }).replace(/^\uFEFF/, '');
    }

    /** Writes a file, creating the directories on the way. */
    writeFile(path, content) {
        const directory = path.substring(0, path.lastIndexOf('/'));

        if( directory )
            this.FS.mkdirTree(directory);

        this.FS.writeFile(path, content);
    }

    /** Removes a file or a directory with everything in it. */
    remove(path) {
        const details = this.FS.analyzePath(path);

        if( !details.exists )
            return;

        if( this.FS.isDir(details.object.mode) ) {
            for( const name of this.list(path) )
                this.remove(`${path}/${name}`);

            this.FS.rmdir(path);
        }

        else {
            this.FS.unlink(path);
        }
    }

    /**
     * Removes files or directories that no other file belongs to, as an application is one with its data,
     * also what the browser has stored of them but could not deliver (unreadableFiles). When the storage of
     * the browser is full, such a removal makes room in it (see file-store.js).
     */
    removeWhole(paths) {
        for( const path of paths ) {
            this.remove(path);
            this.discardUnreadable(path);
        }

        this._store?.noteRemoved(paths);
    }

    async _mountPersistentDirectory({ database, files = null }) {
        const store = new FileStore(this.module, PERSISTENT_DIRECTORY, files?.database ?? database);

        store.onRestored = () => {
            this._log('info', 'The browser had deleted the stored files. They have been stored again.');
            this._tell('storageRestored');
        };

        await store.mount(files);

        this._store = store;

        // (the page still shows what the engine before this one told it)
        this.storageFailure = files?.storageFailure ?? null;

        if( files === null ) {
            for( const { path, error } of store.unreadable )
                this._log('error', `A file that the browser has stored could not be used: ${path} (${error?.message || error}). It was left as it is.`);
        }

        // the directories that the engine created when it started are under the mounted directory
        for( const directory of [ APPLICATIONS_DIRECTORY, `${PERSISTENT_DIRECTORY}/app`, `${PERSISTENT_DIRECTORY}/downloads` ] )
            this.FS.mkdirTree(directory);

        // a page that is hidden can be closed by the browser without another word (a phone does it)
        if( typeof document === 'object' ) {
            this._onPageHidden = event => {
                if( event.type === 'pagehide' || document.visibilityState === 'hidden' ) {
                    this._writeUnwrittenData();
                    this._saveChanges();
                }
            };

            document.addEventListener('visibilitychange', this._onPageHidden);
            window.addEventListener('pagehide', this._onPageHidden);
        }

        this._watchChanges();
    }

    /**
     * The stored files that the browser could not deliver when the session started, or that could not
     * be used: [{ path, error }]. They are left in the browser's storage as they are, until another file
     * takes their place or they are removed (discardUnreadable).
     */
    get unreadableFiles() {
        return this._store?.unreadable ?? [];
    }

    /** Those of the unreadableFiles that are at a path or under it. */
    unreadableUnder(path) {
        return this._store?.unreadableUnder(path) ?? [];
    }

    /** Has the next save remove the unreadableFiles that are at a path or under it. */
    discardUnreadable(path) {
        this._store?.discardUnreadable(path);
    }

    /**
     * Whether something that was saved in the engine's files (a case, an application that was
     * installed) is not in the browser's storage: for a moment, while it is being written there, or
     * for as long as the browser refuses it (storageFailure).
     */
    get hasUnsavedWrites() {
        return !!this._store && !this._closed && ( this._store.hasChanges || this._saving !== null || this._silentSave !== null );
    }

    /**
     * For the moment when the page may be about to go away: starts to save everything that the engine
     * has been told to store.
     * @returns {boolean} whether something is not in the browser's storage yet, so that the page
     *          should ask the operator to stay
     */
    saveBeforeLeaving() {
        this._writeUnwrittenData();

        const isUnsaved = this.hasUnsavedWrites;

        if( isUnsaved )
            this._saveChanges();

        return isUnsaved;
    }

    _isCaseOpen() {
        try {
            return !this.isGivenUp && !this._closed && this.engine.getState().caseOpen === true;
        }

        catch {
            return false;
        }
    }

    /**
     * Has the engine put into its files what it has been told to store and still holds in its own
     * memory (wasm/src/UnwrittenData.h). It can be called at any time, also while a command waits for a
     * dialog. What the engine cannot write stays where it is, for the next time.
     */
    _writeUnwrittenData() {
        if( !this._store || this.isGivenUp || this._closed )
            return;

        let problems;

        try {
            problems = this._guarded(() => this.engine.writeUnwrittenData()).join('\n');
        }

        catch( error ) {
            // (when the engine failed, that has been told: _engineFailed)
            problems = error?.message || String(error);
        }

        // (said once, and not again after every case)
        if( problems !== '' && problems !== this._unwritten )
            this._log('error', `Something that the engine holds in memory could not be written: ${problems}`);

        this._unwritten = problems;
    }

    /**
     * Saves the changed files to the browser's storage now. Resolves when they are there; rejects
     * when the browser refused, or did not answer in time (the files are then still in memory, and
     * every later save tries again). A call during a save waits for that save and then saves what
     * changed since.
     */
    async persist() {
        while( this._store && !this._closed ) {
            // one save at a time; when it fails, whoever waited for it fails with it
            if( this._saving ) {
                await this._saving;
                continue;
            }

            // The browser has not answered a save: the next one would wait behind it. When it does
            // answer, what has changed is saved at once (_save). And when another page works with the
            // files, this one must not write them any more.
            if( this._silentSave || this.storageFailure instanceof FilesTakenOverError )
                throw this.storageFailure;

            if( this._store.hasChanges ) {
                const saving = this._save();

                this._saving = saving;

                try {
                    await saving;
                }

                catch( error ) {
                    this._storageFailed(error);
                    throw error;
                }

                finally {
                    this._saving = null;
                }
            }

            this._storageWorks();
            return;
        }
    }

    /** One save of the store, for which nobody waits longer than the time limit. */
    _save() {
        const store = this._store;
        const started = performance.now();
        const saving = store.save();

        return new Promise((resolve, reject) => {
            let isShown = false;
            let limitTimer = null;

            const shownTimer = setTimeout(() => {
                isShown = true;
                this._tell('saving', true);
            }, SAVE_SHOWN_AFTER);

            const stopWaiting = () => {
                clearTimeout(shownTimer);
                clearTimeout(limitTimer);

                if( isShown )
                    this._tell('saving', false);

                isShown = false;
            };

            const look = () => {
                // (how much there is to write is known once the database is open)
                const limit = this._saveTimeLimit + store.bytesOnTheirWay / SAVE_BYTES_PER_MILLISECOND;
                const remaining = started + limit - performance.now();

                if( remaining > 0 ) {
                    limitTimer = setTimeout(look, remaining);
                    return;
                }

                this._silentSave = saving;

                stopWaiting();
                reject(Object.assign(new Error('The browser does not answer.'), { name: 'TimeoutError' }));
            };

            look();

            saving.then(resolve, reject).finally(() => {
                stopWaiting();

                if( this._silentSave === saving ) {
                    this._silentSave = null;
                    this._saveChanges();
                }
            });
        });
    }

    /**
     * Saves the changed files and tells the page when the browser refuses; never rejects.
     * @returns {Promise<boolean>} whether the files are in the browser's storage
     */
    async _saveChanges() {
        try {
            await this.persist();
            return true;
        }

        catch {
            // the page has been told (_storageFailed)
            return false;
        }
    }

    /**
     * Saves the changed files when what is running now has finished (several calls lead to one
     * save: a page that changes ten settings in a row has them saved together).
     */
    _saveSoon() {
        if( !this._store || this._closed || this._saveQueued )
            return;

        this._saveQueued = true;

        queueMicrotask(() => {
            this._saveQueued = false;
            this._saveChanges();
        });
    }

    /** Saves the changed files to the browser's storage soon. */
    schedulePersist() {
        this._saveSoon();
    }

    /**
     * Saves now and then what a command that runs for long has written so far, and asks again when
     * the browser has refused to store the files.
     */
    async _watchChanges() {
        this._saveTimer = null;

        if( this._store?.hasChanges && !this._saving )
            await this._saveChanges();

        // (a save that was refused has already said when the next one is tried: _storageFailed)
        if( this._saveTimer === null )
            this._watchChangesLater();
    }

    /** @param {number} [interval] when, in milliseconds, instead of what the last saves tell */
    _watchChangesLater(interval) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;

        if( !this._store || this._closed )
            return;

        interval ??= this.storageFailure ? SAVE_INTERVAL_AFTER_FAILURE :
            Math.min(Math.max(SAVE_INTERVAL, SAVE_INTERVAL_PER_SAVE_DURATION * this._store.lastSaveDuration), SAVE_INTERVAL_LIMIT);

        this._saveTimer = setTimeout(() => this._watchChanges(), interval);

        // (in Node: a program does not stay alive for this)
        this._saveTimer.unref?.();
    }

    _storageFailed(error) {
        // (an answer that comes when the next session has the files: that one tells the page about them)
        if( this._closed )
            return;

        // (what to do about a storage that is full is something else than about one that does not answer)
        const isKnown = this.storageFailure !== null && this.storageFailure.name === error?.name;

        this.storageFailure = error;

        // (the interval after a failure is another one)
        this._watchChangesLater(( isKnown || LASTING_STORAGE_FAILURES.includes(error?.name) ) ? undefined : SAVE_INTERVAL_AFTER_SURPRISE);

        if( isKnown )
            return;

        this._log('error', `The browser did not store the files: ${error?.message || error}`);
        this._tell('storageFailed', error);
    }

    _storageWorks() {
        if( this.storageFailure === null )
            return;

        this.storageFailure = null;

        this._log('info', 'The files are stored in the browser again.');
        this._tell('storageSaved');
    }

    /** Stops following the files, and returns the store (null when nothing is kept). */
    _stopKeepingFiles() {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;

        if( this._onPageHidden ) {
            document.removeEventListener('visibilitychange', this._onPageHidden);
            window.removeEventListener('pagehide', this._onPageHidden);
            this._onPageHidden = null;
        }

        const store = this._store;

        this._store = null;

        return store;
    }


    // ----------------------------------------------------------------------------------------------
    // the end
    // ----------------------------------------------------------------------------------------------

    /**
     * Gives up an engine that has stopped working (a fatal error inside it), so that the page can
     * start another one in its place. Nothing of the engine goes on after this call has begun.
     *
     * The files are saved a last time. What this returns holds them as they are in memory, whether
     * the browser has stored them or not: the next session goes on with them (options.files of
     * createEngineSession), so that nothing is lost while the browser refuses to store files.
     *
     * @returns {Promise<object|null>} null when this session keeps no files
     */
    async abandon() {
        if( this._closed )
            return null;

        this._giveUp(this.failure ?? new Error('The engine has been closed.'));

        // (a failure has been told to the page: _storageFailed; and what a browser that does not answer
        // has not stored goes to the next session)
        let timer;

        await Promise.race([
            this._saveChanges(),
            new Promise(resolve => { timer = setTimeout(resolve, Math.min(LAST_SAVE_TIME_LIMIT, this._saveTimeLimit)); })
        ]);

        clearTimeout(timer);

        const store = this._stopKeepingFiles();

        this._closed = true;

        this.webViews?.dispose();

        return store ? { ...store.handOver(), storageFailure: this.storageFailure } : null;
    }

    /** Closes the application that is open, saves the files and releases the engine. */
    async close() {
        if( this._closed )
            return;

        try {
            await this._queue;

            if( !this.isGivenUp ) {
                // (the command would wait for it, perhaps for ever)
                if( this.module.csproActivationCount() > 0 )
                    throw new Error('an action of a page has not come to its end.');

                await this.command('closeApplication');
            }
        }

        catch( error ) {
            this._log('error', `Closing the application failed: ${error?.message || error}`);
        }

        this.webViews.dispose();

        await this._saveChanges();

        this._stopKeepingFiles()?.close();
        this._closed = true;

        // (the memory of an engine that has failed is released with the page)
        if( !this.isGivenUp )
            this.engine.delete();
    }
}
