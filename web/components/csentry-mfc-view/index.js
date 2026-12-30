/**
 * <csentry-mfc-view>: CSEntry as it is on Windows (a menu and a toolbar, the cases or the case tree on
 * the left, the form on the right), running the CSPro engine in the page.
 *
 *     <script type="module" src="components/csentry-mfc-view/index.js"></script>
 *     <csentry-mfc-view></csentry-mfc-view>
 *
 * The element is the controller: it loads the engine (web/engine/cspro-engine.js), keeps the
 * applications (web/engine/app-library.js) and decides what happens when; the modules in the app
 * folder draw the parts. The engine decides everything about a case: this element asks it to move,
 * and then shows where the engine says the case is.
 *
 * Attributes: username (what the logic function getusername returns).
 */

import { getStyles } from './styles.js';
import { getAppStyles } from './app/styles.js';
import { clear, download, h } from './app/dom.js';
import { Dialogs, ID_NO } from './app/dialogs.js';
import { GpsReceiver } from './app/gps.js';
import { FormView, isFieldKey, isPasted, placeOf, textOfInput } from './app/form-view.js';
import { isBlankAnswer, ResponsesPopup } from './app/responses-popup.js';
import { CasePanel } from './app/case-panel.js';
import { describeUnreadable, LibraryView } from './app/library-view.js';
import { explainLoadProblem, NOT_SAID } from './app/load-problems.js';
import { characterOfKey, keyOfCharacter, keyOfNumber, numberOfKey } from './app/logic-keys.js';
import { commandOfKey, createMenuBar, createToolbar, isReloadKey, menuOfKey, updateCommands, USERBAR_COMMANDS } from './app/menus.js';
import { PwaView, getPwaStyles } from './app/pwa-view.js';
import { APPLICATIONS_DIRECTORY, createEngineSession, isJspiAvailable, PERSISTENT_DIRECTORY, UNSERVED_BASE_URL } from '../../engine/cspro-engine.js';
import { contentTypeOf, startFileServer } from '../../engine/file-server.js';
import { holdFiles } from '../../engine/files-lock.js';
import { AppLibrary } from '../../engine/app-library.js';
import { describeAppType, extensionOf, readPff, resolvePffPath } from '../../engine/application-files.js';

const SETTINGS_KEY = 'csentry-web.settings';
const DEVICE_KEY = 'csentry-web.device';

// a mark in the storage of the tab: the page was loaded again because it had to wait (see _boot)
const WAITED_KEY = 'csentry-web.waited';

const DEFAULT_QUESTION_TEXT_HEIGHT = 110;

// how often applications may start each other before the operator has done anything: more than this
// are applications that go in circles
const MAX_AUTOMATIC_STARTS = 3;

// after so many milliseconds the page says what a start that takes long can mean
const SLOW_START = 20000;

// ... and after so many what the operator is waiting for, when a page of the application has the engine
const SLOW_PAGE = 1000;

const STORED_AGAIN = 'The browser had deleted the applications and data that it stored. They were still in this page, and were stored again.';

export class CSEntryMFCView extends HTMLElement {
    constructor() {
        super();

        this.attachShadow({ mode: 'open' });

        /**
         * "starting", "waiting" (another page of this browser has the files), "library", "opening" (an
         * application is being started), "listing" (it is open, with no case), "entry" (a case is open)
         * or "failed".
         */
        this.phase = 'starting';

        /** Whether the page works as far as that it says itself what goes wrong (see index.html). */
        this.hasStarted = false;

        this.session = null;
        this.library = null;
        this.fileServer = null;
        this.fileServerProblem = null;

        // the application that is open
        this.info = null;
        this.formData = null;
        this.cases = [];

        // the case that is open
        this.caseOpen = false;
        this.page = null;
        this.mode = null;

        this.settings = { showCaseTree: null, showNames: false, showResponses: true, ...readStored(SETTINGS_KEY) };
        this.fullScreen = false;

        this._built = false;
        this._working = false;

        // what has happened without the operator, and is not shown yet (see _refreshNow): the engine says that the page is out
        // of date; logic of a page wants to move the case; such logic can have changed values
        this._refreshWanted = false;
        this._movementWanted = false;
        this._areValuesInDoubt = false;

        // the values of the form that is shown (the engine's getFieldValues)
        this._values = null;

        this._typeAhead = [];
        this._isAltAlone = false;
        this._keyboardBeforeMenus = null;
        this._userbarShown = null;
        this._textToFind = '';
        this._isOpeningCase = false;
        this._areCasesOld = false;
        this._nextPff = null;
        this._loadProblems = null;
        this._automaticStarts = 0;

        // how the case that is open was opened ("add", "insert" or "modify"), and the level at which a case was added last
        this._openedAs = null;
        this._startLevel = null;
        this._properties = new Map();

        // an engine that failed: its session until that has ended, and then its files, until the engine
        // that replaces it has them
        this._abandoned = null;
        this._files = null;

        // the PFF file of the application that is being opened, or is open
        this._pffPath = null;

        // files that are not as they should be, and with which the operator has opened an application
        this._acceptedFiles = new Set();

        this.gps = new GpsReceiver({ showWaiting: options => this.dialogs.waiting(options) });
        this._questionText = null;
        this._questionTextView = null;
        this._backgroundPage = null;
        this._showsHelp = false;
        this._stopServing = null;
        this._statusTimer = null;
        this._panelShows = null;

        this._ui = {
            request: (type, payload) => this._request(type, payload),
            notify: (type, payload) => this._notify(type, payload),
            movementWanted: () => {
                this._movementWanted = true;
                this._refreshSoon();
            },
            valuesChanged: () => {
                this._areValuesInDoubt = true;
                this._refreshSoon();
            },
            requestFailed: (type, error) => this._requestFailed(type, error),
            engineFailed: error => this._engineFailed(error),
            storageFailed: error => this._storageFailed(error),
            storageSaved: () => this._storageSaved(),
            storageRestored: () => this._storageRestored(),
            saving: isSaving => this._showSaving(isSaving),
            log: (level, text) => ( level === 'error' ? console.error : console.log )('[engine]', text)
        };

        this._onWindowKeyDown = event => this._onKeyDown(event);
        this._onWindowKeyUp = event => this._onKeyUp(event);
        this._onWindowLeft = () => this._leaveMenus();
        this._onBeforeUnload = event => this._onLeaving(event);

        // (the start page that was opened without a network says that the server cannot be reached)
        this._onOnline = () => {
            if( this.phase === 'library' )
                this.libraryView.askServerAgain();
        };
    }

    connectedCallback() {
        window.addEventListener('keydown', this._onWindowKeyDown);
        window.addEventListener('keyup', this._onWindowKeyUp);
        window.addEventListener('blur', this._onWindowLeft);
        window.addEventListener('beforeunload', this._onBeforeUnload);
        window.addEventListener('online', this._onOnline);

        if( this._built )
            return;

        this._built = true;
        this._build();
        this._boot();
    }

    disconnectedCallback() {
        window.removeEventListener('keydown', this._onWindowKeyDown);
        window.removeEventListener('keyup', this._onWindowKeyUp);
        window.removeEventListener('blur', this._onWindowLeft);
        window.removeEventListener('beforeunload', this._onBeforeUnload);
        window.removeEventListener('online', this._onOnline);

        this.session?.persist().catch(() => { });
    }


    // ----------------------------------------------------------------------------------------------
    // the frame
    // ----------------------------------------------------------------------------------------------

    _build() {
        const run = command => this.runCommand(command);

        this.menuBar = createMenuBar(run, () => this._focusForm());
        this.toolbar = createToolbar(run);
        this.appName = this.toolbar.querySelector('.app-name');
        this.userbar = h('div', { class: 'cs-userbar' });

        this.treePanel = h('div', { class: 'mfc-tree-panel', id: 'treePanel' });
        this.splitter = h('div', { class: 'mfc-splitter', role: 'separator', 'aria-orientation': 'vertical' });
        this.capiFrame = h('iframe', { title: 'Question text' });
        this.helpButton = h('button', {
            type: 'button', class: 'help', hidden: true, title: 'What the author of the application explains about this field',
            onclick: () => this.runCommand('fieldHelp'),
            onmousedown: event => event.preventDefault()
        });
        this.capi = h('div', { class: 'cs-capi' }, this.capiFrame, this.helpButton);
        this.scroller = h('div', { class: 'cs-form-scroller' });
        this.formPanel = h('div', { class: 'mfc-form-panel' }, this.capi, this.scroller);
        this.main = h('div', { class: 'mfc-main' }, this.treePanel, this.splitter, this.formPanel);

        this.statusField = h('span', { class: 'status-section', id: 'statusField' });
        this.statusOcc = h('span', { class: 'status-section', id: 'statusOcc' });
        this.statusMode = h('span', { class: 'status-section', id: 'statusMode' });
        this.statusInfo = h('span', { class: 'status-section status-info', id: 'statusInfo', role: 'status' });
        this.statusBar = h('div', { class: 'mfc-statusbar' }, this.statusField, this.statusOcc, this.statusMode, this.statusInfo);

        // shown for as long as the browser refuses to store the files (see _storageFailed)
        this.storageWarningText = h('span', { class: 'text' });
        this.storageWarningButton = h('button', { type: 'button', onclick: () => this._retryStorage() }, 'Try again');
        this.storageWarning = h('div', { class: 'cs-storage-warning', role: 'alert', hidden: true }, this.storageWarningText, this.storageWarningButton);

        // has the keyboard while a case is being opened (see _whileOpeningCase)
        this.keyboardPlace = h('div', { class: 'cs-keyboard-place', tabindex: -1 });

        this.app = h('div', { class: 'mfc-app' }, this.menuBar, this.toolbar, this.userbar, this.main, this.storageWarning, this.statusBar, this.keyboardPlace);

        const style = document.createElement('style');
        style.textContent = getStyles() + getAppStyles() + getPwaStyles();

        this.shadowRoot.append(style, this.app);

        this.dialogs = new Dialogs(this.app, {
            getSession: () => this.session,
            onIdle: () => this._focusForm(),
            keepsPage: () => this.caseOpen
        });

        this.formView = new FormView(this.scroller, {
            advance: value => this._advance(value),
            previous: () => this.runCommand('previousField'),
            moveTo: (symbol, occurrence) => this._moveTo(symbol, occurrence),
            plusKey: () => this._plusKey(),
            edited: text => this.responses.follow(text)
        });

        this.responses = new ResponsesPopup(this.app, {
            select: indexes => this._responsesSelected(indexes),
            changed: text => this.formView.setText(text),
            accept: () => this._advance(this.formView.getValue()),
            leave: () => this._focusForm(),
            enter: text => this._textChosen(text)
        });

        this.casePanel = new CasePanel(this.treePanel, {
            openCase: caseSummary => this._openCase(caseSummary),
            selectionChanged: () => this._updateCommands(),
            goToNode: node => this._goToNode(node)
        });

        // CSEntry Web as an installed application that works without a network. What it shows is on the
        // start screen, which is drawn again when it changes, and in the Help menu.
        this.pwaView = new PwaView({
            getSession: () => this.session,
            changed: () => {
                if( this.phase === 'library' )
                    this.libraryView.render();

                this._updateCommands();
            },
            canShowPagesAgain: () => {
                // (what is in the frame can be from the time without the worker)
                this._questionText = null;

                if( this.phase === 'entry' && !this._working ) {
                    this._showQuestionText(this.page);
                    this.responses.reposition();
                }

                if( this.info )
                    this._startBackgroundPage();
            }
        });

        this.libraryView = new LibraryView(this.main, {
            getLibrary: () => this.library,
            getSession: () => this.session,
            dialogs: this.dialogs,
            pwa: this.pwaView,
            run: work => this._run(work),
            canRun: () => this.phase === 'library' && !this._working,
            say: text => this._setStatus(text),
            open: pffPath => {
                this._automaticStarts = 0;

                // (the browser is asked to keep its storage)
                this.pwaView.applicationOpens();

                this._run(() => this._openApplication(pffPath));
            }
        });

        // F5 and Ctrl+R load a page again, and a case that is open would be lost: they are commands of the form, and do
        // nothing in a window or in the answers (see also _onKeyDown)
        this.app.addEventListener('keydown', event => {
            if( this.caseOpen && isReloadKey(event) && event.target.closest('.cs-overlay, .cs-responses') )
                event.preventDefault();
        }, true);

        // what is typed while the engine works is for the next field
        this.app.addEventListener('keydown', event => this._captureKey(event), true);
        this.app.addEventListener('beforeinput', event => this._captureText(event), true);
        this.app.addEventListener('compositionupdate', event => this._captureWord(event), true);
        this.app.addEventListener('compositionend', event => this._captureWord(event), true);

        // a click outside the menus closes them; a click on the form gives the keyboard back to the field
        this.app.addEventListener('mousedown', event => {
            this._isAltAlone = false;

            if( !event.target.closest('.mfc-menubar') )
                this._leaveMenus();
        });

        this.app.addEventListener('mouseup', event => {
            if( !event.target.closest('input, textarea, select, button, iframe, .cs-overlay, .cs-responses, .mfc-menubar') )
                this._focusForm();
        });

        // ... and so does a click on the question text, unless something in it wants the keyboard: a control
        // of the page, or a text that was selected to copy it
        this.capiFrame.addEventListener('load', () => {
            const page = this.capiFrame.contentDocument;

            page?.addEventListener('mouseup', () => setTimeout(() => {
                if( [null, page.body, page.documentElement].includes(page.activeElement) && page.getSelection()?.isCollapsed !== false )
                    this._focusForm();
            }, 0));

            // ... and the keys of the commands that are no characters work there, too
            page?.addEventListener('keydown', event => {
                if( !event.defaultPrevented && !this.dialogs.isOpen && ( event.ctrlKey || /^F\d/.test(event.key) ) )
                    this._useKey(event);
            });
        });

        // (capture: also when a roster in the form is scrolled)
        this.scroller.addEventListener('scroll', () => this.responses.reposition(), { passive: true, capture: true });

        this._buildSplitter();
        this._setPhase('starting');
    }

