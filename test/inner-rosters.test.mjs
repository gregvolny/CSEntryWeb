// A form that comes again for each person of a house, with a roster on it that has a line for each day (test/fixtures/Days):
// each person has days of their own, whoever was shown before.
//
// The engine has one set of numbers for a roster (its current line, how many lines there are), and uses it for one person
// after the other. So the people here have more days than the one before them, and less.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nodesOf, Operator, tablesOf, YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

/** Who lives in the house, and how many hours each of them worked on each day. There is room for three people, and for four days. */
const HOUSE = { ANNA: [8, 7], BERT: [1, 2, 3, 4], CARL: [6] };
const NAMES = Object.keys(HOUSE);

/** Without the third one: the engine then looks for one more person before it comes to the last field of the case. */
const COUPLE = { ANNA: HOUSE.ANNA, BERT: HOUSE.BERT };

/** The note of a day with so many hours. */
const NOTE = hours => `Asked twice about the ${hours} hours`;

/**
 * Enters people with their days, up to the last field of the case.
 * @param {object} t the test
 * @param {object} [options]
 * @param {object} [options.house] the people and their hours: HOUSE or COUPLE
 * @param {boolean} [options.endsAtLastDay] whether the operator goes back to the last day before the roster is ended, and does not
 *        end it at the empty line behind that. (Whoever has four days has no such line, and the case goes on by itself.)
 * @param {boolean} [options.hasNotes] whether each day gets a note, which says how many hours it has: NOTE
 */
async function enterHouse(t, { house = HOUSE, endsAtLastDay = false, hasNotes = false } = { }) {
    const operator = await Operator.open(t, 'Days');

    await operator.fill({ DY_AREA: 'ABC', DY_ID: 7, STREET: 'MAIN' });

    for( const [index, [name, days]] of Object.entries(house).entries() ) {
        await operator.fill({ [`D_NAME[${index + 1}]`]: name });

        for( const [day, hours] of days.entries() )
            await operator.fill({ [`D_HOURS[${day + 1}]`]: hours }, () => hasNotes && operator.engine.setFieldNote(NOTE(hours)));

        if( days.length < 4 ) {
            assert.equal(operator.at, `D_HOURS[${days.length + 1}]`);

            if( endsAtLastDay )
                await operator.run('previousField');

            await operator.run('endGroup');
        }
    }

    // (an empty name says that there is nobody else)
    if( operator.at !== 'D_LAST[1]' )
        await operator.fill({ [operator.at]: '' });

    assert.equal(operator.at, 'D_LAST[1]');

    return operator;
}

/** The same, and the case is stored. */
async function storeHouse(t, options) {
    const operator = await enterHouse(t, options);

    assert.equal(await operator.fill({ D_LAST: 5 }), null, 'the case does not come to its end');

    return operator;
}

/** What the data file has of each person: the days with hours or a note are there with both. */
async function peopleIn(operator) {
    const { person_rec: people, notes } = await operator.stored();

    return people.map(person => {
        const days = [1, 2, 3, 4].map(day => ({
            hours: person[`d_hours(${day})`],
            note: notes.find(note => note.record_occurrence === person.occ && note.item_occurrence === day)?.content ?? null
        })).filter(({ hours, note }) => hours !== null || note !== null);

        return { name: person.d_name, days, sum: person.d_sum };
    });
}

const hoursIn = async operator => Object.fromEntries(( await peopleIn(operator) ).map(({ name, days }) => [name, days.map(({ hours }) => hours)]));

/** Goes to a field of a person, as a click in the tree of the case does. */
const goToPerson = (operator, name, field, day = 0) => operator.run('goToField', operator.symbol(field), NAMES.indexOf(name) + 1, day, 0);

/** The person and the hours where the case is: "BERT, day 2: 2 hours"; the name of the field where it is not at a day. */
function here(operator) {
    const { name, indexes: [person, day], numericValue } = operator.field;

    return ( name === 'D_HOURS' ) ? `${NAMES[person - 1]}, day ${day}: ${numericValue ?? 'no'} hours` : name;
}

