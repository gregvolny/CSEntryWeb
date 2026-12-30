#!/usr/bin/env node
// CSEntry Web in a real browser, from the start page to a saved case.
//
//     npm run test:browser            (or: node test/browser/smoke.mjs)
//
// It starts a server of its own on a free port, with copies of the sample applications (Simple
// CAPI without its data), and a headless Chrome or Edge with an empty profile; nothing of yours is
// touched. It then does what an operator does, with the keyboard and the mouse: installs the
// application, enters a case, follows the link of a question text into a dialog of the engine,
// modifies the case, answers a message with Enter, saves a case partially, deletes it, and loads
// the page again to see that everything was kept.
//
// With the Popstan Census sample (storage/applications/DeployPSC; its steps are left out when the
// folder is not there) it goes through programs that start each other, to a question whose logic
// takes a GPS reading. The browser is told which position to report and how accurate it is.
//
// With the application of test/fixtures/Capture it does what logic asks of the device: the operator
// ID, a language, a photo (a picture file), a signature (drawn with the mouse), a barcode (typed),
// a document, a position, and a button of the userbar.
//
// With the application of test/fixtures/Watch it sees what the page does when the engine fails, in a
// command of the operator and in an action of a page. (The engine has a function that makes it fail;
// the test has it run in the place of what was asked for.)
//
// The browser's program is found by itself; the CHROME environment variable names another one.
// When a step fails, a picture of the page is left in the temporary folder and its path is printed.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../server/app.js';
import { png } from '../helpers/pictures.mjs';
import { findChrome, launchChrome, SHIFT, sleep } from './chrome.mjs';

const repositoryDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const webDirectory = path.join(repositoryDirectory, 'web');
const sampleDirectory = path.join(repositoryDirectory, 'storage', 'applications', 'SimpleCAPI');
const popstanDirectory = path.join(repositoryDirectory, 'storage', 'applications', 'DeployPSC');
const hasPopstan = fs.existsSync(path.join(popstanDirectory, 'Login', 'Login.pff'));
const captureDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Capture');
const watchDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Watch');

const DATA_FILE = /\.(csdb|csdbe|dat|csnot|sts|csidx|cslog)$/i;

// expressions that are evaluated in the page
const VIEW = `document.querySelector('csentry-mfc-view')`;
const ROOT = `${VIEW}.shadowRoot`;
const QUESTION_TEXT = `${ROOT}.querySelector('.cs-capi iframe')`;
const DIALOG_FRAME = `${ROOT}.querySelector('.cs-overlay iframe')`;
const WAITING = `${ROOT}.querySelector('.cs-overlay .cs-progress')`;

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

if( !fs.existsSync(path.join(webDirectory, 'CSPro.wasm')) ) {
    console.error('The engine has not been built: run "npm run build:wasm" first (see wasm/README.md).');
    process.exit(1);
}

if( !findChrome() ) {
    console.error('Chrome or Edge was not found. Set the CHROME environment variable to the browser\'s program.');
    process.exit(1);
}

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-browser-test-'));
const applicationsDirectory = path.join(temporaryDirectory, 'applications');

fs.cpSync(sampleDirectory, path.join(applicationsDirectory, 'SimpleCAPI'), { recursive: true, filter: source => !DATA_FILE.test(source) });

// (the data files of this one are what its programs look things up in)
if( hasPopstan )
    fs.cpSync(popstanDirectory, path.join(applicationsDirectory, 'DeployPSC'), { recursive: true });

// what a device gets of an application: the program and the file that starts it
for( const [directory, name] of [[captureDirectory, 'Capture'], [watchDirectory, 'Watch']] )
    fs.cpSync(directory, path.join(applicationsDirectory, name), { recursive: true, filter: source => !path.extname(source) || /\.(pen|pff)$/i.test(source) });

// files of "this computer", for the operator to choose
const pictureFile = path.join(temporaryDirectory, 'house.png');
const documentFile = path.join(temporaryDirectory, 'notes.txt');

fs.writeFileSync(pictureFile, png(640, 480));
fs.writeFileSync(documentFile, 'Three rooms.');

let server = null;
let page = null;
let failed = false;
let stepCount = 0;

// (a step that waits forever must not keep the browser open forever)
const watchdog = setTimeout(() => {
    console.error('\nThe test took too long and was stopped.');
    finish(1);
}, 5 * 60 * 1000);

