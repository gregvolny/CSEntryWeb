#!/usr/bin/env node
// What the commands of the menus do, and the windows that an operator meets, in a real browser.
//
//     npm run test:commands                         all of it
//     node test/browser/commands.mjs cases roster   some of it, by the names below
//
//   cases        The list of the cases: going from one to the other, finding, inserting, showing, modifying and
//                deleting. Each command does it with the case that is chosen, and with no other. And when cases end by
//                themselves, the operator is soon back in the list.
//   place        In the list, the operator is at the case that they come back from, or that was added or inserted, and has it in
//                sight; the keys lead on, by one case, by a page and to the ends. When the application is opened anew, none
//                is chosen.
//   opening      What is typed while a case is being opened is for its first fields, whether it is a new one or one of the list. The
//                key that has opened it is not.
//   roster       The occurrences of a roster are inserted, deleted and sorted, and the operator goes to a field by its
//                name, or with a click in the tree of the case. What is stored has them in this order.
//   full         A line is inserted before the first one, and all are sorted while the last one is empty: the others are still there.
//                When the roster has all its lines, nothing goes for a new one before the operator says so, nothing is lost when
//                somebody types on without looking, and behind the last line none is inserted.
//   notes        A note on a field and one on the case, the list of the notes, which leads to the field of a note and
//                deletes one: what is stored. A note on a person goes with the person into another line.
//   shown        The View and Options menus: the panel on the left, the tree of the case, its names, the responses of
//                a field. What was chosen is there again when the page has been loaded again. And installing CSEntry Web,
//                as long as the browser offers it.
//   contrast     With the contrast colors of the system what is chosen can still be seen: the case, the field in the tree, the
//                answer, the line of a list, and the entry of a menu.
//   offered      Which commands can be chosen at which moment, in the menus and in the toolbar; the others are gray.
//   closing      "Close Application" goes on with the program that the application names, "Open Application…" does not; both ask first
//                when a case is open. A program that is not there, and two that only start each other.
//   levels       A household with two women and their children: it is entered, left in the middle of the second woman and
//                gone on with there, and changed.
//   operated     An application that the operator controls. The operator ends its groups and its levels, with the menu and with the keys, and
//                goes back to a field that has its answer from the case before, and is not asked for again.
//   independent  A case can begin at the second level: it is added, inserted, modified, left and gone on with.
//   sync         "Synchronize": the operator signs in, what is new or was changed is sent, and nothing twice; what is new at the
//                server comes into the list.
//   failing      A server that takes no cases, cannot be reached, breaks off or does not answer: the operator is told,
//                does not have to wait, and everything is sent the next time.
//   signing      The operator signs in once, and again only when the server does not know them any more: not when it gives them another
//                token for one that is too old, nor when it is out of order or cannot be reached.
//   keys         What logic asks, in the pages of the engine: answered with the keyboard, and with Escape.
//   mouse        The same with the mouse.
//   plain        The same at a plain http address, where the page asks in windows of its own.
//   device       There, too, an application knows its operator, and each window for a picture, a signature, a barcode or a
//                document can be left or answered.
//   choices      Refusals that an application keeps back are offered when the operator asks for them, for this field only. And out
//                of a list of cases several are marked, at both addresses: logic gets these and no other.
//   password     What is asked before an application opens: the password of an encrypted data file, twice for a new one, and the
//                operator ID. Without an answer it does not open, and says so.
//   windows      The windows of the page have the keyboard and keep it: the arrow keys, Enter, Escape, Tab, and a click that
//                means nothing. Afterwards it is where it was.
//   progress     What is typed while the engine works is not for a window that comes, nor for the field after it. The operator
//                can stop what takes long.
//   recording    A recording comes to its end, is closed, is stopped by the browser, or cannot be played: the case goes on.
//   files        view() of logic shows what a browser can show, in a window with its name, and downloads the files of other programs,
//                whatever they are called.
//   pages        A page of the application can always be closed, and asks before it uses CSPro.
//   programs     Logic opens an address, and is told when the browser does not. One that is wrong, or another program, does no harm to
//                the case.
//   partial      A case that logic saves is there when the page has been loaded again, goes on at the same field, and is
//                brought to its end with the menu.
//   start        Start files that name a case, a new one or one that there is, or begin with a new one.
//   locks        Start files that lock what can be done with the cases, the list of them, or the way to other applications; and those
//                that leave all the room to the form.
//   complete     No command of the menus is forgotten: each one is run by one of the browser suites.
//
// It starts servers of its own on free ports and headless Chromes (or Edges) with empty profiles; nothing of
// yours is touched. What the parts have in common, and how they are run, is in parts.mjs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { MENUS } from '../../web/components/csentry-mfc-view/app/menus.js';
import { packBzip2, unpackBzip2 } from '../helpers/bzip2.mjs';
import { ALT, CTRL, SHIFT } from './chrome.mjs';
import { DIALOG_FRAME, fixturesDirectory, repositoryDirectory, ROOT, sleep, Suite, VIEW } from './parts.mjs';

const suite = new Suite({ name: 'commands', minutes: 20 });

/** The name under which the test's browser finds this computer, as if it were another one: a plain http address. */
const OTHER_NAME = 'lan.test';
const FLAGS_FOR_OTHER_NAME = [`--host-resolver-rules=MAP ${OTHER_NAME} 127.0.0.1 , MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1`];

// (there, the pages of applications cannot be shown, and the page says so: to the operator who wants to see one, and in its console)
const NO_PAGES = /CSEntry Web needs a secure address \(https, or localhost on this computer\) to show the pages of an application/;
const NO_WORKER = new RegExp(`^\\[warning\\] \\[CSEntry Web\\] Error: ${NO_PAGES.source}`);

// (all of them before the first part begins: see change)
for( const application of ['Capture', 'Choices', 'Keep', 'Kinds', 'Levels', 'LevelsIndependent', 'LevelsOperator', 'Numbers', 'Order', 'Props', 'SimpleCAPI'] )
    suite.offer(application);


// --------------------------------------------------------------------------------------------------
// what an operator does in several parts
// --------------------------------------------------------------------------------------------------

/** Waits for the list of cases. */
const listed = operator => operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

/** Waits until the operator can go on with the case, wherever that is. */
const rests = operator => operator.settle(current => current.phase === 'entry' && current.focused && current.dialogs === 0, 'the case to go on');

