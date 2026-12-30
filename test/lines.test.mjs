// What logic and a field of the form do with the lines of a roster, and what else only the application
// Lines of test/fixtures does: a value that lasts from case to case, letters that logic makes small and
// large, the size of the window, a button that moves the case. (The operator leads in it.) And what becomes
// of lines that the operator inserts or sorts where logic ends the roster at an empty name (Numbers).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { nodesOf, Operator, YES } from './helpers/entry.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/** A roster as the page gets it, with its lines as texts: "SALT 12". */
function rosterOf(operator, name) {
    const { rows, ...roster } = operator.engine.getFieldValues(-1).rosters.find(roster => roster.name === name);

    return { ...roster, lines: rows.map(({ fields }) => fields.map(({ value }) => value.trim()).join(' ').trim()) };
}

const goodsOf = operator => rosterOf(operator, 'GOODS_REC_ROSTER');
const personsOf = operator => rosterOf(operator, 'PERSON_REC_ROSTER');

/** Enters a case up to the number of goods: its persons are given by their names, and are 30 years old. */
async function enterPersons(operator, id, ...names) {
    await operator.fill({ LN_ID: id, NAME: 'ANNA' });

    for( const [index, name] of names.entries() )
        await operator.fill({ [`P_NAME[${index + 1}]`]: name, [`P_AGE[${index + 1}]`]: 30 });

    assert.equal(await operator.run('endGroup'), 'GOODS[1]');
}


