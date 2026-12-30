// Entering a case, at the engine itself: what it tells the page about each field (its properties, the number
// that belongs into it, its texts, where the plus key goes), the ways through a case, and what is in the
// data file in the end. What the page makes of it with the keyboard and the mouse is for
// test/browser/fields.mjs.
//
// The applications are those of test/fixtures that were made for it (the README there says what each has):
//
//   Props     the properties of fields: persistent, protected, hidden, mirror, "Use Enter Key"; logic that saves a case
//   Numbers   numbers that count by themselves, values out of range, the question at the end of a case
//   Order     an operator controlled application with a block, and texts of every kind; it saves a case every minute
//   Rows      rosters: inserting, deleting and sorting their occurrences
//   Lines     a roster with as many occurrences as a field says, the last of which logic fills in
//   Labels    a roster that repeats an item of a record, not the record
//   Comma     the rosters of Rows with a decimal comma, from the right to the left
//   Kinds     each kind of field: what the page can give the engine as its value
//
// The last part needs no application: it looks in the sources whether the page has a use for all that the engine tells it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { NO, nodesOf, Operator, YES } from './helpers/entry.mjs';
import { isEngineBuilt, repositoryDirectory } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };


describe('The properties of a field', needsTheEngine, () => {
    it('a number that counts by itself is proposed, and goes on from the one before', async t => {
        const operator = await Operator.open(t, 'Props');

        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA' });
        assert.equal('sequence' in operator.page, false, 'the age is a number too, but it does not count');

        await operator.fill({ AGE: 34 });
        assert.deepEqual(operator.page.sequence, { number: 1, isProposed: true }, 'the first line');

        await operator.fill({ 'P_LINE[1]': 1 });
        assert.equal('sequence' in operator.page, false);

        await operator.fill({ 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34 });
        assert.deepEqual(operator.page.sequence, { number: 2, isProposed: true }, 'the second line');

        // the operator has another number
        await operator.fill({ 'P_LINE[2]': 5, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30 });
        assert.deepEqual(operator.page.sequence, { number: 6, isProposed: true }, 'the line after number 5');

        // where a number has been entered there is nothing to propose, but the page still knows which one was next
        await operator.goTo('P_LINE', 2);
        assert.deepEqual(operator.page.sequence, { number: 2, isProposed: false });

        // the line cannot do without a number
        await operator.goTo('P_LINE', 3);
        await operator.run('setFieldValueAndAdvance', null);
        assert.deepEqual(operator.questions(), ['WARNING: Out of range! Please enter a valid value for P_LINE(3,1,1)']);
        assert.equal(operator.at, 'P_LINE[3]');

        await operator.fill({ 'P_LINE[3]': 6, 'P_NAME[3]': '', PL_NAME: '' });
        assert.deepEqual(( await operator.stored() ).person_rec.map(({ occ, p_line }) => [occ, p_line]), [[1, 1], [2, 5], [3, 6]]);

        // while a complete case is modified its numbers are those that it has
        await operator.modify('03001');
        await operator.goTo('P_LINE', 1);
        assert.deepEqual(operator.page.sequence, { number: 1, isProposed: false });
    });

    it('a number counts from form to form too, where the form repeats', async t => {
        const operator = await Operator.open(t, 'Numbers');

        await operator.fill({ HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, P_NAME: '' });
        assert.deepEqual([operator.at, operator.page.formName, operator.page.sequence], ['PL_LINE[1]', 'FORM001', { number: 1, isProposed: true }]);

        // (by these the page finds the form that it has to draw, and the values that it gets are those of that form)
        const { formFileName, formIndex } = operator.page;
        const form = operator.engine.getFormData().formFiles.find(({ name }) => name === formFileName)?.forms.find(({ index }) => index === formIndex);

        assert.deepEqual(form?.fields.map(({ name }) => name), ['PL_LINE', 'PL_NAME']);
        assert.deepEqual(Object.keys(operator.values()), ['PL_LINE', 'PL_NAME']);

        await operator.fill({ PL_LINE: 3, PL_NAME: 'NORTH' });
        assert.deepEqual([operator.at, operator.page.sequence], ['PL_LINE[2]', { number: 4, isProposed: true }]);
    });

    it('a line that is added to a stored case gets its number too', async t => {
        const operator = await Operator.open(t, 'Numbers', { answers: { modalDialog: () => YES } });

        await operator.fill({
            HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30, 'P_NAME[3]': '', PL_LINE: 1, PL_NAME: ''
        });
        await operator.modify('001');
        await operator.goTo('P_AGE', 2);
        assert.equal(await operator.run('nextField'), 'P_NAME[3]');

        // (nobody can enter the number: it is protected)
        await operator.fill({ 'P_NAME[3]': 'CID', 'P_AGE[3]': 5, 'P_NAME[4]': '' });
        assert.equal(await operator.run('advanceToEnd'), null);

        const persons = ( await operator.stored() ).person_rec.filter(({ p_name }) => p_name !== '');

        assert.deepEqual(persons.map(({ p_line, p_name, p_age }) => [p_line, p_name, p_age]), [[1, 'ANA', 34], [2, 'BIA', 30], [3, 'CID', 5]]);
    });

    it('a mirror shows its field under a name of its own, and is never asked for', async t => {
        const operator = await Operator.open(t, 'Props');

        const mirrored = name => {
            const { isMirror, symbol } = operator.formField(name);
            return { isMirror, isOfHead: symbol === operator.symbol('HEAD') };
        };

        assert.deepEqual(mirrored('HEAD001'), { isMirror: true, isOfHead: true });
        assert.deepEqual(mirrored('HEAD002'), { isMirror: true, isOfHead: true });
        assert.deepEqual(mirrored('HEAD'), { isMirror: false, isOfHead: true });

        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ana' });

        // (the field is in capitals)
        assert.equal(operator.values(0).HEAD, 'ANA');
        assert.equal(operator.values(0).HEAD001, 'ANA', 'the mirror on the same form');
        assert.equal(operator.values(1).HEAD002, 'ANA', 'the mirror on the next form');

        // the case goes past the first mirror here, and past the second one when the form with the plots begins
        await operator.fill({ AGE: 34, P_LINE: 1, P_NAME: '' });
        assert.equal(operator.at, 'PL_NAME[1]');

        // whoever wants to go to a mirror gets to its field
        assert.equal(await operator.run('goToField', operator.symbol('HEAD001'), 0, 0, 0), 'HEAD[1]');
    });

    it('a mirror in a roster has the value of its own line', async t => {
        const operator = await Operator.open(t, 'Numbers');

        await operator.fill({ HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34, 'P_NAME[2]': 'BIA' });

        // (the number of the line, the name, the age, and the name again)
        assert.deepEqual(operator.roster(), ['1 ANA 34 ANA', '2 BIA  BIA']);
        assert.deepEqual(operator.engine.getFieldValues(0).rosters[0].rows[0].fields.map(({ name }) => name), ['P_LINE', 'P_NAME', 'P_AGE', 'P_NAME001']);
    });

    it('a protected field gets its value from logic, and the operator does not get into it', async t => {
        const operator = await Operator.open(t, 'Props');

        assert.equal(operator.formField('TWICE').isProtected, true);
        assert.equal(operator.formField('AGE').isProtected, false);

        // the case goes from the age to the first line, past the field between them
        assert.equal(await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34 }), 'P_LINE[1]');
        assert.equal(operator.values().TWICE, '68');
        assert.equal(nodesOf(operator.engine.getCaseTree()).TWICE.colorName, 'protected');

        // (logic can protect a field in the middle of a case, so the page is also told with the values)
        const { fields } = operator.engine.getFieldValues(0);

        assert.deepEqual(fields.filter(({ isProtected }) => isProtected).map(({ name }) => name), ['TWICE']);

        // whoever wants to go there gets to the field behind it
        await operator.goTo('AGE');
        assert.equal(await operator.goTo('TWICE'), 'P_LINE[1]');

        // another age, and what logic makes of it
        await operator.goTo('AGE');
        await operator.fill({ AGE: 20 });
        assert.equal(operator.values().TWICE, '40');
    });

    it('logic turns round whether a field waits for the Enter key, and hides what is in it', async t => {
        const operator = await Operator.open(t, 'Props');

        /** Goes through a case and notes what the page gets to know about the two fields that logic changes. */
        const enter = async (province, house) => {
            // (the field is persistent: from the second case on the operator has to go back to it)
            if( operator.at !== 'PROV[1]' )
                await operator.run('previousPersistentField');

            await operator.fill({ PROV: province });
            const houseWaits = operator.field.requireEnter;

            await operator.fill({ HOUSE: house, HEAD: 'ANA' });
            const ageWaits = operator.field.requireEnter;

            await operator.fill({ AGE: 34 });

            const { value, isHidden = false } = operator.engine.getFieldValues(0).fields.find(({ name }) => name === 'AGE');
            const inTheTree = nodesOf(operator.engine.getCaseTree()).AGE.value;

            await operator.fill({ P_LINE: 1, P_NAME: '', PL_NAME: '' });
            await operator.nextCase();

            return { houseWaits, ageWaits, value, isHidden, inTheTree };
        };

        // the properties that the form has
        const usual = { houseWaits: false, ageWaits: true, value: '34', isHidden: false, inTheTree: '34' };

        assert.deepEqual(await enter(3, 1), usual);

        // The page gets the hidden value, because it has to put something into its box, and is told that it is hidden.
        // Whoever looks at the tree of the case does not see it.
        assert.deepEqual(await enter(90, 2), { ...usual, isHidden: true, inTheTree: '' });
        assert.deepEqual(await enter(91, 3), { ...usual, houseWaits: true, ageWaits: false });

        // the next case has the form's properties again
        assert.deepEqual(await enter(3, 4), usual);

        // hidden is not missing: every case has its age
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ age }) => age), [34, 34, 34, 34]);
    });

    it('a persistent field is filled in from the case before, and can be changed', async t => {
        const operator = await Operator.open(t, 'Props');

        const enterHouse = house => operator.fill({ HOUSE: house, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: '', PL_NAME: '' });

        assert.equal(operator.field.isPersistent, true);
        await operator.fill({ PROV: 3 });
        await enterHouse(1);

        assert.equal(await operator.nextCase(), 'HOUSE[1]', 'the province is not asked for again');
        assert.equal(operator.values().PROV, '03');
        await enterHouse(2);

        // (the application leads here, so this is the only way back to the field)
        await operator.nextCase();
        assert.equal(operator.page.commands.previousPersistent, true);
        assert.equal(await operator.run('previousPersistentField'), 'PROV[1]');
        await operator.fill({ PROV: 4 });
        await enterHouse(1);

        await operator.nextCase();
        assert.equal(operator.values().PROV, '04', 'the changed value is the one that goes on');

        assert.deepEqual(operator.cases().map(({ key }) => key), ['03001', '03002', '04001']);
    });
});