async function finish(exitCode) {
    clearTimeout(watchdog);

    await page?.quit().catch(() => { });
    await new Promise(resolve => server ? server.close(resolve) : resolve());

    // the picture of a failure stays, with the folder
    if( exitCode === 0 ) {
        for( let attempt = 0; attempt < 40 && fs.existsSync(temporaryDirectory); ++attempt ) {
            try {
                fs.rmSync(temporaryDirectory, { recursive: true, force: true });
            }

            catch {
                // the browser's processes still have files of its profile open
                await sleep(250);
            }
        }

        if( fs.existsSync(temporaryDirectory) )
            console.error(`The temporary folder could not be removed: ${temporaryDirectory}`);
    }

    process.exit(exitCode);
}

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

const atField = (field, what = field) => settle(current => current.field === field && current.focused && current.dialogs === 0, what);

/** To the list of the cases of an application that is being opened: one that has no cases begins with the first one by itself, and nothing is entered in it. */
async function toList() {
    const { phase } = await settle(current => current.dialogs === 0 && ( current.phase === 'listing' || ( current.phase === 'entry' && current.focused ) ), 'the list of cases, or the first case');

    if( phase === 'entry' )
        await page.press('Escape');

    return settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
}

async function step(name, work) {
    if( failed )
        return;

    const start = Date.now();

    try {
        await work();
        ++stepCount;
        console.log(`✔ ${name} (${Date.now() - start} ms)`);
    }

    catch( error ) {
        failed = true;

        console.error(`✖ ${name}\n\n  ${String(error?.message || error).replaceAll('\n', '\n  ')}\n`);
        console.error(`  The page: ${JSON.stringify(await state().catch(() => null))}`);

        const picture = path.join(temporaryDirectory, 'failure.png');

        if( await page?.screenshot(picture).then(() => true, () => false) )
            console.error(`  A picture of the page: ${picture}`);
    }
}

/** The values of a row of the roster: the fields from the left. */
const rowValues = row => page.evaluate(`[...[...${ROOT}.querySelectorAll('.cs-roster tbody tr')][${row - 1}].querySelectorAll('input')].map(input => input.value.trim())`);

const clickButton = (text, scope) => page.clickElement(`[...${ROOT}.querySelectorAll('${scope} button')].find(button => button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled)`);

const clickMenu = async (menu, command) => {
    await page.clickElement(`[...${ROOT}.querySelectorAll('.mfc-menubar .menu-item')].find(item => item.querySelector('.menu-label').textContent === ${JSON.stringify(menu)})`);
    await page.clickElement(`${ROOT}.querySelector('.menu-item.open .menu-dropdown-item[data-action="${command}"]')`);
};

/** Waits for a dialog that the engine shows with a page of its own; returns its text. */
async function engineDialog(what) {
    await page.waitFor(`${DIALOG_FRAME} && !${ROOT}.querySelector('.cs-dialog.frame').classList.contains('waiting') && ${DIALOG_FRAME}.contentDocument.body.innerText.trim() !== ''`, { what });

    return page.evaluate(`${DIALOG_FRAME}.contentDocument.body.innerText.replace(/\\s+/g, ' ').trim()`);
}

/** Answers a message of the engine with Enter, once the keyboard is on its button. */
async function closeMessageWithEnter() {
    await page.waitFor(`${DIALOG_FRAME}.contentDocument.activeElement?.tagName === 'BUTTON'`, { timeout: 5000, what: 'the button of the message to have the keyboard' });
    await page.press('Enter');
}

/** The link of the question text asks whether the household is complete; the answer ends the case. */
async function endInterview() {
    await page.waitFor(`${QUESTION_TEXT}.contentDocument.querySelector('a')`, { what: 'the link in the question text' });
    await page.clickElement(`${QUESTION_TEXT}.contentDocument.querySelector('a')`, { frame: QUESTION_TEXT });

    const text = await engineDialog('the dialog that the logic of the application shows');

    assert.match(text, /Are you finished entering household members\?/);

    await page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button, a, li, td, div')].filter(element => element.innerText && element.innerText.trim() === 'End Interview').pop()`, { frame: DIALOG_FRAME });
    await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });
}

/** A button of the card of an application in the library, when it can be pressed. */
const cardButton = (application, caption) =>
    `[...${ROOT}.querySelectorAll('.cs-library .card')].flatMap(card => card.innerText.includes(${JSON.stringify(application)}) ? [...card.querySelectorAll('button')] : []).find(button => button.textContent.trim() === ${JSON.stringify(caption)} && !button.disabled)`;