describe('The lines of a roster', needsTheEngine, () => {
    it('are as many as a field says', async t => {
        const operator = await Operator.open(t, 'Lines');

        await enterPersons(operator, 1, 'EVA');
        assert.deepEqual([goodsOf(operator).possibleOccurrences, goodsOf(operator).maxOccurrences], [5, 5], 'the field says nothing yet');
        assert.deepEqual([personsOf(operator).possibleOccurrences, personsOf(operator).maxOccurrences], [4, 4], 'no field says anything about the persons');

        assert.equal(await operator.fill({ GOODS: 2 }), 'G_NAME[1]');
        assert.equal(goodsOf(operator).possibleOccurrences, 2);

        // after the second one there is no other one
        assert.equal(await operator.fill({ G_NAME: 'BREAD', G_PRICE: 3, 'G_NAME[2]': 'RICE', 'G_PRICE[2]': 5 }), 'LAST[1]');

        // the operator corrects the number: what is in the second line stays, but it is no line of this case any more
        await operator.goTo('GOODS');
        assert.equal(await operator.fill({ GOODS: 1 }), 'G_NAME[1]');
        assert.equal(goodsOf(operator).possibleOccurrences, 1);
        assert.equal(await operator.fill({ G_NAME: 'BREAD', G_PRICE: 3 }), 'LAST[1]');

        await operator.goTo('GOODS');
        assert.equal(await operator.fill({ GOODS: 2 }), 'G_NAME[1]');
        assert.deepEqual(goodsOf(operator).lines, ['BREAD 3', 'RICE 5']);
    });

    it('that logic has filled in are there before the operator comes to them', async t => {
        const operator = await Operator.open(t, 'Lines');

        // as many as there can be, or fewer: the last one has something in it
        for( const [id, goods, lines] of [[1, 5, ['', '', '', '', 'SALT 12']], [2, 4, ['', '', '', 'SALT 12']]] ) {
            await enterPersons(operator, id);
            assert.deepEqual(goodsOf(operator).lines, []);

            assert.equal(await operator.fill({ GOODS: goods }), 'G_NAME[1]');
            assert.deepEqual(goodsOf(operator).lines, lines);

            // (the case is at the first one all the same, and nothing but that has been entered)
            assert.deepEqual([goodsOf(operator).currentOccurrence, goodsOf(operator).dataOccurrences], [1, 1]);

            assert.equal(await operator.fill({ G_NAME: 'BREAD', G_PRICE: 3 }), 'G_NAME[2]');
            assert.deepEqual(goodsOf(operator).lines, ['BREAD 3', ...lines.slice(1)]);

            await operator.run('endGroup');
            await operator.fill({ LAST: 1 });
            await operator.nextCase();
        }
    });

    it('are called what logic calls them, until the case ends', async t => {
        const operator = await Operator.open(t, 'Lines');
        const numbers = ['1', '2', '3', '4', '5'];

        await enterPersons(operator, 1);
        assert.deepEqual(goodsOf(operator).stubTexts, numbers);

        // (an empty text is one too)
        await operator.fill({ GOODS: 3 });
        assert.deepEqual(goodsOf(operator).stubTexts, ['Bread', '', '3', '4', '5']);
        assert.equal(nodesOf(operator.engine.getCaseTree())['GOODS_REC_ROSTER[1]'].label, 'Bread');

        // what the designer wrote is something else, and stays
        const roster = operator.forms.flatMap(form => form.rosters).find(({ name }) => name === 'GOODS_REC_ROSTER');

        assert.equal(roster.stubTexts.length, 5);

        await operator.run('endGroup');
        await operator.fill({ LAST: 1 });
        await operator.nextCase();
        assert.deepEqual(goodsOf(operator).stubTexts, numbers);
    });

    it('are called again what the dictionary calls them, in the language of now, when the next case begins', async t => {
        const operator = await Operator.open(t, 'Labels', { answers: { modalDialog: () => YES } });
        const english = [['First', 'Second', 'Third'], ['Reading', 'Writing', 'Counting']];
        const french = [['Premier', 'Deuxième', 'Troisième'], ['Lecture', 'Écriture', 'Calcul']];

        // (one roster repeats a record, and the other an item)
        const lines = () => ['PERSON_REC_ROSTER', 'SCORE_ROSTER'].map(name => rosterOf(operator, name).stubTexts);
        const withName = (labels, name) => labels.map(([first, , third], index) => [first, index === 0 ? `[${name}]` : `<${name}>`, third]);

        const cases = [
            { id: 1, name: 'ANNA', language: 1, before: english, after: withName(english, 'ANNA') },
            { id: 2, name: 'BERTA', language: 2, before: english, after: french },
            { id: 3, name: 'CLARA', language: 2, before: french, after: withName(french, 'CLARA') },
            { id: 4, name: 'DORA', language: 1, before: french, after: english },
            { id: 5, name: '', language: 1, before: english, after: english }
        ];

        for( const { id, name, language, before, after } of cases ) {
            await operator.fill({ LB_ID: id });
            assert.deepEqual(lines(), before, `case ${id} begins`);

            await operator.fill({ NAME: name });
            assert.deepEqual(lines(), ( name === '' ) ? before : withName(before, name), `case ${id}: the name`);

            // (what logic has said is said in the language of then)
            await operator.fill({ TONGUE: language });
            assert.deepEqual(lines(), after, `case ${id}: the language`);

            assert.equal(await operator.fill({ P_NAME: '', SCORE: 5, 'SCORE[2]': 5, 'SCORE[3]': 5 }), null);
            await operator.nextCase();
        }
    });

    it('can be hidden in the tree of the case', async t => {
        const operator = await Operator.open(t, 'Lines');
        const visible = () => Object.entries(nodesOf(operator.engine.getCaseTree())).filter(([name]) => name.startsWith('PERSON_REC_ROSTER[')).map(([, node]) => node.visible);

        await enterPersons(operator, 1, 'EVA', 'GONE', 'BOB');
        assert.deepEqual(visible(), [true, false, true]);
        assert.deepEqual(personsOf(operator).lines, ['1 EVA 30', '2 GONE 30', '3 BOB 30'], 'in the roster it stays');

        await operator.fill({ GOODS: 1, G_NAME: 'BREAD', G_PRICE: 3, LAST: 1 });
        await operator.nextCase();
        await enterPersons(operator, 2, 'EVA', 'BOB');
        assert.deepEqual(visible(), [true, true]);
    });
});


