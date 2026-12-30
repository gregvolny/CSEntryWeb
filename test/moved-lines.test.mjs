// Rosters whose lines move while a case is open (test/fixtures/Moves): logic deletes, inserts, sorts and exchanges them for a page that
// asks for it, and the operator deletes, inserts and sorts them. The answers go with the person who gave them: for logic, on the form,
// on the way through the case and in the data file.
//
// In Moves.pen the application leads. There a field that the case has not come to has no value for logic, and an answer that does not
// count as entered is not stored. In MovesFree.pen the operator leads. Both have a form file of its own for the visitors, which the
// application enters behind the roster of the people.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nodesOf, Operator, tablesOf, YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

/** Name, age, job, hours. A child is only asked for the first two. There is room for six people. */
const PEOPLE = [['BERT', 40, 'COOK', 35], ['ANNA', 5], ['CARL', 33, 'TAXI', 20], ['DORA', 7]];
const SIX_PEOPLE = [...PEOPLE, ['GINA', 8], ['HUGO', 9]];
const QUESTIONS = ['NAME', 'AGE', 'JOB', 'HOURS'];

/** A new line, and who is entered in it. */
const NOBODY = [];
const EVA = ['EVA', 8];

/** What the lines are changed to, and who is where then: [what, line, other line]. They are sorted by the age. */
const CHANGES = [['delete', 1], ['delete', 2], ['delete', 4], ['insert', 1], ['insert', 3], ['sort'], ['swap', 1, 2], ['swap', 1, 4]];

function changed(people, [what, line, other]) {
    switch( what ) {
        case 'delete': return people.toSpliced(line - 1, 1);
        case 'insert': return people.toSpliced(line - 1, 0, NOBODY);
        case 'sort': return people.toSorted((one, another) => one[1] - another[1]);
        case 'swap': return people.with(line - 1, people[other - 1]).with(other - 1, people[line - 1]);
    }
}

/** What the operator sees on the way through these lines: "NAME[1] BERT", "AGE[1] 40", … A new line asks for the name and the age. */
const wayThrough = people => people.flatMap((person, index) =>
    ( person.length > 0 ? person : ['', ''] ).map((answer, question) => `${QUESTIONS[question]}[${index + 1}] ${answer}`.trimEnd()));

/** The people when EVA has been entered in the new line. One that is before the line from which the operator goes on stays as it is. */
const complete = (people, from = 1) => people.map((person, index) => ( person.length > 0 || index + 1 < from ) ? person : EVA);

const lineOf = seen => Number(/\d/.exec(seen)[0]);

/**
 * The line in which the operator is when logic has moved the lines: the one with the same number. Only when nobody is in that line any
 * more, because one before it was deleted, the operator goes up with the person who was there.
 */
const lineAfter = ([what, deletedLine], line, people) => ( what === 'delete' && deletedLine < line && line > people.length ) ? line - 1 : line;

/** The two rosters: how the names of their fields begin, the question behind them, and the functions that logic has for them. */
const ROSTERS = {
    people: { letter: 'P', behind: 'P_LAST[1]', knows: 'Person', moves: 'MovePeople' },
    visitors: { letter: 'V', behind: 'V_LAST[1]', knows: 'Visitor', moves: 'MoveVisitors' }
};

/** An operator who enters one of the rosters, and a page that asks logic. */
class Household {
    static async open(t, program, roster) {
        const household = Object.assign(new Household, { program, isOfVisitors: roster === 'visitors', ...ROSTERS[roster] });

        // (the engine asks whether the page may use CSPro)
        const operator = household.operator = await Operator.open(t, 'Moves', { pff: `${program}.pff`, answers: { modalDialog: () => YES } });
        const page = new PretendBrowser(operator.session).openPage('about:blank', { });

        page.run('var CS = new CSProActionInvoker();');
        household.ask = logic => page.run(`CS.Logic.evalAsync({ logic: ${JSON.stringify(logic)} })`);

        return household;
    }

    /** Enters everybody in a new case; the operator is at the question behind the roster then. */
    async enter(number, people = PEOPLE) {
        const { operator, letter } = this;

        // (the application starts the first case by itself)
        if( this.number )
            await operator.nextCase();

        this.number = number;
        await operator.fill({ MV_ID: number });

        if( this.isOfVisitors )
            await operator.fill({ [operator.at]: '', P_LAST: 2, V_ID: number });

        for( const answer of people.flat() )
            await operator.run('setFieldValueAndAdvance', answer);

        // (behind the last line that there can be, the case goes on by itself)
        if( people.length < SIX_PEOPLE.length )
            await operator.fill({ [`${letter}_NAME[${people.length + 1}]`]: '' });

        assert.equal(operator.at, this.behind);
    }