/** Installs an application from the server (the buttons are disabled until it has been installed) and opens it. */
async function installAndOpen(folder, label) {
    await page.clickElement(cardButton(folder, 'Install'));
    await page.waitFor(cardButton(label, 'Open'), { timeout: 60000, what: 'the application to be installed' });
    await page.clickElement(cardButton(label, 'Open'));
}

/** The text of a window of the page itself (not a page of the engine). */
const windowText = () => page.evaluate(`${ROOT}.querySelector('.cs-overlay .cs-dialog').innerText.replace(/\\s+/g, ' ').trim()`);

/** Chooses a response with the mouse; presses Enter where the application waits for it. */
async function choose(label) {
    const before = ( await state() ).field;

    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses .row')].find(row => row.innerText.includes(${JSON.stringify(label)}))`);
    await sleep(300);

    const current = await state();

    if( current.phase === 'entry' && current.field === before && !current.busy && current.dialogs === 0 )
        await page.press('Enter');
}

/** Presses a button of a dialog that the engine shows with a page of its own. */
const pressInEngineDialog = caption =>
    page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button')].find(button => button.innerText.trim() === ${JSON.stringify(caption)})`, { frame: DIALOG_FRAME });

/** Popstan Census: from the menu to the question whose logic takes a GPS reading. */
async function toGpsQuestion() {
    await atField('M_INTERVIEWER_MENU[1]', 'the menu');
    await choose('Add new household');

    assert.match(await engineDialog('the question before a household is added'), /Are you sure that you want to add a household/);

    await pressInEngineDialog('Yes');
    await atField('HH_INTRODUCTION[1]', 'the questionnaire, started by the menu');
    await page.press('Enter');
    await atField('HH_GPS_READING[1]');
}

/** Popstan Census: leaves the questionnaire without saving; the menu starts again. */
async function leaveQuestionnaire() {
    await page.press('Escape');

    assert.match(await engineDialog('the question of the application before stopping'), /Do you want to save the data before quitting\?/);

    await pressInEngineDialog('No');
    await atField('M_INTERVIEWER_MENU[1]', 'the menu, started by the questionnaire that ended');
}

/** Tells the browser which position to report (the Lincoln Memorial), and how accurate it is, in meters. */
const reportPosition = accuracy => page.send('Emulation.setGeolocationOverride', { latitude: 38.889248, longitude: -77.050636, accuracy });

const lastReading = () => page.evaluate(`${VIEW}.gps.readLast()`);
/** Waits for the question text (a page that is loaded after the field is ready) to say something. */
const questionTextSays = (pattern, what) => page.waitFor(`${pattern}.test(${QUESTION_TEXT}?.contentDocument?.body?.innerText ?? '')`, { what });

try {
    server = await new Promise((resolve, reject) => {
        const listening = createApp({ webDirectory, applicationsDirectory, version: 'browser-test' }).listen(0, '127.0.0.1', () => resolve(listening));
        listening.once('error', reject);
    });

    page = await launchChrome({ profileDirectory: path.join(temporaryDirectory, 'profile') });
}

catch( error ) {
    console.error(error.message);
    await finish(1);
}

// (localhost: a page needs a secure address for its service worker)
const address = `http://localhost:${server.address().port}/`;

await step('the start page loads the engine and shows the library', async () => {
    await page.goto(address);
    await page.waitFor(`${VIEW} && ${VIEW}.phase === 'library' && !${VIEW}.isBusy`, { timeout: 90000, what: 'the library' });

    assert.equal(await page.evaluate(`!!navigator.serviceWorker.controller`), true, 'the service worker controls the page');
    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-library').innerText`), /CSPro engine \d+\.\d+/);
});

await step('installs an application from the server and opens it', async () => {
    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-library .card')].find(card => card.innerText.includes('SimpleCAPI')).querySelector('button')`);
    await page.waitFor(`[...${ROOT}.querySelectorAll('.cs-library .card button')].some(button => button.textContent.trim() === 'Open' && !button.disabled)`, { what: 'the application to be installed' });

    await clickButton('Open', '.cs-library');

    // (there are no cases: the first one begins by itself)
    const first = await atField('HOUSEHOLD_ID[1]', 'the first case');

    assert.deepEqual([first.phase, first.mode], ['entry', 'add']);
    assert.match(first.title, /Simple CAPI/);

    const listing = await toList();

    assert.deepEqual(listing.cases, []);
    assert.match(listing.title, /Simple CAPI/);
});

