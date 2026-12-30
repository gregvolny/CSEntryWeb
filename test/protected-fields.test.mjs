// A field that the operator cannot enter, when it has no value yet: the engine takes that for a mistake of the
// application and ends the program, and the case that is open would be lost since its last save. Where an
// operator gets there without any mistake of the application, the case goes on (wasm/src/ProtectedFields.cpp).
//
//   Numbers   the lines of a roster are numbered by the engine
//   Order     the operator controls the application; logic computes TWICE from AGE
//   Choices   in the case number 3 logic forgets the protected field CH_AGAIN

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { nodesOf, Operator, YES } from './helpers/entry.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const TWO_PERSONS = { HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34, 'P_NAME[2]': '' };

describe('A protected field that has no value yet', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 }, () => {
    /** Goes to a field; the engine must not have ended, nor asked anything. */
    const goTo = async (operator, field, occurrence) => {
        const at = await operator.goTo(field, occurrence);

        assert.equal(operator.session.failure, null);
        assert.deepEqual(operator.questions(), []);

        return at;
    };

    it('the number of a line that does not exist: the operator gets to the last line that does, as from its other fields', async t => {
        for( const modifies of [false, true] ) {
            const operator = await Operator.open(t, 'Numbers', { answers: { modalDialog: () => YES } });

            await operator.fill(TWO_PERSONS);
            assert.equal(operator.at, 'PL_LINE[1]');

            // (with a complete case it is the same)
            if( modifies ) {
                await operator.fill({ PL_LINE: 1, PL_NAME: '' });
                await operator.modify('001');
                await operator.goTo('PL_NAME', 1);
                operator.asked();
            }

            const from = operator.at;
            const lines = operator.roster();

            for( const field of ['P_LINE', 'P_NAME', 'P_AGE'] ) for( const occurrence of [3, 4] ) {
                assert.equal(await goTo(operator, field, occurrence), 'P_NAME[2]', `${field} ${occurrence} from ${from}`);
                assert.deepEqual(operator.roster(), lines, 'there is no other line now');
                await operator.goTo(...from.split(/[[\]]/).map((part, index) => index ? Number(part) : part));
                assert.equal(operator.at, from);
            }

            // a line that the form has no room for
            assert.equal(await goTo(operator, 'P_LINE', 9), from);
        }
    });

    it('a line that exists: the operator gets to the field after its number', async t => {
        const operator = await Operator.open(t, 'Numbers');

        await operator.fill(TWO_PERSONS);
        assert.equal(await goTo(operator, 'P_LINE', 1), 'P_NAME[1]');
        assert.equal(await goTo(operator, 'P_LINE', 2), 'P_NAME[2]');

        // from the case tree
        await operator.goTo('PL_LINE', 1);
        assert.deepEqual(nodesOf(operator.engine.getCaseTree())['P_LINE[2]'].index, [2, 0, 0]);
        assert.equal(await operator.run('goToField', operator.symbol('P_LINE'), 2, 0, 0), 'P_NAME[2]');
    });

    it('the next line, on the way forward: it gets its number', async t => {
        const operator = await Operator.open(t, 'Numbers');

        await operator.fill({ HOUSE: 1, SEX: 1, KIDS: 0, STRICT: 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34, 'P_NAME[2]': 'BIA' });
        assert.equal(await operator.session.command('setFieldValue', 30) && operator.at, 'P_AGE[2]');
        assert.equal(await goTo(operator, 'P_LINE', 3), 'P_NAME[3]');
        assert.deepEqual(operator.roster(), ['1 ANA 34 ANA', '2 BIA 30 BIA', '3']);
    });

    it('the operator controls the application and has left out what the value comes from: the case goes on', async t => {
        const database = memoryDatabase();
        const operator = await Operator.open(t, 'Order', { database });

        // at once, before anything has been entered; with a click, and from the case tree
        assert.equal(operator.formField('TWICE').isProtected, true);
        assert.equal(await goTo(operator, 'TWICE'), 'P_LINE[1]');
        await operator.goTo('PROV');
        assert.equal(await operator.run('goToField', operator.symbol('TWICE'), 0, 0, 0), 'P_LINE[1]');
        assert.equal(operator.session.failure, null);

        await operator.goTo('PROV');
        await operator.fill({ PROV: 1, HOUSE: 2, HEAD: 'ANA' });
        assert.equal(operator.at, 'AGE[1]');
        assert.equal(await goTo(operator, 'TWICE'), 'P_LINE[1]');
        assert.equal(operator.values().TWICE, '');

        // the case can be stored like that
        await operator.run('partialSave');
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ age, twice }) => [age, twice]), [[null, null]]);

        // and is opened again, where the operator goes on
        const again = await operator.comeBack({ starts: false, answers: { modalDialog: () => YES } });

        assert.equal(await again.modify('01002'), 'P_LINE[1]');
        assert.equal(again.session.failure, null);
        await again.goTo('AGE');
        assert.equal(await again.fill({ AGE: 34 }), 'P_LINE[1]');
        assert.equal(again.values().TWICE, '68');
    });

    it('a value that is typed and not yet taken counts: the field is computed from it', async t => {
        const operator = await Operator.open(t, 'Order');

        await operator.fill({ PROV: 1, HOUSE: 2, HEAD: 'ANA' });
        await operator.session.command('setFieldValue', 34);
        assert.equal(await goTo(operator, 'TWICE'), 'P_LINE[1]');
        assert.equal(operator.values().TWICE, '68');
    });

    it('a field that is not there is refused, and the case goes on', async t => {
        const operator = await Operator.open(t, 'Order');

        for( const symbol of [0, -1, 1000000] ) {
            await assert.rejects(operator.run('moveToField', symbol, 1), error => error.unexpected === false && error.message === `There is no field ${symbol}.`);
            await assert.rejects(operator.run('goToField', symbol, 1, 0, 0), error => error.unexpected === false && error.message === `There is no field ${symbol}.`);
        }

        assert.equal(operator.at, 'PROV[1]');
        assert.equal(await operator.fill({ PROV: 1 }), 'HOUSE[1]');
    });

    it('where the application leads, a protected field that logic has forgotten is told, as in CSEntry', async t => {
        const operator = await Operator.open(t, 'Choices', { answers: { modalDialog: () => YES } });

        // (the other cases have it)
        await operator.fill({ CH_ID: 1 });
        assert.equal(operator.values().CH_AGAIN, '01');
        await operator.nextCase();
        operator.asked();

        await assert.rejects(operator.fill({ CH_ID: 3 }));
        assert.match(operator.questions()[0], /protected field CH_AGAIN is out of range/);
        assert.notEqual(operator.session.failure, null);
        assert.equal(operator.ui.failures.splice(0).length, 1, 'the page is told, and starts another engine');
    });
});