describe('Numbers, and what the engine asks about them', needsTheEngine, () => {
    const PERSONS_AND_PLOTS = { P_NAME: '', PL_LINE: 1, PL_NAME: '' };

    it('the number of the next case is one more than the last one', async t => {
        const operator = await Operator.open(t, 'Numbers', { answers: { modalDialog: () => YES } });

        assert.equal(operator.field.dataBuffer, '001');
        await operator.fill({ HOUSE: operator.field.dataBuffer, SEX: 1, KIDS: 0, STRICT: 1, ...PERSONS_AND_PLOTS });

        await operator.nextCase();
        assert.equal(operator.field.dataBuffer, '002');

        // the operator has another one, and it goes on from there
        await operator.fill({ HOUSE: 40, SEX: 1, KIDS: 0, STRICT: 1, ...PERSONS_AND_PLOTS });
        await operator.nextCase();
        assert.equal(operator.field.dataBuffer, '041');

        assert.deepEqual(operator.cases().map(({ key }) => key), ['001', '040']);
    });

    it('a value out of range is kept after a question, without one, or never, as the application says', async t => {
        const operator = await Operator.open(t, 'Numbers', { answers: { modalDialog: () => YES } });

        await operator.fill({ HOUSE: 1 });

        // The operator does not mean it. (The answer is the position of the button: "No". It is also the one for the Enter key.)
        operator.ui.answers.messageDialog = () => 1;
        assert.equal(await operator.fill({ SEX: 7 }), 'SEX[1]', 'after "No" the field is still asked for');
        assert.deepEqual(operator.asked().map(({ payload }) => [payload.message, payload.buttons, payload.defaultButton]),
                         [['WARNING: Out of range! Accept this value for SEX?', ['Yes', 'No'], 1]]);

        // the operator means it
        operator.ui.answers.messageDialog = () => 0;
        assert.equal(await operator.fill({ SEX: 7 }), 'KIDS[1]');
        operator.asked();

        assert.equal(await operator.fill({ KIDS: 9 }), 'STRICT[1]');
        assert.deepEqual(operator.asked(), [], 'nothing is asked about the number of the children');

        // whatever the operator answers here
        for( const answer of [0, 1] ) {
            operator.ui.answers.messageDialog = () => answer;
            assert.equal(await operator.fill({ STRICT: 9 }), 'STRICT[1]');
            assert.deepEqual(operator.asked().map(({ payload }) => [payload.message, payload.buttons.length <= 1]),
                             [['WARNING: Out of range! Please enter a valid value for STRICT', true]]);
        }

        await operator.fill({ STRICT: 3, ...PERSONS_AND_PLOTS });
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ sex, kids, strict }) => [sex, kids, strict]), [[7, 9, 3]]);
    });

    it('the operator says at the end of a case whether it is stored', async t => {
        const operator = await Operator.open(t, 'Numbers');

        operator.ui.answers.modalDialog = () => NO;
        await operator.fill({ HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, ...PERSONS_AND_PLOTS });

        assert.deepEqual(operator.asked().map(({ type, payload }) => [type, payload.message]), [['modalDialog', 'Accept this case?']]);
        assert.equal(operator.at, 'PL_NAME[1]', 'after "No" the case is still open');
        assert.deepEqual(operator.cases(), []);

        // something is changed before the case is accepted
        await operator.goTo('KIDS');
        await operator.fill({ KIDS: 2, STRICT: 1, ...PERSONS_AND_PLOTS });
        assert.deepEqual(operator.cases(), []);

        operator.ui.answers.modalDialog = () => YES;
        assert.equal(await operator.fill({ PL_NAME: '' }), null);
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ kids }) => kids), [2]);
    });
});


