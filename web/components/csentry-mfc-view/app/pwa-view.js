/**
 * What the operator sees of CSEntry Web as an installed application that works without a network
 * (web/engine/pwa.js does the work):
 *
 *   - on the start screen, a notice with a button when a new version of CSEntry Web waits, and an
 *     offer to look for one when the engine refused an application that a newer CSPro compiled;
 *   - at the bottom of the start screen, a line that says whether CSEntry Web starts without a
 *     network, and a button that installs it where the browser lets a page offer that;
 *   - for "About", the copy that is kept and the browser's storage.
 *
 * The start screen (library-view.js) shows the two parts; the view (index.js) tells this module
 * what happens.
 */

import { formatSize, h } from './dom.js';
import * as pwa from '../../../engine/pwa.js';

const WHY_NOT_KEPT = {
    'no-list': 'the server gave no list of the files to keep',
    'list-arrived': 'the server had no list of the files to keep before, and they are kept the next time that CSEntry Web is opened',
    'files-missing': 'the server lacks files of CSEntry Web',
    'changed': 'the server has a newer version, which is being looked for',
    'network': 'the download did not finish, and will be tried again',
    'deleted': 'the browser has deleted the files that it kept. They are kept again as soon as the server answers',
    'storage': 'the browser did not store the files (the device may be short of space). It is tried again the next time that CSEntry Web is opened'
};

function whyNotKept(problem) {
    const [, address] = /^not-as-listed (.*)$/.exec(problem ?? '') ?? [];

    return address ? `the server does not give the file ${address} as its list of the files says` : WHY_NOT_KEPT[problem];
}