await step('enters a case with the keyboard: upper case, a full field goes on, responses, question text', async () => {
    await clickMenu('Mode', 'addCase');
    await atField('HOUSEHOLD_ID[1]');

    await page.type('21');
    await page.press('Enter');
    await atField('FIRST_NAME[1]');

    await page.type('ana');
    await page.press('Enter');
    await atField('LAST_NAME[1]');

    await page.type('diaz');
    await page.press('Tab');
    await atField('SEX[1]');

    // what was typed in lower case is in upper case
    assert.deepEqual(( await rowValues(1) ).slice(0, 2), ['ANA', 'DIAZ']);

    // the responses of the field, and its question with the name filled in by logic
    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-responses').innerText`), /Female/);
    await page.waitFor(`/ANA DIAZ/.test(${QUESTION_TEXT}.contentDocument.body.innerText)`, { what: 'the question text of the field' });

    // a field of one digit goes on when it is full
    await page.type('2');
    await atField('AGE[1]');

    await page.type('34');
    await page.press('Enter');
    await atField('RELATIONSHIP[1]');

    // a response that is chosen with the mouse is the answer, and goes on
    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses .row')].find(row => row.innerText.includes('Head'))`);
    await atField('LITERATE[1]');
    assert.equal(( await rowValues(1) )[4], '1', 'the code of the response in the field');

    await page.type('2');

    // (with or without Enter, as the application decides)
    await sleep(300);

    if( ( await state() ).field === 'LITERATE[1]' )
        await page.press('Enter');

    await atField('FIRST_NAME[2]', 'the second row of the roster');

    assert.deepEqual(( await rowValues(1) ).slice(0, 4), ['ANA', 'DIAZ', '2', '034']);
});

await step('a link of the question text runs logic, which asks in a dialog of the engine; the case is saved and the next one starts', async () => {
    await endInterview();

    // the application adds cases one after the other
    const next = await atField('HOUSEHOLD_ID[1]', 'the next case');

    assert.equal(next.mode, 'add');

    // nothing was entered, so stopping asks nothing
    await page.press('Escape');

    const listing = await settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #21 | Head: ANA DIAZ']);
});

await step('modifies the case: a click moves to a field, a message of the engine is answered with Enter', async () => {
    await page.clickElement(`${ROOT}.querySelector('.cs-case')`, { count: 2 });

    const opened = await atField('HOUSEHOLD_ID[1]', 'the case to open');

    assert.equal(opened.mode, 'modify');
    assert.equal(opened.value.trim(), '0021');

    // the age of the first row
    await page.clickElement(`[...[...${ROOT}.querySelectorAll('.cs-roster tbody tr')][0].querySelectorAll('input')][3]`);
    await atField('AGE[1]');
    await page.type('35');
    await page.press('Enter');
    await atField('RELATIONSHIP[1]');

    // F10 advances to the end: the engine stops in the empty row and says why
    await page.press('F10');

    assert.match(await engineDialog('the message of the engine'), /Out of range/);

    await closeMessageWithEnter();
    await atField('SEX[2]', 'the field that the message is about');

    // back to the first field of the row, whose question text has the link
    await page.press('Tab', SHIFT);
    await atField('LAST_NAME[2]');
    await page.press('ArrowUp');
    await atField('FIRST_NAME[2]');

    await endInterview();

    const listing = await settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #21 | Head: ANA DIAZ']);

    // the change is in the data
    await page.clickElement(`${ROOT}.querySelector('.cs-case')`, { count: 2 });
    await atField('HOUSEHOLD_ID[1]', 'the case to open again');

    assert.equal(( await rowValues(1) )[3], '035');

    await page.press('Escape');
    await settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');
});