describe('An application that the operator controls', needsTheEngine, () => {
    // (an empty name ends the persons)
    const TO_THE_PLOTS = { PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: '' };
    const A_CASE = { ...TO_THE_PLOTS, PL_NAME: 'NORTH', PL_AREA: 5, PL_CROP: 'RICE', PL_YEARS: 3, 'PL_NAME[2]': '' };

    it('the texts of the level, the form, the block and the field are one page, in this order', async t => {
        const operator = await Operator.open(t, 'Order');
        const seen = { };

        await operator.fill(A_CASE, place => {
            seen[place] = [operator.words(operator.page.questionTextUrl), operator.words(operator.page.helpTextUrl)];
        });

        const FIRST_FORM = 'TEXT OF THE LEVEL TEXT OF THE FIRST FORM';
        const SECOND_FORM = 'TEXT OF THE LEVEL TEXT OF THE SECOND FORM';

        // the first form has no help, and neither has the house
        const HELP = 'HELP OF THE LEVEL';
        const SECOND_HELP = 'HELP OF THE LEVEL HELP OF THE SECOND FORM';

        assert.deepEqual(seen, {
            // most fields have no text of their own: what belongs to the level and to the form stays there
            'PROV[1]':     [FIRST_FORM, HELP],
            'HOUSE[1]':    [`${FIRST_FORM} TEXT OF THE HOUSE`, HELP],
            'HEAD[1]':     [FIRST_FORM, HELP],
            'AGE[1]':      [`${FIRST_FORM} TEXT OF THE AGE`, `${HELP} HELP OF THE AGE`],
            'P_LINE[1]':   [FIRST_FORM, HELP],
            'P_NAME[1]':   [FIRST_FORM, HELP],
            'PL_NAME[1]':  [SECOND_FORM, SECOND_HELP],
            'PL_AREA[1]':  [`${SECOND_FORM} TEXT OF THE BLOCK TEXT OF THE AREA`, `${SECOND_HELP} HELP OF THE BLOCK HELP OF THE AREA`],
            'PL_CROP[1]':  [`${SECOND_FORM} TEXT OF THE BLOCK`, `${SECOND_HELP} HELP OF THE BLOCK`],
            'PL_YEARS[1]': [SECOND_FORM, SECOND_HELP],
            'PL_NAME[2]':  [SECOND_FORM, SECOND_HELP]
        });
    });

    it('the page is told which block the field is in, and what its own texts are', async t => {
        const operator = await Operator.open(t, 'Order');
        const seen = { };

        await operator.fill(A_CASE, place => {
            const { blockName, blockLabel, blockQuestionTextUrl, blockHelpTextUrl } = operator.page;
            seen[place] = [blockName, blockLabel, operator.words(blockQuestionTextUrl), operator.words(blockHelpTextUrl)];
        });

        const { 'PL_AREA[1]': area, 'PL_CROP[1]': crop, ...others } = seen;

        assert.deepEqual(area, ['PLOT_SIZE', 'Size of the plot', 'TEXT OF THE BLOCK', 'HELP OF THE BLOCK']);
        assert.deepEqual(crop, area);
        assert.deepEqual(Object.values(others), Object.keys(others).map(() => ['', '', null, null]));
    });

    it('the plus key goes where "Skip To" of a field says, and from the other fields to the next one', async t => {
        const operator = await Operator.open(t, 'Order');
        const keys = { };

        await operator.fill(A_CASE, place => {
            keys[place] = operator.page.plusKey.command;
        });

        const { 'PL_NAME[1]': first, 'PL_NAME[2]': second, ...others } = keys;

        assert.deepEqual([first, second], ['moveToBlock', 'moveToBlock'], 'the property of the name of a plot is the block after it');
        assert.deepEqual([...new Set(Object.values(others))], ['nextField']);

        // where the application controls the way through a case, the key has no meaning of its own
        const controlled = await Operator.open(t, 'Props');

        await controlled.fill(A_CASE, place => {
            assert.equal('plusKey' in controlled.page, false, place);
        });
    });

    it('the plus key goes into a block without running its logic; the Enter key runs it', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill(TO_THE_PLOTS);

        // (the logic of the block enters 7 years)
        assert.equal(await operator.fill({ PL_NAME: 'NORTH' }), 'PL_AREA[1]');
        assert.equal(operator.values().PL_YEARS, '7');

        await operator.fill({ PL_AREA: 5, PL_CROP: 'RICE', PL_YEARS: 3 });
        assert.equal(operator.at, 'PL_NAME[2]');

        operator.engine.setFieldValue('SOUTH');
        assert.equal(await operator.run('moveToBlock', operator.page.plusKey.symbol), 'PL_AREA[2]');
        assert.deepEqual([operator.values().PL_NAME, operator.values().PL_YEARS], ['SOUTH', '']);

        await operator.fill({ 'PL_AREA[2]': 6, 'PL_CROP[2]': 'CORN', 'PL_YEARS[2]': 4, 'PL_NAME[3]': '' });
        assert.deepEqual(( await operator.stored() ).plot_rec.map(({ pl_name, pl_area, pl_years }) => [pl_name, pl_area, pl_years]),
                         [['NORTH', 5, 3], ['SOUTH', 6, 4]]);
    });

    it('a block that the application does not have is refused, and the case goes on', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 3, HOUSE: 1 });

        // (1 is the number of something else)
        for( const block of [1, 0, -1, 99999] ) {
            const error = await operator.session.command('moveToBlock', block).then(() => null, reason => reason);

            assert.equal(error?.message, `There is no block ${block}.`);
            assert.equal(error.unexpected, false, 'nothing has been moved yet, so nothing is broken');
        }

        assert.equal(await operator.fill({ HEAD: 'ANA' }), 'AGE[1]');
    });

    it('"End Group" leaves out an occurrence that has nothing but its number, and keeps one with data', async t => {
        const operator = await Operator.open(t, 'Order');
        const stored = async (record, ...columns) => ( await operator.stored() )[record].map(row => columns.map(column => row[column]));

        // the second person has a number only
        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: 'ANA', P_AGE: 34, 'P_LINE[2]': 2 });
        assert.equal(await operator.run('endGroup'), 'PL_NAME[1]');

        // the same in a group with a block; here nothing at all has been entered
        await operator.fill({ PL_NAME: 'NORTH', PL_AREA: 5, PL_CROP: 'RICE', PL_YEARS: 3 });
        assert.equal(operator.at, 'PL_NAME[2]');
        assert.equal(await operator.run('endGroup'), null, 'after the last group the case is complete');

        assert.deepEqual(await stored('person_rec', 'occ', 'p_line', 'p_name'), [[1, 1, 'ANA']]);
        assert.deepEqual(await stored('plot_rec', 'occ', 'pl_name'), [[1, 'NORTH']]);

        // the next case: each group ends in the middle of an occurrence that has data
        await operator.nextCase();
        await operator.fill({ HOUSE: 2, HEAD: 'BIA', AGE: 30, P_LINE: 1, P_NAME: 'BIA' });
        assert.equal(await operator.run('endGroup'), 'PL_NAME[1]');
        await operator.fill({ PL_NAME: 'SOUTH' });
        assert.equal(await operator.run('endGroup'), null);

        assert.deepEqual(await stored('person_rec', 'occ', 'p_line', 'p_name', 'p_age'), [[1, 1, 'ANA', 34], [1, 1, 'BIA', null]]);
        assert.deepEqual(await stored('plot_rec', 'occ', 'pl_name', 'pl_area', 'pl_years'), [[1, 'NORTH', 5, 3], [1, 'SOUTH', null, 7]]);
    });

    it('"End Group Occurrence" goes on with the next one', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: 'ANA' });
        assert.equal(await operator.run('endGroupOcc'), 'P_LINE[2]');

        await operator.fill({ 'P_LINE[2]': 2, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30, 'P_LINE[3]': 3, 'P_NAME[3]': '', PL_NAME: '' });
        assert.deepEqual(( await operator.stored() ).person_rec.map(({ p_name, p_age }) => [p_name, p_age]).slice(0, 2), [['ANA', null], ['BIA', 30]]);
    });

    it('"End Group Occurrence" is the end of the group where no other occurrence can come', async t => {
        const operator = await Operator.open(t, 'Order');

        // the first form does not repeat: the case goes on behind it, past the persons, which are on the same form
        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA' });
        assert.equal(await operator.run('endGroupOcc'), 'PL_NAME[1]');

        // the last of the six persons that the form has room for, who has nothing but a number
        await operator.goTo('AGE');
        await operator.fill({ AGE: 34 });

        for( let line = 1; line <= 5; ++line )
            await operator.fill({ [`P_LINE[${line}]`]: line, [`P_NAME[${line}]`]: `P${line}`, [`P_AGE[${line}]`]: 30 });

        await operator.fill({ 'P_LINE[6]': 6 });
        assert.equal(await operator.run('endGroupOcc'), 'PL_NAME[1]');

        assert.equal(await operator.run('endGroup'), null);
        assert.deepEqual(( await operator.stored() ).person_rec.map(({ p_name }) => p_name), ['P1', 'P2', 'P3', 'P4', 'P5']);
    });

    it('what ends a group or the case looks first at a value that was just taken out, as the Enter key does', async t => {
        for( const command of ['endGroup', 'endGroupOcc', 'endLevel', 'endLevelOcc'] ) {
            const operator = await Operator.open(t, 'Order');

            await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34 });
            await operator.goTo('AGE');

            // the age is one that the case cannot do without
            operator.engine.setFieldValue(null);
            assert.equal(await operator.run(command), 'AGE[1]', command);
            assert.deepEqual(operator.questions(), ['WARNING: Out of range! Please enter a valid value for AGE'], command);
            assert.deepEqual(operator.cases(), [], command);
        }
    });

    it('after "End Group" in a stored case the operator can go through the same group, and gets out of it again', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({
            PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: 'ANA', P_AGE: 34, 'P_LINE[2]': 2, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30, 'P_LINE[3]': 3
        });
        assert.equal(await operator.run('endGroup'), 'PL_NAME[1]');
        assert.equal(await operator.run('endGroup'), null);

        await operator.modify('03001');
        await operator.goTo('P_LINE', 1);
        assert.equal(await operator.run('endGroup'), 'PL_NAME[1]');

        await operator.goTo('P_LINE', 1);

        // The engine ends the group by itself after the last person. It must not ask for the number of a line that does
        // not exist then: it would ask again after every answer.
        for( const place of ['P_LINE[1]', 'P_NAME[1]', 'P_AGE[1]', 'P_LINE[2]', 'P_NAME[2]', 'P_AGE[2]', 'PL_NAME[1]'] ) {
            assert.equal(operator.at, place);
            await operator.run('nextField');
        }

        assert.equal(operator.at, null);
        assert.deepEqual(operator.asked(), []);
        assert.deepEqual(( await operator.stored() ).person_rec.map(({ p_name }) => p_name), ['ANA', 'BIA']);
    });

    it('the operator goes back, and to any field, also of another occurrence', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({
            PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: 'ANA', P_AGE: 34, 'P_LINE[2]': 2, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30, 'P_LINE[3]': 3
        });
        assert.equal(await operator.run('endGroup'), 'PL_NAME[1]');
        await operator.fill({ PL_NAME: 'NORTH' });

        // the field before, over the ends of a block, of a form and of an occurrence
        for( const place of ['PL_NAME[1]', 'P_AGE[2]', 'P_NAME[2]', 'P_LINE[2]', 'P_AGE[1]'] )
            assert.equal(await operator.run('previousField'), place);

        assert.equal(await operator.goTo('P_NAME', 2), 'P_NAME[2]');

        // no occurrence: the one that the case is at
        assert.equal(await operator.goTo('P_AGE', 0), 'P_AGE[2]');
        assert.equal(await operator.goTo('AGE'), 'AGE[1]');

        // the field of a persistent value
        assert.equal(await operator.run('previousPersistentField'), 'PROV[1]');

        // what was entered in all these fields is still there
        await operator.goTo('PL_AREA');
        assert.deepEqual(operator.roster(0), ['1 ANA 34', '2 BIA 30']);
        assert.equal(await operator.run('endGroup'), null);
        assert.deepEqual(( await operator.stored() ).plot_rec.map(({ pl_name }) => pl_name), ['NORTH']);
    });
});


describe('The commands that the page can offer', needsTheEngine, () => {
    const TO_THE_PERSONS = { PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34 };

    const offered = operator => Object.entries(operator.page.commands).filter(([, isPossible]) => isPossible).map(([name]) => name).join(' ');

    /** Enters values; returns the commands that are possible at the field of each. */
    async function offeredOnTheWay(operator, values) {
        const seen = { };

        await operator.fill(values, place => seen[place] = offered(operator));

        return seen;
    }

    it('where the application leads through the case: the way to its end, but not the end of a group', async t => {
        const operator = await Operator.open(t, 'Props');

        // (a case can be saved as soon as it has its numbers, which are the first two fields)
        assert.deepEqual(await offeredOnTheWay(operator, { ...TO_THE_PERSONS, P_LINE: 1 }), {
            'PROV[1]':   'advanceToEnd previousPersistent',
            'HOUSE[1]':  'advanceToEnd previousPersistent',
            'HEAD[1]':   'endLevelOcc advanceToEnd previousPersistent partialSave',
            'AGE[1]':    'endLevelOcc advanceToEnd previousPersistent partialSave',
            'P_LINE[1]': 'endLevelOcc changeOccurrences advanceToEnd previousPersistent partialSave'
        });

        // (Keep has no persistent field)
        assert.equal(offered(await Operator.open(t, 'Keep')), 'advanceToEnd');
    });

    it('where the operator leads: the end of the group and of the case, but no way to the end', async t => {
        const operator = await Operator.open(t, 'Order');

        assert.deepEqual(await offeredOnTheWay(operator, { ...TO_THE_PERSONS, P_LINE: 1, P_NAME: '', PL_NAME: '' }), {
            'PROV[1]':    'previousPersistent',
            'HOUSE[1]':   'previousPersistent',
            'HEAD[1]':    'endGroup endGroupOcc endLevel endLevelOcc previousPersistent partialSave',
            'AGE[1]':     'endGroup endGroupOcc endLevel endLevelOcc previousPersistent partialSave',
            'P_LINE[1]':  'endGroup endGroupOcc endLevel endLevelOcc changeOccurrences previousPersistent partialSave',
            'P_NAME[1]':  'endGroup endGroupOcc endLevel endLevelOcc changeOccurrences previousPersistent partialSave',
            'PL_NAME[1]': 'endGroup endGroupOcc endLevel endLevelOcc changeOccurrences previousPersistent partialSave'
        });
    });

    it('in a case that is stored already: to save it, once something has been changed', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({ ...TO_THE_PERSONS, P_LINE: 1, P_NAME: '', PL_NAME: '' });
        await operator.modify('03001');
        await operator.goTo('AGE');
        assert.equal(offered(operator), 'endGroup endGroupOcc endLevel endLevelOcc previousPersistent');

        await operator.fill({ AGE: 35 });
        assert.equal(operator.page.commands.partialSave, true);
    });
});


