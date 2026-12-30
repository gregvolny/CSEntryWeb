// An operator who enters cases in an application of test/fixtures, at the engine itself, without a page: what
// the tests of entering have in common (entry.test.mjs, levels.test.mjs, dialogs.test.mjs and others).
//
// The commands of the engine say nothing about the field that a value was meant for, so the operator looks
// where the case is before each value. A test that goes wrong then says at which field, and not only at the end.

import assert from 'node:assert/strict';
import path from 'node:path';

import { AppLibrary } from '../../web/engine/app-library.js';
import { createEngineSession } from '../../web/engine/cspro-engine.js';
import { createRecordingUi, currentField, readFolder, repositoryDirectory, where, withoutNextCase } from './session.mjs';

/** The buttons of a question with "Yes" and "No", as the answer of a modalDialog names them. */
export const YES = 6;
export const NO = 7;

/** How often the operator is asked the same within one command before the test gives up: see answerUntilEndless. */
const ENDLESS = 25;

/** The commands after which the case can be at another field, and which say where it is. (The others say whether something was done.) */
const MOVEMENTS = new Set([
    'setFieldValueAndAdvance', 'nextField', 'previousField', 'previousPersistentField', 'goToField', 'moveToField', 'moveToBlock',
    'endGroup', 'endGroupOcc', 'endLevel', 'endLevelOcc', 'advanceToEnd', 'requestStop', 'changeLanguage', 'runUserbarFunction',
    'editFieldNote', 'editCaseNote', 'reviewNotes'
]);

/** The commands that the page offers only where the engine says that they are possible, with the names that they have there (page.commands). */
const OFFERED = {
    endGroup: 'endGroup', endGroupOcc: 'endGroupOcc', endLevel: 'endLevel', endLevelOcc: 'endLevelOcc', advanceToEnd: 'advanceToEnd',
    previousPersistentField: 'previousPersistent', partialSave: 'partialSave',
    insertOcc: 'changeOccurrences', insertOccAfter: 'changeOccurrences', deleteOcc: 'changeOccurrences', sortOcc: 'changeOccurrences'
};

/** The place of a key of Operator.fill: 'AGE' is 'AGE[1]'. */
const place = key => key.includes('[') ? key : `${key}[1]`;

/** The nodes of the case tree, by "NAME[occurrence]" (NAME for what does not repeat). */
export function nodesOf(tree) {
    const nodes = { };

    const visit = node => {
        // (the occurrence of the record, of the item and of the subitem: it is the one of the innermost)
        const occurrence = node.index.findLast(number => number > 0);

        nodes[occurrence ? `${node.name}[${occurrence}]` : node.name] = node;
        node.children?.forEach(visit);
    };

    visit(tree);

    return nodes;
}

/**
 * The tables of a file that the engine keeps with SQLite (the cases of an application, its log), each with its rows. The texts are
 * without the blanks that fill their fields up.
 * @param {Uint8Array} bytes the file
 * @returns {Promise<Object<string, object[]>>}
 */
export async function tablesOf(bytes) {
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(':memory:');

    try {
        database.deserialize(bytes);

        const tidy = row => Object.fromEntries(Object.entries(row).map(([column, value]) => [column, ( typeof value === 'string' ) ? value.trimEnd() : value]));

        return Object.fromEntries(database.prepare(`select name from sqlite_master where type = 'table'`).all()
            .map(({ name }) => [name, database.prepare(`select * from "${name}"`).all().map(tidy)]));
    }

    finally {
        database.close();
    }
}

/**
 * A question that comes again after every answer would keep a test, and all that come after it, for ever. After so many times
 * nobody answers it any more, and the command during which it was asked fails.
 * @param {object} ui see createRecordingUi
 * @returns {function(object): void} gets the session, whose commands are to end
 */
function answerUntilEndless(ui) {
    const { request } = ui;
    const asked = new Map;
    let giveUp;

    const endless = new Promise((resolve, reject) => giveUp = reject);

    endless.catch(() => { });

    ui.request = (type, payload) => {
        const text = payload?.message ?? payload?.title ?? payload?.heading ?? payload?.name;
        const question = `${type}: ${text}`;

        asked.set(question, ( asked.get(question) ?? 0 ) + 1);

        if( text === undefined || asked.get(question) <= ENDLESS )
            return request(type, payload);

        giveUp(new Error(`the operator is asked the same again and again: ${question}`));

        return new Promise(() => { });
    };

    return session => {
        const command = session.command.bind(session);

        session.command = (...parameters) => {
            asked.clear();

            return Promise.race([command(...parameters), endless]);
        };
    };
}