/** The case that is chosen in the list. */
const chosen = operator => operator.evaluate(`${ROOT}.querySelector('.cs-case.selected')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);

/** Chooses a case of the list with the mouse, by a part of what the list says; count 2 opens it. */
const chooseCase = (operator, text, options) =>
    operator.page.clickElement(`[...${ROOT}.querySelectorAll('.cs-case')].find(row => row.innerText.includes(${JSON.stringify(text)}))`, options);

/**
 * Waits for a window, and until it has the keyboard, as somebody does who looks before typing. (A page of the engine
 * gets the keyboard a moment after it is there. It puts it into its box; a message puts it on its button when it has
 * only one.)
 */
async function windowWithKeyboard(operator, what, pattern) {
    const found = await operator.window(what, pattern);

    await operator.page.waitFor(`(() => {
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

/** The commands that can be chosen in the menus now. */
const offered = operator =>
    operator.evaluate(`[...${ROOT}.querySelectorAll('.mfc-menubar [data-action]:not(.disabled, .hidden)')].map(entry => entry.dataset.action)`);

/** Presses a button of the toolbar. */
const pressTool = (operator, command) => operator.page.clickElement(`${ROOT}.querySelector('.mfc-toolbar [data-action=${command}]')`);

/** Answers the question of what becomes of the case that is left: "Partial Save", "Discard Changes" or "Cancel". */
async function answerStop(operator, answer) {
    await operator.window('the question what becomes of the case', /Partial Save|Discard Changes/);
    await operator.choose(answer);
    await operator.press('.cs-overlay', 'OK');
}

/** What the operator is asked who opens a case that is not complete. */
const WHERE_TO_GO_ON = /^Partial Save This is a partially saved case\. Do you want to go to the last position\? Yes No$/;

/** "Save Partial Case", and the window that says that it is done. */
async function savePartially(operator) {
    await operator.menu('File', 'partialSave');
    await windowWithKeyboard(operator, 'the answer that the case is saved', /The current case has been saved/);
    await operator.page.press('Enter');
    await rests(operator);
}

/** The cases of a data file that are not deleted, in the order that they have there. */
const casesOf = tables => tables.cases.filter(row => !row.deleted).sort((a, b) => a.file_order - b.file_order);

/** The cases of Keep in a data file, in their order: ['001 one', '003 three']. */
function textsOf(tables) {
    return casesOf(tables).map(({ id, key }) => {
        const level = tables['level-1'].find(row => row['case-id'] === id);

        return `${key} ${tables.keep_rec.find(row => row['level-1-id'] === level['level-1-id']).keep_text}`;
    });
}

/**
 * The cases of an application with two levels, in their order: { household: '1 ANA', persons: ['ANA 40'], women: ['1 ANA CARLO 10'] },
 * where the children of a woman follow her line and her name. A case that begins at the second level is one woman.
 */
function householdsOf(tables) {
    const rowsOf = (table, column, value) => ( tables[table] ?? [] ).filter(row => row[column] === value).sort((a, b) => a.occ - b.occ);

    const womenOf = (column, value) => rowsOf('level-2', column, value).map(({ 'level-2-id': node, w_line }) => {
        const names = rowsOf('woman_rec', 'level-2-id', node).map(row => row.w_name);
        const children = rowsOf('child_rec', 'level-2-id', node).flatMap(child => [child.c_name, child.c_age]);

        return [w_line, ...names, ...children].join(' ');
    });

    return casesOf(tables).map(({ id }) => {
        const [household] = rowsOf('level-1', 'case-id', id);

        if( household === undefined )
            return { women: womenOf('case-id', id) };

        const node = household['level-1-id'];

        return {
            household: [household.hh_id, ...rowsOf('house_rec', 'level-1-id', node).map(row => row.hh_head)].join(' '),
            persons: rowsOf('person_rec', 'level-1-id', node).map(person => `${person.p_name} ${person.p_age}`),
            women: womenOf('level-1-id', node)
        };
    });
}

/** What the operator answers about a person of Simple CAPI, in a line of the roster. */
const person = (line, first, last, sex, age, relationship) => [
    [`FIRST_NAME[${line}]`, first], [`LAST_NAME[${line}]`, last], [`SEX[${line}]`, sex], [`AGE[${line}]`, age],
    [`RELATIONSHIP[${line}]`, relationship], [`LITERATE[${line}]`, '2']
];

/** Goes to a line of the persons of Numbers, and has the menu insert another one before or after it. */
async function insertPerson(operator, line, command) {
    await operator.menu('Navigation', 'goTo');
    await windowWithKeyboard(operator, 'the window for a field', /^Go To/);
    await operator.page.type(`p_name(${line})`);
    await operator.page.press('Enter');
    await operator.at(`P_NAME[${line}]`);
    await operator.menu('Edit', command);
}

/** The names in the lines of the persons of Numbers, when the operator can go on. */
async function namesOfPersons(operator) {
    await rests(operator);

    return Object.entries(await operator.boxes()).filter(([box]) => box.startsWith('P_NAME[')).map(([, name]) => name);
}

/** The answers to the questions of Kinds before WHAT, whose number chooses what logic shows (test/fixtures/README.md). */
const BEFORE_WHAT = [
    ['D_NUM', '20200610'], ['D_ALPHA', '10062020'], ['D_SHORT', '100620'], ['D_BLANKS', '10062020'], ['D_MONTH', '062020'], ['S_AGE', '30'], ['S_TEMP', '20.5'],
    ['C_GOODS', 'AC'], ['T_AGREE', '1'], ['L_DROP', '1'], ['L_COMBO', '12'], ['T_UPPER', 'abc'], ['T_MEMO', 'memo']
];

/** Begins a case of Kinds, and goes on to WHAT. */
async function goToWhat(operator) {
    await operator.menu('Mode', 'addCase');
    await operator.fillAll([['KIND_ID', '1'], ...BEFORE_WHAT]);
    await operator.at('WHAT');
}

/** What RESULT has: what logic has made of the answer. Goes back to WHAT, for the next one. */
async function resultOf(operator) {
    await operator.at('RESULT');

    const { RESULT } = await operator.boxes();

    await operator.menu('Navigation', 'previousField');
    await operator.at('WHAT');

    return RESULT;
}

/**
 * Has logic show a window, which the operator answers.
 * @param {RegExp} pattern what the window says
 * @param {Array<string|function>} answer the keys to press ("Enter"), the texts to type ("=abc"), and what else is to be done
 * @returns {Promise<string>} what has come of it: see resultOf
 */
async function ask(operator, what, pattern, answer) {
    await operator.fill('WHAT', String(what));
    await windowWithKeyboard(operator, `the window of WHAT ${what}`, pattern);

    for( const step of answer )
        await ( typeof step === 'function' ? step() : step.startsWith('=') ? operator.page.type(step.substring(1)) : operator.page.press(step) );

    return resultOf(operator);
}

/**
 * Has the engine take its time, as on a slow device, for what the operator does next.
 * @param {function} work what the engine is asked for
 * @param {function} meanwhile what the operator does before the engine has done it
 */
async function whileEngineWorks(operator, work, meanwhile) {
    await operator.evaluate(`(() => {
        const { session } = ${VIEW};

        // (this one hides the function of the class, until it is called)
        session.command = async (...parameters) => {
            delete session.command;
            await new Promise(resolve => window.goOn = resolve);
            delete window.goOn;

            return session.command(...parameters);
        };
    })()`);

    await work();
    await operator.page.waitFor('!!window.goOn', { what: 'the engine to be asked for something' });
    await meanwhile();
    await operator.evaluate('window.goOn()');
}

/**
 * Installs another application than the one that is open, and is at the start screen then. (The page is opened anew: other parts add
 * applications meanwhile, and a button that moves while the list of the server is renewed is not clicked.)
 */
async function change(operator, application, address = operator.server.url) {
    await operator.leave();
    await operator.open(address);
    await operator.install(application);
}

/** An expression for a menu, by what stands on the menu bar, and the menus that are open. */
const menuOf = label => `[...${ROOT}.querySelectorAll('.menu-label')].find(label => label.textContent === '${label}')`;
const openMenus = operator => operator.evaluate(`[...${ROOT}.querySelectorAll('.menu-item.open .menu-label')].map(label => label.textContent)`);

/** Clicks on something in a page that is shown in a window. */
const clickInPage = (operator, selector) => operator.page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('${selector}')`, { frame: DIALOG_FRAME });

/** The small button at the corner of a window that shows a page. */
const CLOSE_BUTTON = `[...${ROOT}.querySelectorAll('.cs-overlay')].pop().querySelector('.title button, button.close')`;

/** What CSWeb answers to somebody who has signed in. */
const SIGNED_IN = {
    credentials: { access_token: 'A', expires_in: 3600, token_type: 'Bearer', scope: null, refresh_token: 'R' },
    user: { id: '7', roleName: 'Standard User' }
};

/** A sound: a quiet tone of some seconds. */
function soundOf(seconds) {
    const count = 8000 * seconds;
    const file = Buffer.alloc(44 + count, 128);

    file.write('RIFF', 0);
    file.writeUInt32LE(36 + count, 4);
    file.write('WAVEfmt ', 8);
    file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20);
    file.writeUInt16LE(1, 22);
    file.writeUInt32LE(8000, 24);
    file.writeUInt32LE(8000, 28);
    file.writeUInt16LE(1, 32);
    file.writeUInt16LE(8, 34);
    file.write('data', 36);
    file.writeUInt32LE(count, 40);

    for( let index = 0; index < count; ++index )
        file[44 + index] = 128 + Math.round(8 * Math.sin(index / 5));

    return file;
}

/** A document of one page with a line of text. */
function pdfOf(line) {
    const stream = `BT /F1 24 Tf 40 100 Td (${line}) Tj ET`;
    let text = '%PDF-1.4\n';

    const places = [
        '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ].map((object, index) => {
        const place = text.length;

        text += `${index + 1} 0 obj\n${object}\nendobj\n`;

        return `${String(place).padStart(10, '0')} 00000 n \n`;
    });

    return `${text}xref\n0 6\n0000000000 65535 f \n${places.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`;
}

/**
 * Opens Levels, whose synchronization is with a CSWeb at the server of the part. That CSWeb is pretended: it gives a token
 * to everybody whose password is "right", and takes the cases of whoever shows the last one that it gave.
 * @param {object} [options] gets: the application does not only send its cases, but gets those of the server as well
 * @returns {Promise<{ operator, csweb }>} csweb.given: the cases that it has got; csweb.has: those that it has to give;
 *          csweb.token: the token that it takes, or null when that is too old; csweb.refusal: the status with which it refuses to give
 *          another one for it, or null when it gives one; csweb.instead: a function of the part (path, response, json) that says
 *          whether it answers a request itself, or null
 */
async function enterWithCsweb(name, { gets = false } = { }) {
    const server = await suite.serve();
    const program = Buffer.from(unpackBzip2(new Uint8Array(fs.readFileSync(path.join(fixturesDirectory, 'Levels', 'Levels.pen')))));
    const csweb = { given: [], has: [], revision: 0, token: null, refusal: null, instead: null };
    let tokens = 0;

    // (the address in the program has a port of five digits that nobody has; the number behind the address says in which direction: 1 to
    // the server, 3 in both)
    const address = '99999/csweb/api';
    const place = program.indexOf(address);

    program.write(String(server.port).padStart(5, '0'), place, 'latin1');

    if( gets )
        program.writeInt32LE(3, place + address.length);

    suite.offer('Levels', { as: name, files: { 'Levels.pen': packBzip2(new Uint8Array(program)) } });

    server.answerInstead = (request, response) => {
        const { pathname } = new URL(request.url, 'http://localhost');

        if( !pathname.startsWith('/csweb/') )
            return false;

        const json = (status, value, headers = { }) => response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(value));
        const pieces = [];

        request.on('data', piece => pieces.push(piece));
        request.on('end', () => {
            const body = Buffer.concat(pieces);

            if( csweb.instead?.(pathname, response, json) )
                return;

            if( pathname.endsWith('/token') ) {
                const { password, refresh_token: old } = JSON.parse(body);
                const credentials = { ...SIGNED_IN.credentials, access_token: `token ${++tokens}` };

                if( password !== 'right' && old === undefined )
                    json(401, { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'invalid_credentials', code: 'invalid_credentials' });

                else if( password !== 'right' && csweb.refusal !== null )
                    json(csweb.refusal, { code: 'invalid_grant', message: 'There is no other token for this one' });

                else {
                    csweb.token = credentials.access_token;
                    json(200, ( password === 'right' ) ? { ...SIGNED_IN, credentials } : credentials);
                }
            }

            else if( request.headers.authorization !== `Bearer ${csweb.token}` )
                json(401, { code: 'unauthorized', message: 'The token is not valid' });

            else if( pathname.endsWith('/server') )
                json(200, { deviceId: 'pretended', apiVersion: 3 });

            else if( pathname.endsWith('/cases') && request.method === 'POST' ) {
                csweb.given.push(...JSON.parse(zlib.inflateSync(body)));
                json(200, { code: 200, description: 'Success' }, { 'x-csw-current-revision': String(++csweb.revision) });
            }

            else {
                const revision = String(csweb.has.length);

                json(200, csweb.has, {
                    'x-csw-current-revision': revision, 'x-csw-chunk-max-revision': revision, 'x-csw-case-range-count': `${revision}/${revision}`
                });
            }
        });

        return true;
    };

    const operator = await suite.operator(name);

    await operator.open(server.url);
    await operator.install(name);
    await operator.start(name);

    return { operator, csweb };
}

/** Types a name and a password into the window that asks for them. */
async function signIn({ page }, password) {
    await page.type('ana');
    await page.press('Tab');
    await page.type(password);
    await page.press('Enter');
}

/** "Synchronize", until it has ended: see synchronized. */
async function synchronize(operator) {
    await operator.menu('File', 'sync');

    return synchronized(operator);
}

/**
 * Waits for the end of a synchronization, with a right password where one is asked for.
 * @returns {Promise<{ asked, told, status }>} how often the operator had to sign in, what they were told in a window, or null, and the
 *          line at the bottom
 */
async function synchronized(operator) {
    let asked = 0, told = null;

    for(;;) {
        // (the progress window, with the title CSEntry, asks nothing)
        const { dialog, dialogs, status } = await operator.waitFor(current => !current.busy || ( current.dialogs > 0 && !/^CSEntry /.test(current.dialog) ),
                                                                   'the end of the synchronization');

        if( dialogs === 0 )
            return { asked, told, status };

        if( /^Sign in /.test(dialog) ) {
            ++asked;
            await signIn(operator, 'right');
            await operator.waitFor(current => !/^Sign in /.test(current.dialog), 'the window to be closed');
        }

        else {
            told = ( await windowWithKeyboard(operator, 'why it did not work', /OK$/) ).text;
            await operator.page.press('Enter');
            await operator.waitFor(current => current.dialog !== dialog, 'the window to be closed');
        }
    }
}

/** What comes of a synchronization when nothing is wrong, and the operator has signed in before: see synchronized. */
const DONE = { asked: 0, told: null, status: 'The synchronization is done.' };

/** Enters a household of Levels without persons and women, from the list of cases and back to it. */
async function enterHousehold(operator, number, head) {
    await operator.menu('Mode', 'addCase');
    await operator.fillAll([['HH_ID', String(number)], ['HH_HEAD', head], ['P_NAME[1]', '']]);
    await operator.choose('No');
    await operator.at('HH_ID');
    await operator.page.press('Escape');

    return listed(operator);
}

/**
 * Installs an application with several start files, which share the data file. Each one is on the start screen, under its name.
 * @param {string} name the part, and the folder on the server
 * @param {object} files the lines that a start file has beside those of the application, by its name: { Third: ['Key=003'] }. They stand at
 *        the end of [DataEntryInit]
 * @param {object} [options] application: Keep, when nothing else is said; host: the name of this computer, or OTHER_NAME
 * @returns {Promise<{ operator, open }>} an operator at the start screen; open(name) opens the application with one of them
 */
async function installStartFiles(name, files, { application = 'Keep', host = 'localhost' } = { }) {
    const lines = fs.readFileSync(path.join(fixturesDirectory, application, `${application}.pff`), 'utf8');

    suite.offer(application, {
        as: name,
        files: Object.fromEntries(Object.entries(files).map(([file, more]) =>
            [`${file}.pff`, lines.replace('AppType=Entry', `AppType=Entry\r\nDescription=${file}`).replace('[Files]', [...more, '', '[Files]'].join('\r\n'))]))
    });

    const server = await suite.serve();
    const operator = await suite.operator(name, ( host === OTHER_NAME ) ? { flags: FLAGS_FOR_OTHER_NAME } : { });

    await operator.open(server.url.replace('localhost', host));
    await operator.install(name);

    const card = file => `[...${ROOT}.querySelectorAll('.cs-library .card')].find(card => card.querySelector('.name').textContent === '${file}')`;

    return { operator, open: file => operator.page.clickElement(`${card(file)}.querySelector('.actions button')`) };
}

/** What the page says about the way in which the case is open: "Add" or "Modify". */
const modeOf = operator => operator.evaluate(`${ROOT}.querySelector('#statusMode').textContent`);


// --------------------------------------------------------------------------------------------------
// the parts
// --------------------------------------------------------------------------------------------------

const parts = {
    async cases() {
        const operator = await suite.enter('cases', 'Keep');
        const { page } = operator;
        const stored = async () => textsOf(await operator.stored('Keep'));

        // (the next case begins by itself, but not after "Advance to End", with which the operator ends the last one while still typing)
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['KEEP_ID', '1'], ['KEEP_TEXT', 'one'], ['KEEP_ID', '3'], ['KEEP_TEXT', 'three'], ['KEEP_ID', '5']]);
        await operator.at('KEEP_TEXT');
        await page.type('five');
        await page.press('F10');
        await listed(operator);
        assert.deepEqual(await stored(), ['001 one', '003 three', '005 five']);

        // --- from case to case, with the menu and with the toolbar; at the ends of the list there is no other one
        for( const choose of [command => operator.menu('Navigation', command), command => pressTool(operator, command)] ) {
            for( const [command, expected] of [
                ['firstCase', '001'], ['nextCase', '003'], ['nextCase', '005'], ['nextCase', '005'],
                ['prevCase', '003'], ['lastCase', '005'], ['firstCase', '001'], ['prevCase', '001']
            ] ) {
                await choose(command);
                assert.equal(await chosen(operator), expected, `the case that is chosen after ${command}`);
            }
        }

        // --- a case is found by a part of its number, or of the text that logic shows for it, whatever its capitals are. (No application
        // of the tests has such texts: this one is pretended.)
        await operator.evaluate(`void ( ${VIEW}.casePanel.cases[1].label = 'Rua Ana' )`);
        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case Part/);
        await page.type('RUA');
        await page.press('Enter');
        await listed(operator);
        assert.equal(await chosen(operator), '003', 'the case whose text was looked for');

        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case Part of the identifier or of the label of the case/);
        await page.type('5');
        await page.press('Enter');
        await listed(operator);
        assert.equal(await chosen(operator), '005', 'the case that was found');

        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case Part/);
        await page.type('77');
        await page.press('Enter');
        await windowWithKeyboard(operator, 'the answer that there is no such case', /No case has "77" in its identifier or its label\./);
        await page.press('Enter');
        await listed(operator);

        // (nor is one found when nothing was typed)
        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case Part/);
        await page.type(' ');
        await page.press('Enter');
        await listed(operator);
        assert.equal(await chosen(operator), '005', 'the case that was chosen before is still chosen');

        // --- a case is inserted before the one that is chosen
        await operator.menu('Edit', 'insertCase');
        await operator.fillAll([['KEEP_ID', '4'], ['KEEP_TEXT', 'four']]);
        assert.deepEqual(( await listed(operator) ).cases, ['001', '003', '004', '005']);
        assert.equal(await chosen(operator), '004', 'the case that is chosen when one was inserted');
        assert.deepEqual(await stored(), ['001 one', '003 three', '004 four', '005 five']);

        // --- the case that is chosen is the one that is shown
        await chooseCase(operator, '003');
        await operator.menu('Mode', 'viewCase');

        // (what was entered is shown with a space between the characters)
        const { text } = await operator.window('the case', /KEEP_TEXT.*KEEP_TEXT/);

        assert.match(text.replaceAll(' ', ''), /three$/);
        assert.doesNotMatch(text.replaceAll(' ', ''), /one$|four|five/);
        await page.clickElement(`${ROOT}.querySelector('.cs-overlay button[title=Close]')`);
        await listed(operator);

        // --- and the one that is modified, with the menu, with the toolbar, with the mouse and with the keyboard
        await operator.menu('Mode', 'modifyCase');
        await operator.at('KEEP_ID');
        assert.equal(await modeOf(operator), 'Modify');
        assert.deepEqual(await operator.boxes(), { KEEP_ID: '003', KEEP_TEXT: 'three' });
        await operator.fillAll([['KEEP_ID', ''], ['KEEP_TEXT', 'third']]);
        await listed(operator);
        assert.deepEqual(await stored(), ['001 one', '003 third', '004 four', '005 five']);

        for( const open of [() => chooseCase(operator, '004', { count: 2 }), () => pressTool(operator, 'modifyCase')] ) {
            await open();
            await operator.at('KEEP_ID');
            assert.deepEqual(await operator.boxes(), { KEEP_ID: '004', KEEP_TEXT: 'four' });
            await page.press('Escape');
            await listed(operator);
        }

        await page.press('ArrowDown');
        assert.equal(await chosen(operator), '005');
        await page.press('ArrowUp');
        await page.press('ArrowUp');
        assert.equal(await chosen(operator), '003');
        await page.press('Enter');
        await operator.at('KEEP_ID');
        assert.deepEqual(await operator.boxes(), { KEEP_ID: '003', KEEP_TEXT: 'third' });
        await page.press('Escape');
        await listed(operator);

        // --- and the one that is deleted, but only when the operator says so: Enter alone does not
        const deleteCase = async (number, answer) => {
            await operator.menu('Edit', 'deleteCase');
            await windowWithKeyboard(operator, 'the question before a case is deleted', new RegExp(`^Delete Case Delete this case\\? ${number} Delete Cancel$`));
            await answer();

            return ( await listed(operator) ).cases;
        };

        await chooseCase(operator, '004');
        assert.deepEqual(await deleteCase('004', () => page.press('Enter')), ['001', '003', '004', '005']);
        assert.deepEqual(await deleteCase('004', () => operator.choose('Delete')), ['001', '003', '005']);
        assert.equal(await chosen(operator), '005', 'the case that has taken the place of the one that was deleted');
        assert.deepEqual(await stored(), ['001 one', '003 third', '005 five']);

        // --- a case that has ended before the operator could do anything in it, as when logic goes through all of its fields, leads back to
        //     the list (this is pretended: the engine says that no case is open when it is asked where it is)
        await operator.evaluate(`void ( ${VIEW}.session.engine.getCurrentPage = () => ( window.ended = true, null ) )`);
        await operator.menu('Mode', 'addCase');
        await page.waitFor('window.ended', { what: 'the case to end' });
        assert.deepEqual(( await listed(operator) ).cases, ['001', '003', '005']);
        await operator.evaluate(`void ( delete ${VIEW}.session.engine.getCurrentPage )`);
        await operator.enterCase(6, 'six');
        assert.deepEqual(await stored(), ['001 one', '003 third', '005 five', '006 six']);

        // --- behind the last case there is none that could take its place
        await operator.menu('Navigation', 'lastCase');
        assert.deepEqual(await deleteCase('006', () => operator.choose('Delete')), ['001', '003', '005']);
        assert.equal(await chosen(operator), '005', 'the case that is the last one now');

        operator.assertNothingElse();
    },

    async place() {
        const operator = await suite.enter('place', 'Keep');
        const { page } = operator;

        // (without the tree of the case those that have been entered stand beside the next one)
        await operator.menu('View', 'toggleCaseTree');
        await operator.menu('Mode', 'addCase');
        await operator.fillAll(['one', 'two', 'three', 'four', 'five'].flatMap((text, index) => [['KEEP_ID', String(index + 1)], ['KEEP_TEXT', text]]));
        await operator.at('KEEP_ID');
        assert.deepEqual(( await operator.state() ).cases.map(line => /\d+/.exec(line)[0]), ['001', '002', '003', '004', '005'], 'the cases beside the form');
        await operator.menu('View', 'toggleCaseTree');
        await page.press('Escape');
        await listed(operator);
        assert.equal(await chosen(operator), '005', 'the case that is chosen when the operator has added some');

        // (as in CSEntry on Windows: who goes through the cases one by one does not have to look for the next one)
        await chooseCase(operator, '002', { count: 2 });
        await operator.at('KEEP_ID');
        await page.press('Escape');
        await listed(operator);
        assert.equal(await chosen(operator), '002', 'the case that is chosen when the operator comes back from it');
        await page.press('ArrowDown');
        assert.equal(await chosen(operator), '003', 'the case after it');

        // --- where there is only room for three of the cases, the list is scrolled to the one that is chosen
        const LIST = `${ROOT}.querySelector('.cs-cases')`;
        const height = await operator.evaluate(`innerHeight - ${LIST}.clientHeight + Math.round(3.5 * ${LIST}.firstElementChild.offsetHeight)`);

        const isInSight = () => operator.evaluate(`(() => {
            const [row, room] = [${ROOT}.querySelector('.cs-case.selected'), ${LIST}].map(element => element.getBoundingClientRect());

            return ${LIST}.scrollHeight > ${LIST}.clientHeight && row.top >= room.top - 1 && row.bottom <= room.bottom + 1;
        })()`);

        await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height, deviceScaleFactor: 1, mobile: false });
        await page.waitFor(`innerHeight === ${height}`, { what: 'the low window' });

        // (a page is one case less than there is room for: none is passed over unseen)
        for( const [key, expected] of [
            ['ArrowUp', '002'], ['ArrowUp', '001'], ['ArrowUp', '001'], ['ArrowDown', '002'], ['ArrowDown', '003'], ['ArrowDown', '004'], ['ArrowDown', '005'],
            ['Home', '001'], ['PageDown', '003'], ['PageDown', '005'], ['PageDown', '005'], ['PageUp', '003'], ['PageUp', '001'], ['End', '005']
        ] ) {
            await page.press(key);
            assert.equal(await chosen(operator), expected, `the case that is chosen after ${key}`);
            assert.equal(await isInSight(), true, `the case ${expected} is in sight`);
        }

        // (with the Ctrl key, which the page gets only in a window of its own, it is one case and not a page)
        for( const [key, expected] of [['PageUp', '004'], ['PageDown', '005']] ) {
            await operator.evaluate(`void ${ROOT}.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))`);
            assert.equal(await chosen(operator), expected, `the case that is chosen after Ctrl+${key}`);
        }

        await page.press('Enter');
        await operator.at('KEEP_ID');
        await page.press('Escape');
        await listed(operator);
        assert.equal(await chosen(operator), '005', 'the case that is chosen when the operator comes back from it');
        assert.equal(await isInSight(), true, 'it is in sight then');

        // (the menus can be used there as well: the wheel of the mouse brings the entries for which there is no room)
        const entry = command => `${ROOT}.querySelector('.menu-item.open [data-action="${command}"]')`;

        await operator.menu('Navigation', 'firstCase');
        assert.equal(await chosen(operator), '001');
        await page.clickElement(menuOf('Navigation'));
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...await page.locate(entry('firstCase')), deltaX: 0, deltaY: 1000 });
        await page.waitFor(`${entry('goTo')}.getBoundingClientRect().bottom <= innerHeight`, { what: 'the last entry of the menu' });
        await page.clickElement(entry('lastCase'));
        assert.equal(await chosen(operator), '005');

        await page.send('Emulation.clearDeviceMetricsOverride');

        // (whoever opens the application anew begins with the first one; a key that is still held down, because it has opened the
        // application, does not open that one, too)
        await operator.leave();
        await operator.start('Keep');
        assert.equal(await chosen(operator), '001', 'the case that is chosen when the application is opened again');
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, autoRepeat: true });
        await page.press('ArrowDown');
        await listed(operator);
        assert.equal(await chosen(operator), '002', 'the case after it');

        // --- whoever has added a case is at that one then, wherever they were before; and so is whoever has inserted one
        await chooseCase(operator, '002');
        await operator.enterCase(7, 'seven');
        assert.equal(await chosen(operator), '007', 'the case that is chosen when the operator has added one');
        await operator.menu('Edit', 'insertCase');
        await operator.fillAll([['KEEP_ID', '6'], ['KEEP_TEXT', 'six']]);
        await listed(operator);
        assert.equal(await chosen(operator), '006', 'the case that is chosen when the operator has inserted one');

        operator.assertNothingElse();
    },

    async opening() {
        const operator = await suite.enter('opening', 'Keep');
        const { page } = operator;

        await operator.enterCase(1, 'one');
        await operator.enterCase(2, 'two');

        // --- a new case, with the menu and with the toolbar, and one that is inserted: its number and its text
        const addWithTool = async () => {
            // (nothing has the keyboard then, as when it was on something that is gone)
            await operator.evaluate(`${ROOT}.activeElement.blur()`);
            await pressTool(operator, 'addCase');
        };

        for( const [number, open] of [[3, () => operator.menu('Mode', 'addCase')], [4, addWithTool], [5, () => operator.menu('Edit', 'insertCase')]] ) {
            await whileEngineWorks(operator, open, async () => {
                await page.type(String(number));
                await page.press('Enter');
                await page.type('new');
            });

            await operator.at('KEEP_TEXT');
            assert.deepEqual(await operator.boxes(), { KEEP_ID: `00${number}`, KEEP_TEXT: 'new' });
            await page.press('Enter');

            // (after a case that was inserted no other one begins)
            if( number < 5 ) {
                await operator.at('KEEP_ID');
                await page.press('Escape');
            }

            await listed(operator);
        }

        // --- a case of the list, with Enter, with a double click and with the toolbar: Enter leads to its text, which gets another one
        for( const [text, open] of [
            ['zwei', () => page.press('Enter')], ['deux', () => chooseCase(operator, '002', { count: 2 })], ['dos', () => pressTool(operator, 'modifyCase')]
        ] ) {
            await chooseCase(operator, '002');
            await whileEngineWorks(operator, open, async () => {
                await page.press('Enter');
                await page.type(text);
            });

            await operator.at('KEEP_TEXT');
            assert.deepEqual(await operator.boxes(), { KEEP_ID: '002', KEEP_TEXT: text });
            await page.press('Enter');
            await listed(operator);
        }

        // --- the Enter key that has opened the case is still held down: it does not lead away from the first field
        const heldEnter = { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', autoRepeat: true };

        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            for( let repeats = 0; repeats < 3; ++repeats )
                await page.send('Input.dispatchKeyEvent', heldEnter);
        });

        await operator.at('KEEP_ID');
        await page.press('Escape');
        await listed(operator);
        assert.deepEqual(textsOf(await operator.stored('Keep')), ['001 one', '002 dos', '003 new', '005 new', '004 new']);

        operator.assertNothingElse();
    },

    async roster() {
        const operator = await suite.enter('roster', 'SimpleCAPI');
        const { page } = operator;

        /** The lines of the roster up to the last one with a name: the first name and the age. */
        const lines = async () => {
            const { place } = await rests(operator);
            const boxes = await operator.boxes();
            const all = Array.from({ length: 10 }, (_, index) => `${boxes[`FIRST_NAME[${index + 1}]`]} ${boxes[`AGE[${index + 1}]`]}`.trim());

            return { place, lines: all.slice(0, all.findLastIndex(line => line !== '') + 1) };
        };

        /** "Go To…", with the menu or with its key. */
        const goTo = async (text, open = () => operator.menu('Navigation', 'goTo')) => {
            await open();
            await windowWithKeyboard(operator, 'the window for a field', /^Go To The name of the field, and its occurrence if it repeats/);
            await page.type(text);
            await page.press('Enter');
        };

        const sort = async (field, order) => {
            await operator.menu('Edit', 'sortOcc');
            await operator.window('the question how to sort', new RegExp(`^Sort Group Occurrences Sort the occurrences by ${field}: Ascending Descending Cancel$`));
            await operator.choose(order);
        };

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSEHOLD_ID', '31'], ...person(1, 'bob', 'baker', '1', '40', '1'), ...person(2, 'ann', 'adams', '2', '30', '2'),
                                ...person(3, 'cid', 'clark', '1', '20', '3')]);

        // (the case has gone on to the next line, which is empty)
        await operator.at('FIRST_NAME[4]');
        await operator.menu('Edit', 'deleteOcc');
        assert.deepEqual(await lines(), { place: 'FIRST_NAME[3]', lines: ['BOB 040', 'ANN 030', 'CID 020'] });

        // --- a line before the one of the operator, and one after it; what was being typed stays in its line
        await goTo('first_name 2');
        await operator.at('FIRST_NAME[2]');
        await page.type('anne');

        // (with Shift F4 is another key, and with Alt it closes the window: neither deletes a line. The browser of the tests really closes
        // with Alt+F4, so the page only gets the event)
        await page.press('F4', SHIFT);
        await operator.evaluate(`void ${ROOT}.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'F4', code: 'F4', altKey: true, bubbles: true, composed: true, cancelable: true
        }))`);
        await page.press('F3');
        assert.deepEqual(await lines(), { place: 'FIRST_NAME[2]', lines: ['BOB 040', '', 'ANNE 030', 'CID 020'] });
        await operator.fillAll(person(2, 'eva', 'evans', '2', '10', '3'));
        await operator.at('FIRST_NAME[3]');
        await operator.menu('Edit', 'insertOccAfter');
        assert.deepEqual(await lines(), { place: 'FIRST_NAME[4]', lines: ['BOB 040', 'EVA 010', 'ANNE 030', '', 'CID 020'] });
        await page.press('F4');
        assert.deepEqual(( await lines() ).lines, ['BOB 040', 'EVA 010', 'ANNE 030', 'CID 020']);

        // --- a field by its name: in the line that is named, or else in that of the operator
        await goTo('first_name(3)', () => page.press('F6'));
        await operator.at('FIRST_NAME[3]');
        await page.type('ann');
        await goTo('age');
        await operator.at('AGE[3]');
        await goTo(' ');
        await operator.at('AGE[3]');
        await goTo('nobody');
        await windowWithKeyboard(operator, 'the answer that there is no such field', /^Go To The forms have no field named NOBODY\. OK$/);
        await page.press('Enter');
        await operator.at('AGE[3]');

        // (as long as a window is open, the keys of the menus do nothing: no line is deleted)
        await operator.menu('Help', 'about');
        await windowWithKeyboard(operator, 'the window about CSEntry Web', /^About CSEntry Web/);
        await page.press('F4');
        await page.press('Enter');
        await operator.at('AGE[3]');
        assert.deepEqual(( await lines() ).lines, ['BOB 040', 'EVA 010', 'ANN 030', 'CID 020']);

        // --- the lines are sorted by the field that the operator is in, and by what was typed there
        await page.type('15');
        await sort('AGE', 'Ascending');
        assert.deepEqual(( await lines() ).lines, ['EVA 010', 'ANN 015', 'CID 020', 'BOB 040']);
        await goTo('first_name 1');
        await operator.at('FIRST_NAME[1]');
        await sort('FIRST_NAME', 'Cancel');
        assert.deepEqual(( await lines() ).lines, ['EVA 010', 'ANN 015', 'CID 020', 'BOB 040']);
        await sort('FIRST_NAME', 'Descending');
        assert.deepEqual(( await lines() ).lines, ['EVA 010', 'CID 020', 'BOB 040', 'ANN 015']);

        // --- the line of the operator is deleted (the operator is in the one before it then, as in CSEntry on Windows)
        await goTo('first_name 2');
        await operator.at('FIRST_NAME[2]');
        await operator.menu('Edit', 'deleteOcc');
        assert.deepEqual(await lines(), { place: 'FIRST_NAME[1]', lines: ['EVA 010', 'BOB 040', 'ANN 015'] });

        // --- a click in the tree of the case leads to the field; what was typed there stays when the menu leads on
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-tree .node.field')].find(line => /^First Name\\s*ANN$/.test(line.innerText))`);
        await operator.at('FIRST_NAME[3]');
        await page.type('anna');
        await operator.menu('Navigation', 'nextField');
        await operator.at('LAST_NAME[3]');
        await page.type('abel');
        await operator.menu('Navigation', 'previousField');
        await operator.at('FIRST_NAME[3]');

        // --- and all of it is stored in this way, with what was typed last and not ended with Enter
        await page.type('annie');
        await savePartially(operator);

        const { person_rec } = await operator.stored('SimpleCAPI', 'Simple CAPI Data.csdb');

        assert.deepEqual(person_rec.map(({ occ, first_name, last_name, sex, age }) => [occ, first_name, last_name, sex, age]),
                         [[1, 'EVA', 'EVANS', 2, 10], [2, 'BOB', 'BAKER', 1, 40], [3, 'ANNIE', 'ABEL', 2, 15]]);

        operator.assertNothingElse();
    },

    async full() {
        const operator = await suite.enter('full', 'Numbers');
        const { page } = operator;

        const isAsked = () => windowWithKeyboard(operator, 'the question whether the last line can go',
            /^Insert Group Occurrence There are 4 occurrences, as many as there can be\. .*the last one is removed .* Insert Cancel$/);

        // --- a roster that is not full: in this application, as in many, an empty name ends the persons, and a new line has none yet
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSE', ''], ['SEX', '1'], ['KIDS', '0'], ['STRICT', '1'],
                                ['P_NAME[1]', 'ANA'], ['P_AGE[1]', '30'], ['P_NAME[2]', 'BIA'], ['P_AGE[2]', '31']]);
        await operator.at('P_NAME[3]');
        await insertPerson(operator, 1, 'insertOcc');
        await operator.at('P_NAME[1]');
        assert.deepEqual(await namesOfPersons(operator), ['', 'ANA', 'BIA', '']);
        await page.press('F4');

        // (nor has the last one, when there is nobody else)
        for( const [order, expected] of [['Descending', ['BIA', 'ANA', '', '']], ['Ascending', ['ANA', 'BIA', '', '']]] ) {
            await operator.menu('Edit', 'sortOcc');
            await operator.choose(order);
            assert.deepEqual(await namesOfPersons(operator), expected);
        }

        await insertPerson(operator, 1, 'insertOcc');
        await operator.fillAll([['P_NAME[1]', 'EVA'], ['P_AGE[1]', '5'], ['P_NAME[2]', ''], ['P_AGE[2]', ''], ['P_NAME[3]', ''], ['P_AGE[3]', '']]);
        await operator.at('P_NAME[4]');
        await savePartially(operator);

        const { person_rec: persons } = await operator.stored('Numbers');

        assert.deepEqual(persons.filter(({ p_name }) => p_name).map(({ p_name, p_age }) => [p_name, p_age]), [['EVA', 5], ['ANA', 30], ['BIA', 31]]);

        // --- a roster that is full: Enter alone does not remove anybody
        await operator.fillAll([['P_NAME[4]', 'CID'], ['P_AGE[4]', '32']]);
        await operator.at('PL_LINE[1]');
        await insertPerson(operator, 2, 'insertOcc');
        await isAsked();
        await page.press('Enter');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', 'ANA', 'BIA', 'CID']);

        // --- behind the last line that there can be none is inserted, and the operator is told so
        await insertPerson(operator, 4, 'insertOccAfter');
        await windowWithKeyboard(operator, 'why no line is inserted',
                                 /^Insert Group Occurrence There can be 4 occurrences, and this is the last one\. None can be inserted after it\. OK$/);
        await page.press('Enter');
        await operator.at('P_NAME[4]');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', 'ANA', 'BIA', 'CID']);

        // --- the last line goes when the operator says so
        await insertPerson(operator, 2, 'insertOccAfter');
        await isAsked();
        await operator.choose('Insert');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', 'ANA', '', 'BIA']);

        // --- when nothing would be lost, nothing is asked: the last line is empty, or is not there
        await page.press('F4');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', 'ANA', 'BIA', '']);
        await insertPerson(operator, 4, 'insertOcc');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', 'ANA', 'BIA', '']);
        await insertPerson(operator, 2, 'insertOcc');
        assert.deepEqual(await namesOfPersons(operator), ['EVA', '', 'ANA', 'BIA']);

        // --- nor does the name of the person to be inserted, when the operator types on without looking at the question
        for( const name of ['carla', 'ines'] ) {
            await insertPerson(operator, 1, 'insertOcc');
            await isAsked();
            await page.type(name);
            await page.press('Enter');
            assert.deepEqual(await namesOfPersons(operator), ['EVA', '', 'ANA', 'BIA'], `the persons, when "${name}" and Enter are typed`);
        }

        operator.assertNothingElse();
    },

    async notes() {
        const operator = await suite.enter('notes', 'SimpleCAPI');
        const { page } = operator;

        /** Saves the case as it is; returns the notes that are stored then: the field, its line, and the text. */
        const stored = async () => {
            await savePartially(operator);

            return ( await operator.stored('SimpleCAPI', 'Simple CAPI Data.csdb') ).notes.map(note => [note.field_name, note.record_occurrence, note.content]);
        };

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSEHOLD_ID', '31'], ...person(1, 'bob', 'baker', '1', '40', '1'), ['FIRST_NAME[2]', 'ann']]);
        await operator.at('LAST_NAME[2]');

        // --- a note on the field of the operator, and one on the case
        await operator.menu('Edit', 'fieldNote');
        await windowWithKeyboard(operator, 'the window for the note on the field', /^Field Note: Last Name \(2\)/);
        await page.type('She was out');
        await operator.choose('OK');
        await operator.at('LAST_NAME[2]');

        await operator.menu('Edit', 'caseNote');
        await windowWithKeyboard(operator, 'the window for the note on the case', /^Case Note/);
        await page.type('Come again');
        await operator.choose('OK');
        await operator.fill('LAST_NAME[2]', 'adams');
        await operator.at('SEX[2]');

        assert.deepEqual(await stored(), [['LAST_NAME', 2, 'She was out'], ['SIMPLECAPI_DICT', 0, 'Come again']]);

        // --- the note is about this person, in whatever line she is
        const sort = async order => {
            await operator.menu('Edit', 'sortOcc');
            await operator.choose(order);
        };

        for( const [place, move, line] of [
            ['SEX[2]', () => operator.menu('Edit', 'insertOcc'), 3], ['FIRST_NAME[2]', () => operator.menu('Edit', 'deleteOcc'), 2],
            ['FIRST_NAME[1]', () => sort('Ascending'), 1], ['FIRST_NAME[1]', () => sort('Descending'), 2]
        ] ) {
            await operator.at(place);
            await move();
            await rests(operator);

            const boxes = await operator.boxes();

            assert.equal(boxes[`FIRST_NAME[${line}]`], 'ANN');
            assert.deepEqual(await stored(), [['LAST_NAME', line, 'She was out'], ['SIMPLECAPI_DICT', 0, 'Come again']]);
        }

        // --- the list of the notes leads to the field of a note, which has it still
        await operator.menu('Edit', 'reviewNotes');
        await windowWithKeyboard(operator, 'the list of the notes',
                                 /^Review Notes Case Note Delete Come again PERSON ROSTER \(ANN ADAMS\) Last Name\(2\) Delete She was out Go to Field/);
        await clickInPage(operator, '#gt2');
        await operator.at('LAST_NAME[2]');
        await pressTool(operator, 'fieldNote');
        await windowWithKeyboard(operator, 'the window for the note on the field', /^Field Note: Last Name \(2\)/);
        assert.equal(await operator.evaluate(`${DIALOG_FRAME}.contentDocument.querySelector('#noteTextarea').value`), 'She was out');
        await page.press('Escape');
        await operator.at('LAST_NAME[2]');

        // --- and a note can be deleted there: that can be saved, also when it is all that was done to a case of the list
        const titleOfCase = () => operator.evaluate(`${ROOT}.querySelector('.cs-case').title`);

        await page.press('Escape');
        await listed(operator);
        assert.equal(await titleOfCase(), '0031\nCome again', 'what the list says about the case, when the mouse is on it');
        await operator.menu('Navigation', 'firstCase');
        await operator.menu('Mode', 'modifyCase');
        await windowWithKeyboard(operator, 'the question where to go on', WHERE_TO_GO_ON);
        await page.press('Enter');
        await rests(operator);
        await operator.menu('Edit', 'reviewNotes');
        await windowWithKeyboard(operator, 'the list of the notes', /^Review Notes/);
        await clickInPage(operator, '#d1');
        await clickInPage(operator, '#okButton');
        await rests(operator);
        assert.deepEqual(await stored(), [['LAST_NAME', 2, 'She was out']]);
        await page.press('Escape');
        await listed(operator);
        assert.equal(await titleOfCase(), '0031', 'what the list says about the case without its note');

        operator.assertNothingElse();
    },

    async shown() {
        const operator = await suite.enter('shown', 'SimpleCAPI');
        const { page } = operator;

        /** What is to be seen beside the form. */
        const seen = async () => {
            await operator.settle(current => current.dialogs === 0, 'the page to rest');

            const [panel, responses] = await operator.evaluate(`['#treePanel', '.cs-responses'].map(selector => {
                const element = ${ROOT}.querySelector(selector);
                return ( element && element.getBoundingClientRect().width > 0 ) ? element.innerText.replace(/\\s+/g, ' ').trim() : null;
            })`);

            return { panel, responses };
        };

        /** How far the responses are from the box that they belong to. */
        const distance = () => operator.evaluate(`(([box, responses]) => Math.round(responses.left - box.left))(
            ['.cs-field.current', '.cs-responses'].map(selector => ${ROOT}.querySelector(selector).getBoundingClientRect()))`);

        /** The checkable commands that have their mark. (Somebody who does not see it is told the same.) */
        const marked = async () => {
            const found = await operator.evaluate(`[...${ROOT}.querySelectorAll('.menu-check')].map(mark =>
                ({ command: mark.parentElement.dataset.action, isMarked: mark.textContent === '✓', isTold: mark.parentElement.getAttribute('aria-checked') === 'true' }))`);

            assert.deepEqual(found.filter(({ isMarked, isTold }) => isMarked !== isTold), [], 'commands whose mark is another one for a screen reader');

            return found.filter(({ isMarked }) => isMarked).map(({ command }) => command);
        };

        /** Goes back to the list of the cases, without keeping the one that is open. */
        const giveUp = async () => {
            await page.press('Escape');
            await answerStop(operator, 'Discard Changes');
            await listed(operator);
        };

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSEHOLD_ID', '31'], ['FIRST_NAME[1]', 'bob'], ['LAST_NAME[1]', 'baker']]);
        await operator.at('SEX[1]');

        const { panel, responses } = await seen();

        assert.match(panel, /^Case SimpleCAPI questionnaire Simple CAPI Form Household ID 31 Person Roster BOB BAKER First Name BOB/);
        assert.match(responses, /Male.*Female/);
        assert.deepEqual(await marked(), ['toggleCaseTree', 'showResponses']);

        // --- the panel on the left makes room for the form, and comes back
        const before = await distance();

        await operator.menu('View', 'fullScreen');
        assert.equal(( await seen() ).panel, null);
        assert.equal(await distance(), before, 'the distance of the responses from their box');
        assert.deepEqual(await marked(), ['fullScreen', 'toggleCaseTree', 'showResponses']);
        await operator.menu('View', 'fullScreen');
        assert.equal(( await seen() ).panel, panel);

        // --- it can be made wider with the mouse
        const width = () => operator.evaluate(`${ROOT}.querySelector('#treePanel').offsetWidth`);
        const { x, y } = await page.locate(`${ROOT}.querySelector('.mfc-splitter')`);
        const narrow = await width();

        await page.drag([[x, y], [x + 40, y], [x + 80, y]]);
        assert.equal(await width(), narrow + 80, 'how wide the panel is when its border was drawn to the right by 80 points');

        // --- with one menu open, the mouse opens the one that it comes to
        await page.clickElement(menuOf('File'));
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await page.locate(menuOf('View')) });
        assert.deepEqual(await openMenus(operator), ['View']);
        await page.press('Escape');

        // --- the tree with the names of the fields in the place of their labels
        await operator.menu('View', 'toggleNames');
        assert.match(( await seen() ).panel, /^Case SIMPLECAPI_LEVEL SIMPLE_CAPI_FORM HOUSEHOLD_ID 31 PERSON_ROSTER PERSON_ROSTER FIRST_NAME BOB LAST_NAME BAKER/);

        // --- without the tree the cases of the list stay there, but only to be seen
        await operator.menu('View', 'toggleCaseTree');
        assert.match(( await seen() ).panel, /^0 cases/);
        assert.equal(await operator.evaluate(`getComputedStyle(${ROOT}.querySelector('#treePanel')).pointerEvents`), 'none');
        await savePartially(operator);
        assert.equal(( await seen() ).panel, '1 case ◐ 0031');

        // --- the responses of a field
        await operator.menu('Options', 'showResponses');
        assert.equal(( await seen() ).responses, null);

        // (a field is still answered with its code)
        await operator.fill('SEX[1]', '1');
        await operator.at('AGE[1]');
        assert.deepEqual(await marked(), ['toggleNames']);

        // --- all of that is remembered, for this and every other application, but not that the form has all the room
        await operator.menu('View', 'fullScreen');
        await giveUp();
        await operator.leave();
        await operator.start('SimpleCAPI');
        assert.deepEqual(await marked(), ['toggleNames'], 'what is chosen when the application is opened the next time');

        // (without a case the list is there for the mouse, also after the one that had no tree)
        await chooseCase(operator, '0031');
        assert.equal(await chosen(operator), '◐ 0031', 'the case that was clicked on');
        await operator.loadAgain();
        await operator.library();

        // --- CSEntry Web can be installed as long as the browser offers it. (This offer is pretended; those of the browser come when it likes.)
        await operator.evaluate(`(() => {
            const offer = new Event('beforeinstallprompt', { cancelable: true });

            window.asked = 0;
            offer.prompt = async () => ++window.asked;
            offer.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });

            window.addEventListener('beforeinstallprompt', event => event.isTrusted && event.stopImmediatePropagation(), { capture: true });
            window.dispatchEvent(offer);
        })()`);

        const canInstall = expected => page.waitFor(
            `${ROOT}.querySelector('.menu-dropdown-item[data-action=installApp]').classList.contains('hidden') !== ${expected}`,
            { what: `the menu ${expected ? 'to offer' : 'not to offer any more'} that CSEntry Web is installed` });

        await canInstall(true);
        await operator.menu('Help', 'installApp');
        await page.waitFor('window.asked === 1', { what: 'the question of the browser' });
        await canInstall(false);

        await operator.start('SimpleCAPI');
        assert.deepEqual(await marked(), ['toggleNames'], 'what is chosen when the page has been loaded again');
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSEHOLD_ID', '32'], ['FIRST_NAME[1]', 'cid'], ['LAST_NAME[1]', 'clark']]);
        await operator.at('SEX[1]');
        assert.equal(( await seen() ).responses, null);

        await operator.menu('Options', 'showResponses');
        await operator.menu('View', 'toggleCaseTree');

        const again = await seen();

        assert.match(again.panel, /^Case SIMPLECAPI_LEVEL SIMPLE_CAPI_FORM HOUSEHOLD_ID 32/);
        assert.equal(again.responses, responses);
        await giveUp();

        // (also what was changed last, each time another one)
        for( const [command, expected] of [[null, ['toggleCaseTree', 'toggleNames', 'showResponses']], ['toggleNames', ['toggleCaseTree', 'showResponses']]] ) {
            if( command !== null )
                await operator.menu('View', command);

            await operator.loadAgain();
            await operator.library();
            await operator.start('SimpleCAPI');
            assert.deepEqual(await marked(), expected, 'what is chosen when the page has been loaded again');
        }

        operator.assertNothingElse();
    },

    async contrast() {
        const server = await suite.serve();
        const operator = await suite.operator('contrast', { flags: FLAGS_FOR_OTHER_NAME });
        const { page } = operator;

        /** Which of these elements have the color that the system has for what is chosen. */
        const highlighted = selector => operator.evaluate(`(() => {
            const sample = ${ROOT}.appendChild(document.createElement('div'));

            sample.style = 'forced-color-adjust: none; background: Highlight';

            const { backgroundColor } = getComputedStyle(sample);

            sample.remove();

            return [...${ROOT}.querySelectorAll('${selector}')].filter(element => getComputedStyle(element).backgroundColor === backgroundColor)
                .map(element => element.innerText.replace(/\\s+/g, ' ').trim());
        })()`);

        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });

        // (at this address the lists are those of the page, and not of the engine)
        await operator.open(server.url.replace('localhost', OTHER_NAME));
        await operator.install('Choices');
        await operator.start('Choices');
        await operator.menu('Mode', 'addCase');

        await operator.fillAll([['CH_ID', '1'], ['INCOME', '100'], ['CONTENT', '2']]);
        await windowWithKeyboard(operator, 'the list of the places', /^Choose the places/);
        await page.press('End');
        await page.press(' ');
        assert.deepEqual(await highlighted('.cs-overlay tr.item'), ['03 Assomada']);
        await page.press('Enter');
        await operator.at('CHOSEN');
        await operator.menu('Navigation', 'previousField');
        await operator.at('CONTENT');
        assert.deepEqual(await highlighted('.cs-tree .node'), ['Content No']);
        assert.deepEqual(await highlighted('.cs-responses .row'), ['● 2 No']);

        await page.press('Escape');
        await answerStop(operator, 'Partial Save');
        await listed(operator);
        await page.press('ArrowDown');
        assert.deepEqual(await highlighted('.cs-case'), [await chosen(operator)]);

        await page.clickElement(menuOf('Edit'));
        await page.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved', ...await page.locate(`${ROOT}.querySelector('.menu-item.open [data-action=deleteCase]')`)
        });
        assert.deepEqual(await highlighted('.menu-label, .menu-dropdown-item'), ['Edit', 'Delete Case Del']);

        operator.assertNothingElse(NO_WORKER);
    },

    async offered() {
        const operator = await suite.enter('offered', 'Levels');
        const { page } = operator;

        // (whether CSEntry Web can be installed is for the browser to say, at a time of its own)
        const ALWAYS = ['open', 'exit', 'fullScreen', 'toggleCaseTree', 'toggleNames', 'showResponses', 'about'];
        const IN_A_CASE = ['stop', 'fieldNote', 'caseNote', 'reviewNotes', 'previousField', 'nextField', 'goTo', 'advanceToEnd'];
        const WITH_CASES = ['findCase', 'firstCase', 'prevCase', 'nextCase', 'lastCase'];

        /** Compares what can be chosen in the menus, beside what always can, and sees that the toolbar offers the same. */
        const offers = async (when, ...expected) => {
            const inMenus = ( await offered(operator) ).filter(command => command !== 'installApp');

            assert.deepEqual(inMenus.toSorted(), [...ALWAYS, ...expected.flat()].toSorted(), `the commands that can be chosen ${when}`);

            const inToolbar = await operator.evaluate(`[...${ROOT}.querySelectorAll('.mfc-toolbar [data-action]')]
                .map(button => [button.dataset.action, !button.disabled])`);

            assert.deepEqual(inToolbar, inToolbar.map(([command]) => [command, inMenus.includes(command)]), `the buttons that can be pressed ${when}`);
        };

        await offers('when there are no cases', 'sync', 'addCase');
        await operator.menu('Edit', 'deleteCase');
        assert.equal(( await operator.state() ).dialogs, 0, 'nothing is asked when no case is chosen');

        // (the menu of a gray command stays open)
        await page.press('Escape');

        // --- in a new case
        await operator.menu('Mode', 'addCase');
        await operator.at('HH_ID');
        await offers('before a new case has its number', IN_A_CASE);
        await operator.fill('HH_ID', '1');
        await operator.at('HH_HEAD');
        await offers('when the case has its number', IN_A_CASE, 'partialSave', 'endLevelOcc');

        // (a command that is gray does nothing, with its key as well; the window for a field shows that the keys have arrived)
        for( const key of ['F3', 'F4', 'F6'] )
            await page.press(key);

        await windowWithKeyboard(operator, 'the window for a field', /^Go To/);
        await page.press('Escape');
        await operator.at('HH_HEAD');

        await operator.fill('HH_HEAD', 'ana');
        await operator.at('P_NAME[1]');
        await offers('in a roster', IN_A_CASE, 'partialSave', 'endLevelOcc', 'insertOcc', 'insertOccAfter', 'deleteOcc', 'sortOcc');
        await operator.fill('P_NAME[1]', '');
        await operator.choose('No');
        await operator.at('HH_ID');
        await page.press('Escape');
        await listed(operator);

        // --- in a case that is modified
        await operator.menu('Navigation', 'firstCase');
        await operator.menu('Mode', 'modifyCase');
        await operator.at('HH_ID');
        await offers('in a case that is modified', IN_A_CASE, 'endLevelOcc', 'endLevel');
        await page.press('Escape');
        await listed(operator);

        // --- without an application
        await operator.leave();
        assert.deepEqual(( await offered(operator) ).filter(command => command !== 'installApp'), ['showResponses', 'about'], 'the commands on the start screen');

        // --- in the list of cases, of which one is always chosen
        await operator.start('Levels');
        await offers('when a case is chosen', WITH_CASES, 'sync', 'addCase', 'modifyCase', 'viewCase', 'insertCase', 'deleteCase');

        operator.assertNothingElse();
    },

    async closing() {
        // (what is to run after an application is one of its parameters)
        const next = file => ['', '[Parameters]', `OnExit=.\\${file}.pff`];
        const WITHOUT_ITS_CASE = ['StartMode=MODIFY;9', 'Lock=CaseListing'];

        const { operator, open } = await installStartFiles('closing', {
            First: next('Second'), Second: ['ShowInApplicationListing=Hidden', ...next('Gone')],
            Ping: [...WITHOUT_ITS_CASE, ...next('Pong')], Pong: [...WITHOUT_ITS_CASE, ...next('Ping')]
        });

        /** Waits for the list of the cases of an application, by the name that the page gives to it. */
        const isOpen = async name => {
            await operator.page.waitFor(`${ROOT}.querySelector('.app-name').textContent === '${name}'`, { what: `the application ${name} to be open` });
            await operator.toList();
        };

        await open('First');
        await isOpen('First');

        // --- with a case that is open the operator is asked first, and can stay
        await operator.beginCase(1);

        for( const command of ['exit', 'open'] ) {
            await operator.menu('File', command);
            await answerStop(operator, 'Cancel');
            await operator.at('KEEP_TEXT');
        }

        // --- the next program comes with "Close Application"; when there is none, the start screen says so
        await operator.menu('File', 'exit');
        await answerStop(operator, 'Discard Changes');
        await isOpen('Second');
        await operator.menu('File', 'exit');
        assert.match(( await operator.library() ).library, /The application asked for \S+Gone\.pff to run next\. There is no such file\./);

        // --- and not with "Open Application…"
        await open('First');
        await isOpen('First');
        await operator.menu('File', 'open');
        assert.doesNotMatch(( await operator.library() ).library, /to run next/);

        // --- two applications that only start each other do not go on for ever. (There is nothing to do in either: the case that it is
        // to begin with is not there, and it does not show the others.)
        await open('Ping');

        for( const name of ['Ping', 'Pong', 'Ping', 'Pong'] ) {
            await windowWithKeyboard(operator, 'why no case is open',
                                     new RegExp(`^${name} The case that the PFF file names with StartMode is not in the data file`));
            await operator.page.press('Enter');
        }

        assert.match(( await operator.library() ).library, /The applications kept starting each other, so they were stopped\./);

        operator.assertNothingElse();
    },

    async levels() {
        const operator = await suite.enter('levels', 'Levels');
        const { page } = operator;
        const stored = async () => householdsOf(await operator.stored('Levels'));

        /** The question before each woman, and before the end of the household. */
        const isThereAnother = async answer => {
            await operator.window('the question about another woman', /^Message \(-20\) Another woman\? Yes No$/);
            await operator.choose(answer);
        };

        /** A woman with her children, whose list ends with an empty name. */
        const enterWoman = async (line, name, ...children) => {
            await isThereAnother('Yes');
            await operator.fillAll([['W_LINE', String(line)], ['W_NAME', name],
                                    ...children.flatMap(([child, age], index) => [[`C_NAME[${index + 1}]`, child], [`C_AGE[${index + 1}]`, String(age)]]),
                                    [`C_NAME[${children.length + 1}]`, '']]);
        };

        // --- a household with two women and their children
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HH_ID', '1'], ['HH_HEAD', 'ANA'], ['P_NAME[1]', 'ANA'], ['P_AGE[1]', '40'],
                                ['P_NAME[2]', 'BIA'], ['P_AGE[2]', '39'], ['P_NAME[3]', '']]);
        await enterWoman(1, 'ANA', ['CARLO', 10]);
        await enterWoman(2, 'BIA', ['DORA', 5], ['EDU', 3]);
        await isThereAnother('No');

        // --- another one, which is left in the middle of its second woman
        await operator.fillAll([['HH_ID', '2'], ['HH_HEAD', 'FLO'], ['P_NAME[1]', 'FLO'], ['P_AGE[1]', '30'], ['P_NAME[2]', '']]);
        await enterWoman(1, 'FLO', ['HANS', 7]);
        await isThereAnother('Yes');
        await operator.fillAll([['W_LINE', '2'], ['W_NAME', 'GIA'], ['C_NAME[1]', 'IVO']]);
        await operator.at('C_AGE[1]');
        await page.press('Escape');
        await answerStop(operator, 'Partial Save');
        assert.deepEqual(( await listed(operator) ).cases, ['001', '◐ 002']);

        const first = { household: '1 ANA', persons: ['ANA 40', 'BIA 39'], women: ['1 ANA CARLO 10', '2 BIA DORA 5 EDU 3'] };

        assert.deepEqual(await stored(), [first, { household: '2 FLO', persons: ['FLO 30'], women: ['1 FLO HANS 7', '2 GIA IVO '] }]);

        // --- it goes on where it was left: in that woman, with what she has
        await chooseCase(operator, '002');
        await operator.menu('Mode', 'modifyCase');
        await operator.window('the question where to go on', WHERE_TO_GO_ON);
        await operator.choose('Yes');
        await operator.at('C_AGE[1]');

        const { W_LINE, W_NAME, 'C_NAME[1]': child } = await operator.boxes();

        assert.deepEqual([W_LINE, W_NAME, child], ['02', 'GIA', 'IVO'], 'what the form has');
        assert.deepEqual(( await operator.tree() ).slice(-5),
                         ['      Name of the woman: GIA', '      Children', '        Children (1)', '          C_NAME: IVO', '          C_AGE'], 'the end of the tree of the case');
        await operator.fillAll([['C_AGE[1]', '4'], ['C_NAME[2]', '']]);
        await isThereAnother('No');

        // (it came from the list, so no other one begins, although it was not complete before)
        assert.deepEqual(( await listed(operator) ).cases, ['001', '002']);
        assert.equal(await chosen(operator), '002');

        const second = { household: '2 FLO', persons: ['FLO 30'], women: ['1 FLO HANS 7', '2 GIA IVO 4'] };

        assert.deepEqual(await stored(), [first, second]);

        // --- a child of the second woman gets another name: the tree has the children of the woman whose form is shown
        await chooseCase(operator, '001', { count: 2 });
        await operator.fillAll([['HH_ID', ''], ['HH_HEAD', ''], ['P_NAME[1]', ''], ['P_AGE[1]', ''], ['P_NAME[2]', ''], ['P_AGE[2]', ''], ['P_NAME[3]', ''],
                                ['W_LINE', ''], ['W_NAME', ''], ['C_NAME[1]', ''], ['C_AGE[1]', ''], ['C_NAME[2]', ''], ['W_LINE', '']]);
        await operator.at('W_NAME');
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-tree .node.field')].find(line => line.querySelector('.value')?.textContent === 'EDU')`);
        await operator.fillAll([['C_NAME[2]', 'ELI'], ['C_AGE[2]', ''], ['C_NAME[3]', '']]);
        await isThereAnother('No');
        await listed(operator);

        const changed = { ...first, women: ['1 ANA CARLO 10', '2 BIA DORA 5 ELI 3'] };

        assert.deepEqual(await stored(), [changed, second]);

        // --- the end of the level comes at once with the menu, and leaves everything as it is
        await chooseCase(operator, '001', { count: 2 });
        await operator.at('HH_ID');
        await operator.menu('Navigation', 'endLevelOcc');
        await isThereAnother('No');
        await listed(operator);
        assert.deepEqual(await stored(), [changed, second]);

        operator.assertNothingElse();
    },

    async operated() {
        const operator = await suite.enter('operated', 'LevelsOperator');
        const { page } = operator;

        /** What can be chosen of the commands that end something. ("Advance to End" is for applications that the system controls.) */
        const ends = async () => ( await offered(operator) ).filter(command => /^end|End$/.test(command)).join(' ');

        await operator.menu('Mode', 'addCase');
        await operator.at('HH_ID');
        assert.equal(await ends(), '', 'what can be ended before the case has its number');
        await operator.fillAll([['HH_ID', '1'], ['HH_HEAD', 'ANA'], ['P_NAME[1]', 'ANA']]);

        // --- the line of a roster ends before its last field, and the roster before its last line
        await operator.at('P_AGE[1]');
        assert.equal(await ends(), 'endGroupOcc endGroup endLevelOcc endLevel', 'what can be ended in a roster');
        await operator.menu('Navigation', 'endGroupOcc');
        await operator.fillAll([['P_NAME[2]', 'BIA'], ['P_AGE[2]', '30']]);
        await operator.at('P_NAME[3]');
        await operator.menu('Navigation', 'endGroup');

        // --- the first woman; the end of her level is the beginning of the next woman
        await operator.fillAll([['W_LINE', '1'], ['W_NAME', 'ANA'], ['C_NAME[1]', 'CARLO'], ['C_AGE[1]', '10']]);
        await operator.at('C_NAME[2]');
        await operator.menu('Navigation', 'endLevelOcc');
        await operator.at('W_LINE');
        assert.deepEqual(Object.values(await operator.boxes()).filter(value => value !== ''), [], 'what the form of the next woman has');

        // --- the same with the keys; the end of the last group is the end of the woman, too, and the end of the level the end of the case
        await operator.fillAll([['W_LINE', '2'], ['W_NAME', 'BIA'], ['C_NAME[1]', 'DORA']]);
        await operator.at('C_AGE[1]');
        await page.type('5');
        await page.press('NumpadDivide');
        await operator.at('C_NAME[2]');
        await page.press('NumpadDivide', CTRL);
        await operator.at('W_LINE');
        await operator.menu('Navigation', 'endLevel');
        await operator.at('HH_ID');
        assert.equal(( await operator.boxes() ).HH_ID, '', 'the number of the next case');
        await page.press('Escape');
        assert.deepEqual(( await listed(operator) ).cases, ['001']);
        assert.deepEqual(householdsOf(await operator.stored('LevelsOperator')),
                         [{ household: '1 ANA', persons: ['ANA null', 'BIA 30'], women: ['1 ANA CARLO 10', '2 BIA DORA 5'] }]);

        // --- in another application the next case is in the same province, which is not asked for again: the menu leads back to it
        await change(operator, 'Order');
        await operator.start('Order');
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['PROV', '3'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '34'], ['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');
        assert.equal(( await operator.boxes() ).PROV, '03', 'the province of the next case');
        await operator.menu('Navigation', 'previousPersistent');
        await operator.fillAll([['PROV', '4'], ['HOUSE', '2'], ['HEAD', 'eva']]);
        await operator.at('AGE');
        await savePartially(operator);
        assert.deepEqual(( await operator.stored('Order') ).cases.map(({ key }) => key), ['03001', '04002']);

        operator.assertNothingElse();
    },

    async independent() {
        const operator = await suite.enter('independent', 'LevelsIndependent');
        const { page } = operator;

        const stop = async () => {
            await page.press('Escape');

            return listed(operator);
        };

        /** Adds a case of a level, which is chosen in a list. */
        const add = async level => {
            await operator.menu('Mode', 'addCase');
            await windowWithKeyboard(operator, 'the levels', /^Add a case of Household Woman OK Cancel$/);
            await operator.choose(level);
            await page.press('Enter');
        };

        // --- as long as the operator has not said which level, no case begins
        await operator.menu('Mode', 'addCase');
        await windowWithKeyboard(operator, 'the levels', /^Add a case of/);
        await page.press('Escape');
        await listed(operator);

        // --- a case of each level; the next case begins at the same level
        await add('Woman');
        await operator.fillAll([['W_LINE', '5'], ['W_NAME', 'EVA'], ['C_NAME[1]', 'FRED'], ['C_AGE[1]', '9'], ['C_NAME[2]', '']]);
        await operator.at('W_LINE');
        await stop();
        await add('Household');
        await operator.fillAll([['HH_ID', '7'], ['HH_HEAD', 'GIL'], ['P_NAME[1]', 'GIL'], ['P_AGE[1]', '50'], ['P_NAME[2]', '']]);
        await operator.at('HH_ID');
        assert.deepEqual(( await stop() ).cases, ['Household: 007', 'Woman: 05'], 'the list, which says of which level each case is');

        // --- a case is inserted before one, and is of its level
        await chooseCase(operator, '05');
        await operator.menu('Edit', 'insertCase');
        await operator.fillAll([['W_LINE', '4'], ['W_NAME', 'ADA'], ['C_NAME[1]', '']]);
        await listed(operator);
        await chooseCase(operator, '007');
        await operator.menu('Edit', 'insertCase');
        await operator.fillAll([['HH_ID', '6'], ['HH_HEAD', 'HUGO'], ['P_NAME[1]', '']]);
        assert.deepEqual(( await listed(operator) ).cases, ['Household: 006', 'Household: 007', 'Woman: 04', 'Woman: 05']);

        // --- a woman is modified
        await chooseCase(operator, '05');
        await operator.menu('Mode', 'modifyCase');
        await operator.fillAll([['W_LINE', ''], ['W_NAME', 'EVE'], ['C_NAME[1]', ''], ['C_AGE[1]', ''], ['C_NAME[2]', '']]);
        await listed(operator);

        // --- and one is left before it is complete, and goes on there
        await add('Woman');
        await operator.fillAll([['W_LINE', '8'], ['W_NAME', 'LEA'], ['C_NAME[1]', 'NINA']]);
        await operator.at('C_AGE[1]');
        await page.press('Escape');
        await answerStop(operator, 'Partial Save');
        assert.deepEqual(( await listed(operator) ).cases, ['Household: 006', 'Household: 007', 'Woman: 04', 'Woman: 05', '◐ Woman: 08']);
        await chooseCase(operator, '08');
        await operator.menu('Mode', 'modifyCase');
        await operator.choose('Yes');
        await operator.fillAll([['C_AGE[1]', '2'], ['C_NAME[2]', '']]);
        assert.deepEqual(( await listed(operator) ).cases, ['Household: 006', 'Household: 007', 'Woman: 04', 'Woman: 05', 'Woman: 08']);

        // (in the order of the file: each one that was inserted is before the one that was chosen)
        assert.deepEqual(householdsOf(await operator.stored('LevelsIndependent')), [
            { women: ['4 ADA'] }, { women: ['5 EVE FRED 9'] },
            { household: '6 HUGO', persons: [], women: [] }, { household: '7 GIL', persons: ['GIL 50'], women: [] },
            { women: ['8 LEA NINA 2'] }
        ]);

        operator.assertNothingElse();
    },

    async sync() {
        const { operator, csweb } = await enterWithCsweb('sync', { gets: true });

        /** The cases that have arrived since the last time: the number and the head. */
        const arrived = () => csweb.given.splice(0).map(({ key, HOUSE_LEVEL }) => `${key} ${HOUSE_LEVEL.HOUSE_REC[0].HH_HEAD.code}`).sort();

        // --- an operator who does not know the password leaves the window, and nothing is sent
        await enterHousehold(operator, 1, 'ANA');
        await operator.menu('File', 'sync');
        await windowWithKeyboard(operator, 'the window for signing in', /^Sign in/);
        await operator.page.press('Escape');
        assert.equal(( await listed(operator) ).status, 'The synchronization did not finish.');
        assert.deepEqual(arrived(), []);

        // --- one who does signs in, with the second attempt, and the case is sent
        await operator.menu('File', 'sync');

        const { inputs } = await windowWithKeyboard(operator, 'the window for signing in',
                                                    /^Sign in http:\/\/localhost:\d+\/csweb\/api\/ User name Password OK Cancel$/);

        assert.deepEqual(inputs.map(({ type }) => type), ['text', 'password']);
        await signIn(operator, 'wrong');
        await windowWithKeyboard(operator, 'the window for signing in again', /^Sign in The user name or the password is not right\. /);
        await signIn(operator, 'right');
        assert.equal(( await listed(operator) ).status, 'The synchronization is done.');
        assert.deepEqual(arrived(), ['001 ANA']);

        // --- nobody has to sign in again, and nothing is sent twice
        assert.deepEqual(await synchronize(operator), DONE);
        assert.deepEqual(arrived(), []);

        // --- only what is new is sent, and what was changed
        await enterHousehold(operator, 2, 'BIA');
        await enterHousehold(operator, 3, 'CID');
        await synchronize(operator);
        assert.deepEqual(arrived(), ['002 BIA', '003 CID']);
        await chooseCase(operator, '002', { count: 2 });
        await operator.fillAll([['HH_ID', ''], ['HH_HEAD', 'BEA'], ['P_NAME[1]', '']]);
        await operator.choose('No');
        await listed(operator);
        await synchronize(operator);

        const [changed] = csweb.given;

        assert.deepEqual(arrived(), ['002 BEA']);

        // --- a case of another operator comes from the server, and is in the list at once
        csweb.has = [{
            ...changed, key: '004', uuid: '00000000-0000-4000-8000-000000000004', clock: [{ deviceId: 'another', revision: 1 }],
            HOUSE_LEVEL: { ...changed.HOUSE_LEVEL, HH_ID: { code: 4 }, HOUSE_REC: [{ HH_HEAD: { code: 'EVA' } }] }
        }];
        await synchronize(operator);
        assert.deepEqual(( await operator.state() ).cases, ['001', '002', '003', '004']);
        assert.deepEqual(householdsOf(await operator.stored('sync', 'Levels Data.csdb')).map(({ household }) => household), ['1 ANA', '2 BEA', '3 CID', '4 EVA']);

        operator.assertNothingElse(/401 .*\/csweb\/api\/token$|status of 401 .*\/csweb\/api\/token$/);
    },

    async failing() {
        const { operator, csweb } = await enterWithCsweb('failing');
        const arrived = () => csweb.given.splice(0).map(({ key }) => key);
        const NOT_FINISHED = 'The synchronization did not finish.';

        await enterHousehold(operator, 1, 'ANA');

        // --- the server takes no cases
        csweb.instead = (path, response, json) => path.endsWith('/cases') && ( json(500, { code: 'error', message: 'The database is locked' }), true );

        const locked = await synchronize(operator);

        assert.match(String(locked.told), /Error connecting to sync service: The database is locked/);
        assert.equal(locked.status, NOT_FINISHED);

        // --- it cannot be reached any more
        csweb.instead = (path, response) => ( response.destroy(), true );

        const gone = await synchronize(operator);

        assert.match(String(gone.told), /Synchronization error: /);
        assert.equal(gone.status, NOT_FINISHED);

        // --- the connection breaks off while the case is sent: it is tried again at once, and then the case has been sent
        let attempts = 0;

        csweb.instead = (path, response) => path.endsWith('/cases') && ++attempts === 1 && ( response.destroy(), true );
        assert.deepEqual(await synchronize(operator), DONE);
        assert.deepEqual(arrived(), ['001']);

        // --- it does not answer: the operator does not have to wait
        await enterHousehold(operator, 2, 'BIA');
        csweb.instead = path => path.endsWith('/cases');
        await operator.menu('File', 'sync');
        await windowWithKeyboard(operator, 'the progress window', /^CSEntry .* Cancel$/);
        await operator.press('.cs-progress', 'Cancel');
        assert.equal(( await synchronized(operator) ).status, NOT_FINISHED);

        // --- and the next time everything is sent
        csweb.instead = null;
        assert.deepEqual(await synchronize(operator), DONE);
        assert.deepEqual(arrived(), ['002']);
        assert.deepEqual(( await operator.state() ).cases, ['001', '002']);

        operator.assertNothingElse(/\/csweb\/api\//);
    },

    async signing() {
        const { operator, csweb } = await enterWithCsweb('signing');

        await enterHousehold(operator, 1, 'ANA');
        assert.deepEqual(await synchronize(operator), { ...DONE, asked: 1 }, 'the first time');

        // --- the token becomes too old while the cases are sent, and the server gives another one for it
        await enterHousehold(operator, 2, 'BIA');
        csweb.instead = path => {
            if( path.endsWith('/cases') ) {
                csweb.token = null;
                csweb.instead = null;
            }

            return false;
        };
        assert.deepEqual(await synchronize(operator), DONE, 'when the token becomes too old while the cases are sent');

        // --- the server gives no other one
        await enterHousehold(operator, 3, 'CID');
        csweb.token = null;
        csweb.refusal = 400;
        assert.deepEqual(await synchronize(operator), { ...DONE, asked: 1 }, 'when there is no other token for the old one');

        // --- the token was too old from the beginning, as after a pause of some hours, and there is another one for it
        await enterHousehold(operator, 4, 'DORA');
        csweb.token = null;
        csweb.refusal = null;
        assert.deepEqual(await synchronize(operator), DONE, 'when the token is too old from the beginning');

        // --- the server is out of order, and says so, or cannot be reached: a password would not help
        for( const [instead, when, says] of [
            [( path, response, json ) => ( json(500, { code: 'error', message: 'Out of order' }), true ), 'when the server is out of order', /Synchronization error: Out of order\. \(500\)/],
            [( path, response ) => ( response.destroy(), true ), 'when the server cannot be reached', /Synchronization error: /]
        ] ) {
            csweb.instead = instead;

            const { asked, told } = await synchronize(operator);

            assert.match(String(told), says, `what the operator is told ${when}`);
            assert.equal(asked, 0, `how often the operator has to sign in ${when}`);
        }

        // --- a server refuses the old token as it does a wrong password
        csweb.instead = null;
        await enterHousehold(operator, 5, 'EDU');
        csweb.token = null;
        csweb.refusal = 401;
        assert.deepEqual(await synchronize(operator), { ...DONE, asked: 1 }, 'when the old token is refused like a wrong password');

        assert.deepEqual(csweb.given.map(({ key }) => key), ['001', '002', '003', '004', '005'], 'the cases that the server has got');

        operator.assertNothingElse(/\/csweb\/api\//);
    },

    async keys() {
        const operator = await suite.enter('keys', 'Kinds');
        const { page } = operator;

        const lineWithKeyboard = () => operator.evaluate(`${DIALOG_FRAME}.contentDocument.activeElement.innerText.trim()`);

        /** Goes to a line of a list with the arrow keys, as somebody does who looks where the mark is. */
        const arrowTo = text => async () => {
            for( let presses = 0; presses < 10; ++presses ) {
                await page.press('ArrowDown');

                if( await lineWithKeyboard() === text )
                    return;
            }

            assert.fail(`the arrow keys do not come to "${text}"`);
        };

        await goToWhat(operator);

        // --- each window is answered with the keyboard, and logic gets the answer
        for( const [what, pattern, answer, expected] of [
            [1, /^A text/, ['= and more', 'Enter'], '[first and more]'],
            [2, /^A number/, ['=3x4', 'Enter'], '[1234]'],
            [3, /^In capitals/, ['=abc', 'Enter'], '[ABC]'],
            [4, /^A secret/, ['=abc', 'Enter'], '[abc]'],
            [5, /^Several lines/, ['Enter', '=two', 'Tab', 'Enter'], '[one two] 7'],
            [6, /^The towns/, [arrowTo('Mindelo'), 'Enter', 'Enter'], 'show 2'],
            [7, /^Which one\?/, [arrowTo('The second'), 'Enter', 'Enter'], 'accept 2'],
            [8, /Go on\? Yes No Later$/, ['ArrowRight', 'ArrowRight', 'Enter'], 'errmsg 2'],
            [14, /^Choose a place/, [arrowTo('02'), 'Enter', 'Enter'], 'selcase 1 Mindelo'],
            [16, /A message of one button OK$/, ['Enter'], 'errmsg'],
            [17, /A warning OK$/, ['Enter'], 'warning'],
            [18, /^Field Note: T_MEMO/, ['=A note', 'Tab', 'Enter'], '[A note]']
        ] )
            assert.equal(await ask(operator, what, pattern, answer), expected, `what logic got in WHAT ${what}`);

        // (this one takes the first case without asking)
        await operator.fill('WHAT', '19');
        assert.equal(await resultOf(operator), 'selcase 1 Praia');

        // --- and Escape closes it without an answer (the place is then the one that logic has read itself)
        for( const [what, expected] of [
            [1, '[]'], [2, '[]'], [3, '[]'], [4, '[]'], [5, '[] 0'], [6, 'show 0'], [7, 'accept 0'], [14, 'selcase 0 Praia'], [18, '[A note]']
        ] )
            assert.equal(await ask(operator, what, /./, ['Escape']), expected, `what logic got in WHAT ${what} after Escape`);

        // (a question that has no answer for that is asked again)
        const escape = async () => {
            await operator.evaluate(`void ( window.frameBefore = ${DIALOG_FRAME} )`);
            await page.press('Escape');
            await page.waitFor(`![undefined, window.frameBefore].includes(${DIALOG_FRAME})`, { what: 'the question to be asked again' });
            await windowWithKeyboard(operator, 'the question', /Go on\?/);
        };

        assert.equal(await ask(operator, 8, /Go on\?/, [escape, 'Tab', 'Enter']), 'errmsg 1');

        // (nor does Enter answer it when the application names no default: it waits for somebody who has read it. The page of
        // the engine has a quarter of a second to give its keyboard to a button.)
        assert.equal(await ask(operator, 8, /Go on\?/, [() => sleep(400), 'Enter', 'Enter', 'ArrowRight', 'ArrowRight', 'Enter']), 'errmsg 2');

        // --- the first press of the arrow leads to the first line of a list
        for( const [what, line] of [[6, 'Praia'], [14, '01'], [7, 'The first']] ) {
            const isAtLine = async () => assert.equal(await lineWithKeyboard(), line, `the line that the arrow leads to first in WHAT ${what}`);

            await ask(operator, what, /./, ['ArrowDown', isAtLine, 'Escape']);
        }

        operator.assertNothingElse();
    },

    async mouse() {
        const operator = await suite.enter('mouse', 'Kinds');
        const { page } = operator;
        const click = selector => () => clickInPage(operator, selector);

        // (these pages also have hidden copies of what they show)
        const clickOn = text => () => page.clickElement(`[...${DIALOG_FRAME}.contentDocument.querySelectorAll('button, tr, .my-list-item')]
            .find(element => element.innerText.trim() === '${text}' && element.getClientRects().length > 0)`, { frame: DIALOG_FRAME });

        // (the box of the window has the keyboard before and after this, and nothing in it is marked any more)
        const clickBeside = async () => {
            await page.press('End');
            await page.click(8, 300);
            await windowWithKeyboard(operator, 'the window beside which somebody clicked');
        };

        await goToWhat(operator);

        for( const [what, answer, expected] of [
            [1, ['= and more', click('#okButton')], '[first and more]'],
            [1, [clickBeside, '= and more', 'Enter'], '[first and more]'],
            [1, [click('.btn-close')], '[]'],
            [5, [click('.btn-close')], '[] 0'],

            // (a second click on the same line is OK, too)
            [6, [clickOn('Assomada'), click('#okButton')], 'show 3'],
            [6, [clickOn('Assomada'), clickOn('Praia'), clickOn('Praia')], 'show 1'],
            [6, [click('#cancelButton')], 'show 0'],
            [7, [clickOn('The first'), clickOn('The third'), click('#okButton')], 'accept 3'],
            [7, [clickOn('The first'), clickOn('The first')], 'accept 1'],
            [7, [click('#cancelButton')], 'accept 0'],
            [8, [clickOn('Later')], 'errmsg 3'],
            [14, [clickOn('02'), clickOn('02')], 'selcase 1 Mindelo'],
            [14, [clickOn('01'), click('#okButton')], 'selcase 1 Praia'],
            [14, [clickOn('02'), click('#cancelButton')], 'selcase 0 Praia'],
            [16, [clickOn('OK')], 'errmsg'],
            [18, ['=A note', clickOn('OK')], '[A note]'],
            [18, ['= not kept', click('.btn-close')], '[A note]']
        ] )
            assert.equal(await ask(operator, what, /./, answer), expected, `what logic got in WHAT ${what}`);

        operator.assertNothingElse();
    },

    async plain() {
        const server = await suite.serve();
        const operator = await suite.operator('plain', { flags: FLAGS_FOR_OTHER_NAME });
        const { page } = operator;

        await operator.open(server.url.replace('localhost', OTHER_NAME));
        await operator.install('Kinds');
        await operator.start('Kinds');
        await goToWhat(operator);

        // --- what logic asks is asked in the page's own windows, and logic gets the answer
        const isSecret = async () => assert.deepEqual(( await operator.window('the secret') ).inputs, [{ type: 'password', value: 'abc' }]);

        for( const [what, pattern, answer, expected] of [
            [1, /^A text OK Cancel$/, ['=abc', 'Enter'], '[abc]'],
            [2, /^A number OK Cancel$/, ['=3x4', 'Enter'], '[34]'],
            [3, /^In capitals OK Cancel$/, ['=abc', 'Enter'], '[ABC]'],
            [4, /^A secret OK Cancel$/, ['=abc', isSecret, 'Enter'], '[abc]'],
            [5, /^Several lines OK Cancel$/, ['=one', 'Enter', '=two', 'Tab', 'Enter'], '[one two] 7'],
            [6, /^The towns Praia Mindelo Assomada OK Cancel$/, ['End', 'Enter'], 'show 3'],
            [7, /^Which one\? The first The second The third OK Cancel$/, ['ArrowDown', 'ArrowDown', 'Enter'], 'accept 2'],

            // (logic names no default: Enter does nothing before the operator has gone to a button)
            [8, /Go on\? Yes No Later$/, ['Enter', 'Enter', 'Tab', 'Tab', 'Enter'], 'errmsg 2'],
            [14, /^Choose a place Key 01 02 03 OK Cancel$/, ['ArrowUp', 'ArrowUp', 'Enter'], 'selcase 1 Mindelo'],
            [16, /A message of one button OK$/, ['Enter'], 'errmsg'],
            [17, /A warning OK$/, ['Enter'], 'warning'],
            [18, /^Field Note: T_MEMO OK Cancel$/, ['=A note', 'Enter', '=of two', 'Tab', 'Enter'], '[A note of two]'],
            [18, /^Field Note: T_MEMO OK Cancel$/, ['End', '= lines', 'Tab', 'Enter'], '[A note of two lines]']
        ] )
            assert.equal(await ask(operator, what, pattern, answer), expected, `what logic got in WHAT ${what}`);

        // (this one takes the first case without asking)
        await operator.fill('WHAT', '19');
        assert.equal(await resultOf(operator), 'selcase 1 Praia');

        // --- with the mouse, and without an answer
        for( const [what, answer, expected] of [
            [1, [() => operator.choose('OK')], '[first]'],
            [1, [() => operator.choose('Cancel')], '[]'],
            [2, ['Escape'], '[]'],
            [6, [() => operator.choose('Mindelo'), () => operator.choose('OK')], 'show 2'],
            [6, ['Escape'], 'show 0'],
            [7, [() => operator.choose('The first'), () => operator.choose('Cancel')], 'accept 0'],
            [8, [() => operator.choose('Later')], 'errmsg 3'],
            [8, ['Escape', 'Tab', 'Tab', 'Tab', 'Enter'], 'errmsg 3'],

            // (as in a message box of Windows: the arrow keys go round the buttons, and a letter presses the button that begins with it,
            // once one of them has the keyboard; but a message that only says something is still there when the operator, who types on,
            // looks up)
            [8, ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Enter'], 'errmsg 3'],
            [8, ['ArrowLeft', 'Enter'], 'errmsg 3'],
            [8, ['=nl', 'ArrowRight', '=xn'], 'errmsg 2'],
            [16, ['=ok', () => operator.window('the message, while somebody types on', /A message of one button OK$/), 'Escape'], 'errmsg'],
            [14, [() => page.clickElement(`${ROOT}.querySelectorAll('.cs-overlay tr.item')[0]`, { count: 2 })], 'selcase 1 Praia'],
            [18, ['=not kept', 'Escape'], '[A note of two lines]']
        ] )
            assert.equal(await ask(operator, what, /./, answer), expected, `what logic got in WHAT ${what}`);

        // --- what only the pages of the engine can show is not shown, and the operator is told why
        assert.equal(await ask(operator, 12, NO_PAGES, ['Enter']), 'view 1');
        await operator.menu('Edit', 'reviewNotes');
        await operator.waitFor(current => /^The list of the notes cannot be shown here/.test(current.status), 'why the list of the notes is not shown');
        await operator.at('WHAT');
        await page.press('Escape');
        await answerStop(operator, 'Partial Save');
        await listed(operator);
        await operator.menu('Navigation', 'firstCase');
        await operator.menu('Mode', 'viewCase');
        await windowWithKeyboard(operator, 'why the case cannot be shown', NO_PAGES);
        await page.press('Enter');
        await listed(operator);

        // --- the question about a value out of range has the keyboard on "No", as everywhere: who types on has not accepted the value
        await change(operator, 'Numbers', server.url.replace('localhost', OTHER_NAME));
        await operator.start('Numbers');
        await operator.menu('Mode', 'addCase');
        await operator.fill('HOUSE', '');
        await operator.at('SEX');
        await page.type('7');
        await windowWithKeyboard(operator, 'the question about the value', /Out of range! Accept this value for SEX\? Yes No$/);
        await page.press('Enter');
        assert.equal(( await rests(operator) ).place, 'SEX[1]', 'where the operator is after the Enter key, which says "No"');

        operator.assertNothingElse(NO_WORKER);
    },

    async device() {
        const { operator, open } = await installStartFiles('device', { Named: ['OperatorID=55'] }, { application: 'Capture', host: OTHER_NAME });
        const { page } = operator;

        const WINDOWS = {
            PHOTO_RESULT: /^Photo Photograph the house OK Cancel$/, SIGNATURE_RESULT: /^Signature Sign here Clear OK Cancel$/,
            BARCODE_RESULT: /^Barcode Scan the barcode of the house OK Cancel$/, DOCUMENT_RESULT: /^Select a document Choose the file\. OK Cancel$/
        };

        /**
         * Goes through a case, and gives it up at its end.
         * @param {object} answers what the operator does in the windows that want something from the device, by the field that gets it. The
         *        others are left with Escape
         * @returns {Promise<string[]>} what logic has got from them, and who the operator is for it
         */
        const enterVisit = async (answers = { }) => {
            await operator.menu('Mode', 'addCase');
            await operator.fill('VISIT_ID', '1');

            for( const [place, pattern] of Object.entries(WINDOWS) ) {
                await windowWithKeyboard(operator, `the window before ${place}`, pattern);
                await ( answers[place] ?? ( () => page.press('Escape') ) )();
                await operator.fill(place, '');
            }

            await operator.fill('POSITION_RESULT', '');
            await operator.at('DEVICE_RESULT');

            const boxes = await operator.boxes();

            await page.press('Escape');
            await answerStop(operator, 'Discard Changes');
            await listed(operator);
            await operator.leave();

            return [...Object.keys(WINDOWS).map(place => boxes[place]), boxes.DEVICE_RESULT.replace(/^.*operator ?/, '')];
        };

        // --- the operator is asked who they are, and nothing is opened without an answer
        await open('Capture');
        await windowWithKeyboard(operator, 'the question for the operator ID', /^Operator ID Enter your operator ID\. OK Cancel$/);
        await page.press('Escape');
        await operator.library();
        await open('Capture');
        await windowWithKeyboard(operator, 'the question for the operator ID', /^Operator ID/);
        await page.type('77');
        await page.press('Enter');
        await operator.toList();
        assert.deepEqual(await enterVisit(), ['no photo', 'no signature', '', '', '77'], 'what logic gets when every window is left');

        // --- nobody is asked when the start file says it. An empty answer is none, nor is a signature that was cleared
        const sign = async () => {
            const { x, y } = await page.locate(`${ROOT}.querySelector('.cs-overlay canvas')`);

            await page.drag([[x - 60, y - 20], [x, y + 20], [x + 60, y - 20]]);
        };

        await open('Named');
        await operator.toList();
        assert.deepEqual(await enterVisit({
            PHOTO_RESULT: () => page.press('Enter'),
            SIGNATURE_RESULT: async () => {
                await sign();
                await operator.choose('Clear');
                await operator.choose('OK');
                await operator.at('SIGNATURE_RESULT');
                assert.equal(( await operator.field() ).shown, 'no signature', 'what logic gets of a signature that was cleared');
                await operator.menu('Navigation', 'previousField');
                await operator.fill('PHOTO_RESULT', '');
                await windowWithKeyboard(operator, 'the window for the signature', WINDOWS.SIGNATURE_RESULT);
                await sign();
                await operator.choose('OK');
            },
            BARCODE_RESULT: async () => {
                await page.type('4006381333931');
                await page.press('Enter');
            }
        }), ['no photo', 'signature 560 x 220', '4006381333931', '', '55'], 'what logic gets when the windows are answered');

        operator.assertNothingElse(NO_WORKER);
    },

    async choices() {
        const server = await suite.serve();
        const operator = await suite.operator('choices', { flags: FLAGS_FOR_OTHER_NAME });
        const { page } = operator;

        /** The answers beside the field, when the page has done what the operator wanted. */
        const responses = async () => {
            await rests(operator);

            return ( await operator.field() ).responses;
        };

        const choose = label => page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses .row')].find(row => row.innerText.includes('${label}'))`);

        /** Begins a case, and goes on to the list of the places, which are the cases of another data file. */
        const goToList = async () => {
            await operator.menu('Mode', 'addCase');
            await operator.fill('CH_ID', '1');
            await operator.at('INCOME');
            assert.equal(await responses(), '0 - 1000 Up to 1000 5000 More');

            // (what the operator has typed until then stays, and the list marks what it means)
            await page.type('12');
            await operator.menu('View', 'showRefusals');
            assert.equal(await responses(), '● 0 - 1000 Up to 1000 5000 More 9999 Does not say');
            assert.equal(( await operator.field() ).shown, '12');

            // (a chosen answer goes on, beside a box and with radio buttons)
            await choose('Does not say');
            await operator.at('CONTENT');
            assert.equal(await responses(), '1 Yes 2 No');
            await operator.menu('View', 'showRefusals');
            assert.equal(await responses(), '1 Yes 2 No 9 Does not say');
            await choose('Does not say');
        };

        /** Marks places in the list; returns what logic has got: how many, and their names. Goes back to the field before, and to the list again. */
        const mark = async steps => {
            await windowWithKeyboard(operator, 'the list of the places', /^Choose the places Key PLACE_NAME 01 Praia 02 Mindelo 03 Assomada/);

            for( const step of steps )
                await ( typeof step === 'function' ? step() : page.press(step) );

            await operator.at('CHOSEN');

            const { CHOSEN } = await operator.boxes();

            await operator.menu('Navigation', 'previousField');
            await operator.at('CONTENT');
            await page.press('Enter');

            return CHOSEN;
        };

        // --- in the page of the engine
        const click = selector => () => clickInPage(operator, selector);

        await operator.open(server.url);
        await operator.install('Choices');
        await operator.start('Choices');
        await goToList();

        assert.equal(await mark([click('#r0'), click('#r1'), click('#r2'), click('#r1'), click('#okButton')]), '2: Praia Assomada');
        assert.equal(await mark(['ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter', 'Tab', 'Enter']), '2: Mindelo Assomada');
        assert.equal(await mark([click('#selectAllCheckbox'), click('#okButton')]), '3: Praia Mindelo Assomada');
        assert.equal(await mark([click('#r1'), 'Escape']), '0:');

        // --- and in the one that the page has at a plain http address: the arrow keys go to a line, and the space bar marks it or takes it back
        const row = position => () => page.clickElement(`${ROOT}.querySelectorAll('.cs-overlay tr.item')[${position}]`);

        await operator.open(server.url.replace('localhost', OTHER_NAME));
        await operator.install('Choices');
        await operator.start('Choices');
        await goToList();

        assert.equal(await mark(['End', ' ', 'ArrowUp', ' ', 'Home', ' ', 'ArrowDown', ' ', 'Enter']), '2: Praia Assomada');
        assert.equal(await mark([row(2), row(0), row(1), row(0), () => operator.choose('OK')]), '2: Mindelo Assomada');
        assert.equal(await mark([row(1), 'Escape']), '0:');

        operator.assertNothingElse(NO_WORKER);
    },

    async password() {
        const server = await suite.serve();
        const operator = await suite.operator('password');
        const { page } = operator;

        // (the ending of the file says that it is encrypted)
        const startFile = fs.readFileSync(path.join(fixturesDirectory, 'Keep', 'Keep.pff'), 'utf8').replace('Keep Data.csdb', 'Secret.csdbe');

        suite.offer('Keep', { as: 'Secret', files: { 'Keep.pff': startFile } });
        await operator.open(server.url);
        await operator.install('Secret');

        const NEW = /^Password for: Keep Enter a new password for the file Secret\.csdbe\. .*: Password: Reenter password: OK Cancel$/;
        const KNOWN = /^Password for: Keep Enter the password previously used to encrypt the file Secret\.csdbe: Password: OK Cancel$/;

        /** Opens an application, which asks for something first. */
        const open = async (application, pattern) => {
            await page.clickElement(operator.card(application, 'Open'));

            return windowWithKeyboard(operator, 'the question before the application is open', pattern);
        };

        // --- without a password nothing is opened, and the operator is told so
        await open('Secret', NEW);
        await page.press('Escape');
        await windowWithKeyboard(operator, 'why nothing is opened', /No valid password specified for the file Secret\.csdbe/);
        await page.press('Enter');
        await operator.library();

        // --- nobody can read what they type, and so a new password is typed twice: with a slip of the finger in it, the file could never be read again
        const { inputs } = await open('Secret', NEW);

        assert.deepEqual(inputs.map(({ type }) => type), ['password', 'password']);
        await page.type('abcd');
        await page.press('Enter');
        await page.type('abcx');
        await page.press('Enter');
        await operator.window('that the second one is another one', /The two passwords are not the same\. OK Cancel$/);
        await page.press('Backspace');
        await page.type('d');
        await operator.window('that they are the same', NEW);
        await page.press('Enter');
        await operator.toList();
        await operator.enterCase(1, 'one');

        // --- at the next visit there is one box, and the operator is asked until it is the right one
        await operator.loadAgain();
        await operator.library();
        await open('Secret', KNOWN);
        await page.type('abcx');
        await page.press('Enter');
        await windowWithKeyboard(operator, 'that the password is wrong', /The password is invalid/);
        await page.press('Enter');
        await windowWithKeyboard(operator, 'the question for the password', KNOWN);
        await page.type('abcd');
        await page.press('Enter');
        assert.deepEqual(( await listed(operator) ).cases, ['001']);

        // --- another application asks who the operator is: nobody has to answer, but then it does not open, and says why
        await change(operator, 'Capture', server.url);
        await open('Capture', /^Operator ID/);
        await page.press('Escape');
        await windowWithKeyboard(operator, 'why the application does not open', /You cannot run the application without entering an operator ID\. OK$/);
        await page.press('Enter');
        await operator.library();

        // (an empty answer is none: the window stays, and the application opens when something has been typed there)
        await open('Capture', /^Operator ID/);
        await page.press('Enter');
        await page.type('77');
        await page.press('Enter');
        assert.deepEqual(( await operator.toList() ).cases, []);

        operator.assertNothingElse();
    },

    async windows() {
        const operator = await suite.enter('windows', 'Keep');
        const { page } = operator;

        /** The lines of a list that are chosen. */
        const marked = () => operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-overlay tr.item.selected')].map(row => row.innerText.trim())`);

        /** What has the keyboard in a window: the text of a button, or the kind of the element. */
        const keyboard = () => operator.evaluate(`(({ innerText, localName }) => ( localName === 'button' ) ? innerText : localName)(${ROOT}.activeElement)`);

        /** Clicks on the text of the window, and on the page beside it: the window has the keyboard again a moment later. */
        const clickAround = async () => {
            await page.clickElement(`${ROOT}.querySelector('.cs-overlay .title')`);
            await windowWithKeyboard(operator, 'the window whose text was clicked on');
            await page.click(8, 300);
            await windowWithKeyboard(operator, 'the window beside which somebody clicked');
        };

        const askToStop = async () => {
            await page.press('Escape');
            await windowWithKeyboard(operator, 'the question what becomes of the case', /^Stop Adding\? Partial Save Discard Changes Cancel OK Cancel$/);
        };

        await operator.beginCase(1);

        // --- the question at the end is a list: the keys choose, and Enter is OK, but not before something is chosen
        await askToStop();
        await page.press('Enter');

        for( const [key, line] of [
            ['End', 'Cancel'], ['Home', 'Partial Save'], ['ArrowDown', 'Discard Changes'], ['PageDown', 'Cancel'], ['ArrowDown', 'Cancel'],
            ['PageUp', 'Partial Save'], ['ArrowUp', 'Partial Save'], ['End', 'Cancel']
        ] ) {
            await page.press(key);
            assert.deepEqual(await marked(), [line], `the line that is chosen after ${key}`);
        }

        await page.press('Enter');
        await operator.at('KEEP_TEXT');

        // --- Escape is the answer that nothing is to be done
        await askToStop();
        await page.press('ArrowDown');
        await page.press('Escape');
        await operator.at('KEEP_TEXT');

        // --- a click that means nothing does not take the keyboard away from the window
        await askToStop();
        await clickAround();
        await page.press('ArrowDown');
        assert.deepEqual(await marked(), ['Partial Save']);
        await page.press('Enter');
        assert.deepEqual(( await listed(operator) ).cases, ['◐ 001']);

        // --- Enter is for the button that has the keyboard: with Cancel nothing is looked for
        await operator.enterCase(2, 'two');
        assert.equal(await chosen(operator), '002');
        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case/);
        await page.type('001');

        for( const key of ['Tab', 'Tab', 'Enter'] )
            await page.press(key);

        await listed(operator);
        assert.equal(await chosen(operator), '002');

        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case/);
        await page.type('0');
        await clickAround();
        await page.type('1');

        // --- Tab goes round in the window, in both directions
        for( const [modifiers, expected] of [[0, 'OK'], [0, 'Cancel'], [0, 'input'], [SHIFT, 'Cancel'], [SHIFT, 'OK'], [SHIFT, 'input']] ) {
            await page.press('Tab', modifiers);
            assert.equal(await keyboard(), expected);
        }

        await page.press('Enter');
        await listed(operator);
        assert.equal(await chosen(operator), '◐ 001');

        // --- the keys of an input method are not for the window: Enter takes what the method proposes, and Escape gives it up
        await operator.menu('Edit', 'findCase');
        await windowWithKeyboard(operator, 'the window for finding a case', /^Find Case/);
        await page.compose(['n', 'に'], { commit: false });

        for( const key of ['Enter', 'Escape'] )
            await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });

        await page.compose(['に']);
        assert.deepEqual(( await operator.window('the window for finding a case') ).inputs, [{ type: 'text', value: 'に' }]);
        await page.press('Escape');
        await listed(operator);

        // --- a button that has the keyboard is the one that Enter presses; the keyboard is in the list afterwards
        await operator.menu('Edit', 'deleteCase');
        await windowWithKeyboard(operator, 'the question before a case is deleted', /^Delete Case/);
        await clickAround();
        await page.press('Enter');
        assert.deepEqual(( await listed(operator) ).cases, ['◐ 001', '002']);
        await operator.menu('Help', 'about');
        await windowWithKeyboard(operator, 'the window about CSEntry Web', /^About CSEntry Web/);

        // (nothing behind a window can be used)
        await page.clickElement(`${ROOT}.querySelector('.cs-case')`, { count: 2 });
        await windowWithKeyboard(operator, 'the window about CSEntry Web', /^About CSEntry Web/);
        await page.press('Enter');
        await listed(operator);
        await page.press('Enter');

        // (Yes has the keyboard, and Escape is no answer)
        for( const [key, place] of [['Enter', 'KEEP_TEXT'], ['n', 'KEEP_ID']] ) {
            await windowWithKeyboard(operator, 'the question where to go on', WHERE_TO_GO_ON);
            await page.press('Escape');
            await windowWithKeyboard(operator, 'the question where to go on', WHERE_TO_GO_ON);
            await page.press(key);
            await operator.at(place);
            await page.press('Escape');
            await listed(operator);
            await page.press('Enter');
        }

        await operator.choose('No');
        await operator.at('KEEP_ID');

        operator.assertNothingElse();
    },

    async progress() {
        const operator = await suite.enter('progress', 'Kinds');
        const { page, server } = operator;

        // a CSWeb that lets everybody in, and then waits until the part has it answer
        let answer;

        server.answerInstead = (request, response) => {
            if( !request.url.startsWith('/csweb/') )
                return false;

            const json = value => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));

            if( request.url.endsWith('/token') )
                json(SIGNED_IN);

            else
                answer = () => json({ deviceId: 'pretended', apiVersion: 3 });

            return true;
        };

        /** Has logic connect, and waits for the window that says so, and until the server has been asked. */
        const connect = async () => {
            answer = null;
            await operator.fill('WHAT', '13');

            // (the first time the operator signs in, in a window that comes over the one that says that logic connects)
            await operator.waitFor(current => answer !== null || /^Sign in/.test(current.dialog), 'the server to be asked, or the operator who they are');

            if( answer === null ) {
                await windowWithKeyboard(operator, 'the window for signing in', /^Sign in/);
                await signIn(operator, 'right');
            }

            await windowWithKeyboard(operator, 'the progress window', /^CSEntry Connecting to .* Cancel$/);
            await operator.waitFor(() => answer !== null, 'the server to be asked');
        };

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['KIND_ID', '1'], ...BEFORE_WHAT.slice(0, -1), ['T_MEMO', `${server.url}csweb/api`]]);

        // --- the keys that were meant for the next field do nothing there, and do not cancel; the case goes on when the server has answered
        await connect();
        await page.press('Enter');
        await page.type('7');
        assert.match(( await operator.state() ).dialog, /^CSEntry Connecting to /);
        answer();
        assert.equal(await resultOf(operator), 'sync 1');

        // --- the operator does not have to wait: with Tab and Enter, and with Escape
        for( const keys of [['Tab', 'Enter'], ['Escape']] ) {
            await connect();

            for( const key of keys )
                await page.press(key);

            assert.equal(await resultOf(operator), 'sync 0', `what logic was told after ${keys.join(' and ')}`);
        }

        // --- what is typed before a window of logic comes is neither for the window nor for the field after it
        const answerWith = text => async () => {
            await page.type(text);
            await page.press('Enter');
        };

        await whileEngineWorks(operator, answerWith('1'), answerWith('7'));
        await windowWithKeyboard(operator, 'the question of logic', /^A text/);
        await page.press('Enter');
        assert.equal(await resultOf(operator), '[first]');

        // (and a menu that was opened meanwhile does not stay open over it)
        await whileEngineWorks(operator, answerWith('1'), () => page.clickElement(menuOf('View')));
        await windowWithKeyboard(operator, 'the question of logic', /^A text/);
        assert.deepEqual(await openMenus(operator), [], 'the menus that are open beside the window');
        await page.press('Enter');
        assert.equal(await resultOf(operator), '[first]');

        operator.assertNothingElse(/\/csweb\/api\//);
    },

    async recording() {
        const operator = await suite.enter('recording', 'Kinds', { as: 'Recording', files: { 'sound.wav': soundOf(60) }, flags: ['--mute-audio'] });
        const { page } = operator;
        const PLAYER = `${ROOT}.querySelector('.cs-recording audio')`;

        /** Has logic play the recording, and waits until something of it was heard. */
        const listen = async () => {
            await operator.fill('WHAT', '21');
            await windowWithKeyboard(operator, 'the recording', /^Recording Listen to the text of the consent Close \(Esc\)$/);
            await page.waitFor(`${PLAYER}.currentTime > 0`, { what: 'the recording to be heard' });
            await operator.evaluate(`void ( window.recording = ${PLAYER} )`);
        };

        /** The case has gone on, and nothing is heard any more. */
        const isOver = async how => {
            assert.equal(await resultOf(operator), 'played', how);
            assert.equal(await operator.evaluate('window.recording.paused'), true, `the recording is silent when ${how}`);
        };

        const isPaused = value => page.waitFor(`${PLAYER}.paused === ${value}`, { what: `the recording to be ${value ? 'stopped' : 'heard again'}` });

        await goToWhat(operator);

        // --- the window closes by itself at the end (the operator has gone near to it in the player)
        await listen();
        await operator.evaluate(`void ( ${PLAYER}.currentTime = 59.5 )`);
        await isOver('it came to its end');

        // --- the operator has heard enough
        await listen();
        await operator.press('.cs-recording', 'Close (Esc)');
        await isOver('it was closed with the mouse');
        await listen();
        await page.press('Escape');
        await isOver('it was closed with Escape');

        // --- with the keyboard: an Enter that was meant for a field does not close it; the player stops and goes on, and can be left
        await listen();
        await page.press('Enter');
        await page.press('Tab');
        await page.waitFor(`${ROOT}.activeElement === ${PLAYER}`, { what: 'the keyboard to be in the player' });
        await page.press(' ');
        await isPaused(true);
        await page.press(' ');
        await isPaused(false);

        for( let presses = 0; presses < 12 && !( await operator.evaluate(`${ROOT}.activeElement.localName === 'button'`) ); ++presses )
            await page.press('Tab');

        await page.press('Enter');
        await isOver('it was closed with the keyboard');

        // --- the browser stops it (for a call, or because somebody pressed the button of a headset): it can be closed then
        await listen();
        await operator.evaluate(`void ${PLAYER}.pause()`);
        await isPaused(true);
        await page.press('Escape');
        await isOver('the browser had stopped it');

        // --- the file is damaged: the operator is told, and the case goes on
        await operator.evaluate(`void ${VIEW}.session.FS.writeFile('/CSPro/csentry/Recording/sound.wav', new Uint8Array(4000))`);
        await operator.fill('WHAT', '21');
        await windowWithKeyboard(operator, 'why nothing is heard', /Failed to play audio/);
        await page.press('Enter');
        assert.equal(await resultOf(operator), 'played');

        operator.assertNothingElse();
    },

    async files() {
        const FILES = {
            'Guía nº 1 (100 %).html': '<!DOCTYPE html><meta charset="utf-8"><title>Guía</title><p>La guía</p><img src="a b%25.svg">',
            'a b%.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>',
            'notes.txt': 'The notes: ação, niño',
            'guide.pdf': pdfOf('The guide'),
            'Guía 100 %.docx': 'PK (a document of Word)',
            'table.xlsx': 'PK (a table of Excel)'
        };

        const operator = await suite.enter('files', 'Kinds', { as: 'Files', files: FILES });
        const { page } = operator;
        const downloads = await suite.downloads(page);

        /** Has logic show a file: its name goes into the field before WHAT. */
        const view = async name => {
            await operator.menu('Navigation', 'previousField');
            await operator.fill('T_MEMO', /^http/.test(name) ? name : `./${name}`);
            await operator.fill('WHAT', '23');
        };

        /** Closes the window of a file, which has the name of the file. */
        const closeWindowOf = async name => {
            const title = await operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-overlay')].pop().querySelector('.title').innerText`);

            assert.equal(title.replace(/\s*✕$/, ''), name, 'the title of the window');
            await page.clickElement(CLOSE_BUTTON);
            assert.equal(await resultOf(operator), 'view 1');
        };

        await goToWhat(operator);

        // --- what a browser can show is shown: a page with its picture, a text with its accents, a picture, a document
        await view('Guía nº 1 (100 %).html');
        await operator.window('the page', /^La guía$/);
        await page.waitFor(`${DIALOG_FRAME}.contentDocument.images[0].naturalWidth === 20`, { what: 'the picture of the page' });
        await closeWindowOf('Guía nº 1 (100 %).html');

        await view('notes.txt');
        assert.equal(( await operator.window('the text', /The notes/) ).text, 'The notes: ação, niño');
        await closeWindowOf('notes.txt');

        for( const [name, type] of [['a b%.svg', 'image/svg+xml'], ['guide.pdf', 'application/pdf']] ) {
            await view(name);
            await page.waitFor(`${DIALOG_FRAME}?.contentDocument?.contentType === '${type}'`, { what: `the file to be shown as ${type}` });
            await closeWindowOf(name);
        }

        assert.deepEqual(fs.readdirSync(downloads), [], 'nothing of that was downloaded');

        // --- the files of other programs are downloaded, and the operator is told where they are
        for( const name of ['Guía 100 %.docx', 'table.xlsx'] ) {
            await view(name);

            const { text } = await windowWithKeyboard(operator, 'what became of the file', /OK$/);

            assert.equal(text, `${name} ${name} is a file for another program. It was downloaded: open it from the downloads of the browser. OK`);
            await page.press('Enter');
            assert.equal(String(await suite.downloaded(downloads, name)), FILES[name]);
            assert.equal(await resultOf(operator), 'view 1');
        }

        // --- logic is told that there is no such file, and the case goes on
        await view('nothing.html');
        assert.equal(await resultOf(operator), 'view 0');

        // --- a page of another site is shown as well (what it says cannot be seen from here)
        const site = await suite.serve({
            handle: (request, response) => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!DOCTYPE html><title>A site</title><p>Welcome</p>')
        });

        await view(`${site.url}guide`);
        await operator.waitFor(() => site.arrived.includes('GET /guide'), 'the page to be asked for');
        await page.clickElement(CLOSE_BUTTON);
        assert.equal(await resultOf(operator), 'view 1');

        operator.assertNothingElse();
    },

    async pages() {
        const operator = await suite.enter('pages', 'Kinds', {
            as: 'Pages',
            files: {
                // (each of its buttons shows another page, but the last one, which closes it)
                'page.html': `<!DOCTYPE html><title>A page</title><script src="/action-invoker.js"></script><p>The page.</p>
                    <button>Broken</button> <button>Empty</button> <button>Asking</button> <button>Showing</button> <button>Done</button> <span></span>
                    <script>
                        const say = text => document.querySelector('span').textContent = text;

                        for( const button of document.querySelectorAll('button') )
                            button.onclick = () => {
                                const { UI } = new CSProActionInvoker();

                                if( button.textContent === 'Done' )
                                    return UI.closeDialogAsync();

                                say('');

                                if( button.textContent === 'Showing' )
                                    return UI.view({ path: 'Showing.html', inputData: { house: 8 } });

                                UI.showDialogAsync({ path: button.textContent + '.html' })
                                    .then(answer => say('The answer: ' + answer?.house), error => say('It failed: ' + error.message));
                            };
                    </script>`,

                // (an error in its script: it never closes itself)
                'Broken.html': `<!DOCTYPE html><title>A choice</title><script src="/action-invoker.js"></script><p>Which house?</p>
                    <script>new CSProActionInvoker(); JSON.parse('[1, 2');</script>`,
                'Empty.html': '<!DOCTYPE html><title>Nothing</title><p>Without CSPro</p>',
                'Asking.html': `<!DOCTYPE html><title>A choice</title><script src="/action-invoker.js"></script><p>Which house?</p><input value="8"> <button>This one</button>
                    <script>document.querySelector('button').onclick = () => new CSProActionInvoker().UI.closeDialogAsync({ result: { house: Number(document.querySelector('input').value) } });</script>`,
                'Showing.html': `<!DOCTYPE html><title>A house</title><script src="/action-invoker.js"></script><p></p>
                    <script>new CSProActionInvoker().UI.getInputDataAsync().then(data => document.querySelector('p').textContent = 'The house: ' + data?.house);</script>`
            }
        });

        const { page } = operator;
        const show = async () => {
            await operator.fill('WHAT', '10');
            await windowWithKeyboard(operator, 'the page of the application', /^The page\. Broken Empty Asking Showing Done$/);
        };

        const isAllowed = async () => {
            await operator.window('the question whether a page may use CSPro', /^Allow Access\?/);
            await operator.choose('Yes');
        };

        await goToWhat(operator);

        // --- the page has the keyboard; Escape closes it all the same. The keys that load a page again do nothing: a case is open
        const { askedToStay } = operator;

        await show();

        for( const [key, modifiers] of [['F5'], ['F5', CTRL], ['r', CTRL]] )
            await page.press(key, modifiers);

        await page.press('Escape');
        assert.equal(await resultOf(operator), 'viewed');
        assert.equal(operator.askedToStay, askedToStay, 'the browser asks whether to load the page again');

        // --- Tab goes through the page and to the button that closes it, and never to what is behind
        await show();

        /** What has the keyboard ("nowhere": the browser itself, between the last element and the first one). */
        const keyboard = () => operator.evaluate(`(active =>
            ( active === null ) ? 'nowhere' : ( active === ${CLOSE_BUTTON} ) ? 'the button' : active.closest('.cs-overlay') ? 'the page' : 'behind'
        )(${ROOT}.activeElement)`);

        const places = [];

        while( places.length < 12 || ( places.at(-1) !== 'the button' && places.length < 30 ) ) {
            await page.press('Tab');
            places.push(await keyboard());
        }

        assert.deepEqual([...new Set(places)].filter(place => place !== 'nowhere').toSorted(), ['the button', 'the page'], 'where Tab leads to');
        await page.press('Enter');
        assert.equal(await resultOf(operator), 'viewed');

        // --- an operator who makes everything larger to read it finds the button that closes it
        await show();
        await page.send('Emulation.setDeviceMetricsOverride', { width: 911, height: 600, deviceScaleFactor: 1.5, mobile: false });
        await page.waitFor(`innerWidth === 911 && ( ({ top, right }) => top >= 0 && right <= 911 )(${CLOSE_BUTTON}.getBoundingClientRect())`,
                           { what: 'the button to be in the window' });
        await page.clickElement(CLOSE_BUTTON);
        assert.equal(await resultOf(operator), 'viewed');
        await page.send('Emulation.clearDeviceMetricsOverride');

        // --- a page that wants to use CSPro: who types on has not allowed it
        await show();
        await operator.pressInWindow('Broken');
        await windowWithKeyboard(operator, 'the question whether it may', /^Allow Access\? .* Yes No$/);
        await page.press('Enter');
        await operator.window('what the page got', /It failed: The user denied access/);
        await page.press('Escape');
        assert.equal(await resultOf(operator), 'viewed');

        // --- and one that never closes itself is closed by the operator, with the keyboard and with the mouse
        await show();

        // (a click on the title of a window, or beside it, means nothing: the button of the page still has the keyboard)
        await page.press('Tab');
        await page.clickElement(`${ROOT}.querySelector('.cs-overlay .title span')`);
        await page.click(8, 300);
        await windowWithKeyboard(operator, 'the page of the application');
        await page.press('Enter');
        await isAllowed();

        for( const close of [() => page.press('Escape'), () => page.clickElement(CLOSE_BUTTON)] ) {
            await windowWithKeyboard(operator, 'the page of the choice', /^Which house\?$/);
            await close();
            await operator.window('what the page got', /The answer: undefined$/);
            await operator.pressInWindow('Broken');
        }

        await windowWithKeyboard(operator, 'the page of the choice', /^Which house\?$/);
        await page.press('Escape');

        // --- one that cannot answer at all is not shown; one that can gives its answer, and closes itself
        await operator.window('what the page got', /The answer: undefined$/);
        await operator.pressInWindow('Empty');
        await operator.window('what the page got', /The answer: undefined$/);
        await operator.pressInWindow('Asking');
        await windowWithKeyboard(operator, 'the page of the choice', /^Which house\? This one$/);

        // (what is typed takes the place of what the box has, as after the Tab key)
        await page.type('3');
        await operator.pressInWindow('This one');
        await isAllowed();
        await operator.window('what the page got', /The answer: 3$/);

        // --- a page that is only shown, and for which nobody waits, has what the other one gives it
        await operator.pressInWindow('Showing');
        await isAllowed();
        await operator.window('the page of the house', /^The house: 8$/);
        await page.press('Escape');
        await operator.pressInWindow('Done');
        assert.equal(await resultOf(operator), 'viewed');

        // --- logic shows the case as it is now
        await operator.fill('WHAT', '12');

        const { title, text } = await operator.window('the case', /T_MEMO.*T_MEMO/);

        assert.match(title, /^Questionnaire Viewer/);
        assert.match(text.replaceAll(' ', ''), /T_MEMO:T_MEMOmemo/);
        await page.press('Escape');
        await operator.at('RESULT');

        assert.deepEqual(page.errors.splice(0).filter(error => !/Broken\.html/.test(error)), [], 'exceptions in the page');
        operator.assertNothingElse();
    },

    async programs() {
        const operator = await suite.enter('programs', 'Kinds');
        const { page, server } = operator;

        /** Has logic open an address, which goes into the field before WHAT. Returns the line at the bottom. */
        const browse = async address => {
            await operator.menu('Navigation', 'previousField');
            await operator.at('T_MEMO');
            await operator.evaluate(`${ROOT}.activeElement.select()`);
            await page.press('Delete');
            await page.type(address);
            await page.press('Enter');
            await operator.fill('WHAT', '22');

            return ( await operator.at('RESULT') ).status;
        };

        /** The windows that the page has opened. */
        const windows = async () => ( await page.send('Target.getTargets') ).targetInfos.filter(({ type, openerId }) => type === 'page' && openerId);

        await goToWhat(operator);

        // --- an address is opened in a window of its own, which the operator closes
        await browse(`${server.url}from-logic?a=1`);
        await operator.waitFor(() => server.arrived.includes('GET /from-logic?a=1'), 'the address to be asked for');

        const opened = await windows();

        assert.equal(opened.length, 1, 'the windows that the address has opened');
        assert.equal(opened[0].canAccessOpener, false, 'whether what is shown there can lead CSEntry Web to another address');
        await page.send('Target.closeTarget', { targetId: opened[0].targetId });
        await page.send('Page.bringToFront');
        assert.equal(await resultOf(operator), 'execsystem 1');

        // --- where there is none, or another program is asked for, logic is told that nothing was opened
        await browse('');
        assert.equal(await resultOf(operator), 'execsystem 0');
        await operator.fill('WHAT', '11');
        assert.equal(await resultOf(operator), 'execsystem 0');

        // --- one that is not complete, or that cannot be one: the operator is told, too
        for( const wrong of ['https://', 'https://localhost:99999/'] ) {
            assert.match(await browse(wrong), /^CSEntry Web could not do something that the application asked for: /);
            assert.equal(await resultOf(operator), 'execsystem 0');
        }

        assert.deepEqual(await windows(), [], 'the windows that a wrong address has opened');

        // --- nothing of that has harmed the case: it is entered to its end, and the next one can be
        await operator.fillAll([['WHAT', '0'], ['RESULT', 'done']]);
        await operator.at('KIND_ID');
        await page.press('Escape');
        assert.deepEqual(( await listed(operator) ).cases, ['01']);
        assert.deepEqual(( await operator.stored('Kinds') ).kinds_rec.map(row => [row.t_upper, row.result]), [['ABC', 'done']]);

        // --- for each key or click a browser opens one window, and only within some seconds. When logic asks for another one, or asks
        // later, as after a synchronization, it is told that nothing was opened, and so is the operator
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['KIND_ID', '2'], ...BEFORE_WHAT.slice(0, -1), ['T_MEMO', `${server.url}from-logic?a=2`]]);
        await operator.at('WHAT');
        await page.type('2');
        await operator.evaluate(`void addEventListener('keydown', () => open('about:blank', '_blank').close(), { capture: true, once: true })`);
        await page.type('2');

        // (this waits in the page itself: whatever page.evaluate asks is a click to the browser)
        await page.send('Runtime.evaluate', { awaitPromise: true, expression: `new Promise(done => {
            const start = Date.now();
            const look = () => ( ${VIEW}.page?.fieldName === 'RESULT' || Date.now() - start > 30000 ) ? done() : setTimeout(look, 50);

            look();
        })` });

        const { status } = await operator.at('RESULT');

        assert.deepEqual(await windows(), [], 'the windows that are opened for the same key');
        assert.equal(await resultOf(operator), 'execsystem 0', 'what logic is told about an address that the browser has not opened');
        assert.match(status, /^CSEntry Web could not do something that the application asked for: /);

        operator.assertNothingElse(/"execSystem"/);
    },

    async partial() {
        const operator = await suite.enter('partial', 'Props');
        const { page } = operator;

        // --- logic saves the case when it has the age; the page is loaded again before the case is complete
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['PROV', '92'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '40']]);
        await operator.at('P_LINE[1]');
        await page.waitFor(`!${VIEW}.session.hasUnsavedWrites`, { what: 'everything to be stored' });
        await operator.loadAgain();
        await operator.library();
        assert.deepEqual(( await operator.start('Props') ).cases, ['◐ 92001']);

        // --- the case goes on where logic saved it
        await operator.menu('Navigation', 'firstCase');
        await operator.menu('Mode', 'modifyCase');
        await windowWithKeyboard(operator, 'the question where to go on', WHERE_TO_GO_ON);
        await page.press('Enter');
        await operator.at('AGE');

        const { PROV, HOUSE, HEAD, AGE } = await operator.boxes();

        assert.deepEqual([PROV, HOUSE, HEAD, AGE], ['92', '001', 'ANA', '40']);
        await operator.fill('AGE', '41');
        await operator.at('P_LINE[1]');

        // --- the rest of it is empty, and is gone through at once
        await operator.menu('Navigation', 'advanceToEnd');
        assert.deepEqual(( await listed(operator) ).cases, ['92001']);

        // --- so is that of a new case, after which no other one begins (it does when the operator goes through the last field)
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['HOUSE', '2'], ['HEAD', 'eva'], ['AGE', '30']]);
        await operator.at('P_LINE[1]');
        await operator.menu('Navigation', 'advanceToEnd');
        assert.deepEqual(( await listed(operator) ).cases, ['92001', '92002']);

        const { cases, head_rec: heads } = await operator.stored('Props');

        assert.deepEqual(cases.map(({ key, partial_save_mode: mode }) => [key, mode]), [['92001', null], ['92002', null]], 'the cases are complete');
        assert.deepEqual(heads.map(({ head, age }) => [head, age]), [['ANA', 41], ['EVA', 30]]);

        // --- a case that is given up is not there
        await operator.menu('Mode', 'addCase');
        await operator.fill('HOUSE', '3');
        await operator.at('HEAD');
        await operator.menu('Mode', 'stop');
        await answerStop(operator, 'Discard Changes');
        assert.deepEqual(( await listed(operator) ).cases, ['92001', '92002']);

        operator.assertNothingElse();
    },

    async start() {
        const { operator, open } = await installStartFiles('start', {
            Third: ['Key=003'], Modify: ['StartMode=MODIFY;003'], Missing: ['StartMode=MODIFY;009'], Keyless: ['StartMode=MODIFY'],
            Add: ['StartMode=ADD'], AddThird: ['StartMode=ADD;003'], Verify: ['StartMode=VERIFY'], AddOne: ['StartMode=ADD', 'AutoAdd=No']
        });

        const { page } = operator;

        // (another case, which none of the start files names: the first one begins by itself)
        await open('Keep');
        await operator.fillAll([['KEEP_ID', '1'], ['KEEP_TEXT', 'one']]);
        await operator.at('KEEP_ID');
        await page.press('Escape');
        assert.deepEqual(( await listed(operator) ).cases, ['001']);
        await operator.leave();

        // --- a case that there is not yet is a new one, with its number; the application ends with it
        await open('Third');
        await operator.at('KEEP_ID');
        assert.equal(await modeOf(operator), 'Add');
        assert.deepEqual(await operator.boxes(), { KEEP_ID: '003', KEEP_TEXT: '' });
        await operator.fillAll([['KEEP_ID', ''], ['KEEP_TEXT', 'three']]);
        await operator.library();

        // --- the next time it is modified
        await open('Third');
        await operator.at('KEEP_ID');
        assert.equal(await modeOf(operator), 'Modify');
        assert.deepEqual(await operator.boxes(), { KEEP_ID: '003', KEEP_TEXT: 'three' });
        await operator.fillAll([['KEEP_ID', ''], ['KEEP_TEXT', 'third']]);
        await operator.library();

        // --- the start file names what is to be done; the list of the cases comes afterwards. (A case that is to be added and is
        //     there already is modified.)
        for( const file of ['Modify', 'AddThird'] ) {
            await open(file);
            await operator.at('KEEP_ID');
            assert.equal(await modeOf(operator), 'Modify');
            assert.deepEqual(await operator.boxes(), { KEEP_ID: '003', KEEP_TEXT: 'third' });
            await page.press('Escape');
            assert.deepEqual(( await listed(operator) ).cases, ['001', '003']);
            assert.equal(await chosen(operator), '003', `the case that is chosen after the one that the start file ${file} names`);
            await operator.leave();
        }

        // --- a case that is to be modified and that there is not: the first one is chosen, as it is when the start file does not say which
        for( const [file, why] of [
            ['Missing', /^Missing The case that the PFF file names with StartMode is not in the data file\. Its key is "009"\. OK$/],
            ['Verify', /^Verify The PFF file says StartMode=VERIFY\. CSEntry Web cannot verify cases: that is done with CSEntry on Windows\. OK$/],
            ['Keyless', null]
        ] ) {
            await open(file);

            if( why !== null ) {
                await windowWithKeyboard(operator, 'why no case is open', why);
                await page.press('Enter');
            }

            assert.deepEqual(( await listed(operator) ).cases, ['001', '003']);
            assert.equal(await chosen(operator), '001');
            await operator.leave();
        }

        // --- a new case at once
        await open('Add');
        await operator.at('KEEP_ID');
        assert.equal(await modeOf(operator), 'Add');
        assert.deepEqual(await operator.boxes(), { KEEP_ID: '', KEEP_TEXT: '' });
        await operator.fillAll([['KEEP_ID', '5'], ['KEEP_TEXT', 'five']]);
        await operator.at('KEEP_ID');
        await page.press('Escape');
        assert.deepEqual(( await listed(operator) ).cases, ['001', '003', '005']);
        await operator.leave();

        // --- and only one, when the start file says so
        await open('AddOne');
        await operator.fillAll([['KEEP_ID', '4'], ['KEEP_TEXT', 'four']]);
        assert.deepEqual(( await listed(operator) ).cases, ['001', '003', '005', '004']);
        assert.equal(await chosen(operator), '004');
        assert.deepEqual(textsOf(await operator.stored('start', 'Keep Data.csdb')), ['001 one', '003 third', '005 five', '004 four']);

        operator.assertNothingElse();
    },

    async locks() {
        const { operator, open } = await installStartFiles('locks', {
            Add: ['Lock=Add'], Modify: ['Lock=Modify'], Delete: ['Lock=Delete'], View: ['Lock=View'], Both: ['Lock=Modify,View'], Silent: ['Lock=CaseListing'],
            Listing: ['StartMode=ADD', 'Lock=CaseListing', '', '[Parameters]', 'OnExit=.\\After.pff'], After: ['ShowInApplicationListing=Hidden'],
            All: ['Lock=Add,Modify,Delete,View'], Alone: ['NoFileOpen=Yes'],
            NoMenus: ['FullScreen=NoMenus'], FullScreen: ['FullScreen=Yes']
        });

        const { page } = operator;
        const COMMANDS = ['open', 'addCase', 'modifyCase', 'viewCase', 'insertCase', 'deleteCase'];

        /** The commands that cannot be chosen, of those that a start file can lock. */
        const locked = async () => {
            const available = await offered(operator);

            return COMMANDS.filter(command => !available.includes(command));
        };

        await open('Keep');
        await operator.toList();
        await operator.enterCase(1, 'one');
        await operator.enterCase(2, 'two');
        await operator.menu('Navigation', 'lastCase');
        assert.deepEqual(await locked(), []);
        assert.equal(( await offered(operator) ).includes('sync'), false, 'whether a synchronization is offered where the application has none');
        await operator.leave();

        // --- what is locked is gray, and Enter on a case does not do it either
        for( const [lock, expected, opens] of [
            ['Add', ['addCase', 'insertCase'], 'the form'], ['Modify', ['modifyCase'], 'a view'], ['Delete', ['deleteCase'], 'the form'],
            ['View', ['viewCase'], 'the form'], ['Both', ['modifyCase', 'viewCase'], 'nothing']
        ] ) {
            await open(lock);
            await listed(operator);
            await operator.menu('Navigation', 'lastCase');
            assert.deepEqual(await locked(), expected, `what cannot be chosen with the start file ${lock}`);
            await page.press('Enter');

            if( opens === 'the form' ) {
                await operator.at('KEEP_ID');
                assert.deepEqual(await operator.boxes(), { KEEP_ID: '002', KEEP_TEXT: 'two' });
            }

            else if( opens === 'a view' )
                assert.match(( await operator.window('the case', /KEEP_TEXT.*KEEP_TEXT/) ).text.replaceAll(' ', ''), /two$/);

            // (a key that does something shows that the one before it did nothing)
            else {
                await operator.menu('Edit', 'deleteCase');
                await windowWithKeyboard(operator, 'the question before a case is deleted', /^Delete Case/);
            }

            await page.press('Escape');
            await listed(operator);
            await operator.leave();
        }

        await open('All');
        await listed(operator);
        assert.deepEqual(await locked(), COMMANDS.filter(command => command !== 'open'));
        await operator.leave();

        // --- an application that does not show its cases ends with the one case that it is for, and the program that comes after it begins
        const panel = () => operator.evaluate(`${ROOT}.querySelector('#treePanel').innerText.replace(/\\s+/g, ' ').trim()`);

        await open('Listing');
        await operator.at('KEEP_ID');
        await operator.menu('View', 'toggleCaseTree');
        assert.equal(await panel(), 'Cases This application does not show its cases.');
        await operator.menu('View', 'toggleCaseTree');
        await operator.fillAll([['KEEP_ID', '3'], ['KEEP_TEXT', 'three']]);
        await page.waitFor(`${ROOT}.querySelector('.app-name').textContent === 'After'`, { what: 'the application that comes next' });
        assert.deepEqual(( await listed(operator) ).cases, ['001', '002', '003']);
        await operator.leave();

        // (when nothing says which case that is, it cannot be used)
        await open('Silent');
        await windowWithKeyboard(operator, 'why no case is open',
                                 /^Silent The PFF file says that the list of the cases is not shown \(Lock=CaseListing\), but not which case is to be worked on: StartMode or Key says that\. OK$/);
        await page.press('Enter');
        await operator.library();
        assert.deepEqual(textsOf(await operator.stored('locks', 'Keep Data.csdb')), ['001 one', '002 two', '003 three']);

        // --- an operator who is to have no other application can close this one all the same
        await open('Alone');
        await listed(operator);
        await operator.menu('Navigation', 'firstCase');
        assert.deepEqual(await locked(), ['open']);
        await operator.menu('File', 'exit');
        await operator.library();

        // --- the form has all the room as long as a case is open; without one the menus are there, and a way out of the application
        const seen = () => operator.evaluate(`['.mfc-menubar', '.mfc-toolbar', '#treePanel']
            .filter(selector => ${ROOT}.querySelector(selector).getBoundingClientRect().height > 0).join(' ')`);

        await open('NoMenus');
        await listed(operator);
        assert.equal(await seen(), '.mfc-menubar .mfc-toolbar #treePanel');
        await page.press('Enter');
        await operator.fill('KEEP_ID', '');
        await operator.at('KEEP_TEXT');
        assert.equal(await seen(), '');
        await page.type('two');
        await page.press('Tab', SHIFT);
        await operator.at('KEEP_ID');
        await page.press('Escape');
        await answerStop(operator, 'Discard Changes');
        await listed(operator);
        assert.equal(await seen(), '.mfc-menubar .mfc-toolbar #treePanel');
        await operator.leave();

        // (with the menus the panel on the left can be had back)
        await open('FullScreen');
        await listed(operator);
        await page.press('Enter');
        await operator.at('KEEP_ID');
        assert.equal(await seen(), '.mfc-menubar .mfc-toolbar');
        await operator.menu('View', 'fullScreen');
        assert.equal(await seen(), '.mfc-menubar .mfc-toolbar #treePanel');

        operator.assertNothingElse();
    },

    async complete() {
        /** The commands that another suite runs. */
        const ELSEWHERE = { changeLanguage: 'smoke.mjs', fieldHelp: 'fields.mjs' };

        /** Whether a suite runs a command: with its menu, or in the list of the part "cases" that says to which case it leads. */
        const isRun = (menu, command) => new RegExp(`enu\\('${menu}', '${command}'\\)|\\['${command}', '00\\d'\\]`)
            .test(fs.readFileSync(path.join(repositoryDirectory, 'test', 'browser', ELSEWHERE[command] ?? 'commands.mjs'), 'utf8'));

        const commands = MENUS.flatMap(([menu, entries]) => entries.filter(Boolean).map(([command]) => ({ menu, command })));

        assert.deepEqual(commands.filter(({ menu, command }) => !isRun(menu, command)), [], 'the commands that no browser suite runs');
        assert.deepEqual(Object.keys(ELSEWHERE).filter(name => !commands.some(({ command }) => command === name)), [], 'the commands that there are no more');
    }
};

await suite.run(parts);