    goTo(question, line) {
        return this.operator.run('goToField', this.operator.symbol(`${this.letter}_${question}`), line, 0, 0);
    }

    /** Lets logic move the lines of these people, as a page does it that asks for that; returns who is where then. */
    async move(change, people = PEOPLE) {
        const [what, line = 0, other = 0] = change;

        assert.notEqual(await this.ask(`${this.moves}("${what}", ${line}, ${other});`), 0, `logic does not ${what} the lines`);

        // (what the page does after an action of one of the application's pages)
        await this.operator.session.command('processPossibleRequests');

        return changed(people, change);
    }

    /** The names in the tree of the case, in the order of the lines. */
    inTree() {
        return Object.values(nodesOf(this.operator.engine.getCaseTree()))
            .filter(({ name }) => name === `${this.letter}_NAME`)
            .map(({ value }) => value.trim());
    }

    /** What logic knows of the first lines: "BERT 40 COOK 35". */
    async known(count) {
        const lines = [];

        for( let line = 1; line <= count; ++line )
            lines.push(await this.ask(`${this.knows}(${line});`));

        return lines;
    }

    /**
     * Goes on with the Enter key until the question behind the roster comes. EVA is entered in an empty line, and behind the last
     * line the roster is ended.
     * @returns {Promise<string[]>} what the operator has seen on the way (see wayThrough)
     */
    async goOn(count) {
        const { operator } = this;
        const seen = [];

        while( operator.at !== this.behind ) {
            const { name, indexes: [line], dataBuffer } = operator.field;
            const question = name.slice(2);
            const answer = dataBuffer.trim();

            if( line > count ) {
                assert.equal(`${question} ${answer}`.trim(), 'NAME', 'there is somebody behind the last line');
                await operator.run('setFieldValueAndAdvance', '');
                continue;
            }

            seen.push(`${question}[${line}] ${answer}`.trimEnd());
            assert.ok(seen.length < 40, `the operator does not come to the end of the roster: ${seen.join(', ')}`);

            if( answer !== '' )
                await operator.run('nextField');
            else
                await operator.run('setFieldValueAndAdvance', EVA[QUESTIONS.indexOf(question)] ?? '');
        }

        return seen;
    }

    /** Ends the case, and returns who is in the data file. */
    async store() {
        const { operator, letter, number } = this;

        await operator.fill({ [this.behind]: 1, P_END: 1 });
        assert.equal(operator.at, null, 'the case does not come to its end');

        const tables = await tablesOf(operator.session.readFile(operator.file(this.isOfVisitors ? 'Visitors.csdb' : `${this.program} Data.csdb`)));
        const level = tables['level-1'].find(row => ( row.mv_id ?? row.v_id ) === number)['level-1-id'];

        return tables[this.isOfVisitors ? 'visitor_rec' : 'person_rec']
            .filter(row => row['level-1-id'] === level)
            .map(row => QUESTIONS.map(question => row[`${letter}_${question}`.toLowerCase()]).filter(answer => answer !== '' && answer !== null));
    }
}

const options = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