    _buildSplitter() {
        let start = null;

        this.splitter.addEventListener('pointerdown', event => {
            start = { x: event.clientX, width: this.treePanel.offsetWidth };
            this.splitter.setPointerCapture(event.pointerId);
            event.preventDefault();
        });

        this.splitter.addEventListener('pointermove', event => {
            if( start === null )
                return;

            const width = Math.max(150, Math.min(start.width + event.clientX - start.x, this.main.clientWidth * 0.6));

            this.treePanel.style.width = `${width}px`;
            this.treePanel.style.maxWidth = 'none';
            this.responses.reposition();
        });

        const end = () => start = null;

        this.splitter.addEventListener('pointerup', end);
        this.splitter.addEventListener('pointercancel', end);
    }

    _setPhase(phase) {
        this.phase = phase;
        this.app.dataset.phase = phase;

        this.libraryView.setVisible(phase === 'starting' || phase === 'waiting' || phase === 'library' || phase === 'failed');

        if( phase !== 'entry' )
            this.responses.hide();

        this._showLeftPanel();
        this._showStatus();
        this._updateCommands();
    }


    // ----------------------------------------------------------------------------------------------
    // starting
    // ----------------------------------------------------------------------------------------------

    async _boot() {
        this.hasStarted = true;
        this.libraryView.showMessage('Starting the CSPro engine…');

        // After a crash of the browser it can be that its locks, its service workers or its storage do not
        // answer until it is started once more: the page says what helps, whichever of them it is.
        let slowStart = null;

        const watchStart = () => {
            clearTimeout(slowStart);

            slowStart = setTimeout(() => {
                if( this.phase === 'starting' ) {
                    this.libraryView.showMessage('Starting the CSPro engine…\n\nThis takes unusually long. The first time, the engine has to be downloaded, which can take minutes with a slow connection. ' +
                                                 'Otherwise the browser may not answer: close all of its windows, start it again and open CSEntry Web again. What this browser has stored stays as it is.');
                }
            }, SLOW_START);
        };

        try {
            if( !isJspiAvailable() ) {
                throw new Error('This browser cannot run the CSPro engine: it does not support JavaScript Promise Integration ' +
                                '(WebAssembly JSPI). Use a current version of Chrome or Edge, or another browser that has it.');
            }

            // Each page has a copy of the files and saves it to the browser's storage, so two pages
            // would overwrite each other's work: one at a time runs.
            const workerBefore = navigator.serviceWorker?.controller;

            watchStart();

            const { waited } = await holdFiles({
                onWaiting: () => {
                    this._setPhase('waiting');
                    this.libraryView.showMessage('CSEntry Web is already open in another tab or window of this browser. Use that one.\n\n' +
                                                 'When it is closed, CSEntry Web starts here by itself. (That can take some seconds.)');
                }
            });

            // The page that had the files can have updated CSEntry Web, so this one is loaded again before
            // it starts. (Once: when it then has to wait again, it starts as it is, unless the browser says
            // that there was an update.)
            const wasLoadedAgain = takeMark(WAITED_KEY);

            if( waited ) {
                const wasUpdated = navigator.serviceWorker?.controller !== workerBefore;

                if( wasUpdated || ( !wasLoadedAgain && setMark(WAITED_KEY) ) ) {
                    location.reload();
                    return;
                }

                this._setPhase('starting');
                this.libraryView.showMessage('Starting the CSPro engine…');
                watchStart();
            }

            try {
                this.fileServer = await startFileServer();
            }

            catch( error ) {
                // without it the engine runs, but the pages of applications cannot be shown
                this.fileServerProblem = error.message;
                console.warn('[CSEntry Web]', error);
            }

            await this._createSession();

            // the engine is loaded, so the files of CSEntry Web can be kept for working without a network
            this.pwaView.start();

            this._showLibrary();
        }

        catch( error ) {
            console.error('[CSEntry Web]', error);

            this._setPhase('failed');
            this.libraryView.showMessage(`CSEntry Web could not start.\n\n${error?.message || error}`, {
                problem: true,
                action: {
                    caption: 'Try again',
                    run: () => this.pwaView.startAgain({ isOfProgram: !!error?.isOfProgram, say: text => this.libraryView.showMessage(text) })
                }
            });
        }

        finally {
            clearTimeout(slowStart);
        }
    }

    /** Starts an engine: with the files of the browser's storage, or with those of the engine before it. */
    async _createSession(files = null) {
        this.session = await createEngineSession({
            ui: this._ui,
            moduleUrl: await this.pwaView.engineUrl(),
            baseUrl: this.fileServer?.baseUrl,

            // (without the pages the engine asks in windows without HTML: _request)
            htmlDialogs: this.fileServer !== null,

            username: this.getAttribute('username') || '',
            deviceId: deviceId(),
            files
        });

        this._stopServing = this.fileServer?.serve(this.session) || null;
        this.library = new AppLibrary(this.session);

        this.libraryView.warning = this.fileServerProblem ?
            `${this.fileServerProblem}\n\nApplications run, but what they show as pages (question text, their own dialogs, reports) is left out.` :
            null;
    }

    _showLibrary({ problem = null, notice = null } = {}) {
        this._pffPath = null;

        this.libraryView.problem = problem;
        this.libraryView.notice = notice;
        this.libraryView.busy = null;

        this._setPhase('library');

        document.title = 'CSEntry Web';

        // (what is on this device does not wait for what the server says)
        this.libraryView.refresh();
    }

    /**
     * The engine stopped in a way that it cannot recover from (its code ended the program): a new
     * engine is started, which goes on with the files, also with those that the browser has not
     * stored. What was saved is kept; a case that was open is lost from its last save on.
     */
    async _restartEngine(reason) {
        // (nothing of the old engine goes on from here on, so no answer of a dialog reaches it any more)
        const abandoned = this.session.abandon();

        this._abandoned = this.session;
        this.session = null;
        this.library = null;

        this.dialogs.closeAll();
        this._forgetApplication();
        this._stopServing?.();
        this._setStatus('');
        this._setPhase('starting');
        this.libraryView.showMessage('Starting the CSPro engine again…');

        this._files = await abandoned;
        this._abandoned = null;

        await this._startEngineAgain(reason);
    }

    async _startEngineAgain(reason) {
        this._setPhase('starting');
        this.libraryView.showMessage('Starting the CSPro engine again…');

        try {
            await this._createSession(this._files);

            this._files = null;
        }

        catch( error ) {
            console.error('[CSEntry Web]', error);

            const isUnsaved = this._hasUnsavedFiles();

            this._setPhase('failed');
            this.libraryView.showMessage(`${reason}\n\nThe engine could not be started again: ${error?.message || error}` +
                                         ( isUnsaved ? '\n\nSome of what was saved is not in the storage of the browser yet. It is in the memory of this page: do not close or reload it.' : '' ), {
                problem: true,
                action: isUnsaved ? { caption: 'Try again', run: () => this._startEngineAgain(reason) } :
                                    { caption: 'Reload', run: () => location.reload() }
            });

            return;
        }

        this._showLibrary({ problem: reason });
    }

    /** Whether this page holds files of an engine that failed which the browser has not stored. */
    _hasUnsavedFiles() {
        return !!this._abandoned?.hasUnsavedWrites || ( this._files !== null && ( this._files.isUncertain || this._files.unsaved.size > 0 ) );
    }


    // ----------------------------------------------------------------------------------------------
    // running things
    // ----------------------------------------------------------------------------------------------

    /** Whether something that uses the engine is running (a page that embeds this element can wait for it). */
    get isBusy() {
        return this._working;
    }

    /**
     * Runs something that uses the engine. One thing runs at a time; what the operator asks for with the
     * mouse meanwhile is not done (the keys are kept: see _captureKey).
     * @param {function(): *} work
     * @param {object} [options]
     * @param {boolean} [options.waits] false: it can be done while a page of the application has the engine
     * @param {function(): void} [options.notDone] called instead of work when a page has moved the case first
     */
    async _run(work, { waits = true, notDone = null } = {}) {
        if( this._working || !this.session )
            return;

        this._working = true;
        this.app.classList.add('working');

        try {
            if( !waits || await this._pagesAreDone() )
                await work();

            else
                notDone?.();
        }

        catch( error ) {
            await this._reportError(error);
        }

        finally {
            this._working = false;
            this.app.classList.remove('working');
        }

        // an action of a page can have failed in the engine while this was running
        if( this.session?.failure )
            return this._run(() => this._reportError(this.session.failure));

        this._updateCommands();

        const refreshing = this._refreshNow();

        if( refreshing !== null )
            await refreshing;

        else
            this._replayTypeAhead();

        if( this.phase === 'library' )
            this.libraryView.startPostponed();
    }

    /**
     * An action of a page (a question text that asks a server something, say) has the engine until it is done: what the operator
     * does waits for it. Then the case goes where logic of such a page wants it to go.
     * @returns {Promise<boolean>} whether the case is still where the operator saw it
     */
    async _pagesAreDone() {
        const { session } = this;

        if( this.info && !session.failure && session.busy ) {
            const text = 'Waiting for a page of the application…';
            const timer = setTimeout(() => this._setStatus(text, { keep: true }), SLOW_PAGE);

            await session.whenIdle();

            clearTimeout(timer);

            if( this.statusInfo.textContent === text )
                this._setStatus('');
        }

        if( !this._movementWanted || session.failure )
            return true;

        this._movementWanted = false;

        if( !this.caseOpen )
            return true;

        const place = placeOf(this.page);

        await this._moveForLogic();

        return placeOf(this.page) === place;
    }

    async _reportError(error) {
        const unexpected = !!this.session?.isUnexpectedError(error);

        if( unexpected || isFatal(error) || this.session?.isFatalError(error) ) {
            console.error('[CSEntry Web] the engine ended:', error);

            await this._restartEngine(this._describeFailure(unexpected ? ` (${error.message})` : ''));
            return;
        }

        if( this.session?.isBusyError(error) ) {
            this._setStatus('The engine is busy: wait until what it is doing has finished.');
            return;
        }

        if( !this.session?.isEngineError(error) )
            console.error('[CSEntry Web]', error);

        this._typeAhead.length = 0;

        await this.dialogs.message('CSEntry', error?.message || String(error));
    }

    /** What the operator is told when the engine has failed: in what, and what became of the case. */
    _describeFailure(why) {
        const name = this.info ? ( this.info.description || this.info.label || this.info.name ) : this._pffPath ? fileNameOf(this._pffPath) : null;

        const what = ( name !== null ) ? `${name} ended with an error that the engine could not recover from${why}.` :
                                         `The engine ended with an error that it could not recover from${why}.`;

        if( !this.caseOpen )
            return `${what} What was saved is kept.`;

        return `${what} What was saved is kept; ` + ( ( this.mode === 'add' ) ?
            'the new case that was open has to be entered again, unless it was saved partially.' :
            'the case that was open is as it was when it was last saved.' );
    }

    /** The page could not show or do what the engine asked for, which is a defect of the page: the engine goes on without it. */
    _requestFailed(type, error) {
        console.error(`[CSEntry Web] "${type}" failed:`, error);
        this._setStatus(`CSEntry Web could not do something that the application asked for: ${error?.message || error}`);
    }