describe('Rosters', needsTheEngine, () => {
    const PEOPLE = {
        ROW_ID: 1,
        'P_NAME[1]': 'CARLA', 'P_SEX[1]': 2, 'P_AGE[1]': 30, 'P_WORK[1]': 40,
        'P_NAME[2]': 'ANA', 'P_SEX[2]': 2, 'P_AGE[2]': 31, 'P_WORK[2]': 41,
        'P_NAME[3]': 'BOB', 'P_SEX[3]': 1, 'P_AGE[3]': 29, 'P_WORK[3]': 42,
        'P_NAME[4]': '', C_NAME: 'RICE', C_AREA: 20.5, 'C_NAME[2]': ''
    };

    /** The people in the data file, in the order of their occurrences: "CARLA 2 30 40". */
    async function peopleOf(operator) {
        const people = ( await operator.stored() ).people_rec;

        assert.deepEqual(people.map(({ occ }) => occ), people.map((person, index) => index + 1), 'the occurrences are not numbered one after the other');

        return people.map(({ p_name, p_sex, p_age, p_work }) => [p_name, p_sex, p_age, p_work].join(' '));
    }

    /** Opens the complete case with the three people again, at the name of one of them. */
    async function openAt(t, occurrence) {
        const operator = await Operator.open(t, 'Rows');

        assert.equal(await operator.fill(PEOPLE), null);
        await operator.modify('01');
        assert.equal(await operator.goTo('P_NAME', occurrence), `P_NAME[${occurrence}]`);
        assert.equal(operator.page.commands.changeOccurrences, true);

        return operator;
    }

    /** Goes through the rest of a case that is modified, which stores it. */
    async function finish(operator) {
        assert.equal(await operator.run('advanceToEnd'), null, 'the case does not come to its end');
    }

    it('an occurrence is inserted before the one that the case is at, and is entered there', async t => {
        const operator = await openAt(t, 2);

        assert.equal(await operator.session.command('insertOcc'), true);
        assert.equal(operator.at, 'P_NAME[2]');
        assert.deepEqual(operator.roster(), ['CARLA 2 30 40', '', 'ANA 2 31 41', 'BOB 1 29 42']);

        await operator.fill({ 'P_NAME[2]': 'EVA', 'P_SEX[2]': 2, 'P_AGE[2]': 5, 'P_WORK[2]': 0 });
        await finish(operator);
        assert.deepEqual(await peopleOf(operator), ['CARLA 2 30 40', 'EVA 2 5 0', 'ANA 2 31 41', 'BOB 1 29 42']);
    });

    it('an occurrence is inserted after the one that the case is at', async t => {
        const operator = await openAt(t, 2);

        assert.equal(await operator.session.command('insertOccAfter'), true);
        assert.equal(operator.at, 'P_NAME[3]');
        assert.deepEqual(operator.roster(), ['CARLA 2 30 40', 'ANA 2 31 41', '', 'BOB 1 29 42']);

        await operator.fill({ 'P_NAME[3]': 'EVA', 'P_SEX[3]': 2, 'P_AGE[3]': 5, 'P_WORK[3]': 0 });
        await finish(operator);
        assert.deepEqual(await peopleOf(operator), ['CARLA 2 30 40', 'ANA 2 31 41', 'EVA 2 5 0', 'BOB 1 29 42']);
    });

    it('an occurrence is deleted, and the ones after it move up', async t => {
        const operator = await openAt(t, 2);

        assert.equal(await operator.session.command('deleteOcc'), true);
        assert.deepEqual(operator.roster(), ['CARLA 2 30 40', 'BOB 1 29 42']);

        await finish(operator);
        assert.deepEqual(await peopleOf(operator), ['CARLA 2 30 40', 'BOB 1 29 42']);
    });

    it('the occurrences are sorted by the field that the case is at, up and down', async t => {
        const operator = await openAt(t, 1);

        assert.equal(await operator.session.command('sortOcc', true), true);
        assert.deepEqual(operator.roster(), ['ANA 2 31 41', 'BOB 1 29 42', 'CARLA 2 30 40']);

        await operator.goTo('P_NAME', 2);
        assert.equal(await operator.session.command('sortOcc', false), true);
        assert.deepEqual(operator.roster(), ['CARLA 2 30 40', 'BOB 1 29 42', 'ANA 2 31 41']);

        // by a number; nothing else has been changed, so it is the sorting that makes the case one to be stored
        await operator.goTo('P_AGE', 1);
        assert.equal(await operator.session.command('sortOcc', true), true);

        await finish(operator);
        assert.deepEqual(await peopleOf(operator), ['BOB 1 29 42', 'CARLA 2 30 40', 'ANA 2 31 41']);
    });

    it('a note stays with its occurrence, wherever that goes, and goes with it', async t => {
        const operator = await openAt(t, 2);

        operator.engine.setFieldNote('Ask ANA again');

        /** The occurrences whose name has a note. */
        const noted = async () => {
            const found = [];

            for( let occurrence = 1; occurrence <= operator.roster().length; ++occurrence ) {
                await operator.goTo('P_NAME', occurrence);

                if( operator.field.note )
                    found.push(`${occurrence} ${operator.field.alphaValue.trim()}: ${operator.field.note}`);
            }

            return found;
        };

        await operator.goTo('P_NAME', 1);
        assert.equal(await operator.session.command('insertOcc'), true);
        await operator.fill({ P_NAME: 'EVA', P_SEX: 2, P_AGE: 5, P_WORK: 0 });
        assert.deepEqual(await noted(), ['3 ANA: Ask ANA again'], 'someone was inserted before her');

        await operator.goTo('P_NAME', 2);
        assert.equal(await operator.session.command('deleteOcc'), true);
        assert.deepEqual(await noted(), ['2 ANA: Ask ANA again'], 'someone before her was deleted');

        await operator.goTo('P_NAME', 1);
        assert.equal(await operator.session.command('sortOcc', true), true);
        assert.deepEqual(await noted(), ['1 ANA: Ask ANA again'], 'the names were sorted');

        await finish(operator);
        assert.deepEqual(( await operator.stored() ).notes.map(({ field_name, record_occurrence, content }) => [field_name, record_occurrence, content]),
                         [['P_NAME', 1, 'Ask ANA again']]);

        await operator.modify('01');
        await operator.goTo('P_NAME', 1);
        assert.equal(await operator.session.command('deleteOcc'), true);
        assert.deepEqual(await noted(), []);

        await finish(operator);
        assert.deepEqual(( await operator.stored() ).notes, [], 'a note is left of someone who is no longer there');
    });

    it('a roster does not get more occurrences than it has room for', async t => {
        const operator = await Operator.open(t, 'Rows');

        await operator.fill({ ROW_ID: 1 });

        for( let person = 1; person <= 9; ++person )
            await operator.fill({ [`P_NAME[${person}]`]: `N${person}`, [`P_SEX[${person}]`]: 1, [`P_AGE[${person}]`]: person, [`P_WORK[${person}]`]: 0 });

        assert.equal(operator.at, 'C_NAME[1]', 'after the ninth person the case goes on with the crops');
        assert.equal(operator.engine.getFieldValues(0).rosters[0].maxOccurrences, 9);

        // there is no tenth one behind the last
        await operator.goTo('P_NAME', 9);
        await operator.session.command('insertOccAfter');
        assert.equal(operator.roster().length, 9);
        assert.equal(operator.roster()[8], 'N9 1 9 0');

        // whoever has gone back is told all the same that the roster is full, because the page asks before it inserts into such a one ...
        await operator.goTo('P_NAME', 5);

        const { occurrence, dataOccurrences, maxOccurrences } = operator.page.group;

        assert.deepEqual({ occurrence, dataOccurrences, maxOccurrences }, { occurrence: 5, dataOccurrences: 9, maxOccurrences: 9 });

        // ... and for this reason: the last person has to go
        await operator.session.command('insertOcc');
        assert.deepEqual(operator.roster().slice(3), ['N4 1 4 0', '', 'N5 1 5 0', 'N6 1 6 0', 'N7 1 7 0', 'N8 1 8 0']);
    });

    it('a roster has no more occurrences than it has room for when logic has filled in the last one before the operator comes to it', async t => {
        for( const command of ['insertOcc', 'insertOccAfter'] ) {
            const operator = await Operator.open(t, 'Lines');

            // (as soon as there are five goods, logic writes SALT into the fifth line)
            await operator.fill({ LN_ID: 1, NAME: 'ANNA' });
            await operator.run('endGroup');
            await operator.fill({ GOODS: 5, G_NAME: 'BREAD', G_PRICE: 3 });
            await operator.goTo('G_NAME', 1);
            assert.equal(await operator.session.command(command), true);

            const names = Object.values(nodesOf(operator.engine.getCaseTree())).filter(({ name }) => name === 'G_NAME').map(({ value }) => value.trim());

            assert.ok(operator.page.group.dataOccurrences <= 5, `${command}: there are ${operator.page.group.dataOccurrences} of five`);
            assert.ok(names.length <= 5, `${command}: ${names.length} of five are in the tree of the case`);
            assert.deepEqual(names.filter(name => name !== ''), ['BREAD'], command);
        }
    });

    it('an occurrence that logic has filled in does not count before the operator comes to it, also when others are inserted, sorted or deleted', async t => {
        for( const [command, ...expected] of [['insertOcc', '', 'BREAD', ''], ['insertOccAfter', 'BREAD', '', ''], ['sortOcc', 'BREAD', ''], ['deleteOcc', '']] ) {
            const operator = await Operator.open(t, 'Lines');

            // (as soon as there are four goods, logic writes SALT into the fourth line)
            await operator.fill({ LN_ID: 1, NAME: 'ANNA' });
            await operator.run('endGroup');
            await operator.fill({ GOODS: 4, G_NAME: 'BREAD', G_PRICE: 3 });
            await operator.goTo('G_NAME', 1);
            assert.equal(await operator.session.command(command, ...( command === 'sortOcc' ? [true] : [] )), true);

            const names = Object.values(nodesOf(operator.engine.getCaseTree())).filter(({ name }) => name === 'G_NAME').map(({ value }) => value.trim());

            assert.deepEqual([operator.page.group.dataOccurrences, names], [expected.length, expected], command);
        }
    });

    it('the page is told at which occurrence of which group the case is, of how many, and what it is called', async t => {
        const operator = await Operator.open(t, 'Rows');
        const seen = { };

        await operator.fill(PEOPLE, place => {
            const { occurrenceLabel, group } = operator.page;
            seen[place] = [group.label, group.isRoster, group.occurrence, group.dataOccurrences, group.maxOccurrences, occurrenceLabel];
        });

        assert.deepEqual(seen['ROW_ID[1]'], ['(Id Items)', false, 1, 1, 1, '']);

        // (the first three people have a name of their own; the others only have their numbers)
        assert.deepEqual([1, 2, 3, 4].map(person => seen[`P_NAME[${person}]`]), [
            ['People', true, 1, 1, 9, 'Head'],
            ['People', true, 2, 2, 9, 'Spouse'],
            ['People', true, 3, 3, 9, 'Eldest child'],
            ['People', true, 4, 4, 9, '']
        ]);

        assert.deepEqual(seen['C_NAME[2]'], ['Crops', true, 2, 2, 30, '']);

        // whoever goes back is at the second of the three that there are, and has not come to the third one yet
        await operator.modify('01');
        await operator.goTo('P_NAME', 2);

        const { occurrence, totalOccurrences, dataOccurrences } = operator.page.group;

        assert.deepEqual({ occurrence, totalOccurrences, dataOccurrences }, { occurrence: 2, totalOccurrences: 2, dataOccurrences: 3 });
    });

    it('the page is told how many occurrences there can be now, where a field says how many there are', async t => {
        const operator = await Operator.open(t, 'Lines');
        const room = () => [operator.page.fieldName, operator.page.group.possibleOccurrences, operator.page.group.maxOccurrences];

        await operator.fill({ LN_ID: 1, NAME: 'ANNA' });
        assert.deepEqual(room(), ['P_NAME', 4, 4], 'no field says anything about the persons');

        // (the page asks before it inserts an occurrence that takes the last one out of sight, and goes by this number)
        assert.equal(await operator.run('endGroup'), 'GOODS[1]');
        await operator.fill({ GOODS: 2 });
        assert.deepEqual(room(), ['G_NAME', 2, 5]);

        await operator.goTo('GOODS');
        await operator.fill({ GOODS: 3 });
        assert.deepEqual(room(), ['G_NAME', 3, 5], 'the operator has corrected the number');
    });

    it('the page is told which field the case is at: by its name, its number, its line and its form', async t => {
        /** Those of the properties that are expected. */
        const told = (object, expected) => Object.fromEntries(Object.keys(expected).map(name => [name, object[name]]));

        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 1, HOUSE: 3, HEAD: 'ANA', AGE: 40, 'P_LINE[1]': 1, 'P_NAME[1]': 'BEA', 'P_AGE[1]': 4 });

        // (the number of the second line, which counts by itself)
        const line = {
            page: { fieldName: 'P_LINE', fieldSymbol: operator.symbol('P_LINE'), occurrence: 2, currentFieldIndex: 0, formFileName: 'ORDER_FF', formIndex: 0 },
            group: { name: 'PERSON_REC_ROSTER', label: 'Persons', isRoster: true, occurrence: 2, totalOccurrences: 2, dataOccurrences: 2, maxOccurrences: 6 },
            field: {
                name: 'P_LINE', symbol: operator.symbol('P_LINE'), occurrence: 2, indexes: [2, 0, 0],
                isSequential: true, isPersistent: false, isMirror: false, isReadOnly: false,
                useUnicodeTextBox: false
            }
        };

        assert.deepEqual(told(operator.page, line.page), line.page);
        assert.deepEqual(told(operator.page.group, line.group), line.group);
        assert.deepEqual(told(operator.field, line.field), line.field);

        // a field that is not in a roster, and has a text of its own
        const other = await Operator.open(t, 'Numbers');
        const house = { name: 'HOUSE', label: 'House', symbol: other.symbol('HOUSE'), occurrence: 1, indexes: [0, 0, 0],
                        isSequential: false, isMirror: false, isReadOnly: false };

        assert.deepEqual(told(other.field, house), house);
        assert.notEqual(house.symbol, line.field.symbol);
        assert.deepEqual([other.page.fieldName, other.page.fieldSymbol, other.page.occurrence, other.page.group.isRoster], ['HOUSE', house.symbol, 1, false]);
    });
});


