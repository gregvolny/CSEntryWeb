// What logic asks the operator for, and what it gets from each answer.
//
//   Questions   prompt, show, accept, errmsg, selcase, editnote: with the pages of the engine (its HTML dialogs), and
//               without them, as at a plain http address, where the browser cannot show them; also when nobody answers
//   Windows     view, execsystem, a recording; the password of an encrypted data file
//   Failures    a handler of the page that fails; a page that goes away while its logic waits
//
// The application is Kinds of test/fixtures: the number in its field WHAT chooses what logic does before the operator
// sees the next field, RESULT, which says what came of it. What needs no logic of its own is done with Keep.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findFile } from '../web/engine/file-server.js';
import { memoryDatabase } from '../web/engine/file-store.js';
import { Operator, YES } from './helpers/entry.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { isEngineBuilt } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/** The requests of the engine for its questions when the page cannot show the pages of the engine. */
const PLAIN = ['prompt', 'showDialog', 'choiceDialog', 'messageDialog', 'selectDialog', 'editNote', 'modalDialog'];

/** An answer that is none: the operator closed the window, or the page knows nothing of the question. */
const NOTHING = undefined;

/** The fields before WHAT, with values that they take. */
const BEFORE = {
    KIND_ID: 1, D_NUM: 20200610, D_ALPHA: '10062020', D_SHORT: 100620, D_BLANKS: 10062020, D_MONTH: 62020, S_AGE: 30, S_TEMP: 20.5,
    C_GOODS: 'A', T_AGREE: 1, L_DROP: 1, L_COMBO: 12, T_UPPER: 'ABC', T_MEMO: 'memo'
};

/** An operator at the field WHAT, who has the answers that are given to ask. */
class Asked {
    static async open(t, { pages, memo = BEFORE.T_MEMO, ...options }) {
        const operator = await Operator.open(t, 'Kinds', { htmlDialogs: pages, ...options });
        const asked = new Asked(operator);

        await operator.fill({ ...BEFORE, T_MEMO: memo });

        return asked;
    }

    constructor(operator) {
        this.operator = operator;
        this.browser = new PretendBrowser(operator.session);
        this._shown = [];
        this._answers = [];

        const answer = (kind, payload) => {
            this._shown.push([kind, payload]);
            assert.ok(this._answers.length > 0, `nobody expected this question: ${kind} ${JSON.stringify(payload)}`);

            return this._answers.shift();
        };

        for( const kind of PLAIN )
            operator.ui.answers[kind] = payload => answer(kind, payload);

        // (the page of a dialog has what it shows as its input, and closes itself with a result)
        operator.ui.answers.htmlDialog = payload => this.browser.showDialog(payload, input => answer(this._pageAt(payload), input));
    }

    /** What the operator sees at the address of a dialog: the name of the page, when it is that page of the engine. */
    _pageAt({ name, url }) {
        const { session } = this.operator;
        const file = findFile(session, { url });
        const isThatPage = !!file && new TextDecoder().decode(file.content) === session.readTextFile(`/Assets/html/dialogs/${name}.html`);

        return isThatPage ? name : `not the page of ${name}`;
    }

    /**
     * Lets logic do what belongs to a number.
     * @param {number} what the value of WHAT
     * @param {Array} answers what the operator answers, one after the other
     * @returns {Promise<{ result: string, shown: Array }>} RESULT, and what was shown: [[kind or page, what it says]]
     */
    async ask(what, ...answers) {
        const { operator } = this;

        this._answers = answers;
        this._shown = [];

        if( operator.at !== 'WHAT[1]' )
            assert.equal(await operator.goTo('WHAT'), 'WHAT[1]');

        assert.equal(await operator.fill({ WHAT: what }), 'RESULT[1]');
        this.browser.assertNoFailures();
        assert.deepEqual(this._answers, [], 'nobody asked for these answers');

        return { result: operator.values().RESULT, shown: this._shown };
    }
}


