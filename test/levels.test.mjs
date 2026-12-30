// Cases with more than one level, at the engine itself: a household, and for each of its women a node of the second
// level with her children.
//
// The three applications of test/fixtures have the same dictionary and the same forms:
//
//   Levels              the application leads: it asks before each woman whether there is another one
//   LevelsOperator      the operator says when a group, a node or the level ends
//   LevelsIndependent   the second level is independent: a woman can be a case of her own
//
// What matters is that each woman keeps her children, and the household its women, whatever the operator does between
// the first field and the last: that is what the tests look for in the data file.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { nodesOf, Operator, YES } from './helpers/entry.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

const HOUSEHOLD = { HH_ID: 1, HH_HEAD: 'ANA', 'P_NAME[1]': 'ANA', 'P_AGE[1]': 40, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 39 };
const ANA = { W_LINE: 1, W_NAME: 'ANA', 'C_NAME[1]': 'CARLO', 'C_AGE[1]': 10 };
const BIA = { W_LINE: 2, W_NAME: 'BIA', 'C_NAME[1]': 'DORA', 'C_AGE[1]': 5, 'C_NAME[2]': 'EDU', 'C_AGE[2]': 3 };

/**
 * What the data file has: a line for each household and person, and one for each woman with the children of her node.
 * (A line of a roster that was begun, and has no name yet, is "(no name)".)
 */
async function household(operator) {
    const { house_rec: houses, person_rec: persons, 'level-2': nodes, woman_rec: women, child_rec: children } = await operator.stored();
    const of = (rows, node) => rows.filter(row => row['level-2-id'] === node['level-2-id']);
    const child = ({ c_name: name, c_age: age }) => name ? `${name} ${age}` : '(no name)';

    return [
        ...houses.map(({ hh_head: head }) => `household of ${head}`),
        ...persons.map(({ occ, p_name: name, p_age: age }) => `person ${occ}: ${name} ${age}`),
        ...nodes.map(node => `woman ${node.w_line}: ${of(women, node).map(({ w_name: name }) => name)}, children: ${of(children, node).map(child).join(', ')}`)
    ];
}

const EVERYTHING = ['household of ANA', 'person 1: ANA 40', 'person 2: BIA 39', 'woman 1: ANA, children: CARLO 10', 'woman 2: BIA, children: DORA 5, EDU 3'];

/** Where the case is, with the level: "C_NAME[1] of level 2". */
const at = operator => operator.page && `${operator.at} of level ${operator.page.level}`;