describe('A roster that repeats an item', needsTheEngine, () => {
    // (without a person: the first field of the next roster is the first score)
    const BEFORE = { LB_ID: 1, NAME: '', TONGUE: 1, P_NAME: '' };

    /** The scores on the form, in their lines. */
    const scoresOf = operator => operator.engine.getFieldValues(0).rosters.find(({ name }) => name === 'SCORE_ROSTER').rows.map(({ fields }) => fields[0].value.trim());

    /** The scores in the data file: they are columns of their record, one for each occurrence. */
    async function storedScores(operator) {
        const [record] = ( await operator.stored() ).head_rec;

        return [record['score(1)'], record['score(2)'], record['score(3)']];
    }

    it('has lines that are entered, clicked on and stored like those of any other', async t => {
        const operator = await Operator.open(t, 'Labels');

        await operator.fill({ ...BEFORE, SCORE: 10 });

        // (the field says with all three of its occurrences which one it is: of the record, of the item, of the subitem)
        const { occurrence, occurrenceLabel, group } = operator.page;

        assert.deepEqual([occurrence, occurrenceLabel, operator.field.occurrence, operator.field.indexes], [2, 'Writing', 2, [0, 2, 0]]);
        assert.deepEqual(group, {
            name: 'SCORE_ROSTER', label: 'Scores', isRoster: true, occurrence: 2, totalOccurrences: 2, dataOccurrences: 2, maxOccurrences: 3, possibleOccurrences: 3
        });

        await operator.fill({ 'SCORE[2]': 20 });
        assert.deepEqual(scoresOf(operator), ['10', '20', '']);

        // a click on a line, and one on a line of the tree
        assert.equal(await operator.goTo('SCORE', 1), 'SCORE[1]');

        const { fieldSymbol, index, value } = nodesOf(operator.engine.getCaseTree())['SCORE[2]'];

        assert.equal(value, '20');
        assert.equal(await operator.run('goToField', fieldSymbol, ...index), 'SCORE[2]');

        assert.equal(await operator.fill({ 'SCORE[2]': 21, 'SCORE[3]': 30 }), null);
        assert.deepEqual(await storedScores(operator), [10, 21, 30]);
    });

    it('has lines that can be inserted, deleted and sorted, and they take their notes with them', async t => {
        const operator = await Operator.open(t, 'Labels');

        const noteOf = async line => {
            await operator.goTo('SCORE', line);

            return operator.field.note;
        };

        await operator.fill({ ...BEFORE, SCORE: 30 });
        operator.engine.setFieldNote('He wrote with his left hand');
        await operator.fill({ 'SCORE[2]': 20 });

        await operator.goTo('SCORE', 1);
        assert.equal(await operator.run('insertOcc'), 'SCORE[1]');
        assert.deepEqual(scoresOf(operator), ['', '30', '20']);
        await operator.fill({ SCORE: 10 });
        assert.deepEqual([await noteOf(2), await noteOf(3)], ['', 'He wrote with his left hand']);

        await operator.goTo('SCORE', 2);
        await operator.run('deleteOcc');
        assert.deepEqual(scoresOf(operator), ['10', '20']);
        assert.equal(await noteOf(2), 'He wrote with his left hand');

        await operator.goTo('SCORE', 1);
        await operator.run('sortOcc', false);
        assert.deepEqual(scoresOf(operator), ['20', '10']);
        assert.equal(await noteOf(1), 'He wrote with his left hand');

        await operator.fill({ SCORE: 20, 'SCORE[2]': 10, 'SCORE[3]': 5 });
        assert.deepEqual(await storedScores(operator), [20, 10, 5]);

        const { notes } = await operator.stored();

        assert.deepEqual(notes.map(({ field_name, record_occurrence, item_occurrence, content }) => [field_name, record_occurrence, item_occurrence, content]),
                         [['SCORE', 1, 1, 'He wrote with his left hand']]);
    });

    it('is where a case goes on that was saved in the middle of it', async t => {
        const operator = await Operator.open(t, 'Labels', { database: memoryDatabase(), answers: { modalDialog: () => YES } });

        await operator.fill({ ...BEFORE, SCORE: 10 });
        assert.equal(await operator.session.command('partialSave'), true);

        const next = await operator.comeBack();

        assert.equal(await next.modify('001'), 'SCORE[2]');
        assert.deepEqual(scoresOf(next), ['10', '']);
    });
});


