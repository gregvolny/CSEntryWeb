#!/usr/bin/env node
// What an operator types is what is stored: the fields of the form, the window with the responses next to them,
// and the keyboard, in a real browser.
//
//     npm run test:fields                            all of it
//     node test/browser/fields.mjs dates lists       some of it, by the names below
//
//   decimals    Numbers with decimals and signs, typed with a point, with a comma and with nothing before it, and in the
//               middle of a number; a slider and its box show the same number. What the keyboard of a phone is asked for.
//   dates       The window of a date shows what the box has, in every format; what is typed there is in the box, but no
//               year of two or five digits.
//   lines       A text of several lines: Enter ends it, Ctrl+Enter adds a line and takes nothing away, the arrows move in it.
//   lists       Check boxes, a toggle button, a drop down list and a combo box: chosen with the mouse or typed, and left
//               in every way. A click on a response that stands for many numbers leaves the number that was typed.
//   low         In a window of 800 x 600 every response can be chosen, and the check boxes have their OK. The responses stay
//               beside their box when the form is scrolled.
//   asked       In a small window the text beside the current box, which says what is asked, is in sight too.
//   beside      The responses go with their box when a roster is scrolled, and are away while it is out of sight. In a list
//               that is too long for the window the chosen one is in sight. A range has the decimal mark of the application.
//   properties  Persistent, capitals, "Use Enter Key", protected, a mirror on the same form and on the next one, a form that
//               repeats, and the colors of these boxes; and the case as it was, when it is opened again.
//   persistent  The F7 key goes to the field that has its answer from the case before, also where the system decides
//               about the way through the form: nothing else leads there.
//   hidden      What logic hides cannot be read, neither in its box nor beside it, and is stored all the same; logic can
//               have a field wait for the Enter key, and another one go on by itself.
//   sequence    Numbers that count by themselves: the next one is in the box, and another one is asked about.
//   ranges      Values out of range: with a question, without one, never. The number of the next case, and the question at
//               the end of a case. The buttons of a question: with the mouse, with the arrows, with their first letters.
//   texts       The question of a field and its help, which are put together from the level, the form, the block and the field.
//               A part of it can be selected, to copy it.
//   plus        The plus key of the number pad ends a field, or goes where the author of the form wants it to; F7. The
//               colors of the boxes say where the operator has been, and what was passed over.
//   comma       An application with a decimal comma whose rosters go from right to left, with names in Arabic: what is
//               shown, what is typed, what is stored. The current box is always in sight, on the way back too.
//   rosters     The same from left to right: the headings, two fields in one cell, the responses beside a box, and what tells
//               the operator which line it is.
//   goods       A roster that has as many lines as a field says, lines that logic names, fills in or hides, and all of them when
//               the case is opened again.
//   ahead       Keys that come while the engine works are for the fields that follow, in their order; so are the words that an
//               input method puts together, as many keyboards of phones do with every word.
//   early       ... also the arrows, Escape, Delete and the slash of the number pad, keys that come after the window of a date or a
//               slider, and text that comes without keys, as from a keyboard on the screen, or is pasted.
//   escape      Escape ends what is smallest: a menu, a text that was typed, the case. The keyboard is in the field again
//               after a click on anything that takes none, and in the list of the cases when there is no case.
//   composing   Texts that are put together with an input method, as for Japanese or on the keyboard of a phone.
//   leaving     What was typed stays, in whichever way the operator leaves the field, and when a case is to be stopped, and goes
//               on or is saved partially. Ctrl+Z takes back what was typed in the field, and nothing of the one before.
//   pasting     A number that is pasted is taken as it is or not at all.
//
// It starts servers of its own on free ports and headless Chromes (or Edges) with empty profiles; nothing of
// yours is touched. What the parts have in common, and how they are run, is in parts.mjs.

import assert from 'node:assert/strict';

import { CTRL, SHIFT } from './chrome.mjs';
import { DIALOG_FRAME, QUESTION_TEXT, ROOT, sleep, Suite, VIEW } from './parts.mjs';

const suite = new Suite({ name: 'fields', minutes: 20 });

// (all of them before the first part begins: a part that goes from one application to another presses a button in the list of
// the server, and an application that another part offers meanwhile would move it)
for( const application of ['Capture', 'Comma', 'Kinds', 'Lines', 'Numbers', 'Order', 'Props', 'Rows', 'SimpleCAPI'] )
    suite.offer(application);

/** Expressions for the box that the operator is in, and for the window with the responses beside it. */
const CURRENT = `${ROOT}.querySelector('.cs-field.current')`;
const RESPONSES = `${ROOT}.querySelector('.cs-responses')`;


// --------------------------------------------------------------------------------------------------
// what the operators of this suite do
// --------------------------------------------------------------------------------------------------

/** Installs and opens an application, and begins its first case: see Suite.enter. */
async function begin(name, application, options) {
    const operator = await suite.enter(name, application, options);

    await operator.menu('Mode', 'addCase');

    return operator;
}

/** The fields of Kinds in their order, and an answer that each one takes. */
const KINDS = [
    ['KIND_ID', '1'], ['D_NUM', '20200610'], ['D_ALPHA', '10062020'], ['D_SHORT', '100620'], ['D_BLANKS', '10062020'], ['D_MONTH', '062020'],
    ['S_AGE', '30'], ['S_TEMP', '20.5'], ['C_GOODS', 'AC'], ['T_AGREE', '1'], ['L_DROP', '1'], ['L_COMBO', '12'], ['T_UPPER', 'abc'], ['T_MEMO', 'memo'],
    ['WHAT', '0'], ['RESULT', 'done']
];

/** Fills the fields of Kinds from one on, until the operator is at another one; or to the end of the case, where the next one begins. */
async function fillKinds(operator, from, to = 'KIND_ID') {
    const position = name => KINDS.findIndex(([field]) => field === name);

    await operator.fillAll(KINDS.slice(position(from), position(to) || KINDS.length));
    await operator.at(to);
}

/** Gives up the case that is open: nothing of it is kept. */
async function discard(operator) {
    await operator.page.press('Escape');
    await operator.choose('Discard Changes');
    await operator.choose('OK');
    await operator.settle(state => state.phase === 'listing' && state.dialogs === 0, 'the list of cases');
}

/** From the application that is open to another one of the server, and its first case. */
async function change(operator, application) {
    await operator.leave();
    await operator.install(application);
    await operator.start(application);
    await operator.menu('Mode', 'addCase');
}

/**
 * Has the engine take its time, as on a slow device, for what the operator does next.
 * @param {function} work what the engine is asked for; or, with "answered", what makes it ask the operator, and the answer
 * @param {function} meanwhile what the operator does before the engine has done it
 */