    /**
     * The session says that an unexpected error cut off what the engine was doing (EngineSession.failure).
     * It says so from inside the call that failed, so this waits until that call has given its answer
     * (to a page, when an action of a page failed). When something is running, _run deals with the
     * failure once that has ended; a failure of an engine that has been replaced since is of no interest.
     */
    _engineFailed(error) {
        setTimeout(() => {
            if( this.session?.failure === error && !this._working )
                this._run(() => this._reportError(error));
        }, 0);
    }

    /**
     * The browser does not store the files: its storage is full, it does not answer, or another page
     * has the files now. What was entered is in memory and nowhere else, so the operator is told and
     * stays told until the files are stored (the session tries again after every command, and every
     * few seconds).
     */
    _storageFailed(error) {
        console.error('[CSEntry Web] the browser did not store the files:', error);

        const keepOpen = 'It is kept only while this page stays open, so do not close or reload it. ';
        const download = 'the data can be downloaded from the start page (Data…)';

        let text;
        let canTryAgain = true;

        switch( error?.name ) {
            case 'QuotaExceededError':
                text = `The storage of this browser is full: what you enter is NOT being saved. ${keepOpen}Make room on this device, then choose Try again.`;
                break;

            // (it is saved by itself when the browser answers, and not before)
            case 'TimeoutError':
                text = `This browser does not answer when it is to store files: what you enter is NOT being saved. ${keepOpen}` +
                       `It is saved as soon as the browser answers. If this message stays, ${download}.`;
                canTryAgain = false;
                break;

            case 'FilesTakenOverError':
                text = 'CSEntry Web was opened in another tab or window of this browser, which has the files now: what you enter HERE is NOT being saved any more. ' +
                       `Go on there. What was entered here since then is only in this page; ${download} before you close it.`;
                canTryAgain = false;
                break;

            default:
                text = `This browser is NOT saving what you enter (${error?.message || error}). ${keepOpen}Choose Try again; if it keeps failing, ${download}.`;
        }

        this.storageWarningText.textContent = text;
        this.storageWarningButton.hidden = !canTryAgain;
        this.storageWarning.hidden = false;
    }

    _storageSaved() {
        this.storageWarning.hidden = true;

        // (when the browser had deleted everything, that is said just before this, and says more)
        if( this.statusInfo.textContent !== STORED_AGAIN )
            this._setStatus('Everything is saved in this browser again.');
    }

    /** The browser had deleted what it stored for this site, while the page was open. */
    _storageRestored() {
        this._setStatus(STORED_AGAIN, { keep: true });

        if( this.phase === 'library' ) {
            this.libraryView.notice = STORED_AGAIN;
            this.libraryView.render();
        }
    }

    /** A save takes longer than a moment, or has ended. */
    _showSaving(isSaving) {
        const text = 'Saving…';

        if( isSaving )
            this._setStatus(text, { keep: true });

        else if( this.statusInfo.textContent === text )
            this._setStatus('');
    }

    async _retryStorage() {
        const session = this.session;

        // (the session tells the page when it has worked: _storageSaved)
        await session?.persist().catch(() => this._setStatus('The browser still does not store the files.'));
    }

    /** Something has happened without the operator. (When something is running it is shown afterwards: see _run.) */
    _refreshSoon() {
        queueMicrotask(() => {
            if( !this._working )
                this._refreshNow();
        });
    }

    /** Shows it. Gives a promise that ends when it is shown, or null when there is nothing to show. */
    _refreshNow() {
        const isInDoubt = this._areValuesInDoubt;

        this._areValuesInDoubt = false;

        if( !this.info || !this.session ) {
            this._refreshWanted = false;
            this._movementWanted = false;
            return null;
        }

        // (this happens before anything else is done: see _pagesAreDone)
        if( this._movementWanted )
            return this._run(() => { });

        if( this._refreshWanted ) {
            this._refreshWanted = false;

            return this._run(async () => {
                this.formView.rememberTyped();
                await this._afterMovement(this.session.engine.getCurrentPage());
            });
        }

        // (the page of the question text stays: it can be the one whose script has changed the values, and would do it again)
        return ( isInDoubt && this._areValuesOld() ) ? this._run(() => this._showChanges({ keepsQuestionText: true })) : null;
    }

    /** Runs a command of the menu, the toolbar or the keyboard. */
    runCommand(name) {
        this._leaveMenus();

        if( !this._commandState(name).enabled )
            return;

        this._automaticStarts = 0;

        const command = COMMANDS[name];

        if( command )
            command.call(this);
    }

    _updateCommands() {
        updateCommands(this.app, name => this._commandState(name));
    }

    _commandState(name) {
        const { info, page } = this;

        // (while one application follows another, the page still shows the first one: there is none)
        const entry = this.phase === 'entry' && !!info;
        const listing = this.phase === 'listing' && !!info;
        const open = entry || listing;
        const available = page?.commands || { };
        const locks = info?.locks || { };
        const selected = listing ? this.casePanel.selectedCase : null;

        const on = (enabled, checked) => ({ enabled: !!enabled, checked: !!checked });

        switch( name ) {
            case 'open':               return on(open && !info.disableFileOpen);
            case 'exit':               return on(open);
            case 'partialSave':        return on(entry && available.partialSave);
            case 'sync':               return on(listing && info.hasSync);

            case 'addCase':            return on(listing && !locks.add && info.levels.length > 0);
            case 'modifyCase':         return on(selected && !locks.modify);
            case 'viewCase':           return on(selected && !locks.view);
            case 'stop':               return on(entry);

            case 'insertCase':         return on(selected && !locks.add);
            case 'deleteCase':         return on(selected && !locks.delete);
            case 'findCase':           return on(listing && this.cases.length > 0);

            case 'insertOcc':
            case 'insertOccAfter':
            case 'deleteOcc':
            case 'sortOcc':            return on(entry && available.changeOccurrences);

            case 'fieldNote':          return on(entry && page && !page.fields[page.currentFieldIndex]?.isMirror);
            case 'caseNote':
            case 'reviewNotes':        return on(entry);

            case 'previousField':
            case 'nextField':
            case 'goTo':               return on(entry);

            case 'firstCase':
            case 'prevCase':
            case 'nextCase':
            case 'lastCase':           return on(listing && this.cases.length > 0);

            case 'endGroupOcc':        return on(entry && available.endGroupOcc);
            case 'endGroup':           return on(entry && available.endGroup);
            case 'endLevelOcc':        return on(entry && available.endLevelOcc);
            case 'endLevel':           return on(entry && available.endLevel);
            case 'advanceToEnd':       return on(entry && available.advanceToEnd);
            case 'previousPersistent': return on(entry && available.previousPersistent);

            case 'fullScreen':         return on(open, this.fullScreen);
            case 'toggleCaseTree':     return on(open, this._showsCaseTree());
            case 'toggleNames':        return on(open, this.settings.showNames);
            case 'fieldHelp':          return on(entry && page?.helpTextUrl && this.capi.classList.contains('visible'), this._showsHelp);
            case 'showRefusals':       return on(entry && !info.showRefusals);

            case 'changeLanguage':     return on(entry && info.hasMultipleLanguages);
            case 'showResponses':      return on(true, this.settings.showResponses);
            case 'findAnswer':         return on(entry && this.responses.canSearch);

            case 'about':              return on(true);
            case 'installApp':         return { ...on(true), hidden: !this.pwaView.canInstall };

            default:                   return on(false);
        }
    }

    _onKeyDown(event) {
        // (Alt alone leads into the menus when it is released, unless something else is done with it: see _onKeyUp)
        this._isAltAlone = event.key === 'Alt' && !event.repeat && !event.defaultPrevented && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
                           this._hasMenus() && this._isOurs(event);

        // (what an input method is composing is no command)
        if( !event.defaultPrevented && !event.isComposing && !this.dialogs.isOpen && this._isOurs(event) )
            this._useKey(event);
    }

    /** Whether a key was typed here, and not in another part of a page that contains this element. */
    _isOurs(event) {
        return event.composedPath().includes(this) || event.target === document.body || event.target === document.documentElement;
    }

    /** Whether the menus can be used at all. */
    _hasMenus() {
        return ['entry', 'listing', 'library'].includes(this.phase) && !this.dialogs.isOpen;
    }

    /** A key that no field and no window wanted. */
    _useKey(event) {
        if( !this._hasMenus() )
            return;

        const isListing = this.phase === 'listing';
        const menu = menuOfKey(event);

        if( menu >= 0 ) {
            event.preventDefault();

            // (what the engine is about to show would take the keyboard away again)
            if( !this._working )
                this._goToMenu(menu);

            return;
        }

        // (on the start page the other keys are those of the browser)
        if( this.phase === 'library' )
            return;

        const command = commandOfKey(event, { isListing });

        // (while no case is open nothing is lost when the page is loaded again)
        if( isReloadKey(event) && !isListing )
            event.preventDefault();

        if( command === null )
            return;

        const { enabled } = this._commandState(command);

        // the slash of the number pad is a character where it is no command, and a page can be searched where the answers cannot
        if( !enabled && ( command === 'endGroupOcc' || command === 'findAnswer' ) )
            return;

        // (the browser would search the page, store it or move the keyboard to its own menus)
        if( enabled || !isReloadKey(event) )
            event.preventDefault();

        // Escape first ends what is smaller than the case: a text that was typed
        if( this._working || ( event.key === 'Escape' && !isListing && this.formView.restore() ) )
            return;

        this.runCommand(command);
    }

    /** Alt was pressed and released, and nothing else: it leads into the menus, and out of them. */
    _onKeyUp(event) {
        if( event.key !== 'Alt' || !this._isAltAlone )
            return;

        this._isAltAlone = false;
        event.preventDefault();

        if( this.menuBar.hasKeyboard )
            this._leaveMenus();

        else if( this._hasMenus() && !this._working )
            this._goToMenu(-1);
    }

    /** Opens a menu and gives it the keyboard; -1: gives it to the first one, and opens none. */
    _goToMenu(menu) {
        if( !this.menuBar.hasKeyboard )
            this._keyboardBeforeMenus = this.shadowRoot.activeElement;

        this.menuBar.openMenu(menu);
    }

    /** Closes the menus. When they had the keyboard it is for the form again. */
    _leaveMenus() {
        this._isAltAlone = false;

        if( this.menuBar.closeMenus() )
            this._focusForm();
    }

    /**
     * While the engine works on one field the operator is already typing the next: the keys are kept, those of the
     * commands as well as the characters, and do what they do when the engine has said which field is next. The keys
     * that logic wants to see first go the same way.
     */
    _captureKey(event) {
        if( !this._isForNextField(event) && !this._isForLogic(event) )
            return;

        const { key, code, ctrlKey, shiftKey, altKey, metaKey } = event;

        // (a character that is typed with AltGr comes with Ctrl and Alt)
        const isCharacter = key.length === 1 && ( !( ctrlKey || altKey || metaKey ) || event.getModifierState('AltGraph') );
        const number = this.info?.hasOnKey ? numberOfKey(event) : null;

        if( !isCharacter && number === null && commandOfKey(event) === null && menuOfKey(event) < 0 && !isFieldKey(event) )
            return;

        const typed = { key, code, ctrlKey, shiftKey, altKey, metaKey, isCharacter, number, capsLock: event.getModifierState('CapsLock') };

        if( !this._working && this._logicFunctionFor(typed) === null )
            return;

        event.preventDefault();
        event.stopPropagation();

        // (of a key that is held down only one waits: the others would still go on after it has been released. And the
        // one that has opened a case is not for its first field.)
        const isHeld = event.repeat && ( this._isOpeningCase || this._typeAhead.at(-1)?.code === code );

        if( !isHeld )
            this._keepTyped(typed);

        this._replayTypeAhead();
    }

    /** ... and so is what comes without a key: a text that is pasted, or typed on the screen. */
    _captureText(event) {
        const isTyped = event.inputType === 'insertText';

        if( !event.cancelable || !( this._isForNextField(event) || ( isTyped && this.info?.hasOnChar && this._isForLogic(event) ) ) )
            return;

        if( isPasted(event) )
            this._keepTyped({ pasted: textOfInput(event) });

        else if( isTyped )
            this._keepWord(textOfInput(event));

        else if( event.inputType === 'deleteContentBackward' )
            this._keepTyped({ key: 'Backspace', code: '' });

        else
            return;

        event.preventDefault();
        event.stopPropagation();

        this._replayTypeAhead();
    }