/** A page of the application that asks logic: what it gives calls a function of logic, and returns what that says. */
function openAskingPage(operator) {
    // (the engine asks whether the page may use CSPro)
    operator.ui.answers.modalDialog = () => YES;

    const page = new PretendBrowser(operator.session).openPage('about:blank', { });

    page.run('var CS = new CSProActionInvoker();');

    return async logic => {
        const answer = await page.run(`CS.Logic.evalAsync({ logic: ${JSON.stringify(logic)} })`);

        // (what the page does after an action of one of the application's pages)
        await operator.session.command('processPossibleRequests');

        return answer;
    };
}

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

describe('A roster with the days of each person, on a form that comes again for each (Days)', { skip, timeout: 60000 }, () => {
    it('keeps all days that were entered when it is ended, at the last of them or at the empty line behind it', async t => {
        for( const endsAtLastDay of [true, false] )
            assert.deepEqual(await hoursIn(await storeHouse(t, { endsAtLastDay })), HOUSE, endsAtLastDay ? 'at the last day' : 'at the empty line');
    });

    it('goes through all days of each person with the Enter key, in a case that is stored, and asks for no empty one', async t => {
        const operator = await storeHouse(t);
        const seen = { };

        await operator.modify('ABC07');

        // (a field that does not let the case go on would be seen again and again)
        for( let step = 0; step < 40 && operator.page; ++step ) {
            const { name, indexes: [person], numericValue } = operator.field;

            if( name === 'D_HOURS' )
                ( seen[NAMES[person - 1]] ??= [] ).push(numericValue);

            await operator.run('nextField');
        }

        assert.equal(operator.at, null, 'the case does not come to its end');
        assert.deepEqual(seen, HOUSE);
    });

    // (the engine takes two ways: in a stored case it ends a roster behind its last line, in a new one where the operator has ended it)
    for( const isStored of [true, false] ) {
        const kind = isStored ? 'stored' : 'new';

        it(`goes back through the same days with "Previous Field", from the last field to the first, in a case that is ${kind}`, async t => {
            for( const house of [HOUSE, COUPLE] ) {
                const operator = await ( isStored ? storeHouse(t, { house }) : enterHouse(t, { house }) );
                const seen = { };

                if( isStored ) {
                    await operator.modify('ABC07');
                    await operator.goTo('D_LAST');
                }

                for( let step = 0; step < 40 && operator.at !== 'DY_AREA[1]'; ++step ) {
                    await operator.run('previousField');

                    const { name, indexes: [person], numericValue } = operator.field;

                    if( name === 'D_HOURS' )
                        ( seen[NAMES[person - 1]] ??= [] ).unshift(numericValue ?? null);
                }

                assert.deepEqual(seen, house, `${Object.keys(house).length} people`);
            }
        });
    }

    it('leads to the day that the operator clicks on, in the tree and on the form, whoever was shown before', async t => {
        const wrong = [];

        for( const house of [HOUSE, COUPLE] ) {
            const operator = await storeHouse(t, { house });
            const names = Object.keys(house);

            await operator.modify('ABC07');

            for( const from of [...names, 'the last field'] ) {
                const goThere = () => names.includes(from) ? goToPerson(operator, from, 'D_NAME') : operator.goTo('D_LAST');

                for( const to of names.filter(name => name !== from) ) {
                    for( const [index, hours] of house[to].entries() ) {
                        const expected = `${to}, day ${index + 1}: ${hours} hours`;

                        await goThere();
                        await goToPerson(operator, to, 'D_HOURS', index + 1);

                        if( here(operator) !== expected )
                            wrong.push(`${names.length} people, from ${from} in the tree to ${expected}, and comes to ${here(operator)}`);

                        await goThere();
                        await goToPerson(operator, to, 'D_NAME');
                        await operator.run('moveToField', operator.symbol('D_HOURS'), index + 1);

                        if( here(operator) !== expected )
                            wrong.push(`${names.length} people, from ${from} on the form to ${expected}, and comes to ${here(operator)}`);
                    }
                }
            }
        }

        assert.deepEqual(wrong, []);
    });

    it('leads to an empty line that the operator clicks on, too, as long as the case is new: from a line below it, and from another form', async t => {
        const operator = await enterHouse(t);

        await goToPerson(operator, 'ANNA', 'D_HOURS', 3);
        assert.equal(here(operator), 'ANNA, day 3: no hours', 'from the last field');

        for( const [name, day] of [['ANNA', 3], ['CARL', 2]] ) {
            await goToPerson(operator, name, 'D_NAME');

            for( const line of [4, day] ) {
                await operator.run('moveToField', operator.symbol('D_HOURS'), line);
                assert.equal(here(operator), `${name}, day ${line}: no hours`);
            }
        }
    });

    it('has as many days as the person, at the bottom of the page and on the form, also after a look at the empty line behind them', async t => {
        const operator = await enterHouse(t);

        for( const [name, days] of Object.entries(HOUSE) ) {
            // the page gives a color to the line where the operator is: there is none here, whoever was shown before
            await goToPerson(operator, name, 'D_NAME');
            assert.equal(operator.engine.getFieldValues(1).rosters[0].currentOccurrence, 0, `the current day at the name of ${name}`);
            assert.deepEqual(operator.roster(1).map(Number), days, `the days on the form at the name of ${name}`);

            await goToPerson(operator, name, 'D_HOURS', days.length);

            // (there are no more than four days)
            if( days.length < 4 ) {
                await operator.run('nextField');
                assert.equal(here(operator), `${name}, day ${days.length + 1}: no hours`);
                await operator.run('previousField');
            }

            const { occurrence, dataOccurrences } = operator.page.group;

            assert.deepEqual([occurrence, dataOccurrences], [days.length, days.length], `"Occurrence … of …" at the last day of ${name}`);
            assert.deepEqual(operator.roster(1).map(Number), days, `the days on the form at the last day of ${name}`);
        }
    });

    it('lets logic add up all hours of the person, whoever was shown before', async t => {
        const operator = await storeHouse(t);

        assert.deepEqual(( await peopleIn(operator) ).map(({ sum }) => sum), [15, 10, 6]);

        // (the one with the least days is looked at before the one with the most)
        await operator.modify('ABC07');
        await goToPerson(operator, 'CARL', 'D_NAME');
        await goToPerson(operator, 'BERT', 'D_HOURS', 1);
        await operator.fill({ 'D_HOURS[1]': 10 });

        // (the sum is made when the case comes to it, behind the last day)
        for( const day of [2, 3, 4] ) {
            assert.equal(operator.at, `D_HOURS[${day}]`);
            await operator.run('nextField');
        }

        await operator.run('endLevel');

        assert.deepEqual(( await peopleIn(operator) ).map(({ sum }) => sum), [15, 19, 6]);
    });

    it('sorts all days of a person who has just been entered, also when the operator has gone back and not come to the last one again', async t => {
        for( const house of [HOUSE, COUPLE] ) {
            const operator = await enterHouse(t, { house });

            await goToPerson(operator, 'BERT', 'D_HOURS', 1);
            await operator.fill({ 'D_HOURS[1]': 1 });
            assert.equal(operator.at, 'D_HOURS[2]');
            assert.equal(await operator.session.command('sortOcc', false), true);

            await operator.goTo('D_LAST');
            await operator.fill({ D_LAST: 5 });
            assert.deepEqual(await hoursIn(operator), { ...house, BERT: [4, 3, 2, 1] });
        }
    });

    // what the operator does at a day (counted from 0), and the hours that are stored then; a day that is put in between has 9
    const CHANGES = {
        // (the only day of a person leaves an empty line, which the Enter key does not leave)
        'can be deleted': { steps: () => [['deleteOcc'], ['endGroup']], result: (hours, day) => hours.toSpliced(day, 1) },
        'can get a day before it': { steps: () => [['insertOcc'], ['setFieldValueAndAdvance', 9]], result: (hours, day) => hours.toSpliced(day, 0, 9) },
        'can get a day after it': { steps: () => [['insertOccAfter'], ['setFieldValueAndAdvance', 9]], result: (hours, day) => hours.toSpliced(day + 1, 0, 9) },
        // (up and down in turns, so that there is something to sort each time)
        'can be where the days are sorted': {
            steps: day => [['sortOcc', day % 2 === 1]],
            result: (hours, day) => hours.toSorted((a, b) => ( day % 2 === 1 ) ? a - b : b - a)
        }
    };

    for( const [what, { steps, result }] of Object.entries(CHANGES) ) {
        it(`each day of each person ${what}; the notes stay with their days, and the other people keep theirs`, async t => {
            const operator = await storeHouse(t, { hasNotes: true });
            let now = HOUSE;

            for( const name of NAMES ) {
                // (one change after the other to the same case, as long as there is such a day, and a line for a new one)
                for( let day = 0; day < now[name].length && result(now[name], day).length <= 4; ++day ) {
                    await operator.modify('ABC07');
                    await goToPerson(operator, NAMES.find(other => other !== name), 'D_NAME');
                    await goToPerson(operator, name, 'D_HOURS', day + 1);

                    for( const [command, ...parameters] of steps(day) )
                        await operator.session.command(command, ...parameters);

                    await operator.run('endLevel');

                    const at = `${name}, day ${day + 1} of ${now[name].length}`;

                    now = { ...now, [name]: result(now[name], day) };

                    assert.deepEqual(
                        ( await peopleIn(operator) ).map(person => [person.name, person.days]),
                        Object.entries(now).map(([person, days]) => [person, days.map(hours => ({ hours, note: ( hours === 9 ) ? null : NOTE(hours) }))]),
                        at
                    );
                }
            }
        });
    }

    /** The names of the people in the tree of the case, in the order of their forms. */
    const peopleInTree = operator => Object.values(nodesOf(operator.engine.getCaseTree()))
        .filter(({ name }) => name === 'D_NAME')
        .map(({ value }) => value.trim());

    // what the operator does at the name of a person (counted from 0), and who has a form then
    const MOVES = {
        'can be deleted': { command: ['deleteOcc'], result: (people, at) => people.toSpliced(at, 1) },
        'can get another one before them': { command: ['insertOcc'], result: (people, at) => people.toSpliced(at, 0, 'DORA') },
        'can get another one after them': { command: ['insertOccAfter'], result: (people, at) => people.toSpliced(at + 1, 0, 'DORA') },
        'can be where the people are sorted by their names': { command: ['sortOcc', false], result: people => people.toReversed() }
    };

    for( const [what, { command, result }] of Object.entries(MOVES) ) {
        it(`each person ${what}; the days and their notes go with the people, and nobody else is there`, async t => {
            const hoursOf = { ...HOUSE, DORA: [9] };

            for( const house of [COUPLE, HOUSE] ) {
                for( const [index, name] of Object.keys(house).entries() ) {
                    const people = result(Object.keys(house), index);

                    // (there is no form for a fourth one)
                    if( people.length > 3 )
                        continue;

                    const operator = await storeHouse(t, { house, hasNotes: true });

                    await operator.modify('ABC07');
                    await goToPerson(operator, name, 'D_NAME');
                    assert.equal(await operator.session.command(...command), true);

                    // (in a case that is stored the roster is at its end after that day)
                    if( people.includes('DORA') ) {
                        await operator.run('goToField', operator.symbol('D_NAME'), people.indexOf('DORA') + 1, 0, 0);
                        await operator.fill({ [operator.at]: 'DORA', 'D_HOURS[1]': 9 });
                    }

                    const at = `at ${name}, one of ${Object.keys(house).length}`;

                    assert.deepEqual(peopleInTree(operator), people, `${at}: in the tree of the case`);

                    await operator.run('endLevel');

                    assert.deepEqual(await peopleIn(operator), people.map(person => ({
                        name: person,
                        days: hoursOf[person].map(hours => ({ hours, note: ( person === 'DORA' ) ? null : NOTE(hours) })),
                        sum: hoursOf[person].reduce((sum, hours) => sum + hours, 0)
                    })), `${at}: in the data file`);
                }
            }
        });
    }

    // what logic does with the people, one after the other, for a page that asks for it; [what, person, other person]
    const BY_LOGIC = [['swap', 1, 3], ['swap', 1, 2], ['sort'], ['delete', 1], ['insert', 1], ['delete', 2], ['insert', 2], ['swap', 1, 3], ['delete', 3]];

    const moved = (people, [what, person, other]) => {
        switch( what ) {
            case 'delete': return people.toSpliced(person - 1, 1);
            case 'insert': return people.toSpliced(person - 1, 0, { name: '', days: [] });
            case 'sort': return people.toSorted((one, another) => one.name < another.name ? -1 : 1);
            case 'swap': return people.with(person - 1, people[other - 1]).with(other - 1, people[person - 1]);
        }
    };

    for( const isStored of [true, false] ) {
        it(`each person can be moved by logic, in a case that is ${isStored ? 'stored' : 'new'}; the days go with the people, for logic and for the operator`, async t => {
            const operator = await ( isStored ? storeHouse(t) : enterHouse(t) );

            if( isStored ) {
                await operator.modify('ABC07');
                await operator.goTo('D_LAST');
            }

            const ask = openAskingPage(operator);
            let people = Object.entries(HOUSE).map(([name, days]) => ({ name, days }));

            for( const [index, change] of BY_LOGIC.entries() ) {
                const [what, person = 0, other = 0] = change;
                const step = `step ${index + 1}, ${change.join(' ')}`;

                assert.notEqual(await ask(`MovePeople("${what}", ${person}, ${other});`), 0, step);
                people = moved(people, change);

                assert.equal(operator.at, 'D_LAST[1]', `${step}: the operator stays there`);
                assert.deepEqual(peopleInTree(operator), people.map(({ name }) => name), `${step}: the tree of the case`);

                for( const [index, { name, days }] of people.entries() ) {
                    assert.equal(await ask(`DaysOf(${index + 1});`), [...days, ...Array(4 - days.length).fill('-')].join(' '), `${step}: what logic knows of ${name || 'the new one'}`);

                    // a click on the last day, and one on the name
                    if( days.length > 0 ) {
                        await operator.run('goToField', operator.symbol('D_HOURS'), index + 1, days.length, 0);
                        assert.deepEqual([operator.at, operator.field.indexes[0], operator.field.numericValue], [`D_HOURS[${days.length}]`, index + 1, days.at(-1)],
                                         `${step}: the last day of ${name}`);
                    }

                    await operator.run('goToField', operator.symbol('D_NAME'), index + 1, 0, 0);
                    assert.equal(operator.field.dataBuffer.trim(), name, step);

                    // (somebody new: with one day)
                    if( name === '' ) {
                        await operator.fill({ [operator.at]: 'DORA', 'D_HOURS[1]': 9 });
                        people = people.with(index, { name: 'DORA', days: [9] });
                    }
                }

                await operator.goTo('D_LAST');
            }

            assert.equal(await operator.fill({ D_LAST: 5 }), null, 'the case does not come to its end');
            assert.deepEqual(( await peopleIn(operator) ).map(({ name, days }) => ({ name, days: days.map(({ hours }) => hours) })), people);
        });
    }

    // (the name does not repeat on its form: its day is 0)
    for( const [where, field, day] of [['name', 'D_NAME', 0], ['first day', 'D_HOURS', 1], ['second day', 'D_HOURS', 2]] ) {
        it(`people can be moved by logic while the operator is at the ${where} of one, who stays there and goes on through all days of the person who has come`, async t => {
            const operator = await storeHouse(t);

            await operator.modify('ABC07');

            const ask = openAskingPage(operator);
            const line = Math.max(day, 1);

            // (first somebody with more days comes, and then the one with less comes back)
            for( const name of ['BERT', 'ANNA'] ) {
                await operator.run('goToField', operator.symbol(field), 1, day, 0);
                assert.notEqual(await ask('MovePeople("swap", 1, 2);'), 0);
                assert.deepEqual([operator.at, operator.field.indexes[0]], [`${field}[${line}]`, 1], `${name} comes`);

                const seen = [];

                while( operator.field.indexes[0] === 1 && seen.length <= 4 ) {
                    if( operator.field.name === 'D_HOURS' )
                        seen.push(operator.field.numericValue);

                    await operator.run('nextField');
                }

                assert.deepEqual(seen, HOUSE[name].slice(line - 1), `${name} comes: the days that the Enter key leads through`);
            }
        });
    }

    it('asks for the name of a person who has just been put between two others', async t => {
        for( const [command, name] of [['insertOcc', 'BERT'], ['insertOccAfter', 'ANNA']] ) {
            const operator = await storeHouse(t, { house: COUPLE });

            await operator.modify('ABC07');
            await goToPerson(operator, name, 'D_NAME');
            assert.equal(await operator.session.command(command), true);
            assert.equal(operator.at, 'D_NAME[2]', `${command} at ${name}`);
        }
    });
});