describe('Questions of logic', needsTheEngine, () => {
    // (the number of a message is its place in the source of the application)
    const withoutNumber = ({ title, ...shown }) => ( title === undefined ) ? shown : { title: title.replace(/ \(-\d+\)$/, ''), ...shown };

    /**
     * Asks a question in both ways, once for each answer.
     * @param {object} t the test
     * @param {number} what the value of WHAT
     * @param {object} plain { kind, payload, results }: the request without the pages, and [answer, RESULT] for each answer
     * @param {object} page { name, input, results }: the page of the engine, what it shows, and [result, RESULT] for each result
     */
    async function assertAsked(t, what, plain, page) {
        for( const [pages, kind, expected, results] of [[false, plain.kind, plain.payload, plain.results], [true, page.name, page.input, page.results]] ) {
            const asked = await Asked.open(t, { pages });

            for( const [answer, expectedResult] of results ) {
                const { result, shown } = await asked.ask(what, answer);
                const how = `${pages ? 'with the pages of the engine' : 'without them'}, answer ${JSON.stringify(answer)}`;

                assert.deepEqual(shown.map(([name, content]) => [name, withoutNumber(content)]), [[kind, expected]], how);
                assert.equal(result, expectedResult, how);
            }
        }
    }

    it('a text', async t => {
        const question = { title: 'A text', initialValue: 'first', numeric: false, password: false, multiline: false };

        await assertAsked(t, 1,
            { kind: 'prompt', payload: { ...question, upperCase: false }, results: [['B', '[B]'], ['', '[]'], [null, '[]'], [NOTHING, '[]']] },
            { name: 'text-input', input: { ...question, uppercase: false, allowEmptyText: true },
              results: [[{ textInput: 'B' }, '[B]'], [{ textInput: '' }, '[]'], [NOTHING, '[]']] });
    });

    it('a number', async t => {
        const question = { title: 'A number', initialValue: '12', numeric: true, password: false, multiline: false };

        await assertAsked(t, 2,
            { kind: 'prompt', payload: { ...question, upperCase: false }, results: [['34', '[34]'], [null, '[]']] },
            { name: 'text-input', input: { ...question, uppercase: false, allowEmptyText: true }, results: [[{ textInput: '34' }, '[34]'], [NOTHING, '[]']] });
    });

    it('a text in capitals', async t => {
        const question = { title: 'In capitals', initialValue: '', numeric: false, password: false, multiline: false };

        await assertAsked(t, 3,
            { kind: 'prompt', payload: { ...question, upperCase: true }, results: [['ABC', '[ABC]'], [null, '[]']] },
            { name: 'text-input', input: { ...question, uppercase: true, allowEmptyText: true }, results: [[{ textInput: 'ABC' }, '[ABC]'], [NOTHING, '[]']] });
    });

    it('a password', async t => {
        const question = { title: 'A secret', initialValue: '', numeric: false, password: true, multiline: false };

        await assertAsked(t, 4,
            { kind: 'prompt', payload: { ...question, upperCase: false }, results: [['s3cret', '[s3cret]'], [null, '[]']] },
            { name: 'text-input', input: { ...question, uppercase: false, allowEmptyText: true }, results: [[{ textInput: 's3cret' }, '[s3cret]'], [NOTHING, '[]']] });
    });

    it('a text of several lines', async t => {
        const question = { title: 'Several lines', initialValue: 'one', numeric: false, password: false, multiline: true };

        // (with the number of its characters)
        await assertAsked(t, 5,
            { kind: 'prompt', payload: { ...question, upperCase: false }, results: [['one\ntwo', '[one\ntwo] 7'], [null, '[] 0']] },
            { name: 'text-input', input: { ...question, uppercase: false, allowEmptyText: true },
              results: [[{ textInput: 'one\ntwo' }, '[one\ntwo] 7'], [NOTHING, '[] 0']] });
    });

    it('a list to choose from', async t => {
        const towns = ['Praia', 'Mindelo', 'Assomada'];

        // logic gets the number of the row, and 0 when none was chosen; a page gives the index of the row
        await assertAsked(t, 6,
            { kind: 'showDialog', payload: { heading: 'The towns', rows: towns.map(town => [town]) },
              results: [[1, 'show 1'], [3, 'show 3'], [0, 'show 0'], [NOTHING, 'show 0']] },
            {
                name: 'select',
                input: { title: 'The towns', multiple: false, header: [{ caption: '' }],
                         rows: towns.map((text, index) => ({ index, textColor: '#000000', columns: [{ text }] })) },
                results: [[{ rowIndices: [0] }, 'show 1'], [{ rowIndices: [2] }, 'show 3'], [NOTHING, 'show 0']]
            });
    });

    it('a choice', async t => {
        const choices = ['The first', 'The second', 'The third'];

        await assertAsked(t, 7,
            { kind: 'choiceDialog', payload: { title: 'Which one?', choices }, results: [[1, 'accept 1'], [3, 'accept 3'], [0, 'accept 0'], [NOTHING, 'accept 0']] },
            {
                name: 'choice', input: { title: 'Which one?', choices: choices.map((caption, index) => ({ caption, index: index + 1 })) },
                results: [[{ index: 1 }, 'accept 1'], [{ index: 3 }, 'accept 3'], [NOTHING, 'accept 0']]
            });
    });

    it('a message with buttons', async t => {
        const buttons = ['Yes', 'No', 'Later'];

        // The page answers with the position of the button, the page of the engine with its number; no answer is the first one.
        // (Logic has named no button for the Enter key: the page is not told one.)
        await assertAsked(t, 8,
            { kind: 'messageDialog', payload: { title: 'Message', message: 'Go on?', buttons }, results: [[0, 'errmsg 1'], [2, 'errmsg 3'], [NOTHING, 'errmsg 1']] },
            {
                name: 'errmsg',
                input: { title: 'Message', message: 'Go on?', defaultButtonIndex: 0, buttons: buttons.map((caption, index) => ({ caption, index: index + 1 })) },
                results: [[{ index: 1 }, 'errmsg 1'], [{ index: 3 }, 'errmsg 3']]
            });
    });

    it('a message and a warning with one button', async t => {
        for( const [what, message, result] of [[16, 'A message of one button', 'errmsg'], [17, 'A warning', 'warning']] ) {
            await assertAsked(t, what,
                { kind: 'messageDialog', payload: { title: 'Message', message, buttons: [] }, results: [[0, result], [NOTHING, result]] },
                { name: 'errmsg', input: { title: 'Message', message, defaultButtonIndex: 0, buttons: [{ caption: 'OK', index: 1 }] },
                  results: [[{ index: 1 }, result]] });
        }
    });

    it('a case of another data file', async t => {
        // the answer is the positions of the cases that were chosen; logic gets whether there was one, and has it loaded
        const keys = ['01', '02', '03'];

        await assertAsked(t, 14,
            {
                kind: 'selectDialog', payload: { heading: 'Choose a place', multiple: false, columnTitles: ['Key'], rows: keys.map(key => [key]) },
                results: [[[1], 'selcase 1 Mindelo'], [[2], 'selcase 1 Assomada']]
            },
            {
                name: 'select',
                input: { title: 'Choose a place', multiple: false, header: [{ caption: 'Key' }],
                         rows: keys.map((text, index) => ({ index, textColor: '#000000', columns: [{ text }] })) },
                results: [[{ rowIndices: [1] }, 'selcase 1 Mindelo'], [{ rowIndices: [0] }, 'selcase 1 Praia']]
            });

        // the operator does not want any of them
        for( const pages of [false, true] ) {
            const asked = await Asked.open(t, { pages });

            for( const answer of pages ? [NOTHING] : [[], null, NOTHING] )
                assert.match(( await asked.ask(14, answer) ).result, /^selcase 0 /, JSON.stringify(answer));
        }
    });

    it('the cases that logic marks by itself are not asked for', async t => {
        for( const pages of [false, true] ) {
            const { result, shown } = await ( await Asked.open(t, { pages }) ).ask(19);

            assert.match(result, /^selcase 1 /);
            assert.deepEqual(shown, []);
        }
    });

    it('a note', async t => {
        for( const pages of [false, true] ) {
            const asked = await Asked.open(t, { pages });
            const note = text => pages ? { note: text } : text;

            // (without the pages the request also says whose note it is)
            const question = text => pages ? ['note-edit', { title: 'Field Note: T_MEMO', note: text }] :
                                     ['editNote', { title: 'Field Note: T_MEMO', note: text, caseNote: false }];

            assert.deepEqual(await asked.ask(18, note('two\nlines')), { result: '[two\nlines]', shown: [question('')] });
            assert.deepEqual(await asked.ask(18, NOTHING), { result: '[two\nlines]', shown: [question('two\nlines')] }, 'the note stays as it was');
            assert.deepEqual(await asked.ask(18, note('')), { result: '[]', shown: [question('two\nlines')] });
        }
    });

    it('a message comes again until the operator has answered it', async t => {
        const asked = await Asked.open(t, { pages: true });

        // the window is closed, by the browser for instance; what matters is that logic does not take that for an answer
        const { result, shown } = await asked.ask(8, NOTHING, NOTHING, { index: 2 });

        assert.equal(result, 'errmsg 2');
        assert.deepEqual(shown.map(([name]) => name), ['errmsg', 'errmsg', 'errmsg']);
    });

    it('a page that does not know the pages of the engine is told every message all the same', async t => {
        const asked = await Asked.open(t, { pages: true });

        asked.operator.ui.answers.htmlDialog = () => undefined;

        const { result, shown } = await asked.ask(8, 2);

        assert.deepEqual(shown.map(([kind, content]) => [kind, withoutNumber(content)]),
                         [['messageDialog', { title: 'Message', message: 'Go on?', buttons: ['Yes', 'No', 'Later'] }]]);
        assert.equal(result, 'errmsg 3');

        // (the other questions count as canceled)
        assert.deepEqual(await asked.ask(7), { result: 'accept 0', shown: [] });
        assert.deepEqual(await asked.ask(1), { result: '[]', shown: [] });

        // the page is told, too, which button is for the Enter key: whoever types on has not accepted a value that is out of range
        const operator = await Operator.open(t, 'Numbers', { htmlDialogs: true, answers: { htmlDialog: () => undefined, messageDialog: () => 1 } });

        assert.equal(await operator.fill({ HOUSE: 1, SEX: 7 }), 'SEX[1]');
        assert.deepEqual(operator.asked().filter(({ type }) => type === 'messageDialog').map(({ payload: { message, buttons, defaultButton } }) => [message, buttons[defaultButton]]),
                         [['WARNING: Out of range! Accept this value for SEX?', 'No']]);
    });
});


