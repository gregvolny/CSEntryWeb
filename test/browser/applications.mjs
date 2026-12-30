#!/usr/bin/env node
// How applications get onto a device, what the operator reads when one does not run here, and how they get
// away again, in a real browser: all of it on the start screen, as an operator uses it.
//
//     npm run test:applications                       all of it
//     node test/browser/applications.mjs server data  some of it, by the names below
//
//   server      "Install" with programs of other versions of CSPro: those of 7.7 up to the engine's own are taken, a
//               newer, an older and a damaged one are refused, and the page says why and what to do.
//   update      "Update" with the same programs: the version on the device stays, with its data. And one that is made
//               names what it has not replaced.
//   computer    The same with a folder and with a .zip file of this computer, which are chosen in the page; and an
//               application of many files.
//   device      Such programs are on the device already: opening them says the same. The offer to look for a newer
//               CSEntry Web says so when the server is away, and goes when nothing on the screen needs it any more.
//   missing     A folder without its compiled program, or without other files of its deployment, is installed, and the
//               operator is told what is missing. And a program that keeps its JavaScript in a form that a browser cannot run.
//   elsewhere   The .pff file of an application puts its data where the browser does not keep it: the operator is asked
//               before the application is opened.
//   shown       The start screen says so when there is no application, and has a card for each .pff file of one that is for
//               the operator. And it says of an application of the server whether it is on the device, whether it is newer,
//               and when nobody can know that.
//   data        "Data…" downloads the data file that the operator chooses; "Remove" names the data that goes, does nothing
//               when the operator does not want it, and leaves the data that another application works with, wherever it is.
//   network     The start screen works while the server does not answer, and takes its newest answer when several come.
//               It says when something else than the server answers, and asks again by itself when the network is back.
//   stalled     A download that does not go on can be canceled, and leaves everything as it was. Once everything is there,
//               nothing can be canceled any more.
//   opening     While an application is opened or removed, and behind a question, nothing else can be asked for. A folder that
//               was chosen before and arrives only then is installed afterwards.
//   chains      What runs after an application when its .pff file or its logic names it: another application, or a
//               sentence that says why it does not. Two that keep starting each other are stopped.
//   between     While one application follows another, the browser has news for CSEntry Web itself.
//   postponed   What is chosen from this computer arrives while an application is open: all of it is installed when that
//               is closed, and the operator reads what became of each.
//   full        The browser has no room: an update or a removal that was made but not stored is told as that.
//   engine      The engine cannot be loaded: the page says which file it is, and tries again.
//
// It starts servers of its own on free ports and headless Chromes (or Edges) with empty profiles; nothing of
// yours is touched. What the parts have in common, and how they are run, is in parts.mjs. The rules of the installer
// itself (what an update replaces, names, archives) are seen by test/app-library.test.mjs and test/app-updates.test.mjs.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { pffOf } from '../helpers/applications.mjs';
import { packBzip2, unpackBzip2 } from '../helpers/bzip2.mjs';
import { writeZip } from '../helpers/zip.mjs';
import { fixturesDirectory, numbersOf, ROOT, Suite, VIEW } from './parts.mjs';

const suite = new Suite({ name: 'applications', minutes: 15 });


// --------------------------------------------------------------------------------------------------
// programs of other versions of CSPro
// --------------------------------------------------------------------------------------------------

const PROGRAM = fs.readFileSync(path.join(fixturesDirectory, 'Keep', 'Keep.pen'));

/**
 * The program of Keep as if another CSPro had compiled it: with other numbers at its start (test/pen-versions.test.mjs
 * says what they are). The engine looks at them before it reads anything else.
 */
function compiledBy({ serializer, version }) {
    const program = unpackBzip2(PROGRAM);
    const numbers = new DataView(program.buffer, program.byteOffset);

    numbers.setInt32(0, serializer, true);
    numbers.setFloat64(9, version, true);

    return packBzip2(program);
}

/**
 * A program whose JavaScript is there as bytecode only. It is made of the one of Capture, which has no JavaScript: that
 * is what the last byte after the texts of its logic says (more about it in test/pen-versions.test.mjs).
 */
function withBytecodeOnly() {
    const program = Buffer.from(unpackBzip2(fs.readFileSync(path.join(fixturesDirectory, 'Capture', 'Capture.pen'))));
    const end = Buffer.concat([Buffer.from('os %d; language %s; connected %d; operator %s'), Buffer.alloc(10)]);
    const place = program.indexOf(end) + end.length - 1;
    const script = [1, 16, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0x1b, 0, 0, 0];

    assert.ok(program.includes(end), 'the texts of Capture end as this test knows them');

    return packBzip2(Buffer.concat([program.subarray(0, place), Buffer.from(script), program.subarray(place + 1)]));
}

/** What the page says about a program whose format is newer than the engine's own. */
const NEWER = /This application was compiled by a newer CSPro than this CSEntry Web can run\. There may be a newer CSEntry Web: on the start page, choose "Check for an update"\./;

const DAMAGED = /The compiled program of this application \(its \.pen file\) is damaged, or it is not a compiled application\. Install the application again; if it still does not open, ask for a new copy of it\./;

/** Programs that this CSEntry Web does not run: what the page says, and whether a newer CSEntry Web could run them. */
const REFUSED = {
    Later: {
        program: compiledBy({ serializer: 830001, version: 8.3 }), isNewer: true,
        says: /This application was compiled by CSPro 8\.3; this CSEntry Web runs applications compiled by CSPro 7\.7 up to 8\.1\. There may be a newer CSEntry Web: on the start page, choose "Check for an update"\./
    },
    Older: {
        program: compiledBy({ serializer: 760001, version: 7.6 }), isNewer: false,
        says: /This application was compiled by CSPro 7\.6, which is too old: this CSEntry Web runs applications compiled by CSPro 7\.7 up to 8\.1\. It has to be compiled again with such a CSPro /
    },
    NewFormat: { program: compiledBy({ serializer: 820002, version: 8.1 }), isNewer: true, says: NEWER },
    Damaged: { program: Uint8Array.from(PROGRAM).fill(0, 200, 400), isNewer: false, says: DAMAGED },

    // (numbers that no CSPro writes: the engine takes them for those of a later or an older one)
    DamagedFormat: { program: compiledBy({ serializer: 1919251317, version: 8.1 }), isNewer: false, says: DAMAGED },
    DamagedVersion: { program: compiledBy({ serializer: 760001, version: NaN }), isNewer: false, says: DAMAGED },

    // (CSPro-DS counts its own changes of the format, and writes the number like this)
    NewFormatOfDS: { program: compiledBy({ serializer: -( 3 * 10_000_000 + 820001 ), version: 8.1 }), isNewer: true, says: NEWER }
};

// The applications of the server. All of them are there before the first part begins: the parts run at the same time, and a
// card that comes into the list moves the others, while the operator of another part is about to press a button there.
for( const name of ['Keep', 'Survey', 'Survey 2026', 'Survey 2027', 'Fresh', 'Slow', 'Second'] )
    suite.addApplication(name);

for( const [name, { program }] of Object.entries(REFUSED) )
    suite.addApplication(name, { [`${name}.pen`]: program });

// (the oldest CSPro whose programs are taken; and one that CSPro 8.0 compiled)
suite.addApplication('First', { 'First.pen': compiledBy({ serializer: 770001, version: 7.7 }) });
suite.offer('SimpleCAPI');

/** The folder of an application on the server. */
const onServer = name => path.join(suite.applicationsDirectory, name);

