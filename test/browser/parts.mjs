// What the browser suites share that consist of parts (storage.mjs, updates.mjs and others): a temporary folder,
// servers of their own, headless browsers with empty profiles, an operator who uses the page, and running the
// parts. The parts have nothing to do with each other and run at the same time, some at once.
//
//     const suite = new Suite({ name: 'storage' });
//     const parts = {
//         async full(say) {
//             const server = await suite.serve();
//             const operator = await suite.operator('full');
//
//             await operator.open(server.url);
//             …
//         }
//     };
//
//     await suite.run(parts);               all of them, or those that the command line names
//
// The application of many parts is test/fixtures/Keep: a case is two fields, and it is saved when the second
// one is accepted. For every other one there is
//
//     const operator = await suite.enter('hidden', 'Props');         installed and opened, at the list of cases
//
//     await operator.menu('Mode', 'addCase');
//     await operator.fill('PROV', '90');
//
// A part that cannot be run in this browser throws suite.leftOut('why'), and the last line says so: it has
// not passed.
//
// The browser's program is found by itself; the CHROME environment variable names another one. AT_ONCE=2 has fewer
// parts run at the same time, on a computer that is slow or busy. When a part fails, a picture of its page is left
// in the temporary folder, and its path is printed.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../server/app.js';
import { listOfflineFiles } from '../../server/precache.js';
import { findChrome, launchChrome, sleep } from './chrome.mjs';

export { sleep };

export const repositoryDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const webDirectory = path.join(repositoryDirectory, 'web');
export const fixturesDirectory = path.join(repositoryDirectory, 'test', 'fixtures');

// expressions that are evaluated in the page
export const VIEW = `document.querySelector('csentry-mfc-view')`;
export const ROOT = `${VIEW}.shadowRoot`;
export const PWA = `import('/engine/pwa.js')`;

/** The iframe with the question text, and what it shows. */
export const QUESTION_TEXT = `${ROOT}.querySelector('.cs-capi iframe')`;

const STATE = `(() => {
    const view = ${VIEW}, root = view.shadowRoot;
    const current = root.querySelector('.cs-field.current');
    const text = element => ( element && !element.hidden ) ? element.innerText.replace(/\\s+/g, ' ').trim() : null;

    return {
        phase: view.phase,
        busy: view.isBusy,
        field: view.page ? view.page.fieldName : null,
        place: view.page ? view.page.fieldName + '[' + view.page.occurrence + ']' : null,
        focused: !!current && root.activeElement === current,
        dialogs: root.querySelectorAll('.cs-overlay').length,
        dialog: text([...root.querySelectorAll('.cs-overlay .cs-dialog')].pop()),
        cases: [...root.querySelectorAll('.cs-case')].map(row => row.innerText.replace(/\\s+/g, ' ').trim()),
        library: text(root.querySelector('.cs-library')),
        warning: text(root.querySelector('.cs-storage-warning')),
        status: text(root.querySelector('#statusInfo')),
        unsaved: !!view.session && view.session.hasUnsavedWrites
    };
})()`;

/** What the topmost window says, also when it is a page of the engine, and the inputs of a window of the page itself. */
const DIALOG = `(() => {
    const overlay = [...${ROOT}.querySelectorAll('.cs-overlay')].pop();

    if( !overlay )
        return null;

    const frame = overlay.querySelector('iframe');
    const text = element => element?.innerText.replace(/\\s+/g, ' ').trim() ?? '';

    return {
        title: text(overlay.querySelector('.title')),
        page: frame ? decodeURIComponent(new URL(frame.src).pathname.split('/').pop()) : null,
        text: frame ? text(frame.contentDocument?.body) : text(overlay.querySelector('.cs-dialog')),
        inputs: frame ? [] : [...overlay.querySelectorAll('input, textarea, select')].map(input => ({ type: input.type, value: input.value })),
        buttons: [...( frame?.contentDocument?.body ?? overlay ).querySelectorAll('button')].map(button => text(button))
    };
})()`;

/** The iframe of the window that a page of the engine is in. */
export const DIALOG_FRAME = `[...${ROOT}.querySelectorAll('.cs-overlay iframe')].pop()`;

