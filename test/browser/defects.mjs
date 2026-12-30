#!/usr/bin/env node
// Defects in how CSEntry Web saves and fails, in a real browser with its storage, each with what
// must be true once it is corrected. Every test names its defect:
//
//   D1  An action that a page calls at once and that makes the engine write (CS.Settings.putValue)
//       ended the call with "unreachable", and the engine was of no use to the page afterwards.
//   D2  A call that started while another one was inside a write broke the other one.
//   D3  For a moment after a case was saved, the browser's storage held it together with the
//       journal that takes it back: a browser that ended in that moment lost the case. A setting
//       that a page saved stayed that way until something else was saved.
//   D4  When the engine ended its program inside an action of a page, nothing was shown.
//   D5  When the browser refused a save (its storage was full), the operator was not told, and an
//       application that could not be kept was listed as installed.
//
// A test whose name starts with "guard" passed before the corrections: it shows that the test can
// tell what was kept from what was not, and holds what a correction must not break.
//
//     node test/browser/defects.mjs            all of them
//     node test/browser/defects.mjs D3 D5      those of some defects
//
// As test/browser/smoke.mjs does, it starts a server of its own on a free port and a headless
// Chrome or Edge with empty profiles; nothing of yours is touched. The application is
// test/fixtures/Keep (test/engine-defects.test.mjs says more about the defects, and has D1, D2 and
// D4 without a browser).
//
// For D3 and D5 the browser ends the hard way, as when it crashes or the system ends it: the test
// ends the browser's main process by its identifier, without a word to the page, and starts a
// browser again on the same profile. It finds the process by the profile folder on its command
// line, so it can only be the browser that this test started. (The computer goes on running: what
// the browser had given to the system is written. A device that loses its power is another matter.)
//
// The browser's program is found by itself; the CHROME environment variable names another one.
// When a test fails, a picture of the page is left in the temporary folder and its path is printed.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../server/app.js';
import { findChrome, launchChrome, sleep } from './chrome.mjs';

const repositoryDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const webDirectory = path.join(repositoryDirectory, 'web');
const keepDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Keep');

/** The function of the user interface that the session calls when the browser refuses a save. */
const STORAGE_FAILED = 'storageFailed';

/** What a text has when it speaks of saving or of the browser's storage (its wording is not fixed). */
const SPEAKS_OF_SAVING = /\b(sav(e|ed|es|ing)|stor(e|ed|es|ing|age)|quota|space)\b/i;

/** How long after the save of a case the browser is ended, in milliseconds. */
const KILL_DELAYS = [0, 1, 2, 5, 10, 50, 100, 200, 400];

/** A file that takes more room than the test leaves in the browser's storage, and that room. */
const BIG = 2 * 1024 * 1024;
const ROOM = 500 * 1000;

// The JavaScript that logic runs has the module std of QuickJS, whose exit is the exit of the
// engine's program. RunJs is a function of the application.
const END_PROGRAM = `RunJs("import('std').then(std => std.exit(7)); 'asked'");`;

const DIRECTORY = '/CSPro/csentry/Keep';

// expressions that are evaluated in the page
const VIEW = `document.querySelector('csentry-mfc-view')`;
const ROOT = `${VIEW}.shadowRoot`;
const QUESTION_TEXT = `${ROOT}.querySelector('.cs-capi iframe')`;

const STATE = `(() => {
    const view = ${VIEW}, root = view.shadowRoot;
    const current = root.querySelector('.cs-field.current');

    return {
        phase: view.phase,
        busy: view.isBusy,
        field: view.page ? view.page.fieldName + '[' + view.page.occurrence + ']' : null,
        mode: view.page ? view.page.mode : null,
        value: current ? current.value : null,
        focused: !!current && root.activeElement === current,
        dialogs: root.querySelectorAll('.cs-overlay').length,
        cases: [...root.querySelectorAll('.cs-case')].map(row => row.innerText.replace(/\\s+/g, ' ').trim()),
        title: document.title
    };
})()`;

// what the operator has in front: the last dialog that was opened, of the page or of the engine
const TOP_DIALOG = `(() => {
    const overlay = [...${ROOT}.querySelectorAll('.cs-overlay')].pop();

    if( !overlay )
        return null;

    const text = element => ( element?.innerText ?? '' ).replace(/\\s+/g, ' ').trim();
    const frame = overlay.querySelector('iframe');

    if( !frame )
        return { engine: false, text: text(overlay), buttons: [...overlay.querySelectorAll('button')].filter(button => !button.disabled).map(button => button.textContent.trim()) };

    const body = frame.contentDocument?.body;

    return {
        engine: true,
        text: text(body),
        loaded: !overlay.querySelector('.cs-dialog.frame')?.classList.contains('waiting') && text(body) !== '',
        onButton: frame.contentDocument?.activeElement?.tagName === 'BUTTON',
        messageButton: !!frame.contentDocument?.querySelector('button#b1')
    };
})()`;

// every line of text that the page shows: its own, and those of the dialogs of the engine
const VISIBLE_TEXT = `(() => {
    const lines = [];
    const add = text => lines.push(...String(text ?? '').split('\\n').map(line => line.replace(/\\s+/g, ' ').trim()).filter(Boolean));

    add(document.body.innerText);
    add(${ROOT}.querySelector('.mfc-app')?.innerText);

    for( const frame of ${ROOT}.querySelectorAll('.cs-overlay iframe') )
        add(frame.contentDocument?.body?.innerText);

    return lines;
})()`;

if( !fs.existsSync(path.join(webDirectory, 'CSPro.wasm')) ) {
    console.error('The engine has not been built: run "npm run build:wasm" first (see wasm/README.md).');
    process.exit(1);
}

if( !findChrome() ) {
    console.error('Chrome or Edge was not found. Set the CHROME environment variable to the browser\'s program.');
    process.exit(1);
}

// the defects to test; all of them when none is named
const wanted = process.argv.slice(2).map(name => name.toUpperCase());
const wants = defect => wanted.length === 0 || wanted.includes(defect);

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-defects-test-'));
const applicationsDirectory = path.join(temporaryDirectory, 'applications');

// what a device gets of an application: the program and the file that starts it
fs.cpSync(keepDirectory, path.join(applicationsDirectory, 'Keep'), { recursive: true, filter: source => !path.extname(source) || /\.(pen|pff)$/i.test(source) });

// the same program under another name, with a file that the browser's storage will have no room for
fs.mkdirSync(path.join(applicationsDirectory, 'Bulky'));
fs.copyFileSync(path.join(keepDirectory, 'Keep.pen'), path.join(applicationsDirectory, 'Bulky', 'Bulky.pen'));
fs.writeFileSync(path.join(applicationsDirectory, 'Bulky', 'Bulky.pff'), fs.readFileSync(path.join(keepDirectory, 'Keep.pff'), 'utf8').replaceAll('Keep', 'Bulky'));
fs.writeFileSync(path.join(applicationsDirectory, 'Bulky', 'lookup.bin'), crypto.randomBytes(BIG));

