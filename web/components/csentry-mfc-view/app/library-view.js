/**
 * The start screen: the applications on this device, those that the server offers, and installing
 * one from this computer.
 */

import { append, clear, download, formatSize, h } from './dom.js';
import { explainLoadProblem } from './load-problems.js';

/** While an application is installed, the screen is drawn again after so many milliseconds at the earliest. */
const PROGRESS_INTERVAL = 100;

export class LibraryView {
    /**
     * @param {HTMLElement} container the element that the screen fills
     * @param {object} options
     * @param {function(): object} options.getLibrary the application library (web/engine/app-library.js)
     * @param {function(): object} options.getSession the engine session
     * @param {object} options.dialogs the dialogs
     * @param {function(string): void} options.open opens the application of a PFF file
     * @param {function(function(): Promise<void>): void} options.run runs something that changes the files of
     *        the engine, or asks the operator before that; not while something else runs
     * @param {function(): boolean} options.canRun whether no application is open and nothing runs
     * @param {function(string): void} options.say shows a line below whatever is open
     * @param {object} [options.pwa] what is shown of CSEntry Web as an installed application (pwa-view.js)
     */
    constructor(container, options) {
        this.options = options;
        this.element = h('div', { class: 'cs-library' });
        this.problem = null;
        this.notice = null;

        /** What is being done, during which nothing else can be asked for (see setBusy); null: nothing. */
        this.busy = null;
        this._cancel = null;

        /** Each starts an installation that waits until no application is open (see _install). */
        this._postponed = [];

        /** Something that stays true while the page is open (the pages of applications cannot be shown). */
        this.warning = null;
        this.serverApplications = null;
        this.serverProblem = null;

        // the last question to the server, and the applications that were on this device when it was last looked at
        this._question = 0;
        this._installed = [];

        // the parts of the screen that render() shows, and what each of them showed last
        this._inner = null;
        this._parts = new Map();

        container.append(this.element);
    }

    setVisible(visible) {
        this.element.style.display = visible ? '' : 'none';
    }

