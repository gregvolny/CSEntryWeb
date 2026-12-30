// The cases of a data file, at the engine itself: stopping one, putting one in front of another, showing one as a
// questionnaire, deleting one; the notes of a case and its tree; and what the engine answers when no case or no
// application is there to be asked about.
//
// The applications are Props and Keep of test/fixtures (the README there says what they have). How the values get into
// a case is for entry.test.mjs, a case with several nodes for levels.test.mjs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nodesOf, Operator, YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };


describe('The cases of the data file', needsTheEngine, () => {
    /** Enters a case of Props from its first field to its end. */
    const enterCase = async (operator, house, head) => {
        await operator.fill(( operator.at === 'PROV[1]' ) ? { PROV: 3, HOUSE: house } : { HOUSE: house });
        assert.equal(await operator.fill({ HEAD: head, AGE: 34, P_LINE: 1, P_NAME: '', PL_NAME: '' }), null);
        await operator.session.command('onStop');
    };

    it('the operator who stops says what becomes of the case', async t => {
        // the answer is the number of the choice; nothing means that the window was closed
        const stop = async (values, choice) => {
            const operator = await Operator.open(t, 'Props', { answers: { choiceDialog: () => choice } });

            await operator.fill(values);
            const page = await operator.session.command('requestStop');

            assert.equal(page?.fieldName ?? null, operator.at && operator.field.name, 'the page is the one that is open');

            return [operator.at, ...operator.asked().flatMap(({ payload }) => [payload.title, ...payload.choices]),
                    ...operator.cases().map(({ key, isPartial }) => `${key} ${isPartial ? 'partial' : 'complete'}`)];
        };

        const DATA = { PROV: 3, HOUSE: 1, HEAD: 'ANA' };
        const QUESTION = ['Stop Adding?', 'Partial Save', 'Discard Changes', 'Cancel'];

        assert.deepEqual(await stop(DATA, 1), [null, ...QUESTION, '03001 partial']);
        assert.deepEqual(await stop(DATA, 2), [null, ...QUESTION]);
        assert.deepEqual(await stop(DATA, 3), ['AGE[1]', ...QUESTION]);
        assert.deepEqual(await stop(DATA, undefined), ['AGE[1]', ...QUESTION]);

        // a case without its ids cannot be saved
        assert.deepEqual(await stop({ PROV: 3 }, 1), [null, 'Stop Adding?', 'Discard Changes', 'Cancel']);
    });

    it('the operator who stops to modify a case is asked only when something has been changed', async t => {
        const operator = await Operator.open(t, 'Props');

        await enterCase(operator, 1, 'ANA');
        await operator.modify('03001');
        assert.equal(await operator.run('requestStop'), null);
        assert.deepEqual(operator.asked(), []);

        await operator.modify('03001');
        await operator.goTo('HEAD');
        await operator.fill({ HEAD: 'BIA' });

        operator.ui.answers.choiceDialog = ({ choices }) => choices.indexOf('Advance to End') + 1;
        assert.equal(await operator.run('requestStop'), null);
        assert.deepEqual(operator.asked().map(({ payload }) => payload),
                         [{ title: 'Stop Modifying?', choices: ['Partial Save', 'Advance to End', 'Discard Changes', 'Cancel'] }]);

        // the case has gone on to its end, and is as complete as it was
        assert.deepEqual(( await operator.stored() ).head_rec.map(({ head }) => head), ['BIA']);
        assert.deepEqual(operator.cases().map(({ key, isPartial }) => [key, isPartial]), [['03001', false]]);
    });

    it('another one can be begun after one that a command has brought to its end', async t => {
        // (the first choice after "Partial Save" when somebody stops to modify a case: that it is brought to its end)
        const operator = await Operator.open(t, 'Props', { answers: { choiceDialog: ({ choices }) => choices.indexOf('Advance to End') + 1 } });
        const next = async () => {
            assert.equal(operator.engine.getState().started, false, 'the engine is still busy with the case before');
            assert.equal(await operator.session.command('start'), true);
            assert.match(operator.at, /^(PROV|HOUSE)\[1\]$/);
            await operator.session.command('onStop');
        };

        await enterCase(operator, 1, 'ANA');
        await next();

        // "Advance to End", in a case that is stored already (the page tells the engine that this was all, as after the last field)
        await operator.modify('03001');
        assert.equal(await operator.run('advanceToEnd'), null);
        await operator.session.command('onStop');
        await next();

        // the same when the operator stops in a case that was changed, and says so (the engine is done with it by itself)
        await operator.modify('03001');
        await operator.goTo('HEAD');
        await operator.fill({ HEAD: 'BIA' });
        assert.equal(await operator.run('requestStop'), null);
        assert.equal(operator.asked().length, 1);
        await next();

        assert.deepEqual(( await operator.stored() ).cases.length, 1);
    });

    it('a case is put in front of another one', async t => {
        const operator = await Operator.open(t, 'Props');

        await enterCase(operator, 5, 'ANA');
        await operator.session.command('start');
        await enterCase(operator, 2, 'BIA');

        const second = operator.cases()[1];

        assert.equal(await operator.session.command('insertCase', second.position), true);
        await enterCase(operator, 9, 'CID');

        assert.deepEqual(operator.cases().map(({ key }) => key), ['03005', '03009', '03002'], 'the order of the data file');
        assert.deepEqual(operator.engine.getSequentialCaseIds(), operator.cases());

        // each case says what it is
        const { position, ...first } = operator.cases()[0];

        assert.equal(typeof position, 'number');
        assert.deepEqual(first, { key: '03005', ids: '03005', label: '03005', note: '', isPartial: false, levelIndex: 0, levelLabel: 'Props' });

        // the operator opens the one that was put in between
        await operator.modify('03009');
        assert.equal(operator.values().HEAD, 'CID');
    });

    it('a case is shown as a questionnaire, the stored one and the one that is being entered', async t => {
        const operator = await Operator.open(t, 'Props');
        const browser = new PretendBrowser(operator.session);
        let shown = null;

        // what the script of the page does: it asks for its input, and gets the case with it
        operator.ui.answers.view = ({ url, accessToken, title, modal }) => {
            const page = browser.openPage(url, { accessToken });

            page.window.__accessToken = accessToken;
            page.run('var CS = new CSProActionInvoker(__accessToken); var input = CS.UI.getInputData();');

            const address = page.run(`CS.Localhost.mapActionResult({ action: 'Application.getQuestionnaireContent',
                arguments: { name: input.name, key: input.key, uuid: input.uuid } })`);
            const [head] = JSON.parse(operator.session.module.getVirtualFileContent(address)).case.PROPS_LEVEL.HEAD_REC;

            shown = { title, modal, head: head.HEAD.code, age: head.AGE.code };
            page.close();

            return true;
        };

        await enterCase(operator, 1, 'ANA');
        assert.equal(await operator.session.command('viewCase', operator.cases()[0].position), true);
        assert.deepEqual(shown, { title: 'Questionnaire Viewer', modal: true, head: 'ANA', age: 34 });

        await operator.modify('03001');
        await operator.goTo('HEAD');
        await operator.fill({ HEAD: 'BIA' });
        await operator.session.command('viewCurrentCase');
        assert.equal(shown.head, 'BIA', 'what has been entered since the case was stored');
        assert.equal(operator.at, 'AGE[1]', 'the case goes on after that');
    });

    it('the operator is told that a case is not there', async t => {
        const operator = await Operator.open(t, 'Props', { starts: false });

        for( const command of ['modifyCase', 'deleteCase', 'viewCase'] ) {
            assert.equal(await operator.session.command(command, 77), false, command);
            assert.deepEqual(operator.asked().map(({ type, payload }) => [type, payload.message]), [['modalDialog', 'The case could not be found.']], command);
        }

        assert.equal(await operator.session.command('start'), true, 'the operator goes on with a new case');
    });

    it('a case is deleted', async t => {
        const operator = await Operator.open(t, 'Props');

        await enterCase(operator, 1, 'ANA');
        await operator.session.command('start');
        await enterCase(operator, 2, 'BIA');

        assert.equal(await operator.session.command('deleteCase', operator.cases()[0].position), true);
        assert.deepEqual(operator.cases().map(({ key }) => key), ['03002']);
        assert.deepEqual(( await operator.stored() ).cases.map(({ key, deleted }) => [key, deleted]), [['03001', 1], ['03002', 0]],
                         'the data file keeps it, marked as deleted');
    });

    it('the data file keeps when a case was written and on which device, each time, and when its note was', async t => {
        const momentOf = time => Date.parse(`2026-03-02T${time}:00Z`);
        const timeOf = seconds => new Date(seconds * 1000).toISOString().slice(11, 16);

        // (the engine asks the clock of the browser)
        t.mock.timers.enable({ apis: ['Date'], now: momentOf('08:00') });

        const clock = time => t.mock.timers.setTime(momentOf(time));
        const operator = await Operator.open(t, 'Keep', { answers: { modalDialog: () => YES } });

        clock('08:05');
        operator.engine.setFieldNote('The number is on the door');
        clock('08:10');
        await operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'a text' });
        await operator.session.command('onStop');

        await operator.modify('001');
        clock('17:30');
        await operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'another text' });

        const { file_revisions: changes, vector_clock: [{ device, revision }], notes } = await operator.stored();

        assert.deepEqual(changes.map(({ device_id: on, timestamp }) => [on, timeOf(timestamp)]), [['test-device', '08:10'], ['test-device', '17:30']]);

        // (a synchronization goes by these two: the device that changed the case, and how often it has done so)
        assert.deepEqual([device, revision], ['test-device', 2]);
        assert.deepEqual(notes.map(({ field_name: field, modified_time: time }) => [field, timeOf(time)]), [['KEEP_ID', '08:05']]);
    });
});