describe('What the forms show', needsTheEngine, () => {
    /** Each field of the first form, those of a roster with their line, with its value and with what gives it its color: '01 entered'. */
    function look(operator) {
        const { fields, rosters } = operator.engine.getFieldValues(0);
        const say = ({ value, status, isProtected }) => `${value.trim()} ${isProtected ? 'protected' : ['to come', 'passed over', 'entered'][status]}`.trim();

        return Object.fromEntries([
            ...fields.map(field => [field.name, say(field)]),
            ...rosters.flatMap(({ rows }) => rows).flatMap(({ occurrence, fields }) => fields.map(field => [`${field.name}[${occurrence}]`, say(field)]))
        ]);
    }

    it('which fields the operator has entered, which were passed over, and which are to come', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 1, HOUSE: 3 });
        await operator.goTo('AGE');
        await operator.fill({ AGE: 40, P_LINE: 1 });

        // (HEAD001 is a mirror of the head)
        assert.deepEqual(look(operator), {
            PROV: '01 entered', HOUSE: '003 entered', HEAD: 'passed over', AGE: '40 entered', TWICE: '80 protected', HEAD001: 'passed over',
            'P_LINE[1]': '1 entered', 'P_NAME[1]': 'to come', 'P_AGE[1]': 'to come'
        });
    });

    it('the lines of a roster that have been entered stay when the operator goes back to what is before them', async t => {
        const operator = await Operator.open(t, 'Numbers');
        const [{ name }] = operator.forms[0].rosters;

        /** The line that is marked (0: none), and how many the case has gone through. */
        const place = () => {
            const roster = operator.engine.getFieldValues(0).rosters.find(candidate => candidate.name === name);

            return [roster.currentOccurrence, roster.totalOccurrences];
        };

        await operator.fill({ HOUSE: 1, SEX: 2, KIDS: 0, STRICT: 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 30, 'P_NAME[2]': 'BEA' });

        // (nobody enters the numbers of the lines, and the last field is a mirror of the name)
        assert.deepEqual(place(), [2, 2]);
        assert.deepEqual(look(operator), {
            HOUSE: '001 entered', SEX: '2 entered', KIDS: '0 entered', STRICT: '1 entered',
            'P_LINE[1]': '1 protected', 'P_NAME[1]': 'ANA entered', 'P_AGE[1]': '30 entered', 'P_NAME001[1]': 'ANA entered',
            'P_LINE[2]': '2 protected', 'P_NAME[2]': 'BEA entered', 'P_AGE[2]': 'to come', 'P_NAME001[2]': 'BEA entered'
        });

        // the application decides about the way through the case: whoever goes back comes to all of it once more
        await operator.goTo('SEX');
        assert.deepEqual(place(), [0, 0]);
        assert.deepEqual(look(operator), {
            HOUSE: '001 entered', SEX: '2 to come', KIDS: '0 to come', STRICT: '1 to come',
            'P_LINE[1]': '1 protected', 'P_NAME[1]': 'ANA to come', 'P_AGE[1]': '30 to come', 'P_NAME001[1]': 'ANA to come',
            'P_LINE[2]': '2 protected', 'P_NAME[2]': 'BEA to come', 'P_AGE[2]': 'to come', 'P_NAME001[2]': 'BEA to come'
        });
    });
});


describe('A decimal comma, and writing from the right to the left', needsTheEngine, () => {
    it('a number is taken with a comma and with a point, and stored alike', async t => {
        for( const name of ['Comma', 'Rows'] ) {
            const operator = await Operator.open(t, name);

            assert.equal(operator.engine.getApplicationInfo().decimalMarkIsComma, name === 'Comma', name);

            await operator.fill({
                ROW_ID: 1, P_NAME: '', 'C_NAME[1]': 'RICE', 'C_AREA[1]': '7,5', 'C_NAME[2]': 'CORN', 'C_AREA[2]': '7.5', 'C_NAME[3]': 'BEANS', 'C_AREA[3]': 7.5
            });

            // the page puts the comma into what it shows; the engine has a point in both
            await operator.goTo('C_AREA', 1);
            assert.deepEqual([operator.field.dataBuffer.trim(), operator.field.numericValue], ['7.5', 7.5], name);

            await operator.goTo('C_NAME', 4);
            assert.equal(await operator.fill({ 'C_NAME[4]': '' }), null);
            assert.deepEqual(( await operator.stored() ).crops_rec.map(({ c_name, c_area }) => [c_name, c_area]), [['RICE', 7.5], ['CORN', 7.5], ['BEANS', 7.5]], name);
        }
    });

    it('the page is told what runs from the right to the left', async t => {
        const directions = async name => {
            const operator = await Operator.open(t, name);

            await operator.fill({ ROW_ID: 1 });

            return {
                rosters: operator.forms.flatMap(form => form.rosters.map(roster => roster.rightToLeft)),
                font: !!operator.formField('P_NAME').font.isArabic,
                field: operator.field.isArabic,
                // (an Arabic letter has no box of its own, because it is joined to the next one)
                tickmarks: operator.field.tickmarks
            };
        };

        assert.deepEqual(await directions('Comma'), { rosters: [true, true], font: true, field: true, tickmarks: false });
        assert.deepEqual(await directions('Rows'), { rosters: [false, false], font: false, field: false, tickmarks: true });
    });
});