describe('What logic shows, plays and starts', needsTheEngine, () => {
    const bytes = text => new TextEncoder().encode(text);

    /** What the page gets when it fetches an address that the engine has given it. */
    const fetched = (asked, url) => {
        const file = findFile(asked.operator.session, { url });

        return file && { ...file, content: new TextDecoder().decode(file.content) };
    };

    /** The requests about something else than a question. */
    const requested = asked => asked.operator.asked().filter(({ type }) => type !== 'refreshPage');

    // (the same whether the page can show the pages of the engine or not: these are no dialogs of the engine)
    const inBothWays = async look => {
        for( const pages of [false, true] )
            await look(pages);
    };

    it('a file: the page gets the address at which the engine serves it', async t => {
        await inBothWays(async pages => {
            const files = [{ path: 'page.html', data: bytes('<p>The page</p>') }, { path: 'notes é 1.txt', data: bytes('Some notes') }];
            const asked = await Asked.open(t, { pages, memo: 'notes é 1.txt', extraFiles: files });

            asked.operator.ui.answers.view = () => true;
            asked.operator.asked();

            for( const [what, name, content, result] of [[10, 'page.html', '<p>The page</p>', 'viewed'], [23, 'notes é 1.txt', 'Some notes', 'view 1']] ) {
                assert.equal(( await asked.ask(what) ).result, result);

                const [{ type, payload: { url, ...payload } }, ...others] = requested(asked);

                assert.deepEqual([type, payload, others], ['view', { path: asked.operator.file(name), modal: true }, []]);
                assert.equal(fetched(asked, url)?.content, content, url);
            }
        });
    });

    it('logic waits until the operator has closed what it shows', async t => {
        const asked = await Asked.open(t, { pages: false, extraFiles: [{ path: 'page.html', data: bytes('<p>The page</p>') }] });
        const steps = [];
        let close;

        const shown = new Promise(resolve => asked.operator.ui.answers.view = () => new Promise(answer => {
            close = () => answer(true);
            resolve();
        }));

        const asking = asked.ask(10).then(({ result }) => steps.push(result));

        await shown;

        // (a moment in which logic could go on)
        await new Promise(resolve => setTimeout(resolve, 300));
        steps.push('the operator closes the window');
        close();
        await asking;

        assert.deepEqual(steps, ['the operator closes the window', 'viewed']);
    });

    it('a file that is not there is not shown', async t => {
        for( const memo of ['missing.html', ''] ) {
            const asked = await Asked.open(t, { pages: false, memo });

            asked.operator.asked();
            assert.equal(( await asked.ask(23) ).result, 'view 0', `the name is "${memo}"`);
            assert.deepEqual(requested(asked), []);
        }
    });

    it('an address of the network: the page gets it as it is', async t => {
        const asked = await Asked.open(t, { pages: false, memo: 'https://example.org/a?b=1' });

        asked.operator.asked();
        asked.operator.ui.answers.view = () => true;

        assert.equal(( await asked.ask(23) ).result, 'view 1');
        assert.deepEqual(requested(asked), [{ type: 'view', payload: { url: 'https://example.org/a?b=1', modal: true } }]);
    });

    it('a case, as a questionnaire: a page of the engine, which may ask the engine for the case', async t => {
        await inBothWays(async pages => {
            const asked = await Asked.open(t, { pages });
            let shown = null;

            asked.operator.asked();

            // (the engine serves the page only for as long as it is shown)
            asked.operator.ui.answers.view = async ({ url, accessToken }) => {
                const page = asked.browser.openPage(url, { accessToken });

                page.window.accessToken = accessToken;
                shown = {
                    html: fetched(asked, url)?.content,
                    case: JSON.parse(await page.run('new CSProActionInvoker(accessToken).Data.getCaseAsync().then(JSON.stringify)'))
                };
                page.close();

                return true;
            };

            assert.equal(( await asked.ask(12) ).result, 'view 1');

            const [{ type, payload: { url, accessToken, ...payload } }, ...others] = requested(asked);

            assert.deepEqual([type, payload, others], ['view', { title: 'Questionnaire Viewer', modal: true }, []]);
            assert.match(shown.html, /questionnaire/i);
            assert.equal(shown.case.key?.trim(), '01', JSON.stringify(shown.case));
        });
    });

    it('a recording: the page gets its address and what to tell the operator', async t => {
        await inBothWays(async pages => {
            const asked = await Asked.open(t, { pages, extraFiles: [{ path: 'sound.wav', data: bytes('RIFF, as if') }] });

            asked.operator.asked();
            asked.operator.ui.answers.audioPlay = () => true;

            assert.deepEqual(await asked.ask(21), { result: 'played', shown: [] });

            const [{ type, payload: { url, ...payload } }, ...others] = requested(asked);

            assert.deepEqual([type, payload, others], ['audioPlay', { path: asked.operator.file('sound.wav'), message: 'Listen to the text of the consent' }, []]);
            assert.deepEqual(fetched(asked, url), { content: 'RIFF, as if', contentType: 'audio/wav' });
        });
    });

    it('a recording that the page cannot play: the operator is told, and the case goes on', async t => {
        const asked = await Asked.open(t, { pages: false, extraFiles: [{ path: 'sound.wav', data: bytes('RIFF, as if') }] });

        asked.operator.ui.answers.audioPlay = () => undefined;

        const { result, shown } = await asked.ask(21, 0);

        assert.equal(result, 'played');
        assert.equal(shown[0][1].message, 'Failed to play audio: the browser could not play the recording.');
    });

    it('another program: logic gets whether the page could do something with it', async t => {
        const asked = await Asked.open(t, { pages: false, memo: 'https://example.org/help' });
        const { ui } = asked.operator;

        for( const [what, command] of [[11, 'notepad.exe'], [22, 'browse:https://example.org/help']] ) {
            for( const [answer, result] of [[true, 'execsystem 1'], [false, 'execsystem 0'], [NOTHING, 'execsystem 0']] ) {
                ui.answers['notify:execSystem'] = () => answer;
                ui.notices.length = 0;

                assert.equal(( await asked.ask(what) ).result, result, `${command}, answer ${answer}`);
                assert.deepEqual(ui.noticesOfType('execSystem'), [{ command, wait: false }]);
            }
        }
    });
});