const OFFER = /^A newer CSPro compiled that application than the engine of this CSEntry Web, CSPro 8\.\d+\.\d+, can run\. Check for an update$/;


// --------------------------------------------------------------------------------------------------
// what an operator does on the start screen
// --------------------------------------------------------------------------------------------------

/**
 * Does something that ends with a message of the start screen; returns that: the good news (notice), the bad news
 * (problem), and the notices about CSEntry Web itself (offers).
 */
async function saidAfter(operator, work, timeout = 30000) {
    const messages = `[...${ROOT}.querySelectorAll('.cs-library div.note, .cs-library div[role=alert]')]`;

    // (what is there already is not the answer)
    await operator.evaluate(`${messages}.forEach(element => element.isOld = true)`);
    await work();
    await operator.page.waitFor(`${messages}.some(element => !element.isOld)`, { timeout, what: 'the start screen to say how it went' });
    await operator.settle(current => current.phase === 'library', 'the start screen');

    return {
        ...await operator.evaluate(`({
            notice: ${ROOT}.querySelector('.cs-library div.note')?.innerText ?? null,
            problem: ${ROOT}.querySelector('.cs-library div[role=alert]')?.innerText ?? null
        })`),
        offers: await operator.notices()
    };
}

// how long CSEntry Web may take to start on a computer that has much else to do (its engine is a large program)
const START = 120000;

/** Opens CSEntry Web, and waits for what the server offers. */
async function open(operator, { url }) {
    await operator.page.goto(url);
    await operator.library(START);
}

/**
 * Loads the page again: then it shows what the server offers now. (It also asks the server when an application is left,
 * or was installed; but until the answer comes it shows what it knew before.)
 */
async function askAnew(operator) {
    await operator.loadAgain();
    await operator.library(START);
}

/**
 * Presses a button in the list of the server's applications. That list is made anew whenever one of them has changed, and the
 * parts change them all the time. When it happens between the press of the mouse and its release, a browser takes that for no
 * click at all, and an operator presses again.
 */
async function pressInList({ page }, button) {
    for( let attempt = 0; attempt < 10; ++attempt ) {
        await page.evaluate(`(() => {
            const note = event => { window.isPressed ||= event.composedPath().includes(${button}); };

            window.forgetPress?.();
            window.forgetPress = () => ${ROOT}.removeEventListener('click', note, true);
            window.isPressed = false;
            ${ROOT}.addEventListener('click', note, true);
        })()`);

        await page.clickElement(button);

        if( await page.evaluate('window.isPressed') )
            return;
    }

    throw new Error(`The list of the server was made anew each time that this was pressed: ${button}`);
}

/** Presses a button of the card of an application of the server, and returns what the start screen says then. */
const press = ( operator, application, caption ) => saidAfter(operator, () => pressInList(operator, operator.card(application, caption)));

/** Installs an application of the server. */
async function install(operator, application) {
    await pressInList(operator, operator.card(application, 'Install'));
    await operator.page.waitFor(operator.card(application, 'Open'), { what: `${application} to be installed` });
}

/** What several parts begin with: an application of the server is installed and opened, in a browser of its own. */
async function enter(name, application) {
    const operator = await suite.operator(name);

    await open(operator, await suite.serve());
    await install(operator, application);
    await operator.start(application);

    return operator;
}

/** The two ways to install from this computer: the input, and how the page calls what was chosen. */
const FROM_COMPUTER = {
    folder: { input: `${ROOT}.querySelector('.cs-library input[webkitdirectory]')`, called: () => 'the folder' },
    archive: { input: `${ROOT}.querySelector('.cs-library input[accept]')`, called: name => `${name}.zip` }
};

/** Makes the folder of an application on this computer, or a .zip file of it; returns its path. */
function onThisComputer(way, name, files) {
    const place = fs.mkdtempSync(path.join(suite.directory, 'chosen-'));

    if( way === 'archive' ) {
        fs.writeFileSync(path.join(place, `${name}.zip`), writeZip(Object.entries(files).map(([file, data]) => ({ path: file, data }))));

        return path.join(place, `${name}.zip`);
    }

    for( const [file, data] of Object.entries(files) ) {
        fs.mkdirSync(path.dirname(path.join(place, name, file)), { recursive: true });
        fs.writeFileSync(path.join(place, name, file), data);
    }

    return path.join(place, name);
}

/** Installs an application from this computer; returns what the start screen says then. */
const installFromComputer = ( operator, way, name, files ) =>
    saidAfter(operator, () => operator.page.chooseFiles(FROM_COMPUTER[way].input, [onThisComputer(way, name, files)]));

/** Chooses files that cannot be installed now, and waits until the page has got them. */
async function choose({ page }, way, file) {
    const { input } = FROM_COMPUTER[way];

    await page.evaluate(`window.hasArrived = false, ${input}.addEventListener('change', () => window.hasArrived = true, { once: true })`);
    await page.chooseFiles(input, [file]);
    await page.waitFor('window.hasArrived', { what: `${path.basename(file)} to arrive in the page` });
}

/** The files of an application: its .pff, and the program with the same name. */
const filesOf = ( name, program = PROGRAM, options = { } ) => ({
    [`${name}.pff`]: pffOf({ application: `.\\${name}.ent`, description: name, data: [`.\\${name}.csdb`], ...options }),
    ...( program ? { [`${name}.pen`]: program } : { } )
});

/** What the device has in the folder of an application: { path: SHA-256 }. */
const onDevice = ( operator, application ) => operator.evaluate(`(async () => {
    const { session } = ${VIEW};
    const files = { };

    const look = async directory => {
        for( const path of session.list(directory).map(name => directory + '/' + name) ) {
            if( session.isDirectory(path) )
                await look(path);

            else
                files[path] = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', session.readFile(path)))));
        }
    };

    await look(${JSON.stringify(`/CSPro/csentry/${application}`)});

    return files;
})()`);

/** Puts files into the engine's file system, as an earlier CSEntry Web can have left them: { path: contents }. */
const putOnDevice = ( operator, files ) => operator.evaluate(`(async () => {
    const { session } = ${VIEW};

    for( const [path, contents] of ${JSON.stringify(Object.entries(files).map(([file, contents]) => [file, Buffer.from(contents).toString('base64')]))} )
        session.writeFile('/CSPro/csentry/' + path, Uint8Array.from(atob(contents), character => character.charCodeAt(0)));

    await session.persist();
})()`);

/**
 * Fills the browser's storage, so that nothing more fits. (Something else of the same site can do that. The browser is to
 * give the site little room, before anything is stored: a browser believes for half a minute what it has found out.)
 */
const FILL_STORAGE = `new Promise(resolve => {
    const request = indexedDB.open('of something else');

    request.onupgradeneeded = () => request.result.createObjectStore('files', { autoIncrement: true });

    request.onsuccess = () => {
        const fill = size => {
            if( size < 1000 ) {
                request.result.close();
                resolve();
                return;
            }

            const content = new Uint8Array(size);
            const transaction = request.result.transaction('files', 'readwrite');

            // (what repeats itself would be stored in little room)
            for( let start = 0; start < size; start += 65536 )
                crypto.getRandomValues(content.subarray(start, start + 65536));

            transaction.objectStore('files').put(content);
            transaction.oncomplete = () => fill(size);
            transaction.onabort = () => fill(Math.floor(size / 5));
        };

        fill(5000000);
    };
})`;