export class Operator {
    constructor(t, name, session, library, ui, options) {
        this.t = t;
        this.name = name;
        this.session = session;
        this.library = library;
        this.ui = ui;
        this._options = options;
    }

    /**
     * Installs an application of test/fixtures as a device gets it (the .pen and the .pff), opens it, and
     * starts a case.
     * @param {object} t the test (what node:test gives it): the engine is closed when it has ended
     * @param {string} name the folder of the application
     * @param {object} [options]
     * @param {object} [options.answers] what the operator answers, by the type of the request: see createRecordingUi
     * @param {boolean} [options.htmlDialogs] whether the page can show the pages of the engine. Without them the
     *        engine asks for everything with one plain request, which is what most tests want to look at.
     * @param {object[]} [options.extraFiles] files that are installed with the application: { path, data }; one with the
     *        name of a file of the application takes its place
     * @param {object} [options.database] where the files are kept between visits (memoryDatabase())
     * @param {string} [options.pff] the start file, when it is another one than that of the application
     * @param {boolean} [options.opens] false: the application is only installed
     * @param {boolean} [options.starts] false: no case is started
     * @param {boolean} [options.goesOn] whether the engine begins the next new case by itself when one is complete, as it does
     *        for an operator. Without this the start files say AutoAdd=No (withoutNextCase).
     * @param {string} [options.localeLanguage] the language that the page gives the engine; '' when it gives none, so that
     *        the one of the browser counts (navigator.language)
     */
    static async open(t, name, options = { }) {
        const { answers = { }, htmlDialogs = false, extraFiles = [], database, opens = true, starts = opens, goesOn = false, localeLanguage = 'en' } = options;
        const ui = createRecordingUi({ ...answers });

        ui.failures = [];
        ui.engineFailed = error => ui.failures.push(error);

        // (an answer that throws does so because the test did not expect the question. The engine goes on then, as if the
        // page could not answer, so the error is kept for the operator: see run and close.)
        ui.requestFailed = (type, error) => ui.failures.push(error);

        const endCommandsOf = answerUntilEndless(ui);

        const session = await createEngineSession({
            ui, htmlDialogs, database, persistent: !!database,
            baseUrl: 'http://localhost/e/test/', username: 'tester', deviceId: 'test-device', localeLanguage
        });

        endCommandsOf(session);

        const operator = new Operator(t, name, session, new AppLibrary(session), ui, options);

        // (an engine that waits for an answer, because a test has failed before it gave one, waits for ever)
        t.after(() => session.busy || operator.close());

        const pff = operator.file(options.pff ?? `${name}.pff`);

        if( !session.exists(pff) ) {
            const folder = path.join(repositoryDirectory, 'test', 'fixtures', name);

            const files = [...readFolder(folder).filter(file => /\.(pen|pff)$/i.test(file.path)), ...extraFiles];

            await operator.library.installFiles(name, goesOn ? files : files.map(withoutNextCase));
        }

        if( opens )
            assert.equal(await session.command('initApplication', pff), true, `${name} does not open`);

        if( starts )
            assert.equal(await session.command('start'), true, `${name} does not start a case`);

        return operator;
    }

    get engine() {
        return this.session.engine;
    }

    get page() {
        return this.session.engine.getCurrentPage();
    }

    get field() {
        return currentField(this.page);
    }

    /** "NAME[occurrence]" of the field that is asked for; null when no case is open. */
    get at() {
        return where(this.page);
    }

    /** The full path of a file of the application. */
    file(name) {
        return `/CSPro/csentry/${this.name}/${name}`;
    }

    /**
     * Enters values, each in its field.
     * @param {object} values by the names of the fields: { HOUSE: 1, 'P_NAME[2]': 'ANA' }
     * @param {Function} [look] is called at each field before its value is entered, with the place ("HOUSE[1]")
     * @returns {Promise<string|null>} where the case is afterwards
     */
    async fill(values, look = () => { }) {
        for( const [key, value] of Object.entries(values) ) {
            assert.equal(this.at, place(key), `the operator wants to enter ${JSON.stringify(value)}`);
            await look(this.at);
            await this.run('setFieldValueAndAdvance', value);
        }

        return this.at;
    }