    /**
     * ... and so is a word that an input method puts together, as the keyboards of many phones do with every word. (When
     * the engine is done before the word is, the letters that are there are typed: see _replayTypeAhead. The input method
     * begins anew with the next one.)
     */
    _captureWord(event) {
        const isComposed = event.type === 'compositionend';

        if( this._isForNextField(event) ) {
            this._word = event.data;

            if( isComposed )
                this._keepWord();
        }

        // (the word is in the field already: it is typed there once more, letter by letter, for OnChar)
        else if( isComposed && this.info?.hasOnChar && this._isForLogic(event) ) {
            this.formView.takeBack(event.data);
            this._keepWord(event.data);
        }

        else
            return;

        event.stopPropagation();

        this._replayTypeAhead();
    }

    _keepWord(word = this._word) {
        [...word ?? ''].forEach(key => this._keepTyped({ key, code: '', isCharacter: true }));
        this._word = null;
    }

    /**
     * (The keyboard can also be in what stands next to a field: the date picker, say. And while a case is being opened it
     * is not in a field yet.)
     */
    _isForNextField(event) {
        if( !this._working || this.dialogs.isOpen || event.isComposing )
            return false;

        const isIn = places => !!event.target.closest?.(places);

        // (the window that says that the engine is connecting has its own keys)
        return this._isOpeningCase ? !this.userbar.contains(event.target) && !isIn('.cs-overlay') : isIn('.cs-field, .cs-responses');
    }

    /** Whether something is typed in a field of an application that has functions for that (see logic-keys.js). */
    _isForLogic(event) {
        return !!( this.info?.hasOnKey || this.info?.hasOnChar ) && this.phase === 'entry' && !this._isPressing && !this.dialogs.isOpen && !event.isComposing &&
               event.target === this.formView.currentElement;
    }

    /** The function of logic that is to see a key before it does anything (the command that runs it), or null. */
    _logicFunctionFor(typed) {
        if( this.info?.hasOnKey && typed.number && !typed.wasForOnKey )
            return 'runOnKey';

        return ( this.info?.hasOnChar && !typed.wasForOnChar && typed.key && characterOfKey(typed) !== null ) ? 'runOnChar' : null;
    }

    /** Asks logic about a key. What it wants to have done with it is what is typed next. */
    async _askLogic(typed, command) {
        const isKey = command === 'runOnKey';
        const number = isKey ? typed.number : characterOfKey(typed);

        // With a key that is none of the field, logic can insert, delete or sort lines: what was typed belongs to the line that
        // it was typed in, and goes to the engine first.
        if( isKey && !typed.isCharacter && !isFieldKey(typed) && this.formView.hasTyped ) {
            await this._keepTypedValue({ keepsProposed: false });
            this._values = this.session.engine.getFieldValues(-1);
        }

        const { value, hasRequest } = await this.session.command(command, number);

        // the case goes somewhere else: the key is not for the field that comes then
        if( hasRequest ) {
            await this._moveForLogic();
            return;
        }

        await this._showChanges();

        let next = typed;

        if( value !== number ) {
            next = isKey ? keyOfNumber(value, typed) : keyOfCharacter(value);

            // (on Windows a character is taken away before its character comes to OnChar)
            if( next === null && !isKey && typed.key === 'Backspace' )
                next = typed;
        }

        if( next !== null )
            this._typeAhead.unshift({ ...next, wasForOnKey: true, wasForOnChar: !isKey });
    }

    _keepTyped(typed) {
        if( this._typeAhead.length < 100 )
            this._typeAhead.push(typed);
    }

    _replayTypeAhead() {
        if( this._working )
            return;

        this._keepWord();

        while( this._typeAhead.length > 0 && !this._working && this.phase === 'entry' && !this.dialogs.isOpen ) {
            const typed = this._typeAhead.shift();
            const logicFunction = this._logicFunctionFor(typed);

            // (this goes on when logic has answered: see _run)
            if( logicFunction !== null ) {
                this._run(() => this._askLogic(typed, logicFunction), { notDone: () => this._typeAhead.unshift(typed) });
                return;
            }

            if( typed.pasted !== undefined )
                this.formView.paste(typed.pasted);

            // the key goes the way of every key: to the field (or to a menu that a key before it has opened), and to what knows
            // the commands. What is left of it is what the browser does with a key, and it does that only when the key is
            // really pressed.
            else {
                const place = this.menuBar.hasKeyboard ? this.shadowRoot.activeElement : this.formView.currentElement ?? this.app;

                this._isPressing = true;

                const isLeft = place.dispatchEvent(new KeyboardEvent('keydown', { ...typed, bubbles: true, composed: true, cancelable: true }));

                this._isPressing = false;

                if( isLeft && place === this.formView.currentElement )
                    this.formView.press(typed);
            }
        }

        // (what was typed is not for a dialog, nor for the list of the cases)
        if( !this._working )
            this._typeAhead.length = 0;
    }

    /** The page is about to go away (closed, reloaded): the browser asks first when work would be lost. */
    _onLeaving(event) {
        const session = this.session;

        // (the files of an engine that failed, before the next one has them)
        let ask = this._hasUnsavedFiles();

        try {
            // the case that is open would be lost
            ask ||= this.caseOpen && !!session && !session.isGivenUp && !!session.engine.getState().caseModified;
        }

        catch {
            // the engine is gone
        }

        // What was just saved is on its way to the browser's storage, which takes a moment: it is
        // sent now, and the browser's question gives it the time to arrive.
        if( session?.saveBeforeLeaving() )
            ask = true;

        if( ask ) {
            event.preventDefault();
            event.returnValue = '';
        }
    }


    // ----------------------------------------------------------------------------------------------
    // the application
    // ----------------------------------------------------------------------------------------------

    /**
     * Asks before an application is opened that would lose data (once for each file):
     *
     *   - the browser could not deliver a stored file of it. CSEntry makes a new, empty data file when
     *     there is none, and that would take the place of the stored one;
     *   - its PFF file has data outside the directory that the browser keeps between visits.
     *
     * @returns {Promise<boolean>} whether to open the application
     */
    async _acceptFiles(pffPath) {
        const { session } = this;
        const isInLibrary = pffPath.startsWith(`${APPLICATIONS_DIRECTORY}/`);
        const end = isInLibrary ? pffPath.indexOf('/', APPLICATIONS_DIRECTORY.length + 1) : pffPath.lastIndexOf('/');

        const unreadable = session.unreadableUnder(pffPath.substring(0, end)).map(file => file.path);

        // (when there is no such file, the engine says so)
        const { dataFiles } = session.exists(pffPath) ? readPff(session.readFile(pffPath)) : { dataFiles: [] };
        const notKept = dataFiles.map(file => resolvePffPath(pffPath, file)).filter(file => !file.toLowerCase().startsWith(`${PERSISTENT_DIRECTORY.toLowerCase()}/`));

        const ask = async (title, files, text) => {
            const asked = files.filter(file => !this._acceptedFiles.has(file));

            if( asked.length === 0 )
                return true;

            if( ( await this.dialogs.message(title, text(asked), ['Do not open', 'Open anyway'], { defaultIndex: 0, cancelIndex: 0 }) ) !== 1 )
                return false;

            asked.forEach(file => this._acceptedFiles.add(file));

            return true;
        };

        return await ask('Files that could not be read', unreadable, files => `${describeUnreadable(files)}\n\n` +
                         'If the application is opened without them, a new and empty data file can take the place of the stored one, whose cases are then lost.') &&
               await ask('Data that is not kept', notKept, files => 'This application has data in a place that the browser does not keep. ' +
                         `What is entered there is lost when this page is closed or loaded again:\n\n${files.join('\n')}\n\n` +
                         `The .pff file of the application, ${fileNameOf(pffPath)}, names that place. Ask the person who gave you the application for one that keeps its data in its own folder.`);
    }

    async _openApplication(pffPath) {
        const session = this.session;
        const engine = session.engine;

        this._pffPath = pffPath;

        if( !( await this._acceptFiles(pffPath) ) ) {
            this._showLibrary();
            return;
        }

        this._nextPff = null;
        this._properties.clear();

        // what the engine says in windows while the application opens, as the page explains it (see _request)
        const said = this._loadProblems = [];
        const opening = `Opening ${fileNameOf(pffPath)}…`;
        let loaded = false;

        this._setStatus(opening, { keep: true });
        this.libraryView.setBusy(opening);

        try {
            // (while it opens, an application can already ask for things: an operator ID, a password)
            loaded = await session.command('initApplication', pffPath);
        }

        catch( error ) {
            if( !session.isEngineError(error) || session.isFatalError(error) || session.isBusyError(error) )
                throw error;

            said.push(error.message);
        }

        finally {
            this._loadProblems = null;
            this._setStatus('');
            this.libraryView.setBusy(null);
        }

        if( !loaded ) {
            // the engine has said why in a window, unless it said nothing; the line that stays says it in the page's words
            const explanation = ( said.length === 0 ) ? NOT_SAID : ( said.find(text => text !== null) ?? '' );

            this._showLibrary({ problem: `${fileNameOf(pffPath)} could not be opened. ${explanation}`.trim() });
            return;
        }

        this.info = engine.getApplicationInfo();
        this.formData = engine.getFormData();
        this.cases = [];
        this.fullScreen = this.info.fullScreen !== 'no';
        this.app.dataset.fullscreen = this.info.fullScreen;

        this.casePanel.showLevels = this.info.levels.length > 1;
        this.formView.decimalMark = this.info.decimalMarkIsComma ? ',' : '.';
        this.formView.setApplication(this.formData);
        this._showUserbar(engine.getUserbar());
        this._showTitle(this.info.description || this.info.label || this.info.name);
        this._setStatus('');
        this._setPhase('opening');

        if( this.fileServer )
            this._questionTextView = session.attachWebView(this.capiFrame.contentWindow, { });

        // Who the operator is. The engine sees to that itself where it shows its own pages; elsewhere it leaves it to the
        // program around it, also when the PFF file says it (CRunAplEntry::SetupOperatorId; CSEntry/Rundoc.cpp).
        if( !this.info.useHtmlDialogs ) {
            let operatorId = this.info.operatorId || '';

            if( this.info.askOperatorId && operatorId.trim() === '' ) {
                this._showListing();
                operatorId = await this._askOperatorId();

                if( operatorId === null ) {
                    await this._closeApplication({ chain: false });
                    return;
                }
            }

            if( operatorId !== '' )
                engine.setOperatorId(operatorId);
        }

        this._startBackgroundPage();

        // what the PFF file says to start with
        const start = engine.queryPffStartMode();

        if( start.action === 'add' )
            await this._startAdd(start.levelIndex);

        else if( start.action === 'modify' )
            await this._modify(start.position);

        else
            await this._startWithoutCase(start);
    }

    /**
     * An application is open, and its PFF file names no case to begin with, or one that is not there. As in CSEntry on
     * Windows (CEntryrunApp::ProcessStartMode in cspro/CSEntry/CSEntry.cpp) the first case is chosen in the list, or the
     * first one is added when there is none.
     * @param {object} start what the engine says about it (queryPffStartMode)
     */
    async _startWithoutCase({ action, errorMessage, key }) {
        const { info } = this;
        const say = text => this.dialogs.message(info.description || 'CSEntry', text);

        this._showListing();

        if( action === 'startLevelError' )
            await say(errorMessage);

        else if( action === 'modifyError' && key )
            await say(`The case that the PFF file names with StartMode is not in the data file. Its key is "${key}".`);

        else if( action === 'verify' )
            await say('The PFF file says StartMode=VERIFY. CSEntry Web cannot verify cases: that is done with CSEntry on Windows.');

        else if( info.doNotShowCaseListing )
            await say('The PFF file says that the list of the cases is not shown (Lock=CaseListing), but not which case is to be worked on: StartMode or Key says that.');

        // (there is nothing to go back to)
        if( info.doNotShowCaseListing )
            await this._closeApplication({ chain: true });

        else if( action !== 'startLevelError' && this.cases.length === 0 && this._commandState('addCase').enabled )
            await this._addCase();
    }

    /** Asks who the operator is until there is an answer. Gives null when the operator cancels. */
    async _askOperatorId() {
        for( let label = 'Enter your operator ID.'; ; label = 'The operator ID cannot be blank. Enter your operator ID.' ) {
            const answer = ( await this.dialogs.prompt({ title: 'Operator ID', label }) )?.trim() ?? null;

            if( answer !== '' )
                return answer;
        }
    }