describe('A household and its women, when the application leads', needsTheEngine, () => {
    /**
     * An operator of Levels, who says whether there is another woman.
     * @param {object} t the test
     * @param {Array<boolean>} women the answers, one after the other
     */
    async function open(t, women, options = { }) {
        const operator = await Operator.open(t, 'Levels', {
            ...options,
            answers: {
                messageDialog({ message, buttons }) {
                    assert.deepEqual([message, buttons], ['Another woman?', ['Yes', 'No']]);
                    assert.ok(women.length > 0, 'nobody expected the question for another woman');

                    return women.shift() ? 0 : 1;
                }
            }
        });

        return operator;
    }

    /** Enters the household, one woman and the next one up to the name of her second child. */
    async function enterUpToTheSecondWoman(operator, women) {
        women.push(true, true);
        await operator.fill({ ...HOUSEHOLD, 'P_NAME[3]': '', ...ANA });
        await operator.fill({ 'C_NAME[2]': '' });
        await operator.fill({ W_LINE: 2, W_NAME: 'BIA', 'C_NAME[1]': 'DORA', 'C_AGE[1]': 5 });
        assert.deepEqual(women, [], 'the question for another woman comes before each one');
        assert.equal(at(operator), 'C_NAME[2] of level 2');
    }

    const enterTheRest = operator => operator.fill({ 'C_NAME[2]': 'EDU', 'C_AGE[2]': 3, 'C_NAME[3]': '' });

    it('each woman is a node of the second level, until there is no other one', async t => {
        const women = [];
        const operator = await open(t, women);

        assert.deepEqual(operator.engine.getApplicationInfo().levels, [{ index: 0, label: 'Household' }], 'a case starts at the first level');
        assert.equal(at(operator), 'HH_ID[1] of level 1');

        await enterUpToTheSecondWoman(operator, women);

        // the tree has the household, and the woman who is being entered
        const tree = nodesOf(operator.engine.getCaseTree());

        assert.deepEqual(['HH_HEAD', 'W_NAME'].map(name => tree[name]?.value), ['ANA', 'BIA']);
        assert.equal(operator.engine.getState().level, 2);

        women.push(false);
        assert.equal(await enterTheRest(operator), null);
        assert.deepEqual(await household(operator), EVERYTHING);

        // it is one case, for the list of the cases and for the one of the order in which they were entered
        for( const cases of [operator.cases(), operator.engine.getSequentialCaseIds()] )
            assert.deepEqual(cases.map(({ key, isPartial, levelIndex, levelLabel }) => ({ key, isPartial, levelIndex, levelLabel })),
                             [{ key: '001', isPartial: false, levelIndex: 0, levelLabel: 'Household' }]);
    });

    it('a household without a woman', async t => {
        const operator = await open(t, [false]);

        assert.equal(await operator.fill({ ...HOUSEHOLD, 'P_NAME[3]': '' }), null);
        assert.deepEqual(await household(operator), EVERYTHING.slice(0, 3));
    });

    it('the children of a woman can be deleted, inserted and sorted, and the other woman keeps hers', async t => {
        const women = [];
        const operator = await open(t, women);

        await enterUpToTheSecondWoman(operator, women);
        await operator.fill({ 'C_NAME[2]': 'EDU', 'C_AGE[2]': 3, 'C_NAME[3]': 'ABEL', 'C_AGE[3]': 1 });

        await operator.goTo('C_NAME', 2);
        await operator.run('deleteOcc');
        await operator.goTo('C_NAME', 1);
        await operator.run('insertOcc');
        await operator.fill({ 'C_NAME[1]': 'FAY', 'C_AGE[1]': 7 });
        await operator.goTo('C_NAME', 1);
        await operator.run('sortOcc', true);

        women.push(false);
        await operator.goTo('C_NAME', 4);
        assert.equal(await operator.fill({ 'C_NAME[4]': '' }), null);
        assert.deepEqual(await household(operator), [...EVERYTHING.slice(0, 4), 'woman 2: BIA, children: ABEL 1, DORA 5, FAY 7']);
    });

    it('a case that was stopped at its second woman goes on there at the next visit', async t => {
        const women = [];
        const operator = await open(t, women, { database: memoryDatabase() });

        await enterUpToTheSecondWoman(operator, women);
        operator.ui.answers.modalDialog = () => YES;
        assert.equal(await operator.session.command('partialSave'), true);
        assert.equal(await operator.run('requestStop'), null);
        assert.deepEqual(operator.cases().map(({ key, isPartial }) => [key, isPartial]), [['001', true]]);
        assert.deepEqual(await household(operator), [...EVERYTHING.slice(0, 4), 'woman 2: BIA, children: DORA 5, (no name)']);

        const next = await operator.comeBack({ starts: false });

        next.ui.answers.modalDialog = () => YES;
        await next.modify('001');
        assert.deepEqual(next.questions(), ['This is a partially saved case. Do you want to go to the last position?']);
        assert.equal(at(next), 'C_NAME[2] of level 2');
        assert.deepEqual([next.page.mode, next.values().W_NAME], ['add', 'BIA']);

        next.ui.answers.messageDialog = () => 1;
        assert.equal(await enterTheRest(next), null);
        assert.deepEqual(await household(next), EVERYTHING);
        assert.deepEqual(next.cases().map(({ key, isPartial }) => [key, isPartial]), [['001', false]]);
    });

    it('the operator goes back to the household and comes again to the woman', async t => {
        const women = [];
        const operator = await open(t, women);

        await enterUpToTheSecondWoman(operator, women);

        // step by step: before the first field of the second level is the last one of the first level
        await operator.goTo('W_LINE');
        await operator.run('previousField');
        assert.equal(at(operator), 'P_AGE[2] of level 1');

        // to a field that is chosen, in both directions
        await operator.goTo('C_NAME', 1);
        assert.deepEqual([at(operator), operator.values().W_NAME], ['C_NAME[1] of level 2', 'BIA']);
        await operator.goTo('HH_HEAD');
        assert.equal(at(operator), 'HH_HEAD[1] of level 1');

        // the head gets another name, and the case goes on from there
        await operator.fill({ HH_HEAD: 'ANNA' });
        women.push(false);

        for( let i = 0; i < 30 && operator.at !== null; ++i )
            await operator.run(( operator.at === 'C_NAME[2]' ) ? 'advanceToEnd' : 'nextField');

        assert.equal(operator.at, null, 'the case comes to its end');
        assert.deepEqual(await household(operator), ['household of ANNA', ...EVERYTHING.slice(1, 4), 'woman 2: BIA, children: DORA 5']);
    });

    it('a child of the second woman is changed later', async t => {
        const women = [];
        const operator = await open(t, women);

        await enterUpToTheSecondWoman(operator, women);
        women.push(false);
        await enterTheRest(operator);

        assert.equal(await operator.modify('001'), 'HH_ID[1]');

        // the operator goes on with Enter through the household and the first woman
        const path = [];

        while( operator.at !== null && operator.values().W_NAME !== 'BIA' ) {
            path.push(operator.at);
            await operator.run('nextField');
        }

        assert.deepEqual(path, ['HH_ID', 'HH_HEAD', 'P_NAME', 'P_AGE', 'P_NAME', 'P_AGE', 'P_NAME', 'W_LINE', 'W_NAME', 'C_NAME', 'C_AGE', 'C_NAME'].map((name, index) =>
            `${name}[${[1, 1, 1, 1, 2, 2, 3, 1, 1, 1, 1, 2][index]}]`), 'the first woman comes before the second one');

        await operator.goTo('C_NAME', 1);
        assert.equal(operator.field.alphaValue, 'DORA');
        await operator.fill({ 'C_NAME[1]': 'DORIS' });

        women.push(false);
        assert.equal(await operator.run('advanceToEnd'), null);
        assert.deepEqual(await household(operator), [...EVERYTHING.slice(0, 4), 'woman 2: BIA, children: DORIS 5, EDU 3']);
    });

    it('the operator leaves out the rest of a woman', async t => {
        const operator = await open(t, [true]);

        await operator.fill({ ...HOUSEHOLD, 'P_NAME[3]': '', ...ANA });
        operator.asked();

        // (the end of the level itself is a matter of the application)
        const { endLevel, endLevelOcc } = operator.page.commands;

        assert.deepEqual({ endLevel, endLevelOcc }, { endLevel: false, endLevelOcc: true });

        // the case goes on from field to field, up to the first one that cannot do without a value
        operator.ui.answers.messageDialog = () => 0;
        assert.equal(await operator.run('endLevelOcc'), 'W_LINE[1]');
        assert.deepEqual(operator.questions(), ['Another woman?', 'WARNING: Out of range! Please enter a valid value for W_LINE']);
        assert.equal(operator.values().W_LINE, '', 'the next woman');

        await operator.fill({ W_LINE: 2, W_NAME: 'BIA' });
        operator.ui.answers.messageDialog = () => 1;
        assert.equal(await operator.run('endLevelOcc'), null);
        assert.deepEqual(operator.questions(), ['Another woman?']);
        assert.deepEqual(await household(operator), [...EVERYTHING.slice(0, 4), 'woman 2: BIA, children: ']);
    });

    it('no case can start at the second level', async t => {
        const operator = await open(t, [], { starts: false });

        assert.equal(await operator.session.command('startAtLevel', 1), false);
        assert.equal(operator.engine.getState().started, false);
        assert.equal(await operator.session.command('insertCaseAtLevel', 1, 1), false);

        // the operator can go on
        assert.equal(await operator.session.command('start'), true);
        assert.equal(at(operator), 'HH_ID[1] of level 1');
    });
});