await step('saves a case partially when the operator stops, and deletes it', async () => {
    await page.evaluate(`${VIEW}.runCommand('addCase')`);
    await atField('HOUSEHOLD_ID[1]');

    // typed without waiting for the engine
    await page.type('22');
    await page.press('Enter');
    await page.type('carl');
    await page.press('Enter');
    await atField('LAST_NAME[1]');

    assert.equal(( await rowValues(1) )[0], 'CARL');

    // Escape: the engine asks what to do with the case
    await page.press('Escape');
    await page.waitFor(`${ROOT}.querySelector('.cs-overlay tr.item')`, { what: 'the question about stopping' });

    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-overlay').innerText`), /Partial Save/);

    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-overlay tr.item')].find(row => row.innerText.includes('Partial Save'))`, { count: 2 });

    // the engine may say that the case was saved
    let listing = null;

    for( let attempt = 0; attempt < 100 && listing === null; ++attempt ) {
        const current = await state();

        if( current.phase === 'listing' && current.dialogs === 0 && !current.busy )
            listing = current;

        else if( current.dialogs > 0 && await page.evaluate(`!${ROOT}.querySelector('.cs-overlay tr.item')`) )
            await page.press('Enter');

        if( listing === null )
            await sleep(150);
    }

    assert.ok(listing, 'the list of cases is shown after the partial save');
    assert.equal(listing.cases.length, 2);
    assert.match(listing.cases[1], /^◐ ?0022/);

    // delete it
    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-case')].find(row => row.innerText.includes('0022'))`);
    await page.evaluate(`${VIEW}.runCommand('deleteCase')`);
    await page.waitFor(`${ROOT}.querySelector('.cs-overlay .cs-dialog')`, { what: 'the question before deleting' });
    await clickButton('Delete', '.cs-overlay');

    listing = await settle(current => current.dialogs === 0 && current.cases.length === 1, 'one case left');

    assert.deepEqual(listing.cases, ['Household #21 | Head: ANA DIAZ']);
});

await step('keeps the application and the data when the page is loaded again', async () => {
    await page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { what: 'the files to be saved in the browser' });
    await page.reload();
    await page.waitFor(`${VIEW} && ${VIEW}.phase === 'library' && !${VIEW}.isBusy`, { timeout: 90000, what: 'the library after loading the page again' });

    // the mouse is pressed on Open, the answer of the server arrives and the list is shown again,
    // the mouse is released: the button must still be the one that was pressed, or nothing happens
    const { x, y } = await page.locate(cardButton('Simple CAPI', 'Open'));

    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await page.evaluate(`${VIEW}.libraryView.refresh().then(() => true)`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });

    const listing = await settle(current => current.phase === 'listing', 'the list of cases');

    assert.deepEqual(listing.cases, ['Household #21 | Head: ANA DIAZ']);
});