describe('Each kind of field', needsTheEngine, () => {
    // a value for each field of the form, as the page gives it
    const VALUES = {
        KIND_ID: 1, D_NUM: 20200610, D_ALPHA: '10062020', D_SHORT: 10620, D_BLANKS: 1062020, D_MONTH: 62020, S_AGE: 30, S_TEMP: '-9,7',
        C_GOODS: { selected: [0, 2] }, T_AGREE: { selected: [0] }, L_DROP: { selected: [1] }, L_COMBO: 12,
        T_UPPER: 'äöü', T_MEMO: 'one\ntwo Áé日本', WHAT: 15, RESULT: 'the end'
    };

    it('takes a number, a text, nothing and what has been chosen, and makes of it what is stored', async t => {
        // for each field: what the page gives, and what the engine has then
        const tries = {
            // a number of two digits, with a zero in front
            KIND_ID: [[1, '01'], ['1', '01'], [' 1 ', '01'], ['01', '01'], [null, ''], [12, '12'], ['', ''], ['  ', '']],

            // the dates are numbers or texts, and their numbers can begin with a zero or a blank
            D_NUM: [[20200610, '20200610'], ['20200610', '20200610'], [null, '']],
            D_ALPHA: [['10062020', '10062020'], [10062020, '10062020'], [null, '']],
            D_SHORT: [[10620, '010620'], ['010620', '010620']],
            D_BLANKS: [[1062020, ' 1062020'], ['01062020', ' 1062020']],
            D_MONTH: [[62020, '062020'], ['062020', '062020']],

            S_AGE: [[0, '  0'], ['120', '120'], [null, '']],
            S_TEMP: [[20.5, ' 20.5'], ['20.5', ' 20.5'], ['20,5', ' 20.5'], ['-9.7', ' -9.7'], ['.5', '  0.5'], [20, ' 20.0'], [null, '']],

            // the page says which of the responses are chosen; the order in which that happened does not matter
            C_GOODS: [['AC', 'AC'], [{ selected: [2, 0] }, 'AC'], [{ selected: [1] }, 'B'], [{ selected: [] }, ''], [null, '']],
            T_AGREE: [[1, '1'], [{ selected: [] }, ''], [{ selected: [0] }, '1'], [null, '']],
            L_DROP: [[1, '1'], [{ selected: [1] }, '2'], [{ selectedIndex: 0 }, '1'], [{ selectedIndex: null }, '']],

            // a number can be typed here, or one of the responses chosen
            L_COMBO: [[12, ' 12'], [{ selected: [1] }, ' 99'], ['7', '  7'], [null, '']],

            T_UPPER: [['abc', 'ABC'], ['äöü', 'ÄÖÜ'], [12, '12'], ['a\nb', 'A B'], [null, '']],
            T_MEMO: [['one\ntwo', 'one\ntwo'], ['one\r\ntwo', 'one\ntwo'], ['Áé日本', 'Áé日本'], [' in', ' in'], [null, '']],
            WHAT: [[15, '15'], ['5', ' 5']],
            RESULT: [['the end', 'the end']]
        };

        const operator = await Operator.open(t, 'Kinds');

        await operator.fill(VALUES, () => {
            const { name } = operator.field;

            for( const [value, expected] of tries[name] ) {
                operator.engine.setFieldValue(value);
                assert.equal(operator.field.dataBuffer.trimEnd(), expected, `${name}: ${JSON.stringify(value)}`);
            }

            delete tries[name];
        });

        assert.deepEqual(tries, { }, 'these fields were not reached');
    });

    it('has a number when the operator has entered 0, and none when nothing has been entered', async t => {
        const operator = await Operator.open(t, 'Kinds');
        const numberOf = value => {
            operator.engine.setFieldValue(value);

            return operator.field.numericValue;
        };

        // (by this the page shows a 0, and an empty box or a slider without a value)
        assert.deepEqual([0, 12, null].map(numberOf), [0, 12, undefined]);
    });

    it('refuses what cannot be its value, and keeps what it has', async t => {
        const operator = await Operator.open(t, 'Kinds');

        const wrong = {
            KIND_ID: [['x', `'x' is not a number, so it cannot be the value of KIND_ID.`], ['1x', `'1x' is not a number, so it cannot be the value of KIND_ID.`],
                      [{ selected: [0] }, 'KIND_ID is not entered by choosing a response.'], [true, 'The value given for KIND_ID is not a number or a text.'],
                      [[1], 'The value given for KIND_ID is not a number or a text.'],
                      // a number of two digits
                      [100, 'The number does not fit in KIND_ID.'], ['100', 'The number does not fit in KIND_ID.'], [-10, 'The number does not fit in KIND_ID.']],

            // three digits and one behind the point (999.96 would be 1000.0)
            S_TEMP: [[1000, 'The number does not fit in S_TEMP.'], ['-100', 'The number does not fit in S_TEMP.'], [999.96, 'The number does not fit in S_TEMP.']],
            C_GOODS: [[{ selected: [4] }, 'C_GOODS does not have the response that was chosen.'],
                      [{ selected: [-1] }, 'C_GOODS does not have the response that was chosen.'],
                      [{ selected: ['A'] }, 'C_GOODS does not have the response that was chosen.'],
                      [{ selected: [0.5] }, 'C_GOODS does not have the response that was chosen.']],
            L_DROP: [[{ selectedIndex: 2 }, 'L_DROP does not have the response that was chosen.']]
        };

        await operator.fill(VALUES, async () => {
            const { name } = operator.field;

            if( !( name in wrong ) )
                return;

            operator.engine.setFieldValue(1);
            const before = operator.field.dataBuffer;

            for( const [value, message] of wrong[name] ) {
                const isMessage = error => error.name === 'CSProEngineError' && error.message === message && !error.unexpected;

                assert.throws(() => operator.engine.setFieldValue(value), isMessage, `${name}: ${JSON.stringify(value)}`);

                // the Enter key says the same, and stays at the field
                await assert.rejects(operator.session.command('setFieldValueAndAdvance', value), isMessage, `${name} with Enter: ${JSON.stringify(value)}`);
                assert.equal(operator.field.name, name);
                assert.equal(operator.field.dataBuffer, before, `${name} after ${JSON.stringify(value)}`);
            }

            delete wrong[name];
        });

        assert.deepEqual(wrong, { }, 'these fields were not reached');
        assert.equal(operator.session.failure, null);
    });

    it('does not take more choices than fit into the field', async t => {
        const operator = await Operator.open(t, 'Kinds');

        await operator.fill(VALUES, () => {
            if( operator.field.name !== 'C_GOODS' )
                return;

            // four responses with a letter each, for a text of three letters
            assert.deepEqual([operator.field.responses.length, operator.field.alphaLength, operator.field.maxCheckboxSelections], [4, 3, 3]);

            operator.engine.setFieldValue({ selected: [0, 1, 2, 3] });
            assert.deepEqual([operator.field.alphaValue, operator.field.selectedResponses], ['ABC', [0, 1, 2]]);
        });

        assert.equal(operator.at, null);
    });

    it('tells the page what it needs to know to show it', async t => {
        const operator = await Operator.open(t, 'Kinds');
        const seen = { };

        /** The properties of the field that are named, in one text. */
        const say = (...properties) => properties.map(property => JSON.stringify(operator.field[property])).join(' ');

        await operator.fill(VALUES, () => {
            const { name, captureTypeName, isNumeric } = operator.field;

            seen[name] = [captureTypeName, isNumeric ? say('integerPartLength', 'fractionalPartLength') : say('alphaLength', 'isUpperCase', 'isMultiline')];

            if( captureTypeName === 'Date' )
                seen[name].push(operator.field.dateFormat);

            else if( captureTypeName === 'Slider' )
                seen[name].push(say('sliderMinValue', 'sliderMaxValue', 'sliderStep'));

            else if( operator.field.responses )
                seen[name].push(operator.field.responses.map(({ code, label, isDiscrete }) => `${code}${isDiscrete ? '' : ' (from, to)'}: ${label}`).join('; '));
        });

        assert.deepEqual(seen, {
            KIND_ID: ['TextBox', '2 0'],
            D_NUM: ['Date', '8 0', 'yyyyMMdd'],
            D_ALPHA: ['Date', '8 false false', 'ddMMyyyy'],
            D_SHORT: ['Date', '6 0', 'ddMMyy'],
            D_BLANKS: ['Date', '8 0', 'ddMMyyyy'],
            D_MONTH: ['Date', '6 0', 'MMyyyy'],
            S_AGE: ['Slider', '3 0', '0 120 1'],
            S_TEMP: ['Slider', '3 1', '-10 45.5 0.1'],
            C_GOODS: ['CheckBox', '3 false false', 'A: Radio; B: Bicycle; C: Car; D: Boat'],
            T_AGREE: ['ToggleButton', '1 0', '1: I agree'],

            // (the form has a drop down list; the engine shows a few responses as buttons)
            L_DROP: ['RadioButton', '1 0', '1: Yes; 2: No'],
            L_COMBO: ['ComboBox', '3 0', '0 - 97 (from, to): Years; 99: Unknown'],
            T_UPPER: ['TextBox', '10 true false'],
            T_MEMO: ['TextBox', '120 false true'],
            WHAT: ['TextBox', '2 0'],
            RESULT: ['TextBox', '60 false false']
        });
    });

    it('says which of its responses is chosen, also when the value was typed', async t => {
        const operator = await Operator.open(t, 'Kinds');
        const chosen = value => {
            operator.engine.setFieldValue(value);
            return [operator.field.selectedResponses, operator.field.selectedIndex];
        };

        await operator.fill(VALUES, () => {
            if( operator.field.name === 'L_COMBO' ) {
                assert.deepEqual(chosen(12), [[0], 0], '12 is one of the years');
                assert.deepEqual(chosen(99), [[1], 1]);
                assert.deepEqual(chosen(98), [[], -1], '98 is none of them');
                assert.deepEqual(chosen(null), [[], -1]);
            }

            else if( operator.field.name === 'C_GOODS' ) {
                assert.deepEqual(chosen('CA')[0], [0, 2]);
                assert.deepEqual(chosen('')[0], []);
            }
        });

        assert.equal(operator.at, null);
    });

    it('has the same value at the next visit', async t => {
        const first = await Operator.open(t, 'Kinds', { database: memoryDatabase() });

        assert.equal(await first.fill(VALUES), null);

        const next = await first.comeBack({ starts: false });

        assert.equal(await next.modify('01'), 'KIND_ID[1]');
        assert.deepEqual(next.values(), {
            KIND_ID: '01', D_NUM: '20200610', D_ALPHA: '10062020', D_SHORT: '010620', D_BLANKS: '1062020', D_MONTH: '062020', S_AGE: '30', S_TEMP: '-9.7',
            C_GOODS: 'AC', T_AGREE: '1', L_DROP: '2', L_COMBO: '12', T_UPPER: 'ÄÖÜ', T_MEMO: 'one\ntwo Áé日本', WHAT: '15', RESULT: 'the end'
        });

        // the data file has numbers for the numbers, and texts for the texts
        const [{ d_num, d_alpha, d_blanks, s_temp, c_goods, t_agree, t_memo }] = ( await next.stored() ).kinds_rec;

        assert.deepEqual({ d_num, d_alpha, d_blanks, s_temp, c_goods, t_agree, t_memo },
                         { d_num: 20200610, d_alpha: '10062020', d_blanks: 1062020, s_temp: -9.7, c_goods: 'AC', t_agree: 1, t_memo: 'one\ntwo Áé日本' });
    });
});


