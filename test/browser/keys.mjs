#!/usr/bin/env node
// Working with the keyboard alone, in a real browser: the menus, the keys of the commands, the answers of a field, and the keys
// that the logic of an application wants to see first.
//
//     npm run test:keys                          all of it
//     node test/browser/keys.mjs menus onkey     some of it, by the names below
//
//   menus        The menus have the keyboard while one is open: Alt and a letter, Alt alone, the arrow keys, letters, Enter, Escape. What
//                was half typed in a field is still there afterwards. The same with the mouse.
//   commands     Each key that a menu shows runs its command, in a case and in the list of the cases. When the command cannot be
//                chosen the key does nothing, and the browser does not do what it would do with it either.
//   alphabets    So do the keys of a keyboard that writes another alphabet.
//   reload       Ctrl+R and F5 are commands while a case is open, wherever the keyboard is, and do not load the page again.
//   ahead        A key of the menus that is pressed while the engine works opens the menu when it is done, and what is typed after it
//                is for the menu.
//   answers      The answers of a field: found by their names, chosen with the keyboard or with a click, which leads on to the next field
//                unless the application wants the Enter key. The codes that can be typed stand beside them.
//   pictures     Answers with pictures are all in sight, or can be scrolled to, and do not cover their field.
//   colors       Answers have the colors that the application gives them, and the one that the field has can be seen.
//   refused      An answer that is refused goes when the next one is typed.
//   numbers      In a number that is there the first digit takes its place, also after a click on it, and all four arrow keys go to
//                another field. In a text, and in a number that is being typed, those to the left and right move in it.
//   background   A page that an application runs behind its form: it runs as long as the application is open.
//   onkey        OnKey of logic sees every key first: it can take it away, make another one of it, say something, and go elsewhere.
//   onchar       OnChar of logic sees every character: typed, composed by an input method, or typed ahead.
//   userbar      The bar that logic makes: its texts, fields, colors and buttons, and what changes in it while somebody types there.
//   lines        In a form for each person, with a roster on it, the operator works on the lines of the person who is shown.
//   filled       A line that logic has filled in, behind the one of the operator, does not go without a question.
//   saved        The list of the cases, where it stands in the place of the case tree, follows a case that logic saves.
//   operator     The window that asks who the operator is does not take nothing for an answer.
//
// It starts servers of its own on free ports and headless Chromes (or Edges) with empty profiles; nothing of
// yours is touched. What the parts have in common, and how they are run, is in parts.mjs.

import assert from 'node:assert/strict';

import { MENUS, OWN_WINDOW_KEYS } from '../../web/components/csentry-mfc-view/app/menus.js';
import { png } from '../helpers/pictures.mjs';
import { ALT, CTRL, SHIFT } from './chrome.mjs';
import { DIALOG_FRAME, QUESTION_TEXT, ROOT, sleep, Suite, VIEW } from './parts.mjs';

const suite = new Suite({ name: 'keys', minutes: 12 });

for( const application of ['Rows', 'Order', 'LevelsOperator', 'Keys', 'Days', 'Moves'] )
    suite.offer(application);


// --------------------------------------------------------------------------------------------------
// what an operator does in several parts
// --------------------------------------------------------------------------------------------------

/** Waits for the list of cases. */
const listed = operator => operator.settle(current => current.phase === 'listing' && current.dialogs === 0, 'the list of cases');

/** What the menus show: the one that is open, and what has the keyboard in them. */
const menusOf = operator => operator.evaluate(`(() => {
    const bar = ${ROOT}.querySelector('.mfc-menubar'), active = ${ROOT}.activeElement;
    const text = element => element?.querySelector('.menu-text')?.textContent ?? element?.textContent ?? null;

    return { open: text(bar.querySelector('.menu-item.open .menu-label')), at: bar.contains(active) ? text(active) : null };
})()`);

/** Waits until the menus are as they should be: the open one, and where the keyboard is. */
async function menus(operator, open, at) {
    for( const start = Date.now(); ; await sleep(40) ) {
        const found = await menusOf(operator);

        if( found.open === open && found.at === at )
            return;

        if( Date.now() - start > 5000 )
            assert.deepEqual(found, { open, at });
    }
}

/** What the current field shows. */
const shown = operator => operator.evaluate(`${ROOT}.querySelector('.cs-field.current')?.value ?? null`);

/** From now on the commands that can be chosen are only written down, and what the browser is left to do with a key. */
const watchCommands = operator => operator.evaluate(`(() => {
    const view = ${VIEW};

    if( !window.commands )
        window.addEventListener('keydown', event => { if( !event.defaultPrevented ) window.leftToBrowser.push(event.key); });

    window.commands = [];
    window.leftToBrowser = [];
    view.runCommand = name => { view._leaveMenus(); if( view._commandState(name).enabled ) window.commands.push(name); };
})()`);

/** What was written down since the last time. */
const watched = operator => operator.evaluate(`(() => {
    const result = { commands: window.commands.splice(0), leftToBrowser: window.leftToBrowser.splice(0) };
    return result;
})()`);

/** The key that a menu shows next to a command, as page.press takes it. */
function keyOfText(text) {
    const parts = text.split(/\+(?=.)/);
    const names = { Esc: 'Escape', Ins: 'Insert', Del: 'Delete', PgUp: 'PageUp', PgDn: 'PageDown', 'Num /': 'NumpadDivide' };
    const name = parts.pop();
    const modifiers = parts.reduce((sum, part) => sum + { Ctrl: CTRL, Shift: SHIFT }[part], 0);

    return [names[name] ?? ( ( /^[A-Z]$/.test(name) && !( modifiers & SHIFT ) ) ? name.toLowerCase() : name ), modifiers];
}

/** All commands of the menus that have a key: [name, the key, whether it can be chosen now]. */
async function commandsWithKeys(operator) {
    const enabled = new Set(await operator.evaluate(`[...${ROOT}.querySelectorAll('.mfc-menubar [data-action]:not(.disabled, .hidden)')].map(entry => entry.dataset.action)`));

    return MENUS.flatMap(([, items]) => items).filter(item => item?.[2]).map(([name, , key]) => [name, key, enabled.has(name)]);
}

/** The answers that are shown beside the current field: { rows: ['1 Upper Ash', …], chosen, at, search }. */
const answersOf = operator => operator.evaluate(`(() => {
    const list = ${ROOT}.querySelector('.cs-responses');

    if( !list )
        return null;

    const text = row => row ? [...row.querySelectorAll('.code, .label')].map(part => part.textContent).join(' ') : null;
    const search = list.querySelector('input[type=search]');

    return {
        rows: [...list.querySelectorAll('.row')].filter(row => !row.hidden).map(text), chosen: text(list.querySelector('.row.selected')), at: text(list.querySelector('.row.at')),
        search: ( search && !search.hidden ) ? search.value : null, isSearching: search === ${ROOT}.activeElement, nothing: !( list.querySelector('.none')?.hidden ?? true )
    };
})()`);

/** Clicks on an answer. */
const clickAnswer = (operator, label) =>
    operator.page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses .row')].find(row => row.querySelector('.label').textContent === ${JSON.stringify(label)})`);

/** The userbar: a line for each item that is shown. */
const barOf = operator => operator.evaluate(`(() => {
    const bar = ${ROOT}.querySelector('.cs-userbar');

    if( !bar || bar.getClientRects().length === 0 )
        return null;

    return [...bar.children].map(item => item.matches('input') ? 'field: ' + item.value : item.matches('button') ? 'button: ' + item.textContent : item.textContent ? 'text: ' + item.textContent : 'space');
})()`);

/** Puts a text in the place of what is selected as somebody does who has copied it: OnKey and OnChar of logic do not see it. */
async function paste(operator, text) {
    const { page } = operator;

    await page.send('Browser.grantPermissions', { origin: new URL(await operator.evaluate('location.href')).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await operator.evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: CTRL, commands: ['paste'] });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: CTRL });
}

/** Waits until the first text of the userbar, in which logic writes the last key, is another one; returns it. */
async function keyInBar(operator, before) {
    await operator.page.waitFor(`${ROOT}.querySelector('.cs-userbar')?.firstElementChild?.textContent !== ${JSON.stringify(before)}`, { what: `another key than "${before}" in the bar` });
    await operator.settle(() => true, 'the engine to be done');

    return operator.evaluate(`${ROOT}.querySelector('.cs-userbar').firstElementChild.textContent`);
}


