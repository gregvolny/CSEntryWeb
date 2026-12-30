// The two deployed sample applications: several programs that start each other (a login, a menu,
// a questionnaire), with files that they share and reports that they show. A household of the census
// is stopped, saved half, continued from the menu, completed and opened again. In the questionnaire of
// the survey each person has a form, with a line for each day on it: a field is one of a person and of
// a day there.
//
// The tests of one application are the working day of one operator: each goes on where the one before
// it has stopped.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import { tablesOf, YES } from './helpers/entry.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, samplesDirectory, select, where, withoutSamples } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

/** A pretend operator: answers fields by name and the engine's dialogs by the caption of a button. */
function createOperator(session, ui) {
    const browser = new PretendBrowser(session);

    // (the engine goes on when an answer of the test throws, so the error is kept for afterEach)
    ui.requestFailed = (type, error) => browser.failures.push(error);

    const operator = {
        browser,
        messages: [],

        // [pattern of the message, pattern of the button to press]
        buttons: [],

        // pattern of the choice to take in the dialog that asks what to do when the operator stops
        stopChoice: /^Discard/,

        async enter(answers, until = () => false) {
            let page = session.engine.getCurrentPage();

            for( let steps = 0; page && !until(page); ++steps ) {
                assert.ok(steps < 60, `the case does not advance; it is on ${where(page)}`);

                const field = currentField(page);
                let answer = answers[field.name];

                assert.notEqual(answer, undefined, `the test has no answer for ${where(page)}: ${field.responses?.map(response => response.label).join(', ')}`);

                // an answer is given once: a field that asks again needs the next one
                if( Array.isArray(answer) ) {
                    assert.ok(answer.length > 0, `the test has no more answers for ${where(page)}`);
                    answer = answer.shift();
                }

                if( answer !== null && typeof answer === 'object' )
                    answer = select(field, answer);

                page = await session.command('setFieldValueAndAdvance', answer);
            }

            return page;
        },

        async stop() {
            await session.command('requestStop');

            if( session.engine.getState().started )
                await session.command('onStop');

            assert.equal(session.engine.getState().started, false);
        }
    };

    ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
        if( payload.name === 'errmsg' ) {
            operator.messages.push(input.message);

            const rule = operator.buttons.find(([messagePattern]) => messagePattern.test(input.message));
            const button = rule ? input.buttons.find(candidate => rule[1].test(candidate.caption)) : input.buttons[input.defaultButtonIndex ?? 0];

            assert.ok(button, `"${input.message}" has no button like ${rule?.[1]}: ${input.buttons.map(candidate => candidate.caption).join(', ')}`);

            return { index: button.index };
        }

        throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);
    });

    ui.answers.choiceDialog = payload => {
        const index = payload.choices.findIndex(choice => operator.stopChoice.test(choice));

        assert.ok(index >= 0, `${payload.title} has no choice like ${operator.stopChoice}: ${payload.choices.join(', ')}`);

        return index + 1;
    };

    return operator;
}