async function whileEngineWorks(operator, work, meanwhile, { answered = false } = { }) {
    await operator.evaluate(`(() => {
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
    await operator.page.waitFor('!!window.goOn', { what: answered ? 'the engine to have its answer' : 'the engine to be asked for something' });
    await meanwhile();
    await operator.evaluate('window.goOn()');
}

/** The keys that typeFast knows by a sign. */
const KEYS = { '⏎': ['Enter'], '⌫': ['Backspace'], '⇤': ['Tab', SHIFT] };

/** Types as fast as the browser takes the keys, whatever the page shows: ⏎ is the Enter key, ⌫ Backspace, ⇤ Shift+Tab. */
async function typeFast(operator, keys) {
    for( const key of keys )
        await ( KEYS[key] ? operator.page.press(...KEYS[key]) : operator.page.type(key) );
}

/** Sees what some boxes show: { HOUSE: '001', 'P_NAME[2]': 'ANA' }. */
async function assertBoxes(operator, expected, what) {
    const boxes = await operator.boxes();

    assert.deepEqual(Object.fromEntries(Object.keys(expected).map(name => [name, boxes[name]])), expected, what);
}

/** What a box of the form looks like: a picture of it. */
async function pictureOf(operator, name) {
    const clip = await operator.evaluate(`(() => {
        const { left, top, width, height } = ${operator.box(name)}.getBoundingClientRect();
        return { x: left, y: top, width, height, scale: 1 };
    })()`);

    assert.ok(clip.width > 20 && clip.height > 10, `the box of ${name} is there`);

    return ( await operator.page.send('Page.captureScreenshot', { format: 'png', clip }) ).data;
}

/** The colors of boxes: of most of them, of those that nobody can type in, and of those that fill themselves in. */
const WHITE = 'rgb(255, 255, 255)', GRAY = 'rgb(240, 240, 240)', NEARLY_WHITE = 'rgb(247, 247, 247)';

/** The colors of some boxes. */
const colorsOf = (operator, names) => operator.evaluate(`[${names.map(name => `getComputedStyle(${operator.box(name)}).backgroundColor`).join(', ')}]`);

/** Sees that the operator can see the current box: nothing lies over it, all of it is in the window, and no other one looks like it. */
async function assertInSight(operator) {
    const { place, covered, count } = await operator.evaluate(`(() => {
        const root = ${ROOT}, box = ${CURRENT};
        const { left, top, right, bottom } = box.getBoundingClientRect();
        const points = {
            middle: [( left + right ) / 2, ( top + bottom ) / 2],
            'upper left': [left + 2, top + 2], 'upper right': [right - 2, top + 2], 'lower left': [left + 2, bottom - 2], 'lower right': [right - 2, bottom - 2]
        };

        return {
            place: ${VIEW}.page.fieldName + '[' + ${VIEW}.page.occurrence + ']',
            covered: Object.entries(points).filter(([, [x, y]]) => root.elementFromPoint(x, y) !== box).map(([name]) => name),
            count: [...root.querySelectorAll('.cs-field')].filter(other => getComputedStyle(other).boxShadow === getComputedStyle(box).boxShadow).length
        };
    })()`);

    assert.deepEqual(covered, [], `what cannot be seen of the box of ${place}, which is the current one`);
    assert.equal(count, 1, `one box has the frame of the current one, that of ${place}`);
}

/** The headings above the columns of the roster, from left to right. */
const headings = operator => operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-roster thead th')].map(heading => [heading.offsetLeft, heading.innerText.trim()])
    .sort(([a], [b]) => a - b).map(([, text]) => text)`);

/** What tells the operator which line of a roster it is: the heading that stands out among those of the lines, and the line at the bottom. */
const whichLine = operator => operator.evaluate(`(() => {
    const headings = [...${ROOT}.querySelectorAll('.cs-roster thead th[data-occurrence], .cs-roster tbody tr[data-occurrence] > .stub')];
    const colors = headings.map(heading => getComputedStyle(heading).backgroundColor);

    return [...headings.filter((heading, index) => colors.indexOf(colors[index]) === colors.lastIndexOf(colors[index])).map(heading => heading.innerText.trim()),
            ${ROOT}.querySelector('#statusOcc').innerText.replace(/ of .*/, '')];
})()`);

/** Fills fields one after the other, and sees each time that the current box is in sight. */
async function fillInSight(operator, answers) {
    for( const [place, text] of answers ) {
        await operator.at(place);
        await assertInSight(operator);
        await operator.fill(place, text);
    }
}

/** Goes back to a field with Shift+Tab, sees at each one on the way that its box is in sight, and returns with the Enter key. */
async function lookBack(operator, to) {
    const { place: from } = await operator.state();
    let place = from, count = 0;

    while( place !== to ) {
        await operator.page.press('Tab', SHIFT);
        ( { place } = await operator.settle(state => state.focused && state.place !== place, `the field before ${place}`) );
        await assertInSight(operator);
        ++count;
    }

    await typeFast(operator, '⏎'.repeat(count));
    await operator.at(from);
}

/** Where boxes of the form are, from left to right: their names in this order. */
async function fromLeftToRight(operator, names) {
    const places = await operator.evaluate(`[${names.map(name => `${operator.box(name)}.getBoundingClientRect().left`).join(', ')}]`);

    return names.map((name, index) => ({ name, left: places[index] })).sort((a, b) => a.left - b.left).map(({ name }) => name);
}

/** Goes back to the field before. */
async function goBack(operator, place) {
    await operator.page.press('Tab', SHIFT);
    await operator.at(place);
}

/** Sees that the page has done all it wanted to, and that the operator is still on a field. */
async function assertStaysAt(operator, place, why) {
    // (a field that goes on does so with the key: the pause is for what a timer would do)
    await sleep(150);

    const state = await operator.settle(() => true, 'the page to be done');

    assert.deepEqual([state.place, state.dialogs], [place, 0], why);
}

/** What is selected in the current field, that is, what the next key replaces. */
const selected = operator => operator.evaluate(`(() => { const box = ${ROOT}.activeElement; return box.value.slice(box.selectionStart, box.selectionEnd); })()`);

/** Waits for a window with buttons, until the keyboard is on one of them; returns what the window says. */
async function question(operator, pattern) {
    const found = await operator.window(`a window that says ${pattern}`, pattern);

    await operator.page.waitFor(`(() => {
        const frame = ${DIALOG_FRAME};
        const focused = ${ROOT}.activeElement;

        return ( focused === frame ? frame?.contentDocument.activeElement : focused )?.localName === 'button';
    })()`, { what: `the keyboard to be on a button of the window that says ${pattern}` });

    return found;
}

/** An expression for a response in the window next to the field, by its label. */
const response = label => `[...${ROOT}.querySelectorAll('.cs-responses .row')].find(row => row.querySelector('.label').innerText === ${JSON.stringify(label)})`;

/** The labels of the responses that have a mark there. */
const marked = operator => operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-responses .row')].filter(row => row.querySelector('.mark').innerText !== '')
    .map(row => row.querySelector('.label').innerText)`);

/** Lets a text fall into a field, the current one if none is named, as somebody drags it there from another program. */
async function drop(operator, text, name = null) {
    const { x, y } = await operator.page.locate(( name !== null ) ? operator.box(name) : CURRENT);
    const data = { items: [{ mimeType: 'text/plain', data: text }], dragOperationsMask: 1 };

    for( const type of ['dragEnter', 'dragOver', 'drop'] )
        await operator.page.send('Input.dispatchDragEvent', { type, x, y, data });
}

/** Empties the current field, and leaves the keyboard in it. */
async function empty(operator) {
    await operator.evaluate(`${ROOT}.activeElement.select()`);
    await operator.page.press('Delete');
}

/** Types a date in the window of the current field, with the keyboard, in the order in which this browser has its parts. */
async function typeDate(operator, date) {
    const order = await operator.evaluate(`new Intl.DateTimeFormat().formatToParts(new Date()).map(({ type }) => type).filter(type => type !== 'literal')`);
    const place = await operator.evaluate(`(() => {
        const box = ${ROOT}.querySelector('.cs-responses input[type=date]').getBoundingClientRect();
        return { x: box.left + 12, y: box.top + box.height / 2 };
    })()`);

    // (a click on the first part; one that is complete gives the keyboard to the next one)
    await operator.page.click(place.x, place.y);

    for( const part of order ) {
        await operator.page.type(date[part]);

        if( part === 'year' && date.year.length < 4 && part !== order.at(-1) )
            await operator.page.press('ArrowRight');
    }
}


// --------------------------------------------------------------------------------------------------
// the parts
// --------------------------------------------------------------------------------------------------

const parts = {
    async decimals() {
        const operator = await begin('decimals', 'Kinds');
        const { page } = operator;

        await fillKinds(operator, 'KIND_ID', 'S_AGE');

        // (a phone shows the keyboard that a field asks for: with digits, with a decimal mark where there are decimals, with capitals.
        // In no field it begins with a capital by itself, or proposes or marks words)
        assert.deepEqual(await operator.evaluate(`[${['S_AGE', 'S_TEMP', 'T_UPPER', 'T_MEMO'].map(name => operator.box(name)).join(', ')}]
            .map(box => ['inputmode', 'autocapitalize', 'autocomplete', 'spellcheck'].map(name => box.getAttribute(name)))`),
                         [['numeric', 'off', 'off', 'false'], ['decimal', 'off', 'off', 'false'],
                          [null, 'characters', 'off', 'false'], [null, 'off', 'off', 'false']],
                         'the keyboards for a number, for one with decimals, for a text in capitals and for any other text');

        // --- a slider that is moved: its number is in the box at once, and waits there. It goes from the lowest number of the
        // field to the highest one, in steps of the smallest unit
        const slider = `${ROOT}.querySelector('.cs-responses input[type=range]')`;

        const slide = async (keys, shown) => {
            for( const key of keys )
                await page.press(key);

            const moved = await operator.field();

            assert.deepEqual([moved.shown, moved.picker, moved.responses], [shown, shown, `${shown} OK`],
                             `the box, the slider and the number beside it after ${keys.join(' and ')}`);
        };

        await page.clickElement(slider);
        await slide(['End'], '120');
        await slide(['Home'], '0');
        await slide(['ArrowRight', 'ArrowRight'], '2');
        await page.press('Enter');

        await operator.at('S_TEMP');
        await page.clickElement(slider);
        await slide(['End'], '45.5');
        await slide(['Home'], '-10');
        await slide(['ArrowRight'], '-9.9');
        await page.press('Enter');
        await operator.at('C_GOODS');
        await goBack(operator, 'S_TEMP');
        assert.deepEqual(await operator.field().then(({ number, shown }) => [number, shown]), [-9.9, '-9.9'],
                         'the number of the slider, when the operator comes back');

        // --- numbers with a decimal, as people type them: a field whose decimals are all there goes on by itself
        for( const [typed, before, beside, shown] of [
            ['20.5', '20.', '20', '20.5'],
            ['.5', '.', '–', '0.5'],
            ['20,5', '20.', '20', '20.5'],
            ['1x-2..7', '12.', '12', '12.7'],
            ['-9.7', '-9.', '-9', '-9.7']
        ] ) {
            await page.type(typed.slice(0, -1));

            const halfway = await operator.field();

            assert.deepEqual([halfway.shown, halfway.responses], [before, `${beside} OK`],
                             `what the box and the slider show when "${typed.slice(0, -1)}" has been typed`);

            await page.type(typed.at(-1));
            await operator.at('C_GOODS');
            assert.equal(( await operator.boxes() ).S_TEMP, shown, `what the box shows after "${typed}"`);
            await goBack(operator, 'S_TEMP');

            const after = await operator.field();

            assert.deepEqual([after.number, after.shown, after.picker, after.responses], [Number(shown), shown, shown, `${shown} OK`],
                             `what the field has after "${typed}"`);
        }

        // --- in the middle of a number a letter is not taken, and the next digit stands where it was typed; so does a mark
        await page.type('5');
        await page.press('Home');
        await page.type('1x2');
        assert.equal(( await operator.field() ).shown, '125', 'digits typed before another one, with a letter between them');
        await empty(operator);
        await page.type('205');
        await page.press('ArrowLeft');
        await page.type(',');
        assert.equal(( await operator.field() ).shown, '20.5', 'a mark put into a number');
        await assertStaysAt(operator, 'S_TEMP[1]', 'a number that is changed in its middle waits for the Enter key');
        await page.press('Home');
        await page.type('-');
        assert.equal(( await operator.field() ).shown, '-20.5', 'a minus put before a number');
        await page.press('Escape');

        // --- a minus alone is no number, and is not taken for an empty field either. What was typed after it was for the next
        // field, and does not go into this one when the operator has been told
        await page.type('-');
        await whileEngineWorks(operator, () => page.press('Enter'), () => typeFast(operator, '7'));
        await question(operator, /'-' is not a number, so it cannot be the value of S_TEMP/);
        await page.press('Enter');
        await assertStaysAt(operator, 'S_TEMP[1]', 'the case is still at the number');
        assert.equal(( await operator.field() ).shown, '-', 'the box still has the minus, and nothing else');
        await page.press('Escape');
        assert.equal(( await operator.field() ).shown, '-9.7', 'Escape gives back what the field had');

        // (whoever goes to another field leaves it behind)
        await page.type('-');
        await page.clickElement(operator.box('S_AGE'));
        await operator.at('S_AGE');
        assert.equal(( await operator.boxes() ).S_TEMP, '-9.7', 'the number that the field had is still there');
        await page.press('Enter');
        await operator.at('S_TEMP');
        await page.press('Enter');

        // --- a box is as wide as what it has room for
        await operator.at('C_GOODS');

        const boxes = ['D_NUM', 'D_ALPHA', 'D_SHORT', 'D_BLANKS', 'D_MONTH', 'S_TEMP'].map(name => `${name}: ${operator.box(name)}`).join(', ');

        assert.deepEqual(await operator.evaluate(`Object.entries({ ${boxes} }).filter(([, box]) => box.scrollWidth > box.clientWidth + 4).map(([name]) => name)`),
                         [], 'the boxes that are too narrow for the number in them');

        await fillKinds(operator, 'C_GOODS');

        const [kinds] = ( await operator.stored('Kinds') ).kinds_rec;

        assert.deepEqual([kinds.s_age, kinds.s_temp], [2, -9.7], 'the numbers in the data file');

        // --- the same in the lines of a roster
        await page.press('Escape');
        await operator.settle(state => state.phase === 'listing', 'the list of cases');
        await change(operator, 'Rows');
        await operator.fillAll([['ROW_ID', '1'], ['P_NAME[1]', '']]);

        const areas = ['20.5', '.5', '20,5', '7', '12.', '99.5'];

        for( const [index, typed] of areas.entries() )
            await operator.fillAll([[`C_NAME[${index + 1}]`, `crop ${index + 1}`], [`C_AREA[${index + 1}]`, typed]]);

        await operator.fill(`C_NAME[${areas.length + 1}]`, '');
        await operator.at('ROW_ID');

        assert.deepEqual(( await operator.stored('Rows') ).crops_rec.map(crop => crop.c_area), [20.5, 0.5, 20.5, 7, 12, 99.5],
                         `${areas.join(' and ')} in the data file`);

        operator.assertNothingElse();
    },

    async dates() {
        const operator = await begin('dates', 'Kinds', { flags: ['--lang=en-US'] });
        const { page } = operator;

        const pressOk = () => page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses button')].find(button => button.innerText === 'OK')`);

        await operator.fill('KIND_ID', '1');

        // --- a date that is typed in the box: the window shows the same one, whatever the format is
        const dates = [
            ['D_NUM', '20200610', '2020-06-10'], ['D_ALPHA', '10062020', '2020-06-10'], ['D_SHORT', '100695', '1995-06-10'],
            ['D_BLANKS', '1062020', '2020-06-01'], ['D_MONTH', '062020', '2020-06-01']
        ];

        for( const [field, typed] of dates )
            await operator.fill(field, typed);

        await operator.at('S_AGE');

        for( const [field, typed, shown] of dates.toReversed() ) {
            await goBack(operator, field);
            assert.equal(( await operator.field() ).picker, shown, `the window of ${field}, which has ${typed}`);
        }

        // (while a date is being typed it is none, and Escape gives the whole one back, here and there)
        await page.type('2021112');
        assert.deepEqual(await operator.field().then(({ shown, picker }) => [shown, picker]), ['2021112', ''],
                         'the box and the window of D_NUM while a date is being typed');
        await page.press('Escape');
        assert.deepEqual(await operator.field().then(({ shown, picker }) => [shown, picker]), ['20200610', '2020-06-10'],
                         'the box and the window of D_NUM after Escape');

        // --- the century of a year with two digits
        await page.press('Enter');
        await operator.at('D_ALPHA');
        await page.press('Enter');

        for( const [typed, shown] of [['100669', '2069-06-10'], ['100670', '1970-06-10']] ) {
            await operator.fill('D_SHORT', typed);
            await goBack(operator, 'D_SHORT');
            assert.equal(( await operator.field() ).picker, shown, `the window of D_SHORT, which has ${typed}`);
        }

        await goBack(operator, 'D_ALPHA');
        await goBack(operator, 'D_NUM');

        // --- Escape in the window gives the keyboard back to the field, and is no Escape for the case
        await page.clickElement(`${ROOT}.querySelector('.cs-responses input')`);
        await page.waitFor(`${ROOT}.activeElement?.type === 'date'`, { what: 'the keyboard to be in the window' });
        await page.press('Escape');
        await assertStaysAt(operator, 'D_NUM[1]', 'Escape in the window of a date');
        await operator.at('D_NUM');

        // --- years in the window that are none: the case waits at the field, and the browser says why. The box keeps the last date
        // that was one
        for( const [year, shown] of [['19', '20200610'], ['20213', '20210610']] ) {
            await typeDate(operator, { month: '06', day: '10', year });

            for( const goesOn of [() => page.press('Enter'), pressOk] ) {
                await goesOn();
                await assertStaysAt(operator, 'D_NUM[1]', `the year ${year} is not taken`);
            }

            assert.equal(( await operator.field() ).shown, shown, `what the box has when the year ${year} is typed in the window`);
            assert.notEqual(await operator.evaluate(`${ROOT}.querySelector('.cs-responses input').validationMessage`), '',
                            `the browser says what is wrong with the year ${year}`);
        }

        // --- a date in the window: it is in the box at once, and every way of going on takes it from there
        const inWindow = async (date, shown) => {
            await typeDate(operator, date);
            assert.equal(( await operator.field() ).shown, shown, `the box has the date of the window: ${JSON.stringify(date)}`);
        };

        await inWindow({ month: '11', day: '22', year: '2021' }, '20211122');

        // (the arrow is for the part of the date that has the keyboard, the year, and not for the form)
        await page.press('ArrowUp');
        assert.equal(( await operator.field() ).shown, '20221122', 'the box has the next year');
        await page.press('Enter');

        await operator.at('D_ALPHA');
        await inWindow({ month: '11', day: '22', year: '2021' }, '22112021');
        await pressOk();

        await operator.at('D_SHORT');
        await inWindow({ month: '11', day: '22', year: '2021' }, '221121');
        await page.clickElement(operator.box('D_SHORT'));
        await page.press('Tab');

        await operator.at('D_BLANKS');
        await inWindow({ month: '06', day: '01', year: '2021' }, '01062021');
        await page.clickElement(operator.box('D_NUM'));
        await operator.at('D_NUM');

        for( const field of ['D_NUM', 'D_ALPHA', 'D_SHORT', 'D_BLANKS'] )
            await operator.fill(field, '');

        await operator.at('D_MONTH');
        await inWindow({ month: '11', day: '22', year: '2021' }, '112021');
        await page.press('Enter');

        await fillKinds(operator, 'S_AGE');

        const [stored] = ( await operator.stored('Kinds') ).kinds_rec;

        assert.deepEqual([stored.d_num, stored.d_alpha, stored.d_short, stored.d_blanks, stored.d_month], [20221122, '22112021', 221121, 1062021, 112021],
                         'the dates in the data file');

        // --- the window goes with its case
        await operator.fill('KIND_ID', '2');
        await operator.at('D_NUM');
        assert.equal(( await operator.field() ).picker, '', 'the window of D_NUM in the next case');
        await discard(operator);
        assert.equal(await operator.evaluate(`${ROOT}.querySelectorAll('.cs-responses').length`), 0, 'there is no such window when there is no case');

        operator.assertNothingElse();
    },

    async lines() {
        const operator = await begin('lines', 'Kinds');
        const { page } = operator;
        const shown = async () => ( await operator.field() ).shown;

        await fillKinds(operator, 'KIND_ID', 'T_UPPER');

        // --- lines that are typed before the engine is done with the field before them
        await page.type('abc');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.type('one');
            await page.press('Enter', CTRL);
            await page.type('two');
        });
        await operator.at('T_MEMO');
        assert.equal(await shown(), 'one\ntwo', 'two lines typed ahead');
        await empty(operator);

        // --- a text that is dropped into the field waits for the Enter key: the operator sees what of it had room
        await drop(operator, 'x'.repeat(130));
        assert.equal(await shown(), 'x'.repeat(120), 'the field takes the 120 characters that it has room for');
        await assertStaysAt(operator, 'T_MEMO[1]', 'a full field waits when the text was not typed');

        // --- a line break as the last character that has room, and one more
        await empty(operator);
        await page.send('Input.insertText', { text: 'y'.repeat(119) });
        await page.press('Enter', CTRL);
        await page.press('Enter', CTRL);
        assert.equal(await shown(), `${'y'.repeat(119)}\n`, 'one line break has room');
        await assertStaysAt(operator, 'T_MEMO[1]', 'a line break does not end the field');

        // --- a character that is typed as the last one ends it, but not one in the middle of the text
        await page.press('Backspace');
        await page.press('ArrowLeft');
        await page.type('z');
        await assertStaysAt(operator, 'T_MEMO[1]', 'a character in the middle of the text does not end the field');
        await page.press('End');
        await page.press('Backspace');
        await page.type('z');
        await operator.at('WHAT');
        await goBack(operator, 'T_MEMO');
        assert.equal(await shown(), `${'y'.repeat(118)}zz`, 'the field has what was typed');

        // --- lines
        await page.type('first');
        await page.press('Enter', CTRL);
        await page.type('second');
        await page.press('ArrowUp');
        await page.press('End');
        await page.type('.');
        await page.press('ArrowDown');
        await page.press('End');
        await page.type('!');
        assert.equal(await shown(), 'first.\nsecond!', 'the arrows move from line to line');
        await page.press('Home');
        await page.type('then');
        await page.press('Enter', CTRL);
        assert.equal(await shown(), 'first.\nthen\nsecond!', 'a line that is put between the others');
        await page.press('Enter');
        await operator.at('WHAT');

        // --- a line is added to the text that the operator comes back to, also when the keys come before the engine is there. (A
        // character would take the place of the text, as in every other field.)
        await goBack(operator, 'T_MEMO');
        await page.press('Enter', CTRL);
        await page.type('fourth');
        assert.equal(await shown(), 'first.\nthen\nsecond!\nfourth', 'a line that was added when the operator had come back');
        await page.press('Enter');
        await operator.at('WHAT');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), async () => {
            await page.press('Enter', CTRL);
            await page.type('fifth');
        });
        await operator.at('T_MEMO');
        assert.equal(await shown(), 'first.\nthen\nsecond!\nfourth\nfifth', 'a line that was added ahead');
        await page.press('Enter');
        await operator.at('WHAT');

        await fillKinds(operator, 'WHAT');
        assert.equal(( await operator.stored('Kinds') ).kinds_rec[0].t_memo, 'first.\nthen\nsecond!\nfourth\nfifth', 'the lines in the data file');

        operator.assertNothingElse();
    },

    async lists() {
        const operator = await begin('lists', 'Kinds');
        const { page } = operator;

        /** Sees what the box has and what has a mark in the list. */
        const assertShows = async (box, labels, what) => {
            assert.deepEqual([( await operator.field() ).shown, await marked(operator)], [box, labels], what);
        };

        await fillKinds(operator, 'KIND_ID', 'C_GOODS');

        // --- check boxes, ticked with the mouse: what is ticked is in the box, and every way of going on takes it
        assert.equal(( await operator.field() ).responses, 'A Radio B Bicycle C Car D Boat OK Up to 3', 'the responses of a text');
        await page.clickElement(response('Car'));
        await page.clickElement(response('Radio'));
        await assertShows('AC', ['Radio', 'Car'], 'two boxes ticked');
        await page.press('Enter');
        await operator.at('T_AGREE');
        assert.equal(( await operator.boxes() ).C_GOODS, 'AC', 'left with Enter');

        await goBack(operator, 'C_GOODS');
        await assertShows('AC', ['Radio', 'Car'], 'the boxes are ticked again when the operator comes back');
        await page.clickElement(response('Radio'));
        await page.clickElement(response('Boat'));
        await assertShows('CD', ['Car', 'Boat'], 'one taken away and one ticked');
        await page.press('Tab');
        await operator.at('T_AGREE');
        assert.equal(( await operator.boxes() ).C_GOODS, 'CD', 'left with Tab');

        await goBack(operator, 'C_GOODS');
        await page.clickElement(response('Bicycle'));
        await page.clickElement(response('Radio'));
        await assertShows('BCD', ['Bicycle', 'Car', 'Boat'], 'the field has room for three, so the fourth is not ticked');
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses button')].find(button => button.innerText === 'OK')`);
        await operator.at('T_AGREE');
        assert.equal(( await operator.boxes() ).C_GOODS, 'BCD', 'left with OK');

        await goBack(operator, 'C_GOODS');
        await page.clickElement(response('Boat'));
        await page.clickElement(operator.box('D_MONTH'));
        await operator.at('D_MONTH');
        assert.equal(( await operator.boxes() ).C_GOODS, 'BC', 'left with a click on another field');

        // --- the same with the keyboard: the codes are typed, and the boxes follow
        await operator.fillAll([['D_MONTH', ''], ['S_AGE', ''], ['S_TEMP', '']]);
        await operator.at('C_GOODS');
        await page.type('D');
        await assertShows('D', ['Boat'], 'one code typed');
        await page.type('A');
        await assertShows('DA', ['Radio', 'Boat'], 'two codes typed');
        await page.press('Backspace');
        await assertShows('D', ['Boat'], 'one of them taken back');
        await page.clickElement(response('Bicycle'));
        await assertShows('BD', ['Bicycle', 'Boat'], 'one more ticked');
        await page.press('Enter');

        // --- a button that is on or off
        await operator.at('T_AGREE');

        // (on a form the text of a field can also stand at its right side: the responses are at the left side then. No application here
        // has such a form, so the text is put there)
        const SIDES = `(([list, box]) => list.left >= box.right ? 'right' : list.right <= box.left ? 'left' : null)
            ([${RESPONSES}, ${CURRENT}].map(element => element.getBoundingClientRect()))`;
        const putText = distance => operator.evaluate(`${VIEW}.formView.current.textBeside.style.transform = 'translateX(${distance}px)', dispatchEvent(new Event('resize'))`);

        assert.equal(await operator.evaluate(SIDES), 'right', 'where the responses are when the text is at the left side of the box');
        await putText(await operator.evaluate(`${CURRENT}.getBoundingClientRect().right - ${VIEW}.formView.current.textBeside.getBoundingClientRect().left + 10`));
        assert.equal(await operator.evaluate(SIDES), 'left', 'where the responses are when the text is at the right side of the box');
        await putText(0);
        assert.equal(await operator.evaluate(SIDES), 'right', 'where the responses are when the text is back');

        await page.clickElement(response('I agree'));
        await assertShows('1', ['I agree'], 'agreed');
        await page.clickElement(response('I agree'));
        await assertShows('', [], 'taken back');
        await page.type('1');
        await operator.at('L_DROP');

        // --- a list: the choice is the answer, and goes on by itself, as in CSEntry on Windows
        assert.equal(( await operator.field() ).responses, '1 Yes 2 No', 'the responses of a number');
        await page.clickElement(response('Yes'));
        await operator.at('L_COMBO');
        assert.equal(( await operator.boxes() ).L_DROP, '1', 'the choice went on by itself');

        // (not in a field with the property "Use Enter Key", as the applications here have none with a list)
        await goBack(operator, 'L_DROP');
        await assertShows('1', ['Yes'], 'what was chosen, when the operator comes back');
        await operator.evaluate(`void ( ${VIEW}.page.fields[${VIEW}.page.currentFieldIndex].requireEnter = true )`);
        await page.clickElement(response('No'));
        await assertShows('2', ['No'], 'another one chosen');
        await assertStaysAt(operator, 'L_DROP[1]', 'the choice waits');
        await page.press('Enter');

        // --- a list with a number that stands for itself among others that are typed. A click on these, as somebody does who wants to
        // say that it is a number of years, leaves the number, and does not end the field: there is nothing to go on with
        await operator.at('L_COMBO');
        await page.type('45');
        await assertShows('45', ['Years'], 'a number typed: it is one of those');
        await page.clickElement(response('Years'));
        await assertStaysAt(operator, 'L_COMBO[1]', 'a click on "Years" does not end the field');
        await assertShows('45', ['Years'], 'the number that was typed, after a click on "Years"');
        await page.press('Enter');
        await operator.at('T_UPPER');
        await goBack(operator, 'L_COMBO');
        assert.equal(( await operator.field() ).number, 45, 'the field has the number that was typed');
        await page.clickElement(response('Unknown'));
        await operator.at('T_UPPER');
        await goBack(operator, 'L_COMBO');
        await assertShows('99', ['Unknown'], 'chosen in the list');
        await page.press('Home');
        await page.type('0');
        await assertShows('099', ['Unknown'], 'the same number, with a zero before it');
        await page.press('Enter');
        await operator.at('T_UPPER');
        await goBack(operator, 'L_COMBO');
        await page.type('46');
        await page.press('Enter');

        await fillKinds(operator, 'T_UPPER');

        const [stored] = ( await operator.stored('Kinds') ).kinds_rec;

        assert.deepEqual([stored.c_goods, stored.t_agree, stored.l_drop, stored.l_combo], ['BD', 1, 2, 46], 'the choices in the data file');

        operator.assertNothingElse();
    },

    async low() {
        const operator = await begin('low', 'SimpleCAPI', { width: 800, height: 600 });
        const { page } = operator;

        /** Sees that the responses are in the window, on all sides, and do not cover the field. */
        const assertBesideField = async () => {
            const places = await operator.evaluate(`(() => {
                const { left, top, right, bottom } = ${RESPONSES}.getBoundingClientRect();
                const field = ${CURRENT}.getBoundingClientRect();

                return {
                    isInWindow: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight,
                    isBesideField: bottom <= field.top || top >= field.bottom || left >= field.right || right <= field.left
                };
            })()`);

            assert.deepEqual(places, { isInWindow: true, isBesideField: true }, `where the responses of ${( await operator.state() ).field} are`);
        };

        await operator.fillAll([['HOUSEHOLD_ID', '21'], ['FIRST_NAME', 'ana'], ['LAST_NAME', 'diaz']]);
        await operator.at('SEX');
        await assertBesideField();

        // (the responses follow when the window gets smaller, as when somebody turns a tablet)
        await page.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
        await page.waitFor(`innerWidth === 640 && ${RESPONSES}.getBoundingClientRect().right <= 640`, { what: 'the responses to be in the smaller window' });
        await page.send('Emulation.clearDeviceMetricsOverride');
        await page.waitFor('innerWidth > 640', { what: 'the window to be as wide as before' });

        // --- the form does not fit in the window either: the responses go with their box when it is scrolled
        const PLACES = `[${CURRENT}.getBoundingClientRect().bottom, ${RESPONSES}.getBoundingClientRect().top]`;
        const [box, list] = await operator.evaluate(PLACES);
        const corner = await operator.evaluate(`(({ left, bottom }) => ({ x: left + 20, y: bottom - 20 }))(${VIEW}.scroller.getBoundingClientRect())`);

        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...corner, deltaX: 0, deltaY: 60 });
        await page.waitFor(`(([box, list]) => box < ${box} && Math.abs(( list - box ) - ( ${list - box} )) < 1)(${PLACES})`,
                           { what: 'the form to be scrolled, and the responses with their box' });

        await operator.fillAll([['SEX', '2'], ['AGE', '34']]);
        await operator.at('RELATIONSHIP');
        await assertBesideField();
        await operator.fillAll([['RELATIONSHIP', '1'], ['LITERATE', '1']]);

        // --- the list is higher than the room above or below the field: it stays in the window, and does not cover the field
        await operator.at('LANGUAGES_SPOKEN');
        assert.ok(await operator.evaluate(`(list => list.scrollHeight > list.clientHeight)(${RESPONSES})`), 'the list does not fit');
        await assertBesideField();

        // --- the last response, which the wheel of the mouse brings, and the OK button. (The codes have two characters each.)
        const first = await operator.evaluate(`${ROOT}.querySelector('.cs-responses .row .label').innerText.trim()`);
        const label = await operator.evaluate(`[...${ROOT}.querySelectorAll('.cs-responses .row .label')].pop().innerText.trim()`);
        const { x, y } = await page.locate(`${ROOT}.querySelector('.cs-responses .row')`);

        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 5000 });
        await page.waitFor(`(list => list.scrollTop + list.clientHeight >= list.scrollHeight - 1)(${RESPONSES})`, { what: 'the end of the list' });
        await page.clickElement(response(label));
        await page.clickElement(response(first));
        assert.deepEqual([( await operator.field() ).shown, await marked(operator)], ['0127', [first, label]], 'the first and the last language are ticked');
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-responses button')].find(button => button.innerText === 'OK')`);
        await operator.at('LANGUAGES_SPOKEN_OTHER');
        await goBack(operator, 'LANGUAGES_SPOKEN');
        assert.deepEqual([( await operator.field() ).shown, await marked(operator)], ['0127', [first, label]], 'the languages, when the operator comes back');
        await page.type('2701');
        assert.deepEqual([( await operator.field() ).shown, await marked(operator)], ['2701', [first, label]], 'the languages, when their codes are typed');

        // --- both are found with the search, one after the other, and Enter takes their ticks away
        await page.press('f', CTRL);

        for( const text of [label, first] ) {
            await page.type(text);
            await page.press('Enter');
        }

        assert.deepEqual([( await operator.field() ).shown, await marked(operator)], ['', []], 'the languages, when both were searched');

        operator.assertNothingElse();
    },

    async asked() {
        const operator = await begin('asked', 'Kinds', { width: 640, height: 420 });

        // (the text of each field is its name. Two of the boxes are wider than the window.)
        for( const [name, answer] of KINDS ) {
            await operator.at(name);

            const isSeen = await operator.evaluate(`(() => {
                const text = [...${ROOT}.querySelectorAll('.cs-text')].find(text => text.innerText.trim() === '${name}'), box = ${operator.box(name)};
                const [atText, atBox] = [text, box].map(element => element.getBoundingClientRect());
                const isAt = (element, x, y) => ${ROOT}.elementFromPoint(x, y) === element;

                return {
                    text: isAt(text, atText.left + 1, atText.top + 1) && isAt(text, atText.right - 1, atText.bottom - 1),
                    box: isAt(box, atBox.left + 2, atBox.top + 2) && isAt(box, atBox.left + 2, atBox.bottom - 2)
                };
            })()`);

            assert.deepEqual(isSeen, { text: true, box: true }, `whether the operator sees the whole text of ${name}, and where its box begins`);
            await operator.fill(name, answer);
        }

        operator.assertNothingElse();
    },

    async beside() {
        const operator = await begin('beside', 'Rows');
        const { page } = operator;

        // (whether the operator can see the responses, and how far their left side is from that of the box)
        const IS_SEEN = `${RESPONSES}?.checkVisibility({ opacityProperty: true })`;
        const DISTANCE = `Math.round(${RESPONSES}.getBoundingClientRect().left - ${CURRENT}.getBoundingClientRect().left)`;

        /** Turns the wheel of the mouse above the headings of the roster, so that it goes to the side. */
        const scroll = async distance => {
            const { x, y } = await operator.evaluate(`(({ left, right, top }) => ({ x: ( left + right ) / 2, y: top + 8 }))
                (${ROOT}.querySelector('.cs-roster').getBoundingClientRect())`);

            await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: distance, deltaY: 0 });
        };

        // (in the one the lines of the people are below each other, in the other one side by side)
        for( const [application, next] of [['Rows', 'P_AGE[1]'], ['Comma', 'P_SEX[2]']] ) {
            if( application !== 'Rows' ) {
                await discard(operator);
                await change(operator, application);
            }

            await operator.fillAll([['ROW_ID', '1'], ['P_NAME[1]', 'p1']]);
            await operator.at('P_SEX[1]');

            // --- the responses are at a side of the box: the one below it can be seen, and clicked
            assert.deepEqual(await operator.evaluate(`(() => {
                const below = ${operator.box(next)};
                const [list, box, { left, top, right, bottom }] = [${RESPONSES}, ${CURRENT}, below].map(element => element.getBoundingClientRect());

                return [list.left >= box.right || list.right <= box.left, ${ROOT}.elementFromPoint(( left + right ) / 2, ( top + bottom ) / 2) === below];
            })()`), [true, true], `whether the responses are at a side of the box, and ${next} can be seen, in ${application}`);

            // --- the roster is wider than the window, and somebody who looks something up in it scrolls it. When the box is under
            // the names of the lines, the responses are away too
            const distance = await operator.evaluate(DISTANCE);
            const way = await operator.evaluate(`(([box, corner]) => ( box.left + box.right - corner.left - corner.right ) / 2)
                ([${CURRENT}, ${ROOT}.querySelector('.cs-roster thead th')].map(element => element.getBoundingClientRect()))`);

            await scroll(way / 4);
            await page.waitFor(`${ROOT}.querySelector('.cs-roster').scrollLeft !== 0 && ${IS_SEEN} && ${DISTANCE} === ${distance}`,
                               { what: `the responses to go with their box in ${application}` });
            await scroll(way * 3 / 4);
            await page.waitFor(`!${IS_SEEN}`, { what: `the responses to be away, as their box is, in ${application}` });
            await scroll(-way);
            await page.waitFor(`${IS_SEEN} && ${DISTANCE} === ${distance}`, { what: `the responses to be beside their box again in ${application}` });
            await page.clickElement(response('Female'));
            await operator.at('P_AGE[1]');
            assert.equal(( await operator.boxes() )['P_SEX[1]'], '2', `the response that was clicked in ${application}`);
        }

        // --- both ends of a range have the mark of the application
        await operator.fillAll([['P_AGE[1]', '41'], ['P_WORK[1]', '1'], ['P_NAME[2]', ''], ['C_NAME[1]', 'c1']]);
        await operator.at('C_AREA[1]');
        assert.equal(( await operator.field() ).responses, '0,5 - 99,5 Hectares', 'the range beside an area');

        // --- a list at the side of its box stays in the form: it covers neither the question above the form nor the line below it
        await discard(operator);
        await change(operator, 'SimpleCAPI');
        await operator.fillAll([['HOUSEHOLD_ID', '21'], ['FIRST_NAME', 'ana'], ['LAST_NAME', 'diaz'], ['SEX', '2'], ['AGE', '34']]);
        await operator.at('RELATIONSHIP');

        const resize = async (width, height, condition, what) => {
            await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            await page.waitFor(`innerWidth === ${width} && innerHeight === ${height} && ${condition}`, { what: `${what}, in a window of ${width} x ${height}` });
        };

        const IS_IN_FORM = `(([list, box, form]) => list.left >= box.right && list.top >= form.top && list.bottom <= form.bottom)
            ([${RESPONSES}, ${CURRENT}, ${VIEW}.scroller].map(element => element.getBoundingClientRect()))`;

        // (the texts of these responses are short: one of them gets a longer text)
        await operator.evaluate(`void ( ${ROOT}.querySelector('.cs-responses .label').textContent = 'Head of the household, or who answers for it' )`);
        await resize(1340, 740, IS_IN_FORM, 'the responses to be at the side of their box, and in the form');

        const width = await operator.evaluate(`${RESPONSES}.offsetWidth`);

        assert.ok(width > 220, `the responses are only ${width} wide`);
        await resize(1340, 420, IS_IN_FORM, 'the responses to be at the side of their box, and in the form');

        // (where there is no room at the side of the box, they are as wide as before, and no text has more lines)
        await resize(800, 740, `!${IS_SEEN}`, 'the responses to be away, as their box is');
        await operator.evaluate(`${CURRENT}.scrollIntoView({ block: 'nearest', inline: 'nearest' })`);
        await page.waitFor(`${IS_SEEN} && ${RESPONSES}.offsetWidth === ${width}`, { what: `the responses to be seen, and ${width} wide` });

        // --- a list that is higher than the room for it: what was chosen is in sight when the operator comes back
        await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 250, deviceScaleFactor: 1, mobile: false });
        await operator.fill('RELATIONSHIP', '9');
        await operator.at('LITERATE');
        await goBack(operator, 'RELATIONSHIP');

        /** Sees which response has a mark, and that the last one is in sight and the first one is not. */
        const assertEndIsSeen = async when => {
            assert.deepEqual(await marked(operator), ['Non-Relative'], `the response with the mark ${when}`);
            assert.deepEqual(await operator.evaluate(`[${response('Head of Household')}, ${response('Non-Relative')}].map(row => {
                const { left, top, right, bottom } = row.getBoundingClientRect();
                return row.contains(${ROOT}.elementFromPoint(( left + right ) / 2, ( top + bottom ) / 2));
            })`), [false, true], `whether the first response and the chosen one, which is the last one, are in sight ${when}`);
        };

        await assertEndIsSeen('when the operator comes back');

        // (somebody who looks for another one, and gives that up)
        await page.press('Backspace');

        const { x, y } = await page.locate(RESPONSES);

        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -5000 });
        await page.waitFor(`${RESPONSES}.scrollTop === 0`, { what: 'the beginning of the list' });
        await page.press('Escape');
        await assertEndIsSeen('after the Escape key');

        operator.assertNothingElse();
    },

    async properties() {
        const operator = await begin('properties', 'Props');
        const { page } = operator;

        // --- the text of each field stands beside its box
        const textBeside = name => `(({ left, top, bottom }) => [...${ROOT}.querySelectorAll('.cs-text')]
            .map(text => [text.innerText.trim(), text.getBoundingClientRect()])
            .filter(([, text]) => text.right <= left && text.bottom > top && text.top < bottom).sort(([, a], [, b]) => b.right - a.right)[0]?.[0])
            (${operator.box(name)}.getBoundingClientRect())`;

        await operator.at('PROV');
        assert.deepEqual(await operator.evaluate(`[${['PROV', 'HOUSE', 'HEAD', 'HEAD001', 'AGE', 'TWICE'].map(textBeside).join(', ')}]`),
                         ['Province', 'House', 'Head', 'Head again', 'Age', 'Twice'], 'the texts beside the boxes');

        // --- a field that is full goes on by itself, and one with "Use Enter Key" waits
        await page.type('03');
        await operator.at('HOUSE');
        await page.type('1');
        await page.press('Enter');
        await operator.at('HEAD');
        await assertBoxes(operator, { PROV: '03', HOUSE: '001' }, 'the numbers have their zeros');
        assert.deepEqual(await colorsOf(operator, ['TWICE', 'HEAD001', 'PROV', 'AGE']), [GRAY, GRAY, NEARLY_WHITE, WHITE],
                         'the colors of a protected field, a mirror, a persistent field and another one');

        await page.type('ana');
        await page.press('Enter');
        await operator.at('AGE');
        await assertBoxes(operator, { HEAD: 'ANA', HEAD001: 'ANA' }, 'capitals, in the field and in its mirror');

        await page.type('345');
        await assertStaysAt(operator, 'AGE[1]', 'a full field waits when its author wants the Enter key');
        assert.equal(( await operator.field() ).shown, '34', 'the field has room for two digits');
        await page.press('Enter');

        // --- a protected field is passed, also when it is clicked; a click on a mirror goes to its field
        await operator.at('P_LINE[1]');
        await assertBoxes(operator, { TWICE: '68' }, 'the field that logic writes');
        assert.deepEqual(await colorsOf(operator, ['TWICE', 'HEAD001']), [GRAY, GRAY], 'the colors of both when they have a value');
        await page.clickElement(operator.box('TWICE'));
        await assertStaysAt(operator, 'P_LINE[1]', 'a click on a protected field goes nowhere');

        await page.clickElement(operator.box('HEAD001'));
        await operator.at('HEAD');
        await page.type('bea');
        await assertBoxes(operator, { HEAD: 'BEA', HEAD001: 'ANA' }, 'the field itself is typed in, not its mirror, and shows capitals at once');
        await page.press('Enter');
        await operator.at('AGE');
        await assertBoxes(operator, { HEAD: 'BEA', HEAD001: 'BEA' }, 'the mirror shows what was typed in the field');
        await page.press('Enter');

        await operator.fillAll([['P_LINE[1]', ''], ['P_NAME[1]', 'bob'], ['P_AGE[1]', '5'], ['P_LINE[2]', ''], ['P_NAME[2]', '']]);

        // --- a form that repeats: each time it is empty, and what was entered is there on the way back
        await operator.at('PL_NAME[1]');
        await assertBoxes(operator, { HEAD002: 'BEA', PL_NAME: '', PL_AREA: '' }, 'the first plot');
        await operator.fillAll([['PL_NAME[1]', 'north'], ['PL_AREA[1]', '12'], ['PL_CROP[1]', 'rice'], ['PL_YEARS[1]', '4']]);

        await operator.at('PL_NAME[2]');
        await assertBoxes(operator, { HEAD002: 'BEA', PL_NAME: '', PL_AREA: '', PL_CROP: '', PL_YEARS: '' }, 'the second plot, before anything is entered');
        await operator.fillAll([['PL_NAME[2]', 'south'], ['PL_AREA[2]', '7'], ['PL_CROP[2]', 'corn'], ['PL_YEARS[2]', '1']]);

        await operator.at('PL_NAME[3]');

        for( const place of ['PL_YEARS[2]', 'PL_CROP[2]', 'PL_AREA[2]', 'PL_NAME[2]', 'PL_YEARS[1]'] )
            await goBack(operator, place);

        await assertBoxes(operator, { PL_NAME: 'north', PL_AREA: '12', PL_CROP: 'rice', PL_YEARS: '4' }, 'the first plot, on the way back');
        await page.press('Enter');
        await operator.at('PL_NAME[2]');
        await assertBoxes(operator, { PL_NAME: 'south', PL_AREA: '7', PL_CROP: 'corn', PL_YEARS: '1' }, 'the second plot, on the way forward');
        await operator.fillAll([['PL_NAME[2]', ''], ['PL_AREA[2]', ''], ['PL_CROP[2]', ''], ['PL_YEARS[2]', ''], ['PL_NAME[3]', '']]);

        // --- the next case has the province of this one, and nothing else
        for( const house of ['2', ''] ) {
            await operator.at('HOUSE');
            await assertBoxes(operator, { PROV: '03', HOUSE: '', HEAD: '', HEAD001: '', AGE: '', TWICE: '', 'P_NAME[1]': '' }, 'the next case');

            if( house === '' )
                break;

            await operator.fill('HOUSE', house);
            await operator.at('HEAD');

            // (ten letters fill the field: the capital of an ß is one letter here, as the engine has it, and not two)
            for( const letter of 'großmutter' )
                await ( ( letter === 'ß' ) ? page.send('Input.insertText', { text: letter }) : page.type(letter) );

            await operator.fillAll([['AGE', '20'], ['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        }

        await page.press('Escape');

        const { cases } = await operator.settle(state => state.phase === 'listing', 'the list of cases');

        assert.deepEqual(cases, ['03001', '03002']);

        const { head_rec: heads, person_rec: persons, plot_rec: plots } = await operator.stored('Props');

        assert.deepEqual(heads.map(({ head, age, twice }) => [head, age, twice]), [['BEA', 34, 68], ['GROßMUTTER', 20, 40]],
                         'the heads in the data file');
        assert.deepEqual([persons[0].p_line, persons[0].p_name, persons[0].p_age], [1, 'bob', 5], 'the first person in the data file');
        assert.deepEqual(plots.map(plot => [plot.pl_name, plot.pl_area, plot.pl_crop, plot.pl_years]), [['north', 12, 'rice', 4], ['south', 7, 'corn', 1]],
                         'the plots in the data file');

        // --- the first case is opened again
        await page.press('Home');
        await page.press('Enter');
        await operator.at('HOUSE');
        await assertBoxes(operator, { PROV: '03', HOUSE: '001', HEAD: 'BEA', HEAD001: 'BEA', AGE: '34', TWICE: '68', 'P_NAME[1]': 'bob', 'P_AGE[1]': '5' },
                          'the case as it was entered');

        operator.assertNothingElse();
    },

    async persistent() {
        const operator = await begin('persistent', 'Props');
        const { page } = operator;

        await operator.fillAll([['PROV', '90'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '37'], ['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);

        // --- the next case has the province of the first one, and is to be one of another province
        await operator.at('HOUSE');
        await page.press('F7');
        assert.equal(( await operator.settle(() => true, 'the page to be done') ).place, 'PROV[1]', 'the F7 key goes back to the province');
        await operator.at('PROV');
        assert.equal(await selected(operator), '90', 'the province of the case before');

        // (also when it is pressed before the engine is done with a field: what is typed then is the province, and no name)
        await operator.fill('PROV', '4');
        await operator.at('HOUSE');
        await page.type('1');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.press('F7');
            await page.type('03');
        });
        await operator.at('HOUSE');
        assert.equal(( await operator.boxes() ).PROV, '03', 'the province that was typed right after the F7 key');
        await operator.fillAll([['HOUSE', '1'], ['HEAD', 'eva']]);

        // --- what logic did in the first province is undone in this one
        await operator.at('AGE');
        await page.type('41');
        await assertStaysAt(operator, 'AGE[1]', 'a full field waits when its author wants the Enter key');
        await page.press('Enter');
        await operator.at('P_LINE[1]');
        assert.ok(( await operator.tree() ).includes('    Age: 41'), 'the age is in the tree of the case');
        assert.notEqual(await operator.evaluate(`getComputedStyle(${operator.box('AGE')}).color`), 'rgba(0, 0, 0, 0)', 'the age can be read in its box');

        await operator.fillAll([['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');

        const { cases, head_rec: heads } = await operator.stored('Props');

        assert.deepEqual([cases.map(({ key }) => key), heads.map(({ head, age }) => [head, age])], [['90001', '03001'], [['ANA', 37], ['EVA', 41]]],
                         'the cases in the data file');

        operator.assertNothingElse();
    },

    async hidden() {
        const operator = await begin('hidden', 'Props');
        const { page } = operator;

        /** Enters an age, and returns what its box looks like afterwards: left behind, and with all of it selected. */
        const lookAtAge = async age => {
            await operator.fill('AGE', age);
            await operator.at('P_LINE[1]');

            const left = await pictureOf(operator, 'AGE');

            await goBack(operator, 'AGE');
            assert.equal(await selected(operator), age, 'the box has the age, whatever it looks like');

            return { left, selected: await pictureOf(operator, 'AGE') };
        };

        /** Begins once more, in another province. (The application asks for it anew as long as there is no case.) */
        const beginAgain = async province => {
            await discard(operator);
            await operator.leave();
            await operator.start('Props');
            await operator.menu('Mode', 'addCase');
            await operator.fill('PROV', province);
            await operator.at('HOUSE');
        };

        // --- what the form says, when logic says nothing
        await operator.fill('PROV', '3');
        await operator.at('HOUSE');
        await page.type('001');
        await operator.at('HEAD');
        await operator.fill('HEAD', 'ana');

        const readable = [await lookAtAge('37'), await lookAtAge('58')];

        assert.ok(readable[0].left !== readable[1].left && readable[0].selected !== readable[1].selected, 'the age can be read when logic does not hide it');
        assert.ok(( await operator.tree() ).includes('    Age: 58'), 'the age is in the tree of the case');

        // --- logic turns round what the form says about the Enter key
        await beginAgain('91');
        await page.type('001');
        await assertStaysAt(operator, 'HOUSE[1]', 'a full field waits when logic wants the Enter key');
        await page.press('Enter');
        await operator.fill('HEAD', 'ana');
        await operator.at('AGE');
        await page.type('29');
        await operator.at('P_LINE[1]');
        assert.equal(( await operator.boxes() ).AGE, '29', 'a full field goes on by itself when logic wants that');

        // --- logic hides the age: the box looks the same whatever was typed
        await beginAgain('90');
        await operator.fillAll([['HOUSE', '1'], ['HEAD', 'ana']]);

        const first = await lookAtAge('37');
        const second = await lookAtAge('58');

        assert.ok(first.left === second.left && first.selected === second.selected, 'the picture of the box says nothing about the age');

        // --- nor does anything beside it: the tree of the case, a tooltip, a name for a screen reader
        await page.press('Enter');
        await operator.at('P_LINE[1]');

        const tree = await operator.tree();

        assert.ok(tree.includes('    Twice: 116') && tree.includes('    Age'),
                  `the tree of the case has a line for the age, without the age: ${JSON.stringify(tree)}`);
        assert.deepEqual(await operator.evaluate(`[...${ROOT}.querySelectorAll('*:not(style)')].flatMap(element => [
            ...[...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.data),
            ...[...element.attributes].filter(({ name }) => name !== 'style').map(({ value }) => value)
        ]).filter(text => /\\b58\\b/.test(text))`), [], 'the age stands nowhere on the page');

        // --- it is stored like every other answer
        await operator.fillAll([['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');
        assert.deepEqual(( await operator.stored('Props') ).head_rec.map(({ head, age }) => [head, age]), [['ANA', 58]], 'the head in the data file');

        // --- and cannot be read when the case is opened again
        await page.press('Escape');
        await operator.settle(state => state.phase === 'listing', 'the list of cases');
        await page.press('ArrowDown');
        await page.press('Enter');
        await operator.fillAll([['HOUSE', ''], ['HEAD', '']]);
        await operator.at('AGE');
        assert.deepEqual([await selected(operator), await pictureOf(operator, 'AGE')], ['58', second.selected],
                         'the box of the age when the case is opened again');
        assert.ok(( await operator.tree() ).includes('    Age'), 'the tree has no age when the case is opened again');

        operator.assertNothingElse();
    },

    async sequence() {
        const operator = await begin('sequence', 'Props');
        const { page } = operator;
        const shown = async () => ( await operator.field() ).shown;

        await operator.fillAll([['PROV', '3'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '34']]);

        // --- the next number is in the box, and the Enter key takes it
        await operator.at('P_LINE[1]');
        assert.equal(await shown(), '1', 'the first line has its number');
        await page.press('Enter');
        await operator.fillAll([['P_NAME[1]', 'bob'], ['P_AGE[1]', '5']]);
        await operator.at('P_LINE[2]');
        assert.equal(await shown(), '2', 'the second line has its number');

        // --- another one is asked about. "No", which is what Enter and Escape say, leaves the operator in the field,
        // where the next key replaces the number
        for( const no of ['Enter', 'Escape'] ) {
            await page.type('9');
            await page.press('Enter');
            assert.match(( await question(operator, /Out of Sequence/) ).text, /The next number is 2\. Keep 9\?/);
            await page.press(no);
            await operator.at('P_LINE[2]');
            assert.equal(await selected(operator), '9', `the number is selected after ${no}`);
        }

        // --- so is an empty box
        await page.press('Backspace');
        await page.press('Enter');
        assert.match(( await question(operator, /Out of Sequence/) ).text, /The next number is 2\. Leave this field blank\?/);
        await operator.choose('No');
        await operator.at('P_LINE[2]');
        assert.equal(await shown(), '', 'the box is as the operator left it');

        // --- what was typed before the question came is not for the question, nor for the field after it
        await page.type('2');
        await page.press('Enter');
        await operator.at('P_NAME[2]');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), () => typeFast(operator, '9⏎7⏎'));
        await question(operator, /Keep 9\?/);
        await operator.choose('No');
        await assertStaysAt(operator, 'P_LINE[2]', 'the operator is asked once');
        assert.equal(await selected(operator), '9', 'the number is the one that was asked about');

        // --- "Yes" keeps the number, and the next line counts from there
        await page.type('9');
        await page.press('Enter');
        await question(operator, /Keep 9\?/);
        await operator.choose('Yes');
        await operator.at('P_NAME[2]');
        await operator.fillAll([['P_NAME[2]', 'cid'], ['P_AGE[2]', '6']]);
        await operator.at('P_LINE[3]');
        assert.equal(await shown(), '10', 'the line after 9');

        // --- a number that came up by itself is kept when the operator goes somewhere else with a click
        await page.clickElement(operator.box('P_AGE[2]'));
        await operator.at('P_AGE[2]');
        assert.equal(( await operator.boxes() )['P_LINE[3]'], '10', 'the third line keeps its number');
        await page.press('Enter');
        await operator.at('P_LINE[3]');
        assert.equal(await shown(), '10', 'the number is still right');
        await operator.fillAll([['P_LINE[3]', ''], ['P_NAME[3]', 'dan'], ['P_AGE[3]', '7'], ['P_LINE[4]', ''], ['P_NAME[4]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');

        const persons = ( await operator.stored('Props') ).person_rec.filter(person => person.p_name !== '');

        assert.deepEqual(persons.map(({ p_line: line, p_name: name }) => [line, name]), [[1, 'bob'], [9, 'cid'], [10, 'dan']], 'the lines in the data file');

        operator.assertNothingElse();
    },

    async ranges() {
        const operator = await begin('ranges', 'Numbers');
        const { page } = operator;
        const numberOfCases = async () => ( await operator.stored('Numbers') ).cases.length;

        /** Clicks to the left of the window that is open, where nothing is: the keyboard stays in the window. */
        const clickBeside = async () => {
            const { x, y } = await operator.evaluate(`(({ left, top, height }) => ({ x: left / 2, y: top + height / 2 }))
                ([...${ROOT}.querySelectorAll('.cs-overlay')].pop().firstElementChild.getBoundingClientRect())`);

            await page.click(x, y);
        };

        await operator.at('HOUSE');
        assert.equal(( await operator.field() ).shown, '001', 'the first case has its number');
        await page.press('Enter');

        // --- the window beside a box in which the code is typed: a response is entered when it is clicked, but not a range
        await operator.at('SEX');
        assert.deepEqual(await colorsOf(operator, ['HOUSE', 'KIDS']), [NEARLY_WHITE, WHITE], 'the colors of a number that counts by itself, and of another one');
        await page.clickElement(response('Female'));
        await operator.at('KIDS');
        assert.equal(( await operator.boxes() ).SEX, '2', 'the code of the response');
        await page.clickElement(response('0 to 5'));
        await assertStaysAt(operator, 'KIDS[1]', 'a click on a range is no answer');
        assert.equal(( await operator.field() ).shown, '', 'nothing was entered');
        await goBack(operator, 'SEX');

        // --- an answer out of range that is taken when the operator says so: the Enter key says "No", as the keyboard is on the
        // last button. (What was typed before the question came is no answer to it, and does not go into the field afterwards.)
        await whileEngineWorks(operator, () => page.type('7'), () => typeFast(operator, '3⏎'));
        assert.match(( await question(operator, /Out of range/) ).text, /Accept this value for SEX\?/);
        await page.press('Enter');
        await operator.at('SEX');
        assert.equal(await selected(operator), '7', 'the answer that was not accepted is selected');

        // --- one that is taken without a question, and is typed as soon as the other one has been answered. (The arrow brings the
        // keyboard from the last button to the first one, "Yes"; a click beside the window changes nothing.)
        await whileEngineWorks(operator, async () => {
            await page.type('7');
            await question(operator, /Accept this value for SEX\?/);
            await clickBeside();
            await page.press('ArrowRight');
            await page.press('Enter');
        }, () => page.type('9'), { answered: true });

        // --- one that is never taken
        await operator.at('STRICT');
        await assertBoxes(operator, { SEX: '7', KIDS: '9' }, 'the answer that was accepted, and the one that was typed after it');
        await page.type('7');

        const refusal = await question(operator, /Out of range/);

        assert.match(refusal.text, /Please enter a valid value for STRICT/);
        assert.deepEqual(refusal.buttons, ['OK']);
        await page.press('Enter');
        await operator.at('STRICT');
        assert.equal(await selected(operator), '7', 'the answer that is not possible is selected');
        await page.type('2');

        // --- lines that the engine numbers, and those that the operator could change. (Each line has the name twice: the second
        // box is a mirror of the first one.)
        await operator.at('P_NAME[1]');
        assert.ok(await operator.evaluate(`${ROOT}.activeElement === ${operator.box('P_NAME[1]')}`),
                  'the keyboard is in the box of the name, and not in its mirror');
        await operator.fill('P_NAME[1]', 'bob');
        await operator.at('P_AGE[1]');
        assert.equal(( await operator.boxes() )['P_NAME001[1]'], 'bob', 'the mirror shows the name');
        await operator.fillAll([['P_AGE[1]', '5'], ['P_NAME[2]', 'cid'], ['P_AGE[2]', '6'], ['P_NAME[3]', '']]);
        await operator.fillAll([['PL_LINE[1]', ''], ['PL_NAME[1]', 'north'], ['PL_LINE[2]', ''], ['PL_NAME[2]', 'south'], ['PL_LINE[3]', '']]);
        await operator.at('PL_NAME[3]');

        // --- the end of the case, where the keyboard is on "Yes", the first button. "No" goes back into the case, and nothing is
        // stored. (The first letter of a button presses it. Escape is no answer, as on Windows: neither Yes nor No.)
        for( const [no, how] of [
            [() => operator.choose('No'), 'a click'],
            [() => page.type('n'), 'its first letter'],
            [async () => { await page.press('ArrowLeft'); await page.press('Enter'); }, 'the arrow and the Enter key']
        ] ) {
            await page.press('Enter');
            await question(operator, /Accept this case\?/);
            await clickBeside();
            await page.press('Escape');
            await question(operator, /Accept this case\?/);
            await no();
            await operator.at('PL_NAME[3]');
            assert.deepEqual([( await operator.field() ).shown, await numberOfCases()], ['', 0], `the case goes on after "No" with ${how}, and is not stored`);
        }

        // (a letter that was typed before the question came is not for it, and no button begins with an x)
        await whileEngineWorks(operator, () => page.press('Enter'), () => page.type('n'));
        await question(operator, /Accept this case\?/);
        await page.type('xy');

        // --- the next case has the next number
        await operator.at('HOUSE');
        assert.equal(( await operator.field() ).shown, '002', 'the second case has its number');

        const stored = await operator.stored('Numbers');

        assert.deepEqual(stored.cases.map(({ key }) => key), ['001'], 'the case in the data file');
        assert.deepEqual(stored.head_rec.map(({ sex, kids, strict }) => [sex, kids, strict]), [[7, 9, 2]], 'the answers in the data file');
        assert.deepEqual(stored.person_rec.filter(person => person.p_name !== '').map(({ p_line: line, p_name: name }) => [line, name]), [[1, 'bob'], [2, 'cid']],
                         'the persons in the data file');
        assert.deepEqual(stored.plot_rec.filter(plot => plot.pl_name !== '').map(({ pl_line: line, pl_name: name }) => [line, name]), [[1, 'north'], [2, 'south']],
                         'the plots in the data file');

        operator.assertNothingElse();
    },

    async texts() {
        const operator = await begin('texts', 'Order');
        const { page } = operator;
        const button = `${ROOT}.querySelector('.cs-capi .help')`;

        /** Waits for a text above the form, and sees what the button beside it says; null when there is none. */
        const assertText = async (text, caption, what) => {
            await page.waitFor(`${QUESTION_TEXT}.contentDocument?.body?.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)}`,
                               { what: `${what}: "${text}"` });
            assert.equal(await operator.evaluate(`${button}.checkVisibility() ? ${button}.innerText : null`), caption, `the button beside ${what}`);
        };

        const HELP = 'Help (F2)', QUESTION = 'Question (F2)';

        await operator.at('PROV');
        await assertText('TEXT OF THE LEVEL TEXT OF THE FIRST FORM', HELP, 'the question of a field without one of its own');
        await operator.fill('PROV', '3');
        await assertText('TEXT OF THE LEVEL TEXT OF THE FIRST FORM TEXT OF THE HOUSE', HELP, 'the question of the house');
        await operator.fillAll([['HOUSE', '1'], ['HEAD', 'ana']]);

        // --- the help, and the question again: with the key, with the menu, with the button
        await operator.at('AGE');

        for( const [ask, how] of [
            [() => page.press('F2'), 'the F2 key'],
            [() => operator.menu('View', 'fieldHelp'), 'the menu'],
            [() => page.clickElement(button), 'the button']
        ] ) {
            await assertText('TEXT OF THE LEVEL TEXT OF THE FIRST FORM TEXT OF THE AGE', HELP, 'the question of the age');
            await ask();
            await assertText('HELP OF THE LEVEL HELP OF THE AGE', QUESTION, `the help for the age, with ${how}`);
            await ask();
        }

        await assertText('TEXT OF THE LEVEL TEXT OF THE FIRST FORM TEXT OF THE AGE', HELP, 'the question of the age, once more');

        // (a part of it can be selected with the mouse, to copy it. A click there gives the keyboard back to the field)
        const { x, y, right } = await operator.evaluate(`(() => {
            const frame = ${QUESTION_TEXT}, range = frame.contentDocument.createRange();

            range.selectNodeContents(frame.contentDocument.body);

            const [outer, inner] = [frame, range].map(element => element.getBoundingClientRect());

            return { x: outer.left + inner.left + 2, y: outer.top + inner.top + 10, right: outer.left + inner.right };
        })()`);

        await page.drag([[x, y], [( x + right ) / 2, y], [right - 2, y]]);
        await page.waitFor(`${QUESTION_TEXT}.contentWindow.getSelection().toString() !== ''`, { what: 'a part of the question to be selected' });
        await sleep(150);
        assert.ok(await operator.evaluate(`${ROOT}.activeElement === ${QUESTION_TEXT}`), 'the keyboard is with the question: Ctrl+C copies what is selected');
        await page.click(x, y);
        await operator.at('AGE');

        // --- the keyboard is still in the field, and the next field begins with its question
        await page.type('3');
        await page.clickElement(button);
        await assertText('HELP OF THE LEVEL HELP OF THE AGE', QUESTION, 'the help for the age');
        await page.type('4');
        assert.equal(( await operator.field() ).shown, '34', 'the field has what was typed before and after the help was shown');
        await page.press('Enter');
        await operator.at('P_LINE[1]');
        await assertText('TEXT OF THE LEVEL TEXT OF THE FIRST FORM', HELP, 'the question of the field after the age');

        // --- the texts of the second form and of a block
        await operator.fillAll([['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', 'north']]);
        await operator.at('PL_AREA');
        await assertText('TEXT OF THE LEVEL TEXT OF THE SECOND FORM TEXT OF THE BLOCK TEXT OF THE AREA', HELP, 'the question of the area');
        await page.press('F2');
        await assertText('HELP OF THE LEVEL HELP OF THE SECOND FORM HELP OF THE BLOCK HELP OF THE AREA', QUESTION, 'the help for the area');
        await operator.fill('PL_AREA', '12');
        await operator.at('PL_CROP');
        await assertText('TEXT OF THE LEVEL TEXT OF THE SECOND FORM TEXT OF THE BLOCK', HELP, 'the question of the crop');

        // --- where there is no help, nothing offers one
        await discard(operator);
        await change(operator, 'Props');
        await operator.fill('PROV', '3');
        await operator.at('HOUSE');
        await assertText('The number of the house', null, 'the question of a field without help');
        await page.press('F2');
        await assertStaysAt(operator, 'HOUSE[1]', 'the F2 key does nothing where there is no help');
        await assertText('The number of the house', null, 'the question after the F2 key');

        operator.assertNothingElse();
    },

    async plus() {
        const operator = await begin('plus', 'Order');
        const { page } = operator;

        // (the Enter key of the number pad is one like the other)
        await operator.fill('PROV', '3');
        await operator.at('HOUSE');
        await page.type('1');
        await page.press('NumpadEnter');
        await operator.fill('HEAD', 'ana');

        // --- in an application that the operator controls, the key ends a number and a text, and is in neither. (With Ctrl it is
        // a key of the browser, which shows the page larger.)
        await operator.at('AGE');
        await page.type('3');
        await page.press('NumpadAdd', CTRL);
        await page.type('4');
        assert.equal(( await operator.field() ).shown, '34', 'the number, which goes on after the page was made larger');
        await page.press('NumpadAdd');
        await operator.at('P_LINE[1]');
        assert.equal(( await operator.boxes() ).AGE, '34', 'the number that the plus key ended');
        await page.press('NumpadAdd');
        await operator.at('P_NAME[1]');

        // (the plus of the main keyboard is a character)
        await page.type('a+b');
        await page.press('NumpadAdd');
        await operator.at('P_AGE[1]');
        assert.equal(( await operator.boxes() )['P_NAME[1]'], 'a+b', 'the text that the plus key ended');

        // (when one of three persons is deleted, the third line is one that nobody was in, like those below it)
        await operator.fillAll([['P_AGE[1]', '5'], ['P_LINE[2]', ''], ['P_NAME[2]', 'cid'], ['P_AGE[2]', '6'], ['P_LINE[3]', '']]);
        await operator.at('P_NAME[3]');
        await page.clickElement(operator.box('P_NAME[2]'));
        await operator.at('P_NAME[2]');
        await page.press('F4');
        await operator.settle(state => state.focused && state.place !== 'P_NAME[2]', 'the person to be deleted');
        assert.deepEqual([( await operator.boxes() )['P_LINE[3]'], new Set(await colorsOf(operator, ['P_LINE[3]', 'P_LINE[4]'])).size], ['', 1],
                         'the third line, when the second person was deleted');
        await page.clickElement(operator.box('P_AGE[1]'));
        await operator.fillAll([['P_AGE[1]', '5'], ['P_LINE[2]', '2'], ['P_NAME[2]', '']]);

        // --- a field that says where the key goes: to the block, whose logic does not run then
        await operator.at('PL_NAME[1]');
        await page.type('north');
        await page.press('NumpadAdd');
        await operator.at('PL_AREA[1]');
        assert.deepEqual(await operator.boxes().then(boxes => [boxes.PL_NAME, boxes.PL_YEARS]), ['north', ''],
                         'the plus key keeps the name and skips to the block');

        // (the colors of the application: where the operator has been is green, what was passed over is yellow, and the rest is white)
        const GREEN = 'rgb(0, 255, 0)', YELLOW = 'rgb(255, 255, 0)';
        const plot = ['PL_NAME', 'PL_AREA', 'PL_CROP', 'PL_YEARS'];

        assert.deepEqual(await colorsOf(operator, plot), [GREEN, WHITE, WHITE, WHITE], 'the colors of the plot, when only its name was entered');
        await page.clickElement(operator.box('PL_YEARS'));
        await operator.at('PL_YEARS[1]');
        assert.deepEqual(await colorsOf(operator, plot), [GREEN, GREEN, YELLOW, WHITE], 'the colors of the plot, when the crop was passed over');
        await page.clickElement(operator.box('PL_AREA'));
        await operator.fillAll([['PL_AREA[1]', '12'], ['PL_CROP[1]', 'rice'], ['PL_YEARS[1]', '4']]);

        // (the Enter key runs it)
        await operator.fill('PL_NAME[2]', 'south');
        await operator.at('PL_AREA[2]');
        assert.equal(( await operator.boxes() ).PL_YEARS, '7', 'the Enter key runs the logic of the block');
        await operator.fillAll([['PL_AREA[2]', '7'], ['PL_CROP[2]', 'corn'], ['PL_YEARS[2]', ''], ['PL_NAME[3]', '']]);

        // --- the next case has the province of the one before it, and F7 goes there from any field after it
        await operator.fill('HOUSE', '2');
        await operator.at('HEAD');
        await page.press('F7');
        await operator.at('PROV');
        assert.equal(await selected(operator), '03', 'the province of the case before');
        await operator.fillAll([['PROV', '4'], ['HOUSE', '']]);

        // (the plus key is one of those that an operator presses before the engine is done with the field before)
        await operator.at('HEAD');
        await page.type('eva');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.type('20');
            await page.press('NumpadAdd');
        });
        await operator.at('P_LINE[1]');
        await operator.fillAll([['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');

        const stored = await operator.stored('Order');

        assert.deepEqual(stored.cases.map(({ key }) => key), ['03001', '04002'], 'the cases in the data file');
        assert.deepEqual([stored.head_rec.map(head => head.age), stored.person_rec[0].p_name], [[34, 20], 'a+b'], 'the ages and the name in the data file');
        assert.deepEqual(stored.plot_rec.slice(0, 2).map(plot => [plot.pl_name, plot.pl_years]), [['north', 4], ['south', 7]], 'the plots in the data file');

        // --- in an application that the system controls, the key writes what stands on it
        await page.press('Escape');
        await operator.settle(state => state.phase === 'listing', 'the list of cases');
        await change(operator, 'Props');
        await operator.fill('PROV', '3');
        await operator.at('HOUSE');
        await page.type('1');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.type('a');
            await page.press('NumpadAdd');
        });
        await operator.at('HEAD');
        await page.type('b');
        await page.press('NumpadAdd');
        assert.equal(( await operator.field() ).shown, 'A+B+', 'the text with its plus signs');
        await page.press('Enter');
        await operator.at('AGE');
        await page.type('3');
        await page.press('NumpadAdd');
        await page.type('4');
        assert.equal(( await operator.field() ).shown, '34', 'the number, which has room for none');
        await assertStaysAt(operator, 'AGE[1]', 'the key does not end the field');

        operator.assertNothingElse();
    },

    async comma() {
        const operator = await begin('comma', 'Comma');
        const { page } = operator;
        const shown = async () => ( await operator.field() ).shown;

        /** How a text is written in the current box, and whether there are marks between its characters. */
        const looks = () => operator.evaluate(`(({ direction, backgroundImage }) => [direction, backgroundImage !== 'none'])(getComputedStyle(${CURRENT}))`);

        await operator.fill('ROW_ID', '1');

        // --- the roster that goes across begins on the right, its headings too
        await operator.at('P_NAME[1]');
        assert.deepEqual(await fromLeftToRight(operator, ['P_NAME[1]', 'P_NAME[2]', 'P_NAME[3]']), ['P_NAME[3]', 'P_NAME[2]', 'P_NAME[1]'],
                         'the first person is on the right');
        assert.deepEqual(( await headings(operator) ).toReversed().slice(0, 5), ['', 'Head', 'Spouse', 'Eldest child', '4'], 'the headings from right to left');

        // --- a name in Arabic, whose letters are joined to each other; numbers go from left to right
        assert.deepEqual(await looks(), ['rtl', false], 'a text with an Arabic font');
        await page.send('Input.insertText', { text: 'سعد' });
        await page.press('Enter');
        await operator.at('P_SEX[1]');
        assert.deepEqual(await looks(), ['ltr', true], 'a number');
        assert.equal(( await operator.boxes() )['P_NAME[1]'], 'سعد', 'the name');

        await fillInSight(operator, [['P_SEX[1]', '1'], ['P_AGE[1]', '41'], ['P_WORK[1]', '1']]);

        for( let person = 2; person <= 9; ++person )
            await fillInSight(operator, [
                [`P_NAME[${person}]`, `p${person}`], [`P_SEX[${person}]`, '2'], [`P_AGE[${person}]`, `${40 + person}`], [`P_WORK[${person}]`, `${person}`]
            ]);

        // --- the roster that goes down has its columns from right to left
        await operator.at('C_NAME[1]');
        assert.deepEqual(await fromLeftToRight(operator, ['C_NAME[1]', 'C_AREA[1]']), ['C_AREA[1]', 'C_NAME[1]'], 'the first column is on the right');
        assert.deepEqual(await headings(operator), ['Area', 'Crop', ''], 'the headings from left to right');
        await lookBack(operator, 'P_NAME[1]');

        // --- numbers: the mark is the comma, whichever was typed. (A field whose decimals are all there goes on by itself.)
        const areas = [['20.5', '20,', '20,5'], ['.5', ',', '0,5'], ['20,5', '20,', '20,5'], ['7', '', '7,0'], ['12.', '12', '12,0'], [',5', ',', '0,5']];

        for( const [index, [typed, before, after]] of areas.entries() ) {
            await fillInSight(operator, [[`C_NAME[${index + 1}]`, `c${index + 1}`]]);
            await operator.at(`C_AREA[${index + 1}]`);
            await assertInSight(operator);
            await page.type(typed.slice(0, -1));
            assert.equal(await shown(), before, `what the box shows when "${typed.slice(0, -1)}" has been typed`);

            // (the key of the number pad writes a point, or what the keyboard has there)
            await ( typed.endsWith('.') ? page.press('NumpadDecimal') : page.type(typed.at(-1)) );

            if( !/[.,]\d$/.test(typed) )
                await page.press('Enter');

            await operator.at(`C_NAME[${index + 2}]`);
            assert.equal(( await operator.boxes() )[`C_AREA[${index + 1}]`], after, `what the box shows after "${typed}"`);
        }

        // (Enter leaves a number with a comma as it is)
        await goBack(operator, 'C_AREA[6]');
        assert.equal(await shown(), '0,5');
        await page.press('Enter');

        for( let crop = 7; crop <= 20; ++crop )
            await fillInSight(operator, [[`C_NAME[${crop}]`, `c${crop}`], [`C_AREA[${crop}]`, `${crop},5`]]);

        await operator.fill('C_NAME[21]', '');
        await operator.at('ROW_ID');

        const { people_rec: people, crops_rec: crops } = await operator.stored('Comma');

        assert.deepEqual(people.map(person => [person.p_name, person.p_age, person.p_work]),
                         [['سعد', 41, 1], ...Array.from({ length: 8 }, (_, index) => [`p${index + 2}`, index + 42, index + 2])], 'the people in the data file');
        assert.deepEqual(crops.map(crop => crop.c_area).slice(0, 20), [20.5, 0.5, 20.5, 7, 12, 0.5, ...Array.from({ length: 14 }, (_, index) => index + 7.5)],
                         'the areas in the data file');

        operator.assertNothingElse();
    },

    async rosters() {
        const operator = await begin('rosters', 'Rows');
        const { page } = operator;

        /** What the first lines of a roster show in some of their boxes. */
        const linesOf = async (fields, count) => {
            const boxes = await operator.boxes();

            return Array.from({ length: count }, (_, index) => fields.map(field => boxes[`${field}[${index + 1}]`]));
        };

        await operator.fill('ROW_ID', '1');

        // --- the people go across, from left to right: the author gave names to the first three
        await operator.at('P_NAME[1]');
        assert.deepEqual(await fromLeftToRight(operator, ['P_NAME[3]', 'P_NAME[2]', 'P_NAME[1]']), ['P_NAME[1]', 'P_NAME[2]', 'P_NAME[3]'],
                         'the first person is on the left');
        assert.deepEqual(( await headings(operator) ).slice(0, 5), ['', 'Head', 'Spouse', 'Eldest child', '4'], 'the headings from left to right');
        await fillInSight(operator, [['P_NAME[1]', 'p1']]);

        // --- the responses are beside the box, and a click there is an answer
        await operator.at('P_SEX[1]');
        await assertInSight(operator);
        assert.equal(( await operator.field() ).responses, '1 Male 2 Female');
        await page.clickElement(response('Female'));
        await operator.at('P_AGE[1]');
        assert.equal(( await operator.boxes() )['P_SEX[1]'], '2', 'the answer that was clicked');

        // --- two fields in one cell, one beside the other
        assert.deepEqual(await operator.evaluate(`(() => {
            const age = ${operator.box('P_AGE[1]')}, work = ${operator.box('P_WORK[1]')};

            return { isOneCell: age.closest('td') === work.closest('td'), isAgeFirst: age.getBoundingClientRect().right <= work.getBoundingClientRect().left };
        })()`), { isOneCell: true, isAgeFirst: true }, 'where the boxes of the age and of the work are');
        await fillInSight(operator, [['P_AGE[1]', '41'], ['P_WORK[1]', '1']]);

        for( let person = 2; person <= 9; ++person ) {
            await fillInSight(operator, [[`P_NAME[${person}]`, `p${person}`], [`P_SEX[${person}]`, '1'], [`P_AGE[${person}]`, `${40 + person}`]]);
            await operator.at(`P_WORK[${person}]`);
            assert.deepEqual(await whichLine(operator), [['', 'Head', 'Spouse', 'Eldest child'][person] ?? `${person}`, `Occurrence ${person}`],
                             'the person whose heading stands out, and the line at the bottom');

            // (before the form of the crops takes the place of this one)
            if( person === 9 ) {
                const answers = Array.from({ length: 9 }, (_, index) => [`p${index + 1}`, ( index === 0 ) ? '2' : '1', `${index + 41}`]);

                assert.deepEqual(await linesOf(['P_NAME', 'P_SEX', 'P_AGE'], 9), answers, 'every person has the answers that were given for this one');
            }

            await fillInSight(operator, [[`P_WORK[${person}]`, `${person}`]]);
        }

        // --- the crops go down
        await operator.at('C_NAME[1]');
        assert.deepEqual(await headings(operator), ['', 'Crop', 'Area'], 'the headings from left to right');

        for( let crop = 1; crop <= 20; ++crop )
            await fillInSight(operator, [[`C_NAME[${crop}]`, `c${crop}`], [`C_AREA[${crop}]`, `${crop}.5`]]);

        await operator.at('C_NAME[21]');
        assert.deepEqual(await whichLine(operator), ['21', 'Occurrence 21'], 'the crop whose heading stands out, and the line at the bottom');
        assert.deepEqual(await linesOf(['C_NAME', 'C_AREA'], 20), Array.from({ length: 20 }, (_, index) => [`c${index + 1}`, `${index + 1}.5`]),
                         'every crop has the answers that were given for this one');
        await lookBack(operator, 'P_NAME[1]');
        await operator.fill('C_NAME[21]', '');
        await operator.at('ROW_ID');

        const { people_rec: people, crops_rec: crops } = await operator.stored('Rows');

        assert.deepEqual(people.map(person => [person.p_name, person.p_sex, person.p_age, person.p_work]),
                         Array.from({ length: 9 }, (_, index) => [`p${index + 1}`, ( index === 0 ) ? 2 : 1, index + 41, index + 1]), 'the people in the data file');
        assert.deepEqual(crops.map(crop => [crop.c_name, crop.c_area]).slice(0, 20), Array.from({ length: 20 }, (_, index) => [`c${index + 1}`, index + 1.5]),
                         'the crops in the data file');

        operator.assertNothingElse();
    },

    async goods() {
        const operator = await begin('goods', 'Lines');
        const { page } = operator;

        // what stands before each line of a roster, and what is in its boxes
        const linesOf = name => operator.evaluate(`[...${VIEW}.formView.rosters.find(({ definition }) => definition.name === '${name}').body.children].map(line =>
            [line.firstElementChild.innerText, ...[...line.querySelectorAll('.cs-field')].map(box => box.value)].map(text => text.trim()).join('|'))`);

        const goods = () => linesOf('GOODS_REC_ROSTER');
        const none = ['1||', '2||', '3||', '4||', '5||'];

        // --- nothing says yet how many goods there are: the table has all its lines, with their numbers
        await operator.fillAll([['LN_ID', '1'], ['NAME', 'anna'], ['P_NAME[1]', 'EVA'], ['P_AGE[1]', '30'], ['P_NAME[2]', 'GONE'], ['P_AGE[2]', '40']]);
        await operator.at('P_NAME[3]');
        assert.deepEqual(await goods(), none);
        assert.equal(await operator.evaluate('document.title'), 'Lines of case 1 – CSEntry Web');

        // (the second person, whom logic hides, is missing in the tree of the case only)
        assert.deepEqual(await linesOf('PERSON_REC_ROSTER'), ['1|1|EVA|30', '2|2|GONE|40', '3|3||', '4|||']);
        assert.deepEqual(( await operator.tree() ).filter(line => /EVA|GONE/.test(line)).map(line => line.replace(/.*: /, '')), ['EVA']);

        // --- as many as the field says, and what logic calls them; one of them has no name at all
        await operator.menu('Navigation', 'endGroup');
        await operator.fill('GOODS', '2');
        await operator.at('G_NAME[1]');
        assert.deepEqual(await goods(), ['Bread||', '||']);

        // the last one is the last one
        await operator.fillAll([['G_NAME[1]', 'BREAD'], ['G_PRICE[1]', '3'], ['G_NAME[2]', 'RICE']]);
        await operator.at('G_PRICE[2]');
        assert.equal(await operator.evaluate(`${ROOT}.querySelector('#statusOcc').innerText`), 'Occurrence 2 of 2');
        await operator.fill('G_PRICE[2]', '5');
        await operator.at('LAST');

        // --- none can be inserted behind it, and before it only when the operator says so: it would not be shown any more
        await page.clickElement(operator.box('G_NAME[2]'));
        await operator.at('G_NAME[2]');

        for( const [modifiers, says] of [
            [CTRL, /Another field says that there are 2 occurrences, and this is the last one\. None can be inserted after it before that number is higher\./],
            [0, /Another field says that there are 2 occurrences\. If one is inserted, the last one is not shown any more until that number is higher\./]
        ] ) {
            await page.press('F3', modifiers);
            await question(operator, says);
            await page.press('Enter');
            await operator.at('G_NAME[2]');
            assert.deepEqual(await goods(), ['Bread|BREAD|3', '|RICE|5'], 'what the roster has when the operator has read that');
        }

        // --- the operator corrects the number: fewer, and then more, of which logic fills in the last one
        const correct = async number => {
            await page.clickElement(operator.box('GOODS'));
            await operator.fill('GOODS', number);
            await operator.at('G_NAME[1]');
        };

        await correct('1');
        assert.deepEqual(await goods(), ['Bread|BREAD|3']);

        await correct('4');
        assert.deepEqual(await goods(), ['Bread|BREAD|3', '|RICE|5', '3||', '4|SALT|12']);

        // (a line that came back can be typed in)
        await page.clickElement(operator.box('G_NAME[3]'));
        await operator.fillAll([['G_NAME[3]', 'OIL'], ['G_PRICE[3]', '7']]);
        await operator.at('G_NAME[4]');
        assert.deepEqual(await goods(), ['Bread|BREAD|3', '|RICE|5', '3|OIL|7', '4|SALT|12']);

        // --- the next case has its own number of lines, and their names are the numbers again
        await operator.menu('Navigation', 'endGroup');
        await operator.fill('LAST', '1');
        await operator.at('LN_ID');
        assert.deepEqual(await goods(), none);
        assert.deepEqual(( await operator.stored('Lines') ).goods_rec.map(({ g_name, g_price }) => `${g_name} ${g_price}`),
                         ['BREAD 3', 'RICE 5', 'OIL 7', 'SALT 12']);

        // --- the case is opened again: it has the lines that it had
        await page.press('Escape');
        await operator.settle(state => state.phase === 'listing' && state.dialogs === 0, 'the list of cases');
        await page.clickElement(`${ROOT}.querySelector('.cs-case')`);
        await operator.menu('Mode', 'modifyCase');
        await operator.at('LN_ID');
        assert.deepEqual(await goods(), ['1|BREAD|3', '2|RICE|5', '3|OIL|7', '4|SALT|12']);

        operator.assertNothingElse();
    },

    async ahead() {
        const operator = await begin('ahead', 'Props');
        const { page } = operator;

        // --- the answers of several fields, typed before the engine is done with the first of them. (The age has two digits, and
        // waits for the Enter key: the third digit has no place, as when it is typed later.)
        await operator.fill('PROV', '3');
        await operator.at('HOUSE');
        await page.type('1');
        await whileEngineWorks(operator, () => page.press('Enter'), () => typeFast(operator, 'anx⌫a⏎345⏎⏎bob⏎5⏎⏎cid⏎⇤'));
        await operator.at('P_NAME[2]');

        const boxes = await operator.boxes();

        assert.deepEqual(['HEAD', 'AGE', 'P_LINE[1]', 'P_NAME[1]', 'P_AGE[1]', 'P_LINE[2]', 'P_NAME[2]'].map(name => boxes[name]),
                         ['ANA', '34', '1', 'bob', '5', '2', 'cid'], 'what was typed ahead');

        // --- in a field that has its answer already, the first key takes the place of the answer, as it does otherwise; only the
        // Backspace key takes nothing but the last letter away
        await page.press('Enter');
        await operator.at('P_AGE[2]');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), () => typeFast(operator, 'eva'));
        await operator.at('P_NAME[2]');
        assert.equal(( await operator.field() ).shown, 'eva', 'the name that was typed over the one before');
        await page.press('Enter');
        await operator.at('P_AGE[2]');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), () => typeFast(operator, '⌫'));
        await operator.at('P_NAME[2]');
        assert.equal(( await operator.field() ).shown, 'ev', 'the Backspace key in a field that nothing was typed in');
        await page.type('i');
        assert.equal(( await operator.field() ).shown, 'evi', 'what is typed after the Backspace key');
        await page.press('a', CTRL);

        // --- the slash of the number pad, which is a command in other applications, and a sign that needs the AltGr key.
        // (No key of the browser's protocol has AltGr: the page gets the event of one.)
        await page.type('a');
        await page.press('NumpadDivide');
        await page.type('b');
        assert.equal(( await operator.field() ).shown, 'a/b', 'a slash of the number pad');
        await page.press('Enter');
        await operator.at('P_AGE[2]');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), async () => {
            await page.type('c');
            await page.press('NumpadDivide');
            await operator.evaluate(`${ROOT}.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
                key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, composed: true, cancelable: true
            }))`);
            await page.type('d');
        });
        await operator.at('P_NAME[2]');
        assert.equal(( await operator.field() ).shown, 'c/@d', 'a slash and an @ that were typed ahead');
        await page.press('Enter');
        await operator.fillAll([['P_AGE[2]', '6'], ['P_LINE[3]', ''], ['P_NAME[3]', '']]);

        // --- the last field of a case, and what is typed for the next one before it has begun. (The name has ten letters when the x is put
        // before it: there is no place for the y, and the last letter stays.)
        await operator.at('PL_NAME[1]');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.type('002abcdefghi');
            await page.press('Home');
            await typeFast(operator, 'xy⏎');
        });
        await operator.at('AGE');
        await assertBoxes(operator, { PROV: '03', HOUSE: '002', HEAD: 'XABCDEFGHI' }, 'the beginning of the next case');

        const { cases, head_rec: heads, person_rec: persons } = await operator.stored('Props');

        assert.deepEqual([cases.map(({ key }) => key), heads.map(row => [row.head, row.age]), persons.slice(0, 2).map(person => [person.p_name, person.p_age])],
                         [['03001'], [['ANA', 34]], [['bob', 5], ['c/@d', 6]]], 'the case in the data file');

        // --- words that an input method puts together, letter by letter, when the engine is done after them, and when it is done before
        for( const [words, commit, name] of [[[['a', 'an', 'ana'], ['b', 'be', 'bel']], true, 'ANABEL'], [[['b', 'be']], false, 'BE']] ) {
            await page.clickElement(operator.box('HOUSE'));
            await operator.at('HOUSE');
            await whileEngineWorks(operator, () => page.press('Enter'), async () => {
                for( const letters of words )
                    await page.compose(letters, { commit });
            });
            await operator.at('HEAD');
            await assertBoxes(operator, { HEAD: name }, `${words.length} words that were put together${commit ? '' : ' in part'} before the engine was done`);
        }

        operator.assertNothingElse();
    },

    async early() {
        const operator = await begin('early', 'Kinds');
        const { page } = operator;

        // --- the keyboard is in the window of a date, or in a slider, when the operator goes on from there. (A digit is not taken
        // when there is no place left for it, as when it is typed later: a temperature has three of them before the mark.)
        await operator.fill('KIND_ID', '1');
        await operator.at('D_NUM');
        await typeDate(operator, { month: '06', day: '10', year: '2020' });
        await whileEngineWorks(operator, () => page.press('Enter'), () => page.type('10062020'));
        await operator.at('D_SHORT');
        await assertBoxes(operator, { D_NUM: '20200610', D_ALPHA: '10062020' }, 'a date after the window of a date');
        await fillKinds(operator, 'D_SHORT', 'S_AGE');

        await page.clickElement(`${ROOT}.querySelector('.cs-responses input[type=range]')`);
        await whileEngineWorks(operator, () => page.press('Enter'), () => page.type('0125.5'));
        await operator.at('C_GOODS');
        await assertBoxes(operator, { S_TEMP: '12.5' }, 'a number after a slider');
        await fillKinds(operator, 'C_GOODS', 'L_COMBO');

        // --- the arrows, which move the caret, or go on and back like Enter and Shift+Tab
        await goBack(operator, 'L_DROP');
        await whileEngineWorks(operator, () => page.type('1'), async () => {
            await page.type('2');
            await page.press('ArrowLeft');
            await page.type('1');
            await page.press('ArrowDown');

            for( const [character, key] of [['b', 'Home'], ['a', 'End'], ['d', 'ArrowLeft'], ['c', 'ArrowRight'], ['e', 'ArrowDown']] ) {
                await page.type(character);
                await page.press(key);
            }
        });
        await operator.at('T_MEMO');
        await assertBoxes(operator, { L_COMBO: '12', T_UPPER: 'ABCDE' },
                          'a number and a text that were not typed from left to right, each left with the arrow down');

        await goBack(operator, 'T_UPPER');
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), async () => {
            await page.press('ArrowUp');
            await page.type('2');
        });
        await operator.at('L_COMBO');
        await assertBoxes(operator, { L_DROP: '2' }, 'an answer after the arrow up');
        await page.press('Enter');
        await operator.at('T_UPPER');

        // --- the Escape key, with which the operator begins anew, and the Delete key
        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), async () => {
            await page.type('3');
            await page.press('Escape');
            await page.type('2');
        });
        await operator.at('L_COMBO');
        await assertBoxes(operator, { L_COMBO: '2' }, 'a number that was typed again after the Escape key');
        await fillKinds(operator, 'L_COMBO', 'T_MEMO');

        await whileEngineWorks(operator, () => page.press('Tab', SHIFT), async () => {
            await page.press('Delete');
            await page.press('Enter');
        });
        await operator.at('T_MEMO');
        await assertBoxes(operator, { T_UPPER: '' }, 'a text after the Delete key');

        // --- text without keys, of which a letter is taken back, and a second line whose beginning is typed last
        await goBack(operator, 'T_UPPER');
        await page.type('x');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            await page.send('Input.insertText', { text: 'abx' });
            await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Unidentified', windowsVirtualKeyCode: 229, commands: ['deleteBackward'] });
            await page.press('Enter', CTRL);
            await page.type('d');
            await page.press('Home');
            await page.type('c');
        });
        await operator.at('T_MEMO');
        await assertBoxes(operator, { T_MEMO: 'ab\ncd' }, 'a text without keys, and a second line');

        // --- a number that is pasted
        await page.clickElement(operator.box('S_AGE'));
        await operator.at('S_AGE');
        await whileEngineWorks(operator, () => page.press('Enter'), () => drop(operator, '31.5'));
        await operator.at('S_TEMP');
        await assertBoxes(operator, { S_TEMP: '31.5' }, 'a number that was pasted');

        // --- a text that is pasted, and is longer than the field: as much of it as there is room for, and no half of its last sign
        await page.clickElement(operator.box('L_COMBO'));
        await operator.at('L_COMBO');
        await whileEngineWorks(operator, () => page.press('Enter'), () => drop(operator, 'abcdefghi😀'));
        await operator.at('T_UPPER');
        await assertBoxes(operator, { T_UPPER: 'ABCDEFGHI' }, 'a text that was pasted');

        // --- of the Enter key, when it is held down, only one waits: the others would pass over fields after the operator has let go of it
        await page.clickElement(operator.box('D_NUM'));
        await operator.at('D_NUM');
        await whileEngineWorks(operator, () => page.press('Enter'), async () => {
            for( let count = 0; count < 3; ++count )
                await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat: true });
        });
        await assertStaysAt(operator, 'D_SHORT[1]', 'where the Enter key ends that was held down in D_NUM');

        // --- the slash of the number pad is a command in an application that the operator controls: it ends the line of a roster
        await discard(operator);
        await change(operator, 'Order');
        await operator.fillAll([['PROV', '3'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '34']]);
        await operator.at('P_LINE[1]');
        await whileEngineWorks(operator, () => page.press('Enter'), () => page.press('NumpadDivide'));
        await operator.at('P_LINE[2]');

        operator.assertNothingElse();
    },

    async escape() {
        const operator = await begin('escape', 'Props');
        const { page } = operator;
        const openMenus = () => operator.evaluate(`${ROOT}.querySelectorAll('.mfc-menubar .menu-item.open').length`);
        const clickMenu = () => page.clickElement(`[...${ROOT}.querySelectorAll('.menu-label')].find(label => label.textContent === 'View')`);

        await operator.fillAll([['PROV', '3'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '34']]);
        await operator.at('P_LINE[1]');
        await goBack(operator, 'AGE');

        // --- a menu that is open, then what was typed, then the case, about which the operator is asked
        await page.type('5');
        await clickMenu();
        assert.equal(await openMenus(), 1);
        await page.press('Escape');
        await assertStaysAt(operator, 'AGE[1]', 'the first Escape');
        assert.deepEqual([await openMenus(), ( await operator.field() ).shown], [0, '5'], 'the first Escape closes the menu, and leaves what was typed');
        await page.press('Escape');
        await assertStaysAt(operator, 'AGE[1]', 'the second Escape');
        assert.deepEqual([( await operator.field() ).shown, await selected(operator)], ['34', '34'], 'the second Escape gives back what the field had');
        await page.press('Escape');
        assert.match(await operator.dialog('the question about the case'), /Stop Adding\? Partial Save Discard Changes Cancel/);

        // --- in the window Escape is for the window: the case is still there
        await page.press('Escape');
        await operator.at('AGE');
        assert.equal(( await operator.boxes() ).HEAD, 'ANA', 'the case goes on');

        // --- a click on what takes no keys leaves them to the field, with what was typed in it
        await goBack(operator, 'HEAD');
        await page.type('a');

        const middleOf = selector => page.locate(`${ROOT}.querySelector('${selector}')`);
        const near = (selector, side) => operator.evaluate(`${ROOT}.querySelector('${selector}').getBoundingClientRect().${side} - 12`);
        const rightEndOf = async selector => ({ ...( await middleOf(selector) ), x: await near(selector, 'right') });
        const lowerEndOf = async selector => ({ ...( await middleOf(selector) ), y: await near(selector, 'bottom') });

        for( const [what, place] of [
            ['the empty end of the menu bar', await rightEndOf('.mfc-menubar')],
            ['the empty end of the toolbar', await rightEndOf('.mfc-toolbar')],
            ['a button of the toolbar that is not available', await middleOf('.toolbar-btn[data-action="addCase"] .toolbar-icon')],
            ['the heading of the tree', await middleOf('.panel-header')],
            ['the empty end of the tree', await lowerEndOf('.cs-tree')],
            ['the empty end of the form', await lowerEndOf('.cs-form')],
            ['a heading of the roster', await middleOf('.cs-roster th')],
            ['the question', await middleOf('.cs-capi iframe')],
            ['the line at the bottom', await rightEndOf('.mfc-statusbar')]
        ] ) {
            await page.click(place.x, place.y);
            await operator.at('HEAD').catch(error => { throw new Error(`After a click on ${what}: ${error.message}`); });
            await page.type('b');
            assert.equal(( await operator.field() ).shown, 'AB', `what the field has when "b" is typed after a click on ${what}`);
            await page.press('Backspace');
        }

        // (nor do the other buttons of the mouse go to another field)
        const other = await page.locate(operator.box('AGE'));

        for( const button of ['right', 'middle'] ) {
            for( const type of ['mousePressed', 'mouseReleased'] )
                await page.send('Input.dispatchMouseEvent', { type, ...other, button, clickCount: 1 });

            await assertStaysAt(operator, 'HEAD[1]', `a click with the ${button} button on another box`);
        }

        // (a menu that is opened and closed again with the mouse, and one that a click beside it closes)
        await clickMenu();
        await clickMenu();
        assert.equal(await openMenus(), 0, 'the second click closes the menu');
        await page.type('b');
        await clickMenu();

        const { x, y } = await lowerEndOf('.cs-form');

        await page.click(x, y);
        assert.equal(await openMenus(), 0, 'a click beside the menu closes it');
        await page.type('c');
        assert.equal(( await operator.field() ).shown, 'ABC', 'what the field has after the menus');
        await page.press('Enter');

        // --- without a case the keyboard is in the list of the cases. (A case that nothing was entered in is left without a question.)
        await operator.fillAll([['AGE', ''], ['P_LINE[1]', ''], ['P_NAME[1]', ''], ['PL_NAME[1]', '']]);
        await operator.at('HOUSE');
        await page.press('Escape');
        await operator.settle(state => state.phase === 'listing' && state.dialogs === 0, 'the list of cases');

        // (the form is there, but nothing can be typed in it)
        await page.clickElement(operator.box('HOUSE'));
        await page.type('7');
        assert.deepEqual(Object.entries(await operator.boxes()).filter(([, text]) => text !== ''), [], 'the boxes of the form are empty when there is no case');
        assert.deepEqual(( await colorsOf(operator, ['HOUSE', 'HEAD', 'AGE']) ).filter(color => color !== WHITE), [], 'and white');
        await page.press('ArrowDown');
        await page.press('Enter');
        await operator.at('HOUSE');
        assert.deepEqual(await operator.boxes().then(boxes => [boxes.HOUSE, boxes.HEAD, boxes.AGE]), ['001', 'ABC', '34'], 'the case that the keyboard opened');

        operator.assertNothingElse();
    },

    async composing() {
        const operator = await begin('composing', 'Rows');
        const { page } = operator;
        const shown = async () => ( await operator.field() ).shown;

        /** A key that the input method takes: the page is told about it, and the browser does nothing else with it. */
        const pressInMethod = key =>
            page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });

        await operator.fill('ROW_ID', '1');
        await operator.at('P_NAME[1]');

        // (a text has the direction of its letters, also in a font that is not made for Arabic)
        await page.send('Input.insertText', { text: 'سعد' });
        assert.equal(await operator.evaluate(`getComputedStyle(${ROOT}.activeElement).direction`), 'rtl', 'a name in Arabic letters is written from the right');
        await empty(operator);

        // --- Enter takes what the method proposes, and Escape gives it up: neither is for the field
        await page.compose(['n', 'に'], { commit: false });

        for( const key of ['Enter', 'Escape', 'ArrowDown', 'ArrowUp'] )
            await pressInMethod(key);

        await assertStaysAt(operator, 'P_NAME[1]', 'the keys of the input method');
        assert.equal(await shown(), 'に', 'the text is still being put together');
        await page.compose(['に']);
        await page.compose(['nihon', 'にほん', '日本']);
        assert.equal(await shown(), 'に日本', 'both texts');
        await assertStaysAt(operator, 'P_NAME[1]', 'the field has room for more');
        await page.press('Enter');
        await fillInSight(operator, [['P_SEX[1]', '1']]);

        // --- a number, as the keyboard of a phone can bring it
        await operator.at('P_AGE[1]');
        await page.compose(['3', '34']);
        assert.equal(await shown(), '34', 'the number');
        await page.press('Enter');
        await operator.fillAll([['P_WORK[1]', '5'], ['P_NAME[2]', '']]);

        // --- a text that fills the field ends it, when it is put together and not while it still can change
        await operator.at('C_NAME[1]');
        await page.type('abcdefg');
        await page.compose(['h', 'は'], { commit: false });
        await assertStaysAt(operator, 'C_NAME[1]', 'a text that is not finished does not end the field');
        await page.compose(['は']);
        await operator.at('C_AREA[1]');
        assert.equal(( await operator.boxes() )['C_NAME[1]'], 'abcdefgは', 'the text that filled the field');

        // --- a text that is left unfinished with a click on another box stays in the field
        await operator.fill('C_AREA[1]', '7');
        await operator.at('C_NAME[2]');
        await page.compose(['m', '麦'], { commit: false });
        await page.clickElement(operator.box('C_AREA[1]'));
        await operator.at('C_AREA[1]');
        assert.equal(( await operator.boxes() )['C_NAME[2]'], '麦', 'the text that was left unfinished');
        await operator.fillAll([['C_AREA[1]', ''], ['C_NAME[2]', ''], ['C_AREA[2]', '8'], ['C_NAME[3]', '']]);
        await operator.at('ROW_ID');

        const { people_rec: people, crops_rec: crops } = await operator.stored('Rows');

        assert.deepEqual([people[0].p_name, people[0].p_age], ['に日本', 34], 'the person in the data file');
        assert.deepEqual(crops.slice(0, 2).map(crop => [crop.c_name, crop.c_area]), [['abcdefgは', 7], ['麦', 8]], 'the crops in the data file');

        operator.assertNothingElse();
    },

    async leaving() {
        const operator = await begin('leaving', 'Props');
        const { page } = operator;
        const lineOfTree = label => `[...${ROOT}.querySelectorAll('.cs-tree .node.field')].find(line => line.querySelector('.label').textContent === '${label}')`;
        const stop = () => page.clickElement(`${ROOT}.querySelector('.toolbar-btn[data-action="stop"]')`);

        // (the browser itself finds out what the keys mean)
        const takeBack = () => page.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: CTRL
        });

        await operator.fillAll([['PROV', '3'], ['HOUSE', '1'], ['HEAD', 'ana'], ['AGE', '34'], ['P_LINE[1]', '']]);

        // --- Ctrl+Z takes back what was typed in the field, one letter or all of them at a time, as the browser likes. When nothing
        // is left of it, the keys do nothing more
        await operator.at('P_NAME[1]');
        await page.type('bob');

        for( let count = 0; count < 5; ++count )
            await takeBack();

        assert.equal(( await operator.field() ).shown, '', 'the name that was taken back');
        await page.type('cid');
        assert.equal(( await operator.field() ).shown, 'cid', 'the name that was typed instead');
        await page.press('Enter');

        // (the browser has one list of changes for the whole page: where nothing was typed yet, it would take back the name)
        await operator.at('P_AGE[1]');
        await takeBack();
        await page.type('5');
        await assertBoxes(operator, { 'P_NAME[1]': 'cid', 'P_AGE[1]': '5' }, 'the name, and the age that was typed after Ctrl+Z');
        await page.press('Enter');
        await operator.fill('P_LINE[2]', '');
        await operator.at('P_NAME[2]');

        // --- every way out of a field takes what was typed there
        await page.clickElement(operator.box('AGE'));
        await operator.at('AGE');

        for( const [age, leave, how, place] of [
            ['21', () => page.press('ArrowUp'), 'with the arrow up', 'HEAD'],
            ['22', () => page.press('Tab', SHIFT), 'with Shift+Tab', 'HEAD'],
            ['23', () => page.clickElement(operator.box('HOUSE')), 'with a click on another box', 'HOUSE'],
            ['24', () => page.clickElement(lineOfTree('House')), 'with a click in the tree of the case', 'HOUSE'],
            ['25', () => operator.menu('Navigation', 'previousField'), 'with the command for the field before', 'HEAD'],
            ['26', () => operator.menu('Navigation', 'nextField'), 'with the command for the next field', 'P_LINE[1]'],
            ['27', () => page.press('ArrowDown'), 'with the arrow down', 'P_LINE[1]'],
            ['28', () => page.press('Tab'), 'with the Tab key', 'P_LINE[1]']
        ] ) {
            await page.type(age);
            await leave();
            await operator.at(place).catch(error => { throw new Error(`The field was left ${how}: ${error.message}`); });
            assert.equal(( await operator.boxes() ).AGE, age, `the age, after the field was left ${how}`);
            await page.clickElement(operator.box('AGE'));
            await operator.at('AGE');
            assert.equal(await selected(operator), age, `the age, when the operator comes back after leaving ${how}`);
        }

        // --- the operator does not leave it to look at something else
        await page.type('2');

        for( let index = 0; index < 2; ++index )
            await operator.menu('View', 'toggleCaseTree');

        await operator.at('AGE');
        await page.type('9');
        assert.equal(( await operator.field() ).shown, '29', 'the age, of which a part was typed before the operator used the menus');

        // --- a click into the current field is for changing what is there, not for typing all of it again; also when a window
        // had the keyboard meanwhile
        await goBack(operator, 'HEAD');
        await page.clickElement(operator.box('HEAD'));
        await operator.menu('Help', 'about');
        assert.match(await operator.dialog('the window about CSEntry Web'), /^About CSEntry Web/);
        await page.press('Escape');
        await operator.at('HEAD');
        await page.type('b');
        await page.press('Home');
        await page.type('jo');
        await page.press('Enter');
        await operator.at('AGE');
        assert.equal(( await operator.boxes() ).HEAD, 'JOANAB', 'the name with two letters before it and one after it');

        // --- the F10 key goes to the end of the case, where there is nothing to enter any more
        await page.type('29');
        await page.press('F10');
        await operator.settle(state => state.phase === 'listing' && state.dialogs === 0, 'the list of cases after the end of the case');

        // --- the operator wants to stop a case, and thinks better of it; or saves it partially, which takes the text too
        await operator.menu('Mode', 'addCase');
        await operator.fill('HOUSE', '2');
        await operator.at('HEAD');
        await page.type('eva');
        await stop();
        await operator.dialog('the question about the case');
        await page.press('Escape');
        await operator.at('HEAD');
        assert.equal(( await operator.field() ).shown, 'EVA', 'the name that was typed before "Stop", when the case goes on');
        await empty(operator);
        await page.type('lea');
        await stop();
        await operator.choose('Partial Save');
        await operator.choose('OK');
        await operator.settle(state => state.phase === 'listing' && state.dialogs === 0, 'the list of cases after the case was saved partially');

        const { head_rec: heads, person_rec: persons } = await operator.stored('Props');

        assert.deepEqual(heads.map(({ head, age, twice }) => [head, age, twice]), [['JOANAB', 29, 58], ['LEA', null, null]], 'the heads in the data file');
        assert.deepEqual([persons[0].p_name, persons[0].p_age], ['cid', 5], 'the person in the data file');

        // --- a button that logic put above the form
        await operator.leave();
        await operator.install('Capture');
        await page.clickElement(operator.card('Capture', 'Open'));
        await operator.window('the question who the operator is', /Operator ID/);
        await page.waitFor(`${DIALOG_FRAME}?.contentDocument.activeElement?.id === 'userInput'`, { what: 'the keyboard to be in the field of the window' });
        await page.type('TESTER');
        await page.clickElement(`${DIALOG_FRAME}.contentDocument.querySelector('#okButton')`, { frame: DIALOG_FRAME });
        await operator.fill('VISIT_ID', '7');
        await operator.choose('Cancel');
        await operator.at('PHOTO_RESULT');
        await page.type('a picture');
        await page.clickElement(`[...${ROOT}.querySelectorAll('.cs-userbar button')].find(button => button.textContent === 'Hello')`);
        await question(operator, /The userbar works/);
        await page.press('Enter');
        await operator.at('PHOTO_RESULT');
        assert.equal(( await operator.field() ).shown, 'a picture', 'what was typed before the button was pressed');

        operator.assertNothingElse();
    },

    async pasting() {
        const operator = await begin('pasting', 'Kinds');
        const { page } = operator;

        // (a box shakes its head, so to speak, about what it does not take: each time a red frame comes and goes)
        await operator.evaluate(`void ( window.refused = 0, ${ROOT}.addEventListener('animationstart', ({ target }) => window.refused += target === ${CURRENT}) )`);

        let refused = 0;

        const isRefused = what => page.waitFor(`window.refused === ${++refused}`, { what: `the box to show that ${what} was refused` });

        /** Lets texts fall into the current field, each one into an empty box, and sees what the box has then. */
        const assertTakes = async (place, texts) => {
            for( const [text, shown] of texts ) {
                await empty(operator);
                await drop(operator, text);
                await assertStaysAt(operator, place, `"${text}" waits for the Enter key`);
                assert.equal(( await operator.field() ).shown, shown, `what the box has of "${text}"`);

                if( shown === '' )
                    await isRefused(`"${text}"`);
            }
        };

        // --- a whole number: what has other signs in it, or a digit too many, would be another number without them. (Whoever
        // selects a number in another program often has the blank beside it, or the end of the line.)
        await operator.fill('KIND_ID', '1');
        await operator.at('D_NUM');
        await assertTakes('D_NUM[1]', [
            ['2020-06-10', ''], ['12.7', ''], ['1 234', ''], ['12a', ''], ['202006101', ''],
            [' 20200610', '20200610'], ['20200610 ', '20200610'], ['\t20200610\n', '20200610']
        ]);

        // (only the current field takes a text: in another one it would be seen, and not be stored)
        await drop(operator, '7', 'KIND_ID');
        await assertStaysAt(operator, 'D_NUM[1]', 'a text that falls on another field');
        assert.equal(( await operator.boxes() ).KIND_ID, '01', 'the field that is not the current one has what was entered');
        await page.press('Enter');

        // --- one with decimals: the mark of the application takes the place of the other one, and there is only one. It has three
        // digits before it and one after it, also when it is typed
        await fillKinds(operator, 'D_ALPHA', 'S_TEMP');
        await page.type('1234');
        await isRefused('the fourth digit before the mark');
        assert.equal(( await operator.field() ).shown, '123', 'a number that is typed without its mark');
        await assertTakes('S_TEMP[1]', [['1.234,5', ''], ['1,234.5', ''], ['12.75', ''], ['--5', ''], ['5-', ''], ['20,5', '20.5'], ['-9.7', '-9.7']]);
        await page.press('Enter');

        // --- a text falls where the caret is, and what is there stays
        await fillKinds(operator, 'C_GOODS', 'RESULT');
        await page.type('ab');
        await drop(operator, 'c-1');
        assert.equal(( await operator.field() ).shown, 'abc-1', 'the text with what was added to it');
        await page.press('Enter');
        await operator.at('KIND_ID');

        const [stored] = ( await operator.stored('Kinds') ).kinds_rec;

        assert.deepEqual([stored.d_num, stored.s_temp, stored.result], [20200610, -9.7, 'abc-1'], 'what is in the data file');

        operator.assertNothingElse();
    }
};

await suite.run(parts);