describe('The password of a data file that is encrypted', needsTheEngine, () => {
    const PFF = '[Run Information]\nVersion=CSPro 8.1\nAppType=Entry\n\n[Files]\nApplication=.\\Keep.pen\nInputData=.\\Secret.csdbe\n';
    const PASSWORD = 'a long password';

    // (what the operator reads: for which application, and for which file)
    const NEW = 'Password for: Keep (Secret.csdbe, a file that is new)';
    const THERE = 'Password for: Keep (Secret.csdbe, a file that is there)';

    /** An operator of Keep, whose data file is encrypted, and who answers the questions for its password. */
    async function open(t, passwords) {
        const questions = [];

        const operator = await Operator.open(t, 'Keep', {
            database: memoryDatabase(), pff: 'Secret.pff', extraFiles: [{ path: 'Secret.pff', data: new TextEncoder().encode(PFF) }],
            answers: {
                passwordDialog({ title, description, fileExists }) {
                    const [, file] = /\bthe file (\S+\.csdbe)\b/.exec(description) ?? [];

                    questions.push(`${title} (${file}, a file that ${fileExists ? 'is there' : 'is new'})`);
                    assert.ok(passwords.length > 0, `nobody expected another question: ${questions}`);

                    return passwords.shift();
                },

                modalDialog({ message }) {
                    questions.push(message);
                    return YES;
                },

                messageDialog({ message }) {
                    questions.push(message);
                    return 0;
                }
            }
        });

        return { operator, questions, passwords };
    }

    it('is asked for when the file is made and at each visit, and a wrong one is refused', async t => {
        const visit = await open(t, [PASSWORD]);

        assert.deepEqual(visit.questions.splice(0), [NEW]);

        await visit.operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'what nobody may read' });
        assert.equal(visit.operator.at, null);

        // the file itself says nothing without the password
        const content = new TextDecoder('latin1').decode(visit.operator.session.readFile(visit.operator.file('Secret.csdbe')));

        assert.ok(content.length > 1000);
        assert.doesNotMatch(content, /what nobody may read|SQLite format/);

        visit.passwords.push('a wrong one', PASSWORD);

        const next = await visit.operator.comeBack({ starts: false });

        assert.deepEqual(visit.questions, [THERE, 'The password is invalid', THERE]);
        assert.equal(await next.modify('001'), 'KEEP_ID[1]');
        assert.equal(next.values().KEEP_TEXT, 'what nobody may read');
    });

    it('that the operator does not give: the application does not open, and nothing happens to the file', async t => {
        const visit = await open(t, [PASSWORD]);

        await visit.operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'what nobody may read' });
        visit.questions.length = 0;
        visit.passwords.push(null);

        const next = await visit.operator.comeBack({ opens: false });
        const pff = next.file('Secret.pff');

        assert.equal(await next.session.command('initApplication', pff), false);
        assert.equal(visit.questions.shift(), THERE);
        assert.match(visit.questions.join('\n'), /^Could not open .* No valid password specified for the file Secret\.csdbe/);

        // the operator tries again
        visit.passwords.push(PASSWORD);
        assert.equal(await next.session.command('initApplication', pff), true);
        assert.deepEqual(next.cases().map(({ key }) => key), ['001']);
    });
});