let server = null;
let address = null;

// the browser that is running: its page, and the folder of its profile
let page = null;
let profileDirectory = null;

const profileDirectories = new Set();

let passedCount = 0;
let failedCount = 0;
let leftOutCount = 0;
let pictureCount = 0;

/** What a test throws when it has nothing to check any more. */
class LeftOut extends Error { }

// (a test that waits forever must not keep the browser open forever; the tests start some thirty
// browsers one after the other, which takes ten minutes on a computer that does other things too)
const watchdog = setTimeout(() => {
    console.error('\nThe tests took too long and were stopped.');
    finish(1);
}, 45 * 60 * 1000);

async function finish(exitCode) {
    clearTimeout(watchdog);

    await quitBrowser().catch(() => { });

    // nothing of the browsers of this test stays behind
    await endProcessesOf([...profileDirectories]).catch(() => { });

    await new Promise(resolve => server ? server.close(resolve) : resolve());

    // the picture of a failure stays, with the folder; the profiles do not
    for( const directory of ( exitCode === 0 ) ? [temporaryDirectory] : [...profileDirectories, applicationsDirectory] )
        await removeDirectory(directory);

    process.exit(exitCode);
}

async function removeDirectory(directory) {
    for( let attempt = 0; attempt < 40 && fs.existsSync(directory); ++attempt ) {
        try {
            fs.rmSync(directory, { recursive: true, force: true });
        }

        catch {
            // the browser's processes still have files of its profile open
            await sleep(250);
        }
    }

    if( fs.existsSync(directory) )
        console.error(`The temporary folder could not be removed: ${directory}`);
}

/** Fails when a promise takes too long. */
function within(promise, what, milliseconds) {
    let timer = null;

    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), milliseconds);
    });

    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}


// --------------------------------------------------------------------------------------------------
// the browser, and its end
// --------------------------------------------------------------------------------------------------

/**
 * The processes of the browsers that run on some profile folders: [{ pid, main }]. Only processes of
 * the browser's program whose command line names one of the folders. (The listing takes a second or
 * two on Windows.)
 */
function processesOf(directories) {
    const program = path.basename(findChrome());
    let lines = [];

    if( process.platform === 'win32' ) {
        const script = `Get-CimInstance Win32_Process -Filter "Name='${program.replaceAll('\'', '\'\'')}'" | ` +
                       'ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }';

        lines = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/);
    }

    else {
        lines = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
    }

    // (a folder, and not one whose name starts with the name of that one)
    const names = commandLine => directories.some(directory => commandLine.split(directory).slice(1).some(rest => !/^[\w.-]/.test(rest)));

    return lines.map(line => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
                .filter(([, , commandLine]) => names(commandLine))
                .map(([, pid, commandLine]) => ({ pid: Number(pid), main: !/\s--type=/.test(commandLine) }));
}

function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }

    catch {
        return false;
    }
}

/** Ends what still runs of the browsers of some profile folders. */
async function endProcessesOf(directories) {
    for( let attempt = 0; attempt < 10 && directories.length > 0; ++attempt ) {
        const processes = processesOf(directories);

        if( processes.length === 0 )
            return;

        for( const { pid } of processes ) {
            try {
                process.kill(pid, 'SIGKILL');
            }

            catch {
                // it has ended meanwhile
            }
        }

        await sleep(300);
    }
}

/**
 * Starts a browser on a profile folder (a new one, or the one of a browser that has ended), loads
 * the start page and waits for the library.
 */
async function startBrowser(name) {
    await quitBrowser();

    profileDirectory = path.join(temporaryDirectory, `profile-${name}`);
    profileDirectories.add(profileDirectory);

    const started = await launchChrome({ profileDirectory });

    // the browser's own boxes (alert, confirm, the question before a page is left) are accepted
    started.boxes = [];

    started.socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);

        if( message.method === 'Page.javascriptDialogOpening' ) {
            started.boxes.push(`${message.params.type}: ${message.params.message}`);
            started.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => { });
        }
    });

    page = started;

    await page.goto(address);
    await waitForLibrary();
}

/**
 * Waits until the page that has just been asked for shows the library.
 *
 * A page that says that the browser could not open its storage is loaded again, twice at most:
 * what is left of a browser that ended the hard way can hold the storage for a moment after its main
 * process has gone. (Seen once: "Internal error opening backing store for indexedDB.open.")
 */
async function waitForLibrary() {
    for( let attempt = 1; ; ++attempt ) {
        const phase = await page.waitFor(`( !window.__loadedBefore && ${VIEW} && !${VIEW}.isBusy && ( ${VIEW}.phase === 'library' || ${VIEW}.phase === 'failed' ) ) ? ${VIEW}.phase : null`, { timeout: 120000, what: 'the library' }).catch(async () => {
            const shows = await within(page.evaluate(`${VIEW} ? ${VIEW}.phase + ': ' + ( ${ROOT}.querySelector('.cs-library')?.innerText ?? '' ).replace(/\\s+/g, ' ').trim() : 'no page'`), 'the page', 5000).catch(error => error.message);

            throw new Error(`The page did not get to the library in two minutes. It shows: ${shows}. Its console: ${JSON.stringify(page.problems)}; its exceptions: ${JSON.stringify(page.errors)}; the requests that failed: ${JSON.stringify(page.failedRequests)}`);
        });

        if( phase === 'library' )
            return;

        const message = ( await page.evaluate(`${ROOT}.querySelector('.cs-library')?.innerText ?? ''`) ).replace(/\s+/g, ' ').trim();

        if( attempt === 3 || !/indexedDB/i.test(message) )
            throw new Error(`The page could not start: ${message}`);

        console.log(`  (the page could not start and is loaded again after two seconds: ${message})`);

        await sleep(2000);
        await page.evaluate('window.__loadedBefore = true');
        await page.reload();
    }
}

/** Loads the page again, as the button of the browser does, and waits for the library. */
async function reloadPage() {
    await page.evaluate('window.__loadedBefore = true');
    await page.reload();
    await waitForLibrary();
}

/** Closes the browser the ordinary way. */
async function quitBrowser() {
    const closing = page;

    page = null;

    if( closing )
        await closing.quit().catch(() => { });
}

/**
 * The processes of the browser, to end it later: the listing takes a moment, so it is made before
 * the moment that matters.
 */
function browserToKill() {
    const processes = processesOf([profileDirectory]);
    const main = processes.filter(candidate => candidate.main);

    assert.equal(main.length, 1, `the main process of the browser was not found among ${JSON.stringify(processes)}`);

    return { processes, main: main[0].pid };
}