    /** Runs a command of the engine, one that the page offers there; returns where the case is afterwards. */
    async run(command, ...parameters) {
        if( command in OFFERED )
            assert.equal(this.page?.commands[OFFERED[command]], true, `the page does not offer ${command} at ${this.at}`);

        const result = await this.session.command(command, ...parameters);

        this._assertNoFailure();

        // (the page goes by what such a command gives: the page of the field, or null when the case has ended)
        if( MOVEMENTS.has(command) )
            assert.equal(where(result), this.at, `what ${command} gives the page is not where the case is`);

        return this.at;
    }

    /** Goes to a field, as a click on it does. */
    goTo(name, occurrence = 1) {
        return this.run('moveToField', this.symbol(name), occurrence);
    }

    /** Leaves the case that has ended, or the one that has no data yet, and starts the next one. */
    async nextCase() {
        await this.session.command('onStop');
        assert.equal(await this.session.command('start'), true, 'the next case does not start');

        return this.at;
    }

    /** Opens a case of the data file again. */
    async modify(key) {
        if( this.engine.getState().started )
            await this.session.command('onStop');

        const summary = this.cases().find(candidate => candidate.key === key);

        assert.ok(summary, `there is no case ${key}: ${JSON.stringify(this.cases())}`);
        assert.equal(await this.session.command('modifyCase', summary.position), true, `the case ${key} does not open`);

        return this.at;
    }

    /** What the engine has asked since this was called last: [{ type, payload }]. */
    asked() {
        return this.ui.requests.splice(0);
    }

    /** The same, but only the text of each question. */
    questions() {
        return this.asked().map(({ payload }) => payload.message ?? payload.heading ?? payload.title);
    }

    /** The forms of the application, with their fields and rosters. */
    get forms() {
        return this.engine.getFormData().formFiles.flatMap(formFile => formFile.forms);
    }

    /** A field as the form has it, also one of a roster. */
    formField(name) {
        const field = this.forms.flatMap(form => [...form.fields, ...form.rosters.flatMap(roster => roster.columns.flatMap(column => column.fields))])
            .find(candidate => candidate.name === name);

        assert.ok(field, `there is no field ${name}`);

        return field;
    }

    symbol(name) {
        return this.formField(name).symbol;
    }

    /** The values of the fields of a form that are not in a roster, by their names: { HOUSE: '001', AGE: '34' }. */
    values(formIndex = -1) {
        return Object.fromEntries(this.engine.getFieldValues(formIndex).fields.map(({ name, value }) => [name, value.trim()]));
    }

    /** The first roster of a form: a line of text for each of its occurrences, "ANA 1 30 40". */
    roster(formIndex = 0) {
        return this.engine.getFieldValues(formIndex).rosters[0].rows.map(({ fields }) => fields.map(({ value }) => value.trim()).join(' ').trim());
    }

    /** The words that can be read in a page of the engine, such as a question text; null when there is no page. */
    words(url) {
        if( !url )
            return null;

        const html = this.session.module.getVirtualFileContent(url);

        assert.ok(html, `the engine does not serve ${url}`);

        return html.replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    /** The cases of the data file: [{ key, position, isPartial, … }]. */
    cases() {
        return this.engine.getCases(true);
    }

    /**
     * What is in the data file: the rows of its tables, by their names (cases, and one for each record: person_rec …).
     * Texts are without the blanks at their end.
     */
    async stored() {
        return tablesOf(this.session.readFile(this.file(`${this.name} Data.csdb`)));
    }

    /** The next visit: another engine, with what the browser has stored. */
    async comeBack(options = { }) {
        assert.ok(this._options.database, 'the files of this session are kept nowhere');
        await this.close();

        return Operator.open(this.t, this.name, { ...this._options, ...options });
    }

    async close() {
        await this.session.close();
        this._assertNoFailure();
    }

    /** Throws what the engine or an answer of the test has failed with. */
    _assertNoFailure() {
        if( this.ui.failures.length > 0 )
            throw this.ui.failures[0];
    }
}