for( const [program, leader] of [['Moves', 'the application'], ['MovesFree', 'the operator']] ) {
    for( const roster of ['people', 'visitors'] ) {
        const isEntered = roster === 'visitors';

        describe(`A roster ${isEntered ? 'in a form that the application enters' : 'of the case'}, where ${leader} leads (${program})`, options, () => {
            // (a case that logic enters is new each time)
            for( const kind of isEntered ? ['new'] : ['new', 'stored'] ) {
                it(`has everybody with all answers when logic has moved its lines, behind it, in a ${kind} case`, async t => {
                    const household = await Household.open(t, program, roster);

                    for( const [index, change] of CHANGES.entries() ) {
                        await household.enter(index + 1);

                        if( kind === 'stored' ) {
                            assert.deepEqual(await household.store(), PEOPLE);
                            await household.operator.modify(`0${index + 1}`);
                            await household.operator.goTo('P_LAST');
                        }

                        const people = await household.move(change);
                        const what = change.join(' ');

                        assert.equal(household.operator.at, household.behind, what);
                        assert.deepEqual(await household.known(people.length), people.map(person => person.join(' ')), `${what}: what logic knows`);

                        await household.goTo('NAME', 1);
                        assert.deepEqual(await household.goOn(people.length), wayThrough(people), `${what}: what the operator sees`);
                        assert.deepEqual(await household.store(), complete(people), `${what}: what is stored`);
                    }
                });
            }

            for( const line of [1, 3, 4] ) {
                it(`has everybody with all answers when logic moves its lines while the operator is at the name in line ${line}`, async t => {
                    const household = await Household.open(t, program, roster);

                    for( const [index, change] of CHANGES.entries() ) {
                        await household.enter(index + 1);
                        await household.goTo('NAME', line);

                        const people = await household.move(change);
                        const what = change.join(' ');
                        const place = lineAfter(change, line, people);

                        assert.equal(household.operator.at, `${household.letter}_NAME[${place}]`, what);
                        assert.deepEqual(household.inTree().slice(0, people.length), people.map(([name = '']) => name), `${what}: who is in the tree of the case`);
                        assert.deepEqual(await household.goOn(people.length), wayThrough(people).filter(seen => lineOf(seen) >= place), `${what}: what the operator sees`);
                        assert.deepEqual(await household.store(), complete(people, place), `${what}: what is stored`);
                    }
                });
            }

            // (CARL is the last one of them, and has an answer to every question)
            const threePeople = PEOPLE.slice(0, 3);

            for( const kind of isEntered ? ['new'] : ['new', 'stored'] ) {
                /** The operator is at a question about CARL, in a case with a number of its own. */
                const goToCarl = async (household, number, question) => {
                    await household.enter(number, threePeople);

                    if( kind === 'stored' ) {
                        await household.store();
                        await household.operator.modify(`0${number}`);
                    }

                    await household.goTo(question, 3);
                };

                it(`leaves the operator with the last person when logic deletes a line before that one, in a ${kind} case: every answer is asked for, and nobody is lost`, async t => {
                    const household = await Household.open(t, program, roster);
                    const { operator, letter } = household;

                    for( const [index, question] of QUESTIONS.entries() ) {
                        await goToCarl(household, index + 1, question);

                        const people = await household.move(['delete', 1], threePeople);

                        assert.equal(operator.at, `${letter}_${question}[2]`);
                        assert.deepEqual(await household.goOn(2), wayThrough(people).slice(-QUESTIONS.length + index), `${question}: what the operator sees`);
                        assert.deepEqual(await household.known(3), [...people.map(person => person.join(' ')), ''], `${question}: what logic knows`);
                        assert.deepEqual(await household.store(), people, `${question}: what is stored`);
                    }
                });

                it(`leads the operator to the name in the empty line when logic deletes the last one, in which the operator is, in a ${kind} case`, async t => {
                    const household = await Household.open(t, program, roster);
                    const { operator, letter } = household;
                    let number = 0;

                    for( const question of QUESTIONS ) {
                        // (somebody else can be entered there, or nobody)
                        for( const next of [EVA, NOBODY] ) {
                            const what = `${question}, ${next[0] ?? 'nobody'}`;

                            await goToCarl(household, ++number, question);

                            const people = await household.move(['delete', 3], threePeople);

                            assert.equal(operator.at, `${letter}_NAME[3]`, what);
                            assert.equal(operator.field.dataBuffer.trim(), '', what);

                            for( const answer of next )
                                await operator.run('setFieldValueAndAdvance', answer);

                            people.push(...( next === EVA ? [EVA] : [] ));

                            assert.deepEqual(await household.goOn(people.length), [], `${what}: what the operator sees`);
                            assert.deepEqual(await household.store(), people, `${what}: what is stored`);
                        }
                    }
                });
            }

            it('has everybody but the last one when a line is inserted into a roster that is full, and counts no more lines than there can be', async t => {
                const household = await Household.open(t, program, roster);
                const { operator } = household;
                const people = SIX_PEOPLE.toSpliced(1, 0, NOBODY).slice(0, SIX_PEOPLE.length);

                await household.enter(1, SIX_PEOPLE);
                await household.goTo('NAME', 2);
                await operator.run('insertOcc');

                const { occurrence, dataOccurrences } = operator.page.group;

                assert.deepEqual([occurrence, dataOccurrences], [2, SIX_PEOPLE.length], 'the line and the number of lines at the bottom of the page');
                assert.deepEqual(household.inTree(), people.map(([name = '']) => name), 'who is in the tree of the case');
                await household.goTo('NAME', 1);
                assert.deepEqual(await household.goOn(people.length), wayThrough(people), 'what the operator sees');
                assert.deepEqual(await household.store(), complete(people), 'what is stored');
            });

            // what the operator does at the name in a line, and who is where then
            const COMMANDS = {
                deleteOcc: (people, line) => people.toSpliced(line - 1, 1),
                insertOcc: (people, line) => people.toSpliced(line - 1, 0, NOBODY),
                insertOccAfter: (people, line) => people.toSpliced(line, 0, NOBODY),
                sortOcc: people => people.toSorted(([one], [another]) => one < another ? -1 : 1)
            };

            for( const [command, result] of Object.entries(COMMANDS) ) {
                it(`has everybody with all answers after the command ${command} of the operator, in each line`, async t => {
                    const household = await Household.open(t, program, roster);

                    for( const line of PEOPLE.keys().map(index => index + 1) ) {
                        const people = result(PEOPLE, line);

                        await household.enter(line);
                        await household.goTo('NAME', line);
                        await household.operator.run(command, ...( command === 'sortOcc' ? [true] : [] ));

                        await household.goTo('NAME', 1);
                        assert.deepEqual(await household.goOn(people.length), wayThrough(people), `in line ${line}: what the operator sees`);
                        assert.deepEqual(await household.known(people.length), complete(people).map(person => person.join(' ')), `in line ${line}: what logic knows`);
                        assert.deepEqual(await household.store(), complete(people), `in line ${line}: what is stored`);
                    }
                });
            }
        });
    }
}