describe('When something goes wrong while logic asks', needsTheEngine, () => {
    it('a page that fails at a question has not answered it: logic goes on, and the case is stored', async t => {
        const asked = await Asked.open(t, { pages: false });
        const { operator } = asked;
        const failed = [];

        const fail = () => {
            throw new TypeError('the page does this wrong');
        };

        operator.ui.requestFailed = (type, error) => failed.push([type, error.message]);
        operator.ui.answers.prompt = fail;
        operator.ui.answers.choiceDialog = async () => fail();
        operator.ui.answers['notify:execSystem'] = fail;

        assert.equal(( await asked.ask(1) ).result, '[]');
        assert.equal(( await asked.ask(7) ).result, 'accept 0');
        assert.equal(( await asked.ask(11) ).result, 'execsystem 0');

        // the page is told, and it is in the log
        assert.deepEqual(failed, ['prompt', 'choiceDialog', 'execSystem'].map(type => [type, 'the page does this wrong']));
        assert.deepEqual(operator.ui.messages.filter(({ level }) => level === 'error').map(({ text }) => text.split('\n')[0]),
            ['prompt', 'choiceDialog', 'execSystem'].map(type => `The page failed at "${type}": TypeError: the page does this wrong`));

        // a page that cannot even take this
        operator.ui.requestFailed = fail;
        assert.equal(( await asked.ask(1) ).result, '[]');
        assert.equal(operator.ui.messages.findLast(({ level }) => level === 'error').text, 'ui.requestFailed failed: the page does this wrong');

        // the engine is as it was: the case ends, and there is a next one
        assert.equal(await operator.fill({ RESULT: 'the end' }), null);
        assert.deepEqual(operator.cases().map(({ key }) => key), ['01']);
        assert.equal(await operator.nextCase(), 'KIND_ID[1]');
        assert.equal(await operator.fill({ KIND_ID: 2 }), 'D_NUM[1]');
    });

    it('an error of the engine in the middle of a movement: the page gets another engine, where cases can be entered', async t => {
        const asked = await Asked.open(t, { pages: false, database: memoryDatabase() });
        const { operator } = asked;

        await operator.fill({ WHAT: 11, RESULT: 'the end' });
        await operator.nextCase();
        await operator.fill({ ...BEFORE, KIND_ID: 2 });

        // (whatever it is that goes wrong; here it is the engine's way to the page, when logic asks something)
        operator.session.module.csproHost.request = () => {
            throw new Error('the way to the page is cut off');
        };

        await assert.rejects(operator.fill({ WHAT: 1 }), { message: 'the way to the page is cut off', unexpected: true });

        assert.equal(operator.session.failure?.message, 'the way to the page is cut off');
        assert.equal(operator.ui.failures.splice(0).length, 1, 'the page is told once');
        await assert.rejects(operator.session.command('nextField'), { message: 'the way to the page is cut off' });

        const next = await operator.comeBack();

        assert.deepEqual(next.cases().map(({ key }) => key), ['01']);
        assert.equal(await next.fill({ KIND_ID: 2 }), 'D_NUM[1]');
    });

    it('a page that goes away while its logic waits for the operator: the case that is open goes on, and is stored', async t => {
        const operator = await Operator.open(t, 'Keep', { answers: { modalDialog: () => YES } });
        const page = new PretendBrowser(operator.session).openPage('http://localhost/e/test/page.html');

        // (a question text, for example, whose script runs a function of logic)
        page.window.logic = 'RunJs("CS.UI.alert({ text: `Go on?` }); 6 * 7");';

        const question = new Promise(resolve => operator.ui.answers.messageDialog = ({ message }) => new Promise(answer => resolve({ message, answer })));

        page.run('new CSProActionInvoker().Logic.evalAsync({ logic });');

        const { message, answer } = await question;

        assert.equal(message, 'Go on?');
        page.close();
        answer(0);
        await operator.session.whenIdle();

        assert.equal(await operator.fill({ KEEP_ID: 1, KEEP_TEXT: 'entered after it' }), null);
        assert.deepEqual(( await operator.stored() ).keep_rec.map(({ keep_text: text }) => text), ['entered after it']);
        assert.equal(await operator.nextCase(), 'KEEP_ID[1]');
    });
});
