// Which answers the page gets to offer for a field, and what becomes of a note that the operator deletes in the
// list of the notes. (What the page makes of it is for test/browser/fields.mjs and commands.mjs.)
//
//   Choices   refusals are not offered at once, and logic changes the answers of INCOME in the case number 2
//   Moves     the answers of P_LAST have colors

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { Operator } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/** The answers that the page is given for the field that is asked for, as text: "1 Yes". */
const offered = ({ field }) => ( field.responses ?? [] ).map(({ code, label }) => `${code} ${label}`.trim());


describe('The answers of a field', needsTheEngine, () => {
    it('are those of the value set that logic has chosen, also beside a box to type in', async t => {
        const operator = await Operator.open(t, 'Choices', { answers: { selectDialog: () => [0, 2] } });

        assert.equal(await operator.fill({ CH_ID: 2 }), 'INCOME[1]');
        assert.equal(operator.field.captureTypeName, 'TextBox');
        assert.deepEqual(offered(operator), ['1 Little', '2 Much']);

        // in the next case the others are back
        await operator.fill({ INCOME: 2, CONTENT: 1, CHOSEN: '2: Praia Assomada' });
        await operator.nextCase();
        assert.equal(await operator.fill({ CH_ID: 1 }), 'INCOME[1]');
        assert.deepEqual(offered(operator), ['0 - 1000 Up to 1000', '5000 More']);
        assert.deepEqual(operator.field.responses.map(({ isDiscrete }) => isDiscrete), [false, true], 'the first one is no answer to click on, but a range');
    });

    const withRefusals = ['0 - 1000 Up to 1000', '5000 More', '9999 Does not say'];

    it('are without the refusals until the operator asks for them', async t => {
        const operator = await Operator.open(t, 'Choices', { answers: { selectDialog: () => [] } });

        await operator.fill({ CH_ID: 1 });
        assert.deepEqual(offered(operator), withRefusals.slice(0, 2), 'beside a box');

        // ("Show Refusal Options")
        assert.equal(await operator.session.command('showRefusedValues'), true);
        assert.deepEqual(offered(operator), withRefusals);

        // the next field has its own ones to show
        assert.equal(await operator.fill({ INCOME: 12 }), 'CONTENT[1]');
        assert.deepEqual(offered(operator), ['1 Yes', '2 No'], 'radio buttons');
        assert.equal(await operator.session.command('showRefusedValues'), true);
        assert.deepEqual(offered(operator), ['1 Yes', '2 No', '9 Does not say']);

        // and the engine remembers for which ones the operator has asked
        assert.equal(await operator.goTo('INCOME'), 'INCOME[1]');
        assert.deepEqual(offered(operator), withRefusals);
    });

    it('show a refusal that the field has', async t => {
        const operator = await Operator.open(t, 'Choices', { answers: { selectDialog: () => [] } });

        await operator.fill({ CH_ID: 1 });
        assert.deepEqual(offered(operator), withRefusals.slice(0, 2));
        assert.equal(await operator.fill({ INCOME: 9999 }), 'CONTENT[1]');

        assert.equal(await operator.goTo('INCOME'), 'INCOME[1]');
        assert.deepEqual(offered(operator), withRefusals);

        assert.equal(await operator.fill({ INCOME: 12 }), 'CONTENT[1]');
        await operator.goTo('INCOME');
        assert.deepEqual(offered(operator), withRefusals.slice(0, 2));
    });

    it('have the colors of the value set', async t => {
        const operator = await Operator.open(t, 'Moves');

        assert.equal(await operator.fill({ MV_ID: 1, 'P_NAME[1]': '' }), 'P_LAST[1]');

        // (a number for all of the color, with its opacity in front, as Windows and Android have it)
        assert.deepEqual(operator.field.responses.map(({ label, textColor }) => [label, ( textColor >>> 0 ).toString(16)]),
                         [['Nobody', 'ff006400'], ['Somebody', 'ffc00000']]);
    });

    it('several cases of another data file: logic gets the ones that the operator has marked', async t => {
        for( const [marked, result] of [[[0, 2], '2: Praia Assomada'], [[1], '1: Mindelo'], [null, '0:']] ) {
            const operator = await Operator.open(t, 'Choices', { answers: { selectDialog: () => marked } });

            await operator.fill({ CH_ID: 1, INCOME: 10, CONTENT: 1 });

            const [{ type, payload }] = operator.asked();

            assert.equal(type, 'selectDialog');
            assert.equal(payload.multiple, true);
            assert.deepEqual(payload.rows.map(row => row.join(' ').trim()), ['01 Praia', '02 Mindelo', '03 Assomada']);
            assert.equal(operator.at, 'CHOSEN[1]');
            assert.equal(operator.values().CHOSEN, result);
            await operator.session.close();
        }
    });
});


describe('A note that is deleted in the list of the notes', needsTheEngine, () => {
    /** An operator who has a case with a note for the case and one for a field. */
    const withNotes = async (t, answer) => {
        const operator = await Operator.open(t, 'Keep', { htmlDialogs: true, database: memoryDatabase() });
        const browser = new PretendBrowser(operator.session);

        operator.ui.answers.htmlDialog = payload => browser.showDialog(payload, input => answer(payload.name, input));

        await operator.session.command('setFieldNote', 'About the number');
        await operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'one' });
        assert.deepEqual(( await operator.stored() ).notes.map(({ content }) => content), ['About the number']);

        return operator;
    };

    it('is gone from the data file too, when nothing else is changed', async t => {
        const asked = [];
        const operator = await withNotes(t, (name, input) => {
            asked.push(name);
            return { deleted: [input.noteGroups[0].notes[0].index] };
        });

        await operator.modify('001');
        assert.equal(operator.engine.getState().caseModified, false);

        await operator.run('reviewNotes');
        assert.deepEqual(asked, ['note-review']);
        assert.equal(operator.engine.getState().caseModified, true, 'the page asks whether to save the case when it is closed now');

        await operator.session.command('requestStop').catch(() => { });
        assert.equal(operator.at, 'KEEP_ID[1]');
        await operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'one' });
        assert.deepEqual(( await operator.stored() ).notes ?? [], []);
    });

    it('a list that was only looked at changes nothing', async t => {
        const operator = await withNotes(t, () => ({ }));

        await operator.modify('001');
        await operator.run('reviewNotes');
        assert.equal(operator.engine.getState().caseModified, false);
    });
});