describe('A roster of the case whose lines logic moves while the operator is in a form that the application has entered', options, () => {
    for( const program of ['Moves', 'MovesFree'] ) {
        it(`has everybody with all answers when the operator comes back (${program})`, async t => {
            const household = await Household.open(t, program, 'people');
            const { operator } = household;

            for( const [index, change] of CHANGES.entries() ) {
                await household.enter(index + 1);
                await operator.fill({ P_LAST: 2 });

                const people = await household.move(change);
                const what = change.join(' ');

                // (one visitor, and then the case goes on behind the question about them)
                await operator.fill({ V_ID: index + 1, 'V_NAME[1]': 'FAY', 'V_AGE[1]': 6, 'V_NAME[2]': '', V_LAST: 1 });
                assert.equal(operator.at, 'P_END[1]', what);
                assert.deepEqual(await household.known(people.length), people.map(person => person.join(' ')), `${what}: what logic knows`);

                await household.goTo('NAME', 1);
                assert.deepEqual(await household.goOn(people.length), wayThrough(people), `${what}: what the operator sees`);
                assert.deepEqual(await household.store(), complete(people), `${what}: what is stored`);
            }
        });
    }
});

describe('The way back through a roster whose lines logic has moved, where the application leads (Moves)', options, () => {
    for( const [where, line] of [['behind the roster', Infinity], ['at the last name', 4]] ) {
        for( const kind of ['new', 'stored'] ) {
            it(`leads through every answer that was given, and through no other field, from ${where}, in a ${kind} case`, async t => {
                const household = await Household.open(t, 'Moves', 'people');
                const { operator } = household;

                for( const [index, change] of CHANGES.entries() ) {
                    await household.enter(index + 1);

                    if( kind === 'stored' ) {
                        await household.store();
                        await operator.modify(`0${index + 1}`);
                        await operator.goTo('P_LAST');
                    }

                    if( line !== Infinity )
                        await household.goTo('NAME', line);

                    const people = await household.move(change);
                    const seen = [];

                    while( operator.at !== 'MV_ID[1]' ) {
                        await operator.run('previousField');

                        if( operator.at.startsWith('P_') )
                            seen.unshift(`${operator.at.slice(2)} ${operator.field.dataBuffer.trim()}`.trimEnd());
                    }

                    // (a line that logic has put before the place of the case counts as entered in all its fields)
                    const expected = people.flatMap((person, index) => ( person.length > 0 ? person : QUESTIONS.map(() => '') )
                        .map((answer, question) => `${QUESTIONS[question]}[${index + 1}] ${answer}`.trimEnd()))
                        .filter(one => lineOf(one) < lineAfter(change, line, people));

                    assert.deepEqual(seen, expected, change.join(' '));
                }
            });
        }
    }
});