describe('Popstan Census (login, menu and household questionnaire)', { skip: skip || withoutSamples('DeployPSC'), timeout: 60000 }, () => {
    const DIRECTORY = '/CSPro/csentry/DeployPSC';

    // The interview with the household of ANNA: when it begins and ends, by a pretend clock, and what the receiver says about
    // the place (latitude;longitude;altitude;satellites;accuracy;time, with -1 for what it does not know).
    const INTERVIEW = {
        begins: Date.parse('2026-03-02T09:00:00Z'), ends: Date.parse('2026-03-02T09:42:10Z'),
        position: '38.889248000;-77.050636000;-1;-1;12.500000000;085945'
    };

    let session, library, ui, operator;

    before(async () => {
        ui = createRecordingUi();
        ({ session, library } = await openSession({ ui, applications: ['DeployPSC'] }));
        operator = createOperator(session, ui);
    });

    afterEach(() => operator.browser.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    /** What CSEntry does when a program has ended: it runs the one that its logic named, or else the one that its PFF file names. */
    async function runNext() {
        const path = ui.noticesOfType('execPff').at(-1)?.path ?? session.engine.getApplicationInfo().onExitPffPath;

        ui.notices.length = 0;

        await session.command('onStop');
        assert.equal(await session.command('closeApplication'), true);
        assert.equal(await session.command('initApplication', path), true);

        // (a file can name a case that is there already)
        const { action, position } = session.engine.queryPffStartMode();

        assert.equal(await session.command(...( action === 'modify' ? ['modifyCase', position] : ['start'] )), true);

        return path;
    }

    /** The households that the data file has for the assignment of the operator, by their numbers. */
    const householdsOfAssignment = () => Object.fromEntries(session.engine.getCases(true).filter(({ key }) => key.startsWith('1109101'))
        .map(({ key, isPartial }) => [key.slice(7), isPartial ? 'saved half' : 'complete']));

    it('lists only the program that starts the application', () => {
        const [application] = library.list();

        assert.equal(application.name, 'DeployPSC');
        assert.deepEqual(application.entryPoints.map(entryPoint => [entryPoint.relativePath, entryPoint.label]), [['Login/Login.pff', 'Popstan Census']]);
        assert.deepEqual(application.otherPffs.map(pff => pff.relativePath).sort(), ['Household/Household.pff', 'Menu/Menu.pff']);

        // the data that an update would keep
        assert.deepEqual(library.dataFiles('DeployPSC').map(file => file.relativePath).sort(),
                         ['Data/Assignments.csdb', 'Data/Geocodes.csdb', 'Data/Household.csdb', 'Data/Household.cslog', 'Data/Staff.csdb']);
    });

    it('opens the login, which reads the staff from a file that the programs share', async () => {
        assert.equal(await session.command('initApplication', `${DIRECTORY}/Login/Login.pff`), true);

        const info = session.engine.getApplicationInfo();

        assert.equal(info.description, 'Popstan Census');
        assert.equal(info.fullScreen, 'yes');
        assert.equal(info.locks.caseListing, true);
        assert.deepEqual(session.engine.queryPffStartMode(), { action: 'add', levelIndex: 0 });

        // what its designer chose, where the other applications of the tests have what CSPro gives to all: a response that
        // is chosen goes on to the next field, the case has no tree and is not saved half, and its messages have no numbers
        const { autoAdvanceOnSelection, showCaseTree, allowsPartialSave, showErrorMessageNumbers, comboBoxShowOnlyDiscreteValues } = info;

        assert.deepEqual({ autoAdvanceOnSelection, showCaseTree, allowsPartialSave, showErrorMessageNumbers, comboBoxShowOnlyDiscreteValues },
                         { autoAdvanceOnSelection: true, showCaseTree: false, allowsPartialSave: false, showErrorMessageNumbers: false,
                           comboBoxShowOnlyDiscreteValues: true });

        assert.equal(await session.command('start'), true);

        const page = session.engine.getCurrentPage();

        assert.equal(where(page), 'L_LOGIN[1]');
        assert.equal(currentField(page).captureTypeName, 'RadioButton');
        assert.ok(currentField(page).responses.some(response => response.label === 'INTVW02'), 'the staff are the responses');
    });

    it('refuses a wrong PIN and accepts the right one', async () => {
        let page = await operator.enter({ L_LOGIN: { label: 'INTVW02' }, L_PIN_CODE_CONFIRMATION: [4321] }, page => operator.messages.length > 0);

        assert.match(operator.messages[0], /Invalid PIN/i);
        assert.equal(where(page), 'L_PIN_CODE_CONFIRMATION[1]');

        page = await operator.enter({ L_PIN_CODE_CONFIRMATION: [1234] }, page => page.fieldName !== 'L_PIN_CODE_CONFIRMATION');

        assert.equal(where(page), 'L_ASSIGNMENT_SELECTION[1]');
        assert.equal(page.commands.partialSave, false, 'half a login can be saved');
    });

    it('starts the menu when an assignment is chosen', async () => {
        const page = await operator.enter({ L_ASSIGNMENT_SELECTION: { label: 'Interview:' } });

        // the login wrote a PFF for the menu and asked CSEntry to run it
        assert.equal(page, null);
        assert.equal(session.engine.getStopCode(), 1);
        assert.deepEqual(ui.noticesOfType('execPff'), [{ path: '/tmp/menu_pff.pff' }]);

        // the PFF names the menu's folder in lower case; the folder is "Menu"
        assert.match(session.readTextFile('/tmp/menu_pff.pff'), /Application=.*\/menu\/Menu\.ent/);

        await runNext();

        const info = session.engine.getApplicationInfo();

        assert.equal(info.name, 'MENU');
        assert.equal(info.onExitPffPath, `${DIRECTORY}/Login/Login.pff`);
        assert.equal(where(session.engine.getCurrentPage()), 'M_INTERVIEWER_MENU[1]');
    });

    it('starts the questionnaire for a new household when the operator confirms', async () => {
        operator.messages.length = 0;
        operator.buttons.push([/Are you sure that you want to add a household/, /^Yes$/]);

        const page = await operator.enter({ M_INTERVIEWER_MENU: { label: 'Add new household' } });

        assert.equal(page, null);
        assert.equal(operator.messages.length, 1);
        assert.deepEqual(ui.noticesOfType('execPff'), [{ path: '/tmp/household_pff.pff' }]);

        await runNext();

        const info = session.engine.getApplicationInfo();

        assert.equal(info.name, 'HOUSEHOLD');
        assert.equal(info.showCaseTree, true);
        assert.equal(info.onExitPffPath, `${DIRECTORY}/Menu/Menu.pff`);
        assert.equal(session.exists(info.onExitPffPath), true);

        const { forms } = session.engine.getFormData().formFiles[0];

        assert.equal(forms.length, 4);
        assert.ok(forms.some(form => form.rosters.length > 0));

        // (for those who do not see the form the page says which field it is with these)
        assert.deepEqual(forms[0].fields.map(({ label }) => label),
                         ['Province', 'District', 'Enumeration Area', 'Household Number', 'Segment', 'Interview Introduction', 'GPS Reading']);
    });

    it('goes through the first questions of the household', async () => {
        operator.messages.length = 0;
        operator.buttons.push([/Confirm that .* is the head of household/, /^Continue$/]);

        // the receiver has no reading the first time, and one the second time:
        // latitude;longitude;altitude;satellites;accuracy;time, with -1 for what is not known
        const readings = ['', '38.889248000;-77.050636000;-1;-1;12.500000000;101530'];

        ui.answers['notify:gpsOpen'] = () => true;
        ui.answers['notify:gpsClose'] = () => true;
        ui.answers.gpsRead = () => readings.shift();

        // (were the application to ask a third time, the test would have no answer for it)
        const page = await operator.enter({
            HH_INTRODUCTION: { label: 'Begin interview' },
            HH_GPS_READING: [{ label: 'Yes' }, { label: 'Yes' }],
            HH_POPULATION_SECTION: { label: 'Continue' },
            HH_NAME: ['MARIA LOPEZ']
        }, page => page.fieldName !== 'HH_NAME' && operator.messages.length > 0);

        // without a reading the application asked its question again; with one it went on
        assert.deepEqual(readings, []);
        assert.ok(ui.noticesOfType('gpsOpen').length >= 1);
        assert.equal(ui.noticesOfType('gpsClose').length, 1);

        // the logic says gps(read, 120, 20): wait up to 120 seconds for a reading that is accurate
        // to 20 meters. The time reaches the user interface in milliseconds.
        assert.deepEqual(ui.requestsOfType('gpsRead'), [{ waitTime: 120000, accuracy: 20 }, { waitTime: 120000, accuracy: 20 }]);
        assert.match(operator.messages[0], /Confirm that MARIA LOPEZ is the head of household/);
        assert.notEqual(page, null);
        assert.equal(page.formName, 'FORM004');
        assert.equal(page.group.isRoster, true);

        const values = session.engine.getFieldValues(-1);
        const names = values.rosters.flatMap(roster => roster.rows.flatMap(row => row.fields)).filter(field => field.name === 'HH_NAME');

        assert.equal(names[0].value.trim(), 'MARIA LOPEZ');
    });

    it('asks whether the household is to be saved when the operator stops: with Cancel it goes on, with No nothing of it is left', async () => {
        const question = 'Do you want to save the data before quitting?';
        const place = where(session.engine.getCurrentPage());

        operator.messages.length = 0;

        // (the application has a function OnStop, which asks this in the place of CSEntry's own question)
        operator.buttons.push([/save the data before quitting/, /^Cancel$/]);
        await session.command('requestStop');
        assert.equal(where(session.engine.getCurrentPage()), place);

        operator.buttons.splice(-1, 1, [/save the data before quitting/, /^No$/]);
        await operator.stop();

        assert.deepEqual(operator.messages, [question, question]);
        assert.deepEqual(householdsOfAssignment(), { A0001: 'saved half' });

        assert.equal(await session.command('closeApplication'), true);
        assert.equal(session.exists(`${DIRECTORY}/Data/Household.csdb`), true);
        assert.equal(session.module.csproActivationCount(), 0);
    });

    it('saves half a household with Yes; the menu that comes after it has it in its list, and it goes on from there', async t => {
        t.mock.timers.enable({ apis: ['Date'], now: INTERVIEW.begins });
        ui.answers.gpsRead = () => INTERVIEW.position;

        // (the login has written this file: the menu for the operator who logged in)
        assert.equal(await session.command('initApplication', '/tmp/menu_pff.pff'), true);
        assert.equal(await session.command('start'), true);
        await operator.enter({ M_INTERVIEWER_MENU: { label: 'Add new household' } });
        await runNext();

        await operator.enter({
            HH_INTRODUCTION: { label: 'Begin interview' }, HH_GPS_READING: { label: 'Yes' }, HH_POPULATION_SECTION: { label: 'Continue' }, HH_NAME: 'ANNA'
        }, page => page.fieldName === 'HH_SEX');

        operator.buttons.splice(-1, 1, [/save the data before quitting/, /^Yes$/]);
        await operator.stop();
        assert.deepEqual(householdsOfAssignment(), { A0001: 'saved half', A0002: 'saved half' });
        assert.equal(await runNext(), `${DIRECTORY}/Menu/Menu.pff`);

        assert.equal(await operator.enter({ M_INTERVIEWER_MENU: { label: 'Continue working on household A0002 - ANNA' } }), null);
        await runNext();
        await operator.enter({ HH_INTRODUCTION: { label: 'Continue interview where previously left off' } }, page => page.fieldName !== 'HH_INTRODUCTION');

        assert.equal(where(session.engine.getCurrentPage()), 'HH_SEX[1]');
        assert.deepEqual(session.engine.getFieldValues(1).rosters[0].rows[0].fields.map(({ value }) => value.trim()), ['1', 'ANNA', '01', '', '']);
    });

    it('takes the household to its end; it is complete in the data then, and in the list of the menu', async t => {
        t.mock.timers.enable({ apis: ['Date'], now: INTERVIEW.ends });

        const page = await operator.enter({
            HH_NAME: ['BERT', 'CARLA'], HH_SEX: [{ label: 'Female' }, { label: 'Male' }, { label: 'Female' }],
            HH_RELATIONSHIP: [{ label: 'Spouse' }, { label: 'Son/Daughter' }], HH_MORE_ROWS: [{ label: 'Yes' }, { label: 'Yes' }, { label: 'No' }],
            HH_MONTH_BORN: { label: 'May' }, HH_YEAR_BORN: [1980, 1978, 2016], HH_AGE: [38, 40, 2], HH_CITIZENSHIP: { label: 'Yes' },
            HH_RESIDENCE_SITUATION: { label: 'Present resident' }, HH_LITERACY: { label: 'Yes' }, HH_EDUCATION: { label: 'Secondary' },
            HH_WORK_STATUS: { label: 'Yes' }, HH_MARITAL_STATUS: { label: 'Married' }, HH_MARITAL_AGE: [33, 35], HH_CHILDREN_EVER_BORN: 1,
            HH_BOYS_EVER_BORN: 0, HH_BOYS_STILL_ALIVE: 0, HH_GIRLS_EVER_BORN: 1, HH_GIRLS_STILL_ALIVE: 1,
            HH_DWELLING_SECTION: { label: 'Continue' }, HH_TENURE: { label: 'Rented' }, HH_ROOF: { label: 'Tile' }, HH_WALL: { label: 'Brick' },
            HH_FLOOR: { label: 'Wood' }, HH_WATER_SOURCE: { label: 'Rain water' }, HH_TOILET: { label: 'Pit latrine' },
            HH_LIGHTING_SOURCE: { label: 'Solar' }, HH_COOKING_SOURCE: { label: 'Gas' }, HH_INTERNET: { label: 'No' },
            HH_CONCLUSION: { label: 'Conclude interview' }
        });

        assert.equal(page, null);
        await session.command('onStop');
        assert.deepEqual(householdsOfAssignment(), { A0001: 'saved half', A0002: 'complete' });
        assert.equal(await runNext(), `${DIRECTORY}/Menu/Menu.pff`);

        const list = await operator.enter({ M_INTERVIEWER_MENU: { label: 'View all 2 households' } }, page => page.fieldName === 'M_VIEW_ALL_HOUSEHOLDS');

        assert.deepEqual(currentField(list).responses.map(({ label }) => label),
                         ['Continue working on household A0001', 'Continue working on household A0002 - ANNA']);
    });

    it('keeps with that household who asked, when the interview began and when it ended, and where it was', async () => {
        const read = file => tablesOf(session.readFile(`${DIRECTORY}/Data/${file}.csdb`));
        const staff = await read('Staff');
        const household = ( await read('Household') ).metadata_record.at(-1);

        const nameOf = code => {
            const { 'level-1-id': id } = staff['level-1'].find(person => person.s_staff_code === code);

            return staff.staff_rec.find(person => person['level-1-id'] === id).s_staff_name;
        };

        assert.deepEqual([nameOf(household.hh_interviewer_code), nameOf(household.hh_supervisor_code)], ['INTVW02', 'SUPER01']);

        // (it was left after the name of the first person and went on later: it began when it was begun the first time)
        assert.deepEqual([household.hh_start_interview_time * 1000, household.hh_end_interview_time * 1000], [INTERVIEW.begins, INTERVIEW.ends]);

        assert.deepEqual([household.hh_gps_latitude, household.hh_gps_longitude, household.hh_gps_accuracy, household.hh_gps_readtime],
                         [38.889248, -77.050636, 12.5, 85945]);

        // (a number that is far out of any range is how CSPro stores that a value is not known)
        for( const name of ['hh_gps_altitude', 'hh_gps_satellites'] )
            assert.ok(household[name] > 1e50, `${name}: ${household[name]}`);
    });

    it('goes on with the log that CSEntry for Windows began: what was in it stays, and the interview comes behind it', async () => {
        const began = await tablesOf(fs.readFileSync(path.join(samplesDirectory, 'DeployPSC', 'Data', 'Household.cslog')));
        const log = await tablesOf(session.readFile(`${DIRECTORY}/Data/Household.cslog`));

        assert.ok(began.event.length > 0, 'there is something in it');

        for( const [table, rows] of Object.entries(began) )
            assert.deepEqual(log[table].slice(0, rows.length), rows, table);

        const newRowsOf = table => log[table].slice(began[table].length);
        const timesOf = moment => newRowsOf('event').filter(({ time }) => time * 1000 === moment).length;

        assert.ok(timesOf(INTERVIEW.begins) > 10 && timesOf(INTERVIEW.ends) > 10, 'both visits are in it');

        // (the place itself is not: an application has to ask for that)
        const { latitude, longitude, accuracy, readtime } = newRowsOf('gps_reading_instance').at(-1);

        assert.deepEqual([latitude, longitude, accuracy, readtime], [null, null, 12.5, 85945]);
    });

    it('opens that household again from the list, with everything that was entered', async () => {
        assert.equal(await operator.enter({ M_VIEW_ALL_HOUSEHOLDS: { label: 'ANNA' } }), null);
        await runNext();

        // (the menu named the household in the file that it wrote, so this is not a new one)
        assert.equal(session.engine.getCurrentPage().mode, 'modify');

        // the people are in two rosters, each on a form of its own
        const [, basics, details, dwelling] = [0, 1, 2, 3].map(form => session.engine.getFieldValues(form));
        const valuesOf = ( fields, names ) => names.map(name => fields.find(field => field.name === name).value.trim()).join(' ');
        const linesOf = ( { rosters: [{ rows }] }, names ) => rows.map(({ fields }) => valuesOf(fields, names));

        assert.deepEqual(linesOf(basics, ['HH_NAME', 'HH_SEX', 'HH_RELATIONSHIP']), ['ANNA 2 01', 'BERT 1 02', 'CARLA 2 03']);
        assert.deepEqual(linesOf(details, ['HH_YEAR_BORN', 'HH_AGE', 'HH_MARITAL_AGE', 'HH_GIRLS_EVER_BORN']), ['1980 038 033 01', '1978 040 035 ', '2016 002  ']);
        assert.equal(valuesOf(dwelling.fields, ['HH_TENURE', 'HH_ROOF', 'HH_WALL', 'HH_FLOOR', 'HH_WATER_SOURCE', 'HH_COOKING_SOURCE']), '2 2 2 3 5 6');
    });
});

describe('Labor Force Survey (menu with reports)', { skip: skip || withoutSamples('DeployLaborForceSurvey'), timeout: 60000 }, () => {
    const DIRECTORY = '/CSPro/csentry/DeployLaborForceSurvey';
    let session, library, ui, operator;

    before(async () => {
        ui = createRecordingUi();
        ({ session, library } = await openSession({ ui, applications: ['DeployLaborForceSurvey'] }));
        operator = createOperator(session, ui);
    });

    afterEach(() => operator.browser.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    it('opens the menu', async () => {
        assert.deepEqual(library.list()[0].entryPoints.map(entryPoint => entryPoint.label), ['Labor Force Survey']);

        assert.equal(await session.command('initApplication', `${DIRECTORY}/Menu/Menu.pff`), true);
        assert.equal(await session.command('start'), true);
        assert.equal(where(session.engine.getCurrentPage()), 'LOGIN[1]');
    });

    it('shows a report as a page that the engine serves', async () => {
        // the report is shown while the engine waits: the test looks at it then
        let report = null;

        ui.answers.view = payload => {
            const file = session.module.getVirtualFile(payload.url);

            report = { payload, contentType: file?.contentType, text: file ? new TextDecoder().decode(file.content) : null };
        };

        const page = await operator.enter({
            LOGIN: 1,
            SUPERVISOR_MENU: { label: 'Reports' },
            SUPERVISOR_REPORTS: [{ label: 'Completion' }]
        }, page => report !== null && page.fieldName === 'SUPERVISOR_REPORTS');

        assert.equal(where(page), 'SUPERVISOR_REPORTS[1]');
        assert.equal(report.payload.path, `${DIRECTORY}/temp/completionreport.txt`);
        assert.match(report.payload.url, /^http:\/\/localhost\/e\/test\/wlfs\/\d+\/CSPro\/csentry\/DeployLaborForceSurvey\/temp\/completionreport\.txt$/);
        assert.match(report.contentType, /^text\/plain/);
        assert.ok(report.text.length > 0);

        // the application wrote the report just now, in its own folder
        assert.equal(session.readTextFile(report.payload.path).trim(), report.text.replace(/^\uFEFF/, '').trim());
    });

    it('stops', async () => {
        await operator.stop();
        assert.equal(await session.command('closeApplication'), true);
        assert.equal(session.module.csproActivationCount(), 0);
    });
});

describe('Labor Force Survey (the questionnaire of a household)', { skip: skip || withoutSamples('DeployLaborForceSurvey'), timeout: 60000 }, () => {
    const DIRECTORY = '/CSPro/csentry/DeployLaborForceSurvey';
    let session, ui, operator;

    before(async () => {
        ui = createRecordingUi();
        ({ session } = await openSession({ ui, applications: ['DeployLaborForceSurvey'] }));
        operator = createOperator(session, ui);

        // (the package names this file, but does not have it, and the menu cannot open the questionnaire without it)
        session.writeFile(`${DIRECTORY}/Questionnaire/PopstanLFS.pff`, [
            '[Run Information]', 'Version=CSPro 8.0', 'AppType=Entry', '', '[Files]', 'Application=.\\PopstanLFS.pen', 'InputData=.\\PopstanLFS.csdb', ''
        ].join('\r\n'));
    });

    afterEach(() => operator.browser.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    const isAt = (name, occurrence) => page => page.fieldName === name && page.occurrence === occurrence;

    // how long each of the two people worked: ANNA on Monday and Tuesday, BERT also on the two days after them
    const HOURS = { 1: [8, 7.5], 2: [1, 2, 3, 4] };

    /** What is in a field for the hours (null: nothing). */
    const toHours = ({ value }) => ( value.trim() === '' ) ? null : Number(value);

    /** The hours of each day, on the form of the person where the case is. */
    const hoursOnForm = () => session.engine.getFieldValues(2).rosters.find(({ name }) => name === 'ACHRSM_ROSTER').rows.map(({ fields }) => toHours(fields[0]));

    /** The days of a person in the tree of the case: the nodes of their fields. */
    function daysInTree(person) {
        const nodes = [];

        const visit = node => {
            if( node.name === 'ACHRSM' && node.index[0] === person )
                nodes.push(node);

            node.children.forEach(visit);
        };

        visit(session.engine.getCaseTree());

        return nodes;
    }

    const hoursInTree = person => daysInTree(person).map(toHours);

    /** What the data file has of each form, in the order of the forms: [number of the person, hours of each day]. */
    async function storedForms() {
        const { DatabaseSync } = await import('node:sqlite');
        const database = new DatabaseSync(':memory:');

        try {
            database.deserialize(session.readFile(`${DIRECTORY}/Questionnaire/PopstanLFS.csdb`));

            return database.prepare('select * from labor_rec order by occ').all()
                .map(form => [form.lbppno, [1, 2, 3, 4, 5, 6, 7].map(day => form[`achrsm(${day})`]).filter(hours => hours !== null)]);
        }

        finally {
            database.close();
        }
    }

    /** Goes to a day of a person, as a click in the tree does. */
    async function goTo(person, day) {
        const [{ fieldSymbol }] = daysInTree(1);

        await session.command('goToField', fieldSymbol, person, day, 0);
        assert.deepEqual([here().name, here().person, here().day], ['ACHRSM', person, day]);
    }

    /** Opens the household again, as it is in the data file, and goes to a day of a person. */
    async function openAgainAt(person, day) {
        await session.command('onStop');
        assert.equal(await session.command('modifyCase', session.engine.getCases(true)[0].position), true);
        await goTo(person, day);
    }

    /** The person and the day of the field where the case is, and what is in it (null: nothing). */
    const here = () => {
        const { name, indexes: [person, day], numericValue = null } = currentField(session.engine.getCurrentPage());

        return { name, person, day, value: numericValue };
    };

    it('begins for the household that was chosen in the menu', async () => {
        assert.equal(await session.command('initApplication', `${DIRECTORY}/Menu/Menu.pff`), true);
        assert.equal(await session.command('start'), true);

        const page = await operator.enter({
            LOGIN: 2,
            INTERVIEWER_MENU: { label: 'Interview' },
            CHOOSE_HOUSEHOLD: { label: 'Homer Simpson' },
            HOUSEHOLD_ACTION: { label: 'Open Questionnaire' }
        });

        assert.equal(page, null);

        const [{ path }] = ui.noticesOfType('execPff');

        await session.command('onStop');
        assert.equal(await session.command('closeApplication'), true);
        assert.equal(await session.command('initApplication', path), true);
        assert.equal(await session.command('start'), true);

        // the menu has said which household it is, so the first question is about its people
        assert.equal(where(session.engine.getCurrentPage()), 'NAME[1]');

        const { fields } = session.engine.getFieldValues(0);

        assert.deepEqual(['PROVINCE', 'DISTRICT', 'GHDWNO', 'GHHHNO'].map(name => Number(fields.find(field => field.name === name).value)), [1, 1, 1, 1]);
    });

    it('has a form for each person, with the days of that person on it', async () => {
        await operator.enter({
            NAME: ['ANNA', 'BERT'], DEMSEX: [2, 1], DEMREL: [1, 2], DEMBTH_DAY: 1, DEMBTH_MONTH: 1, DEMBTH_YEAR: 1980, DEMEDL: 3, DEMMORE: [1, 2]
        }, isAt('LBPPNO', 1));

        /** The form of a person: where they work, on which days (1 is Monday), and the hours of each. */
        const enterWork = (person, name, employer, days, hours) => operator.enter({
            LBPPNO: { label: name }, PXYRSP: 1, PXYCHK: 1, EMPPAY: 1, MULTJB: 1, MJBEST: 1, MJBSIZ: 1, MJBPLC: 1, IMJREF: 1, IMJNAM: employer, IMJMAC: 'Food',
            DMJSYR: 2010, DMJSMO: 1, ACDYSM: days, ACHRSM: hours, ACHRCM: 1, ACEQUM: 1, NUMJBS: 1, WNTMRH: 1, AVLMRH: 1, NMMRHR: 0
        }, isAt('SROTJB', person));

        await enterWork(1, 'ANNA', 'Popstan Mills', '12', [...HOURS[1]]);
        assert.deepEqual(hoursOnForm(), HOURS[1]);

        await operator.enter({ SROTJB: 2 }, isAt('LBPPNO', 2));
        assert.deepEqual(hoursOnForm(), [], 'the form of the next person is empty');

        await enterWork(2, 'BERT', 'Bakery', '1234', [...HOURS[2]]);
        assert.deepEqual(hoursOnForm(), HOURS[2]);
        assert.deepEqual({ 1: hoursInTree(1), 2: hoursInTree(2) }, HOURS);
    });

    it('takes a click on a day for one of the person who is shown; the tree leads to a day of another person', async () => {
        const [, { fieldSymbol, index }] = daysInTree(1);

        await session.command('moveToField', fieldSymbol, 3);
        assert.deepEqual(here(), { name: 'ACHRSM', person: 2, day: 3, value: 3 });

        await session.command('goToField', fieldSymbol, ...index);
        assert.deepEqual(here(), { name: 'ACHRSM', person: 1, day: 2, value: 7.5 });
        assert.deepEqual(hoursOnForm(), HOURS[1]);
    });

    it('says how many days there are for the person who is shown', async () => {
        const days = { };

        // (the page shows this number, and goes by it when it asks before a day is inserted that pushes the last one out)
        for( const person of [1, 2] ) {
            await goTo(person, 1);
            days[person] = session.engine.getCurrentPage().group.dataOccurrences;
        }

        assert.deepEqual(days, { 1: HOURS[1].length, 2: HOURS[2].length });
    });

    it('has the days of all people in the tree, whoever is shown', async () => {
        for( const person of [1, 2] ) {
            await goTo(person, 1);
            assert.deepEqual({ 1: hoursInTree(1), 2: hoursInTree(2) }, HOURS, `the form of person ${person} is shown`);
        }
    });

    it('counts the day where the operator is, also while there is nothing in it', async () => {
        await goTo(2, 4);
        session.engine.setFieldValue(null);

        const seen = { days: session.engine.getCurrentPage().group.dataOccurrences, form: hoursOnForm(), tree: hoursInTree(2) };

        session.engine.setFieldValue(HOURS[2][3]);
        assert.deepEqual(seen, { days: 4, form: [1, 2, 3, null], tree: [1, 2, 3, null] });
    });

    it('is saved at a day of a person, and goes on there, with the note of that day', async () => {
        // (whether the operator wants to go on at the place where the case was saved, and in the end whether it is complete)
        ui.answers.modalDialog = () => YES;

        await goTo(2, 2);
        session.engine.setFieldNote('He was ill in the afternoon');

        assert.equal(await session.command('partialSave'), true);
        await session.command('onStop');

        const [household] = session.engine.getCases(true);

        assert.equal(household.isPartial, true);
        assert.equal(await session.command('modifyCase', household.position), true);
        assert.deepEqual(here(), { name: 'ACHRSM', person: 2, day: 2, value: 2 });
        assert.equal(session.engine.getFieldNote(), 'He was ill in the afternoon');

        // (the same day of the other person has none)
        await goTo(1, 2);
        assert.equal(session.engine.getFieldNote(), '');
    });

    it('is stored with the days of each person', async () => {
        // (the last question about BERT has no answer yet)
        assert.equal(where(await session.command('advanceToEnd')), 'SROTJB[2]');
        assert.equal(await operator.enter({ SROTJB: 2 }), null);
        assert.deepEqual(await storedForms(), [[1, HOURS[1]], [2, HOURS[2]]]);
    });

    it('deletes the day where the operator is, and no other one', async () => {
        await openAgainAt(2, 3);
        assert.equal(await session.command('deleteOcc'), true);
        assert.deepEqual(hoursOnForm(), [1, 2, 4]);
    });

    it('inserts a day before the one where the operator is, or after it', async () => {
        await openAgainAt(2, 3);
        assert.equal(await session.command('insertOcc'), true);
        assert.deepEqual(hoursOnForm(), [1, 2, null, 3, 4]);
        assert.deepEqual(here(), { name: 'ACHRSM', person: 2, day: 3, value: null });

        await openAgainAt(2, 3);
        assert.equal(await session.command('insertOccAfter'), true);
        assert.deepEqual(hoursOnForm(), [1, 2, 3, null, 4]);
        assert.deepEqual(here(), { name: 'ACHRSM', person: 2, day: 4, value: null });
    });

    it('sorts all days of a person, also when one with less days was shown before', async () => {
        await openAgainAt(1, 1);
        await goTo(2, 1);
        assert.equal(await session.command('sortOcc', false), true);
        assert.deepEqual(hoursOnForm(), HOURS[2].toReversed());
    });

    it('keeps the days with their person when the forms are sorted, and when one is inserted or deleted', async () => {
        const employer = session.engine.getFormData().formFiles[0].forms[2].fields.find(({ name }) => name === 'IMJNAM').symbol;

        /** The forms as the operator sees them: [number of the person, hours of each day]. */
        const lookAt = async count => {
            const forms = [];

            for( let form = 1; form <= count; ++form ) {
                await session.command('goToField', employer, form, 0, 0);
                forms.push([Number(session.engine.getFieldValues(2).fields.find(({ name }) => name === 'LBPPNO').value), hoursOnForm()]);
            }

            return forms;
        };

        await session.command('onStop');
        assert.equal(await session.command('modifyCase', session.engine.getCases(true)[0].position), true);

        // the bakery comes before the mills
        await session.command('goToField', employer, 1, 0, 0);
        assert.equal(await session.command('sortOcc', true), true);
        assert.deepEqual(await lookAt(2), [[2, HOURS[2]], [1, HOURS[1]]]);

        // a form is put between the two, and taken away again
        assert.equal(await session.command('insertOcc'), true);
        assert.equal(where(session.engine.getCurrentPage()), 'LBPPNO[2]');
        assert.deepEqual([1, 2, 3].map(hoursInTree), [HOURS[2], [], HOURS[1]]);

        assert.equal(await session.command('deleteOcc'), true);
        assert.deepEqual([1, 2, 3].map(hoursInTree), [HOURS[2], HOURS[1], []]);

        await session.command('goToField', employer, 1, 0, 0);
        assert.equal(await session.command('deleteOcc'), true);
        assert.deepEqual(await lookAt(1), [[1, HOURS[1]]]);

        // (the case is not complete any more: the survey wants the form of the other person)
        assert.equal(await session.command('partialSave'), true);
        assert.deepEqual(await storedForms(), [[1, HOURS[1]]]);
    });
});