/**
 * Ends the browser's main process at a time (of Date.now; at once when the time has passed), and
 * waits until nothing of the browser runs. Returns when the process was ended.
 */
async function killBrowser({ processes, main }, time = 0) {
    const ended = page;
    const wait = time - Date.now();

    if( wait > 0 )
        await sleep(wait);

    process.kill(main, 'SIGKILL');

    const killedAt = Date.now();

    page = null;

    try {
        ended.socket.close();
    }

    catch {
        // the browser closed it
    }

    // the other processes of a browser end when the main one has
    for( const start = Date.now(); processes.some(({ pid }) => isRunning(pid)) && Date.now() - start < 5000; )
        await sleep(50);

    if( processes.some(({ pid }) => isRunning(pid)) )
        await endProcessesOf([profileDirectory]);

    // (a process that has ended can hold its files for a moment longer)
    await sleep(1000);

    return killedAt;
}


// --------------------------------------------------------------------------------------------------
// the page
// --------------------------------------------------------------------------------------------------

const state = () => page.evaluate(STATE);

/** Waits until the page does nothing and a condition on its state holds; returns the state. */
async function settle(condition, what, timeout = 30000) {
    const start = Date.now();

    for(;;) {
        const current = await state().catch(() => null);

        if( current && !current.busy && condition(current) )
            return current;

        if( Date.now() - start > timeout )
            throw new Error(`Timed out waiting for ${what}. The page: ${JSON.stringify(current)}`);

        await sleep(60);
    }
}

const atField = (field, what = field, timeout = 30000) => settle(current => current.field === field && current.focused && current.dialogs === 0, what, timeout);

const clickMenu = async (menu, command) => {
    await page.clickElement(`[...${ROOT}.querySelectorAll('.mfc-menubar .menu-item')].find(item => item.querySelector('.menu-label').textContent === ${JSON.stringify(menu)})`);
    await page.clickElement(`${ROOT}.querySelector('.menu-item.open .menu-dropdown-item[data-action="${command}"]')`);
};

/** A button of the card of an application (the name of its folder) in the library, when it can be pressed. */
const cardButton = (application, caption) =>
    `[...${ROOT}.querySelectorAll('.cs-library .card')].flatMap(card => ( card.querySelector('.detail')?.textContent.split(' · ')[0] === ${JSON.stringify(application)} ) ? [...card.querySelectorAll('button')] : []).find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled)`;

const hasCardButton = (application, caption) => page.evaluate(`!!( ${cardButton(application, caption)} )`);

/** Waits for the question text (a page that is loaded after the field is ready) to say something. */
const questionTextSays = (pattern, what) => page.waitFor(`${pattern}.test(${QUESTION_TEXT}?.contentDocument?.body?.innerText ?? '')`, { what });

const visibleText = () => page.evaluate(VISIBLE_TEXT);
const topDialog = () => page.evaluate(TOP_DIALOG);

/** Whether the list of cases has the case of a number. */
const isListed = (cases, id) => cases.some(row => row.split(' ').includes(id));

/**
 * From the library to the list of cases of Keep, which is installed from the server when it is not there. (Without cases it begins with
 * the first one by itself, and nothing is entered in that.)
 */
async function openKeep() {
    if( !( await hasCardButton('Keep', 'Open') ) ) {
        await page.clickElement(cardButton('Keep', 'Install'));
        await page.waitFor(cardButton('Keep', 'Open'), { timeout: 60000, what: 'the application to be installed' });
    }

    await page.clickElement(cardButton('Keep', 'Open'));

    const { phase } = await settle(current => current.dialogs === 0 && ( current.phase === 'listing' || ( current.phase === 'entry' && current.focused ) ), 'the list of cases, or the first case');

    if( phase === 'entry' )
        await page.press('Escape');

    return settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
}

/** From the list of cases to the first field of a new case. */
async function startCase() {
    await clickMenu('Mode', 'addCase');
    await atField('KEEP_ID[1]');
    await questionTextSays(/Any number/, 'the question text of the first field');
}

/** A browser on a profile, with Keep open and a new case on its first field. */
async function startBrowserWithCase(name) {
    await startBrowser(name);
    await openKeep();
    await startCase();
}

// the message of the engine whose button does not have the keyboard, and since when
let messageWithoutKeyboard = null;

/**
 * Answers the dialog that the operator has in front: Yes when the engine asks whether a page may
 * use it, the button of any other window of the page, Enter for a message of the engine (given to
 * onMessage first). A message whose button has not had the keyboard for a second and a half is
 * closed with the mouse, as an operator would do (it is given to onMouse too). Returns whether
 * something was answered.
 */
async function answerTopDialog({ onMessage = null, onMouse = null } = {}) {
    const dialog = await topDialog().catch(() => null);

    if( !dialog )
        return false;

    const count = ( await state() ).dialogs;

    if( !dialog.engine ) {
        const caption = dialog.buttons.includes('Yes') ? 'Yes' : dialog.buttons.includes('OK') ? 'OK' : dialog.buttons[0];

        if( caption === undefined )
            return false;

        await page.clickElement(`[...[...${ROOT}.querySelectorAll('.cs-overlay')].pop().querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled)`);
    }

    // (the page of a message puts the keyboard on its button once it has laid itself out)
    else if( dialog.loaded && dialog.onButton ) {
        onMessage?.(dialog.text);
        await page.press('Enter');
    }

    else if( dialog.loaded && dialog.messageButton ) {
        if( messageWithoutKeyboard?.text !== dialog.text )
            messageWithoutKeyboard = { text: dialog.text, since: Date.now() };

        if( Date.now() - messageWithoutKeyboard.since < 1500 )
            return false;

        messageWithoutKeyboard = null;

        onMessage?.(dialog.text);
        onMouse?.(dialog.text);

        const frame = `[...${ROOT}.querySelectorAll('.cs-overlay iframe')].pop()`;

        await page.clickElement(`${frame}.contentDocument.querySelector('button#b1')`, { frame });
    }

    else
        return false;

    await page.waitFor(`${ROOT}.querySelectorAll('.cs-overlay').length < ${count}`, { timeout: 5000, what: 'the dialog to close' }).catch(() => { });

    return true;
}

/** Answers the dialogs that are open (see answerTopDialog). */
async function answerDialogs() {
    for( let count = 0; count < 5 && await answerTopDialog(); ++count );
}

/**
 * Runs code in the page of the question text, as a script of that page would, and gives what it
 * came to: { kind: 'value' or 'error', value, at }. The Action Invoker is loaded into the page
 * first. While the code waits, the dialogs that appear are answered (see answerTopDialog).
 */