describe('A case that is saved before its end', needsTheEngine, () => {
    const partial = operator => operator.cases().map(({ key, isPartial }) => [key, isPartial]);

    it('logic saves it, and at the next visit the operator goes on where that was', async t => {
        const first = await Operator.open(t, 'Props', { database: memoryDatabase() });

        // (logic saves the case when the age has been entered and the province is 92)
        await first.fill({ PROV: 92, HOUSE: 1, HEAD: 'ANA' });
        assert.deepEqual(partial(first), []);

        await first.fill({ AGE: 34 });
        assert.deepEqual(partial(first), [['92001', true]]);
        assert.deepEqual(first.asked(), [], 'the operator has nothing to do with it');

        // what is entered after that is not in the data file
        await first.fill({ P_LINE: 1, P_NAME: 'ANA' });
        assert.deepEqual(( await first.stored() ).person_rec, []);

        const next = await first.comeBack({ starts: false, answers: { modalDialog: () => YES } });

        assert.equal(await next.modify('92001'), 'AGE[1]');
        assert.deepEqual(next.questions(), ['This is a partially saved case. Do you want to go to the last position?']);
        assert.deepEqual([next.values().HEAD, next.values().AGE], ['ANA', '34']);

        // the case comes to its end, and is a complete one then
        await next.fill({ AGE: 35, P_LINE: 1, P_NAME: 'ANA', P_AGE: 34, 'P_LINE[2]': 2, 'P_NAME[2]': '', PL_NAME: '' });
        assert.deepEqual(partial(next), [['92001', false]]);
        assert.deepEqual(( await next.stored() ).head_rec.map(({ age }) => age), [35]);
    });

    it('it is opened at its beginning when the operator wants that', async t => {
        const operator = await Operator.open(t, 'Props', { answers: { modalDialog: () => NO } });

        await operator.fill({ PROV: 92, HOUSE: 1, HEAD: 'ANA', AGE: 34 });

        // (the province is persistent, so the house is the first that is asked for)
        assert.equal(await operator.modify('92001'), 'HOUSE[1]');
        assert.equal(operator.values().AGE, '34');
    });

    it('it is saved by itself after a minute, where the application says so', async t => {
        // the engine reads the clock of the browser, which goes faster here
        const now = Date.now.bind(Date);
        let minutes = 0;

        t.mock.method(Date, 'now', () => now() + minutes * 60000);

        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA' });

        minutes = 0.5;
        await operator.fill({ AGE: 34 });
        assert.deepEqual(partial(operator), [], 'the minute is not over yet');
        assert.equal(operator.engine.getState().caseModified, true);

        minutes = 1.1;
        await operator.fill({ P_LINE: 1 });
        assert.deepEqual(partial(operator), [['03001', true]]);
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ head, age }) => [head, age]), [['ANA', 34]]);
        assert.equal(operator.engine.getState().caseModified, false);
        assert.deepEqual(operator.asked(), [], 'the operator is not told');

        // the next minute begins with that
        const names = async () => ( await operator.stored() ).person_rec.map(({ p_name }) => p_name);

        await operator.fill({ P_NAME: 'ANA' });
        assert.deepEqual(await names(), [''], 'the person has a number so far, and nothing is saved again yet');

        minutes = 2.3;
        await operator.fill({ P_AGE: 34 });
        assert.equal(( await names() )[0], 'ANA');

        // where the application does not say so, nothing is saved before the end
        const other = await Operator.open(t, 'Props');

        await other.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA' });
        minutes += 10;
        await other.fill({ AGE: 34, P_LINE: 1 });
        assert.deepEqual(partial(other), []);
    });

    it('the page is told when logic saves it, or the application by itself: the case is in the list then', async t => {
        const now = Date.now.bind(Date);
        let minutes = 0;

        t.mock.method(Date, 'now', () => now() + minutes * 60000);

        const told = operator => operator.ui.noticesOfType('partialSave').length;
        const byLogic = await Operator.open(t, 'Props');

        await byLogic.fill({ PROV: 92, HOUSE: 1, HEAD: 'ANA' });
        assert.equal(told(byLogic), 0);

        await byLogic.fill({ AGE: 34 });
        assert.equal(told(byLogic), 1);
        assert.deepEqual(partial(byLogic), [['92001', true]]);

        const byItself = await Operator.open(t, 'Order');

        await byItself.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34 });
        assert.equal(told(byItself), 0);

        minutes = 1.1;
        await byItself.fill({ P_LINE: 1 });
        assert.equal(told(byItself), 1);
        assert.deepEqual(partial(byItself), [['03001', true]]);
    });
});


describe('What the engine tells the page', {
    skip: !fs.existsSync(path.join(repositoryDirectory, 'wasm', 'src')) && 'the sources of the engine in the browser are not here (wasm/src)'
}, () => {
    const readSource = name => fs.readFileSync(path.join(repositoryDirectory, 'wasm', 'src', name), 'utf8');

    /** All words in the source of the page: of index.js of the view, and of the modules that are loaded with it. */
    function readWordsOfPage() {
        const modules = new Map;

        const visit = file => {
            // (a comment can have an address too, one that leads nowhere)
            if( modules.has(file) || !fs.existsSync(file) )
                return;

            const source = fs.readFileSync(file, 'utf8');

            modules.set(file, source);

            for( const [, address] of source.matchAll(/(?:from|import)\s*\(?\s*['"](\.{0,2}\/[^'"]+\.js)['"]/g) )
                visit(address.startsWith('/') ? path.join(repositoryDirectory, 'web', address) : path.join(path.dirname(file), address));
        };

        visit(path.join(repositoryDirectory, 'web', 'components', 'csentry-mfc-view', 'index.js'));
        assert.ok(modules.size > 15, `only ${modules.size} modules of the page were found`);

        return new Set([...modules.values()].flatMap(source => source.match(/\w+/g)));
    }

    /**
     * What the page has an answer to: the requests, and the notices, that its methods for them tell apart. (It says little that
     * a word is somewhere in the source: partialSave is a notice of the engine, and a command of the menus as well.)
     */
    function readAnswered() {
        const answered = { request: new Set, notify: new Set };

        for( const name of ['components/csentry-mfc-view/index.js', 'engine/cspro-engine.js', 'engine/web-views.js'] ) {
            const source = fs.readFileSync(path.join(repositoryDirectory, 'web', name), 'utf8');

            for( const [, method, body] of source.matchAll(/^    (?:async )?_?(request|notify)\(type, payload\) \{([\s\S]*?)^    \}/gm) )
                for( const [, inSwitch, inQuestion] of body.matchAll(/\bcase '(\w+)':|\btype === '(\w+)'/g) )
                    answered[method].add(inSwitch ?? inQuestion);
        }

        return answered;
    }

    let words = null;

    /** Which of the names are nowhere in the source of the page. */
    const unreadOf = names => {
        words ??= readWordsOfPage();

        return [...new Set(names)].filter(name => !words.has(name)).sort();
    };

    // What the page does not read, and why. A name that is missing here may be something that the operator does not get to
    // see: a help text, a decimal comma, the direction of a roster. Whoever adds a name to it says why the page can do without.
    const LEFT_OUT = [
        ['the page has it from somewhere else', [
            'applicationLoaded', 'success', 'stopCode',                                // the session, and getStopCode
            'currentFieldName', 'currentFieldSymbol', 'currentFormIndex', 'formName',  // the page of the field (getCurrentPage) has them too
            'ids', 'applicationName', 'boxType', 'imageFilename',                      // key, label, boxTypeStr, imageUrl
            'useOccurrenceLabels',                                                     // stubTexts has the labels
            'blockQuestionTextUrl', 'blockHelpTextUrl'                                 // the texts of the block are part of those of the field
        ]],
        ['what follows from it comes from the engine: the commands that are possible, the plus key', [
            'isSystemControlled', 'pathOn', 'allowsPartialSave'
        ]],
        ['the engine does it itself: the next case, the case that a start file names, its questions, its messages, the values with their zeros, the responses of a combo box', [
            'autoAdd', 'startKey', 'showEndCaseMessage', 'showErrorMessageNumbers', 'languages', 'zeroFill', 'comboBoxShowOnlyDiscreteValues'
        ]],
        ['CSEntry shows it on Android only, where it shows one field at a time', [
            'blockName', 'blockLabel', 'occurrenceLabel', 'showFieldLabels'
        ]],
        ['CSEntry goes by it on Android only; on Windows each field says whether a choice waits for the Enter key (requireEnter)', [
            'autoAdvanceOnSelection'
        ]],
        ['the page draws rosters and texts as large as their contents need', [
            'colWidth', 'fieldRowHeight', 'headingRowHeight', 'stubColWidth', 'offsetX', 'offsetY', 'textWidth', 'textHeight'
        ]],
        ['names and paths that no operator needs', [
            'applicationPath', 'dictionaryName', 'itemName'
        ]],
        ['CSEntry on Windows moves with the arrow keys in such a roster, as in a table; the page does not', [
            'freeMovement', 'freeMovementMode'
        ]]
    ];

    it('the page reads it, or it is known why not', () => {
        const names = [...readSource('EngineJson.cpp').matchAll(/\b(?:Write|Key|BeginObject|BeginArray|WriteFont)\((?:json_writer, )?"(\w+)"/g)].map(([, name]) => name);
        const leftOut = LEFT_OUT.flatMap(([, group]) => group);

        assert.ok(new Set(names).size > 150, `this test does not understand EngineJson.cpp any more: it found ${names.length} names`);
        assert.deepEqual(unreadOf(names).filter(name => !leftOut.includes(name)), [],
                         'the engine tells the page these things and no module of the page has a use for them');

        // the list is to be true: it has no name that the engine does not write, and none that the page reads
        assert.deepEqual(leftOut.filter(name => !names.includes(name)), [], 'the engine does not tell these things any more');
        assert.deepEqual(leftOut.filter(name => !unreadOf([name]).length), [], 'the page reads these things after all');
    });

    const readQuestions = () => ['WebApplicationInterface.cpp', 'WebActionInvoker.cpp', 'WebUserbar.cpp', 'WebUserbar.h'].map(readSource).join('\n');

    it('the page has an answer to each request, and something to do with each notice', () => {
        const NOT_ANSWERED = {
            Request: [],
            Notify: [
                'storeCredential', 'retrieveCredential',  // passwords and tokens of logic are not kept between visits
                'clipboardGetText'                        // a browser gives a page this text only when the page can wait for it
            ]
        };

        const sources = readQuestions();
        const answered = readAnswered();

        for( const [way, method] of [['Request', 'request'], ['Notify', 'notify']] ) {
            const kinds = [...new Set([...sources.matchAll(new RegExp(`\\bHost::${way}\\("(\\w+)"`, 'g'))].map(([, kind]) => kind))];
            const unanswered = kinds.filter(kind => !answered[method].has(kind));

            assert.ok(kinds.length > 14 && answered[method].size > 14,
                      `this test does not understand the sources any more: ${kinds.length} kinds in those of the engine, ${answered[method].size} in those of the page`);
            assert.deepEqual(unanswered.filter(kind => !NOT_ANSWERED[way].includes(kind)), [], `${method}: the engine sends these, and nobody in the page listens`);
            assert.deepEqual(NOT_ANSWERED[way].filter(kind => !unanswered.includes(kind)), [], `${method}: these are answered after all, or not sent any more`);
        }
    });

    it('the page reads all that comes with them', () => {
        const leftOut = [
            'wifi', 'mobile',  // the browser only says whether there is a network
            'modal'            // the page shows one window at a time
        ];

        const names = [...readQuestions().matchAll(/\bAdd(?:Text)?\("(\w+)"/g)].map(([, name]) => name);

        assert.ok(names.length > 40, `this test does not understand the sources any more: it found ${names.length} names`);
        assert.deepEqual(unreadOf(names).filter(name => !leftOut.includes(name)), []);
    });
});