// What follows needs an application that has room for more people than days, or one whose logic moves them in the middle of its
// procedures: test/fixtures/Script. There are up to five people, and three days for each.

/**
 * Opens that application, and enters people with their days.
 * @param {object} t the test
 * @param {'Script'|'ScriptFree'} name who leads: in Script the application (99 ends the days, and stays as the last of them),
 *        in ScriptFree the operator
 * @param {object[]} people [name, ...hours] of each
 * @param {Object<string, string>} [acts] what logic does, and where: with { 'S_HOURS postproc 2': 'days swap 1 2' } it swaps
 *        two days of the person when this procedure runs for the second time
 */
async function openScript(t, name, people, acts = { }) {
    const script = Object.entries(acts).map(([moment, act]) => {
        const [whom, what, ...lines] = act.split(' ');

        return moment.padEnd(32) + whom.padEnd(8) + what.padEnd(8) + lines.map(line => line.padEnd(4)).join('');
    });

    const operator = await Operator.open(t, 'Script', {
        pff: `${name}.pff`,
        extraFiles: [{ path: 'script.txt', data: new TextEncoder().encode(script.join('\r\n')) }],
        answers: { modalDialog: () => YES }
    });

    await operator.fill({ SC_ID: 1 });

    for( const [index, [person, ...days]] of people.entries() ) {
        // (where the operator leads, it is the operator who ends the days of the person before)
        if( operator.field.name === 'S_HOURS' )
            await operator.run('endGroup');

        await operator.fill({ [`S_NAME[${index + 1}]`]: person });

        for( const [day, hours] of days.entries() )
            await operator.fill({ [`S_HOURS[${day + 1}]`]: hours });
    }

    assert.deepEqual(operator.questions(), []);

    return operator;
}