async function inQuestionText(code, { timeout = 20000, onMessage = null } = {}) {
    await page.evaluate(`(() => {
        const frame = ${QUESTION_TEXT}.contentWindow;

        frame.__outcome = null;

        const settle = (kind, value) => { frame.__outcome = { kind, value: ( value === undefined ) ? null : value, at: Date.now() }; };
        const describe = error => String(error?.message || error);

        const run = () => {
            try {
                // (the script declares a class, which is not a property of the window: the code is run in the frame)
                const result = frame.eval(${JSON.stringify(code)});

                if( result && typeof result.then === 'function' )
                    result.then(value => settle('value', value), error => settle('error', describe(error)));

                else
                    settle('value', result);
            }

            catch( error ) {
                settle('error', describe(error));
            }
        };

        if( frame.eval('typeof CSProActionInvoker') === 'function' ) {
            setTimeout(run, 0);
            return true;
        }

        const script = frame.document.createElement('script');

        script.src = '/action-invoker.js';
        script.onerror = () => settle('error', 'the script of the Action Invoker did not load');
        script.onload = () => setTimeout(run, 0);

        frame.document.head.append(script);

        return true;
    })()`);

    for( const start = Date.now(); ; await sleep(60) ) {
        const outcome = await page.evaluate(`( ${VIEW}.phase !== 'entry' ) ? { kind: 'gone', value: ${VIEW}.phase } : ( ${QUESTION_TEXT}?.contentWindow?.__outcome ?? null )`).catch(() => null);

        if( outcome )
            return outcome;

        await answerTopDialog({ onMessage });

        if( Date.now() - start > timeout )
            return { kind: 'error', value: `no answer in ${timeout} ms` };
    }
}

const describeOutcome = outcome => ( outcome.kind === 'value' ) ? `it gave ${JSON.stringify(outcome.value)}` : ( outcome.kind === 'gone' ) ? `the page went to "${outcome.value}"` : `it failed: ${outcome.value}`;

const gave = (outcome, value) => outcome.kind === 'value' && outcome.value === value;

/** The page of the question text gets the Action Invoker as CS, and its access to the engine. */
async function givePageItsAccess() {
    const outcome = await inQuestionText('window.CS = new CSProActionInvoker(); CS.Path.getSpecialPathsAsync().then(paths => paths.application)');

    assert.ok(gave(outcome, DIRECTORY), `the first action of the page of the question text: ${describeOutcome(outcome)}`);
}

/**
 * Starts a call that gives a promise in the page of the question text (which has its access), and
 * resolves at the moment the promise does, with { kind, value, at }: at is the time of that moment.
 */
function whenQuestionTextEnds(code) {
    return page.evaluate(`new Promise(resolve => {
        const end = (kind, value) => resolve({ kind, value: ( value === undefined ) ? null : value, at: Date.now() });

        try {
            ${QUESTION_TEXT}.contentWindow.eval(${JSON.stringify(code)}).then(value => end('value', value), error => end('error', String(error?.message || error)));
        }

        catch( error ) {
            end('error', String(error?.message || error));
        }
    })`);
}

/** Reads a setting as a page reads it: a new case is started, and the page of its question text asks. */
async function readSetting(key) {
    await openKeep();
    await startCase();

    const outcome = await inQuestionText(`new CSProActionInvoker().Settings.getValueAsync({ key: ${JSON.stringify(key)}, value: "(nothing)" })`);

    return ( outcome.kind === 'value' ) ? outcome.value : `(reading failed: ${outcome.value})`;
}

/** What the session and the engine say of themselves. */
const engineState = () => page.evaluate(`(() => {
    const session = ${VIEW}.session;

    return {
        failure: session.failure ? String(session.failure.message || session.failure) : null,
        callsOpen: session.module.csproActivationCount(),
        unsaved: session.hasUnsavedWrites
    };
})()`);

/** The errors that the page wrote to its console since the last call. */
const consoleErrors = () => page.problems.splice(0).filter(problem => !problem.startsWith('[warning]'));

/** One test: its name with a mark, and why it failed. Returns whether it passed. */
async function test(name, work) {
    const start = Date.now();

    try {
        const remark = await work();

        ++passedCount;
        console.log(`✔ ${name}${remark ? ` [${remark}]` : ''} (${Date.now() - start} ms)`);

        return true;
    }

    catch( error ) {
        if( error instanceof LeftOut ) {
            ++leftOutCount;
            console.log(`– ${name}: left out (${error.message})`);

            return true;
        }

        ++failedCount;

        console.error(`✖ ${name}\n\n  ${String(error?.message || error).replaceAll('\n', '\n  ')}\n`);

        if( page ) {
            console.error(`  The page: ${JSON.stringify(await within(state(), 'the page', 5000).catch(() => null))}`);

            const picture = path.join(temporaryDirectory, `failure-${++pictureCount}.png`);

            if( await within(page.screenshot(picture), 'a picture', 10000).then(() => true, () => false) )
                console.error(`  A picture of the page: ${picture}`);
        }

        return false;
    }
}

/** Fails a test with everything that was found wrong. */
function failWith(problems) {
    if( problems.length > 0 )
        throw new Error(problems.map(problem => `- ${problem}`).join('\n'));
}

try {
    server = await new Promise((resolve, reject) => {
        const listening = createApp({ webDirectory, applicationsDirectory, version: 'browser-test' }).listen(0, '127.0.0.1', () => resolve(listening));
        listening.once('error', reject);
    });
}

catch( error ) {
    console.error(error.message);
    await finish(1);
}

// (localhost: a page needs a secure address for its service worker)
address = `http://localhost:${server.address().port}/`;

const origin = new URL(address).origin;


// --------------------------------------------------------------------------------------------------
// D1
// --------------------------------------------------------------------------------------------------