/** Lines of a .pff: what runs after the application; and that the start screen does not show it. */
const onExit = file => ['', '[Parameters]', `OnExit=.\\${file}`];
const HIDDEN = ['', '[DataEntryInit]', 'ShowInApplicationListing=Never'];

/** Installs an application that names what runs after it, with other files. */
async function installChain(operator, name, file, others = { }) {
    const { notice } = await installFromComputer(operator, 'folder', name, { ...filesOf(name, PROGRAM, { more: onExit(file) }), ...others });

    assert.equal(notice, `${name} was installed.`);
}

/** The page says that a program was refused: what did not work, what became of the device, and why. */
function assertRefused({ notice, problem, offers }, { what, program, consequence, kind: { says, isNewer } }) {
    assert.ok(problem, `the start screen says why it did not install ${what}, and not "${notice}"`);

    const [sentence, ...explanation] = problem.split('\n\n');

    assert.equal(sentence, `Installing ${what} did not work. This CSEntry Web does not run ${program}. ${consequence}`);
    assert.match(explanation.join('\n\n'), says);
    assert.equal(notice, null);
    assertOffer(offers, isNewer, program);
}

/** The page offers to look for a newer CSEntry Web when that could help, and only then. */
function assertOffer(offers, isExpected, what) {
    assert.equal(offers.length, isExpected ? 1 : 0, `whether a newer CSEntry Web is offered for ${what}: ${offers}`);

    if( isExpected )
        assert.match(offers[0], OFFER);
}


// --------------------------------------------------------------------------------------------------
// the parts
// --------------------------------------------------------------------------------------------------