/** The people of the case that is open, each with the days that the case has come to: [name, ...hours]. */
function peopleOfCase(operator) {
    const people = [];

    const visit = ({ name, value, children }) => {
        if( name === 'S_NAME' )
            people.push([value.trim()]);

        else if( name === 'S_HOURS' )
            people.at(-1).push(Number(value));

        children.forEach(visit);
    };

    visit(operator.engine.getCaseTree());

    return people;
}


describe('A form for each person with a roster on it, and what is moved there (Script)', { skip, timeout: 60000 }, () => {
    it('more people than a person can have days: they are sorted, each with their own', async t => {
        const operator = await openScript(t, 'Script', [['EVA', 6, 99], ['DORA', 10, 99], ['CARL', 1, 99], ['BERT', 2, 99], ['ANNA', 3, 99]]);

        await operator.goTo('S_NAME', 2);
        assert.equal(await operator.run('sortOcc', true), 'S_NAME[2]');
        assert.equal(operator.field.dataBuffer.trim(), 'BERT');
        assert.deepEqual(peopleOfCase(operator), [['ANNA', 3, 99], ['BERT', 2, 99], ['CARL', 1, 99], ['DORA', 10, 99], ['EVA', 6, 99]]);
    });

    it('the days of the last person are sorted when the operator comes back to them from the end of the case, and logic finds nothing wrong', async t => {
        const operator = await openScript(t, 'Script', [['ANNA', 9, 3, 12]]);

        await operator.fill({ 'S_NAME[2]': '' });
        assert.equal(operator.at, 'S_LAST[1]');
        assert.equal(await operator.run('previousField'), 'S_HOURS[3]');
        assert.equal(await operator.run('sortOcc', true), 'S_HOURS[3]');
        assert.deepEqual(peopleOfCase(operator), [['ANNA', 3, 9, 12]]);
        assert.deepEqual(operator.questions(), []);
    });

    // (such a person has no days, but still the number that logic has counted: S_SUM, which is protected)
    it('a person whose name was taken away stays behind the others when they are sorted', async t => {
        const operator = await openScript(t, 'ScriptFree', [['ANNA', 7, 3, 7], ['BERT']]);

        await operator.run('endGroup');
        assert.equal(await operator.run('previousField'), 'S_NAME[2]');
        assert.equal(await operator.fill({ 'S_NAME[2]': '' }), 'S_LAST[1]');
        assert.equal(await operator.run('previousField'), 'S_NAME[2]');
        assert.equal(await operator.run('sortOcc', true), 'S_NAME[2]');
        assert.deepEqual(peopleOfCase(operator), [['ANNA', 7, 3, 7], ['']]);
    });

    it('logic swaps two days when the second one was entered: the operator goes on with the third one, and all of them are stored', async t => {
        const operator = await openScript(t, 'Script', [['ANNA', 6, 3, 5], ['BERT', 4, 99]], { 'S_HOURS postproc 2': 'days swap 1 2' });

        assert.equal(await operator.fill({ 'S_NAME[3]': '', S_LAST: 1 }), null, 'the case does not come to its end');

        const { person_rec: people } = await tablesOf(operator.session.readFile(operator.file('Script Data.csdb')));

        assert.deepEqual(people.map(person => [person.s_name, person['s_hours(1)'], person['s_hours(2)'], person['s_hours(3)'], person.s_sum]),
                         [['ANNA', 3, 6, 5, 14], ['BERT', 4, 99, null, 103]]);
    });

    it('logic puts a person behind the one whose day the operator deletes: that is where the new one comes, and not before that one', async t => {
        const operator = await openScript(t, 'ScriptFree', [['ANNA', 6, 3, 5]], { 'S_HOURS killfocus 4': 'people insert 2' });

        assert.equal(await operator.run('previousField'), 'S_HOURS[3]');
        assert.equal(await operator.run('deleteOcc'), 'S_HOURS[2]');
        assert.deepEqual(operator.field.indexes.slice(0, 2), [1, 2]);
        assert.deepEqual(peopleOfCase(operator).slice(0, 2), [['ANNA', 6, 3], ['']]);
    });

    // (the operator is with the third one of three then: nobody is the third one any more, and the hours are asked for the same person)
    it('logic deletes another person when the operator comes to the hours of the last one: they are the hours of that one', async t => {
        const operator = await openScript(t, 'ScriptFree', [['ANNA', 3], ['BERT', 4], ['CARL', 5]], { 'S_HOURS onfocus 5': 'people delete 1' });

        await operator.goTo('S_NAME', 2);
        assert.equal(operator.field.dataBuffer.trim(), 'CARL');
        assert.deepEqual(peopleOfCase(operator), [['BERT', 4], ['CARL', 5]]);
        assert.equal(await operator.run('deleteOcc'), 'S_NAME[1]');
        assert.equal(operator.page.group.dataOccurrences, 1);
        assert.deepEqual(peopleOfCase(operator), [['BERT', 4]]);
    });

    it('logic goes on to another person while the operator inserts a day: the hours that are missing before that are asked for', async t => {
        const operator = await openScript(t, 'ScriptFree', [['ANNA', 3], ['BERT']], { 'S_HOURS preproc 4': 'go advance 4' });

        await operator.run('insertOccAfter');
        assert.deepEqual([operator.field.name, operator.field.indexes[0]], ['S_HOURS', 2]);
        assert.match(operator.questions().join(), /^WARNING: Out of range! Please enter a valid value for S_HOURS\(2,/);
    });
});