// the pictures of the answers of Lists: a color each
const COLORS = [[220, 60, 60], [60, 160, 60], [60, 60, 220], [230, 220, 60], [150, 150, 150], [140, 90, 40]];
const PICTURES = Object.fromEntries(COLORS.map((color, index) => [`pictures/color-${index + 1}.png`, png(300, 200, color)]));


const parts = {
    async menus() {
        const operator = await suite.enter('menus', 'Rows');
        const { page } = operator;

        await operator.menu('Mode', 'addCase');
        await operator.fill('ROW_ID', '1');
        await operator.at('P_NAME[1]');
        await page.type('AN');

        // --- Alt and the first letter of a menu
        await page.press('m', ALT);
        await menus(operator, 'Mode', 'Stop');

        // (the commands that cannot be chosen are passed over, and after the last one comes the first)
        await page.press('ArrowRight');
        await menus(operator, 'Edit', 'Insert Group Occurrence');
        await page.press('ArrowDown');
        await menus(operator, 'Edit', 'Insert Group Occurrence After');
        await page.press('ArrowUp');
        await page.press('ArrowUp');
        await menus(operator, 'Edit', 'Review Notes…');
        await page.press('ArrowDown');
        await menus(operator, 'Edit', 'Insert Group Occurrence');
        await page.press('End');
        await menus(operator, 'Edit', 'Review Notes…');
        await page.press('Home');
        await menus(operator, 'Edit', 'Insert Group Occurrence');
        await page.press('ArrowLeft');
        await page.press('ArrowLeft');
        await menus(operator, 'File', 'Open Application…');

        // (what stands before it there depends on the browser)
        await page.press('ArrowLeft');
        await page.press('End');
        await menus(operator, 'Help', 'About CSEntry Web');

        // another menu while one is open
        await page.press('v', ALT);
        await menus(operator, 'View', 'Full Screen');

        // Escape: the case is as it was, and the field has the keyboard
        await page.press('Escape');
        await menus(operator, null, null);
        assert.equal(( await operator.at('P_NAME[1]') ).dialogs, 0);
        assert.equal(await shown(operator), 'AN');
        await page.type('N');
        assert.equal(await shown(operator), 'ANN');

        // --- a letter runs the only command that begins with it, or goes from one of them to the next
        // (the last case cannot be gone to while one is open: its letter does nothing)
        await page.press('n', ALT);
        await page.press('l');
        await sleep(100);
        await menus(operator, 'Navigation', 'Previous Field');
        await page.press('n');
        await menus(operator, null, null);
        await operator.at('P_SEX[1]');
        assert.equal(( await operator.boxes() )['P_NAME[1]'], 'ANN');

        await page.press('e', ALT);
        await menus(operator, 'Edit', 'Insert Group Occurrence');
        await page.press('i');
        await menus(operator, 'Edit', 'Insert Group Occurrence After');
        await page.press('i');
        await menus(operator, 'Edit', 'Insert Group Occurrence');
        await page.press('Tab');
        await menus(operator, null, null);
        await operator.at('P_SEX[1]');

        // Enter runs the command that has the keyboard
        await page.press('n', ALT);
        await page.press('Enter');
        await operator.at('P_NAME[1]');

        // --- Alt alone goes into the menus and out of them, and opens none
        await page.press('Alt');
        await menus(operator, null, 'File');
        await page.press('ArrowRight');
        await menus(operator, null, 'Mode');
        await page.press('Alt');
        await menus(operator, null, null);
        await operator.at('P_NAME[1]');

        await page.press('Alt');
        await page.press('o');
        await menus(operator, 'Options', 'Show Responses');
        await page.press('Escape');
        await page.press('Alt');
        await page.press('ArrowDown');
        await menus(operator, 'File', 'Open Application…');
        await page.press('Escape');

        // (what was done with Alt held down is not Alt alone: a click, or a character that is written with it)
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: ALT });
        await page.clickElement(operator.box('P_NAME[1]'));
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
        await menus(operator, null, null);
        await operator.at('P_NAME[1]');

        // (nor is it when somebody goes to another window with it, where it is released; a menu that is open at that moment
        // is closed)
        const goesAway = () => operator.evaluate(`void window.dispatchEvent(new Event('blur'))`);

        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: ALT });
        await goesAway();
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
        await menus(operator, null, null);
        await page.press('m', ALT);
        await menus(operator, 'Mode', 'Stop');
        await goesAway();
        await menus(operator, null, null);
        await operator.at('P_NAME[1]');

        // --- after a command that only changes what is seen the field has the keyboard again
        for( const isShown of [false, true] ) {
            await page.press('v', ALT);
            await page.press('ArrowDown');
            await menus(operator, 'View', 'Case Tree');
            await page.press('Enter');
            await menus(operator, null, null);
            await operator.at('P_NAME[1]');
            assert.equal(await operator.evaluate(`!!${ROOT}.querySelector('.cs-tree')?.checkVisibility()`), isShown, 'whether the tree of the case is seen');
        }

        // --- the mouse
        const title = name => `[...${ROOT}.querySelectorAll('.menu-label')].find(label => label.textContent === '${name}')`;
        const entry = command => `${ROOT}.querySelector('.menu-item.open [data-action=${command}]')`;

        await page.clickElement(title('Edit'));
        await menus(operator, 'Edit', 'Edit');

        const { x, y } = await page.locate(title('Navigation'));

        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await menus(operator, 'Navigation', 'Navigation');

        // (the keyboard is where the mouse is, and a gray command does nothing)
        const next = await page.locate(entry('nextField'));

        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y });
        await menus(operator, 'Navigation', 'Next Field');
        await page.clickElement(entry('firstCase'));
        assert.equal(( await menusOf(operator) ).open, 'Navigation');
        await page.clickElement(entry('nextField'));
        await operator.at('P_SEX[1]');
        await menus(operator, null, null);

        await page.clickElement(title('View'));
        await menus(operator, 'View', 'View');
        await page.clickElement(title('View'));
        await menus(operator, null, null);
        await operator.at('P_SEX[1]');

        // (a click on the form closes the menu, and is one on the form)
        await page.clickElement(title('View'));
        await page.clickElement(operator.box('P_NAME[1]'));
        await operator.at('P_NAME[1]');
        await menus(operator, null, null);

        // --- in the list of the cases
        await page.press('Escape');
        await operator.windowWithKeyboard('the question what becomes of the case');
        await page.press('m', ALT);
        await sleep(200);
        assert.deepEqual(await menusOf(operator), { open: null, at: null }, 'a menu opens behind a window');
        await operator.answerStop('Partial Save');
        await listed(operator);
        await page.press('ArrowUp');
        await page.press('e', ALT);
        await menus(operator, 'Edit', 'Insert Case');
        await page.press('d');
        assert.match(( await operator.windowWithKeyboard('the question before a case is deleted') ).text, /Delete/);
        await page.press('Escape');
        await listed(operator);

        // (the keyboard is in the list again)
        await page.press('Enter');
        await operator.windowWithKeyboard('the question where to go on in the case', /This is a partially saved case/);
        operator.assertNothingElse();
    },

    async commands(say) {
        const operator = await suite.enter('commands', 'LevelsOperator');
        const { page } = operator;
        let tried = 0;

        // (what these keys do otherwise: a page can be searched, a slash is a character, and in a text there is much to do with the others)
        const OTHERWISE = ['findCase', 'endGroupOcc', 'addCase', 'insertCase', 'deleteCase', 'firstCase', 'prevCase', 'nextCase', 'lastCase'];

        // (Edge takes a picture of the page with this one, and does not give it to the page)
        const keptByBrowser = await operator.evaluate(`navigator.userAgent.includes('Edg/')`) ? ['Ctrl+Shift+S'] : [];

        const tryAll = async where => {
            for( const [name, key, isEnabled] of await commandsWithKeys(operator) ) {
                // (where nothing is open these load the page again: see the part "reload")
                if( where === 'in the list' && ( key === 'F5' || key === 'Ctrl+R' ) )
                    continue;

                if( keptByBrowser.includes(key) )
                    continue;

                const [pressed, modifiers] = keyOfText(key);

                // (these a browser keeps for itself in a tab: the page gets them in a window of its own)
                if( OWN_WINDOW_KEYS.includes(key) )
                    await operator.evaluate(`${ROOT}.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${pressed}', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))`);

                else
                    await page.press(pressed, modifiers);

                const { commands, leftToBrowser } = await watched(operator);

                // ("Find Case" and the search of the answers share a key, and the fields know their own keys)
                if( name === 'nextField' || name === 'previousField' )
                    continue;

                assert.deepEqual(commands, isEnabled ? [name] : [], `${key} ${where} (${name})`);

                if( isEnabled || !OTHERWISE.includes(name) )
                    assert.deepEqual(leftToBrowser, [], `the browser has ${key} ${where}`);

                else if( where === 'in a case' )
                    assert.equal(leftToBrowser.length, 1, `the browser does not get ${key} ${where}`);

                ++tried;
            }
        };

        // (no menu shows a key that does something else in a tab of the browser)
        const hidden = await operator.evaluate(`[...${ROOT}.querySelectorAll('.mfc-menubar .menu-shortcut')].filter(key => getComputedStyle(key).display === 'none').map(key => key.textContent)`);

        assert.deepEqual(hidden.toSorted(), OWN_WINDOW_KEYS.toSorted());

        // --- the list, without a case and with one
        await watchCommands(operator);
        await tryAll('in the list');
        await operator.evaluate(`delete ${VIEW}.runCommand`);
        await operator.menu('Mode', 'addCase');
        await operator.fill('HH_ID', '1');
        await operator.fill('HH_HEAD', 'ANNA');
        await operator.at('P_NAME[1]');

        // --- a case
        await watchCommands(operator);
        await tryAll('in a case');

        // the keys that the menus do not show
        for( const [key, modifiers, command] of [['s', CTRL, 'stop'], ['Escape', SHIFT, 'stop'], ['NumpadDivide', CTRL, 'endGroup']] ) {
            await page.press(key, modifiers);
            assert.deepEqual(( await watched(operator) ).commands, [command], key);
        }

        // what is no command: with Shift, with Alt, and what a browser does with a text (of Ctrl+C and Ctrl+X a page does not even hear here)
        for( const [key, modifiers] of [['F10', SHIFT], ['F4', SHIFT], ['F12', SHIFT], ['F6', ALT], ['a', CTRL], ['z', CTRL], ['Delete', 0], ['Home', CTRL], ['F9', 0]] ) {
            await page.press(key, modifiers);

            const { commands, leftToBrowser } = await watched(operator);

            assert.deepEqual(commands, [], key);
            assert.equal(leftToBrowser.length, 1, `${key} is left to the browser`);
        }

        await operator.evaluate(`delete ${VIEW}.runCommand`);

        // --- one of them for real: the case is stored in part, and the operator goes on in the same field
        // (the Tab key has gone to the next field in the meantime)
        await operator.at('P_AGE[1]');
        await page.press('Tab', SHIFT);
        await operator.at('P_NAME[1]');
        await page.type('BEA');
        await page.press('r', CTRL);
        await operator.read('what the partial save says', /saved/);
        await operator.at('P_NAME[1]');
        assert.equal(await shown(operator), 'BEA');
        assert.equal(( await operator.stored('LevelsOperator') ).cases[0].partial_save_mode !== null, true);

        say(`${tried} keys of the menus`);
        operator.assertNothingElse();
    },

    async alphabets() {
        const operator = await suite.enter('alphabets', 'Rows');
        const { page } = operator;

        // (a case can be stored in part once it has a number)
        await operator.menu('Mode', 'addCase');
        await operator.fill('ROW_ID', '1');
        await operator.at('P_NAME[1]');
        await watchCommands(operator);

        /** A key of a keyboard that writes other letters: what it writes, and the letter in its place on an American one. */
        const press = async (key, place, modifiers) => {
            const base = { key, code: `Key${place}`, windowsVirtualKeyCode: place.charCodeAt(0), nativeVirtualKeyCode: place.charCodeAt(0), modifiers };

            await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
            await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        };

        // Russian: к is where R is, and ь where M is
        await press('к', 'R', CTRL);
        assert.deepEqual(await watched(operator), { commands: ['partialSave'], leftToBrowser: [] });
        await press('ь', 'M', ALT);
        await menus(operator, 'Mode', 'Stop');
        await page.press('Escape');
        await watched(operator);

        // French: the key that writes "m" is somewhere else, and it is the letter that counts
        await press('m', 'A', ALT);
        await menus(operator, 'Mode', 'Stop');
        await page.press('Escape');
        await watched(operator);
        await press('r', 'K', CTRL);
        assert.deepEqual(await watched(operator), { commands: ['partialSave'], leftToBrowser: [] });

        // on a Mac, Option and the key of a menu write a character
        await page.send('Emulation.setUserAgentOverride', {
            userAgent: await operator.evaluate('navigator.userAgent'), platform: 'MacIntel',
            userAgentMetadata: { platform: 'macOS', platformVersion: '15.0.0', architecture: 'arm', model: '', mobile: false }
        });
        await press('µ', 'M', ALT);
        assert.deepEqual(await watched(operator), { commands: [], leftToBrowser: ['µ'] });
        await menus(operator, null, null);
        operator.assertNothingElse();
    },

    async reload() {
        const operator = await suite.enter('reload', 'Order');
        const { page } = operator;

        // --- in the list of the cases nothing is open: the page may be loaded again
        await operator.isLoadedAgain(() => page.press('F5'));
        await operator.library();
        await operator.start('Order');
        await operator.isLoadedAgain(() => page.press('r', CTRL));
        await operator.library();
        await operator.start('Order');

        // --- in a case it is not
        await operator.menu('Mode', 'addCase');
        await operator.fill('PROV', '3');
        await operator.fill('HOUSE', '1');
        await operator.at('HEAD');
        await page.type('ANNA');
        await operator.evaluate('window.sameVisit = true');

        const KEYS = [['F5'], ['F5', CTRL], ['F5', SHIFT], ['R', CTRL | SHIFT], ['r', CTRL]];

        /** Presses all that would load the page again. The last one is a command, unless a window is open: it says what it has done. */
        const pressAll = async (where, { isCommand = false } = { }) => {
            const asked = operator.askedToStay;

            for( const [key, modifiers] of KEYS )
                await page.press(key, modifiers);

            if( isCommand )
                await operator.read(`what the partial save says, ${where}`, /saved/);

            await sleep(300);
            assert.equal(operator.askedToStay, asked, `the browser asks whether to leave the page: ${where}`);
            assert.equal(await operator.evaluate('window.sameVisit === true'), true, `the page was loaded again: ${where}`);
        };

        await pressAll('in a field', { isCommand: true });
        await operator.at('HEAD');
        assert.equal(await shown(operator), 'ANNA');

        // the question text (a link or a button in it can have the keyboard): the keys of the commands work there, too
        // (what was stored is changed first: there is nothing to store otherwise)
        await operator.fill('HEAD', 'ANNA BO');
        await operator.at('AGE');
        await page.waitFor(`/./.test(${QUESTION_TEXT}.contentDocument?.body?.innerText ?? '')`, { what: 'the question text' });
        await operator.evaluate(`${QUESTION_TEXT}.contentWindow.focus()`);
        assert.equal(await operator.evaluate(`${ROOT}.activeElement === ${QUESTION_TEXT}`), true, 'the keyboard is in the question text');
        await pressAll('in the question text', { isCommand: true });

        // (the message is read: the field has the keyboard again)
        await operator.at('AGE');

        // a window of the page itself
        await page.press('F6');
        await operator.windowWithKeyboard('the window that asks where to go');
        await pressAll('in a window of the page');
        assert.equal(( await operator.state() ).dialogs, 1);
        await page.press('Escape');
        await operator.at('AGE');

        // a window that is a page of the engine
        await operator.menu('Edit', 'fieldNote');
        assert.equal(( await operator.windowWithKeyboard('the window for a note') ).page, 'note-edit.html');
        await page.type('forty');
        await pressAll('in a window of the engine');
        assert.equal(( await operator.state() ).dialogs, 1);
        assert.equal(await operator.evaluate(`${DIALOG_FRAME}.contentDocument.activeElement.value`), 'forty');
        await page.press('Escape');
        await operator.at('AGE');
        assert.equal(( await operator.boxes() ).HEAD, 'ANNA BO');
        operator.assertNothingElse();
    },

    async ahead() {
        const operator = await suite.enter('ahead', 'Rows');
        const { page } = operator;

        await operator.menu('Mode', 'addCase');
        await operator.fill('ROW_ID', '1');
        await operator.at('P_NAME[1]');
        await page.type('ANN');

        // --- "Next Field" by its letters, while the engine is still busy with the field before
        await operator.whileEngineWorks(() => page.press('Enter'), async () => {
            await page.press('n', ALT);
            await page.press('p');
        });

        await operator.at('P_NAME[1]');
        await menus(operator, null, null);

        // --- the arrow keys and Enter of a menu
        await operator.whileEngineWorks(() => page.press('Enter'), async () => {
            await page.press('o', ALT);
            assert.deepEqual(await menusOf(operator), { open: null, at: null }, 'the menu opens while the engine works');
        });

        await menus(operator, 'Options', 'Show Responses');
        await page.press('Escape');
        await operator.at('P_SEX[1]');

        // --- a menu that is opened with the mouse meanwhile stays open when the engine is done
        await operator.whileEngineWorks(() => page.press('Tab', SHIFT),
                                        () => page.clickElement(`[...${ROOT}.querySelectorAll('.menu-label')].find(label => label.textContent === 'View')`));
        await page.waitFor(`${VIEW}.page.fieldName === 'P_NAME'`, { what: 'the engine to be at the field before' });
        await menus(operator, 'View', 'View');
        await page.press('Escape');
        await operator.at('P_NAME[1]');
        await page.press('Enter');
        await operator.at('P_SEX[1]');

        // --- the letter that runs a command is not typed in the field, too
        for( const isShown of [false, true] ) {
            await operator.whileEngineWorks(() => page.press(...( isShown ? ['Enter'] : ['Tab', SHIFT] )), async () => {
                await page.press('v', ALT);
                await page.press('f');
            });

            await page.waitFor(`!!${ROOT}.querySelector('.cs-tree')?.checkVisibility() === ${isShown}`, { what: `the form to have ${isShown ? 'no longer' : ''} all the room` });

            if( !isShown ) {
                await operator.at('P_NAME[1]');
                assert.equal(await shown(operator), 'ANN');
            }
        }

        await operator.at('P_SEX[1]');

        // --- and the keys of the commands: to the field before, and there the text of the next one
        await operator.whileEngineWorks(() => page.press('Tab', SHIFT), async () => {
            await page.type('EVA');
            await page.press('Enter');
            await page.type('2');
        });

        await operator.at('P_AGE[1]');

        const { 'P_NAME[1]': name, 'P_SEX[1]': sex } = await operator.boxes();

        assert.deepEqual([name, sex], ['EVA', '2']);
        operator.assertNothingElse();
    },

    async answers() {
        const operator = await suite.enter('answers', 'Lists', { files: PICTURES });
        const { page } = operator;

        const look = async (expected, what = 'the answers beside the field') => {
            for( const start = Date.now(); ; await sleep(40) ) {
                const found = await answersOf(operator);
                const wanted = { ...found, ...expected };

                if( JSON.stringify(found) === JSON.stringify(wanted) )
                    return found;

                if( Date.now() - start > 5000 )
                    assert.deepEqual(found, wanted, what);
            }
        };

        const begin = async number => {
            await operator.menu('Mode', 'addCase');
            await operator.fill('LI_ID', String(number));
            await operator.at('PLACE');
        };

        await begin(1);

        // --- 60 answers: a search, and the codes beside them
        const all = await look({ search: '', isSearching: false, chosen: null, at: null });

        assert.equal(all.rows.length, 60);
        assert.deepEqual(all.rows.slice(0, 6), ['1 Upper Ash', '2 Lower Ash', '3 New Ash', '4 Old Ash', '5 Ash (Town)', '6 Upper Beech']);

        const before = await operator.evaluate(`(() => { const { width, top, bottom } = ${ROOT}.querySelector('.cs-responses').getBoundingClientRect(); return { width, height: bottom - top }; })()`);

        await page.press('f', CTRL);
        await look({ isSearching: true });
        await page.type('OAK');
        await look({ rows: ['41 Upper Oak', '42 Lower Oak', '43 New Oak', '44 Old Oak', '45 Oak (Town)'], at: null, nothing: false });

        // (the window does not change its size under the hands of the operator)
        const after = await operator.evaluate(`(() => { const { width, top, bottom } = ${ROOT}.querySelector('.cs-responses').getBoundingClientRect(); return { width, height: bottom - top }; })()`);

        assert.ok(after.width >= before.width - 1 && Math.abs(after.height - before.height) < 2, `the window was ${JSON.stringify(before)}, and is ${JSON.stringify(after)}`);

        await page.press('ArrowDown');
        await look({ at: '41 Upper Oak' });
        await page.press('ArrowUp');
        await look({ at: '45 Oak (Town)' });
        await page.press('ArrowDown');
        await page.press('ArrowDown');
        await look({ at: '42 Lower Oak' });

        // text that no answer has; Enter goes back to the field then, where the code can be typed
        await page.type('x');
        await look({ rows: [], nothing: true, at: null });
        await page.press('Enter');
        await operator.at('PLACE');
        assert.equal(await shown(operator), '');

        // what the search shows stays as it is until something is chosen; Escape takes it away
        await page.press('f', CTRL);
        await look({ isSearching: true, search: 'OAKx' });
        await page.type('pine');
        await look({ rows: ['46 Upper Pine', '47 Lower Pine', '48 New Pine', '49 Old Pine', '50 Pine (Town)'] });
        await page.press('Escape');
        await operator.at('PLACE');
        assert.equal(( await look({ search: '', isSearching: false }) ).rows.length, 60);

        // (and so does a code that is typed whose answer the search does not show)
        await page.press('f', CTRL);
        await page.type('elm');
        await page.press('Enter');
        await operator.at('PLACE');
        await page.type('4');
        assert.equal(( await look({ chosen: '4 Old Ash', search: '' }) ).rows.length, 60);
        await page.press('Backspace');

        // --- the answer that Enter would choose is seen, and does not stand behind the search
        await page.press('f', CTRL);

        for( const label of all.rows.slice(0, 25) ) {
            await page.press('ArrowDown');

            const { at, isSeen } = await operator.evaluate(`(() => {
                const [list, tools, row] = ['.cs-responses', '.cs-responses .tools', '.cs-responses .row.at'].map(name => ${ROOT}.querySelector(name));
                const [room, search, place] = [list, tools, row].map(element => element.getBoundingClientRect());

                return { at: row.querySelector('.label').textContent, isSeen: place.top >= room.top - 1 && place.bottom <= search.top + 1 };
            })()`);

            assert.deepEqual({ at, isSeen }, { at: label.replace(/^\d+ /, ''), isSeen: true });
        }

        await page.press('Escape');
        await operator.at('PLACE');

        // --- the only answer that is left is chosen with Enter, and the case goes on
        await page.press('f', CTRL);
        await page.type('Old Elm');
        await look({ rows: ['19 Old Elm'] });
        await page.press('Enter');
        await operator.at('SURE');
        assert.equal(( await operator.boxes() ).PLACE, '19');

        // (few answers have no search, and there the key is the browser's)
        assert.deepEqual(await answersOf(operator), { rows: ['1 Yes', '2 No'], chosen: null, at: null, search: null, isSearching: false, nothing: false });

        // --- a click: the author of the application wants the Enter key here
        await clickAnswer(operator, 'No');
        await look({ chosen: '2 No' });
        await sleep(300);
        await operator.at('SURE');
        assert.equal(await shown(operator), '2');
        await clickAnswer(operator, 'Yes');
        await look({ chosen: '1 Yes' });
        await page.press('Enter');
        await operator.at('LETTERS');
        assert.equal(( await operator.boxes() ).SURE, '1');

        // --- letters for codes: they stand beside the answers, too, and can be typed
        await look({ rows: ['BO By boat', 'TR By train', 'FO On foot'] });
        await page.type('TR');
        await operator.at('WORDS');
        assert.equal(( await operator.boxes() ).LETTERS, 'TR');

        // --- nobody types these codes; a click goes on
        await look({ rows: ['Every day', 'Sometimes', 'Never'] });
        await clickAnswer(operator, 'Sometimes');
        await operator.at('LI_NOTE');
        assert.equal(( await operator.boxes() ).WORDS, 'now and then');
        await operator.fill('LI_NOTE', 'a note');

        // --- the answer that is there is seen when the operator comes back, also in a long list
        await operator.at('COLOR');
        await page.clickElement(operator.box('PLACE'));
        await operator.at('PLACE');
        await look({ chosen: '19 Old Elm' });

        const isSeen = await operator.evaluate(`(() => {
            const list = ${ROOT}.querySelector('.cs-responses').getBoundingClientRect(), row = ${ROOT}.querySelector('.cs-responses .row.selected').getBoundingClientRect();
            return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
        })()`);

        assert.ok(isSeen, 'the answer that is chosen is seen');

        // a click on another one
        await clickAnswer(operator, 'New Willow');
        await operator.at('SURE');
        assert.equal(( await operator.boxes() ).PLACE, '58');
        operator.assertNothingElse();
    },

    async pictures() {
        const operator = await suite.enter('pictures', 'Lists', { files: PICTURES, width: 1024, height: 620 });
        const { page } = operator;

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['LI_ID', '1'], ['PLACE', '12'], ['SURE', '1'], ['LETTERS', 'BO'], ['WORDS', 'never'], ['LI_NOTE', 'x']]);
        await operator.at('COLOR');

        const loaded = () => page.waitFor(`(() => { const images = [...${ROOT}.querySelectorAll('.cs-responses img')]; return images.length === 6 && images.every(image => image.complete && image.naturalWidth === 300); })()`,
                                          { what: 'the pictures of the answers' });

        const look = () => operator.evaluate(`(() => {
            const list = ${ROOT}.querySelector('.cs-responses'), rows = [...list.querySelectorAll('.row')];
            const box = list.getBoundingClientRect(), field = ${ROOT}.querySelector('.cs-field.current').getBoundingClientRect();

            return {
                isInWindow: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
                covers: box.top < field.bottom && box.bottom > field.top && box.left < field.right && box.right > field.left,
                isReached: rows.map(row => {
                    row.scrollIntoView({ block: 'nearest' });
                    const { top, bottom } = row.getBoundingClientRect();
                    return top >= box.top - 1 && bottom <= box.bottom + 1;
                })
            };
        })()`);

        const RIGHT = { isInWindow: true, covers: false, isReached: [true, true, true, true, true, true] };

        // when the field is reached for the first time, and when the browser has the pictures already
        // (the list gets its place anew with each picture, a moment after this one can be seen here)
        await loaded();

        for( const start = Date.now(); Date.now() - start < 10000 && JSON.stringify(await look()) !== JSON.stringify(RIGHT); )
            await sleep(40);

        assert.deepEqual(await look(), RIGHT);
        await page.press('Tab', SHIFT);
        await operator.at('LI_NOTE');
        await page.press('Enter');
        await operator.at('COLOR');
        await loaded();
        assert.deepEqual(await look(), RIGHT);

        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses .row')][4].querySelector('img')`);
        await operator.at('LI_LAST');
        assert.equal(( await operator.boxes() ).COLOR, '5');
        operator.assertNothingElse();
    },

    async colors() {
        const operator = await suite.enter('colors', 'Moves');

        await operator.menu('Mode', 'addCase');
        await operator.fill('MV_ID', '1');
        await operator.at('P_NAME[1]');
        await operator.page.press('Enter');
        await operator.at('P_LAST');

        const colors = () => operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-responses .row')].map(row => {
            const { color, backgroundColor } = getComputedStyle(row.querySelector('.label'));
            return { label: row.querySelector('.label').textContent, color, isSeen: color !== getComputedStyle(row).backgroundColor && color !== backgroundColor };
        })`);

        const RIGHT = [{ label: 'Nobody', color: 'rgb(0, 100, 0)', isSeen: true }, { label: 'Somebody', color: 'rgb(192, 0, 0)', isSeen: true }];

        assert.deepEqual(await colors(), RIGHT);

        // the one that the field has stands out, as in any list
        await operator.fill('P_LAST', '1');
        await operator.at('P_END');
        await operator.page.press('Tab', SHIFT);
        await operator.at('P_LAST');
        assert.equal(( await answersOf(operator) ).chosen, '1 Nobody');
        assert.deepEqual(await colors(), [{ label: 'Nobody', color: 'rgb(255, 255, 255)', isSeen: true }, RIGHT[1]]);

        // beside a text box a click enters the answer, as if its code were typed
        await clickAnswer(operator, 'Nobody');
        await operator.at('P_END');
        operator.assertNothingElse();
    },

    async refused() {
        const operator = await suite.enter('refused', 'Rows');
        const { page } = operator;

        await operator.menu('Mode', 'addCase');
        await operator.fill('ROW_ID', '1');
        await operator.fill('P_NAME[1]', 'ANN');
        await operator.at('P_SEX[1]');

        // --- a minus alone is no number: the digit that is typed after the message takes its place
        await page.type('-');
        await operator.read('what is wrong with the minus', /'-' is not a number/);
        await operator.at('P_SEX[1]');
        assert.equal(await shown(operator), '-');
        await page.type('1');
        await operator.at('P_AGE[1]');
        assert.equal(( await operator.boxes() )['P_SEX[1]'], '1');

        // --- so does an answer that the engine refuses
        await page.press('Tab', SHIFT);
        await operator.at('P_SEX[1]');
        await page.type('7');
        await operator.read('that 7 is no answer', /[Oo]ut of range/);
        await operator.at('P_SEX[1]');
        await page.type('2');
        await operator.at('P_AGE[1]');
        assert.equal(( await operator.boxes() )['P_SEX[1]'], '2');
        operator.assertNothingElse();
    },

    async numbers() {
        const operator = await suite.enter('numbers', 'Rows');
        const { page } = operator;

        /** Goes back from the field after the age, and looks at what is there. */
        const back = async (age, key = 'ArrowLeft') => {
            await operator.at('P_WORK[1]');
            await page.press(key);
            await operator.at('P_AGE[1]');
            assert.equal(await shown(operator), age);
        };

        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['ROW_ID', '1'], ['P_NAME[1]', 'ANN'], ['P_SEX[1]', '2'], ['P_AGE[1]', '20']]);

        // --- the arrows go to the field before and to the one after, and a number that is typed is another number
        await back('20');
        await page.press('ArrowRight');
        await back('20', 'ArrowUp');
        await page.press('ArrowDown');
        await back('20');
        await page.type('35');
        assert.equal(await shown(operator), '35');
        await page.press('Enter');

        // --- a click on the number in which the keyboard is already takes nothing away from that
        await back('35');
        await page.clickElement(operator.box('P_AGE[1]'));
        await page.type('4');
        assert.equal(await shown(operator), '4');

        // --- in a number that is being typed they move in it, and a click does, too
        await page.press('ArrowLeft');
        await page.type('1');
        assert.equal(await shown(operator), '14');
        await page.press('Enter');

        // --- who wants to change the number goes to one of its ends
        await back('14');
        await page.press('End');
        await page.press('ArrowLeft');
        await page.type('0');
        assert.equal(await shown(operator), '104');
        await page.press('Enter');

        // --- Backspace takes the last digit away, and not all of them
        await back('104');
        await page.press('Backspace');
        assert.equal(await shown(operator), '10');

        // (with three digits the field is full, and goes on)
        await page.type('5');

        // --- the right button of the mouse is for the menu of the browser: the operator stays in the field, with what was typed
        await back('105');
        await page.type('10');

        const { x, y } = await page.locate(operator.box('P_NAME[1]'));

        for( const type of ['mousePressed', 'mouseReleased'] )
            await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 });

        await operator.at('P_AGE[1]');
        assert.equal(await shown(operator), '10');
        await page.type('4');

        // --- the space bar empties it
        await back('104');
        await page.type(' ');
        assert.equal(await shown(operator), '');
        await page.type('7');
        await page.press('Enter');
        await back('7');
        await page.press('ArrowRight');

        // --- a text is not a number
        await page.clickElement(operator.box('P_NAME[1]'));
        await operator.at('P_NAME[1]');
        await page.press('ArrowRight');
        await page.type(' BO');
        assert.equal(await shown(operator), 'ANN BO');
        await page.press('ArrowLeft');
        await page.press('ArrowLeft');
        await page.type('E');
        await page.press('Enter');
        await operator.at('P_SEX[1]');

        const { 'P_NAME[1]': name, 'P_AGE[1]': age } = await operator.boxes();

        assert.deepEqual([name, age], ['ANN EBO', '7']);
        operator.assertNothingElse();
    },

    async background() {
        // the page says to the server that it runs, and asks the engine for something that only the open application can say
        const html = `<!doctype html>
            <title>Background</title>
            <script src="/action-invoker.js"></script>
            <script>
                const tell = what => fetch('/told?' + encodeURIComponent(what));
                const CSPro = new CSProActionInvoker();

                tell('begins');
                CSPro.Application.getFormFileAsync({ name: 'ORDER_FF' }).then(result => tell('form ' + result.name), error => tell('problem ' + error.message));
                setInterval(() => tell('runs'), 200);
            </script>`;

        const operator = await suite.operator('background');

        suite.offer('Order', { as: 'Behind', files: { 'form-qsf.html': html } });

        const server = await suite.serve();
        const told = [];

        server.answerInstead = (request, response) => {
            if( !request.url.startsWith('/told?') )
                return false;

            told.push(decodeURIComponent(request.url.substring(6)));
            response.end();

            return true;
        };

        const { page } = operator;
        const frames = () => operator.evaluate(`${ROOT}.querySelectorAll('.cs-background-page').length`);
        const count = what => told.filter(line => line === what).length;
        const untilTold = async (what, number = 1) => {
            for( const start = Date.now(); count(what) < number; await sleep(50) )
                assert.ok(Date.now() - start < 20000, `waited for the page to say "${what}"; it said ${JSON.stringify([...new Set(told)])}`);
        };

        /** Opens the application. (Its page has brought no access token, so the operator is asked whether it may use CSPro.) */
        const start = async () => {
            await page.clickElement(operator.card('Behind', 'Open'));
            await operator.window('the question whether the page may use CSPro', /^Allow Access\?/);
            await operator.choose('Yes');
            await operator.toList();
        };

        await operator.open(server.url);
        assert.equal(await frames(), 0);
        await operator.install('Behind');
        await start();
        await untilTold('form ORDER_FF');
        assert.equal(await frames(), 1);

        // nobody sees it, and it does not take the keyboard
        await operator.menu('Mode', 'addCase');
        await operator.fill('PROV', '3');
        await operator.fill('HOUSE', '1');
        await operator.at('HEAD');

        const box = await operator.evaluate(`(() => { const { width, height } = ${ROOT}.querySelector('.cs-background-page').getBoundingClientRect(); return [width, height]; })()`);

        assert.ok(box.every(side => side <= 2), `it is ${box.join(' by ')} large`);

        // it goes on while the operator works, and is not loaded again
        await untilTold('runs', count('runs') + 3);
        await page.press('Escape');
        await operator.answerStop('Discard Changes');
        await listed(operator);
        await untilTold('runs', count('runs') + 3);
        assert.equal(count('begins'), 1);

        // --- it ends with the application, and begins anew with it
        await operator.leave();
        assert.equal(await frames(), 0);

        // (what it has said last can still be on its way)
        for( let before = -1, start = Date.now(); before !== count('runs'); await sleep(1000) ) {
            before = count('runs');
            assert.ok(Date.now() - start < 20000, 'the page still runs after its application was closed');
        }

        await start();
        await untilTold('form ORDER_FF', 2);
        assert.equal(count('begins'), 2);
        await operator.leave();

        // --- when the browser has no service worker while the application is opened (it has deleted that), the page begins as soon as there is one again
        await operator.evaluate(`void ( ${VIEW}.pwaView.canShowPages = () => false )`);
        await operator.start('Behind');
        assert.equal(await frames(), 0);
        await operator.evaluate(`void ( delete ${VIEW}.pwaView.canShowPages, ${VIEW}.pwaView.options.canShowPagesAgain() )`);
        await operator.window('the question whether the page may use CSPro', /^Allow Access\?/);
        await operator.choose('Yes');
        await untilTold('form ORDER_FF', 3);
        assert.equal(count('begins'), 3);
        await operator.leave();

        // --- an application without question texts has none, and one without such a page neither
        await operator.install('Order');
        await operator.start('Order');
        assert.equal(await frames(), 0);
        assert.equal(told.filter(line => line.startsWith('problem')).length, 0, told.find(line => line.startsWith('problem')));
        operator.assertNothingElse();
    },

    async onkey() {
        const operator = await suite.enter('onkey', 'Keys');
        const { page } = operator;

        await operator.menu('Mode', 'addCase');
        await operator.at('KY_ID');
        assert.equal(( await barOf(operator) )[0], 'text: No key yet');

        let last = 'No key yet';

        /**
         * Presses a key, and says what logic has seen: "13 (2)" is the Enter key, and it was the second one. (The first one was Escape. It
         * ended the case that begins by itself when there are none, before the test got to the list of the cases.)
         */
        const press = async (key, modifiers) => {
            await page.press(key, modifiers);
            last = await keyInBar(operator, last);

            return last.replace('Key ', '');
        };

        assert.equal(await press('0'), '48 (2)');
        assert.equal(await press('7'), '55 (3)');
        await operator.at('FIRST');

        // --- the numbers of the keys are those of Windows, with 1000, 2000 and 4000 for Shift, Ctrl and Alt
        assert.equal(await press('a'), '65 (4)');
        assert.equal(await press('ArrowLeft'), '37 (5)');
        assert.equal(await press('Home', SHIFT), '1036 (6)');
        assert.equal(await press('NumpadAdd'), '107 (7)');
        await operator.at('SECOND');

        // --- F10 is no key here, and F9 is Enter
        assert.equal(await press('F10'), '121 (8)');
        await operator.at('SECOND');
        await page.type('half');
        last = await keyInBar(operator, last);
        assert.equal(await press('F9'), '120 (13)');
        await operator.at('AMOUNT');
        assert.equal(( await operator.boxes() ).SECOND, 'half');

        // --- letters as digits, in this field only
        await page.type('jkl');
        await page.waitFor(`${ROOT}.querySelector('.cs-field.current').value === '123'`, { what: 'the letters to be digits' });
        await operator.at('AMOUNT');

        // --- F8 says something, and does nothing else
        last = await operator.evaluate(`${ROOT}.querySelector('.cs-userbar').firstElementChild.textContent`);
        await page.press('F8');
        await operator.read('what logic says about F8', /You pressed F8/);
        await operator.at('AMOUNT');
        assert.equal(await shown(operator), '123');
        last = await operator.evaluate(`${ROOT}.querySelector('.cs-userbar').firstElementChild.textContent`);

        // --- Ctrl+E goes to the last field; what was typed stays
        await page.press('e', CTRL);
        await operator.at('LAST');
        assert.equal(( await operator.boxes() ).AMOUNT, '123');

        // --- the key that opens a menu is one like the others, but what is pressed in the menu is not for logic
        last = await operator.evaluate(`${ROOT}.querySelector('.cs-userbar').firstElementChild.textContent`);
        assert.match(await press('n', ALT), /^4078 /);
        await menus(operator, 'Navigation', 'Previous Field');
        await page.press('ArrowDown');
        await page.press('Escape');
        await operator.at('LAST');
        assert.equal(await operator.evaluate(`${ROOT}.querySelector('.cs-userbar').firstElementChild.textContent`), last);

        // --- what is typed while the engine works goes to logic afterwards, in its order
        await page.clickElement(operator.box('FIRST'));
        await operator.at('FIRST');

        await operator.whileEngineWorks(() => page.press('Enter'), async () => {
            await page.type('two');
            await page.press('F9');
            await page.type('kj');
        });

        await operator.at('AMOUNT');
        await page.waitFor(`${ROOT}.querySelector('.cs-field.current').value === '21'`, { what: 'what was typed ahead' });
        assert.equal(( await operator.boxes() ).SECOND, 'two');

        // --- Ctrl+K ends the case from within logic: the list is there, and the bar is not
        await page.press('k', CTRL);
        await listed(operator);
        assert.equal(await barOf(operator), null);
        assert.deepEqual(( await operator.state() ).cases, []);

        // (and no function of logic sees a key while no case is open)
        await page.press('F10');
        assert.equal(( await operator.state() ).phase, 'listing');
        operator.assertNothingElse();
    },

    async onchar() {
        const operator = await suite.enter('onchar', 'Keys');
        const { page } = operator;

        const isShown = text => page.waitFor(`${ROOT}.querySelector('.cs-field.current')?.value === ${JSON.stringify(text)}`, { what: `the field to have "${text}"` });

        await operator.menu('Mode', 'addCase');
        await operator.fill('KY_ID', '1');
        await operator.at('FIRST');

        // --- a star is no character here, and an e gets an accent
        await page.type('a*be');
        await isShown('abé');
        await page.press('Backspace');
        await isShown('ab');

        // --- a word that an input method puts together
        await page.compose(['s', 'se', 'sea']);
        await isShown('absé' + 'a');
        await page.press('Enter');
        await operator.at('SECOND');
        assert.equal(( await operator.boxes() ).FIRST, 'abséa');

        // --- while the engine works
        await operator.whileEngineWorks(() => page.press('Tab', SHIFT), async () => {
            await page.compose(['e', 'e*', 'e*f']);
            await page.type('*g');
        });

        await operator.at('FIRST');
        await isShown('éfg');

        // --- what is pasted is not typed
        await paste(operator, '*e');
        await isShown('éfg*e');

        // --- Backspace takes a letter away before OnChar is asked, as on Windows: also in an application whose OnChar lets only
        // some characters through, and says so about this one, too
        await operator.evaluate(`(() => {
            const { session } = ${VIEW};

            session.command = async (...parameters) => {
                if( parameters[0] === 'runOnChar' && parameters[1] === 8 ) {
                    delete session.command;
                    return { value: 0, hasRequest: false };
                }

                return Object.getPrototypeOf(session).command.apply(session, parameters);
            };
        })()`);
        await page.press('Backspace');
        await isShown('éfg*');
        assert.equal(await operator.evaluate(`Object.hasOwn(${VIEW}.session, 'command')`), false, 'OnChar was asked about it');
        await page.type('a');
        await isShown('éfg*a');

        // --- # goes back to the first field; the half of a word stays where it was typed
        await page.press('Enter');
        await operator.at('SECOND');
        await page.type('wor');
        await isShown('wor');
        await page.type('#');
        await operator.at('FIRST');
        assert.equal(( await operator.boxes() ).SECOND, 'wor');
        operator.assertNothingElse();
    },

    async userbar() {
        const operator = await suite.enter('userbar', 'Keys');
        const { page } = operator;

        const item = number => `${ROOT}.querySelector('.cs-userbar').children[${number}]`;
        const styleOf = (number, name) => operator.evaluate(`getComputedStyle(${number === null ? `${ROOT}.querySelector('.cs-userbar')` : item(number)}).${name}`);

        await operator.menu('Mode', 'addCase');
        await operator.at('KY_ID');

        // --- all that logic has put into it, but the button for a command that is not there
        assert.deepEqual(await barOf(operator), ['text: No key yet', 'button: Next question', 'button: First?', 'field: write here     ', 'space', 'button: Delete line', 'button: Only once']);
        assert.equal(await styleOf(null, 'backgroundColor'), 'rgb(255, 240, 200)');
        assert.equal(await styleOf(0, 'color'), 'rgb(160, 0, 0)');
        assert.equal(await operator.evaluate(`Math.round(${item(4)}.getBoundingClientRect().width)`), 40);

        // (the field is as wide as the text that it was made with, and takes a longer one)
        assert.ok(await operator.evaluate(`(() => {
            const field = ${item(3)}, canvas = document.createElement('canvas').getContext('2d');

            canvas.font = getComputedStyle(field).font;
            return parseFloat(getComputedStyle(field).width) > canvas.measureText('0'.repeat(15)).width - 0.1;
        })()`), 'the field has room for 15 characters');

        // --- the button for a command
        await page.type('01');
        await operator.at('FIRST');
        await page.type('bob');
        await page.clickElement(item(1));
        await operator.at('SECOND');
        assert.equal(( await operator.boxes() ).FIRST, 'bob');

        // --- a button that calls a function, with what its arguments were when it was made
        await page.clickElement(item(2));
        await operator.read('what the button says', /The first field has/);
        await operator.at('SECOND');

        // --- the field of the bar: what is typed there is for logic when Enter is pressed, and OnKey does not see it
        const key = await operator.evaluate(`${item(0)}.textContent`);

        await page.clickElement(item(3));
        await operator.evaluate(`${item(3)}.select()`);
        await page.type('hello /');
        assert.equal(await operator.evaluate(`${item(3)}.value`), 'hello /');
        assert.equal(await operator.evaluate(`${item(0)}.textContent`), key);
        await page.press('Enter');
        await operator.read('what logic has read in the field', /The bar has hello \/ in the field 60003/);
        await operator.settle(current => current.dialogs === 0, 'the window to be closed');

        // (Escape there goes back to the form, and does not stop the case)
        await page.clickElement(item(3));
        await page.press('Escape');
        assert.equal(( await operator.at('SECOND') ).phase, 'entry');

        // --- a button that takes itself away and changes the others
        await page.clickElement(item(6));
        await page.waitFor(`${ROOT}.querySelector('.cs-userbar').children.length === 6`, { what: 'the button to be gone' });
        assert.deepEqual(( await barOf(operator) ).slice(1), ['button: Go on', 'button: And now?', 'field: changed', 'space', 'button: Delete line']);
        assert.equal(await operator.evaluate(`Math.round(${item(4)}.getBoundingClientRect().width)`), 80);

        // --- logic changes the bar while somebody types in it: the text and the keyboard stay there
        await page.clickElement(item(3));
        await page.type('x');
        await operator.evaluate(`${VIEW}.session.command('runOnKey', 65)`);
        await page.waitFor(`${item(0)}.textContent.startsWith('Key 65')`, { what: 'the text of the bar to change' });
        await page.type('y');
        assert.match(await operator.evaluate(`${item(3)}.value`), /xy/);
        await page.press('Escape');

        // --- logic hides it and shows it again
        await operator.at('SECOND');
        await operator.evaluate(`${ROOT}.activeElement.select()`);
        await paste(operator, 'hide');
        await page.press('Enter');
        await operator.at('AMOUNT');
        assert.equal(await barOf(operator), null);
        await page.clickElement(operator.box('SECOND'));
        await operator.fill('SECOND', 'show');
        await operator.at('AMOUNT');
        assert.equal(( await barOf(operator) ).length, 6);

        // --- the button for a command does what it says, and nothing where the command cannot be chosen
        await page.clickElement(item(5));
        assert.equal(( await operator.at('AMOUNT') ).dialogs, 0);
        await operator.fillAll([['AMOUNT', '5'], ['CHOICE', '1'], ['K_NAME[1]', 'ANN'], ['K_AGE[1]', '30'], ['K_NAME[2]', 'BEN'], ['K_AGE[2]', '40']]);
        await operator.at('K_NAME[3]');

        // (in the roster the slash of the number pad is a command. In the field of the bar it is a character; the F keys are commands there, too)
        await page.clickElement(item(3));
        await operator.evaluate(`${item(3)}.select()`);
        await page.press('NumpadDivide');
        assert.equal(await operator.evaluate(`${item(3)}.value`), '/', 'the slash of the number pad in the field of the bar');
        await page.press('F6');
        await operator.windowWithKeyboard('the window for a field', /^Go To/);
        await page.press('Escape');
        await operator.at('K_NAME[3]');
        await page.clickElement(operator.box('K_NAME[1]'));
        await operator.at('K_NAME[1]');
        await page.clickElement(item(5));
        await page.waitFor(`${operator.box('K_NAME[1]')}.value === 'BEN'`, { what: 'the first line to be gone' });
        operator.assertNothingElse();
    },

    async lines() {
        const operator = await suite.enter('lines', 'Days');
        const { page } = operator;

        const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday'];
        const daysShown = async () => { const boxes = await operator.boxes(); return DAYS.map((day, index) => boxes[`D_HOURS[${index + 1}]`]); };
        const statusLine = () => operator.evaluate(`${ROOT}.querySelector('#statusOcc').textContent`);

        /** Waits until the days of the person who is shown are these. */
        const showDays = (days, what) => page.waitFor(`${JSON.stringify(days)}.every((hours, index) => ${VIEW}.formView.inputs.get('D_HOURS:' + ( index + 1 ))?.element.value.trim() === hours)`, { what });

        await operator.menu('Mode', 'addCase');
        await operator.fill('DY_AREA', 'abc');
        await operator.fill('DY_ID', '7');
        await operator.fill('STREET', 'MAIN');

        // --- Ann has worked on three days, and Ben on two
        await operator.fill('D_NAME', 'ANN');

        for( const [index, hours] of ['1', '2', '3'].entries() )
            await operator.fill(`D_HOURS[${index + 1}]`, hours);

        await operator.at('D_HOURS[4]');
        assert.equal(await statusLine(), 'Occurrence 4 of 4');
        await page.press('/', CTRL);
        await operator.fill('D_NAME', 'BEN');
        await operator.fill('D_HOURS[1]', '5');
        await operator.at('D_HOURS[2]');

        // (the second line of Ben, although Ann has three)
        assert.equal(await statusLine(), 'Occurrence 2 of 2');
        await operator.fill('D_HOURS[2]', '6');
        await operator.at('D_HOURS[3]');

        // --- a line of Ben is deleted, one is inserted before and one after it, and they are sorted
        await page.press('Tab', SHIFT);
        await operator.at('D_HOURS[2]');
        await page.press('F3');
        await showDays(['5', '', '6', ''], 'a line before the second one');
        await page.type('4');
        await page.press('Enter');
        await operator.at('D_HOURS[3]');
        await page.press('F3', CTRL);
        await showDays(['5', '4', '6', ''], 'a line after the third one');
        await operator.at('D_HOURS[4]');
        await page.type('9');
        await page.press('Enter');

        // (that was the last day of Ben: there could be somebody else, and the field before is that day)
        await operator.at('D_NAME');
        await showDays(['', '', '', ''], 'nothing of a third person');
        await page.press('Tab', SHIFT);
        await operator.at('D_HOURS[4]');
        await showDays(['5', '4', '6', '9'], 'the days of Ben');
        await page.clickElement(operator.box('D_HOURS[2]'));
        await operator.at('D_HOURS[2]');

        // (now all four lines are taken: the operator is asked before the last one goes)
        await page.press('F3');
        assert.match(( await operator.windowWithKeyboard('the question about the last line') ).text, /There are 4 occurrences, as many as there can be/);
        await page.press('Escape');
        await operator.at('D_HOURS[2]');
        await page.press('F4');
        await showDays(['5', '6', '9', ''], 'the second line to be gone');
        await page.press('F5');
        await operator.window('the question in which order', /Descending/);
        await operator.choose('Descending');
        await showDays(['9', '6', '5', ''], 'the lines from the largest number to the smallest');

        // --- Ann's days are as they were
        await page.press('F7').catch(() => { });
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-tree .node')].find(node => node.textContent.includes('ANN'))`);
        await operator.at('D_NAME');
        await showDays(['1', '2', '3', ''], 'the days of Ann');
        assert.deepEqual(await daysShown(), ['1', '2', '3', '']);
        operator.assertNothingElse();
    },

    async filled() {
        const operator = await suite.enter('filled', 'Lines');
        const { page } = operator;

        const goods = () => operator.evaluate(`[1, 2, 3, 4, 5].map(line => ${VIEW}.formView.inputs.get('G_NAME:' + line).element.value.trim())`);

        // (with five goods logic says what the fifth is)
        await operator.menu('Mode', 'addCase');
        await operator.fillAll([['LN_ID', '1'], ['NAME', 'anna']]);
        await operator.at('P_NAME[1]');
        await operator.menu('Navigation', 'endGroup');
        await operator.fillAll([['GOODS', '5'], ['G_NAME[1]', 'BREAD'], ['G_PRICE[1]', '3']]);
        await operator.at('G_NAME[2]');
        await page.press('Tab', SHIFT);
        await operator.at('G_PRICE[1]');
        assert.deepEqual(await goods(), ['BREAD', '', '', '', 'SALT']);

        // --- the operator is asked, and Enter alone does not take it away
        await page.press('F3');
        assert.match(( await operator.windowWithKeyboard('the question about the last line') ).text, /There are 5 occurrences, as many as there can be/);
        await page.press('Escape');
        await operator.at('G_PRICE[1]');
        assert.deepEqual(await goods(), ['BREAD', '', '', '', 'SALT']);

        await page.press('F3');
        await operator.window('the question about the last line', /as many as there can be/);
        await operator.choose('Insert');
        await page.waitFor(`${VIEW}.formView.inputs.get('G_NAME:2').element.value.trim() === 'BREAD'`, { what: 'a line before the first one' });
        assert.deepEqual(await goods(), ['', 'BREAD', '', '', '']);

        // --- now the last line is empty: nothing is asked
        await page.press('F3');
        await page.waitFor(`${VIEW}.formView.inputs.get('G_NAME:3').element.value.trim() === 'BREAD'`, { what: 'another line before it' });
        assert.equal(( await operator.state() ).dialogs, 0);
        operator.assertNothingElse();
    },

    async saved() {
        const operator = await suite.enter('saved', 'Props');
        const { page } = operator;

        /** What stands on the left when the tree of the case is not shown. */
        const onTheLeft = () => operator.evaluate(`${ROOT}.querySelector('.mfc-tree-panel').innerText.replace(/\\s+/g, ' ').trim()`);

        await operator.menu('View', 'toggleCaseTree');

        for( const [house, before, after] of [
            [1, /^0 cases The data file has no cases\.$/, /^1 case \S* ?92001$/], [2, /^1 case 92001$/, /^2 cases 92001 \S* ?92002$/], [3, /^2 cases 92001 92002$/, /^3 cases 92001 92002 \S* ?92003$/]
        ] ) {
            await operator.menu('Mode', 'addCase');

            // (the province is kept for the next case)
            if( house === 1 )
                await operator.fill('PROV', '92');

            await operator.fillAll([['HOUSE', String(house)], ['HEAD', 'JOHN']]);
            await operator.at('AGE');
            assert.match(await onTheLeft(), before);

            // (the last one is saved by the operator)
            if( house === 3 ) {
                await page.press('r', CTRL);
                await operator.read('what the partial save says', /saved/);
                await operator.at('AGE');
                assert.match(await onTheLeft(), after);
            }

            // (in this province logic saves the case when it has the age)
            await operator.fill('AGE', '40');
            await operator.at('P_LINE[1]');
            assert.match(await onTheLeft(), after);

            await page.press('F10');
            await listed(operator);
        }

        assert.deepEqual(( await operator.stored('Props') ).cases.map(({ key, partial_save_mode }) => [key, partial_save_mode]), [['92001', null], ['92002', null], ['92003', null]]);
        operator.assertNothingElse();
    },

    async operator() {
        // (a plain http address, where the page asks and not the engine)
        const flags = ['--host-resolver-rules=MAP lan.test 127.0.0.1 , MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'];
        const operator = await suite.operator('operator', { flags });

        suite.offer('Capture');

        const server = await suite.serve();
        const { page } = operator;

        await operator.open(`http://lan.test:${server.port}/`);
        await operator.install('Capture');

        const open = async () => {
            await page.clickElement(operator.card('Capture', 'Open'));

            return operator.windowWithKeyboard('the question who the operator is', /Enter your operator ID/);
        };

        assert.doesNotMatch(( await open() ).text, /cannot be blank/);

        // --- nothing, and blanks, are no answer
        for( const nothing of ['', '   '] ) {
            await operator.evaluate(`${ROOT}.querySelector('.cs-overlay').isTheOneBefore = true`);
            await page.type(nothing);
            await page.press('Enter');
            await page.waitFor(`${ROOT}.querySelector('.cs-overlay')?.isTheOneBefore === undefined`, { what: 'the window to be answered' });
            await operator.windowWithKeyboard('the question to come again', /The operator ID cannot be blank/);
        }

        await page.type(' ANA ');
        await page.press('Enter');
        await operator.toList();

        await operator.leave();

        // --- who does not want to say it does not get in
        await open();
        await page.press('Escape');
        await operator.library();
        operator.assertNothingElse(/needs a secure address/);
    }
};

await suite.run(parts);