// the version of an engine without what follows the number: "8.1.6 (32-bit)" is 8.1.6
const versionNumber = engine => String(engine.version).replace(/\s*\(.*$/, '');

export function getPwaStyles() {
    return `
        .cs-library .pwa-notice { display: flex; align-items: center; gap: 12px; padding: 10px 14px; margin: 10px 0; background: #eaf2fb; border: 1px solid #b5cde8; border-radius: 6px; }
        .cs-library .pwa-notice .what { flex: 1; min-width: 0; }
        .cs-library .pwa-notice .detail { font-size: 12px; color: #505050; margin-top: 2px; white-space: pre-wrap; }
        .cs-library footer.pwa-status { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 6px; }
        .cs-library footer.pwa-status button { font-size: 12px; padding: 2px 10px; }
    `;
}

export class PwaView {
    /**
     * @param {object} options
     * @param {function(): object} options.getSession the engine session
     * @param {function(): void} options.changed something that this module shows has changed
     * @param {function(): void} options.canShowPagesAgain pages of applications can be shown again (see canShowPages)
     */
    constructor(options) {
        this.options = options;

        // the engine refused an application that a newer CSPro compiled; and how looking for a new
        // version of CSEntry Web went after that
        this.newerApplication = false;
        this.checking = false;
        this.checked = null;

        // the operator asked for the new version; and why that did not work
        this.restarting = false;
        this.restartProblem = null;

        pwa.events.addEventListener('change', () => options.changed());
        pwa.events.addEventListener('workerback', () => options.canShowPagesAgain());
    }

    /** Whether the pages of an application (question texts) can be shown: not after the browser has deleted what gives them. */
    canShowPages() {
        return pwa.hasWorker();
    }

    /** The page runs: the files of CSEntry Web are kept from now on. */
    start() {
        pwa.start();
    }

    /**
     * CSEntry Web did not start, and the operator tries again. The version that the server has by now may start,
     * and is then used. When it has no other, and the program itself was at fault, the kept copy is given up:
     * the browser may have lost a part of it.
     * @param {object} options
     * @param {boolean} options.isOfProgram whether the files of CSEntry Web are at fault
     * @param {function(string): void} options.say tells the operator what is being done
     */
    async startAgain({ isOfProgram, say }) {
        say('Looking for a newer version of CSEntry Web…');

        try {
            if( await pwa.checkForUpdate({ onFound: () => say('A newer version of CSEntry Web is being downloaded…') }) )
                await pwa.applyUpdate();

            else if( isOfProgram ) {
                say('CSEntry Web is being loaded from the server again…');
                await pwa.forgetKeptCopy();
            }
        }

        catch( error ) {
            // (without a network it is tried with what there is)
            console.warn('[CSEntry Web]', error);
        }

        location.reload();
    }

    /** Whether the browser lets the page offer to install CSEntry Web. */
    get canInstall() {
        return pwa.canInstall();
    }

    /** The browser asks the operator whether to install CSEntry Web. */
    async install() {
        if( await pwa.install() )
            pwa.requestPersistentStorage();
    }

    /**
     * The operator opens or installs an application: from now on there is something to lose, so
     * the browser is asked not to clear what CSEntry Web keeps. (It is asked now and not when the
     * page loads, because a browser may want the operator to have done something.)
     */
    protectStorage() {
        pwa.requestPersistentStorage();
    }

    /** The operator opens an application. */
    applicationOpens() {
        this.applicationsChange();
        this.protectStorage();
    }

    /** An application is opened, installed or was removed: what the engine said about the last one is forgotten. */
    applicationsChange() {
        this.newerApplication = false;
        this.checked = null;
    }

    /** The engine refused an application that a newer CSPro compiled (see load-problems.js). */
    applicationNeedsNewerEngine() {
        this.newerApplication = true;
        this.checked = null;
    }

    /** The address of the engine's script for the engine that is started now. */
    engineUrl() {
        return pwa.addressOf(new URL('../../../CSPro.js', import.meta.url));
    }


    // --- the start screen

    /** What the notices show, as values that JSON can write (the start screen builds them again when this changes). */
    noticesShown() {
        const state = pwa.getState();

        return [state.status === 'update-waiting', this.restarting, this.restartProblem, this.newerApplication, this.checking, this.checked,
                this.options.getSession()?.info?.version ?? null];
    }

    buildNotices() {
        const state = pwa.getState();
        const waits = state.status === 'update-waiting';
        const elements = [];

        if( this.newerApplication ) {
            const engine = this.options.getSession()?.info;

            elements.push(h('div', { class: 'pwa-notice' },
                h('div', { class: 'what' },
                    `A newer CSPro compiled that application than the engine of this CSEntry Web${engine ? `, CSPro ${versionNumber(engine)},` : ''} can run.`,
                    this.checked ? h('div', { class: 'detail', role: 'status' }, this.checked) : null),
                waits ? null :
                    h('button', { type: 'button', disabled: this.checking, onclick: () => this._checkForUpdate() },
                      this.checking ? 'Looking for an update…' : 'Check for an update')));
        }

        if( waits ) {
            elements.push(h('div', { class: 'pwa-notice', role: 'status' },
                h('div', { class: 'what' },
                    'A new version of CSEntry Web is ready.',
                    h('div', { class: 'detail' }, this.restarting ? 'It is being started…' :
                        this.restartProblem || 'It is used from the next start on. The applications and the data stay as they are.')),
                h('button', { type: 'button', class: 'primary', disabled: this.restarting, onclick: () => this._restart() }, 'Restart to update')));
        }

        return elements;
    }

    /** What the line at the bottom shows, as values that JSON can write. */
    statusShown() {
        const state = pwa.getState();

        return [state.status, state.complete, state.keeping, state.problem, state.endsWithUpdate, state.nextIsComplete, pwa.canInstall()];
    }

    buildStatus() {
        const text = this._offlineText(pwa.getState());

        if( text === null && !pwa.canInstall() )
            return [];

        return [h('footer', { class: 'pwa-status' },
            text ? h('span', null, text) : null,
            pwa.canInstall() ? h('button', { type: 'button', onclick: () => this.install() }, 'Install CSEntry Web') : null)];
    }

    _offlineText(state) {
        if( state.status === 'unknown' )
            return null;

        // (some browsers keep nothing in a private window)
        if( state.status === 'not-supported' )
            return globalThis.isSecureContext ? 'CSEntry Web needs its server every time it starts here: the browser does not keep it in a window like this one (a private window, for example).' :
                                                'CSEntry Web needs its server every time it starts here: a browser keeps it only at an https address, or at localhost on its own computer.';

        if( state.status === 'not-installed' )
            return 'CSEntry Web needs its server to start: the browser could not install the part of it that keeps its files. It is tried again the next time that CSEntry Web is opened.';

        if( state.endsWithUpdate )
            return 'CSEntry Web needs its server the next time it starts: the new version has no list of the files to keep.';

        // (with this version, or with the one that waits: it is used from the next start on)
        if( state.complete || state.nextIsComplete )
            return 'CSEntry Web starts without a network on this device.';

        if( state.keeping )
            return 'Getting ready to start without a network: CSEntry Web is being downloaded…';

        // (the worker of before there were lists runs, or one that got none, and a new version waits)
        const why = ( state.status === 'update-waiting' && state.version === null ) ? 'the version that runs now keeps no files' : whyNotKept(state.problem);

        return `CSEntry Web needs its server to start${why ? `: ${why}` : ''}.`;
    }

    async _checkForUpdate() {
        const engine = this.options.getSession()?.info;

        this.checking = true;
        this.checked = null;
        this.options.changed();

        try {
            if( await pwa.checkForUpdate() ) {
                this.checked = 'A new version of CSEntry Web was found. Restart to update, and then open the application again.';
            }

            else {
                // (without a kept copy the page is whatever the server had when the page was loaded)
                this.checked = ( pwa.getState().version !== null ? 'CSEntry Web is up to date. ' : 'This page is as new as the server was when the page was loaded. ' ) +
                               `The engine on the server${engine ? `, CSPro ${versionNumber(engine)},` : ''} is older than the CSPro that compiled the application: ` +
                               'the server needs a newer CSEntry Web, or the application has to be compiled with an older CSPro.';
            }
        }

        catch( error ) {
            this.checked = `Looking for an update did not work. ${error.message}`;
        }

        this.checking = false;
        this.options.changed();
    }

    /** The new version takes over and the page is loaded again. Only the operator starts this. */
    async _restart() {
        this.restarting = true;
        this.restartProblem = null;
        this.options.changed();

        try {
            // what was saved a moment ago is on its way to the browser's storage: it arrives first
            await this.options.getSession()?.persist();
            await pwa.applyUpdate();
        }

        catch( error ) {
            this.restartProblem = `The update did not start. ${error.message}`;
        }

        this.restarting = false;
        this.options.changed();
    }


    // --- "About"

    /** What "About" says about the kept copy of CSEntry Web and the browser's storage. */
    async aboutText() {
        const lines = [];

        try {
            const state = pwa.getState();
            const why = state.nextIsComplete ? 'the new version is' : whyNotKept(state.problem);

            if( state.version !== null ) {
                lines.push(`Kept for starting without a network: version ${state.version}, ${state.files} files` +
                           ( state.complete ? '.' : `, not complete${why ? ` (${why})` : ''}.` ));
            }

            else {
                lines.push(`Kept for starting without a network: nothing${why ? ` (${why})` : ''}.`);
            }

            if( state.status === 'update-waiting' )
                lines.push(`A new version of CSEntry Web is ready: it is used after "Restart to update" on the start screen${state.endsWithUpdate ? ', and keeps nothing, because the server gave no list of the files' : ''}.`);

            if( pwa.isStandalone() )
                lines.push('CSEntry Web is installed: this is its own window.');

            const storage = await pwa.storageEstimate();

            if( storage.supported ) {
                lines.push(`The browser's storage for this site: ${storage.usage === null ? 'unknown size' : `${formatSize(storage.usage)} used`}. ` +
                           ( storage.persisted ? 'The browser has promised not to clear it.' : 'The browser may clear it when the device runs short of space.' ));
            }
        }

        catch {
            // (About is shown without what could not be found out)
        }

        return ( lines.length > 0 ) ? `\n\n${lines.join('\n')}` : '';
    }
}