const parts = {
    async server() {
        const operator = await suite.operator('server');

        await open(operator, await suite.serve());

        for( const [name, kind] of Object.entries(REFUSED) ) {
            assertRefused(await press(operator, name, 'Install'), { what: name, program: `${name}.pen`, consequence: 'Nothing was installed.', kind });
            assert.deepEqual(await onDevice(operator, name), { }, `what the device has of ${name}`);
        }

        for( const name of ['First', 'SimpleCAPI'] ) {
            const { notice, problem, offers } = await press(operator, name, 'Install');

            assert.deepEqual([notice, problem, offers], [`${name} was installed.`, null, []]);
            assert.equal(await operator.hasCard(name, 'Open'), true);
        }

        await operator.start('SimpleCAPI');
        operator.assertNothingElse();
    },

    async update() {
        const directory = onServer('Survey');
        const operator = await enter('update', 'Survey');

        await operator.enterCase(1, 'before the update');
        await operator.leave();
        await askAnew(operator);

        const before = await onDevice(operator, 'Survey');
        let caption = 'Install again';

        for( const [name, kind] of Object.entries(REFUSED) ) {
            fs.writeFileSync(path.join(directory, 'Survey.pen'), kind.program);
            fs.writeFileSync(path.join(directory, 'news.txt'), name);

            assertRefused(await press(operator, 'Survey', caption),
                          { what: 'Survey', program: 'Survey.pen', consequence: 'The version on this device was not changed.', kind });
            assert.deepEqual(await onDevice(operator, 'Survey'), before);

            caption = 'Update';
        }

        // it runs as it did, also when it is read from the browser's storage
        await askAnew(operator);
        assert.deepEqual(numbersOf(await operator.start('Survey')), [1]);
        assert.deepEqual(numbersOf(await operator.enterCase(2, 'after it')), [1, 2]);
        await operator.leave();

        // the server gets one that runs
        fs.writeFileSync(path.join(directory, 'Survey.pen'), PROGRAM);

        const { notice, problem, offers } = await press(operator, 'Survey', 'Update');

        assert.deepEqual([notice, problem, offers], ['Survey was updated: 3 files written. Its data was kept as it was.', null, []]);
        assert.ok(Object.hasOwn(await onDevice(operator, 'Survey'), '/CSPro/csentry/Survey/news.txt'));

        // and then one with files that are the operator's on this device: the cases, and what the logic has written
        await putOnDevice(operator, { 'Survey/diary.txt': 'of the operator' });
        fs.writeFileSync(path.join(directory, 'Survey Data.csdb'), 'the cases of the designer');
        fs.writeFileSync(path.join(directory, 'diary.txt'), 'of the designer');
        await askAnew(operator);

        const kept = await onDevice(operator, 'Survey');

        assert.equal(( await press(operator, 'Survey', 'Update') ).notice,
                     'Survey was updated: 2 files written. Not replaced, because they hold what was collected or changed on this device: diary.txt, Survey Data.csdb.');
        assert.deepEqual(await onDevice(operator, 'Survey'), kept);
        assert.deepEqual(numbersOf(await operator.start('Survey')), [1, 2]);
        operator.assertNothingElse();
    },

    async computer() {
        const operator = await suite.operator('computer');

        await open(operator, await suite.serve());

        for( const [way, { called }] of Object.entries(FROM_COMPUTER) ) {
            const name = `Chosen ${way}`;
            const other = Object.keys(FROM_COMPUTER).find(candidate => candidate !== way);

            for( const kind of Object.values(REFUSED) ) {
                assertRefused(await installFromComputer(operator, way, name, filesOf(name, kind.program)),
                              { what: called(name), program: `${name}.pen`, consequence: 'Nothing was installed.', kind });
                assert.deepEqual(await onDevice(operator, name), { });
            }

            const { notice, problem, offers } = await installFromComputer(operator, way, name, filesOf(name));

            assert.deepEqual([notice, problem, offers], [`${name} was installed.`, null, []]);

            await operator.start(name);
            await operator.enterCase(1, 'before the update');
            await operator.leave();

            // an update, which comes the other way
            const before = await onDevice(operator, name);

            for( const kind of Object.values(REFUSED) ) {
                assertRefused(await installFromComputer(operator, other, name, filesOf(name, kind.program)),
                              { what: FROM_COMPUTER[other].called(name), program: `${name}.pen`, consequence: 'The version on this device was not changed.', kind });
                assert.deepEqual(await onDevice(operator, name), before);
            }

            assert.equal(( await installFromComputer(operator, other, name, filesOf(name)) ).notice, `${name} was updated: 2 files written. Its data was kept as it was.`);
            assert.deepEqual(numbersOf(await operator.start(name)), [1]);
            await operator.leave();
        }

        // what is no application
        const { problem } = await installFromComputer(operator, 'archive', 'Pictures', { 'one.jpg': 'a picture' });

        assert.match(problem, /^Installing Pictures\.zip did not work\. This is not a CSPro application: it has no \.pff file\. Choose the folder that CSPro's "Deploy Application" made/);

        // An application of many files, and one of them has no place in its folder. The page shows how far it is, and does
        // not go through all that is on the device each time.
        const maps = Object.fromEntries(Array.from({ length: 1500 }, (_, index) => [`Maps/${index % 30}/${index}.txt`, Buffer.from(`map ${index}`)]));

        await operator.evaluate(`(() => {
            const { library, libraryView } = ${VIEW};
            const { list } = library;

            window.listedMeanwhile = 0;
            library.list = () => {
                window.listedMeanwhile += ( libraryView.busy !== null ) ? 1 : 0;

                return list.call(library);
            };
        })()`);

        assert.equal(( await installFromComputer(operator, 'archive', 'Atlas', { ...filesOf('Atlas'), ...maps, '../outside.txt': 'x' }) ).notice,
                     'Atlas was installed. Left out, because their paths lead out of the folder of the application: ../outside.txt.');
        assert.equal(Object.keys(await onDevice(operator, 'Atlas')).length, 1502);
        assert.equal(await operator.evaluate('window.listedMeanwhile'), 0, 'how often the page has listed the applications of the device while it installed one');
        operator.assertNothingElse();
    },

    async device() {
        const server = await suite.serve();
        const operator = await suite.operator('device');
        const names = Object.keys(REFUSED).map(name => `Old ${name}`);

        await open(operator, server);
        await install(operator, 'Keep');

        await putOnDevice(operator, Object.fromEntries(Object.entries(REFUSED).flatMap(([name, { program }]) =>
            Object.entries(filesOf(`Old ${name}`, program)).map(([file, contents]) => [`Old ${name}/${file}`, contents]))));

        await askAnew(operator);

        /** Opens one of them; returns what the start screen says after the operator has read the window. */
        const refused = async name => {
            const { says } = REFUSED[name.replace('Old ', '')];

            return saidAfter(operator, async () => {
                await operator.page.clickElement(operator.card(name, 'Open'));

                const { text } = await operator.window(`the window that says why ${name} does not open`);

                assert.match(text, says);
                assert.match(text, /The engine said: \S/);
                await operator.choose('OK');
            });
        };

        for( const name of names ) {
            const { says, isNewer } = REFUSED[name.replace('Old ', '')];
            const { problem, offers } = await refused(name);

            assert.ok(problem.startsWith(`${name}.pff could not be opened. `), problem);
            assert.match(problem.substring(`${name}.pff could not be opened. `.length), says);
            assertOffer(offers, isNewer, name);
        }

        // the last one is too new, and the offer goes away: with another application that is opened,
        await operator.start('Keep');
        await operator.leave();
        assertOffer(await operator.notices(), false, 'Keep');
        assert.doesNotMatch(( await operator.state() ).library, /could not be opened/, 'what was said of another application');

        // with the application itself,
        assertOffer(( await refused('Old NewFormat') ).offers, true, 'Old NewFormat');

        // (the operator follows the offer: while the server is away, and when it is there with the same CSEntry Web)
        const lookForUpdate = async answer => {
            await operator.press('.cs-library .pwa-notice', 'Check for an update');
            await operator.page.waitFor(`${ROOT}.querySelector('.cs-library .pwa-notice .detail')?.innerText.startsWith(${JSON.stringify(answer)})`,
                                        { timeout: 60000, what: `the answer: ${answer}` });
        };

        await operator.keepsAll();
        await server.stop();
        await lookForUpdate('Looking for an update did not work. The server cannot be reached, or is being updated itself.');
        await suite.serve({ port: server.port });
        await lookForUpdate('CSEntry Web is up to date. The engine on the server, CSPro 8.');

        await operator.page.clickElement(operator.card('Old NewFormat', 'Remove'));

        const removed = await saidAfter(operator, () => operator.choose('Remove'));

        assert.deepEqual([removed.notice, removed.problem], ['Old NewFormat was removed.', null]);
        assertOffer(removed.offers, false, 'an application that was removed');

        // and with a version of it that runs
        assertOffer(( await refused('Old Later') ).offers, true, 'Old Later');

        const { notice, offers } = await installFromComputer(operator, 'folder', 'Old Later', filesOf('Old Later'));

        assert.equal(notice, 'Old Later was updated: 2 files written.');
        assertOffer(offers, false, 'an application that was replaced');
        await operator.start('Old Later');
        operator.assertNothingElse(/net::ERR_(CONNECTION_[A-Z]+|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE|ABORTED)/);
    },

    async missing() {
        const operator = await suite.operator('missing');

        await open(operator, await suite.serve());

        /** Opens an application that does not run; returns what the window and the start screen say. */
        const refused = async name => {
            let window;

            const { problem, offers } = await saidAfter(operator, async () => {
                await operator.page.clickElement(operator.card(name, 'Open'));
                window = await operator.window('the window that says why it does not open');
                await operator.choose('OK');
            });

            assertOffer(offers, false, name);

            return [window.text, problem];
        };

        // --- the folder that CSPro Designer works in, before the application was published
        const { notice, offers } = await installFromComputer(operator, 'folder', 'Sources', filesOf('Sources', null));

        assert.equal(notice, 'Sources was installed. Its compiled program, Sources.pen, is not among the files, so it does not open. ' +
                             'In CSPro Designer, choose File, Publish Entry Application, and then install the folder again.');
        assertOffer(offers, false, 'an application without a program');

        for( const text of await refused('Sources') )
            assert.match(text, /The compiled program of this application, Sources\.pen, is not on this device\. CSEntry Web runs compiled applications only\. In CSPro Designer, make the \.pen file /);

        assert.equal(( await installFromComputer(operator, 'folder', 'Sources', filesOf('Sources')) ).notice, 'Sources was updated: 2 files written.');
        await operator.start('Sources');
        await operator.leave();

        // --- a deployment without some of its files, and with a program of an older version that nothing needs
        const help = Array.from({ length: 12 }, (_, index) => `Help/${index + 1}.html`);
        const deployment = JSON.stringify({ name: 'Parts', files: ['Parts.pen', 'Parts.pff', ...help].map(file => ({ path: file.replace('/', '\\') })) });

        assert.equal(( await installFromComputer(operator, 'folder', 'Parts', { ...filesOf('Parts'), 'package.json': deployment, 'Old/Parts.pen': REFUSED.Older.program }) ).notice,
                     `Parts was installed. It is not complete. Its deployment specification names files that are not there: ${help.slice(0, 10).join(', ')} and 2 more. ` +
                     'Ask the person who gave you the application for them. This CSEntry Web does not run Old/Parts.pen, but no .pff file of the application needs it.');
        await operator.start('Parts');
        await operator.leave();

        // --- a program whose JavaScript is there in the form of one computer only: this is found out when it is opened
        assert.equal(( await installFromComputer(operator, 'folder', 'Scripts', filesOf('Scripts', withBytecodeOnly())) ).notice, 'Scripts was installed.');

        for( const text of await refused('Scripts') )
            assert.match(text, /This application keeps its JavaScript only as bytecode for the computer that compiled it, which a browser cannot run\. It has to be compiled again with its scripts kept /);

        operator.assertNothingElse();
    },

    async elsewhere() {
        const operator = await suite.operator('elsewhere');

        await open(operator, await suite.serve());

        // (on the computer of the designer the data is beside the folder of all applications)
        await installFromComputer(operator, 'folder', 'Astray', filesOf('Astray', PROGRAM, { data: ['..\\..\\..\\Data\\Astray.csdb'] }));

        /** Presses "Open"; the page asks, and names the place. */
        const tryToOpen = async () => {
            await operator.page.clickElement(operator.card('Astray', 'Open'));
            assert.match(await operator.dialog('the question'),
                         / What is entered there is lost when this page is closed or loaded again: \/Data\/Astray\.csdb .* Do not open Open anyway$/);
        };

        for( const key of ['Enter', 'Escape'] ) {
            await tryToOpen();
            await operator.page.press(key);
            await operator.settle(current => current.phase === 'library' && current.dialogs === 0, 'the start screen');
        }

        await tryToOpen();
        await operator.choose('Open anyway');
        await operator.toList();
        await operator.enterCase(1, 'to be lost');
        await operator.leave();

        // (the operator has said it for this visit; and the question was right)
        assert.deepEqual(numbersOf(await operator.start('Astray')), [1]);
        await operator.leave();
        await askAnew(operator);
        await tryToOpen();
        await operator.choose('Open anyway');
        assert.deepEqual(numbersOf(await operator.toList()), []);
        operator.assertNothingElse();
    },

    async shown() {
        const directory = onServer('Fresh');
        const operator = await suite.operator('shown');
        const server = await suite.serve();

        // --- there is nothing yet, neither here nor there
        server.answerInstead = (request, response) => request.url === '/api/applications' && ( response.end('{ "applications": [] }'), true );
        await open(operator, server);
        assert.match(( await operator.state() ).library, / No application is installed yet\. .* The server offers no applications\. /);
        server.answerInstead = null;
        await askAnew(operator);

        /** The cards of an application in a part of the start screen: [its name, what stands below it, its buttons]. */
        const cards = async (part, application) => {
            const all = await operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-library .part')].filter(element => element.querySelector('h2')?.textContent === ${JSON.stringify(part)})
                .flatMap(element => [...element.querySelectorAll('.card')])
                .map(card => [card.querySelector('.name').textContent, card.querySelector('.detail').textContent.split(' · '), [...card.querySelectorAll('button')].map(button => button.textContent)])`);

            return all.filter(([, [folder]]) => folder === application);
        };

        // --- an application with two .pff files for the operator, and one that only the others start
        const pff = (description, options) => pffOf({ application: '..\\Census.ent', description, data: ['..\\Census.csdb'], ...options });

        await installFromComputer(operator, 'folder', 'Census', {
            ...filesOf('Census', PROGRAM, { description: 'The households' }), 'Persons/Persons.pff': pff('The persons'), 'Persons/Hidden.pff': pff('Hidden', { more: HIDDEN })
        });

        const [households, persons, ...others] = await cards('On this device', 'Census');

        assert.match(households[1].pop(), /^installed \d/);
        assert.match(persons[1].pop(), /^installed \d/);
        assert.deepEqual([households, persons, others], [['The households', ['Census', 'Census.pff'], ['Open', 'Data…', 'Remove']], ['The persons', ['Census', 'Persons/Persons.pff'], ['Open']], []]);

        await operator.page.clickElement(`[...${ROOT}.querySelectorAll('.cs-library .card')].find(card => card.querySelector('.name').textContent === 'The persons').querySelector('button')`);
        await operator.toList();
        assert.equal(await operator.evaluate('document.title'), 'The persons – CSEntry Web');
        await operator.leave();

        // --- an application of the server: what stands below its name after the size of its files, and its button
        const ofServer = async () => {
            const [[name, [, files, ...state], buttons]] = await cards('On the server', 'Fresh');

            return [name, files.replace(/, .*/, ''), ...state, ...buttons];
        };

        assert.deepEqual(await ofServer(), ['Fresh', '2 files', 'Install']);

        await installFromComputer(operator, 'folder', 'Fresh', filesOf('Fresh', PROGRAM, { data: ['.\\Fresh Data.csdb'] }));
        assert.deepEqual(await ofServer(), ['Fresh', '2 files', 'installed from this computer', 'Install this version']);
        await operator.start('Fresh');
        await operator.enterCase(1, 'with the version of this computer');
        await operator.leave();

        assert.equal(( await press(operator, 'Fresh', 'Install this version') ).notice, 'Fresh was updated: 2 files written. Its data was kept as it was.');
        assert.deepEqual(await ofServer(), ['Fresh', '2 files', 'installed', 'Install again']);

        // (the next version has a name for the operator)
        fs.writeFileSync(path.join(directory, 'news.txt'), 'of the second version');
        fs.writeFileSync(path.join(directory, 'Fresh.pff'), filesOf('Fresh', null, { description: 'The newest', data: ['.\\Fresh Data.csdb'] })['Fresh.pff']);
        await askAnew(operator);
        assert.deepEqual(await ofServer(), ['The newest', '3 files', 'a newer version is available', 'Update']);

        await installFromComputer(operator, 'archive', 'Fresh', filesOf('Fresh', PROGRAM, { data: ['.\\Fresh Data.csdb'] }));
        assert.deepEqual(await ofServer(), ['The newest', '3 files', 'installed from this computer', 'Install this version']);
        assert.deepEqual(numbersOf(await operator.start('Fresh')), [1]);
        operator.assertNothingElse();
    },

    async data() {
        const operator = await suite.operator('data');
        const folder = await suite.downloads(operator.page);

        await open(operator, await suite.serve());
        await install(operator, 'Keep');

        // --- nothing was collected yet
        await operator.page.clickElement(operator.card('Keep', 'Data…'));
        assert.match(await operator.dialog('the answer'), /This application has no data files yet\./);
        await operator.choose('OK');

        // --- the data is downloaded, to be sent by other means: the cases, and a text that the logic has written
        await operator.start('Keep');
        await operator.enterCase(1, 'to be sent');
        await operator.leave();
        await putOnDevice(operator, { 'Keep/Texts/diary.txt': 'of the operator' });

        /** Chooses a file in the list of the data files, or none. */
        const download = async file => {
            await operator.page.clickElement(operator.card('Keep', 'Data…'));
            assert.match(await operator.dialog('the list of the data files'),
                         /^Download a data file of Keep File Size Keep Data\.csdb \d+(\.\d+)? (KB|MB) Texts\/diary\.txt 15 bytes OK Cancel$/);

            if( file !== null )
                await operator.page.clickElement(`[...${ROOT}.querySelectorAll('.cs-overlay tr')].find(row => row.innerText.startsWith(${JSON.stringify(file)}))`);

            await operator.choose(( file !== null ) ? 'OK' : 'Cancel');
        };

        await download(null);
        await download('Texts/diary.txt');
        assert.equal(String(await suite.downloaded(folder, 'diary.txt')), 'of the operator');
        assert.deepEqual(fs.readdirSync(folder), ['diary.txt'], 'nothing was downloaded after "Cancel"');

        await download('Keep Data.csdb');
        assert.equal(crypto.createHash('sha256').update(await suite.downloaded(folder, 'Keep Data.csdb')).digest('base64'),
                     ( await onDevice(operator, 'Keep') )['/CSPro/csentry/Keep/Keep Data.csdb'], 'the file on the device is what was downloaded');
        assert.match(JSON.stringify(await operator.stored('Keep')), /to be sent/);

        // --- an application that works with the data of another one is removed: the data stays
        const installReader = () => installFromComputer(operator, 'folder', 'Reader', filesOf('Reader', PROGRAM, { data: ['..\\Keep\\Keep Data.csdb'] }));

        await installReader();

        /** Presses "Remove"; returns the question. */
        const askToRemove = async name => {
            await operator.settle(current => current.phase === 'library' && current.dialogs === 0, 'the start screen');
            await operator.page.clickElement(operator.card(name, 'Remove'));

            return operator.dialog('the question');
        };

        const removed = async name => assert.equal(( await saidAfter(operator, () => operator.choose('Remove')) ).notice, `${name} was removed.`);
        const before = await onDevice(operator, 'Keep');

        assert.match(await askToRemove('Reader'),
                     /Remove Reader from this device\? This data stays, because other applications work with it: \.\.\/Keep\/Keep Data\.csdb \(also of Keep\)\. Remove Cancel$/);
        await removed('Reader');
        assert.deepEqual(await onDevice(operator, 'Keep'), before);
        assert.equal(await operator.hasCard('Reader', 'Open'), false);

        // --- the application in whose folder the data is: what the other one works with stays there
        await installReader();
        assert.match(await askToRemove('Keep'),
                     / Its data will be removed too \(Texts\/diary\.txt\)\. .* This data stays, because other applications work with it: Keep Data\.csdb \(also of Reader\)\. Remove Cancel$/);
        await removed('Keep');
        assert.equal(await operator.hasCard('Keep', 'Open'), false);
        assert.deepEqual(Object.keys(await onDevice(operator, 'Keep')), ['/CSPro/csentry/Keep/Keep Data.csdb']);
        assert.deepEqual(numbersOf(await operator.start('Reader')), [1]);
        await operator.leave();

        // --- the data goes with the last application that works with it, and only when the operator says so
        for( const answer of [() => operator.choose('Cancel'), () => operator.page.press('Escape'), () => operator.page.press('Enter')] ) {
            assert.match(await askToRemove('Reader'),
                         /Remove Reader from this device\? Its data will be removed too \(\.\.\/Keep\/Keep Data\.csdb\)\. Download the data first if it has not been sent anywhere\. Remove Cancel$/);
            await answer();
            await operator.settle(current => current.dialogs === 0, 'the question to go');
            assert.equal(await operator.hasCard('Reader', 'Open'), true);
        }

        await askToRemove('Reader');
        await removed('Reader');
        await askAnew(operator);
        assert.equal(await operator.hasCard('Reader', 'Open'), false);
        assert.deepEqual(await onDevice(operator, 'Keep'), { });

        await install(operator, 'Keep');
        assert.deepEqual(numbersOf(await operator.start('Keep')), []);
        operator.assertNothingElse();
    },

    async network() {
        const operator = await suite.operator('network');
        const server = await suite.serve();
        const { page } = operator;
        const isAsked = request => request.url.startsWith('/api/');
        const held = [];

        /** From the application to the start screen, whatever the server says. */
        const leave = async () => {
            await operator.menu('File', 'open');
            await operator.settle(current => current.phase === 'library', 'the start screen');
        };

        // --- the server takes its time to say what it offers: what is on this device does not wait for that
        server.answerInstead = (request, response) => isAsked(request) && held.push([request, response]) > 0;

        // (a browser with its cache asks for the same thing again only when it has an answer, or after 20 seconds)
        await page.send('Network.setCacheDisabled', { cacheDisabled: true });

        await page.goto(server.url);
        await operator.settle(current => current.phase === 'library' && /Asking the server…/.test(current.library), 'the start screen', START);

        assert.equal(( await installFromComputer(operator, 'folder', 'Local', filesOf('Local')) ).notice, 'Local was installed.');
        await operator.start('Local');
        await operator.enterCase(1, 'without the server');
        await leave();
        await operator.start('Local');
        await leave();
        assert.match(( await operator.state() ).library, /Asking the server…/);

        // (Its answer comes while the operator holds the button of the mouse down, on something else. And what the page had asked
        // before is answered last: that the server has nothing, as it was at that time.)
        const { x, y } = await page.locate(operator.card('Local', 'Open'));

        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });

        server.answerInstead = null;
        server.emit('request', ...held.pop());
        await page.waitFor(operator.card('Keep', 'Install'), { what: 'the applications of the server' });
        assert.ok(held.length > 0, 'the page has asked more than once');
        held.splice(0).forEach(([, response]) => response.end('{ "applications": [] }'));

        // (when this is answered, those have arrived)
        await operator.evaluate(`fetch('/api/status').then(response => response.text())`);
        assert.equal(await operator.hasCard('Keep', 'Install'), true, 'the newest answer counts');

        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await operator.settle(current => current.phase === 'listing', 'the application on which the mouse was pressed and released');
        await page.send('Network.setCacheDisabled', { cacheDisabled: false });
        await leave();
        await askAnew(operator);

        // --- a network that asks its users to sign in answers everything with a page of its own
        const PORTAL = 'Something else than the server of CSEntry Web answered. A network that asks its users to sign in does that: open another page and sign in.';

        const signIn = response => {
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end('<!DOCTYPE html><title>Welcome</title><h1>Sign in to use the network of this hotel</h1>');
        };

        const askToSignIn = (request, response) => isAsked(request) && ( signIn(response), true );

        server.answerInstead = askToSignIn;

        const saysWhoAnswers = () => operator.waitFor(current => current.library.includes(`The server's applications cannot be listed: ${PORTAL}`), 'the start screen to say who answers');

        assert.equal(( await press(operator, 'Keep', 'Install') ).problem, `Installing Keep did not work. ${PORTAL}`);
        await saysWhoAnswers();
        await operator.start('Local');
        await leave();

        // (asked too early, and then once more)
        server.answerInstead = (request, response) => isAsked(request) && held.push([request, response]) > 0;
        await operator.press('.cs-library', 'Ask again');
        await operator.waitFor(current => current.library.includes('Asking the server…') && held.length > 0, 'the page to ask the server');

        // (what is held can be what the start screen had asked before: the browser sends the next question when that is answered)
        server.answerInstead = askToSignIn;
        held.splice(0).forEach(([, response]) => signIn(response));
        await saysWhoAnswers();

        server.answerInstead = null;
        await operator.press('.cs-library', 'Ask again');
        await page.waitFor(operator.card('Keep', 'Install'), { what: 'the applications of the server' });

        // --- the network goes away and comes back: nobody has to ask again
        const setOffline = offline => page.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

        await setOffline(true);
        await operator.start('Local');
        await leave();
        await operator.waitFor(current => /The server's applications cannot be listed: The server cannot be reached\./.test(current.library),
                               'the start screen to say that there is no network');

        await setOffline(false);
        await page.waitFor(operator.card('Keep', 'Install'), { what: 'the applications of the server, now that the network is back' });
        assert.doesNotMatch(( await operator.state() ).library, /cannot be listed/);

        operator.assertNothingElse(/net::ERR_INTERNET_DISCONNECTED/);
    },

    async stalled() {
        const directory = onServer('Slow');
        const operator = await suite.operator('stalled');
        const server = await suite.serve();

        await open(operator, server);
        await install(operator, 'Keep');

        /** Has the server give the beginning of a file, and then a byte now and again: it never ends, and the page does not give it up either. */
        const stallAt = address => {
            server.answerInstead = ( address === null ) ? null : (request, response) => {
                if( request.url !== address )
                    return false;

                response.writeHead(200, { 'Content-Length': PROGRAM.length });
                response.write(PROGRAM.subarray(0, 1000));

                const timer = setInterval(() => response.write('x'), 1000);

                response.on('close', () => clearInterval(timer));

                return true;
            };
        };

        /** Installs, waits until the download gets nowhere, and cancels that. */
        const cancel = async (caption, shown) => {
            await pressInList(operator, operator.card('Slow', caption));
            await operator.waitFor(current => shown.test(current.library), 'the page to show how much has arrived');
            assert.deepEqual(await operator.usable(), [], 'nothing else can be asked for meanwhile');

            return saidAfter(operator, () => operator.press('.cs-library', 'Cancel'));
        };

        stallAt('/api/applications/Slow/manifest');
        assert.equal(( await cancel('Install', /Installing Slow…/) ).notice, 'The installation was canceled.');

        stallAt('/applications/Slow/Slow.pen');
        assert.equal(( await cancel('Install', /Installing Slow: \d of 2 files, 1\S+ (bytes|KB)/) ).notice, 'The installation was canceled. Nothing was installed.');
        assert.equal(await operator.hasCard('Slow', 'Open'), false);

        // what is on the device can be used again, and the installation can be tried again
        await operator.start('Keep');
        await operator.leave();
        stallAt(null);

        // (once everything is there, it is written in one step, which nobody can cancel)
        await operator.holdStorage();
        await pressInList(operator, operator.card('Slow', 'Install'));
        await operator.waitFor(current => current.library.includes('Installing Slow: 2 of 2 files, '), 'the page to have all files');
        assert.doesNotMatch(( await operator.state() ).library, /Cancel/);
        await operator.releaseStorage();
        await operator.start('Slow');
        await operator.enterCase(1, 'before the update');
        await operator.leave();

        // --- the same with an update
        const before = await onDevice(operator, 'Slow');

        fs.writeFileSync(path.join(directory, 'Slow.pff'),
                         fs.readFileSync(path.join(directory, 'Slow.pff'), 'utf8').replace('AppType=Entry', 'AppType=Entry\r\nDescription=Slow, the second'));
        await askAnew(operator);

        stallAt('/applications/Slow/Slow.pen');
        assert.equal(( await cancel('Update', /Installing Slow, the second: \d of 2 files, /) ).notice, 'The installation was canceled. The version on this device was not changed.');
        assert.deepEqual(await onDevice(operator, 'Slow'), before);
        assert.deepEqual(numbersOf(await operator.start('Slow')), [1]);

        operator.assertNothingElse(/net::ERR_ABORTED/);
    },

    async opening() {
        const operator = await suite.operator('opening');
        const { page } = operator;

        await open(operator, await suite.serve());
        await install(operator, 'Keep');
        await install(operator, 'Second');

        /** Clicks where a button of an application is, whether it can be pressed or not. */
        const clickAt = async (application, caption) => {
            const { x, y } = await operator.evaluate(`(() => {
                const card = [...${ROOT}.querySelectorAll('.cs-library .card')].find(card => card.querySelector('.detail').textContent.startsWith(${JSON.stringify(application)}));
                const box = [...card.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(caption)}).getBoundingClientRect();

                return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
            })()`);

            await page.click(x, y);
        };

        // --- an application is being opened, and the browser has not stored its new data file yet
        await operator.holdStorage();
        await page.clickElement(operator.card('Second', 'Open'));
        await operator.waitFor(current => current.busy && /Opening Second\.pff…/.test(current.library), 'the application to be opened');
        assert.deepEqual(await operator.usable(), []);

        await clickAt('Second', 'Remove');
        await clickAt('Keep', 'Open');
        assert.equal(( await operator.state() ).dialogs, 0);

        // (a folder that was chosen before arrives now: the browser took its time to list it)
        await choose(operator, 'folder', onThisComputer('folder', 'Third', filesOf('Third')));

        await operator.releaseStorage();
        await operator.toList();
        assert.equal(await operator.evaluate('document.title'), 'Second – CSEntry Web');
        assert.deepEqual(numbersOf(await operator.enterCase(1, 'in the second one')), [1]);
        assert.equal(( await saidAfter(operator, () => operator.menu('File', 'open')) ).notice, 'Third was installed.');

        // --- behind a question neither the mouse nor the keyboard gets to the start screen
        await page.clickElement(operator.card('Second', 'Remove'));
        await operator.dialog('the question');
        await clickAt('Second', 'Open');

        for( let count = 0; count < 8; ++count ) {
            await page.press('Tab');
            assert.equal(await operator.evaluate(`!!${ROOT}.activeElement?.closest('.cs-library')`), false, `the keyboard is on the start screen after ${count + 1} times Tab`);
        }

        assert.equal(( await operator.state() ).phase, 'library');
        assert.equal(( await operator.state() ).dialogs, 1);

        // --- an application is being removed
        await operator.holdStorage();

        const removing = saidAfter(operator, () => operator.choose('Remove'));

        await operator.waitFor(current => /Removing Second…/.test(current.library), 'the application to be removed');
        assert.deepEqual(await operator.usable(), []);
        await operator.releaseStorage();
        assert.equal(( await removing ).notice, 'Second was removed.');
        assert.equal(await operator.hasCard('Second', 'Open'), false);
        operator.assertNothingElse();
    },

    async chains() {
        const operator = await suite.operator('chains');
        const { page } = operator;

        await open(operator, await suite.serve());

        const install = (name, file, others) => installChain(operator, name, file, others);

        /** Leaves an application with "Exit"; returns what the start screen says. */
        const exit = () => saidAfter(operator, () => operator.menu('File', 'exit'));

        // --- another application
        await install('First', 'Next.pff', { ...filesOf('Next', PROGRAM, { more: HIDDEN }), ...filesOf('Asked', PROGRAM, { more: HIDDEN }) });
        await operator.start('First');
        await operator.enterCase(1, 'in the first one');
        await operator.menu('File', 'exit');
        await page.waitFor(`document.title === 'Next – CSEntry Web'`, { what: 'the next application' });
        assert.deepEqual(numbersOf(await operator.toList()), []);
        assert.deepEqual(numbersOf(await operator.enterCase(2, 'in the next one')), [2]);
        await operator.menu('File', 'exit');

        const { library } = await operator.library();

        assert.doesNotMatch(library, /could not be opened|to run next/);

        // ("Open" leads to the start screen, and not to the next one)
        assert.deepEqual(numbersOf(await operator.start('First')), [1]);
        await operator.leave();

        // (what logic asks for with execpff goes before what the .pff file names: this is how the engine passes it on to the page)
        await operator.start('First');
        await operator.evaluate(`${VIEW}._ui.notify('execPff', { path: '/CSPro/csentry/First/Asked.pff' })`);
        await operator.menu('File', 'exit');
        await page.waitFor(`document.title === 'Asked – CSEntry Web'`, { what: 'the application that the logic asked for' });
        await operator.toList();
        await operator.leave();

        // --- a newer CSPro compiled the next one
        await putOnDevice(operator, { 'First/Next.pen': REFUSED.Later.program });
        await operator.start('First');

        const { problem, offers } = await saidAfter(operator, async () => {
            await operator.menu('File', 'exit');
            assert.match(( await operator.window('the window that says why it does not open') ).text, REFUSED.Later.says);
            await operator.choose('OK');
        });

        assert.match(problem, /^Next\.pff could not be opened\. /);
        assert.match(problem, REFUSED.Later.says);
        assertOffer(offers, true, 'the next application');

        // --- what CSEntry Web does not run
        for( const [name, file, others, why] of [
            ['To nothing', 'Nothing.pff', { }, 'There is no such file.'],
            ['To a folder', 'Reports', { 'Reports/first.html': '<h1>The report</h1>' }, 'There is no such file.'],
            ['To a page', 'Report.pff', { 'Report.pff': pffOf({ appType: 'View', application: '.\\report.html' }), 'report.html': '<h1>The report</h1>' },
             'That is a page to view, and CSEntry Web runs data entry only.'],
            ['To a program', 'report.html', { 'report.html': '<h1>The report</h1>' }, 'CSEntry Web runs the .pff files of data entry applications only.']
        ] ) {
            await install(name, file, others);
            await operator.start(name);
            assert.equal(( await exit() ).problem, `The application asked for /CSPro/csentry/${name}/${file} to run next. ${why}`);
        }

        // --- two that name each other, and neither of them has anything for the operator to do
        const round = other => ['', '[DataEntryInit]', 'StartMode=Modify;777', 'Lock=CaseListing', ...onExit(other)];

        await installFromComputer(operator, 'folder', 'Round', {
            ...filesOf('Round', PROGRAM, { more: round('About.pff') }),
            ...filesOf('About', PROGRAM, { more: [...round('Round.pff'), ...HIDDEN] })
        });

        // (whenever the operator opens one of them, it begins anew)
        for( const time of ['the first', 'the second'] ) {
            await page.clickElement(operator.card('Round', 'Open'));

            for( const name of ['Round', 'About', 'Round', 'About'] ) {
                await operator.window(`${name} to say that it does not find the case, ${time} time`,
                                      new RegExp(`^${name} The case that the PFF file names with StartMode is not in the data file\\. Its key is "777"\\.`));
                await operator.choose('OK');
            }

            assert.match(( await operator.library() ).library, /The applications kept starting each other, so they were stopped\./);
        }

        operator.assertNothingElse();
    },

    async between() {
        const operator = await suite.operator('between');
        const { page } = operator;

        await open(operator, await suite.serve());
        await operator.keepsAll();
        await installChain(operator, 'First', 'Next.pff', filesOf('Next', PROGRAM, { more: HIDDEN }));
        await operator.start('First');

        // the first one has been closed, and the next one is being opened: the browser has not stored its new data file yet
        await operator.holdStorage();
        await operator.menu('File', 'exit');
        await operator.waitFor(current => current.busy && /Opening Next\.pff…/.test(current.library), 'the next application to be opened');

        // (a browser says whenever it likes that a page can be installed)
        await operator.evaluate(`window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true }))`);

        await operator.releaseStorage();
        await page.waitFor(`document.title === 'Next – CSEntry Web'`, { what: 'the next application' });
        await operator.toList();
        assert.deepEqual(numbersOf(await operator.enterCase(1, 'in the next one')), [1]);
        operator.assertNothingElse();
    },

    async postponed() {
        const operator = await enter('postponed', 'Survey 2026');
        const version2 = onThisComputer('folder', 'Survey 2026', filesOf('Survey 2026', PROGRAM, { description: 'The second version', data: ['.\\Survey 2026 Data.csdb'] }));
        const pff = '/CSPro/csentry/Survey 2026/Survey 2026.pff';
        const before = ( await onDevice(operator, 'Survey 2026') )[pff];

        await operator.beginCase(1);

        // (the browser gives the files of a large folder some seconds after the operator has chosen it)
        await operator.page.chooseFiles(FROM_COMPUTER.folder.input, [version2]);
        await operator.waitFor(current => current.status === 'What you chose on the start page is installed when this application is closed.', 'the page to say when it is installed');

        await operator.page.type('entered meanwhile');
        await operator.page.press('Enter');
        await operator.atField('KEEP_ID');
        await operator.page.press('Escape');
        await operator.settle(current => current.phase === 'listing', 'the list of cases');
        assert.equal(( await onDevice(operator, 'Survey 2026') )[pff], before, 'the application that is open stays as it is');

        // two more: one that does not run here, and one that does
        for( const [name, program] of [['Later', REFUSED.Later.program], ['Another', PROGRAM]] )
            await choose(operator, 'archive', onThisComputer('archive', name, filesOf(name, program)));

        const { notice, problem, offers } = await saidAfter(operator, () => operator.menu('File', 'open'));

        assert.equal(notice, 'Survey 2026 was updated: 2 files written. Its data was kept as it was.\n\nAnother was installed.');
        assert.ok(problem?.startsWith('Installing Later.zip did not work. This CSEntry Web does not run Later.pen. Nothing was installed.\n\n'), problem);
        assert.match(problem, REFUSED.Later.says);
        assertOffer(offers, true, 'the application that was refused before another one was installed');

        assert.deepEqual(numbersOf(await operator.start('Survey 2026')), [1]);
        assert.equal(await operator.evaluate('document.title'), 'The second version – CSEntry Web');

        // (it is installed once)
        await operator.leave();
        assert.doesNotMatch(( await operator.state() ).library, /was updated/);
        assert.equal(await operator.hasCard('Another', 'Open'), true);
        operator.assertNothingElse();
    },

    async full() {
        const directory = onServer('Survey 2027');
        const operator = await suite.operator('full');
        const server = await suite.serve();

        // (the files of CSEntry Web itself take about half of this)
        await operator.page.send('Storage.overrideQuotaForOrigin', { origin: new URL(server.url).origin, quotaSize: 40000000 });
        await open(operator, server);
        await install(operator, 'Survey 2027');
        await operator.keepsAll();
        await askAnew(operator);
        await operator.evaluate(FILL_STORAGE);

        fs.writeFileSync(path.join(directory, 'news.txt'), 'of the second version');

        // an update has been made, and can be worked with until the page is closed
        const { problem } = await press(operator, 'Survey 2027', 'Install again');

        assert.equal(problem, 'Survey 2027 was updated, but the browser did not store the new files (its storage is full). If this page is closed or loaded again ' +
                              'before the browser stores files again, the version before the update comes back.');
        assert.ok(Object.hasOwn(await onDevice(operator, 'Survey 2027'), '/CSPro/csentry/Survey 2027/news.txt'));

        // a new application is not there at all
        assert.equal(( await press(operator, 'Keep', 'Install') ).problem,
                     'Installing Keep did not work. Keep was not installed: the browser did not store its files (its storage is full).');
        assert.equal(await operator.hasCard('Keep', 'Open'), false);

        // the page is loaded again: this is what the operator was told
        await askAnew(operator);
        assert.equal(await operator.hasCard('Survey 2027', 'Open'), true);
        assert.equal(Object.hasOwn(await onDevice(operator, 'Survey 2027'), '/CSPro/csentry/Survey 2027/news.txt'), false);

        // an application is removed
        await operator.page.clickElement(operator.card('Survey 2027', 'Remove'));
        assert.equal(( await saidAfter(operator, () => operator.choose('Remove')) ).problem,
                     'Survey 2027 was removed, but the browser did not store that (its storage is full). If this page is closed or loaded again before the browser ' +
                     'stores files again, the application comes back with its data.');
        operator.assertNothingElse(/QuotaExceededError/);
    },

    async engine() {
        const operator = await suite.operator('engine');
        const server = await suite.serve();

        /** Has the server answer for the engine's program in another way. */
        const answerWith = answer => {
            server.answerInstead = (request, response) => /^\/CSPro\.wasm/.test(request.url) && ( answer(response), true );
        };

        const failed = () => operator.waitFor(current => current.phase === 'failed', 'the page to say that it could not start', START);

        answerWith(response => response.writeHead(404).end());
        await operator.page.goto(server.url);
        assert.match(( await failed() ).library, /CSEntry Web could not start\. CSPro\.wasm, a part of the CSPro engine, could not be loaded: the server answered 404\. Try again$/);

        // the connection is lost in the middle of it
        answerWith(response => {
            response.writeHead(200, { 'Content-Type': 'application/wasm', 'Content-Length': 10000000 });
            response.write(Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
            setTimeout(() => response.destroy(), 100);
        });

        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        assert.match(( await failed() ).library, /CSPro\.wasm, a part of the CSPro engine, could not be loaded: the server cannot be reached, or the connection was lost\. Try again$/);

        server.answerInstead = null;
        await operator.isLoadedAgain(() => operator.press('.cs-library', 'Try again'), 60000);
        await operator.library(START);
        await install(operator, 'Keep');
        operator.assertNothingElse(/^404 .*\/CSPro\.wasm|CSPro\.wasm|^\[error\] \[CSEntry Web\] Error: CSPro\.wasm/);
    }
};

await suite.run(parts);