describe('Notes', needsTheEngine, () => {
    it('a field and the case have notes, which are stored with the case', async t => {
        const operator = await Operator.open(t, 'Props');
        const { engine } = operator;

        await operator.fill({ PROV: 3, HOUSE: 1 });
        assert.equal(engine.getFieldNote(), '');

        // the page can write a note itself, or let the engine ask for it
        engine.setFieldNote('The head is away');
        assert.equal(engine.getFieldNote(), 'The head is away');
        assert.equal(operator.field.note, 'The head is away');

        await operator.fill({ HEAD: 'ANA' });
        operator.ui.answers.editNote = () => 'about\n34';
        assert.equal(await operator.run('editFieldNote'), 'AGE[1]');
        assert.equal(operator.field.note, 'about\n34');

        // the window is closed: the note stays as it was
        operator.ui.answers.editNote = () => null;
        await operator.run('editFieldNote');
        assert.equal(operator.field.note, 'about\n34');

        operator.ui.answers.editNote = () => 'A new house';
        await operator.run('editCaseNote');

        assert.deepEqual(operator.asked().map(({ type, payload }) => [type, payload.title, payload.note, payload.caseNote]), [
            ['editNote', 'Field Note: Age', '', false],
            ['editNote', 'Field Note: Age', 'about\n34', false],
            ['editNote', 'Case Note', '', true]
        ]);

        await operator.fill({ AGE: 34, P_LINE: 1, P_NAME: '', PL_NAME: '' });

        assert.equal(operator.cases()[0].note, 'A new house', 'the list of the cases shows the note of the case');
        assert.deepEqual(( await operator.stored() ).notes.map(({ field_name, content }) => [field_name, content]).sort(),
                         [['AGE', 'about\n34'], ['HEAD', 'The head is away'], ['PROPS_DICT', 'A new house']]);

        await operator.modify('03001');
        await operator.goTo('HEAD');
        assert.equal(operator.field.note, 'The head is away');
    });

    it('the operator looks through the notes, goes to the field of one, and deletes another', async t => {
        const operator = await Operator.open(t, 'Props', { htmlDialogs: true });
        const browser = new PretendBrowser(operator.session);
        let answer = null;

        operator.ui.answers.htmlDialog = payload => browser.showDialog(payload, () => answer);

        await operator.fill({ PROV: 3, HOUSE: 1 });
        operator.engine.setFieldNote('The head is away');
        await operator.fill({ HEAD: 'ANA' });
        operator.engine.setFieldNote('about 34');
        await operator.fill({ AGE: 34 });

        const review = async result => {
            answer = result;
            await operator.run('reviewNotes');
            browser.assertNoFailures();

            const { name, input } = browser.dialogs.pop();

            assert.equal(name, 'note-review');

            return input.noteGroups.flatMap(({ notes }) => notes.map(({ index, label, content, canGoto }) => [index, label, content, canGoto]));
        };

        // the page gives the number of the note
        assert.deepEqual(await review({ gotoNote: 1 }), [[1, 'Head', 'The head is away', true], [2, 'Age', 'about 34', true]]);
        assert.equal(operator.at, 'HEAD[1]');

        await review({ deleted: [1] });
        assert.deepEqual(await review(undefined), [[1, 'Age', 'about 34', true]]);
        assert.equal(operator.at, 'HEAD[1]', 'the operator closed the window');
        assert.equal(operator.field.note, '');
    });
});