if( hasPopstan ) {
    await step('starts programs from each other: a login, the menu that it starts, the questionnaire that the menu starts', async () => {
        await clickMenu('File', 'open');
        await settle(current => current.phase === 'library', 'the library');

        await installAndOpen('DeployPSC', 'Popstan Census');
        await atField('L_LOGIN[1]', 'the login');

        await choose('INTVW02');
        await atField('L_PIN_CODE_CONFIRMATION[1]', 'the PIN');
        await page.type('1234');
        await sleep(300);

        if( ( await state() ).field === 'L_PIN_CODE_CONFIRMATION[1]' )
            await page.press('Enter');

        await atField('L_ASSIGNMENT_SELECTION[1]', 'the assignments of the interviewer');
        await choose('Interview:');

        const menu = await atField('M_INTERVIEWER_MENU[1]', 'the menu, started by the login');

        assert.match(menu.title, /^menu /i);

        await toGpsQuestion();

        assert.match(( await state() ).title, /Household Questionnaire/);
    });

    await step('a GPS reading waits for a position that is accurate enough, shows how it is going, and can be given up', async () => {
        await page.send('Browser.grantPermissions', { origin: new URL(address).origin, permissions: ['geolocation'] });
        await reportPosition(80);

        // the logic wants a position that is accurate to 20 meters, and waits 2 minutes for it
        await choose('Yes');
        await page.waitFor(`${WAITING} && /Accuracy so far/.test(${WAITING}.innerText)`, { what: 'the window of the reading' });

        const text = await page.evaluate(`${WAITING}.innerText.replace(/\\s+/g, ' ')`);

        assert.match(text, /^Obtaining GPS Location /);
        assert.match(text, /Time remaining: (120|11\d) s/);
        assert.match(text, /Accuracy so far: 80 m \(wanted: 20 m\)/);
        assert.equal(await page.evaluate(`${ROOT}.activeElement?.textContent`), 'Cancel');

        await page.press('Escape');
        await atField('HH_GPS_READING[1]', 'the question again');

        // the logic was told that the operator gave up, and says so in its question
        await questionTextSays(/GPS reading cancelled by user/, 'the application to say that the reading was given up');
        assert.match(await lastReading(), /^38\.889248000;-77\.050636000;-1;-1;80\.000000000;\d{6}$/);
    });

    await step('a GPS reading ends when the position becomes accurate enough; the next one does not wait', async () => {
        await choose('Yes');
        await page.waitFor(`${WAITING} && /Accuracy so far: 80 m/.test(${WAITING}.innerText)`, { what: 'the window of the reading' });
        await reportPosition(12.5);

        await atField('HH_POPULATION_SECTION[1]', 'the question after the reading');

        assert.match(await lastReading(), /^38\.889248000;-77\.050636000;-1;-1;12\.500000000;\d{6}$/);
        assert.equal(await page.evaluate(`${VIEW}.gps.isOpen`), false, 'the logic closed the receiver');

        // another household: the browser knows an accurate position, and gives it at once
        await leaveQuestionnaire();
        await toGpsQuestion();
        await choose('Yes');
        await atField('HH_POPULATION_SECTION[1]', 'the question after the second reading');

        assert.equal(await page.evaluate(`!${WAITING}`), true);
    });

    await step('a GPS receiver does not open when positions are blocked for the site: the logic is told, and goes on', async () => {
        await leaveQuestionnaire();
        await page.send('Browser.setPermission', { origin: new URL(address).origin, permission: { name: 'geolocation' }, setting: 'denied' });
        await page.waitFor(`navigator.permissions.query({ name: 'geolocation' }).then(status => status.state === 'denied')`, { what: 'the browser to block positions' });

        await toGpsQuestion();
        await choose('Yes');
        await atField('HH_GPS_READING[1]', 'the question again');
        await questionTextSays(/Failed to start GPS/, 'the application to say that the receiver did not start');

        await choose('No');
        await atField('HH_POPULATION_SECTION[1]', 'the question after the one about the reading');
    });

    await step('a program that ends starts the one that its file names: the questionnaire the menu, the menu the login', async () => {
        await leaveQuestionnaire();
        await choose('Logout');
        await atField('L_LOGIN[1]', 'the login, started by the menu that ended');
    });
}

else
    console.log('– the steps with the Popstan Census sample were left out: storage/applications/DeployPSC is not there');

await step('asks who the operator is, and shows the question text in the language that the operator chooses', async () => {
    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');
    await installAndOpen('Capture', 'Capture');

    // the file that starts the application names no operator: the engine asks, in a page of its own
    assert.match(await engineDialog('the question about the operator'), /Operator ID/);

    // (the page of the dialog puts the keyboard in its field once it has laid itself out)
    await page.waitFor(`${ROOT}.activeElement === ${DIALOG_FRAME} && ${DIALOG_FRAME}.contentDocument.activeElement?.id === 'userInput'`, { what: 'the keyboard to be in the field of the dialog' });
    await page.type('TESTER');
    await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });
    await toList();

    await clickMenu('Mode', 'addCase');
    await atField('VISIT_ID[1]');
    await questionTextSays(/The number of the visit/, 'the question text in English');

    await clickMenu('Options', 'changeLanguage');

    assert.match(await engineDialog('the languages of the application'), /English.*Français/);

    await page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button, a, li, td, div')].filter(element => element.innerText && element.innerText.trim() === 'Français').pop()`, { frame: DIALOG_FRAME });
    await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });
    await atField('VISIT_ID[1]');
    await questionTextSays(/Le numéro de la visite/, 'the question text in French');
});

await step('takes a photo for logic from a picture of this computer, and runs the function of a userbar button', async () => {
    await page.type('7');
    await page.press('Enter');

    // the window for a photo: what the logic says, and a file to choose
    const input = `${ROOT}.querySelector('.cs-overlay input[type=file]')`;

    await page.waitFor(input, { what: 'the window of the photo' });

    assert.match(await windowText(), /^Photo Photograph the house/);

    await page.chooseFiles(input, [pictureFile]);
    await clickButton('OK', '.cs-overlay');

    const photo = await atField('PHOTO_RESULT[1]');

    assert.equal(photo.value.trim(), 'photo 640 x 480');
    await questionTextSays(/Une photographie de la maison/, 'the question text of the photo');

    // logic saved the picture with the application, as a JPEG
    assert.deepEqual(await page.evaluate(`[...${VIEW}.session.readFile('/CSPro/csentry/Capture/photo.jpg').subarray(0, 3)]`), [0xFF, 0xD8, 0xFF]);

    // the userbar that the logic made
    await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-userbar button')].find(button => button.textContent === 'Hello')`);

    assert.match(await engineDialog('the message of the function of the button'), /The userbar works/);

    await closeMessageWithEnter();
    await atField('PHOTO_RESULT[1]');
});

