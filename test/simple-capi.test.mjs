// The Simple CAPI sample: one questionnaire with a roster, question text that runs logic, and a
// dialog that the application shows with HTML. Each test goes on with the cases of those before it.

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';

import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, samplesDirectory, select, where, withoutNextCase } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import path from 'node:path';

const PFF = '/CSPro/csentry/SimpleCAPI/Simple CAPI.pff';

describe('Simple CAPI', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 }, () => {
    let session, library, ui, browser;

    // what the pretend user answers in the engine's HTML dialogs, by the name of the dialog
    const dialogAnswers = {
        // a message: the default button. (The engine shows a message again until a button is chosen.)
        errmsg: input => {
            messages.push(input.message);
            return { index: input.buttons[input.defaultButtonIndex ?? 0].index };
        }
    };

    // the messages that the engine showed
    const messages = [];

    before(async () => {
        ui = createRecordingUi();
        ({ session, library } = await openSession({ ui }));

        // the application without its data file, so that every run starts with no cases
        const files = readFolder(path.join(samplesDirectory, 'SimpleCAPI')).filter(file => !/\.csdb$/i.test(file.path));
        await library.installFiles('SimpleCAPI', files.map(withoutNextCase));

        browser = new PretendBrowser(session);

        // (the engine goes on when an answer of the test throws, so the error is kept for afterEach)
        ui.requestFailed = (type, error) => browser.failures.push(error);

        ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
            const answer = dialogAnswers[payload.name];

            if( typeof answer !== 'function' )
                throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);

            return answer(input);
        });
    });

    afterEach(() => browser.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    /** The answer to a dialog with choices: the number of the choice that matches. */
    function choose(payload, pattern) {
        const index = payload.choices.findIndex(choice => pattern.test(choice));

        assert.ok(index >= 0, `${payload.title} has no choice like ${pattern}: ${payload.choices.join(', ')}`);

        return index + 1;
    }

    /** What CSEntry does when the operator stops. */
    async function stop() {
        await session.command('requestStop');

        if( session.engine.getState().started )
            await session.command('onStop');

        assert.equal(session.engine.getState().started, false);
    }

    /** The number by which the engine knows a field (goToField and moveToField take it). */
    function symbolOf(name) {
        const form = session.engine.getFormData().formFiles[0].forms[0];
        const fields = [...form.fields, ...form.rosters.flatMap(roster => roster.columns.flatMap(column => column.fields))];
        const field = fields.find(candidate => candidate.name === name);

        assert.ok(field, `the form has no field ${name}`);

        return field.symbol;
    }

    /** Runs the scripts of the question text of the current block in a pretend page. */
    function openQuestionText() {
        const page = session.engine.getCurrentPage();
        const html = new TextDecoder().decode(session.module.getVirtualFile(page.blockQuestionTextUrl).content);

        // a page without an access token of its own
        const questionText = browser.openPage(page.blockQuestionTextUrl);

        for( const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g) )
            questionText.run(script);

        return questionText;
    }

    /** Answers the fields with the values given by name until the test says to stop or the case ends. */
    async function enter(answers, until) {
        let page = session.engine.getCurrentPage();

        for( let steps = 0; page && !until(page); ++steps ) {
            assert.ok(steps < 60, `the case does not advance; it is on ${where(page)}`);

            const field = currentField(page);
            let answer = answers[`${field.name}[${page.occurrence}]`] ?? answers[field.name];

            assert.notEqual(answer, undefined, `the test has no answer for ${where(page)}`);

            if( answer !== null && typeof answer === 'object' && !Array.isArray(answer.selected) )
                answer = select(field, answer);

            page = await session.command('setFieldValueAndAdvance', answer);
        }

        return page;
    }

    it('is listed as installed, with its entry point', () => {
        const applications = library.list();

        assert.equal(applications.length, 1);
        assert.equal(applications[0].name, 'SimpleCAPI');
        assert.deepEqual(applications[0].entryPoints.map(entryPoint => [entryPoint.path, entryPoint.label]),
                         [[PFF, 'Simple CAPI (Sample Questionnaire)']]);
    });

    it('loads', async () => {
        assert.equal(await session.command('initApplication', PFF), true);

        const info = session.engine.getApplicationInfo();

        assert.equal(info.description, 'Simple CAPI (Sample Questionnaire)');
        assert.equal(info.isSystemControlled, true);
        assert.equal(info.autoAdd, false, 'the start file of the test says so (withoutNextCase)');
        assert.equal(info.fullScreen, 'no');
        assert.deepEqual(session.engine.getSequentialCaseIds(), []);

        const state = session.engine.getState();

        assert.equal(state.applicationLoaded, true);
        assert.equal(state.started, false);
    });

    it('describes its forms', () => {
        const formData = session.engine.getFormData();

        assert.equal(formData.success, true);
        assert.equal(formData.formFiles.length, 1);

        // the application is a .pen file, whose form file does not carry the name of its dictionary:
        // the name is the dictionary's own
        assert.equal(formData.formFiles[0].dictionaryName, 'SIMPLECAPI_DICT');

        const form = formData.formFiles[0].forms[0];

        assert.ok(form.width > 0 && form.height > 0);
        assert.deepEqual(form.fields.map(field => field.name), ['HOUSEHOLD_ID']);
        assert.equal(form.rosters.length, 1);

        const roster = form.rosters[0];

        // the first column is the one with the numbers of the rows
        assert.equal(roster.columns.length, 10);
        assert.deepEqual(roster.columns[0].fields, []);
        assert.deepEqual(roster.columns.slice(1).map(column => column.fields.map(field => field.name).join()),
                         ['FIRST_NAME', 'LAST_NAME', 'SEX', 'AGE', 'RELATIONSHIP', 'LITERATE', 'LANGUAGES_SPOKEN', 'LANGUAGES_SPOKEN_OTHER', 'MAIN_LANGUAGE']);

        // a field knows its place, its size and how it is captured
        const sex = roster.columns.flatMap(column => column.fields).find(field => field.name === 'SEX');

        assert.equal(sex.captureTypeName, 'RadioButton');
        assert.equal(sex.isNumeric, true);
        assert.equal(sex.length, 1);
    });

    it('starts a case on the first field', async () => {
        assert.equal(await session.command('start'), true);

        const page = session.engine.getCurrentPage();

        assert.equal(where(page), 'HOUSEHOLD_ID[1]');
        assert.equal(page.mode, 'add');
        assert.equal(currentField(page).isNumeric, true);

        const state = session.engine.getState();

        assert.equal(state.started, true);
        assert.equal(state.caseOpen, true);
        assert.equal(state.mode, 'add');
    });

    it('moves through the roster as the fields are answered', async () => {
        const page = await enter({
            HOUSEHOLD_ID: 21,
            FIRST_NAME: 'ANA', LAST_NAME: 'DIAZ', SEX: { label: 'Female' }, AGE: 34,
            RELATIONSHIP: { label: 'Head' }, LITERATE: { label: 'No' }
        }, page => page.fieldName === 'FIRST_NAME' && page.occurrence === 2);

        assert.equal(where(page), 'FIRST_NAME[2]');
        assert.equal(page.group.isRoster, true);
        assert.equal(page.group.occurrence, 2);

        // what the forms show: every field of the form with its value and whether it was entered
        const values = session.engine.getFieldValues(-1);
        const row = values.rosters[0].rows[0];
        const byName = Object.fromEntries(row.fields.map(field => [field.name, field]));

        assert.equal(values.fields.find(field => field.name === 'HOUSEHOLD_ID').value.trim(), '0021');
        assert.equal(byName.FIRST_NAME.value.trim(), 'ANA');
        assert.equal(Number(byName.AGE.value), 34);
        assert.equal(byName.AGE.status, 2, 'visited');
        assert.equal(values.currentFieldName, 'FIRST_NAME');
        assert.equal(values.currentOccurrence, 2);
    });

    it('offers only the commands that CSEntry offers in this place', async () => {
        const { commands } = session.engine.getCurrentPage();

        // system controlled, in a roster without free movement
        assert.equal(commands.endGroup, false);
        assert.equal(commands.endGroupOcc, false);
        assert.equal(commands.advanceToEnd, true);
        assert.equal(commands.previousPersistent, false);
        assert.equal(commands.changeOccurrences, true);

        // a command that is not offered does nothing (the engine would otherwise go back a row)
        const page = await session.command('endGroup');

        assert.equal(where(page), 'FIRST_NAME[2]');
    });

    it('serves the question text of the block as a page', () => {
        const page = session.engine.getCurrentPage();

        assert.match(page.blockQuestionTextUrl, /^http:\/\/localhost\/e\/test\/wlfs\/\d+\/.+\.html$/);

        const file = session.module.getVirtualFile(page.blockQuestionTextUrl);

        assert.ok(file, 'the question text is served');
        assert.match(file.contentType, /^text\/html/);

        const html = new TextDecoder().decode(file.content);

        assert.match(html, /endRoster/);
        assert.match(html, /<script[^>]+src="\/action-invoker\.js"/);

        // the same file by the path alone, as a service worker sees it
        const byPath = session.module.getVirtualFile(new URL(page.blockQuestionTextUrl).pathname.replace('/e/test', ''));

        assert.equal(byPath?.content.length, file.content.length);

        // what is not there is not served
        assert.equal(session.module.getVirtualFile('http://localhost/e/test/wlfs/999/nothing.html'), null);
    });

    it('ends the case when the link of the question text runs logic that asks the user and ends the roster', async () => {
        const questionText = openQuestionText();

        assert.equal(questionText.run('typeof endRoster'), 'function');

        // the application's function shows a dialog with choices
        dialogAnswers.choice = input => {
            assert.deepEqual(input.choices.map(choice => choice.caption), ['Edit ANA DIAZ', 'Add Another Member', 'End Interview']);
            return { index: input.choices.find(choice => choice.caption === 'End Interview').index };
        };

        const moved = new Promise(resolve => ui.onPageChanged = resolve);

        questionText.run('endRoster()');

        // the logic asked for the end of the roster, which is the end of this case
        assert.equal(await moved, null);

        questionText.close();
        await session.whenIdle();

        assert.equal(session.module.csproActivationCount(), 0);
        assert.deepEqual(browser.dialogs.map(dialog => dialog.name), ['choice']);
        assert.equal(session.engine.getCurrentPage(), null);

        const state = session.engine.getState();

        assert.equal(state.caseOpen, false);
        assert.equal(state.started, true);

        // what CSEntry does at the end of a case
        await session.command('onStop');

        assert.equal(session.engine.getState().started, false);
    });

    it('lists the case that was entered', () => {
        const cases = session.engine.getSequentialCaseIds();

        assert.equal(cases.length, 1);
        assert.equal(cases[0].key, '0021');
        assert.equal(cases[0].label, 'Household #21 | Head: ANA DIAZ');
        assert.equal(cases[0].isPartial, false);
    });

    it('opens the case to modify it, and saves the change', async () => {
        const [first] = session.engine.getSequentialCaseIds();

        assert.equal(await session.command('modifyCase', first.position), true);

        let page = session.engine.getCurrentPage();

        assert.equal(page.mode, 'modify');
        assert.equal(where(page), 'HOUSEHOLD_ID[1]');
        assert.equal(currentField(page).dataBuffer.trim(), '0021');

        // the case tree shows the case
        const tree = session.engine.getCaseTree();

        assert.ok(tree);
        assert.match(JSON.stringify(tree), /ANA/);

        // go to the age and change it
        page = await session.command('goToField', symbolOf('AGE'), 1, 0, 0);

        assert.equal(where(page), 'AGE[1]');
        assert.equal(Number(currentField(page).dataBuffer), 34);

        page = await session.command('setFieldValueAndAdvance', 35);

        assert.equal(where(page), 'RELATIONSHIP[1]');

        page = await session.command('previousField');

        assert.equal(where(page), 'AGE[1]');
        assert.equal(Number(currentField(page).dataBuffer), 35);

        // a click on a field that was entered goes there
        page = await session.command('moveToField', symbolOf('LAST_NAME'), 1);

        assert.equal(where(page), 'LAST_NAME[1]');

        // "advance to end" stops where a value is missing: in the empty row that follows the last person
        messages.length = 0;

        page = await session.command('advanceToEnd');

        assert.equal(where(page), 'SEX[2]');
        assert.equal(messages.length, 1);
        assert.match(messages[0], /Out of range/);

        // the question text of the names ends the roster, and with it the case
        page = await session.command('moveToField', symbolOf('FIRST_NAME'), 2);

        assert.equal(where(page), 'FIRST_NAME[2]');

        dialogAnswers.choice = input => ({ index: input.choices.find(choice => choice.caption === 'End Interview').index });

        const questionText = openQuestionText();
        const moved = new Promise(resolve => ui.onPageChanged = resolve);

        questionText.run('endRoster()');

        assert.equal(await moved, null);

        questionText.close();
        await session.whenIdle();
        await session.command('onStop');

        const cases = session.engine.getSequentialCaseIds();

        assert.equal(cases.length, 1);

        // the change is in the file
        assert.equal(await session.command('modifyCase', cases[0].position), true);

        page = await session.command('goToField', symbolOf('AGE'), 1, 0, 0);

        assert.equal(Number(currentField(page).dataBuffer), 35);

        // leave without changes: nothing to confirm
        ui.answers.choiceDialog = payload => assert.fail(`nothing was changed, but CSEntry asks: ${payload.title}`);

        await stop();
    });

    it('saves a case partially when the operator stops in the middle', async () => {
        assert.equal(await session.command('start'), true);

        await enter({ HOUSEHOLD_ID: 7, FIRST_NAME: 'LUIS' }, page => page.fieldName === 'LAST_NAME');

        assert.equal(session.engine.getCurrentPage().commands.partialSave, true);

        // CSEntry asks what to do with the case
        ui.answers.choiceDialog = payload => {
            assert.equal(payload.title, 'Stop Adding?');
            assert.deepEqual(payload.choices, ['Partial Save', 'Discard Changes', 'Cancel']);
            return choose(payload, /^Partial Save$/);
        };

        await stop();

        // in the order in which the cases were added, and the other way round
        assert.deepEqual(session.engine.getSequentialCaseIds().map(caseSummary => [caseSummary.key, caseSummary.isPartial]),
                         [['0021', false], ['0007', true]]);
        assert.deepEqual(session.engine.getCases(false).map(caseSummary => caseSummary.key), ['0007', '0021']);
    });

    it('goes on with the case that was saved partially', async () => {
        const partial = session.engine.getSequentialCaseIds().find(caseSummary => caseSummary.isPartial);

        // CSEntry asks whether to go to the place where the operator stopped
        ui.answers.modalDialog = payload => {
            assert.match(payload.message, /partially saved/i);
            return 6;       // Yes
        };

        assert.equal(await session.command('modifyCase', partial.position), true);
        assert.equal(where(session.engine.getCurrentPage()), 'LAST_NAME[1]');

        // stop without saving again
        ui.answers.choiceDialog = payload => choose(payload, /^Discard/);

        await stop();
    });

    it('deletes a case', async () => {
        const partial = session.engine.getSequentialCaseIds().find(caseSummary => caseSummary.key === '0007');

        await session.command('deleteCase', partial.position);

        assert.deepEqual(session.engine.getSequentialCaseIds().map(caseSummary => caseSummary.key), ['0021']);
    });

    it('refuses a second command while one is waiting for the user, and stays usable', async () => {
        assert.equal(await session.command('start'), true);

        // the answer to the household number that exists makes the application show a message
        // (without HTML dialogs, the engine asks for a plain message box)
        const showHtmlDialog = ui.answers.htmlDialog;
        let release;

        const shown = new Promise(resolve => {
            ui.answers.htmlDialog = undefined;
            ui.answers.messageDialog = () => new Promise(answer => { release = () => answer(0); resolve(); });
        });

        const advancing = session.engine.setFieldValueAndAdvance(21);

        await shown;

        // the page calls the engine directly, without the queue of the session, while the dialog is open
        await assert.rejects(session.engine.nextField(), error => session.isBusyError(error));

        // queries are answered at any time
        assert.equal(session.engine.getState().started, true);

        release();

        const page = await advancing;

        assert.equal(where(page), 'HOUSEHOLD_ID[1]', 'a household number that exists is refused');
        assert.equal(session.module.csproActivationCount(), 0);

        ui.answers.htmlDialog = showHtmlDialog;
        ui.answers.choiceDialog = payload => choose(payload, /^Discard/);

        await stop();
    });

    it('closes', async () => {
        assert.equal(await session.command('closeApplication'), true);
        assert.equal(session.engine.getState().applicationLoaded, false);
    });
});