describe('The tree of a case', needsTheEngine, () => {
    const TWO_PERSONS = {
        PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, 'P_LINE[1]': 1, 'P_NAME[1]': 'ANA', 'P_AGE[1]': 34, 'P_LINE[2]': 2, 'P_NAME[2]': 'BIA', 'P_AGE[2]': 30,
        'P_LINE[3]': 3, 'P_NAME[3]': '', PL_NAME: 'NORTH'
    };

    it('says what is in the fields, and which of them have been entered', async t => {
        const operator = await Operator.open(t, 'Props');

        await operator.fill(TWO_PERSONS);
        await operator.run('previousField');

        const tree = operator.engine.getCaseTree();
        const nodes = nodesOf(tree);
        const say = name => `${nodes[name].typeName} "${nodes[name].label}" "${nodes[name].value}" ${nodes[name].colorName}`;

        assert.equal(say('PROPS_LEVEL'), 'level "Props" "" parent');
        assert.equal(say('HEAD'), 'field "Head" "ANA" visited');
        assert.equal(say('TWICE'), 'field "Twice" "68" protected');
        assert.equal(say('PERSON_REC_ROSTER'), 'groupWithOccurrences "Persons" "" parent');
        assert.equal(say('PERSON_REC_ROSTER[2]'), 'groupOccurrence "Persons (2)" "" parent');
        assert.equal(say('P_NAME[2]'), 'field "" "BIA" visited');
        assert.equal(say('PL_NAME[1]'), 'field "Name of the plot" "NORTH" current');
        assert.equal(say('PL_AREA[1]'), 'field "Area" "" neverVisited');

        // a mirror is no field of its own, so the tree does not have it
        assert.equal('HEAD001' in nodes, false);
    });

    it('a field of the tree is one to go to, also in another occurrence', async t => {
        const operator = await Operator.open(t, 'Props');

        await operator.fill(TWO_PERSONS);

        for( const name of ['P_NAME[2]', 'P_AGE[1]', 'PL_NAME[1]', 'HEAD'] ) {
            const { fieldSymbol, index } = nodesOf(operator.engine.getCaseTree())[name];

            assert.equal(await operator.run('goToField', fieldSymbol, ...index), name.includes('[') ? name : `${name}[1]`);
        }
    });
});