await step('takes a signature that is drawn with the mouse', async () => {
    await page.press('Enter');

    const canvas = `${ROOT}.querySelector('.cs-overlay canvas')`;

    await page.waitFor(canvas, { what: 'the window of the signature' });

    assert.match(await windowText(), /^Signature Sign here/);

    const box = await page.evaluate(`(() => {
        const canvas = ${canvas}, box = canvas.getBoundingClientRect();
        return { left: box.left, top: box.top, width: canvas.width, height: canvas.height };
    })()`);

    await page.drag([[box.left + 40, box.top + 150], [box.left + 120, box.top + 60], [box.left + 200, box.top + 150], [box.left + 300, box.top + 80]]);
    await clickButton('OK', '.cs-overlay');

    const signature = await atField('SIGNATURE_RESULT[1]');

    assert.equal(signature.value.trim(), `signature ${box.width} x ${box.height}`);

    // the lines are in the picture that logic saved
    const inked = await page.evaluate(`(async () => {
        const image = await createImageBitmap(new Blob([${VIEW}.session.readFile('/CSPro/csentry/Capture/signature.png')], { type: 'image/png' }));
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d');

        context.drawImage(image, 0, 0);

        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        let inked = 0;

        for( let index = 0; index < pixels.length; index += 4 )
            inked += ( pixels[index] < 128 ) ? 1 : 0;

        return inked;
    })()`);

    assert.ok(inked > 300, `${inked} dark points in the signature`);
});

await step('takes a barcode that is typed, a document of this computer and a position; ends the case', async () => {
    const origin = new URL(address).origin;

    // a barcode cannot be scanned here: the operator types it
    await page.press('Enter');
    await page.waitFor(`${ROOT}.querySelector('.cs-overlay input[type=text]')`, { what: 'the window of the barcode' });

    assert.match(await windowText(), /Scan the barcode of the house/);

    await page.type('0123456789012');
    await page.press('Enter');

    assert.equal(( await atField('BARCODE_RESULT[1]') ).value.trim(), '0123456789012');

    // a document: the page copies the file that the operator chooses to the files of the engine
    const input = `${ROOT}.querySelector('.cs-overlay input[type=file]')`;

    await page.press('Enter');
    await page.waitFor(input, { what: 'the window that chooses a document' });
    await page.chooseFiles(input, [documentFile]);
    await clickButton('OK', '.cs-overlay');

    const chosen = JSON.parse(( await atField('DOCUMENT_RESULT[1]') ).value);

    assert.equal(chosen.name, 'notes.txt');
    assert.equal(await page.evaluate(`new TextDecoder().decode(${VIEW}.session.readFile(${JSON.stringify(chosen.path)}))`), 'Three rooms.');

    // a position, for an action that takes one without the gps function of logic
    await page.send('Browser.grantPermissions', { origin, permissions: ['geolocation'] });
    await reportPosition(12.5);
    await page.press('Enter');

    assert.deepEqual(JSON.parse(( await atField('POSITION_RESULT[1]') ).value).coords, { latitude: 38.889248, longitude: -77.050636, accuracy: 12.5 });

    // the device, the language that was chosen and the operator who was named
    await page.press('Enter');

    assert.equal(( await atField('DEVICE_RESULT[1]') ).value.trim(), 'os 20; language FR; connected 1; operator TESTER');

    // the end of the case: it is saved, and the next one starts
    await page.press('Enter');
    await atField('VISIT_ID[1]', 'the next case');
    await page.press('Escape');

    const listing = await settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

    assert.deepEqual(listing.cases, ['007']);
});