describe('A household and its women, when the operator leads', needsTheEngine, () => {
    it('the operator says when a group, a node and the level end', async t => {
        const operator = await Operator.open(t, 'LevelsOperator');

        await operator.fill(HOUSEHOLD);
        assert.equal(await operator.run('endGroup'), 'W_LINE[1]', 'after the persons comes the first woman');

        await operator.fill(ANA);
        assert.equal(await operator.run('endLevelOcc'), 'W_LINE[1]', 'the next woman');
        assert.equal(operator.values().W_LINE, '', 'she is another one');

        await operator.fill(BIA);
        assert.equal(await operator.run('endGroup'), 'W_LINE[1]', 'after the children comes the next woman');
        assert.equal(await operator.run('endLevel'), null, 'there is no other woman');

        assert.deepEqual(await household(operator), EVERYTHING);
        assert.deepEqual(operator.asked(), []);
    });

    it('in the household itself the end of the level is the end of the case', async t => {
        for( const command of ['endLevel', 'endLevelOcc'] ) {
            const operator = await Operator.open(t, 'LevelsOperator');

            await operator.fill({ HH_ID: 1, HH_HEAD: 'ANA', 'P_NAME[1]': 'ANA', 'P_AGE[1]': 40 });
            assert.equal(await operator.run(command), null, command);
            assert.deepEqual(await household(operator), EVERYTHING.slice(0, 2), command);
            assert.deepEqual(operator.cases().map(({ key, isPartial }) => [key, isPartial]), [['001', false]], command);
        }
    });

    it('what can be ended depends on where the case is', async t => {
        const operator = await Operator.open(t, 'LevelsOperator');

        const offered = () => {
            const { endGroup, endGroupOcc, endLevel, endLevelOcc } = operator.page.commands;

            return Object.entries({ endGroup, endGroupOcc, endLevel, endLevelOcc }).filter(([, isOffered]) => isOffered).map(([name]) => name);
        };

        assert.deepEqual(offered(), [], 'nothing before the ids of the case are there');
        await operator.fill({ HH_ID: 1 });
        assert.deepEqual(offered(), ['endGroup', 'endGroupOcc', 'endLevel', 'endLevelOcc']);

        await operator.fill({ HH_HEAD: 'ANA' });
        await operator.run('endGroup');
        assert.equal(at(operator), 'W_LINE[1] of level 2');
        assert.deepEqual(offered(), ['endLevel', 'endLevelOcc'], 'the ids of a woman are no group that could end');
    });
});


