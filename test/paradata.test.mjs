// The log that the engine writes where the start file of an application names one (CSPro calls it paradata): who
// worked with which device and which program, when that was, how long each field took, what was entered, and what
// became of the case. Nobody sees it during the work. It is looked at in the office, with CSPro's Paradata Viewer,
// when nothing can be asked any more.
//
// The clock of these tests is a pretend one: the engine asks it as it asks that of the browser, so each time and
// each duration in the log is known to the second.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryDatabase } from '../web/engine/file-store.js';
import { Operator, tablesOf } from './helpers/entry.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

describe('The log of an application', { skip, timeout: 60000 }, () => {
    const momentOf = time => Date.parse(`2026-03-02T${time}Z`);

    /** Opens the application Trail at eight o'clock, with its first case. `clock` says what time it is from then on. */
    async function begin(t, options = { }) {
        t.mock.timers.enable({ apis: ['Date'], now: momentOf('08:00:00') });

        return { operator: await Operator.open(t, 'Trail', options), clock: time => t.mock.timers.setTime(momentOf(time)) };
    }

    /** The tables of the log, which is complete when the application is closed. */
    async function closedLogOf(operator) {
        await operator.session.command('onStop');
        assert.equal(await operator.session.command('closeApplication'), true);

        return tablesOf(operator.session.readFile(operator.file('Trail.cslog')));
    }

    /**
     * What happened, as the log tells it: a line for each event, with its time. (The log has a list of its tables, and
     * another one of what the numbers in them mean. What it says about the device after each step is left out.)
     */
    function storyOf(log) {
        const tables = new Map(log.metadata_table_info.map(({ code, table }) => [code, table]));
        const rowOf = (table, id) => log[table].find(row => row.id === id);
        const nameOf = id => rowOf('name', id).name;

        const meaningOf = (table, column, code) => {
            const { id } = log.metadata_table_info.find(row => row.table === table);
            const { id: place } = log.metadata_column_info.find(row => row.metadata_table_info === id && row.column === column);

            return log.metadata_code_info.find(row => row.metadata_column_info === place && row.code === code).value;
        };

        const wordsFor = {
            application_event: ({ action }) => `the application: ${meaningOf('application_event', 'action', action)}`,
            session_event: ({ action }) => `the session: ${meaningOf('session_event', 'action', action)}`,
            case_event: ({ action }) => `the case: ${meaningOf('case_event', 'action', action)}`,

            data_source_event({ action, data_source_instance: instance, case_key_info: key }) {
                const { filename } = rowOf('data_source_info', rowOf('data_source_instance', instance).data_source_info);
                const whichCase = key ? ` ${rowOf('case_key_info', key).key}` : '';

                return `${filename.split('/').at(-1)}: ${meaningOf('data_source_event', 'action', action)}${whichCase}`;
            },

            field_entry_event: ({ field_entry_instance: instance, display_duration: seconds }) =>
                `${nameOf(rowOf('field_info', rowOf('field_entry_instance', instance).field_info).field_name)}: ${seconds} seconds`,

            field_validation_event: ({ field_value_info: id }) => `${nameOf(rowOf('field_value_info', id).field_name)} = ${rowOf('field_value_info', id).value}`
        };

        return log.event.filter(({ type }) => tables.get(type) in wordsFor)
            .map(({ id, type, time }) => `${new Date(time * 1000).toISOString().slice(11, 19)} ${wordsFor[tables.get(type)](rowOf(tables.get(type), id))}`);
    }

    it('says what happened and when: how long each field took, what was entered, and what was written into which file', async t => {
        const { operator, clock } = await begin(t);

        clock('08:01:30');
        await operator.fill({ TRAIL_ID: 7 });

        // (the operator sees that the number was wrong)
        clock('08:02:00');
        await operator.session.command('previousField');
        clock('08:02:10');
        await operator.fill({ TRAIL_ID: 1 });
        clock('08:12:00');
        await operator.fill({ TRAIL_TEXT: 'the first one' });

        assert.deepEqual(storyOf(await closedLogOf(operator)), [
            '08:00:00 the application: start', '08:00:00 Trail Data.csdb: open', '08:00:00 Trail Copy.csdb: open',
            '08:00:00 the session: start', '08:00:00 the case: start',
            '08:00:00 TRAIL_ID: 90 seconds', '08:01:30 TRAIL_ID = 7',
            '08:01:30 TRAIL_TEXT: 30 seconds',
            '08:02:00 TRAIL_ID: 10 seconds', '08:02:10 TRAIL_ID = 1',
            '08:02:10 TRAIL_TEXT: 590 seconds', '08:12:00 TRAIL_TEXT = the first one',
            '08:12:00 Trail Copy.csdb: write_case 001', '08:12:00 Trail Data.csdb: write_case 001',
            '08:12:00 the case: stop', '08:12:00 the session: stop',
            '08:12:00 Trail Data.csdb: close', '08:12:00 Trail Copy.csdb: close', '08:12:00 the application: stop'
        ]);
    });

    it('goes on at the next visit, behind what is in it already; a case that the operator gave up is in it too', async t => {
        const { operator, clock } = await begin(t, { database: memoryDatabase() });

        clock('08:05:00');
        await operator.fill({ TRAIL_ID: 1, TRAIL_TEXT: 'the first one' });

        const before = await closedLogOf(operator);

        clock('14:00:00');

        const later = await operator.comeBack({
            answers: { choiceDialog: ({ choices }) => choices.findIndex(choice => /^Discard/.test(choice)) + 1 }
        });

        clock('14:00:40');
        await later.fill({ TRAIL_ID: 2 });
        clock('14:03:00');
        await later.session.command('requestStop');
        assert.deepEqual(later.cases().map(({ key }) => key), ['001'], 'the second case was given up');

        const story = storyOf(await closedLogOf(later));

        assert.deepEqual(story.slice(0, storyOf(before).length), storyOf(before), 'the first visit');

        // (the engine puts a field into the log when the operator goes on from it: the one where they stopped is not there)
        assert.deepEqual(story.slice(storyOf(before).length), [
            '14:00:00 the application: start', '14:00:00 Trail Data.csdb: open', '14:00:00 Trail Copy.csdb: open',
            '14:00:00 the session: start', '14:00:00 the case: start',
            '14:00:00 TRAIL_ID: 40 seconds', '14:00:40 TRAIL_ID = 2',
            '14:03:00 the case: stop', '14:03:00 the session: stop',
            '14:03:00 Trail Data.csdb: close', '14:03:00 Trail Copy.csdb: close', '14:03:00 the application: stop'
        ], 'the second visit');
    });

    it('names a case that is modified as the data file does, so that the two can be put together', async t => {
        const { operator } = await begin(t, { database: memoryDatabase() });

        await operator.fill({ TRAIL_ID: 1, TRAIL_TEXT: 'the first one' });

        const later = await operator.comeBack({ starts: false });

        assert.equal(await later.session.command('modifyCase', later.cases()[0].position), true);
        await later.fill({ TRAIL_ID: 1, TRAIL_TEXT: 'another text' });

        const { cases: [{ id }] } = await later.stored();
        const log = await closedLogOf(later);

        assert.equal(log.case_info.find(row => row.id === log.case_instance.at(-1).case_info).uuid, id);
    });

    it('says who worked, and on which device', async t => {
        const { operator } = await begin(t);
        const { device_info: [{ username, deviceid }] } = await closedLogOf(operator);

        // (the two that the page gave the engine; functions of logic have them too: getusername, getdeviceid)
        assert.deepEqual({ username, deviceid }, { username: 'tester', deviceid: 'test-device' });
    });

    it('says what the device runs, and in the place of the version is one', async t => {
        const { operator } = await begin(t);
        const { device_info: [{ os, os_detailed: version }] } = await closedLogOf(operator);

        assert.notEqual(os, '');
        assert.notEqual(version, '');
        assert.doesNotMatch(version, /TODO/);
    });

    it('says which browser it was, and how large its screen', async t => {
        const pretend = { navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36' }, screen: { width: 1536, height: 864 }, devicePixelRatio: 1.25 };

        for( const [name, value] of Object.entries(pretend) ) {
            const before = Object.getOwnPropertyDescriptor(globalThis, name);

            Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

            t.after(() => {
                delete globalThis[name];

                if( before )
                    Object.defineProperty(globalThis, name, before);
            });
        }

        const { operator } = await begin(t);
        const { device_info: [device] } = await closedLogOf(operator);

        // (the screen in its own dots, as CSEntry on Windows has it; the engine writes these numbers as texts)
        assert.deepEqual({ version: device.os_detailed, width: device.screen_width, height: device.screen_height },
                         { version: 'Chrome 159 (Windows)', width: '1920', height: '1080' });
    });

    it('says which application it was, and which version of CSPro ran it', async t => {
        const { operator } = await begin(t);
        const { application_info: [application], diagnostics_info: [program] } = await closedLogOf(operator);

        assert.deepEqual([application.name, application.type, application.filename, application.pff_filename],
                         ['TRAIL', 'entry', operator.file('Trail.ent'), operator.file('Trail.pff')]);

        // (the engine says of itself how many bits it has, too)
        assert.equal(program.version_detailed, operator.session.info.version.replace(/ \(.*\)$/, ''));
    });

    it('says how far the clock of the device is from the time of Greenwich, to the minute, in winter and in summer', async t => {
        const zone = process.env.TZ;

        t.after(() => {
            if( zone === undefined )
                delete process.env.TZ;

            else
                process.env.TZ = zone;
        });

        for( const [place, day, minutes] of [
            ['Asia/Kathmandu', '2026-01-15', 5 * 60 + 45],
            ['America/St_Johns', '2026-01-15', -3 * 60 - 30],
            ['America/St_Johns', '2026-07-15', -2 * 60 - 30]
        ] ) {
            process.env.TZ = place;
            t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${day}T12:00:00Z`) });

            const { application_instance: [visit], event: [first] } = await closedLogOf(await Operator.open(t, 'Trail'));

            assert.equal(visit.time_offset, minutes, `${place}, ${day}`);
            assert.equal(new Date(first.time * 1000).toISOString(), `${day}T12:00:00.000Z`, 'the times themselves are those of Greenwich');
            t.mock.timers.reset();
        }
    });
});