if( wants('D1') ) {
    await test('D1: CS.Settings.putValue, called at once by the page of a question text, gives its value; the engine works as before; the value is there when the page is loaded again', async () => {
        const problems = [];
        const expect = (holds, problem) => holds || problems.push(problem);

        await startBrowserWithCase('d1');
        await givePageItsAccess();

        consoleErrors();

        let outcome = await inQuestionText('CS.Settings.putValue({ key: "d1-browser", value: "kept" })');
        expect(gave(outcome, null), `CS.Settings.putValue: ${describeOutcome(outcome)}`);

        outcome = await inQuestionText('CS.Settings.getValue({ key: "d1-browser", value: "(nothing)" })');
        expect(gave(outcome, 'kept'), `reading the value back at once: ${describeOutcome(outcome)}`);

        // what the page and the engine do afterwards
        outcome = await inQuestionText('CS.Path.getSpecialPaths().application');
        expect(gave(outcome, DIRECTORY), `an action called at once, afterwards: ${describeOutcome(outcome)}`);

        outcome = await inQuestionText('CS.Path.getSpecialPathsAsync().then(paths => paths.application)');
        expect(gave(outcome, DIRECTORY), `an action with a promise, afterwards: ${describeOutcome(outcome)}`);

        const messages = [];

        outcome = await inQuestionText('CS.UI.alertAsync({ title: "D1", text: "A message of the page" })', { onMessage: text => messages.push(text) });
        expect(gave(outcome, null), `a message of the page, afterwards: ${describeOutcome(outcome)}`);
        expect(messages.length === 1 && /A message of the page/.test(messages[0]), `the message of the page was shown ${messages.length} times: ${JSON.stringify(messages)}`);

        // the logic of the second field asks a question when the number is 999: the engine asks the page
        // (a number that fills its field is accepted without the Enter key)
        await atField('KEEP_ID[1]', 'the first field to have the keyboard', 10000).catch(error => problems.push(error.message));
        await page.type('999');

        const asked = await page.waitFor(`( ${TOP_DIALOG} )?.loaded && /Does the engine still ask\\?/.test(( ${TOP_DIALOG} ).text)`, { timeout: 15000, what: 'the question of logic' }).catch(() => false);

        expect(asked, 'the engine did not ask the page for the question of logic');

        if( asked ) {
            const frame = `[...${ROOT}.querySelectorAll('.cs-overlay iframe')].pop()`;

            await page.clickElement(`[...${frame}.contentDocument.querySelectorAll('button, a, li, td, div')].filter(element => element.innerText && element.innerText.trim() === 'Yes').pop()`, { frame });
            await page.clickElement(`${frame}.contentDocument.querySelector('#okButton')`, { frame });
        }

        const second = await atField('KEEP_TEXT[1]').catch(error => ({ value: `(${error.message})` }));

        expect(second.value?.trim() === 'answer 1', `the second field has "${second.value?.trim()}", not the answer of the operator ("answer 1")`);

        const engine = await engineState();

        expect(engine.failure === null, `the session says that the engine failed: ${engine.failure}`);
        expect(engine.callsOpen === 0, `${engine.callsOpen} calls into the engine never ended`);
        expect(page.errors.length === 0, `exceptions in the pages: ${page.errors.join(' | ')}`);

        const said = consoleErrors();

        expect(said.length === 0, `errors in the console: ${said.join(' | ')}`);

        // the page is loaded again, some time after everything has been saved
        await page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { timeout: 15000, what: 'the files to be saved in the browser' }).catch(error => problems.push(error.message));
        await sleep(500);
        await reloadPage();

        const kept = await readSetting('d1-browser');

        expect(kept === 'kept', `after the page was loaded again, the setting is ${JSON.stringify(kept)}`);

        failWith(problems);
    });
}


// --------------------------------------------------------------------------------------------------
// D2
// --------------------------------------------------------------------------------------------------

if( wants('D2') ) {
    await test('D2: a message that a page starts while a command of the engine is in progress is shown and answered, the command ends, and the engine takes the next one', async () => {
        const problems = [];
        const expect = (holds, problem) => holds || problems.push(problem);

        await startBrowserWithCase('d2');

        // a case with something in it, on its second field
        await page.type('5');
        await page.press('Enter');
        await atField('KEEP_TEXT[1]');
        await questionTextSays(/Any text/, 'the question text of the second field');
        await givePageItsAccess();

        const shown = [];

        // a message of the page alone
        let outcome = await inQuestionText('CS.UI.alertAsync({ title: "D2", text: "A message of the page, alone" })', { onMessage: text => shown.push(text) });

        assert.ok(gave(outcome, null) && shown.length === 1, `a message of the page, alone: ${describeOutcome(outcome)}; shown: ${JSON.stringify(shown)}`);

        await atField('KEEP_TEXT[1]');

        consoleErrors();
        page.errors.length = 0;
        shown.length = 0;

        // A timer of the page starts the same action the first time it runs while a call into the
        // engine is in progress: the only moments at which a timer can run then are those at which
        // the engine waits for something.
        await page.evaluate(`${QUESTION_TEXT}.contentWindow.eval(${JSON.stringify(`
            window.__message = { state: 'not started' };

            window.__startMessage = () => {
                window.__message = { state: 'waiting' };

                CS.UI.alertAsync({ title: 'D2', text: 'A message of the page, during a command' }).then(
                    () => { window.__message = { state: 'answered' }; },
                    error => { window.__message = { state: 'failed', error: String(error && error.message) }; });
            };

            window.__timer = setInterval(() => {
                if( parent.document.querySelector('csentry-mfc-view').session.module.csproActivationCount() === 0 )
                    return;

                clearInterval(window.__timer);
                window.__duringTheCommand = true;
                window.__startMessage();
            }, 0);

            true`)})`);

        // the command: the case is saved partially (the engine writes, and says that it did)
        await page.evaluate(`( ${VIEW}.runCommand('partialSave'), true )`);

        const message = () => page.evaluate(`({ ...${QUESTION_TEXT}.contentWindow.__message, duringTheCommand: !!${QUESTION_TEXT}.contentWindow.__duringTheCommand })`);

        // the messages whose button did not have the keyboard
        const withMouse = [];

        let last = null;

        for( const start = Date.now(); Date.now() - start < 25000; await sleep(100) ) {
            const current = await state();

            last = await message();

            if( await answerTopDialog({ onMessage: text => shown.push(text), onMouse: text => withMouse.push(text) }) )
                continue;

            if( current.busy || current.dialogs > 0 )
                continue;

            // the command has ended without the timer finding the engine in the middle of it: the message is started now
            if( last.state === 'not started' ) {
                await page.evaluate(`${QUESTION_TEXT}.contentWindow.eval('clearInterval(window.__timer); window.__startMessage(); true')`);
                continue;
            }

            if( last.state !== 'waiting' )
                break;
        }

        last = await message();

        const after = await state();
        const engine = await engineState();

        expect(last?.state === 'answered', `the message of the page ${last?.duringTheCommand ? '(started during the command) ' : ''}is "${last?.state}"${last?.error ? `: ${last.error}` : ''}`);
        expect(shown.some(text => /A message of the page, during a command/.test(text)), `the message was not shown with its text; the dialogs that were answered: ${JSON.stringify(shown)}`);
        expect(after.dialogs === 0, `${after.dialogs} dialogs are still open; the last one: ${JSON.stringify(await topDialog())}`);
        expect(!after.busy, 'the command has not ended');
        expect(engine.callsOpen === 0, `${engine.callsOpen} calls into the engine never ended`);
        expect(engine.failure === null, `the session says that the engine failed: ${engine.failure}`);
        expect(page.errors.length === 0, `exceptions in the pages: ${page.errors.join(' | ').slice(0, 600)}`);

        const said = consoleErrors();

        expect(said.length === 0, `errors in the console: ${said.join(' | ').slice(0, 600)}`);

        // the engine takes the next command: the second field is accepted, which ends the case
        if( after.dialogs === 0 ) {
            await page.type('AFTER');
            await page.press('Enter');
        }

        const next = await atField('KEEP_ID[1]', 'the next case', 15000).catch(error => error);

        expect(!( next instanceof Error ), `the case could not be ended afterwards: ${next.message}`);

        // (not a failure of its own: what closes a message is not what this test is about)
        const clicked = ( withMouse.length > 0 ) ? '; the button of a message did not have the keyboard, and the test clicked it' : '';

        if( problems.length > 0 && clicked )
            problems.push(`besides${clicked}`);

        failWith(problems);

        return ( last.duringTheCommand ? 'the message started during the command' : 'the message started after the command: no moment of the command let the timer of the page run' ) + clicked;
    });
}