describe('Lines that the operator inserts or sorts, in a roster that ends at an empty name', needsTheEngine, () => {
    // (the last column shows the name once more)
    const person = (number, name, age) => `${number} ${name} ${age} ${name}`;

    /** The persons of the data file: "1 CID 30". The last line has only its number. */
    const stored = async operator => ( await operator.stored() ).person_rec.map(row => [row.p_line, row.p_name, row.p_age].join(' ').trim());

    /** Goes to the end of the persons, the last of whom has no name, and through the plots to the end of the case. */
    async function finish(operator) {
        while( operator.at?.startsWith('P_') )
            await operator.run('nextField');

        await operator.fill({ PL_LINE: 1, PL_NAME: 'PLOT', 'PL_LINE[2]': 2, 'PL_NAME[2]': '' });
        assert.equal(operator.at, null, 'the case has ended');
    }

    /** A case with CID and ANA, at the third line, which is empty; or the same case, stored and opened again. */
    async function open(t, isStored) {
        const operator = await Operator.open(t, 'Numbers', { answers: { modalDialog: () => YES } });

        await operator.fill({ HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, P_NAME: 'CID', P_AGE: 30, 'P_NAME[2]': 'ANA', 'P_AGE[2]': 31 });
        assert.equal(operator.at, 'P_NAME[3]');

        if( isStored ) {
            await finish(operator);
            assert.equal(await operator.modify('001'), 'HOUSE[1]');
        }

        return operator;
    }

    for( const [kind, isStored] of [['new', false], ['stored', true]] ) {
        it(`all of them stay, also when a line is inserted before the first one, in a ${kind} case`, async t => {
            for( const [line, place] of [[1, 'P_NAME'], [1, 'P_AGE'], [2, 'P_NAME']] ) {
                const operator = await open(t, isStored);
                const what = `${place}[${line}]`;

                await operator.goTo(place, line);
                assert.equal(await operator.run('insertOcc'), `P_NAME[${line}]`, what);

                const persons = [person(1, 'CID', 30), person(2, 'ANA', 31), '3'];

                persons.splice(line - 1, 0, String(line));
                assert.deepEqual(operator.roster(), persons, what);

                await operator.fill({ [`P_NAME[${line}]`]: 'EVA', [`P_AGE[${line}]`]: 5 });
                await finish(operator);

                // (the engine numbers only lines that have no number)
                const expected = ['1 CID 30', '2 ANA 31', '3'];

                expected.splice(line - 1, 0, `${line} EVA 5`);
                assert.deepEqual(await stored(operator), expected, what);
            }
        });

        it(`all of them stay when they are sorted, and the line in which nothing was entered is the last one, in a ${kind} case`, async t => {
            for( const [line, ascending] of [[1, true], [2, true], [3, true], [1, false], [3, false]] ) {
                const operator = await open(t, isStored);
                const what = `line ${line}, ${ascending ? 'ascending' : 'descending'}`;
                const names = ascending ? [['2', 'ANA', '31'], ['1', 'CID', '30']] : [['1', 'CID', '30'], ['2', 'ANA', '31']];

                await operator.goTo('P_NAME', line);
                assert.equal(await operator.run('sortOcc', ascending), `P_NAME[${line}]`, what);
                assert.deepEqual(operator.roster(), [...names.map(values => person(...values)), '3'], what);

                await finish(operator);
                assert.deepEqual(await stored(operator), [...names.map(values => values.join(' ')), '3'], what);
            }
        });
    }
});


describe('A field and a button that end something', needsTheEngine, () => {
    it('the plus key ends the occurrence where "Skip To" is <END>', async t => {
        const operator = await Operator.open(t, 'Lines');

        await operator.fill({ LN_ID: 1, NAME: 'ANNA' });
        assert.deepEqual(operator.page.plusKey, { command: 'nextField' });

        await operator.fill({ P_NAME: 'EVA' });
        assert.deepEqual(operator.page.plusKey, { command: 'endGroupOcc' });

        // (as the page does it: the value first)
        operator.engine.setFieldValue(30);
        assert.equal(await operator.run('endGroupOcc'), 'P_NAME[2]');
        assert.deepEqual(personsOf(operator).lines, ['1 EVA 30', '2']);
        assert.deepEqual(operator.questions(), []);
    });

    it('a button that moves the case: "End Group" looks at the field where the case is then, and that has not been changed', async t => {
        const operator = await Operator.open(t, 'Lines');

        await operator.fill({ LN_ID: 1, NAME: 'ANNA', P_NAME: 'EVA', P_AGE: 30, 'P_NAME[2]': 'BOB' });

        const [button] = operator.engine.getUserbar().items;

        assert.equal(button.text, 'Last');

        operator.engine.setFieldValue(41);
        assert.equal(await operator.run('runUserbarFunction', button.index), 'LAST[1]');

        // (LAST has no value, and must have one: whoever asked for it would have to be told "Out of range")
        await operator.run('endGroup');
        assert.deepEqual(operator.questions().filter(text => /range/i.test(text)), []);

        // a value that was typed in this very field is looked at
        await operator.run('onStop');
        await operator.run('start');
        await operator.fill({ LN_ID: 2, NAME: 'ANNA' });
        await operator.run('runUserbarFunction', button.index);
        assert.equal(operator.at, 'LAST[1]');
        operator.asked();
        operator.engine.setFieldValue(0);
        assert.equal(await operator.run('endGroup'), 'LAST[1]');
        assert.match(operator.questions().join(), /out of range/i);
    });
});


