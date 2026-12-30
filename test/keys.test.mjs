// What logic can have besides the values of the fields, as in CSEntry on Windows: every key and every character that the
// operator types, before the field gets it (its functions OnKey and OnChar), and a bar above the form with texts,
// buttons and fields of its own (its function userbar).
//
// The application is test/fixtures/Keys: its logic says what each of its keys, characters and buttons does. How the page
// gets from a key of the browser to the number that logic knows is looked at in test/logic-keys.test.mjs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MENUS, USERBAR_COMMANDS } from '../web/components/csentry-mfc-view/app/menus.js';
import { Operator } from './helpers/entry.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/** Enters a case up to its last field. */
const enterTheCase = operator => operator.fill({
    KY_ID: 1, FIRST: 'ANNA', SECOND: 'B', AMOUNT: 5, CHOICE: 1, 'K_NAME[1]': 'EVA', 'K_AGE[1]': 3, 'K_NAME[2]': 'ADAM', 'K_AGE[2]': 4
});


describe('The functions OnKey and OnChar of logic', needsTheEngine, () => {
    // the numbers that keys have on Windows, with 1000 more for Shift and 2000 more for Ctrl
    const ENTER = 13, A = 65, J = 74, M = 77, F8 = 119, F9 = 120, F10 = 121, SHIFT_A = 1065, CTRL_E = 2069, CTRL_K = 2075, CTRL_U = 2085;

    /** What logic makes of some keys (or characters), one after the other. */
    async function answersTo(operator, command, numbers) {
        const answers = [];

        for( const number of numbers )
            answers.push(await operator.session.command(command, number));

        return answers;
    }

    /** What the page does with it as long as logic only wants another key, or none (0). */
    const instead = numbers => numbers.map(value => ({ value, hasRequest: false }));
    const codes = characters => [...characters].map(character => character.codePointAt(0));

    it('are there for the page to ask only in an application that has them', async t => {
        const has = async name => {
            const { hasOnKey, hasOnChar } = ( await Operator.open(t, name, { starts: false }) ).engine.getApplicationInfo();

            return { hasOnKey, hasOnChar };
        };

        assert.deepEqual(await has('Keys'), { hasOnKey: true, hasOnChar: true });
        assert.deepEqual(await has('Keep'), { hasOnKey: false, hasOnChar: false });
    });

    it('leave a key or a character as it is, make another one of it, or take it away', async t => {
        const operator = await Operator.open(t, 'Keys');

        assert.deepEqual(await answersTo(operator, 'runOnKey', [A, SHIFT_A, F9, F10]), instead([A, SHIFT_A, ENTER, 0]));
        assert.deepEqual(await answersTo(operator, 'runOnChar', codes('ae*😀')), instead([...codes('aé'), 0, ...codes('😀')]));
        assert.deepEqual([operator.at, operator.values().KY_ID], ['KY_ID[1]', ''], 'what becomes of a key is for the page to do');
    });

    it('see each of them once', async t => {
        const operator = await Operator.open(t, 'Keys');

        await answersTo(operator, 'runOnKey', [A, A, F10]);
        await answersTo(operator, 'runOnChar', codes('a*'));

        // (the first item of the userbar has the last key and their number, and the third one says how many characters there were)
        assert.equal(operator.engine.getUserbar().items[0].text, `Key ${F10} (3)`);
        await operator.run('runUserbarFunction', 2);
        assert.deepEqual(operator.questions(), ['The first field has , and 2 characters were typed']);
    });

    it('know the field where the case is: letters are digits where a number is asked for', async t => {
        const operator = await Operator.open(t, 'Keys');

        await operator.fill({ KY_ID: 1 });
        assert.deepEqual(await answersTo(operator, 'runOnKey', [J, M]), instead([J, M]));

        await operator.fill({ FIRST: 'ANNA', SECOND: 'B' });
        assert.equal(operator.at, 'AMOUNT[1]');
        assert.deepEqual(await answersTo(operator, 'runOnKey', [J, M]), instead([...codes('1'), M]));
    });

    it('can say something to the operator: the key waits until that has been read', async t => {
        const operator = await Operator.open(t, 'Keys');

        assert.deepEqual(await answersTo(operator, 'runOnKey', [F8]), instead([0]));
        assert.deepEqual(operator.questions(), ['You pressed F8']);
    });

    it('can move the case: the page is told that there is something to carry out, and the field that comes then does not get the key', async t => {
        const operator = await Operator.open(t, 'Keys');

        assert.equal(await enterTheCase(operator), 'K_NAME[3]');

        for( const [command, number, place] of [['runOnKey', CTRL_E, 'LAST[1]'], ['runOnKey', CTRL_U, 'K_NAME[2]'], ['runOnChar', ...codes('#'), 'FIRST[1]']] ) {
            assert.deepEqual(await answersTo(operator, command, [number]), [{ value: 0, hasRequest: true }]);
            assert.equal(await operator.run('processPossibleRequests'), place);

            // (otherwise the page would take every key away from the field)
            assert.deepEqual(await answersTo(operator, command, [A]), instead([A]), 'the next key is for the field');
        }
    });

    it('can end the entry of the case', async t => {
        const operator = await Operator.open(t, 'Keys');

        await operator.fill({ KY_ID: 1 });
        assert.deepEqual(await answersTo(operator, 'runOnKey', [CTRL_K]), [{ value: 0, hasRequest: true }]);
        assert.equal(await operator.run('processPossibleRequests'), null);
        assert.equal(operator.engine.getState().started, false);
    });

    it('are not asked while no case is open', async t => {
        const operator = await Operator.open(t, 'Keys', { starts: false });

        for( const command of ['runOnKey', 'runOnChar'] )
            await assert.rejects(operator.session.command(command, A), { message: 'No case is open.' });
    });
});