    /**
     * An application can bring a page that runs unseen for as long as it is open (backgroundPageUrl in
     * wasm/src/EngineJson.cpp): it reads the position, say, or gets something ready for the pages of the questions. It
     * talks to the engine like every page of the application.
     */
    _startBackgroundPage() {
        const url = this.info.backgroundPageUrl;

        if( !url || this._backgroundPage !== null || !this.fileServer || !this.pwaView.canShowPages() )
            return;

        const frame = h('iframe', { class: 'cs-background-page', title: 'Background page of the application', tabindex: -1, 'aria-hidden': 'true' });

        this.app.append(frame);

        this._backgroundPage = { frame, view: this.session.attachWebView(frame.contentWindow, { }) };

        frame.src = url;
    }

    _endBackgroundPage() {
        this._backgroundPage?.view.detach();
        this._backgroundPage?.frame.remove();
        this._backgroundPage = null;
    }

    /**
     * Closes the application: a case that is open is stopped first, which the operator can refuse.
     * @param {object} options chain: go on with the program that the application named (with the
     *        logic function execpff, or as OnExit in its PFF file), as CSEntry does
     */
    async _closeApplication({ chain }) {
        if( !( await this._stopCase() ) )
            return;

        const session = this.session;
        const next = chain ? ( this._nextPff || this.info?.onExitPffPath || null ) : null;

        // (what it is still asking a server ends with it)
        this._endBackgroundPage();

        await session.command('closeApplication');

        this._forgetApplication();

        if( next === null ) {
            this._showLibrary();
            return;
        }

        const problem = this._problemOfProgram(next);

        if( problem !== null )
            this._showLibrary({ problem: `The application asked for ${next} to run next. ${problem}` });

        // (an application that only starts another one, which only starts the first ...)
        else if( ++this._automaticStarts > MAX_AUTOMATIC_STARTS )
            this._showLibrary({ problem: 'The applications kept starting each other, so they were stopped.' });

        else
            await this._openApplication(next);
    }

    /** Why a program that an application wants to run next cannot run here; null when it can. */
    _problemOfProgram(path) {
        const { session } = this;

        if( !session.exists(path) || session.isDirectory(path) )
            return 'There is no such file.';

        if( extensionOf(path) !== 'pff' )
            return 'CSEntry Web runs the .pff files of data entry applications only.';

        const { appType } = readPff(session.readFile(path));

        return ( appType === 'Entry' ) ? null : `That is ${describeAppType(appType)}, and CSEntry Web runs data entry only.`;
    }

    _forgetApplication() {
        this._endBackgroundPage();
        this._questionTextView?.detach();
        this._questionTextView = null;
        this._showQuestionTextPage(null);
        this.casePanel.forgetSelection();

        this.info = null;
        this.formData = null;
        this.cases = [];
        this.page = null;
        this.caseOpen = false;
        this.mode = null;
        this.fullScreen = false;
        this._startLevel = null;
        this._values = null;
        this._textToFind = '';
        this._nextPff = null;
        this._typeAhead.length = 0;
        this._panelShows = null;

        delete this.app.dataset.fullscreen;

        this.capi.classList.remove('visible');
        this.responses.hide();
        this.formView.setApplication(null);
        this._showUserbar(null);
        this._showTitle('');
        this.gps.close();
    }

    _showTitle(title) {
        this.appName.textContent = title;
        document.title = title ? `${title} – CSEntry Web` : 'CSEntry Web';
    }

    /** The userbar of logic: buttons, fields, texts and distances, as wasm/src/WebUserbar.h describes them. */
    _showUserbar(userbar) {
        const shown = JSON.stringify(userbar);

        // (logic can say it at every field, and the operator can be pressing a button of it)
        if( shown === this._userbarShown )
            return;

        this._userbarShown = shown;

        const typedIn = this.userbar.contains(this.shadowRoot.activeElement) ? this.shadowRoot.activeElement : null;

        clear(this.userbar);
        this.userbar.style.backgroundColor = userbar?.color ?? '';

        if( !userbar?.shown )
            return;

        this.userbar.append(...userbar.items.map(item => this._createUserbarItem(item)));

        // (logic can change the userbar while the operator types in a field of it)
        const field = typedIn && [...this.userbar.children].find(element => element.tagName === 'INPUT' && element.dataset.id === typedIn.dataset.id);

        if( field ) {
            field.focus({ preventScroll: true });
            field.setSelectionRange(typedIn.selectionStart, typedIn.selectionEnd);
        }
    }

    _createUserbarItem(item) {
        switch( item.type ) {
            // (the keyboard stays where it was: in the field of the form)
            case 'button':
                return h('button', {
                    type: 'button',
                    onmousedown: event => event.preventDefault(),
                    onclick: () => this._useUserbarItem(item)
                }, item.text);

            case 'field':
                return h('input', {
                    type: 'text', value: item.text, autocomplete: 'off', spellcheck: 'false',
                    style: { width: `${Math.max(2, item.length)}ch` },
                    dataset: { id: item.id },
                    oninput: event => {
                        this._userbarShown = null;
                        this.session?.engine.setUserbarFieldText(item.index, event.target.value);
                    },
                    onkeydown: event => this._onUserbarKey(event, item)
                });

            case 'spacing':
                return h('span', { style: { width: `${item.spacing}px` } });

            default:
                return h('span', { style: { color: item.color ?? '' } }, item.text);
        }
    }

    _onUserbarKey(event, item) {
        // (what is typed here is not for the case, where the slash is a command; the other keys of the commands are)
        if( !/^F\d/.test(event.key) && !( event.ctrlKey && commandOfKey(event) !== null ) && menuOfKey(event) < 0 && event.key !== 'Alt' )
            event.stopPropagation();

        if( event.isComposing || ( event.key !== 'Enter' && event.key !== 'Escape' ) )
            return;

        event.preventDefault();

        if( event.key === 'Enter' )
            this._useUserbarItem(item);

        else
            this._focusForm();
    }

    /** The operator clicked a button of the userbar, or pressed Enter in a field of it. */
    async _useUserbarItem({ index, command }) {
        if( this.phase !== 'entry' )
            return;

        await this._move('runUserbarFunction', index);

        // (a command is run here: for the engine it is only the item that was used last)
        if( command )
            this.runCommand(USERBAR_COMMANDS[command]);
    }


    // ----------------------------------------------------------------------------------------------
    // the cases
    // ----------------------------------------------------------------------------------------------

    /**
     * Shows the cases of the data file: an application is open, and no case.
     * @param {string} [chooses] which of them is chosen (see CasePanel.showCases)
     */
    _showListing(chooses = 'same') {
        this.page = null;
        this.caseOpen = false;
        this.mode = null;

        // (what was typed ahead was for a field)
        this._typeAhead.length = 0;

        this._showCases({ chooses, canAdd: !this.info.locks.add && this.info.levels.length > 0 });

        this.formView.showIdle();
        this.capi.classList.remove('visible');
        this._showQuestionTextPage(null);

        this._setPhase('listing');
        this._focusForm();
    }

    _showCases(options) {
        const isHidden = !!this.info.locks.caseListing;

        this.cases = isHidden ? [] : this.session.engine.getCases(true);
        this._areCasesOld = false;

        this.casePanel.showCases(this.cases, { isHidden, ...options });
        this._panelShows = 'cases';
    }

    /**
     * Opens a case. What the operator types meanwhile is for its first field: the keyboard, which is in the list of the
     * cases, on a button or in a menu that is gone, is taken to where the page hears of it (_captureKey).
     */
    async _whileOpeningCase(open) {
        this._isOpeningCase = true;

        if( !this.shadowRoot.activeElement?.closest('.cs-field') )
            this.keyboardPlace.focus({ preventScroll: true });

        try {
            return await open();
        }

        finally {
            this._isOpeningCase = false;
        }
    }

    /**
     * Opens a case, and shows it where it begins.
     * @param {string} openedAs "add", "insert" or "modify"
     * @param {function(): Promise<boolean>} open opens it, and says whether that has worked
     */
    async _beginCase(openedAs, open) {
        this._openedAs = openedAs;

        if( !( await this._whileOpeningCase(open) ) ) {
            // the engine has said why
            await this._afterCase();
            return;
        }

        this.caseOpen = true;
        this.mode = ( openedAs === 'modify' ) ? 'modify' : 'add';

        await this._afterMovement(this.session.engine.getCurrentPage());
    }

    /**
     * Adds cases: when one is complete the engine begins the next one by itself, unless the PFF file says AutoAdd=No
     * (AddedCases.cpp in wasm/src).
     */
    async _startAdd(levelIndex = 0) {
        this._startLevel = levelIndex;

        await this._beginCase('add', () => ( levelIndex > 0 ) ? this.session.command('startAtLevel', levelIndex) :
                                                                this.session.command('start'));
    }

    /** Adds cases for the operator, who says at which level when they can start at several. */
    async _addCase() {
        const { levels } = this.info;
        let levelIndex = levels[0].index;

        if( levels.length > 1 ) {
            const choice = await this.dialogs.list({
                title: 'Add a case of',
                rows: levels.map(level => [level.label]),
                chosen: levels.findIndex(level => level.index === this._startLevel)
            });

            if( choice === null )
                return;

            levelIndex = levels[choice].index;
        }

        await this._startAdd(levelIndex);
    }

    async _modify(position) {
        // (the PFF file can name the case, too)
        this.casePanel.lastPosition = position;

        await this._beginCase('modify', () => this.session.command('modifyCase', position));
    }

    /** A case of the listing was double-clicked. */
    _openCase(caseSummary) {
        const locks = this.info?.locks || { };

        if( this.phase !== 'listing' )
            return;

        if( !locks.modify )
            this._run(() => this._modify(caseSummary.position));

        else if( !locks.view )
            this._run(() => this.session.command('viewCase', caseSummary.position));
    }

    /**
     * Asks the engine to stop the case that is open. The operator may be asked what to do with it,
     * and can then go on with the case.
     * @returns {Promise<boolean>} whether no case is open any more
     */
    async _stopCase() {
        if( !this.caseOpen )
            return true;

        // (the operator can go on with the case, or save it partially)
        await this._keepTypedValue();

        const page = await this.session.command('requestStop');

        if( page !== null ) {
            this._showPage(page);
            return false;
        }

        this._leaveCase();

        return true;
    }

    /** (What was typed ahead stays: it is for the first field of the application that comes next, if one does.) */
    _leaveCase() {
        this.caseOpen = false;
        this.page = null;
        this._areCasesOld = true;
        this.formView.forgetTyped();
        this.responses.hide();
    }

    /** The engine says that no case is open any more. */
    async _caseEnded() {
        if( !this.caseOpen )
            return;

        // When logic or the operator stopped the case, the engine may have stopped entering. When the
        // case came to its end, it has not: that is done here, as CSEntry does it.
        const isEntering = !!this.session.engine.getState().started;

        this._leaveCase();

        if( isEntering )
            await this.session.command('onStop');

        await this._afterCase();
    }

    /** What CSEntry does when no case is open any more (CMainFrame::OnStop in cspro/CSEntry/MainFrm.cpp). */
    async _afterCase() {
        // logic asked for the application to end (stop(1)), or the application ends with its case
        if( this.session.engine.getStopCode() !== 0 || this.info.doNotShowCaseListing )
            await this._closeApplication({ chain: true });

        // (the case that was added last is chosen, the one that was inserted, or the one that was open)
        else
            this._showListing({ add: 'last', insert: 'place' }[this._openedAs]);
    }


    // ----------------------------------------------------------------------------------------------
    // the case that is open
    // ----------------------------------------------------------------------------------------------

    /** After anything that can move the case: shows where it is, or handles its end. (options: see _showPage) */
    async _afterMovement(page, options) {
        if( page )
            this._showPage(page, options);

        else
            await this._caseEnded();
    }

    /**
     * Logic that has run for a key or for a page wants to move the case. What was typed in the field stays there, unless logic
     * has put something else in its place.
     */
    async _moveForLogic() {
        if( this._valueShown(this._values) === this._valueShown(this.session.engine.getFieldValues(-1)) )
            await this._keepTypedValue();

        await this._afterMovement(await this.session.command('processPossibleRequests'));
    }

    /** What some values of the engine (getFieldValues) say of the field that the operator is on. */
    _valueShown(values) {
        const { fieldName, occurrence } = this.page;
        const lines = ( values?.rosters ?? [] ).flatMap(({ rows }) => rows).filter(row => row.occurrence === occurrence);

        return [...lines, values].flatMap(place => place?.fields ?? []).find(({ name }) => name === fieldName)?.value;
    }

    /** Whether the engine has other values than those that the form shows. */
    _areValuesOld() {
        return this.phase === 'entry' && !!this.page && JSON.stringify(this._values) !== JSON.stringify(this.session.engine.getFieldValues(-1));
    }