describe('What lasts longer than a field', needsTheEngine, () => {
    it('a saved array: from case to case, and to the next visit', async t => {
        const operator = await Operator.open(t, 'Lines', { database: memoryDatabase() });
        const begin = async id => {
            await operator.fill({ LN_ID: id });
            return operator.values().VISITS;
        };

        assert.equal(await begin(1), '1');
        await operator.run('runUserbarFunction', 0);
        await operator.fill({ LAST: 1 });
        await operator.nextCase();
        assert.equal(await begin(2), '2');

        // (it is stored when the application is closed, as in CSEntry)
        await operator.run('runUserbarFunction', 0);
        await operator.fill({ LAST: 1 });
        await operator.session.command('onStop');
        await operator.session.command('closeApplication');

        const again = await operator.comeBack();

        await again.fill({ LN_ID: 3 });
        assert.equal(again.values().VISITS, '3');
    });

    it('the title of the window is the one that logic has given it', async t => {
        const operator = await Operator.open(t, 'Lines');

        await operator.fill({ LN_ID: 7 });
        assert.deepEqual(operator.ui.notices.filter(({ payload }) => /title/i.test(payload?.name)).map(({ payload }) => payload.value), ['Lines of case 7']);
    });

    it('the size of the window is the one that it has now', async t => {
        const operator = await Operator.open(t, 'Lines', { answers: { 'notify:getMaxDisplaySize': () => ({ width: 1500, height: 900 }) } });

        await operator.fill({ LN_ID: 1 });
        assert.equal(operator.values().WIDE, '1500');

        operator.ui.answers['notify:getMaxDisplaySize'] = () => ({ width: 640, height: 900 });
        await operator.run('runUserbarFunction', 0);
        await operator.fill({ LAST: 1 });
        await operator.nextCase();
        await operator.fill({ LN_ID: 2 });
        assert.equal(operator.values().WIDE, '640');
    });
});


describe('Capital and small letters', needsTheEngine, () => {
    it('are made one for one, and a letter whose capital the engine would garble stays as it is', async t => {
        const operator = await Operator.open(t, 'Lines');
        const names = [
            ['São José', 'SÃO JOSÉ', 'são josé'], ['Ærøskøbing', 'ÆRØSKØBING', 'ærøskøbing'], ['Мария', 'МАРИЯ', 'мария'], ['Ελένη', 'ΕΛΈΝΗ', 'ελένη'],
            ['großmutter', 'GROßMUTTER', 'großmutter'], ['Weiß', 'WEIß', 'weiß'], ['Straße 12', 'STRAßE 12', 'straße 12'],
            ['ÿ', 'Ÿ', 'ÿ'], ['ǆ', 'Ǆ', 'ǆ'], ['ɡɦɪʞ', 'ɡɦɪʞ', 'ɡɦɪʞ'], ['ⱥb', 'ȺB', 'ⱥb'], ['ẞ', 'ẞ', 'ß']
        ];

        await operator.fill({ LN_ID: 1 });

        for( const [typed, large, small] of names ) {
            await operator.goTo('NAME');
            await operator.fill({ NAME: typed });
            assert.deepEqual([operator.values().NAME, operator.values().SMALL], [large, small], typed);
        }
    });
});