describe('What the engine answers when there is nothing to answer about', needsTheEngine, () => {
    const refusals = {
        'No application is open.': {
            queries: [['getApplicationInfo'], ['getFormData'], ['getCurrentPage'], ['getFieldValues', -1], ['getCases', true], ['getSequentialCaseIds'],
                      ['getCaseTree'], ['getQuestionText'], ['getUserbar'], ['getStopCode'], ['isSystemControlled'],
                      ['queryPffStartMode'], ['getFieldNote'], ['setFieldValue', 1], ['setPageFieldValue', 0, 1],
                      ['setFieldNote', 'x'], ['setOperatorId', 'x']],
            commands: [['start'], ['startAtLevel', 0], ['modifyCase', 1], ['insertCase', 1], ['insertCaseAtLevel', 1, 0], ['deleteCase', 1], ['viewCase', 1],
                       ['viewCurrentCase'], ['onStop'], ['requestStop'], ['partialSave'], ['syncApp'], ['nextField'], ['setFieldValueAndAdvance', 1]]
        },
        'No case is open.': {
            queries: [['getFieldNote'], ['setFieldValue', 1], ['setPageFieldValue', 0, 1], ['setFieldNote', 'x']],
            commands: [['viewCurrentCase'], ['partialSave'], ['setFieldValueAndAdvance', 1], ['nextField'], ['previousField'], ['previousPersistentField'],
                       ['goToField', 1, 0, 0, 0], ['moveToField', 1, 0], ['moveToBlock', 1], ['endGroup'], ['endGroupOcc'], ['endLevel'], ['endLevelOcc'],
                       ['advanceToEnd'], ['insertOcc'], ['insertOccAfter'], ['deleteOcc'], ['sortOcc', true], ['processPossibleRequests'], ['changeLanguage'],
                       ['showRefusedValues'], ['editFieldNote'], ['editCaseNote'], ['reviewNotes'], ['runUserbarFunction', 0]]
        }
    };

    async function assertRefused(operator, message) {
        const { queries, commands } = refusals[message];
        const isRefusal = error => error.name === 'CSProEngineError' && error.message === message && !error.unexpected;

        for( const [name, ...parameters] of queries )
            assert.throws(() => operator.engine[name](...parameters), isRefusal, name);

        for( const [name, ...parameters] of commands )
            await assert.rejects(operator.session.command(name, ...parameters), isRefusal, name);

        assert.equal(operator.session.failure, null, 'a refusal is no failure of the engine');
    }

    it('without an application, and without a case', async t => {
        const operator = await Operator.open(t, 'Props', { starts: false });

        await assertRefused(operator, 'No case is open.');

        // these have an answer without a case too
        const { engine } = operator;

        assert.deepEqual([engine.getCurrentPage(), engine.getFieldValues(0), engine.getCaseTree(), engine.getQuestionText()], [null, null, null, null]);
        assert.equal(await operator.session.command('requestStop'), null);
        assert.deepEqual(engine.getState(), { applicationLoaded: true, started: false, caseOpen: false, stopCode: 0, isSystemControlled: true });

        await operator.session.command('closeApplication');
        await assertRefused(operator, 'No application is open.');
        assert.deepEqual(engine.getState(), { applicationLoaded: false });
        assert.equal(engine.isApplicationLoaded(), false);

        // and all is well when there is one again
        assert.equal(await operator.session.command('initApplication', operator.file('Props.pff')), true);
        assert.equal(engine.isApplicationLoaded(), true);
        assert.equal(await operator.session.command('start'), true);
        assert.equal(await operator.fill({ PROV: 3 }), 'HOUSE[1]');
    });

    it('an application that is not there is not opened, and the one before stays closed', async t => {
        const operator = await Operator.open(t, 'Props', { starts: false });

        await assert.rejects(operator.session.command('initApplication', '/CSPro/csentry/Nowhere/Nowhere.pff'),
                             { message: `The file '/CSPro/csentry/Nowhere/Nowhere.pff' does not exist.`, unexpected: false });
        assert.equal(operator.engine.isApplicationLoaded(), false);
    });

    it('a form, a field and a level that the application does not have', async t => {
        const operator = await Operator.open(t, 'Props');
        const { engine, session } = operator;

        assert.equal(engine.getFieldValues(7), null);
        assert.throws(() => engine.setPageFieldValue(1, 5), { message: 'The page does not have a field 1.', unexpected: false });
        assert.equal(engine.setPageFieldValue(0, 5), true);
        assert.equal(operator.field.dataBuffer, '05');

        // a case is open: another one does not start beside it, and the open one stays
        assert.equal(await session.command('start'), false);
        assert.equal(operator.at, 'PROV[1]');

        await session.command('onStop');
        assert.equal(await session.command('startAtLevel', 1), false);
        assert.equal(await session.command('insertCaseAtLevel', 1, 1), false);
        assert.equal(engine.getState().caseOpen, false);
    });
});