    /**
     * Logic has run that wants no movement. When it has changed values, the form shows them. When that is all, the operator notices
     * nothing else: the caret stays, the list of the answers, and what an input method is composing.
     */
    async _showChanges({ keepsQuestionText = false } = {}) {
        if( !this._areValuesOld() )
            return;

        const before = this.page;

        // (without a request it only makes the page anew)
        const page = await this.session.command('processPossibleRequests');

        if( placeOf(page) !== placeOf(before) || JSON.stringify(page.fields) !== JSON.stringify(before.fields) ) {
            this.formView.rememberTyped();
            await this._afterMovement(page, { keepsQuestionText });
            return;
        }

        this.page = page;
        this._values = this.session.engine.getFieldValues(-1);

        this.formView.showValues(this._values);
        this._showLeftPanel();
        this._showStatus();
        this._updateCommands();
    }

    /**
     * Shows where the case is.
     * @param {object} page the engine's page
     * @param {object} [options] keepsQuestionText: whether the page of the question text stays as it is
     */
    _showPage(page, { keepsQuestionText = false } = {}) {
        const engine = this.session.engine;

        // logic can change the language, and with it every text of the forms
        if( this.info.hasMultipleLanguages ) {
            const info = engine.getApplicationInfo();

            if( info.currentLanguage !== this.info.currentLanguage ) {
                this.formData = engine.getFormData();
                this.formView.setApplication(this.formData);
            }

            this.info = info;
        }

        // a new case was complete, and the engine has begun the next one
        if( this.page !== null && page.caseNumber !== this.page.caseNumber )
            this._areCasesOld = true;

        this.page = page;
        this.caseOpen = true;
        this.mode = page.mode;
        this.phase = 'entry';
        this.app.dataset.phase = 'entry';
        this.libraryView.setVisible(false);

        // the question text first: it changes the room that the form has
        if( !keepsQuestionText )
            this._showQuestionText(page);

        this._values = engine.getFieldValues(-1);
        this.formView.show(page, this._values);

        this._showLeftPanel();
        this._showResponses();
        this._showStatus();
        this._updateCommands();
        this._focusForm();
    }

    /** Gives the keyboard to what the operator works with: the current field, or the list of the cases. (Not while a menu has it.) */
    _focusForm() {
        if( this.dialogs.isOpen || this.menuBar.hasKeyboard )
            return;

        if( this.phase === 'entry' )
            this.formView.focus();

        else if( this.phase === 'listing' )
            this.casePanel.focus();

        // (on the start page it goes back to where it was before it went to the menus)
        else if( this.phase === 'library' )
            this._keyboardBeforeMenus?.focus({ preventScroll: true });

        this._keyboardBeforeMenus = null;
    }

    /** The value of the current field goes to the engine, which moves to the next field. */
    _advance(value) {
        this._automaticStarts = 0;

        this._run(async () => {
            // (what is refused is not gone on with: what is typed next takes its place)
            this.formView.forgetTyped();

            if( !( await this._acceptsNumber(value) ) )
                return;

            let page;

            try {
                page = await this.session.command('setFieldValueAndAdvance', value);
            }

            catch( error ) {
                // (the field cannot have it, a minus alone for example: what is typed next takes its place)
                this.formView.selectText();
                throw error;
            }

            await this._afterMovement(page);
        });
    }

    /**
     * A field that counts by itself (the line numbers of a roster) is to get another number than the next
     * one: as in CSEntry on Windows, the operator says whether that is meant.
     * @returns {Promise<boolean>} whether the value goes to the engine
     */
    async _acceptsNumber(value) {
        const expected = this.page?.sequence?.number;
        const number = Array.isArray(value?.selected) ? Number(this.page.fields[this.page.currentFieldIndex].responses[value.selected[0]]?.code) : value;

        // (what is no number is for the engine to refuse)
        if( expected === undefined || number === expected || ( number !== null && !Number.isFinite(number) ) )
            return true;

        // (what was typed ahead is not for this question)
        this._typeAhead.length = 0;

        const question = ( number === null ) ? 'Leave this field blank?' : `Keep ${number}?`;

        if( await this.dialogs.message('Out of Sequence', `The next number is ${expected}. ${question}`, ['Yes', 'No'], { defaultIndex: 1, cancelIndex: 1 }) === 0 )
            return true;

        this.formView.refuse();
        this.formView.selectText();

        return false;
    }

    _responsesSelected(indexes) {
        const field = this.page?.fields[this.page.currentFieldIndex];

        if( !field )
            return;

        // an answer that stands for several numbers ("0 - 97") says nothing about which one it is: that is typed
        if( field.responses[indexes[0]]?.isDiscrete === false ) {
            this._focusForm();
            return;
        }

        if( field.requireEnter ) {
            const response = field.responses[indexes[0]];

            this._textChosen(( field.isNumeric && isBlankAnswer(response) ) ? '' : String(response?.code ?? '').trim());
        }

        else
            this._advance({ selected: indexes });
    }

    /**
     * A text was chosen for the current field. As in CSEntry on Windows that is an Enter as well, unless the author of the
     * application wants a real one (CDEBaseEdit::OnControlsSetWindowText). The option "Automatically advance on selection"
     * is for mobile devices, where a button leads to the next question.
     */
    _textChosen(text) {
        this.formView.setText(text);

        if( this.page?.fields[this.page.currentFieldIndex]?.requireEnter ) {
            this.responses.follow(text);
            this._focusForm();
        }

        else
            this._advance(this.formView.getValue());
    }

    /**
     * What the operator typed stays in the field when the case moves in another way than by
     * accepting the field (as in CSEntry, where the text of the box is put in the engine first), and so
     * does the number that a field which counts by itself came up with. When the case does not move, the operator goes on with
     * the text.
     * @param {object} [options] keepsProposed: false when a number that is only proposed is not kept
     */
    async _keepTypedValue({ keepsProposed = true } = {}) {
        const field = this.page?.fields[this.page.currentFieldIndex];

        if( ( this.formView.hasTyped || ( keepsProposed && this.page?.sequence?.isProposed ) ) && field && !field.isReadOnly ) {
            try {
                await this.session.command('setFieldValue', this.formView.getValue());
                this.formView.noteKept();
            }

            catch( error ) {
                if( isFatal(error) || this.session.isFatalError(error) )
                    throw error;

                // (a text that the field cannot hold is left behind)
            }
        }

        this.formView.rememberTyped();
    }

    /** Runs a command of the engine that moves the case. */
    _move(command, ...parameters) {
        return this._run(async () => {
            await this._keepTypedValue();
            await this._afterMovement(await this.session.command(command, ...parameters));
        });
    }

    /** A field of the form was clicked. */
    _moveTo(symbol, occurrence) {
        this._automaticStarts = 0;
        this._move('moveToField', symbol, occurrence);
    }

    /**
     * The plus key of the number pad, in an application that the operator controls: it accepts the field, or
     * goes to where the property "Skip To" of the field says (plusKey in wasm/src/EngineJson.cpp).
     * @returns {boolean} false in other applications, where the key is a character like any other
     */
    _plusKey() {
        const target = this.page?.plusKey;

        if( !target )
            return false;

        if( target.command === 'endGroupOcc' )
            this.runCommand('endGroupOcc');

        else if( target.command === 'moveToField' )
            this._moveTo(target.symbol, 0);

        else if( target.command === 'moveToBlock' ) {
            this._automaticStarts = 0;
            this._move('moveToBlock', target.symbol);
        }

        else
            this._advance(this.formView.getValue());

        return true;
    }

    /** A field of the case tree was clicked. */
    _goToNode(node) {
        if( this.phase !== 'entry' || !( node.fieldSymbol > 0 ) )
            return;

        const [index1 = 0, index2 = 0, index3 = 0] = node.index || [];

        this._automaticStarts = 0;
        this._move('goToField', node.fieldSymbol, index1, index2, index3);
    }

    /**
     * Inserts an occurrence. When there are as many as there can be, the last one goes for it, which the engine
     * does not say, nor does CSEntry on Windows: the operator is asked first. (Nobody waits for that question who begins
     * to type what is for the new occurrence, so a letter is no answer to it.)
     */
    _insertOccurrence(command) {
        this._run(async () => {
            const { group } = this.page;

            // (another field can say how many there are: the lines behind keep what is in them, but nobody sees it)
            const possible = group?.possibleOccurrences;
            const isLimited = possible < group?.maxOccurrences;

            // (the engine would insert nothing, or a line that nobody sees, and go to another place)
            if( group && command === 'insertOccAfter' && group.occurrence >= possible ) {
                await this.dialogs.message('Insert Group Occurrence',
                                           isLimited ? `Another field says that there are ${possible} occurrences, and this is the last one. None can be inserted after it before that number is higher.` :
                                                       `There can be ${possible} occurrences, and this is the last one. None can be inserted after it.`);
                return;
            }

            // (the lines of a roster are all on the form, also those that logic has filled in and to which the case has not come
            // yet; of a form that repeats the operator sees one, and only the engine knows how many there are)
            const isFull = group?.isRoster || Math.max(group?.totalOccurrences, group?.dataOccurrences) >= possible;

            if( group && isFull && this.formView.hasData(group.name, possible) ) {
                const answer = await this.dialogs.message('Insert Group Occurrence',
                                                          isLimited ? `Another field says that there are ${possible} occurrences. If one is inserted, the last one is not shown any more until that number is higher.` :
                                                                      `There are ${possible} occurrences, as many as there can be. If one is inserted, the last one is removed with what was entered in it.`,
                                                          ['Insert', 'Cancel'], { defaultIndex: 1, cancelIndex: 1, takesLetters: false });

                if( answer !== 0 )
                    return;
            }

            await this._changeOccurrences(command);
        });
    }

    /** Inserts, deletes or sorts occurrences, and shows the result. */
    async _changeOccurrences(command, ...parameters) {
        // (as on Windows, a number that the field only proposes is not written into the line)
        await this._keepTypedValue({ keepsProposed: false });

        // (the case can be at the same place then, and in another line)
        this.formView.forgetTyped();

        await this.session.command(command, ...parameters);
        await this._afterMovement(this.session.engine.getCurrentPage());
    }


    // ----------------------------------------------------------------------------------------------
    // what is shown around the form
    // ----------------------------------------------------------------------------------------------

    _showsCaseTree() {
        return !!( this.settings.showCaseTree ?? this.info?.showCaseTree );
    }

    _showLeftPanel() {
        const entry = this.phase === 'entry';
        const hidden = !this.info || this.phase === 'opening' || ( entry && this.fullScreen );

        this.treePanel.style.display = hidden ? 'none' : '';
        this.splitter.style.display = hidden ? 'none' : '';
        this.treePanel.classList.remove('inert');

        if( !entry || hidden || !this.session )
            return;

        if( this._showsCaseTree() ) {
            this.casePanel.showNames = this.settings.showNames;
            this.casePanel.showTree(this.session.engine.getCaseTree());
            this._panelShows = 'tree';
        }

        // without the tree the cases stay while a case is entered, with those that have come to them
        else {
            if( this._panelShows !== 'cases' || this._areCasesOld || this.cases.length === 0 )
                this._showCases({ canAdd: false });

            this.treePanel.classList.add('inert');
        }
    }

    _showQuestionText(page) {
        if( !this.fileServer || !this.info.useQuestionText || !this.pwaView.canShowPages() ) {
            this.capi.classList.remove('visible');
            return;
        }

        const form = this.formData.formFiles.find(formFile => formFile.name === page.formFileName)?.forms
                                            .find(candidate => candidate.index === page.formIndex);

        const height = ( form?.questionTextHeight > 0 ) ? form.questionTextHeight : DEFAULT_QUESTION_TEXT_HEIGHT;

        this.capi.style.height = `${Math.min(height, Math.max(60, Math.floor(this.formPanel.clientHeight * 0.5)))}px`;
        this.capi.classList.add('visible');

        this._showQuestionOrHelp(false);
    }

    /** Shows the question of the current field, or the help that its author wrote for it. */
    _showQuestionOrHelp(showHelp) {
        const { helpTextUrl } = this.page;

        this._showsHelp = showHelp && !!helpTextUrl;
        this._showQuestionTextPage(this._showsHelp ? { questionTextUrl: helpTextUrl } : this.session.engine.getQuestionText());

        this.helpButton.hidden = !helpTextUrl;
        this.helpButton.textContent = this._showsHelp ? 'Question (F2)' : 'Help (F2)';
    }