// --------------------------------------------------------------------------------------------------
// D3
// --------------------------------------------------------------------------------------------------

if( wants('D3') ) {
    // the number of the next case
    let nextId = 100;

    /**
     * Enters a case with the keyboard (the browser is on the list of cases) and ends the browser a
     * time after the command that saves the case has resolved. Returns the number of the case and
     * how long after that moment the browser was ended.
     */
    async function saveCaseAndKill(delay) {
        const id = String(++nextId);
        const text = `ZZ${id}KEPT`;

        await startCase();

        // (the number fills its field, which is accepted without the Enter key)
        await page.type(id);
        await atField('KEEP_TEXT[1]');
        await page.type(text);

        // The command that accepts the last field ends the case, and the next one begins: the engine has
        // written the case into its data file when the command resolves (the hook looks, after it has
        // taken the time).
        await page.evaluate(`(() => {
            const session = ${VIEW}.session;
            const command = session.command.bind(session);
            const { caseNumber } = ${VIEW}.page;

            window.__saved = new Promise(resolve => {
                session.command = (name, ...parameters) => {
                    const result = command(name, ...parameters);

                    if( name === 'setFieldValueAndAdvance' ) {
                        result.then(page => {
                            if( page !== null && page.caseNumber === caseNumber )
                                return;

                            const at = Date.now();
                            const file = session.readFile(${JSON.stringify(`${DIRECTORY}/Keep Data.csdb`)});
                            const needle = new TextEncoder().encode(${JSON.stringify(text)});
                            let written = false;

                            for( let index = file.indexOf(needle[0]); index >= 0 && !written; index = file.indexOf(needle[0], index + 1) )
                                written = needle.every((byte, offset) => file[index + offset] === byte);

                            resolve({ at, written });
                        }, () => { });
                    }

                    return result;
                };
            });

            return true;
        })()`);

        const browser = browserToKill();

        // Everything up to here is in the browser's storage, and no save of the session is on its way:
        // what the browser's storage has of the case, it has from the command that saves it.
        await page.evaluate(`${VIEW}.session.persist().then(() => true)`);

        const saved = page.evaluate('window.__saved');

        page.press('Enter').catch(() => { });

        const moment = await within(saved, 'the command that saves the case', 30000);
        const killedAt = await killBrowser(browser, moment.at + delay);

        assert.equal(moment.written, true, 'the engine had not written the case into its data file when the command resolved');

        return { id, after: killedAt - moment.at };
    }

    /** The cases that Keep lists, in a browser that is started again on the same profile. */
    async function casesAfterRestart() {
        await startBrowser('d3-cases');

        return ( await openKeep() ).cases;
    }

    // the browser of all the tests of D3: one profile, in which every browser ends the hard way
    let ready = await test('guard D3: a case that was saved with the keyboard is there when the browser is killed 3000 ms after the save', async () => {
        await startBrowser('d3-cases');
        await openKeep();

        const { id, after } = await saveCaseAndKill(3000);
        const cases = await casesAfterRestart();

        assert.ok(isListed(cases, id), `case ${id} is not listed after the browser was killed ${after} ms after its save: the list has ${JSON.stringify(cases)}`);

        return `killed ${after} ms after`;
    });

    for( const delay of ready ? KILL_DELAYS : [] ) {
        await test(`D3: a case that was saved with the keyboard is there when the browser is killed ${delay} ms after the save`, async () => {
            // (a test before this one may have left the browser anywhere)
            if( !page || ( await state() ).phase !== 'listing' )
                await casesAfterRestart();

            const { id, after } = await saveCaseAndKill(delay);
            const cases = await casesAfterRestart();

            assert.ok(isListed(cases, id), `case ${id} is not listed after the browser was killed ${after} ms after its save: the list has ${JSON.stringify(cases)}`);

            return `killed ${after} ms after`;
        });
    }

    if( !ready )
        console.log('– D3: the tests that kill the browser sooner were left out, as the guard failed');

    await test('guard D3: a setting that a page saved is there after the page is loaded again, once the session has saved the files', async () => {
        await startBrowserWithCase('d3-settings');
        await givePageItsAccess();

        const saved = await inQuestionText('CS.Settings.putValueAsync({ key: "d3-guard", value: "kept" })');

        assert.ok(gave(saved, null), `CS.Settings.putValueAsync: ${describeOutcome(saved)}`);

        // (the test asks the session to save now)
        await page.evaluate(`${VIEW}.session.persist().then(() => true)`);
        await reloadPage();

        assert.equal(await readSetting('d3-guard'), 'kept');
    });

    await test('D3: a setting that a page saved is there when the browser is killed at the moment the page has its answer', async () => {
        if( !page || ( await state() ).phase !== 'entry' )
            await startBrowserWithCase('d3-settings');

        await givePageItsAccess();

        const browser = browserToKill();
        const saved = await within(whenQuestionTextEnds('CS.Settings.putValueAsync({ key: "d3-kill", value: "kept" })'), 'the action that saves the setting', 20000);
        const killedAt = await killBrowser(browser);

        assert.equal(saved.kind, 'value', `CS.Settings.putValueAsync: ${describeOutcome(saved)}`);

        await startBrowser('d3-settings');

        const kept = await readSetting('d3-kill');

        assert.equal(kept, 'kept', `the setting is ${JSON.stringify(kept)} after the browser was killed ${killedAt - saved.at} ms after the page had its answer`);

        return `killed ${killedAt - saved.at} ms after`;
    });

    await test('D3: a setting that a page saved is there when the page is loaded again 100 ms later', async () => {
        if( !page || ( await state() ).phase !== 'entry' )
            await startBrowserWithCase('d3-settings');

        await givePageItsAccess();

        // An ordinary reload: the page is asked whether it can go, and the browser's question before
        // leaving is accepted. The page starts it itself, so that the time is the one that is meant; it
        // notes how long after its answer that was.
        const saved = await within(page.evaluate(`new Promise(resolve => {
            const end = (kind, value) => {
                const at = Date.now();

                if( kind === 'value' ) {
                    window.__loadedBefore = true;

                    setTimeout(() => {
                        sessionStorage.setItem('defects-test-reloaded-after', String(Date.now() - at));
                        location.reload();
                    }, 100);
                }

                resolve({ kind, value: ( value === undefined ) ? null : value, at });
            };

            ${QUESTION_TEXT}.contentWindow.eval(${JSON.stringify('CS.Settings.putValueAsync({ key: "d3-reload", value: "kept" })')}).then(value => end('value', value), error => end('error', String(error?.message || error)));
        })`), 'the action that saves the setting', 20000);

        assert.equal(saved.kind, 'value', `CS.Settings.putValueAsync: ${describeOutcome(saved)}`);

        await waitForLibrary();

        const reloadedAfter = await page.evaluate(`sessionStorage.getItem('defects-test-reloaded-after')`);

        await page.evaluate(`sessionStorage.removeItem('defects-test-reloaded-after')`);

        const kept = await readSetting('d3-reload');

        assert.equal(kept, 'kept', `the setting is ${JSON.stringify(kept)} after the page was loaded again ${reloadedAfter} ms after the page had its answer`);

        return `loaded again ${reloadedAfter} ms after`;
    });
}