    /**
     * Shows a message instead of the library: the engine is starting, or cannot start.
     * @param {string} message
     * @param {object} [options] problem: the message is bad news; action: { caption, run } for a button
     */
    showMessage(message, { problem = false, action = null } = {}) {
        this._inner = null;

        clear(this.element).append(h('div', { class: 'inner' },
            h('h1', null, 'CSEntry Web'),
            h('div', { class: problem ? 'problem' : 'lead', role: problem ? 'alert' : 'status' }, message),
            action ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: action.run }, action.caption)) : null));
    }

    /** Shows the screen and asks the server what it offers. */
    async refresh() {
        const library = this.options.getLibrary();
        const question = ++this._question;

        this.render();

        let applications = null;
        let problem = null;

        try {
            applications = await library.listServer();
        }

        catch( error ) {
            problem = error.message;
        }

        // (The answer can come late: the server was asked again meanwhile, another engine has the files,
        // or the screen shows a message, which stays.)
        if( question !== this._question || library !== this.options.getLibrary() || this._inner === null )
            return;

        this.serverApplications = applications;
        this.serverProblem = problem;
        this.render();
    }

    /**
     * Shows what is being done: until that is over the operator can ask for nothing else here.
     * @param {string|null} text null: it is over
     * @param {(function(): void)|null} [cancel] ends it early, when it can be ended
     */
    setBusy(text, cancel = null) {
        this.busy = text;
        this._cancel = cancel;

        if( this._inner !== null )
            this.render();
    }

    /** Asks the server again, when it could not say what it offers. */
    async askServerAgain() {
        if( this.serverProblem === null || this.busy !== null )
            return;

        this.serverProblem = null;

        await this.refresh();
    }

    /**
     * Shows the screen, part by part. A part that shows what it showed before is left as it is: a
     * browser does not click a button that was replaced between the press of the mouse and its
     * release, and the answer of the server can arrive at that moment.
     */
    render() {
        const library = this.options.getLibrary();
        const session = this.options.getSession();
        const disabled = this.busy !== null || !!this.options.pwa?.restarting;

        // (what is installed does not change while something is being installed, which can be thousands of files)
        if( library && this.busy === null ) {
            this._installed = library.list();
            this.serverApplications &&= library.compareWithDevice(this.serverApplications);
        }

        const installed = library ? this._installed : [];

        if( this._inner === null ) {
            this._inner = h('div', { class: 'inner' });
            this._parts = new Map();

            clear(this.element).append(this._inner);
        }

        const unreadable = ( session?.unreadableFiles ?? [] ).map(file => file.path);

        this._part('messages', [this.warning, unreadable, this.notice, this.problem], () => [
            h('h1', null, 'CSEntry Web'),
            h('p', { class: 'lead' }, 'CSPro data entry in the browser. The applications and the data that you collect are kept in this browser, on this device.'),
            this.warning ? h('div', { class: 'problem' }, this.warning) : null,
            ( unreadable.length > 0 ) ? h('div', { class: 'problem' }, describeUnreadable(unreadable)) : null,
            this.notice ? h('div', { class: 'note' }, this.notice) : null,
            this.problem ? h('div', { class: 'problem', role: 'alert' }, this.problem) : null
        ]);

        // (its text changes often: the button stays the one that the operator is about to press)
        this._part('busy', [this.busy !== null, this._cancel !== null], () => ( this.busy === null ) ? [] : [
            h('div', { class: 'busy' },
                this._busyText = h('span', { role: 'status' }),
                this._cancel ? h('button', { type: 'button', onclick: () => this._cancel?.() }, 'Cancel') : null)
        ]);

        if( this.busy !== null )
            this._busyText.textContent = this.busy;

        // a new version of CSEntry Web that waits; an application that needs a newer one
        this._part('pwa-notices', this.options.pwa?.noticesShown() ?? null, () => this.options.pwa?.buildNotices() ?? []);

        // --- on this device
        const shownOfDevice = installed.map(application =>
            [application.name, application.installedAt, application.entryPoints.map(entryPoint => [entryPoint.path, entryPoint.label, entryPoint.relativePath])]);

        this._part('device', [disabled, shownOfDevice], () => {
            const elements = [h('h2', null, 'On this device')];

            if( installed.length === 0 )
                elements.push(h('p', { class: 'note' }, 'No application is installed yet. Install one from the server or from this computer.'));

            for( const application of installed ) {
                for( const entryPoint of application.entryPoints ) {
                    const details = [application.name];

                    if( application.entryPoints.length > 1 )
                        details.push(entryPoint.relativePath);

                    if( application.installedAt )
                        details.push(`installed ${new Date(application.installedAt).toLocaleDateString()}`);

                    elements.push(h('div', { class: 'card' },
                        h('div', { class: 'what' },
                            h('div', { class: 'name' }, entryPoint.label),
                            h('div', { class: 'detail' }, details.join(' · '))),
                        h('div', { class: 'actions' },
                            h('button', { type: 'button', class: 'primary', disabled, 'aria-label': `Open: ${entryPoint.label}`, dataset: { application: application.name }, onclick: () => this.options.open(entryPoint.path) }, 'Open'),
                            ( entryPoint === application.entryPoints[0] ) ? [
                                h('button', { type: 'button', disabled, 'aria-label': `Data…: ${application.name}`, onclick: () => this.options.run(() => this._downloadData(application)) }, 'Data…'),
                                h('button', { type: 'button', disabled, 'aria-label': `Remove: ${application.name}`, onclick: () => this._remove(application) }, 'Remove')
                            ] : null)));
                }
            }

            return elements;
        });

        // --- on the server
        this._part('server', [disabled, this.serverProblem, this.serverApplications], () => {
            const elements = [h('h2', null, 'On the server')];

            if( this.serverProblem ) {
                elements.push(h('p', { class: 'note' }, `The server's applications cannot be listed: ${this.serverProblem}`),
                              h('div', { class: 'actions' }, h('button', { type: 'button', disabled, onclick: () => this.askServerAgain() }, 'Ask again')));
            }

            else if( this.serverApplications === null )
                elements.push(h('p', { class: 'note' }, 'Asking the server…'));

            else if( this.serverApplications.length === 0 )
                elements.push(h('p', { class: 'note' }, 'The server offers no applications. Put the folder of a deployed application in storage/applications on the server.'));

            for( const application of this.serverApplications || [] ) {
                const { installed, updateAvailable } = application;

                // (then nobody knows which of the two is the newer one)
                const isFromElsewhere = ['folder', 'zip'].includes(application.installedFrom);

                const caption = !installed ? 'Install' : updateAvailable ? 'Update' : isFromElsewhere ? 'Install this version' : 'Install again';
                const state = !installed ? '' : updateAvailable ? ' · a newer version is available' : isFromElsewhere ? ' · installed from this computer' : ' · installed';

                elements.push(h('div', { class: 'card' },
                    h('div', { class: 'what' },
                        h('div', { class: 'name' }, application.label || application.name),
                        h('div', { class: 'detail' }, `${application.name} · ${application.fileCount} files, ${formatSize(application.size)}${state}`)),
                    h('button', {
                        type: 'button',
                        class: ( !installed || updateAvailable ) ? 'primary' : '',
                        disabled,
                        'aria-label': `${caption}: ${application.label || application.name}`,
                        onclick: () => this._install(`Installing ${application.label || application.name}`,
                                                     options => this.options.getLibrary().installFromServer(application.name, options))
                    }, caption)));
            }

            return elements;
        });

        // --- from this computer
        this._part('computer', [disabled], () => {
            const folderInput = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true });
            const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });

            folderInput.addEventListener('change', () => {
                const files = [...folderInput.files].map(file => ({ path: file.webkitRelativePath || file.name, data: file }));

                // (the same folder can be chosen again)
                folderInput.value = '';

                if( files.length > 0 )
                    this._install('Installing the folder', options => this.options.getLibrary().installFiles(null, files, options));
            });

            zipInput.addEventListener('change', () => {
                const [file] = zipInput.files;

                zipInput.value = '';

                if( file ) {
                    this._install(`Installing ${file.name}`,
                                  options => this.options.getLibrary().installZip(file, { name: file.name.replace(/\.zip$/i, ''), ...options }));
                }
            });

            return [
                h('h2', null, 'From this computer'),
                h('div', { class: 'actions' },
                    h('button', { type: 'button', disabled, onclick: () => folderInput.click() }, 'Install a folder…'),
                    h('button', { type: 'button', disabled, onclick: () => zipInput.click() }, 'Install a .zip file…'),
                    folderInput, zipInput),
                h('p', { class: 'note' }, 'Choose the folder that "Deploy Application" of CSPro made, or any folder with the .pff and .pen files of an application. ' +
                                          'Installing an application again updates its program and keeps its data.')
            ];
        });

        const engine = session?.info ? `CSPro engine ${session.info.version}${session.info.releaseDate ? `, ${session.info.releaseDate}` : ''}` : null;

        this._part('engine', [engine], () => engine ? [h('footer', null, engine)] : []);

        // whether CSEntry Web starts without a network, and installing it
        this._part('pwa-status', this.options.pwa?.statusShown() ?? null, () => this.options.pwa?.buildStatus() ?? []);
    }

    /**
     * Shows a part of the screen, unless it already shows this.
     * @param {string} name
     * @param {Array} shown everything that the part shows, as values that JSON can write
     * @param {function(): Array} build makes the elements of the part
     */
    _part(name, shown, build) {
        const key = JSON.stringify(shown);
        let part = this._parts.get(name);

        if( !part ) {
            part = { element: h('div', { class: 'part' }), key: null };

            this._parts.set(name, part);
            this._inner.append(part.element);
        }

        if( part.key !== key ) {
            part.key = key;
            append(clear(part.element), build());
        }
    }

    /** Starts an installation that had to wait, if there is one. (When it has ended, this is called again.) */
    startPostponed() {
        this._postponed.shift()?.();
    }

    /**
     * Installs or updates an application.
     * @param {string} what what is being done
     * @param {function(object): Promise<object>} install calls the library with the options that it is given
     * @param {object} [options] hasWaited: it was asked for while an application was open
     */
    _install(what, install, { hasWaited = false } = {}) {
        // The browser gives the files of a folder when it has listed them, which takes seconds for a large
        // folder. The operator can have opened an application meanwhile, whose files must stay as they are.
        if( !this.options.canRun() ) {
            this._postponed.push(() => this._install(what, install, { hasWaited: true }));
            this.options.say('What you chose on the start page is installed when this application is closed.');
            return;
        }

        this.options.run(async () => {
            const controller = new AbortController();
            const cancel = () => controller.abort();
            let shownAt = -Infinity;

            // (why the application that was open has ended can still be new to the operator, and so can what became
            // of another installation that had to wait)
            const before = hasWaited ? { notice: this.notice, problem: this.problem } : { notice: null, problem: null };
            const after = (earlier, text) => [earlier, text].filter(Boolean).join('\n\n');

            this.notice = before.notice;
            this.problem = before.problem;

            // (what the operator is still told about the one before can speak of the button for a newer CSEntry Web)
            if( !hasWaited )
                this.options.pwa?.applicationsChange();

            this.setBusy(`${what}…`, cancel);

            // from now on there is something to lose, so the browser is asked to keep its storage
            this.options.pwa?.protectStorage();

            let installed = null;

            try {
                const result = await install({
                    signal: controller.signal,
                    onProgress: ({ done, total, bytes }) => {
                        const isLoaded = done === total;

                        if( !isLoaded && performance.now() - shownAt < PROGRESS_INTERVAL )
                            return;

                        shownAt = performance.now();

                        // (when everything is there, all of it is written in one step)
                        this.setBusy(`${what}: ${done} of ${total} files, ${formatSize(bytes)}`, isLoaded ? null : cancel);
                    }
                });

                this.notice = after(before.notice, this._describeInstallation(result));
                installed = result.name;
            }

            catch( error ) {
                if( error.isCanceled )
                    this.notice = after(before.notice, error.message);

                else
                    this.problem = after(before.problem, error.isDone ? error.message : `${what} did not work. ${error.message}${this._explainRefusal(error.refusal)}`);
            }

            this.setBusy(null);
            this.refresh();
            this._goToOpen(installed);
        });
    }

    /**
     * The button that was pressed to install an application is gone, and the keyboard with it: it goes to the one that opens the
     * application, unless the operator has gone somewhere else.
     */
    _goToOpen(name) {
        const button = [...this.element.querySelectorAll('button')].find(({ dataset }) => name !== null && dataset.application === name);

        if( this.element.getRootNode().activeElement === null )
            button?.focus({ preventScroll: true });
    }

    _describeInstallation({ name, isUpdate, written, kept, missing, unusable, absent, omitted = [] }) {
        const sentences = [isUpdate ? `${name} was updated: ${written.length === 1 ? '1 file' : `${written.length} files`} written.` : `${name} was installed.`];

        // (the folder of an application in CSPro Designer has the sources only)
        if( missing.length > 0 ) {
            sentences.push(( missing.length === 1 ? `Its compiled program, ${missing[0]}, is not among the files, so it does not open. ` :
                                                    `These compiled programs are not among the files, and what needs them does not open: ${enumerate(missing)}. ` ) +
                           'In CSPro Designer, choose File, Publish Entry Application, and then install the folder again.');
        }

        if( absent.length > 0 )
            sentences.push(`It is not complete. Its deployment specification names files that are not there: ${enumerate(absent)}. Ask the person who gave you the application for them.`);

        if( unusable.length > 0 )
            sentences.push(`This CSEntry Web does not run ${enumerate(unusable)}, but no .pff file of the application needs ${unusable.length === 1 ? 'it' : 'them'}.`);

        if( kept.length > 0 )
            sentences.push(`Not replaced, because they hold what was collected or changed on this device: ${enumerate(kept)}.`);

        else if( isUpdate && this.options.getLibrary().dataFiles(name).length > 0 )
            sentences.push('Its data was kept as it was.');

        if( omitted.length > 0 )
            sentences.push(`Left out, because their paths lead out of the folder of the application: ${enumerate(omitted)}.`);

        return sentences.join(' ');
    }

    /** What the operator can do about a program that the engine does not run (see app-library.js). */
    _explainRefusal(refusal = null) {
        if( refusal === null )
            return '';

        const explanation = explainLoadProblem(refusal);

        // (the start page then offers to look for a newer CSEntry Web)
        if( explanation?.needsNewerEngine )
            this.options.pwa?.applicationNeedsNewerEngine();

        return `\n\n${explanation?.text ?? `The engine said: ${refusal}`}`;
    }

    _remove(application) {
        this.options.run(async () => {
            const library = this.options.getLibrary();
            const dataFiles = library.dataFiles(application.name);
            const unreadableFiles = library.unreadableFiles(application.name);

            const isShared = file => file.usedBy.length > 0;
            const own = dataFiles.filter(file => !isShared(file));
            const unreadable = unreadableFiles.filter(file => !isShared(file));
            const shared = [...dataFiles, ...unreadableFiles].filter(isShared);

            const question = [`Remove ${application.name} from this device?`];

            if( own.length > 0 ) {
                question.push(`Its data will be removed too (${enumerate(own.map(file => file.relativePath))}). ` +
                              'Download the data first if it has not been sent anywhere.');
            }

            if( shared.length > 0 )
                question.push(`This data stays, because other applications work with it: ${enumerate(shared.map(describeShared))}.`);

            if( unreadable.length > 0 ) {
                question.push('Files of it that the browser has stored but could not read will be removed too ' +
                              `(${enumerate(unreadable.map(file => file.relativePath))}).`);
            }

            const answer = await this.options.dialogs.message('Remove the application', question.join('\n\n'),
                                                              ['Remove', 'Cancel'], { defaultIndex: 1, cancelIndex: 1 });

            if( answer !== 0 )
                return;

            this.problem = null;
            this.notice = null;
            this.setBusy(`Removing ${application.name}…`);

            try {
                await library.remove(application.name);

                this.notice = `${application.name} was removed.`;
                this.options.pwa?.applicationsChange();
            }

            catch( error ) {
                this.problem = error.isDone ? error.message : `${application.name} could not be removed. ${error.message}`;
            }

            this.setBusy(null);
            this.refresh();
        });
    }

    async _downloadData(application) {
        const library = this.options.getLibrary();
        const dataFiles = library.dataFiles(application.name);

        if( dataFiles.length === 0 ) {
            await this.options.dialogs.message(application.name, 'This application has no data files yet.');
            return;
        }

        const index = await this.options.dialogs.list({
            title: `Download a data file of ${application.name}`,
            columnTitles: ['File', 'Size'],
            rows: dataFiles.map(file => [( file.usedBy.length > 0 ) ? describeShared(file) : file.relativePath, formatSize(file.size)])
        });

        if( index === null )
            return;

        const file = dataFiles[index];

        download(this.options.getSession().readFile(file.path), file.relativePath.split('/').pop());
    }
}

/** A few names of a list that can be long. */
function enumerate(names) {
    return names.slice(0, 10).join(', ') + ( names.length > 10 ? ` and ${names.length - 10} more` : '' );
}

/** A data file that other applications work with too. */
function describeShared({ relativePath, usedBy }) {
    return `${relativePath} (also of ${enumerate(usedBy)})`;
}

/** What the start screen says about stored files that the browser could not deliver. */
export function describeUnreadable(paths) {
    const shown = paths.slice(0, 10).map(path => `\n${path}`).join('') + ( paths.length > 10 ? `\nand ${paths.length - 10} more` : '' );

    return ( paths.length === 1 ? 'A file that this browser has stored could not be read. It was left as it is:' :
                                  `${paths.length} files that this browser has stored could not be read. They were left as they are:` ) + `\n${shown}\n\n` +
           'Close the browser completely and open CSEntry Web again: they may be there then.';
}