    /** Shows the page of a question text in its frame, when it is not the one that is there. */
    _showQuestionTextPage(questionText) {
        const url = questionText?.questionTextUrl || 'about:blank';
        const shown = `${url}\n${questionText?.questionTextHtml ?? ''}`;

        if( shown === this._questionText )
            return;

        this._questionText = shown;

        try {
            this.capiFrame.contentWindow.location.replace(url);
        }

        catch {
            this.capiFrame.src = url;
        }
    }

    _showResponses() {
        const field = this.page?.fields[this.page.currentFieldIndex];
        const anchor = this.formView.currentElement;

        if( this.settings.showResponses && field && anchor && ResponsesPopup.applies(field) )
            this.responses.show(field, anchor, {
                form: this.scroller,
                text: this.formView.current.textBeside,
                showCodes: this.info.displayCodesAlongsideLabels,
                decimalMark: this.formView.decimalMark
            });

        else
            this.responses.hide();

        // (the text that was being typed is still there)
        if( this.formView.edited )
            this.responses.follow(anchor.value);
    }

    _showStatus() {
        const { page } = this;

        if( this.phase === 'entry' && page ) {
            const group = page.group || { };
            const repeats = group.isRoster || group.maxOccurrences > 1;

            this.statusField.textContent = `Field: ${page.fieldName}`;
            this.statusOcc.textContent = repeats ? `Occurrence ${group.occurrence} of ${Math.max(group.dataOccurrences, group.occurrence)}` : '';
            this.statusMode.textContent = ( page.mode === 'modify' ) ? 'Modify' : 'Add';
        }

        else {
            this.statusField.textContent = '';
            this.statusOcc.textContent = '';
            this.statusMode.textContent = ( this.phase === 'listing' ) ? 'No case open' : '';
        }
    }

    /** A message at the bottom; it goes away after a while unless it is to be kept. */
    _setStatus(text, { keep = false } = {}) {
        clearTimeout(this._statusTimer);

        this.statusInfo.textContent = text;

        if( text && !keep )
            this._statusTimer = setTimeout(() => this.statusInfo.textContent = '', 7000);
    }

    _saveSettings() {
        writeStored(SETTINGS_KEY, this.settings);
    }


    // ----------------------------------------------------------------------------------------------
    // what the engine asks for (the types and what they carry: wasm/src/WebApplicationInterface.cpp)
    // ----------------------------------------------------------------------------------------------

    /** Something that the engine waits for. Undefined: not available here. */
    async _request(type, payload) {
        const { dialogs } = this;

        // (a dialog is not what the operator was typing for)
        this.menuBar.closeMenus();
        this._typeAhead.length = 0;

        switch( type ) {
            // a page of the engine or of the application that works as a dialog
            case 'htmlDialog':
                // (an application that does not open can have said why in it)
                this._loadProblems?.push(null);

                if( this.fileServer )
                    return dialogs.htmlDialog(payload);

                this._setStatus(( payload.name === 'note-review' ) ? 'The list of the notes cannot be shown here: the start page says why.' :
                                                                     'The application has a dialog of its own, which cannot be shown here: the start page says why.');
                return undefined;

            case 'modalDialog': {
                // an application that does not open: what the operator can do comes first, then what the engine said
                const explanation = ( this._loadProblems !== null ) ? explainLoadProblem(payload.message) : null;

                // (a question is not the reason: a reason has only the button OK)
                this._loadProblems?.push(explanation?.text ?? ( ( payload.type & 0xF ) === 0 ? payload.message : null ));

                // (the start page then offers to look for a newer CSEntry Web)
                if( explanation?.needsNewerEngine )
                    this.pwaView.applicationNeedsNewerEngine();

                // (whoever types on when a page asks for the functions of CSPro has not allowed it)
                return dialogs.messageBox(payload.title, explanation ? `${explanation.text}\n\nThe engine said: ${payload.message}` : payload.message, payload.type,
                                          ( payload.title === 'Allow Access?' ) ? ID_NO : 0);
            }

            // answered with the position of the button
            case 'messageDialog':
                this._loadProblems?.push(payload.buttons?.length > 1 ? null : payload.message);

                // (Enter is no answer to a question whose author has not said which one)
                return dialogs.message(payload.title, payload.message, payload.buttons?.length ? payload.buttons : ['OK'],
                                       { defaultIndex: payload.defaultButton ?? ( payload.buttons?.length > 1 ? -1 : 0 ) });

            // answered with the number of the choice, from 1; 0 when canceled
            case 'choiceDialog': {
                const index = await dialogs.list({ title: payload.title, rows: payload.choices.map(choice => [choice]) });
                return ( index === null ) ? 0 : index + 1;
            }

            case 'showDialog': {
                const index = await dialogs.list({
                    title: payload.heading, columnTitles: payload.columnTitles, rows: payload.rows, rowTextColors: payload.rowTextColors
                });

                return ( index === null ) ? 0 : index + 1;
            }

            // answered with the position of the row, or the positions; null when canceled
            case 'selectDialog':
                return dialogs.list({ title: payload.heading, columnTitles: payload.columnTitles, rows: payload.rows, multiple: payload.multiple });

            case 'loginDialog':
                return dialogs.login({
                    title: 'Sign in',
                    message: `${payload.showInvalidError ? 'The user name or the password is not right.\n\n' : ''}${payload.server}`
                });

            case 'passwordDialog':
                return dialogs.password({ title: payload.title, label: payload.description, isNew: payload.fileExists === false });

            case 'prompt':
                return dialogs.prompt({
                    title: payload.title, initialValue: payload.initialValue, numeric: payload.numeric,
                    password: payload.password, upperCase: payload.upperCase, multiline: payload.multiline
                });

            case 'editNote':
                return dialogs.prompt({
                    title: payload.title || ( payload.caseNote ? 'Case Note' : 'Field Note' ), initialValue: payload.note, multiline: true
                });

            case 'view':
                await this._view(payload);
                return true;

            case 'gpsRead':
                return this.gps.read(payload);

            case 'barcodeRead':
                return dialogs.prompt({ title: 'Barcode', label: payload.message || 'Type the barcode (it cannot be scanned here).' });

            case 'captureImage':
                return ( payload.action === 'signature' ) ? this._captureSignature(payload) : this._capturePhoto(payload);

            case 'selectDocument':
                return this._selectDocuments(payload);

            case 'execSystem':
                return this._execSystem(payload);

            case 'audioPlay':
                return this._playAudio(payload, true);

            case 'clipboardGetText':
                return navigator.clipboard?.readText().catch(() => undefined);

            default:
                return undefined;
        }
    }

    /** Something that the engine tells, or needs to know at once. Undefined: not available here. */
    _notify(type, payload) {
        switch( type ) {
            case 'refreshPage':
                this._refreshWanted = true;
                this._refreshSoon();
                return true;

            case 'progress':
                this.dialogs.progress(payload);
                return true;

            // the engine cannot wait (a page called it without waiting itself): the browser's own boxes do
            case 'blockingDialog':
                return this.dialogs.blockingMessageBox(payload.title, payload.message, payload.type);

            case 'view':
                this._view(payload).catch(error => console.error('[CSEntry Web]', error));
                return true;

            case 'userbar':
                this._showUserbar(payload);
                return true;

            // (logic can do that, and an application by itself every some minutes: the case is in the list then)
            case 'partialSave':
                this._areCasesOld = true;
                return true;

            // the program to run when this one has ended
            case 'execPff':
                this._nextPff = payload.path;
                return true;

            case 'isNetworkConnected':
                return navigator.onLine !== false;

            case 'getMaxDisplaySize':
                return this.dialogs.maxDisplaySize();

            case 'setProperty':
                this._properties.set(String(payload.name).toLowerCase(), payload.value);

                if( String(payload.name).toLowerCase() === 'windowtitle' )
                    this._showTitle(payload.value);

                return true;

            case 'getProperty':
                return this._properties.get(String(payload.name).toLowerCase()) ?? '';

            case 'gpsOpen':
                return this.gps.open();

            case 'gpsClose':
                this.gps.close();
                return true;

            case 'gpsReadLast':
                return this.gps.readLast();

            case 'execSystem':
                return this._execSystem(payload);

            case 'audioPlay':
                this._playAudio(payload, false);
                return true;

            case 'clipboardPutText':
                navigator.clipboard?.writeText(payload.text).catch(() => { });
                return true;

            // (credentials stay in the engine's memory: they are asked for again after a reload)
            default:
                return undefined;
        }
    }