// --------------------------------------------------------------------------------------------------
// D4
// --------------------------------------------------------------------------------------------------

if( wants('D4') ) {
    let first = true;

    for( const [way, action] of [['with a promise', 'evalAsync'], ['at once', 'eval']] ) {
        await test(`D4: when the engine ends its program in an action that a page calls ${way}, the operator is told and a new engine starts`, async () => {
            if( first )
                await startBrowser('d4');

            // (a new engine for each of the two)
            else {
                await reloadPage();
            }

            first = false;

            await openKeep();
            await startCase();
            await givePageItsAccess();

            // the function runs JavaScript in the engine, for the page
            let outcome = await inQuestionText(`CS.Logic.evalAsync({ logic: 'RunJs("6 * 7");' })`);

            assert.ok(gave(outcome, '42'), `logic that the page runs: ${describeOutcome(outcome)}`);

            consoleErrors();

            outcome = await inQuestionText(`CS.Logic.${action}({ logic: ${JSON.stringify(END_PROGRAM)} })`);

            if( outcome.kind === 'value' )
                throw new LeftOut('the JavaScript of logic cannot end the engine\'s program any more: this test needs another way to make the engine fail');

            // the page is back where applications are chosen, and says why
            const back = await settle(current => current.phase === 'library', 'the library, with a new engine', 20000).catch(() => null);

            if( !back ) {
                const engine = await engineState();

                throw new Error(`The page got "${outcome.value}", and nothing was shown: the page stays on the case, and for the session the engine has ${engine.failure === null ? 'not failed (session.failure is null)' : `failed (${engine.failure})`}.`);
            }

            const alert = await page.evaluate(`${ROOT}.querySelector('.cs-library [role=alert]')?.innerText ?? ''`);

            assert.match(alert, /^Keep ended with an error/);

            // the new engine works
            await openKeep();
            await startCase();
        });
    }
}


// --------------------------------------------------------------------------------------------------
// D5
// --------------------------------------------------------------------------------------------------