describe('A woman as a case of her own', needsTheEngine, () => {
    const open = (t, options) => Operator.open(t, 'LevelsIndependent', options);

    it('a case starts at the level that the operator chooses, and has nothing of the other one', async t => {
        const operator = await open(t, { starts: false });

        assert.deepEqual(operator.engine.getApplicationInfo().levels, [{ index: 0, label: 'Household' }, { index: 1, label: 'Woman' }]);

        assert.equal(await operator.session.command('startAtLevel', 1), true);
        assert.equal(at(operator), 'W_LINE[1] of level 2');
        assert.ok(!( 'HH_ID' in nodesOf(operator.engine.getCaseTree()) ), 'the tree is that of the woman');
        assert.equal(await operator.fill({ ...BIA, 'C_NAME[3]': '' }), null);

        assert.equal(await operator.nextCase(), 'HH_ID[1]');
        assert.equal(await operator.fill({ ...HOUSEHOLD, 'P_NAME[3]': '' }), null, 'the household ends without its women');

        assert.deepEqual(operator.cases().map(({ key, levelIndex, levelLabel }) => [key, levelIndex, levelLabel]), [['001', 0, 'Household'], ['02', 1, 'Woman']]);
        assert.deepEqual(await household(operator), [...EVERYTHING.slice(0, 3), EVERYTHING[4]]);
    });

    it('each case is opened at its own level', async t => {
        const operator = await open(t, { database: memoryDatabase(), starts: false });

        await operator.session.command('startAtLevel', 1);
        await operator.fill({ ...BIA, 'C_NAME[3]': '' });
        await operator.nextCase();
        await operator.fill({ ...HOUSEHOLD, 'P_NAME[3]': '' });

        const next = await operator.comeBack({ starts: false });

        assert.equal(await next.modify('02'), 'W_LINE[1]');
        assert.deepEqual([next.page.level, next.values().W_NAME, next.roster(1)], [2, 'BIA', ['DORA 5', 'EDU 3']]);

        await next.goTo('W_NAME');
        await next.fill({ W_NAME: 'BEA' });
        assert.equal(await next.run('advanceToEnd'), null);

        assert.equal(await next.modify('001'), 'HH_ID[1]');
        assert.deepEqual([next.page.level, next.values().HH_HEAD], [1, 'ANA']);
        await next.session.command('onStop');

        assert.deepEqual(await household(next), [...EVERYTHING.slice(0, 3), 'woman 2: BEA, children: DORA 5, EDU 3']);
    });

    it('a woman is put in front of another one', async t => {
        const operator = await open(t, { starts: false });

        await operator.session.command('startAtLevel', 1);
        await operator.fill({ ...BIA, 'C_NAME[3]': '' });
        await operator.session.command('onStop');

        assert.equal(await operator.session.command('insertCaseAtLevel', operator.cases()[0].position, 1), true);
        assert.equal(at(operator), 'W_LINE[1] of level 2');
        await operator.fill({ ...ANA, 'C_NAME[2]': '' });

        assert.deepEqual(operator.cases().map(({ key }) => key), ['01', '02']);
    });

    it('there is no level but those of the application', async t => {
        const operator = await open(t, { starts: false });

        assert.equal(await operator.session.command('startAtLevel', 2), false);
        assert.equal(await operator.session.command('startAtLevel', 1), true, 'the operator can go on');
    });
});