describe('The userbar of logic', needsTheEngine, () => {
    // the places of its items
    const KEYS = 0, NEXT = 1, WHAT = 2, FIELD = 3, GAP = 4, DELETE = 5, ONCE = 6;

    /** Uses an item of the userbar, and gives the messages that logic shows then. */
    async function use(operator, index) {
        operator.asked();
        await operator.run('runUserbarFunction', index);

        return operator.questions();
    }

    it('has what logic put into it: texts, buttons, fields and distances, in this order, and their colors', async t => {
        const operator = await Operator.open(t, 'Keys');
        const userbar = operator.engine.getUserbar();

        // (a button without a function of logic says for which command of CSEntry it is; for a command that there is not,
        // "NextScreen", there is no button either)
        assert.deepEqual(userbar, {
            shown: true,
            color: '#fff0c8',
            items: [
                { index: KEYS, id: 60000, type: 'text', text: 'No key yet', hasAction: false, color: '#a00000' },
                { index: NEXT, id: 60001, type: 'button', text: 'Next question', hasAction: true, command: 'NextField' },
                { index: WHAT, id: 60002, type: 'button', text: 'First?', hasAction: true },
                { index: FIELD, id: 60003, type: 'field', text: 'write here     ', hasAction: true, length: 15 },
                { index: GAP, id: 60004, type: 'spacing', text: '', hasAction: false, spacing: 40 },
                { index: DELETE, id: 60005, type: 'button', text: 'Delete line', hasAction: true, command: 'DeleteGroupOcc' },
                { index: ONCE, id: 60006, type: 'button', text: 'Only once', hasAction: true }
            ]
        });

        assert.deepEqual(operator.ui.noticesOfType('userbar').at(-1), userbar, 'the page was told when it was complete');
    });

    it('gives logic what the operator has typed in a field of it', async t => {
        const operator = await Operator.open(t, 'Keys');

        operator.ui.notices.length = 0;
        operator.engine.setUserbarFieldText(FIELD, 'Müller 😀');

        assert.deepEqual(operator.ui.noticesOfType('userbar'), [], 'the page has the text already: nothing is to be drawn anew while somebody types');
        assert.deepEqual(await use(operator, FIELD), ['The bar has Müller 😀 in the field 60003']);
    });

    it('runs the function of a button with what logic gave it; a command is for the page to run', async t => {
        const operator = await Operator.open(t, 'Keys');

        await operator.fill({ KY_ID: 1, FIRST: 'ANNA' });
        assert.deepEqual(await use(operator, WHAT), ['The first field has ANNA, and 0 characters were typed']);

        for( const index of [NEXT, DELETE] )
            assert.deepEqual(await use(operator, index), []);

        assert.equal(operator.at, 'SECOND[1]');
    });

    it('has a button for each of these commands of the menus, by the name that logic has for it', () => {
        const texts = new Map(MENUS.flatMap(([, items]) => items).filter(item => item !== null));

        assert.deepEqual(Object.fromEntries(Object.entries(USERBAR_COMMANDS).map(([name, command]) => [name, texts.get(command)])), {
            NextField: 'Next Field', PreviousField: 'Previous Field', AdvanceToEnd: 'Advance to End', EditNote: 'Field Note…',
            ChangeLanguage: 'Change Language…', PartialSave: 'Save Partial Case', FieldHelp: 'Help for the Field',
            InsertGroupOcc: 'Insert Group Occurrence', InsertGroupOccAfter: 'Insert Group Occurrence After',
            DeleteGroupOcc: 'Delete Group Occurrence', SortGroupOcc: 'Sort Group Occurrences',
            EndGroupOcc: 'End Group Occurrence', EndGroup: 'End Group', EndLevelOcc: 'End Level Occurrence', EndLevel: 'End Level',
            FullScreen: 'Full Screen', ToggleResponses: 'Show Responses', ToggleAllResponses: 'Show Responses'
        });
    });

    it('is changed by its own buttons: one takes itself away, others get another text, another function, another distance', async t => {
        const operator = await Operator.open(t, 'Keys');
        const before = operator.engine.getUserbar().items;

        await use(operator, ONCE);

        const changed = { [NEXT]: { text: 'Go on' }, [WHAT]: { text: 'And now?' }, [FIELD]: { text: 'changed' }, [GAP]: { spacing: 80 } };

        assert.deepEqual(operator.engine.getUserbar().items, before.slice(0, ONCE).map(item => ({ ...item, ...changed[item.index] })));
        assert.deepEqual(operator.ui.noticesOfType('userbar').at(-1), operator.engine.getUserbar(), 'the page was told');
        assert.deepEqual(await use(operator, WHAT), ['Now the first field has , and 0 characters were typed']);
    });

    it('does nothing for an item that has nothing to do, or that is not there', async t => {
        const operator = await Operator.open(t, 'Keys');
        const before = operator.engine.getUserbar();

        for( const index of [KEYS, GAP, ONCE + 1, -1] ) {
            assert.deepEqual(await use(operator, index), []);
            operator.engine.setUserbarFieldText(index, 'this is no field');
        }

        assert.deepEqual(operator.engine.getUserbar(), before);
        assert.equal(operator.at, 'KY_ID[1]');
    });

    it('is taken away by logic, and brought back', async t => {
        const operator = await Operator.open(t, 'Keys');
        const { items } = operator.engine.getUserbar();
        const seen = [];

        await operator.fill({ KY_ID: 1, FIRST: 'ANNA' });

        for( const word of ['hide', 'show'] ) {
            await operator.goTo('SECOND');
            await operator.fill({ SECOND: word });
            seen.push(operator.ui.noticesOfType('userbar').at(-1));
        }

        assert.deepEqual(seen.map(({ shown }) => shown), [false, true]);
        assert.deepEqual(seen[1].items, items);
    });

    it('is not shown while no case is open, and comes back with the next one', async t => {
        const operator = await Operator.open(t, 'Keys');
        const isShown = () => operator.ui.noticesOfType('userbar').at(-1).shown;

        await operator.session.command('onStop');
        assert.equal(isShown(), false);

        assert.equal(await operator.session.command('start'), true);
        assert.equal(isShown(), true);
    });
});