if( wants('D5') ) {
    // a write of the test's own to the browser's storage, of the size of the big file, in a database
    // of its own: gives "written", or the name of the error
    const WRITE_OF_THE_TEST = `new Promise(resolve => {
        const opening = indexedDB.open('csentryweb-defects-test');

        opening.onupgradeneeded = () => opening.result.createObjectStore('filler');
        opening.onerror = () => resolve('opening: ' + opening.error?.name);

        opening.onsuccess = () => {
            const database = opening.result;
            const bytes = new Uint8Array(${BIG});

            for( let offset = 0; offset < bytes.length; offset += 65536 )
                crypto.getRandomValues(bytes.subarray(offset, offset + 65536));

            const transaction = database.transaction('filler', 'readwrite');

            transaction.oncomplete = () => { database.close(); resolve('written'); };
            transaction.onabort = () => { database.close(); resolve(String(transaction.error?.name)); };
            transaction.objectStore('filler').put(bytes, 'filler ' + Date.now()).onerror = event => event.preventDefault();
        };
    })`;

    /**
     * Leaves the site only a little more room in the browser's storage than it uses now, and returns
     * when the browser refuses a write of the size of the big file.
     *
     * Chrome does not look at the room that is left on every write: for half a minute after it has
     * looked, it goes by what it found then. (Measured with Chrome 159: right after the room was
     * taken away, two writes of 2 MiB were saved; one that came 31 seconds later was refused.) So a
     * write of the test's own shows what the browser does, at once and, when that one was saved,
     * after that half minute.
     *
     * (Before that, all of CSEntry Web has to be kept for starting without a network. A download that
     * is still going on when the room is taken away fails, and what it had stored is given back: 19 MB.)
     */
    async function leaveLittleRoom() {
        await page.waitFor(`import('/engine/pwa.js').then(pwa => pwa.getState().complete)`, { timeout: 60000, what: 'the files of CSEntry Web to be kept' });

        const { usage } = await page.send('Storage.getUsageAndQuota', { origin });

        await page.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: Math.ceil(usage) + ROOM });

        for( let attempt = 0; attempt < 3; ++attempt ) {
            if( attempt > 0 )
                await sleep(31000);

            const outcome = await page.evaluate(WRITE_OF_THE_TEST);

            if( outcome === 'QuotaExceededError' )
                return;

            if( outcome !== 'written' )
                throw new Error(`A write of the test to the browser's storage failed: ${outcome}`);
        }

        throw new LeftOut('this browser did not refuse a write of 2 MiB although the site has no room for it (Storage.overrideQuotaForOrigin of DevTools)');
    }

    const giveRoomBack = () => page.send('Storage.overrideQuotaForOrigin', { origin });

    /** The lines that the page shows now, did not show before, and that speak of saving or of storage; also the browser's own boxes. */
    async function saidAboutSaving(before) {
        const lines = ( await visibleText() ).filter(line => !before.has(line));

        return [...new Set([...lines, ...page.boxes])].filter(line => SPEAKS_OF_SAVING.test(line));
    }

    await test('D5: an application whose installation the browser could not keep is not listed as installed, and the operator is told why; with room it is installed, and kept', async () => {
        const problems = [];
        const expect = (holds, problem) => holds || problems.push(problem);

        await startBrowser('d5-install');
        await leaveLittleRoom();

        // (what the page shows before: with the applications of the server)
        await page.waitFor(cardButton('Bulky', 'Install'), { what: 'the applications of the server' });

        const before = new Set(await visibleText());

        consoleErrors();

        await page.clickElement(cardButton('Bulky', 'Install'));
        await sleep(500);
        await page.waitFor(`!${ROOT}.querySelector('.cs-library [role=status]') && [...${ROOT}.querySelectorAll('.cs-library button')].some(button => !button.disabled)`, { timeout: 60000, what: 'the installation to end' });
        await sleep(500);

        const said = await saidAboutSaving(before);
        const shownNow = ( await visibleText() ).filter(line => !before.has(line));

        expect(!( await hasCardButton('Bulky', 'Open') ), `Bulky is listed as installed; its card: ${JSON.stringify(await page.evaluate(`[...${ROOT}.querySelectorAll('.cs-library .card')].map(card => card.innerText.replace(/\\s+/g, ' ').trim()).filter(text => text.includes('Bulky'))`))}`);
        expect(said.length > 0, `the operator is not told that the browser could not keep the files: nothing that the page shows speaks of saving or of storage. What it shows since: ${JSON.stringify(shownNow)}; the console: ${JSON.stringify(consoleErrors())}`);

        // with room, the installation works, and nothing speaks of a failure any more
        try {
            await giveRoomBack();
            await answerDialogs();

            const install = await hasCardButton('Bulky', 'Install') ? 'Install' : 'Install again';

            await page.clickElement(cardButton('Bulky', install));
            await page.waitFor(cardButton('Bulky', 'Open'), { timeout: 60000, what: 'the application to be installed' });
            await page.waitFor(`!${ROOT}.querySelector('.cs-library [role=status]')`, { timeout: 60000, what: 'the installation to end' });

            const still = ( await visibleText() ).filter(line => said.includes(line));

            expect(still.length === 0, `the page still says: ${JSON.stringify(still)}`);
            expect(!( await engineState() ).unsaved, 'the session still has files to save');

            // what the browser's storage has: the browser ends the hard way, and another one is started
            await killBrowser(browserToKill());
            await startBrowser('d5-install');

            expect(await hasCardButton('Bulky', 'Open'), 'Bulky is not installed any more after the browser was killed and started again');
            expect(await page.evaluate(`${VIEW}.session.exists('/CSPro/csentry/Bulky/lookup.bin') && ${VIEW}.session.FS.stat('/CSPro/csentry/Bulky/lookup.bin').size`) === BIG, 'the big file of Bulky is not in the files of the engine after the browser was killed and started again');
        }

        catch( error ) {
            problems.push(`once the site had room again: ${error.message}`);
        }

        failWith(problems);
    });

    await test('D5: a save that the browser refuses is told to the user interface and shown to the operator, the files stay to be saved, and they are saved when there is room', async () => {
        const problems = [];
        const expect = (holds, problem) => holds || problems.push(problem);

        await startBrowserWithCase('d5-save');

        // everything so far is saved; then the site gets little room, and a big file arrives in the
        // files of the engine (as a photo or a document that the operator chooses does)
        await page.evaluate(`${VIEW}.session.persist().then(() => true)`);
        await leaveLittleRoom();

        await page.evaluate(`(() => {
            const session = ${VIEW}.session;
            const bytes = new Uint8Array(${BIG});

            for( let offset = 0; offset < bytes.length; offset += 65536 )
                crypto.getRandomValues(bytes.subarray(offset, offset + 65536));

            session.writeFile(${JSON.stringify(`${DIRECTORY}/big.bin`)}, bytes);

            // what the session tells the user interface
            const ui = session.ui, tell = ui[${JSON.stringify(STORAGE_FAILED)}];

            window.__told = [];

            ui[${JSON.stringify(STORAGE_FAILED)}] = function(error) {
                window.__told.push(String(error?.name || error));

                return ( typeof tell === 'function' ) ? tell.call(this, error) : undefined;
            };

            return true;
        })()`);

        const before = new Set(await visibleText());

        consoleErrors();
        page.boxes.length = 0;

        // a command: the number of the case is accepted
        await page.type('7');
        await page.press('Enter');

        let said = [];

        for( const start = Date.now(); said.length === 0 && Date.now() - start < 12000; await sleep(200) )
            said = await saidAboutSaving(before);

        const told = await page.evaluate('window.__told');
        const shownNow = ( await visibleText() ).filter(line => !before.has(line));

        expect(told.length > 0, `the session did not tell the user interface (ui.${STORAGE_FAILED} was not called)`);
        expect(said.length > 0, `the operator is not told that the browser refused the save: nothing that the page shows speaks of saving or of storage. What it shows since: ${JSON.stringify(shownNow)}; the console: ${JSON.stringify(consoleErrors())}`);
        expect(( await engineState() ).unsaved === true, 'the session does not say that files are still to be saved (hasUnsavedWrites is false)');

        // with room, the next command saves everything, and nothing speaks of the failure any more
        try {
            await giveRoomBack();
            await answerDialogs();

            await atField('KEEP_TEXT[1]');
            await page.type('ROOM');
            await page.press('Enter');
            await atField('KEEP_ID[1]', 'the next case');

            const saved = await page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { timeout: 15000, what: 'the files to be saved in the browser' }).catch(() => false);

            expect(saved, 'the session still has files to save, 15 s after a command that ran with room in the storage');

            const still = ( await visibleText() ).filter(line => said.includes(line));

            expect(still.length === 0, `the page still says: ${JSON.stringify(still)}`);
            expect(( await state() ).dialogs === 0, 'a dialog is still open');

            // what the browser's storage has: the browser ends the hard way, and another one is started
            await killBrowser(browserToKill());
            await startBrowser('d5-save');

            expect(await page.evaluate(`${VIEW}.session.exists(${JSON.stringify(`${DIRECTORY}/big.bin`)}) && ${VIEW}.session.FS.stat(${JSON.stringify(`${DIRECTORY}/big.bin`)}).size`) === BIG, 'the big file is not in the files of the engine after the browser was killed and started again');

            const cases = ( await openKeep() ).cases;

            expect(isListed(cases, '007'), `the case is not listed after the browser was killed and started again: the list has ${JSON.stringify(cases)}`);
        }

        catch( error ) {
            problems.push(`once the site had room again: ${error.message}`);
        }

        failWith(problems);
    });
}

console.log(`\n${passedCount} passed, ${failedCount} failed${leftOutCount ? `, ${leftOutCount} left out` : ''}.`);

if( failedCount > 0 )
    console.log(`The pictures of the failures are in ${temporaryDirectory}`);

await finish(failedCount > 0 ? 1 : 0);