// The page of a question text whose field was left before the page had asked for it: the engine has
// made the next one by then. (An operator types fast here.)
const LEFT_BEHIND = /^(404|\[browser\] Failed to load resource: the server responded with a status of 404 \(.*\)) http:\/\/[^/]+\/e\/[^/]+\/wlfs\/\d+\/.+\/\.CS\d+\.html$/;

/** The numbers of the cases that a page lists. */
export const numbersOf = state => state.cases.map(row => Number(/\d+/.exec(row)?.[0]));


// (the copies of data files that Operator.stored makes)
let copies = 0;

/** What an operator does with one page of CSEntry Web. */
export class Operator {
    constructor(page) {
        this.page = page;

        /** The questions of the browser whether to leave the page, and what the operator answers. */
        this.askedToStay = 0;
        this.leaves = true;

        page.socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);

            if( message.method === 'Page.javascriptDialogOpening' ) {
                ++this.askedToStay;
                page.send('Page.handleJavaScriptDialog', { accept: this.leaves }).catch(() => { });
            }
        });
    }

    evaluate(expression) {
        return this.page.evaluate(expression);
    }

    state() {
        return this.page.evaluate(STATE);
    }

    /** Waits until a condition on the state of the page holds; returns the state. */
    async waitFor(condition, what, timeout = 30000) {
        const start = Date.now();

        for(;;) {
            const current = await this.state().catch(() => null);

            if( current && condition(current) )
                return current;

            if( Date.now() - start > timeout )
                throw new Error(`Timed out waiting for ${what}. The page: ${JSON.stringify(current)}`);

            await sleep(60);
        }
    }

    /** The same, once the page does nothing. */
    settle(condition, what, timeout) {
        return this.waitFor(current => !current.busy && condition(current), what, timeout);
    }

    /** Opens an address, and waits for the start screen. */
    async open(address) {
        await this.page.goto(address);

        return this.library();
    }

    /** Waits for the start screen, once the server has said what it offers. */
    library(timeout = 60000) {
        return this.settle(current => current.phase === 'library' && !/Asking the server/.test(current.library), 'the start screen', timeout);
    }

    /**
     * Loads the page again. (A page that was opened has another window, without the mark.)
     * @param {object} [options] hard: with shift + reload, that is without the service worker
     */
    async loadAgain({ hard = false } = { }) {
        await this.isLoadedAgain(() => this.page.reload({ ignoreCache: hard }));
    }

    /** Does something that loads the page again, and waits until that has happened. */
    async isLoadedAgain(work, timeout = 30000) {
        await this.evaluate('window.loadedBefore = true');
        await work();
        await this.page.waitFor('!window.loadedBefore', { timeout, what: 'the page to be loaded again' });
    }

    press(selector, caption) {
        return this.page.clickElement(`[...${ROOT}.querySelectorAll('${selector} button')].find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled && !button.hidden)`);
    }

    /** A button of the card of an application (the name of its folder) on the start screen. */
    card(application, caption) {
        return `[...${ROOT}.querySelectorAll('.cs-library .card')].flatMap(card => ( card.querySelector('.detail')?.textContent.split(' · ')[0] === ${JSON.stringify(application)} ) ? [...card.querySelectorAll('button')] : []).find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled)`;
    }

    hasCard(application, caption) {
        return this.evaluate(`!!( ${this.card(application, caption)} )`);
    }

    /** What the operator can press on the start screen, of what does something with applications. */
    usable() {
        return this.evaluate(`[...${ROOT}.querySelectorAll('.cs-library .card button, .cs-library .actions button')]
            .filter(button => !button.disabled).map(button => button.textContent.trim())`);
    }

    async install(application = 'Keep') {
        await this.page.clickElement(this.card(application, 'Install'));
        await this.page.waitFor(this.card(application, 'Open'), { what: 'the application to be installed' });
    }

    /** From the start screen to the list of cases. */
    async start(application = 'Keep') {
        await this.page.clickElement(this.card(application, 'Open'));

        return this.toList();
    }

    /**
     * Waits for the list of cases of an application that is being opened. One that has no cases begins with the first one, or with the
     * question at which level: that is left again.
     */
    async toList() {
        const { phase, dialogs } = await this.waitFor(current => /^Add a case of /.test(current.dialog) ||
            ( !current.busy && current.dialogs === 0 && ( current.phase === 'listing' || ( current.phase === 'entry' && current.focused ) ) ),
            'the list of cases, or the first case');

        if( phase === 'entry' || dialogs > 0 )
            await this.page.press('Escape');

        return this.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
    }

    async menu(menu, command) {
        await this.page.clickElement(`[...${ROOT}.querySelectorAll('.mfc-menubar .menu-item')].find(item => item.querySelector('.menu-label').textContent === ${JSON.stringify(menu)})`);
        await this.page.clickElement(`${ROOT}.querySelector('.menu-item.open .menu-dropdown-item[data-action="${command}"]')`);
    }

    /** From the list of cases to the start screen. */
    async leave() {
        await this.menu('File', 'open');

        return this.library();
    }

    atField(field) {
        return this.settle(current => current.field === field && current.focused && current.dialogs === 0, field);
    }



    // --- entering, in any application

    /**
     * Waits until the operator is on a field, with the keyboard in it and no window over it.
     * @param {string} place "P_NAME[2]", or "P_NAME" for any occurrence
     */
    at(place) {
        return this.settle(current => ( current.place === place || current.field === place ) && current.focused && current.dialogs === 0, place);
    }

    /**
     * Types an answer in the place of what the field has, and goes on: with the Enter key, when the field does not go
     * on by itself. Returns when the page has gone on, or shows a window (which is for the part to answer).
     * @param {string} place where the operator has to be: see at
     * @param {string} text '' leaves what is there
     */
    async fill(place, text) {
        const { place: before } = await this.at(place);

        await this.evaluate(`${ROOT}.activeElement.select()`);
        await this.page.type(text);

        // (a field that is full goes on at once, before the browser takes the next key)
        const now = await this.state();

        if( !now.busy && now.dialogs === 0 && now.place === before )
            await this.page.press('Enter');

        return this.waitFor(current => current.dialogs > 0 || ( !current.busy && current.place !== before ), `what comes after ${before}`);
    }

    /** Fills several fields: [['PROV', '3'], ['HOUSE', '1']]. */
    async fillAll(answers) {
        for( const [place, text] of answers )
            await this.fill(place, text);
    }

    /** What the boxes of the form show, by their fields: { HOUSE: '001', 'P_NAME[2]': 'ANA' } (with an occurrence in a roster). */
    boxes() {
        return this.evaluate(`Object.fromEntries([...${VIEW}.formView.inputs].map(([key, { element }]) => [key.replace(/:0$/, '').replace(/:(\\d+)$/, '[$1]'), element.value.trim()]))`);
    }

    /** An expression for the box of a field: "HOUSE", or "P_NAME[2]" in a roster. */
    box(name) {
        const [, field, occurrence = '0'] = /^(\w+)(?:\[(\d+)\])?$/.exec(name);

        return `${VIEW}.formView.inputs.get('${field}:${occurrence}').element`;
    }

    /** Chooses in the topmost window, also in one of the engine: a button, or a line of a list, by its text. */
    async choose(caption) {
        const { page } = await this.window(`a window with "${caption}"`);
        const inWindow = page ? `${DIALOG_FRAME}.contentDocument` : `[...${ROOT}.querySelectorAll('.cs-overlay')].pop()`;

        await this.page.clickElement(`[...${inWindow}.querySelectorAll('button, input[type=button], tr, li, a, label')].find(element => ( element.innerText || element.value || '' ).trim() === ${JSON.stringify(caption)} && !element.disabled)`,
                                     page ? { frame: DIALOG_FRAME } : { });
    }

    /** The lines of the tree of the case: two blanks for each level, then "label: value". */
    tree() {
        return this.evaluate(`[...${ROOT}.querySelectorAll('.cs-tree .node')].map(line => {
            let depth = -1;

            for( let element = line.parentElement; !element.classList.contains('cs-tree'); element = element.parentElement )
                depth += ( element.localName === 'ul' ) ? 1 : 0;

            const value = line.querySelector('.value')?.textContent;

            return '  '.repeat(depth) + line.querySelector('.label').textContent + ( value ? ': ' + value : '' );
        })`);
    }

    /**
     * What is in a data file (.csdb), once the browser has stored it: the rows of its tables, by their names
     * (cases, and one for each record: person_rec …), with the texts without the blanks at their end.
     * @param {string} application the name of its folder; the file is "<name> Data.csdb"
     */
    async stored(application, file = `${application} Data.csdb`) {
        const { DatabaseSync } = await import('node:sqlite');
        const copy = path.join(os.tmpdir(), `csentryweb-stored-${process.pid}-${++copies}.csdb`);

        await this.page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { what: 'everything to be stored' });

        fs.writeFileSync(copy, Buffer.from(await this.evaluate(`(() => {
            let text = '';

            for( const byte of ${VIEW}.session.readFile(${JSON.stringify(`/CSPro/csentry/${application}/${file}`)}) )
                text += String.fromCharCode(byte);

            return btoa(text);
        })()`), 'base64'));

        try {
            const database = new DatabaseSync(copy);

            try {
                return Object.fromEntries(database.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%'`).all().map(({ name }) =>
                    [name, database.prepare(`select * from "${name}"`).all().map(row => Object.fromEntries(Object.entries(row).map(([column, value]) => [column, ( typeof value === 'string' ) ? value.trimEnd() : value])))]));
            }

            finally {
                database.close();
            }
        }

        finally {
            fs.rmSync(copy, { force: true });
        }
    }


    /**
     * Has the engine take its time, as on a slow device, for what the operator does next.
     * @param {function} work what the engine is asked for; or, with "answered", what makes it ask the operator, and the answer
     * @param {function} meanwhile what the operator does before the engine has done it
     */
    async whileEngineWorks(work, meanwhile, { answered = false } = { }) {
        await this.evaluate(`(() => {
            const [owner, name] = ${answered} ? [${VIEW}, '_request'] : [${VIEW}.session, 'command'];
            const wait = async () => { await new Promise(resolve => window.goOn = resolve); delete window.goOn; };

            // (this one hides the function of the class, until it is called)
            owner[name] = async (...parameters) => {
                delete owner[name];

                if( !${answered} )
                    await wait();

                const result = await owner[name](...parameters);

                if( ${answered} )
                    await wait();

                return result;
            };
        })()`);

        await work();
        await this.page.waitFor('!!window.goOn', { what: answered ? 'the engine to have its answer' : 'the engine to be asked for something' });
        await meanwhile();
        await this.evaluate('window.goOn()');
    }


    // --- the application Keep

    /** Begins a case of Keep with the keyboard: its number is in, and the text is asked for. */
    async beginCase(number) {
        await this.menu('Mode', 'addCase');
        await this.atField('KEEP_ID');
        await this.page.type(String(number));
        await this.page.press('Enter');
        await this.atField('KEEP_TEXT');
    }

    /** Enters a case of Keep with the keyboard, from the list of cases and back to it. */
    async enterCase(number, text) {
        await this.beginCase(number);
        await this.page.type(text);
        await this.page.press('Enter');

        // (the application goes on with the next case)
        await this.atField('KEEP_ID');
        await this.page.press('Escape');

        return this.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
    }

    /** Installs Keep, enters one case and goes back to the start screen. */
    async prepareKeep() {
        await this.install();
        await this.start();
        await this.enterCase(1, 'before');

        return this.leave();
    }

    /** The page's own windows (not those of the engine): waits for one, and returns what it says. */
    async dialog(what) {
        return ( await this.waitFor(current => current.dialogs > 0 && current.dialog, what) ).dialog;
    }

    /**
     * Any window, also one of the engine (a page in an iframe): waits until it says something.
     * @param {string} what what the operator waits for
     * @param {RegExp} [pattern] a part of its text
     * @returns {Promise<{ title, page, text, inputs, buttons }>} page: the name of the page of the engine, or null
     */
    async window(what, pattern = /./, timeout = 30000) {
        const start = Date.now();

        for(;;) {
            const found = await this.evaluate(DIALOG).catch(() => null);

            if( found && pattern.test(found.text) )
                return found;

            if( Date.now() - start > timeout )
                throw new Error(`Timed out waiting for ${what}. The window: ${JSON.stringify(found)}`);

            await sleep(60);
        }
    }

    /**
     * Waits for a window, and until it has the keyboard, as somebody does who looks before typing. (A page of the engine
     * gets the keyboard a moment after it is there. It puts it into its box; a message puts it on its button when it has
     * only one.)
     */
    async windowWithKeyboard(what, pattern) {
        const found = await this.window(what, pattern);

        await this.page.waitFor(`(() => {
            const overlay = [...${ROOT}.querySelectorAll('.cs-overlay')].pop();
            const frame = overlay.querySelector('iframe');
            const active = ${ROOT}.activeElement;

            if( !frame )
                return active !== overlay && overlay.contains(active);

            const page = frame.contentDocument;
            const wantsIt = page.querySelector('textarea:not([disabled]), input:not([disabled], [type=checkbox])') ||
                            ( frame.title === 'errmsg' && page.querySelectorAll('button').length === 1 );

            return !overlay.querySelector('.waiting') && active === frame && ( !wantsIt || page.activeElement !== page.body );
        })()`, { what: `the keyboard to be in ${what}` });

        return found;
    }

    /** Reads a message and closes it with the Enter key. */
    async read(what, pattern) {
        const found = await this.windowWithKeyboard(what, pattern);

        await this.page.press('Enter');

        return found.text;
    }

    /** Answers the question of what becomes of the case that is left: "Partial Save", "Discard Changes" or "Cancel". */
    async answerStop(answer) {
        await this.window('the question what becomes of the case', /Partial Save|Discard Changes/);
        await this.choose(answer);
        await this.press('.cs-overlay', 'OK');
    }

    /** Presses a button of a window of the engine, by its text. */
    pressInWindow(caption) {
        return this.page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button')].find(button => button.innerText.trim() === ${JSON.stringify(caption)} && !button.disabled)`,
                                      { frame: DIALOG_FRAME });
    }

    /** What the page has for the current field, and what is in the window next to it. */
    field() {
        return this.evaluate(`(() => {
            const view = ${VIEW}, root = view.shadowRoot;
            const field = view.page?.fields[view.page.currentFieldIndex];
            const responses = root.querySelector('.cs-responses');
            const current = root.querySelector('.cs-field.current');

            return {
                name: field?.name ?? null, occurrence: view.page?.occurrence ?? null, type: field?.captureTypeName ?? null,
                contents: field?.dataBuffer ?? null, number: field?.numericValue ?? null,
                shown: current ? ( current.value ?? current.innerText ) : null,
                responses: ( responses && !responses.hidden ) ? responses.innerText.replace(/\\s+/g, ' ').trim() : null,
                picker: responses?.querySelector('input')?.value ?? null
            };
        })()`);
    }

    /** Waits for the question text of a field of Keep to be shown. */
    questionText() {
        return this.page.waitFor(`/case is saved/.test(${QUESTION_TEXT}.contentDocument.body.innerText)`, { what: 'the question text' });
    }


    // --- the copy of CSEntry Web that the browser keeps (web/sw.js, web/engine/pwa.js)

    /** What the page says about it. */
    kept() {
        return this.evaluate(`${PWA}.then(pwa => pwa.getState())`);
    }

    /** Waits until all files are kept. */
    keepsAll(timeout = 120000) {
        return this.page.waitFor(`${PWA}.then(pwa => pwa.getState().complete)`, { timeout, what: 'the files of CSEntry Web to be kept' });
    }

    /** The service workers and the caches of the site. */
    workers() {
        return this.evaluate(`(async () => {
            const registration = await navigator.serviceWorker.getRegistration();

            return {
                active: registration?.active?.state ?? null, waiting: registration?.waiting?.state ?? null, installing: registration?.installing?.state ?? null,
                controlled: !!navigator.serviceWorker.controller, caches: ( await caches.keys() ).sort()
            };
        })()`);
    }

    /** Looks for a new version: true or false, or the sentence that says why that did not work. */
    lookForUpdate() {
        return this.evaluate(`${PWA}.then(pwa => pwa.checkForUpdate()).catch(error => error.message)`);
    }

    /** The notices on the start screen. */
    notices() {
        return this.evaluate(`[...( ${ROOT}?.querySelectorAll('.cs-library .pwa-notice') ?? [] )].map(notice => notice.innerText.replace(/\\s+/g, ' ').trim())`);
    }

    /** The line at the bottom of the start screen. */
    offlineLine() {
        return this.evaluate(`${ROOT}.querySelector('footer.pwa-status')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
    }


    // --- the browser's storage

    /**
     * From now on the browser stores what it is given only after releaseStorage: something else has its storage. (A
     * storage that is slow does the same for some seconds.)
     */
    holdStorage() {
        return this.evaluate(`new Promise(resolve => {
            const request = indexedDB.open('/CSPro');

            request.onsuccess = () => {
                const files = request.result.transaction('FILE_DATA', 'readwrite').objectStore('FILE_DATA');
                let isHeld = true;

                const hold = () => files.count().onsuccess = () => isHeld ? hold() : request.result.close();

                window.releaseStorage = () => { isHeld = false; };
                hold();
                resolve();
            };
        })`);
    }

    releaseStorage() {
        return this.evaluate('window.releaseStorage()');
    }


    // --- what went wrong

    /** What the console and the browser reported since the last time. */
    reported() {
        return [...this.page.problems.splice(0), ...this.page.failedRequests.splice(0)];
    }

    /** Nothing went wrong in the page beside what a part expects (patterns of lines of the console). */
    assertNothingElse(...expected) {
        assert.deepEqual(this.reported().filter(line => ![...expected, LEFT_BEHIND].some(pattern => pattern.test(line))), [], 'errors in the console, and requests that failed');
        assert.deepEqual(this.page.errors.splice(0), [], 'exceptions in the page');
    }
}


/** A browser suite that consists of parts. */
export class Suite {
    /**
     * @param {object} options
     * @param {string} options.name what the temporary folder is called
     * @param {number} [options.minutes] the suite is stopped after this time
     * @param {number} [options.atOnce] how many parts run at the same time (each has a browser of its own)
     */
    constructor({ name, minutes = 6, atOnce = Number(process.env.AT_ONCE) || 5 }) {
        if( !fs.existsSync(path.join(webDirectory, 'CSPro.wasm')) ) {
            console.error('The engine has not been built: run "npm run build:wasm" first (see wasm/README.md).');
            process.exit(1);
        }

        if( !findChrome() ) {
            console.error('Chrome or Edge was not found. Set the CHROME environment variable to the browser\'s program.');
            process.exit(1);
        }

        // (short names: on Windows, Chrome's cache fails when the path of a file gets longer than 260 characters)
        this.directory = fs.mkdtempSync(path.join(os.tmpdir(), `csentryweb-${name}-`));
        this.applicationsDirectory = path.join(this.directory, 'applications');
        this.atOnce = atOnce;
        this.browsers = new Set();
        this.servers = new Set();

        fs.mkdirSync(this.applicationsDirectory);

        // (a part that waits forever must not keep the browsers open forever)
        this.watchdog = setTimeout(() => {
            console.error('\nThe test took too long and was stopped.');
            this.finish(1);
        }, minutes * 60 * 1000);
    }

    /** Makes an application of the server: the program of Keep under a name, and other files. */
    addApplication(name, files = { }) {
        const directory = path.join(this.applicationsDirectory, name);
        const program = path.join(fixturesDirectory, 'Keep');

        fs.mkdirSync(directory, { recursive: true });
        fs.copyFileSync(path.join(program, 'Keep.pen'), path.join(directory, `${name}.pen`));
        fs.writeFileSync(path.join(directory, `${name}.pff`), fs.readFileSync(path.join(program, 'Keep.pff'), 'utf8').replaceAll('Keep', name));

        for( const [file, content] of Object.entries(files) ) {
            fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
            fs.writeFileSync(path.join(directory, file), content);
        }

        return directory;
    }

    /**
     * Another application of the server: the program and the PFF of a folder of test/fixtures, or of one of the
     * samples in storage/applications as it is, without the data that somebody can have there.
     * @param {string} name the folder
     * @param {object} [options] files: more files, by their paths; as: another name for the folder on the server
     */
    offer(name, { files = { }, as = name } = { }) {
        const target = path.join(this.applicationsDirectory, as);
        const fixture = path.join(fixturesDirectory, name);

        if( fs.existsSync(fixture) ) {
            fs.mkdirSync(target, { recursive: true });

            for( const file of fs.readdirSync(fixture).filter(file => /\.(pen|pff)$/i.test(file)) )
                fs.copyFileSync(path.join(fixture, file), path.join(target, file));
        }

        else {
            fs.cpSync(path.join(repositoryDirectory, 'storage', 'applications', name), target, {
                recursive: true, filter: source => !/\.(csdb|csdbe|dat|csnot|sts|csidx|cslog)$/i.test(source)
            });
        }

        for( const [file, content] of Object.entries(files) ) {
            fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
            fs.writeFileSync(path.join(target, file), content);
        }

        return target;
    }

    /** A copy of the web folder that a part can change: the files of the list, and the service worker. */
    async copyWeb(name) {
        const target = path.join(this.directory, `web-${name}`);
        const { files } = await listOfflineFiles(webDirectory);

        for( const file of [...files.map(({ url }) => ( url === '/' ) ? 'index.html' : decodeURIComponent(url.substring(1))), 'sw.js'] ) {
            fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
            fs.copyFileSync(path.join(webDirectory, file), path.join(target, file));
        }

        return target;
    }

    /**
     * Starts a server at localhost, which is a secure address for a browser.
     * @param {object} [options]
     * @param {string} [options.web] the web folder
     * @param {number} [options.port] that of a server that was stopped, to be the same site again
     * @param {function} [options.handle] (request, response): another server than CSEntry Web's own
     * @returns {Promise<object>} url, port, arrived (what was asked for: "GET /…"), stop(), and answerInstead:
     *          a function (request, response) of the part that says whether it answers a request itself
     */
    async serve({ web = webDirectory, port = 0, handle = null } = { }) {
        // (a changed web folder is offered to browsers at once: test/pwa.test.mjs sees how long that takes otherwise)
        handle ??= createApp({ webDirectory: web, applicationsDirectory: this.applicationsDirectory, version: 'test', restTime: 0 });

        const arrived = [];

        const server = http.createServer((request, response) => {
            arrived.push(`${request.method} ${request.url}`);

            if( !server.answerInstead?.(request, response) )
                handle(request, response);
        });

        for( let attempt = 0; ; ++attempt ) {
            try {
                await new Promise((resolve, reject) => {
                    server.once('error', reject);
                    server.listen(port, '127.0.0.1', resolve);
                });

                break;
            }

            catch( error ) {
                // (a port is given back a moment after the server before this one was stopped)
                if( attempt === 40 )
                    throw error;

                await sleep(200);
            }
        }

        this.servers.add(server);

        return Object.assign(server, {
            arrived,
            answerInstead: null,
            port: server.address().port,
            url: `http://localhost:${server.address().port}/`,

            stop: async () => {
                this.servers.delete(server);
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        });
    }

    /** Starts a browser for a part, with a profile of its own (or with the one that it had before). */
    async startBrowser(name, options = { }) {
        const page = await launchChrome({ profileDirectory: this.profileOf(name), ...options });

        page.partName = name;
        this.browsers.add(page);

        return page;
    }

    /** The same, with somebody who uses it. */
    async operator(name, options) {
        return new Operator(await this.startBrowser(name, options));
    }

    /**
     * What most parts begin with: an application is installed and opened, in a browser of its own.
     * @param {string} name the part
     * @param {string} application see offer
     * @param {object} [options] files: more files of the application (then the part needs a folder of its own on the
     *        server, with the name in as); what startBrowser takes
     * @returns {Promise<Operator>} at the list of cases; server is its server
     */
    async enter(name, application, { files = { }, as = application, ...options } = { }) {
        if( !fs.existsSync(path.join(this.applicationsDirectory, as)) )
            this.offer(application, { files, as });

        const operator = await this.operator(name, options);

        operator.server = await this.serve();

        await operator.open(operator.server.url);
        await operator.install(as);
        await operator.start(as);

        return operator;
    }

    profileOf(name) {
        return path.join(this.directory, `p-${name}`);
    }

    async quitBrowser(page) {
        this.browsers.delete(page);
        await page.quit().catch(() => { });
    }

    /** Has the files that a page downloads arrive in a folder of its own; returns the folder. */
    async downloads(page) {
        const directory = path.join(this.directory, `d-${page.partName}`);

        fs.mkdirSync(directory, { recursive: true });
        await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });

        return directory;
    }

    /** Waits until a file has been downloaded; returns its contents. */
    async downloaded(directory, name, timeout = 20000) {
        const file = path.join(directory, name);

        // (while it arrives, it has another name)
        for( const start = Date.now(); !fs.existsSync(file); await sleep(100) ) {
            if( Date.now() - start > timeout )
                throw new Error(`${name} was not downloaded. There is: ${fs.readdirSync(directory).join(', ') || 'nothing'}`);
        }

        return fs.readFileSync(file);
    }

    /** What a part throws that cannot be run in this browser. */
    leftOut(reason) {
        return Object.assign(new Error(reason), { isLeftOut: true });
    }

    /** Runs the parts that the command line names, or all of them, and ends the program. */
    async run(parts, wanted = process.argv.slice(2)) {
        const unknown = wanted.filter(name => !Object.hasOwn(parts, name));

        if( unknown.length > 0 ) {
            console.error(`There is no part ${unknown.join(', ')}. The parts: ${Object.keys(parts).join(', ')}`);
            await this.finish(1);
        }

        const waiting = Object.keys(parts).filter(name => wanted.length === 0 || wanted.includes(name));
        const count = waiting.length;
        const leftOut = [];
        let failedCount = 0;

        const runParts = async () => {
            for( let name; ( name = waiting.shift() ) !== undefined; ) {
                const start = Date.now();
                const remarks = [];

                try {
                    await parts[name](remark => remarks.push(remark));

                    console.log(`✔ ${name} (${Date.now() - start} ms)${remarks.map(remark => `\n  – ${remark}`).join('')}`);
                }

                catch( error ) {
                    if( error?.isLeftOut ) {
                        leftOut.push(name);
                        console.log(`– ${name} was left out: ${error.message}`);
                    }

                    else {
                        ++failedCount;
                        await this._tellFailure(name, error, Date.now() - start);
                    }
                }

                for( const page of [...this.browsers].filter(browser => browser.partName === name) )
                    await this.quitBrowser(page);
            }
        };

        await Promise.all(Array.from({ length: Math.min(this.atOnce, count) }, runParts));

        console.log(failedCount > 0 ? `\nFAILED: ${failedCount} of ${count}` :
                    leftOut.length > 0 ? `\n${count - leftOut.length} of ${count} parts passed; left out: ${leftOut.join(', ')}` :
                                         `\nAll ${count} parts passed.`);

        // (what was left out has not been seen to work)
        await this.finish(( failedCount > 0 || leftOut.length > 0 ) ? 1 : 0);
    }

    /** Says why a part failed, and leaves a picture of its page. */
    async _tellFailure(name, error, duration) {
        console.error(`✖ ${name} (${duration} ms)\n\n  ${String(error?.stack || error).replaceAll('\n', '\n  ')}\n`);

        for( const page of [...this.browsers].filter(browser => browser.partName === name) ) {
            const picture = path.join(this.directory, `failure-${name}.png`);

            console.error(`  The console of its first page: ${JSON.stringify(page.problems)}`);

            if( await Promise.race([page.screenshot(picture).then(() => true, () => false), sleep(5000)]) )
                console.error(`  A picture of its first page: ${picture}`);
        }
    }

    /** Closes everything and ends the program. */
    async finish(exitCode) {
        clearTimeout(this.watchdog);

        await Promise.all([...this.browsers].map(page => page.quit().catch(() => { })));
        await Promise.all([...this.servers].map(server => server.stop().catch(() => { })));

        // the pictures of failures stay, with the folder
        if( exitCode === 0 ) {
            for( let attempt = 0; attempt < 40 && fs.existsSync(this.directory); ++attempt ) {
                try {
                    fs.rmSync(this.directory, { recursive: true, force: true });
                }

                catch {
                    // the browsers' processes still have files of their profiles open
                    await sleep(250);
                }
            }

            if( fs.existsSync(this.directory) )
                console.error(`The temporary folder could not be removed: ${this.directory}`);
        }

        process.exit(exitCode);
    }
}