await step('when the engine fails, the operator is told and a new engine starts, with everything that was saved', async () => {
    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');
    await installAndOpen('Watch', 'Watch');
    await toList();

    await clickMenu('Mode', 'addCase');
    await atField('WATCH_ID[1]');

    // the next command makes the engine fail: an error that nothing in it expects goes through it
    await page.evaluate(`(() => {
        const session = ${VIEW}.session;
        const command = session.command;

        session.command = () => command.call(session, 'failForTests', 'exception');
    })()`);

    await page.type('1');
    await page.press('Enter');
    await settle(current => current.phase === 'library', 'the library, with a new engine', 60000);

    // the page is back where applications are chosen, and says why
    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-library [role=alert]')?.innerText ?? ''`),
                 /^Watch ended with an error that the engine could not recover from \(The engine was made to fail by a test\.\)\. What was saved is kept; /);

    // it also says so in the console, and nothing else
    const said = page.problems.splice(0).sort();

    assert.equal(said.length, 2, `what the console has:\n${said.join('\n')}`);
    assert.match(said[0], /^\[error\] \[CSEntry Web\] the engine ended: /);
    assert.match(said[1], /^\[error\] \[engine\] The engine stopped because of an unexpected error: /);

    // the new engine has the applications and their data: the case that Capture saved is there
    await page.clickElement(cardButton('Capture', 'Open'));

    assert.match(await engineDialog('the question about the operator'), /Operator ID/);

    await page.waitFor(`${ROOT}.activeElement === ${DIALOG_FRAME} && ${DIALOG_FRAME}.contentDocument.activeElement?.id === 'userInput'`, { what: 'the keyboard to be in the field of the dialog' });
    await page.type('TESTER');
    await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });

    const listing = await settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

    assert.deepEqual(listing.cases, ['007']);
});

await step('the same happens when an action that a page calls makes the engine fail, while the operator is on a field', async () => {
    await clickMenu('File', 'open');
    await settle(current => current.phase === 'library', 'the library');
    await page.clickElement(cardButton('Watch', 'Open'));
    await toList();

    await clickMenu('Mode', 'addCase');
    await atField('WATCH_ID[1]');
    await questionTextSays(/Any number/, 'the question text');

    // what the script of a question text can do: load the Action Invoker and use it
    await page.evaluate(`new Promise((resolve, reject) => {
        const frame = ${QUESTION_TEXT}.contentWindow;
        const script = frame.document.createElement('script');

        script.src = '/action-invoker.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('the script of the Action Invoker did not load'));

        frame.document.head.append(script);
    })`);

    // (the script declares a class, which is not a property of the window: the call is made in the frame)
    const useActionInvoker = () => page.evaluate(`${QUESTION_TEXT}.contentWindow
        .eval('new CSProActionInvoker().Settings.getValueAsync({ key: "smoke", value: "none" })').then(
            value => 'the action gave ' + JSON.stringify(value),
            error => 'the action failed: ' + error.message)`);

    // the page has no access token: the engine asks the operator whether it may go on
    const allowed = useActionInvoker();

    await page.waitFor(`${ROOT}.querySelector('.cs-overlay .cs-dialog')`, { what: 'the question whether the page may use the engine' });

    assert.match(await windowText(), /Allow Access\?/);

    await clickButton('Yes', '.cs-overlay');

    assert.equal(await allowed, 'the action gave "none"');

    // the next action makes the engine fail: a fault in its code
    await page.evaluate(`(() => {
        const { engine } = ${VIEW}.session;

        engine.processWebMessageAsync = () => engine.failForTests('trap');
    })()`);

    assert.match(await useActionInvoker(), /^the action failed: /);

    await settle(current => current.phase === 'library', 'the library, with a new engine', 60000);

    assert.match(await page.evaluate(`${ROOT}.querySelector('.cs-library [role=alert]')?.innerText ?? ''`),
                 /^Watch ended with an error that the engine could not recover from\. What was saved is kept; /);

    const said = page.problems.splice(0).sort();

    assert.equal(said.length, 2, `what the console has:\n${said.join('\n')}`);
    assert.match(said[0], /^\[error\] \[CSEntry Web\] the engine ended: /);
    assert.match(said[1], /^\[error\] \[engine\] The engine stopped because of an unexpected error: /);
});

await step('nothing failed in the page along the way', async () => {
    assert.deepEqual(page.errors, [], 'exceptions in the page or in the pages of the engine');
    assert.deepEqual(page.problems, [], 'errors and warnings in the console');
    assert.deepEqual(page.failedRequests, [], 'requests that failed');
});

console.log(failed ? '\nFAILED' : `\nAll ${stepCount} steps passed.`);

await finish(failed ? 1 : 0);