    /** execsystem: of what it can do elsewhere, a browser can open addresses. */
    _execSystem({ command }) {
        const text = String(command || '').trim();
        const separator = text.indexOf(':');
        const kind = ( separator > 0 ) ? text.substring(0, separator).toLowerCase() : '';
        const target = text.substring(separator + 1).trim();

        if( ( kind === 'browse' || kind === 'html' ) && /^https?:\/\//i.test(target) )
            return this._openAddress(target);

        if( kind === 'http' || kind === 'https' )
            return this._openAddress(text);

        return false;
    }

    /** Opens an address in another window, or throws an error that says why there is none. */
    _openAddress(address) {
        // (with "noopener" the browser would not say whether there is a window)
        const opened = window.open(address, '_blank');

        if( opened === null )
            throw new Error(`the browser did not open ${address}. It opens a window only for a key or a click, and only within some seconds.`);

        opened.opener = null;

        return true;
    }

    /** What logic or a page of the application wants to be seen: a page, a picture, a document; or a case. */
    async _view(payload) {
        const { path, url } = payload;

        // (a browser downloads a file that it cannot show, and the window stays empty)
        if( path && !isShownByBrowser(path) ) {
            const name = fileNameOf(path);

            download(this.session.readFile(path), name);

            await this.dialogs.message(payload.title || name, `${name} is a file for another program. It was downloaded: open it from the downloads of the browser.`);
        }

        // (the pages of the engine need the service worker)
        else if( this.fileServer === null && String(url).startsWith(UNSERVED_BASE_URL) ) {
            await this.dialogs.message(payload.title || 'View', this.fileServerProblem);
        }

        // (... which the browser deletes together with the data of the site)
        else if( this.fileServer !== null && String(url).startsWith(this.fileServer.baseUrl) && !this.pwaView.canShowPages() ) {
            await this.dialogs.message(payload.title || 'View', 'The page cannot be shown now: the browser has deleted the part of CSEntry Web that shows it. It is there again as soon as the server answers.');
        }

        else {
            await this.dialogs.view(payload);
        }
    }

    /** A recording that logic plays; without waiting when a page of the application does not wait either. */
    async _playAudio({ path, message }, wait) {
        let url = null;

        try {
            const type = contentTypeOf(path);

            // (without a type the browser finds out itself what it is)
            url = URL.createObjectURL(new Blob([this.session.readFile(path)], { type: /^(audio|video)\//.test(type) ? type : '' }));

            const audio = new Audio(url);

            if( wait )
                return await this.dialogs.recording({ message, audio });

            await new Promise((resolve, reject) => {
                audio.addEventListener('ended', resolve);
                audio.addEventListener('error', () => reject(audio.error));
                audio.play().catch(reject);
            });

            return true;
        }

        catch( error ) {
            console.warn('[CSEntry Web] a recording could not be played:', error);
            return false;
        }

        finally {
            URL.revokeObjectURL(url);
        }
    }

    /** A photo: the operator takes one or chooses a picture, which is written where the engine wants it. */
    async _capturePhoto({ outputPath, message }) {
        const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
        const body = h('div', null, message || 'Take a photo, or choose a picture.', h('div', { style: { marginTop: '10px' } }, input));

        if( ( await this.dialogs.message('Photo', body, ['OK', 'Cancel'], { cancelIndex: 1 }) ) !== 0 || !input.files[0] )
            return false;

        try {
            const image = await createImageBitmap(input.files[0]);
            const canvas = h('canvas', { width: image.width, height: image.height });

            canvas.getContext('2d').drawImage(image, 0, 0);

            return await this._writeImage(canvas, outputPath);
        }

        catch( error ) {
            console.error('[CSEntry Web]', error);
            await this.dialogs.message('Photo', 'The picture could not be read.');
            return false;
        }
    }

    /** A signature: drawn with the mouse, a finger or a pen. */
    async _captureSignature({ outputPath, message }) {
        const max = this.dialogs.maxDisplaySize();
        const canvas = h('canvas', {
            width: Math.min(560, max.width - 60), height: 220,
            style: { display: 'block', background: '#ffffff', border: '1px solid #808080', touchAction: 'none', cursor: 'crosshair' }
        });

        const context = canvas.getContext('2d');
        let drawing = false;
        let signed = false;

        const clearCanvas = () => {
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            signed = false;
        };

        const point = event => {
            const box = canvas.getBoundingClientRect();
            return [event.clientX - box.left, event.clientY - box.top];
        };

        clearCanvas();

        context.lineWidth = 2;
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.strokeStyle = '#000000';

        canvas.addEventListener('pointerdown', event => {
            drawing = true;
            signed = true;
            canvas.setPointerCapture(event.pointerId);
            context.beginPath();
            context.moveTo(...point(event));
            event.preventDefault();
        });

        canvas.addEventListener('pointermove', event => {
            if( drawing ) {
                context.lineTo(...point(event));
                context.stroke();
            }
        });

        canvas.addEventListener('pointerup', () => drawing = false);
        canvas.addEventListener('pointercancel', () => drawing = false);

        const body = h('div', null,
            message || 'Sign in the box.',
            h('div', { style: { margin: '10px 0 6px' } }, canvas),
            h('button', { type: 'button', onclick: clearCanvas }, 'Clear'));

        if( ( await this.dialogs.message('Signature', body, ['OK', 'Cancel'], { cancelIndex: 1 }) ) !== 0 || !signed )
            return false;

        return this._writeImage(canvas, outputPath);
    }

    /** Writes a picture in the engine's files, in the format that the name of the file asks for. */
    async _writeImage(canvas, outputPath) {
        const type = /\.png$/i.test(outputPath) ? 'image/png' : /\.bmp$/i.test(outputPath) ? 'image/bmp' : 'image/jpeg';
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.9));

        // (a browser that cannot write the format gives another one, which the engine could not read)
        if( !blob || blob.type !== type )
            return false;

        this.session.writeFile(outputPath, new Uint8Array(await blob.arrayBuffer()));
        this.session.schedulePersist();

        return true;
    }

    /** Files of this computer, copied to the engine's files: answered with [{ path, name }]. */
    async _selectDocuments({ mimeTypes, multiple }) {
        const input = h('input', { type: 'file', accept: ( mimeTypes || [] ).join(',') || null, multiple: !!multiple });
        const body = h('div', null, multiple ? 'Choose the files.' : 'Choose the file.', h('div', { style: { marginTop: '10px' } }, input));

        if( ( await this.dialogs.message('Select a document', body, ['OK', 'Cancel'], { cancelIndex: 1 }) ) !== 0 )
            return [];

        const directory = `${this.session.info.directories.temporary.replace(/\/+$/, '')}/documents-${Date.now()}`;
        const documents = [];

        for( const file of input.files ) {
            const name = file.name.replace(/[\\/:*?"<>|]/g, '_');
            const path = `${directory}/${name}`;

            this.session.writeFile(path, new Uint8Array(await file.arrayBuffer()));
            documents.push({ path, name: file.name });
        }

        return documents;
    }
}


// --------------------------------------------------------------------------------------------------
// the commands of the menu, the toolbar and the keyboard (this: the element)
// --------------------------------------------------------------------------------------------------

const COMMANDS = {
    // the library; the program that the application wanted to run next does not run
    open() {
        this._run(() => this._closeApplication({ chain: false }));
    },

    exit() {
        this._run(() => this._closeApplication({ chain: true }));
    },

    partialSave() {
        this._run(async () => {
            await this._keepTypedValue();

            // (the engine says how it went)
            await this.session.command('partialSave');
            this._areCasesOld = true;
            await this._afterMovement(this.session.engine.getCurrentPage());
        });
    },

    sync() {
        this._run(async () => {
            const synchronized = await this.session.command('syncApp');

            this._setStatus(synchronized ? 'The synchronization is done.' : 'The synchronization did not finish.');
            this._showListing();
        });
    },

    addCase() {
        this._run(() => this._addCase());
    },

    modifyCase() {
        const selected = this.casePanel.selectedCase;

        this._run(() => this._modify(selected.position));
    },

    viewCase() {
        const selected = this.casePanel.selectedCase;

        this._run(() => this.session.command('viewCase', selected.position));
    },

    stop() {
        this._run(async () => {
            if( await this._stopCase() )
                await this._afterCase();
        });
    },

    insertCase() {
        const selected = this.casePanel.selectedCase;

        this._startLevel = selected.levelIndex || 0;

        this._run(() => this._beginCase('insert', () =>
            ( selected.levelIndex > 0 ) ? this.session.command('insertCaseAtLevel', selected.position, selected.levelIndex) :
                                          this.session.command('insertCase', selected.position)));
    },

    deleteCase() {
        const selected = this.casePanel.selectedCase;

        this._run(async () => {
            const answer = await this.dialogs.message('Delete Case', `Delete this case?\n\n${this.casePanel.nameOf(selected)}`,
                                                      ['Delete', 'Cancel'], { defaultIndex: 1, cancelIndex: 1 });

            if( answer !== 0 )
                return;

            await this.session.command('deleteCase', selected.position);

            this._showListing();
        });
    },

    // As on Windows the whole identifier opens the case. (There it is the only thing that finds one.) The same text again finds the
    // next case.
    findCase() {
        this._run(async () => {
            const answer = await this.dialogs.prompt({
                title: 'Find Case', label: 'Part of the identifier or of the label of the case. The whole identifier opens the case.', initialValue: this._textToFind
            });

            const text = answer?.trim() ?? '';

            if( text === '' )
                return;

            const goesOn = text === this._textToFind;

            this._textToFind = text;

            const named = this.casePanel.findByKey(text);

            if( named === null && !this.casePanel.find(text, { goesOn }) )
                await this.dialogs.message('Find Case', `No case has "${text}" in its identifier or its label.`);

            else if( named !== null && !this.info.locks.modify )
                await this._modify(named.position);
        });
    },

    insertOcc() {
        this._insertOccurrence('insertOcc');
    },

    insertOccAfter() {
        this._insertOccurrence('insertOccAfter');
    },

    deleteOcc() {
        this._run(() => this._changeOccurrences('deleteOcc'));
    },

    sortOcc() {
        this._run(async () => {
            const order = await this.dialogs.message('Sort Group Occurrences', `Sort the occurrences by ${this.page.fieldName}:`,
                                                     ['Ascending', 'Descending', 'Cancel'], { cancelIndex: 2 });

            if( order !== 2 )
                await this._changeOccurrences('sortOcc', order === 0);
        });
    },

    fieldNote() {
        this._move('editFieldNote');
    },

    caseNote() {
        this._move('editCaseNote');
    },

    reviewNotes() {
        this._move('reviewNotes');
    },

    previousField() {
        this._move('previousField');
    },

    nextField() {
        this._advance(this.formView.getValue());
    },

    firstCase() {
        this.casePanel.select(0);
    },

    prevCase() {
        this.casePanel.selectRelative(-1);
    },

    nextCase() {
        this.casePanel.selectRelative(1);
    },

    lastCase() {
        this.casePanel.select(this.cases.length - 1);
    },

    endGroupOcc() {
        this._move('endGroupOcc');
    },

    endGroup() {
        this._move('endGroup');
    },

    endLevelOcc() {
        this._move('endLevelOcc');
    },

    endLevel() {
        this._move('endLevel');
    },

    advanceToEnd() {
        this._move('advanceToEnd');
    },

    previousPersistent() {
        this._move('previousPersistentField');
    },

    goTo() {
        this._run(async () => {
            const text = await this.dialogs.prompt({ title: 'Go To', label: 'The name of the field, and its occurrence if it repeats (AGE 3)', upperCase: true });

            if( text === null || text.trim() === '' )
                return;

            const [, name, occurrence] = /^\s*([^\s(]+)[\s(]*(\d*)/.exec(text);
            const field = findField(this.formData, name);

            if( !field ) {
                await this.dialogs.message('Go To', `The forms have no field named ${name}.`);
                return;
            }

            await this._keepTypedValue({ keepsProposed: false });

            // (without an occurrence: the one that the case is in)
            await this._afterMovement(await this.session.command('moveToField', field.symbol, Number(occurrence) || 0));
        });
    },

    // the panel on the left makes room for the form
    fullScreen() {
        this.fullScreen = !this.fullScreen;
        this._showLeftPanel();
        this._updateCommands();
        this.responses.reposition();
    },

    toggleCaseTree() {
        this.settings.showCaseTree = !this._showsCaseTree();
        this._saveSettings();
        this._showLeftPanel();
        this._updateCommands();
    },

    toggleNames() {
        this.settings.showNames = !this.settings.showNames;
        this._saveSettings();
        this._showLeftPanel();
        this._updateCommands();
    },

    // the question comes back with F2, or with the next field
    fieldHelp() {
        this._run(() => this._showQuestionOrHelp(!this._showsHelp), { waits: false });
        this._focusForm();
    },

    showRefusals() {
        this._run(async () => {
            await this._keepTypedValue();
            await this.session.command('showRefusedValues');
            await this._afterMovement(this.session.engine.getCurrentPage());
        });
    },

    changeLanguage() {
        this._move('changeLanguage');
    },

    // (this one has no menu: Ctrl+F is "Find Case" while no case is open)
    findAnswer() {
        this.responses.search();
    },

    showResponses() {
        this.settings.showResponses = !this.settings.showResponses;
        this._saveSettings();
        this._showResponses();
        this._updateCommands();
    },

    // (what is kept for working without a network, and what the browser stores, takes a moment to find out)
    async about() {
        const engine = this.session?.info;

        this.dialogs.message('About CSEntry Web',
            'CSEntry Web\nCSPro data entry in the browser.\n\n' +
            ( engine ? `CSPro engine ${engine.version}${engine.releaseDate ? `, ${engine.releaseDate}` : ''}\n` : '' ) +
            'The applications and the data are kept in this browser, on this device.' +
            await this.pwaView.aboutText());
    },

    // the browser asks whether to install CSEntry Web (the entry is there only where a browser lets a page ask)
    installApp() {
        this.pwaView.install();
    }
};


// --------------------------------------------------------------------------------------------------
// helpers
// --------------------------------------------------------------------------------------------------

/**
 * Whether an error means that the engine's program has ended: the engine ends it on an error that
 * it cannot recover from, and a fault in its code ends it too.
 */
function isFatal(error) {
    return error?.name === 'ExitStatus' ||
           ( typeof WebAssembly === 'object' && error instanceof WebAssembly.RuntimeError );
}

/** Leaves a mark that this tab still has when the page has been loaded again; false when the browser keeps none. */
function setMark(key) {
    try {
        sessionStorage.setItem(key, 'yes');
        return true;
    }

    catch {
        return false;
    }
}

/** Whether the mark is there; it is gone afterwards. */
function takeMark(key) {
    try {
        const isThere = sessionStorage.getItem(key) !== null;

        sessionStorage.removeItem(key);

        return isThere;
    }

    catch {
        return false;
    }
}

function readStored(key) {
    try {
        const value = JSON.parse(localStorage.getItem(key));
        return ( value !== null && typeof value === 'object' ) ? value : { };
    }

    catch {
        return { };
    }
}

function writeStored(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    }

    catch {
        // the browser keeps nothing for this page
    }
}

/** The identifier of this browser on this device, for the logic function getdeviceid. */
function deviceId() {
    let id = null;

    try {
        id = localStorage.getItem(DEVICE_KEY);
    }

    catch {
        // the browser keeps nothing for this page
    }

    if( !id ) {
        id = ( typeof crypto.randomUUID === 'function' ) ? crypto.randomUUID() :
                                                           Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

        try {
            localStorage.setItem(DEVICE_KEY, id);
        }

        catch {
            // (a new identifier on every visit, then)
        }
    }

    return id;
}

/** Whether a browser shows a file, going by its name, and does not download it. */
function isShownByBrowser(path) {
    const type = contentTypeOf(path);

    if( type === 'application/pdf' )
        return navigator.pdfViewerEnabled !== false;

    return /^(text\/(html|plain|css|javascript)|(image|audio|video)\/|application\/(json|xml))/.test(type);
}

function fileNameOf(path) {
    return String(path).split(/[\\/]/).pop();
}

/** The field of the forms with a name, wherever it is. */
function findField(formData, name) {
    const wanted = String(name).toUpperCase();

    for( const formFile of formData?.formFiles || [] ) {
        for( const form of formFile.forms ) {
            const fields = [...form.fields, ...form.rosters.flatMap(roster => roster.fields || roster.columns.flatMap(column => column.fields))];
            const field = fields.find(candidate => String(candidate.name).toUpperCase() === wanted);

            if( field )
                return field;
        }
    }

    return null;
}


if( !customElements.get('csentry-mfc-view') )
    customElements.define('csentry-mfc-view', CSEntryMFCView);

export default CSEntryMFCView;
