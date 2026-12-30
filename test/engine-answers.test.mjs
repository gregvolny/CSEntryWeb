// What the engine says to the page: about itself, about the application that is open, and about the question of a
// field. The page draws the forms and offers its commands by these answers alone. One that is wrong is an error
// nowhere: it is a button that is not there, or a form that looks different from the one on Windows.
//
// The applications are those of test/fixtures. They were compiled by CSPro on Windows, so what the designer wrote
// into their sources (.ent, .dcf and .fmf) is what the page has to be told.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { APPLICATIONS_DIRECTORY, createEngineSession, isJspiAvailable, PERSISTENT_DIRECTORY, UNSERVED_BASE_URL } from '../web/engine/cspro-engine.js';
import { findFile } from '../web/engine/file-server.js';
import { memoryDatabase } from '../web/engine/file-store.js';
import { Operator } from './helpers/entry.mjs';
import { isEngineBuilt, repositoryDirectory } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

const fixturesDirectory = path.join(repositoryDirectory, 'test', 'fixtures');

/** The applications of test/fixtures that have their sources beside them. */
const applications = fs.readdirSync(fixturesDirectory).filter(name => fs.existsSync(path.join(fixturesDirectory, name, `${name}.fmf`)));

const isRefusal = message => error => error.name === 'CSProEngineError' && error.unexpected === false && ( message.test?.(error.message) ?? error.message === message );


describe('What the engine says about itself', needsTheEngine, () => {
    it('its version, its address and its folders, which are there', async t => {
        const { session } = await Operator.open(t, 'Props', { opens: false, htmlDialogs: true, database: memoryDatabase() });
        const { version, releaseDate, baseUrl, htmlDialogs, directories } = session.info;

        assert.match(version, /^\d+\.\d+\.\d+/);
        assert.match(releaseDate, /\b20\d\d\b/);
        assert.equal(baseUrl, 'http://localhost/e/test/');
        assert.equal(htmlDialogs, true);

        for( const [name, directory] of Object.entries(directories) )
            assert.equal(session.isDirectory(directory.replace(/\/$/, '')), true, `the folder for ${name}: ${directory}`);

        // the page installs applications where the engine looks for them, and what is there stays; what is temporary does not
        assert.equal(directories.applications, APPLICATIONS_DIRECTORY);
        assert.deepEqual(Object.entries(directories).filter(([, directory]) => directory.startsWith(`${PERSISTENT_DIRECTORY}/`)).map(([name]) => name),
                         ['applications', 'downloads']);
    });

    it('it takes its options as an object, and goes on when it gets something else', async t => {
        const operator = await Operator.open(t, 'Props', { starts: false });
        const before = operator.engine.getEngineInfo();

        for( const options of ['htmlDialogs', null, undefined, 5] )
            assert.throws(() => operator.engine.configure(options), isRefusal('The options have to be an object.'), String(options));

        assert.throws(() => operator.engine.configure({ htmlDialogs: 'yes' }), isRefusal(/Not a bool/));
        assert.deepEqual(operator.engine.getEngineInfo(), before);

        // an option that is not named stays as it is
        assert.equal(operator.engine.configure({ htmlDialogs: true }), true);
        assert.deepEqual(operator.engine.getEngineInfo(), { ...before, htmlDialogs: true });

        assert.equal(await operator.session.command('start'), true);
        assert.equal(await operator.fill({ PROV: 3 }), 'HOUSE[1]');
    });

    it('a browser in which the engine cannot wait for the operator is told so at once', async t => {
        assert.equal(isJspiAvailable(), true);

        for( const name of ['Suspending', 'promising'] ) {
            const property = Object.getOwnPropertyDescriptor(WebAssembly, name);

            t.after(() => Object.defineProperty(WebAssembly, name, property));
            delete WebAssembly[name];

            assert.equal(isJspiAvailable(), false, `without WebAssembly.${name}`);

            // (an address where nothing is: the engine is not even asked for)
            await assert.rejects(createEngineSession({ moduleUrl: 'file:///nowhere/CSPro.js' }),
                                 /This browser cannot run the CSPro engine.*Use a current version of Chrome or Edge/);

            Object.defineProperty(WebAssembly, name, property);
        }

        assert.equal(isJspiAvailable(), true);
    });

    it('without the address of a server, its pages have one that says that nobody serves them', async t => {
        const session = await createEngineSession({ ui: { log() { } } });

        t.after(() => session.close());

        assert.equal(session.info.baseUrl, UNSERVED_BASE_URL);
        assert.deepEqual([session.info.htmlDialogs, session.info.displayBlocksTogether], [true, false], 'what the engine does unless the page says something else');
    });
});


describe('The files of the engine', needsTheEngine, () => {
    it('its own pages find what they load: scripts, styles and pictures', async t => {
        const session = await createEngineSession({ ui: { log() { } } });

        t.after(() => session.close());

        const root = `${session.info.directories.assets}/html`;
        const missing = [];
        let count = 0;

        const visit = folder => {
            for( const name of session.list(root + folder) ) {
                const page = `${folder}/${name}`;

                if( session.isDirectory(root + page) )
                    visit(page);

                else if( name.endsWith('.html') )
                    look(page);
            }
        };

        const look = page => {
            for( const [, address] of session.readTextFile(root + page).matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"{]+)"/g) ) {
                const { origin, pathname } = new URL(address, `http://localhost${page}`);

                // (one page has a script from the network)
                if( origin !== 'http://localhost' )
                    continue;

                ++count;

                if( !findFile(session, { rootPath: pathname }) )
                    missing.push(`${page}: ${address}`);
            }
        };

        visit('');
        assert.ok(count > 100, `the pages of the engine load no more than ${count} files`);
        assert.deepEqual(missing, []);
    });

    it('the page looks at the contents of a file, no more and no less', async t => {
        const { session } = await Operator.open(t, 'Props', { opens: false });

        // (a text file of Windows can begin with a mark that says how it is written)
        session.writeFile('/tmp/windows.txt', '\uFEFFone\n');
        assert.equal(session.readTextFile('/tmp/windows.txt'), 'one\n');

        session.writeFile('/tmp/lines.txt', 'one\n');

        // (a file that grows has more room in memory than it has contents)
        const stream = session.FS.open('/tmp/lines.txt', 'a');

        for( let n = 0; n < 500; ++n )
            session.FS.write(stream, new TextEncoder().encode('and one more\n'), 0, 13);

        session.FS.close(stream);
        session.FS.symlink('/tmp/lines.txt', '/tmp/another-name.txt');

        const contents = session.viewFile('/tmp/lines.txt');

        assert.equal(contents.length, 4 + 500 * 13);
        assert.deepEqual(Buffer.from(contents), Buffer.from(session.readFile('/tmp/lines.txt')));
        assert.equal(session.viewFile('/tmp/another-name.txt').buffer, contents.buffer, 'the contents are not copied');
        assert.throws(() => session.viewFile('/tmp/nothing.txt'));
    });

    it('the engine gives the MD5 of a file, by which a deployed application names what is in it', async t => {
        const { session } = await Operator.open(t, 'Props', { opens: false });
        const md5Of = file => session.query('md5OfFile', file).toLowerCase();

        session.writeFile('/tmp/abc.txt', 'abc');
        assert.equal(md5Of('/tmp/abc.txt'), '900150983cd24fb0d6963f7d28e17f72');
        assert.throws(() => md5Of('/tmp/nothing.txt'), /could not be created for: .*nothing\.txt/);
    });

    it('one that is deleted or replaced under another spelling of its name is not in the list of its folder any more', async t => {
        const session = await createEngineSession({ ui: { log() { } } });
        const list = () => session.list('/tmp/spelling');

        t.after(() => session.close());

        // (applications of Windows write the same name now with capitals, now without)
        session.writeFile('/tmp/spelling/Data.csdb', 'the first');
        assert.equal(session.readTextFile('/tmp/spelling/DATA.CSDB'), 'the first');

        session.writeFile('/tmp/spelling/new.csdb', 'the second');
        session.FS.rename('/tmp/spelling/new.csdb', '/tmp/spelling/DATA.csdb');
        assert.deepEqual(list(), ['DATA.csdb']);
        assert.equal(session.readTextFile('/tmp/spelling/Data.csdb'), 'the second');

        session.FS.unlink('/tmp/spelling/data.CSDB');
        assert.deepEqual(list(), []);

        session.FS.mkdir('/tmp/spelling/Photos');
        session.FS.rmdir('/tmp/spelling/PHOTOS');
        assert.deepEqual(list(), []);
    });

    it('what the page writes is stored as soon as it asks for that, in one go', async t => {
        const database = memoryDatabase();
        const operator = await Operator.open(t, 'Props', { opens: false, database });
        const { session } = operator;
        const files = ['first.txt', 'second.txt'].map(name => operator.file(name));

        // nothing is on its way to the storage any more
        await session.persist();
        database.writes.length = 0;

        for( const file of files ) {
            session.writeFile(file, 'some text');
            session.schedulePersist();
        }

        assert.equal(session.hasUnsavedWrites, true, 'the page goes on without waiting');

        // (the session also looks by itself for something to store, but only after seconds)
        for( let turn = 0; turn < 50 && session.hasUnsavedWrites; ++turn )
            await new Promise(resolve => setTimeout(resolve, 1));

        // (what else is written is their folder, which has another date now)
        assert.deepEqual(database.writes.map(({ puts }) => puts.filter(path => files.includes(path))), [files]);
    });

    it('a data file is known by the cases that it holds, not by its bytes', async t => {
        const operator = await Operator.open(t, 'Props');
        const { engine, session } = operator;
        const { DatabaseSync } = await import('node:sqlite');
        const file = operator.file('Props Data.csdb');

        /** What the data file is known by while no application has it open. */
        const fingerprint = async () => {
            await session.command('closeApplication');

            const print = engine.fingerprintDataFile(file);

            assert.equal(await session.command('initApplication', operator.file('Props.pff')), true);

            return print;
        };

        assert.equal(await operator.fill({ PROV: 3, HOUSE: 1, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: '', PL_NAME: '' }), null);
        await session.command('onStop');

        const first = await fingerprint();

        // what the engine writes into a data file that it only opens: who opened it, and the tables that it needs
        const database = new DatabaseSync(':memory:');

        t.after(() => database.close());
        database.deserialize(session.readFile(file));
        database.exec(`update meta set cspro_version = '8.2'; create table needed_later (content text); vacuum`);
        session.writeFile('/tmp/opened.csdb', database.serialize());

        assert.notDeepEqual(Buffer.from(session.readFile('/tmp/opened.csdb')), Buffer.from(session.readFile(file)));
        assert.equal(engine.fingerprintDataFile('/tmp/opened.csdb'), first);

        await operator.modify('03001');
        await operator.goTo('HEAD');
        await operator.fill({ HEAD: 'BIA' });
        await session.command('advanceToEnd');
        await session.command('onStop');

        const second = await fingerprint();

        assert.notEqual(second, first, 'another name is another content');

        assert.equal(await session.command('deleteCase', operator.cases()[0].position), true);
        assert.notEqual(await fingerprint(), second, 'a case that was deleted is another content');

        // a file that is not there, and one that is no data file
        session.writeFile('/tmp/text.csdb', 'this is a text');

        for( const name of ['/tmp/nothing.csdb', '/tmp/text.csdb'] )
            assert.throws(() => session.query('fingerprintDataFile', name), isRefusal(/./), name);

        assert.equal(session.exists('/tmp/nothing.csdb'), false, 'to ask about a file does not make one');
        assert.equal(session.failure, null);
    });
});


// ------------------------------------------------------------------------------------------------
// the source of an application
// ------------------------------------------------------------------------------------------------

const readSource = (name, extension, file = name) => fs.readFileSync(path.join(fixturesDirectory, name, `${file}.${extension}`), 'utf8').replace(/^\uFEFF/, '');

/** What the .ent of an application says that the page has to know, and what holds when it says nothing. */
function designedSettings(name) {
    const { name: applicationName, label, properties } = JSON.parse(readSource(name, 'ent'));
    const { showOnlyDiscreteValuesInComboBoxes = false } = properties;

    return {
        name: applicationName,
        label,
        askOperatorId: properties.askOperatorId ?? true,
        allowsPartialSave: properties.partialSave?.operatorEnabled ?? false,
        hasSync: 'sync' in properties,
        useQuestionText: properties.showQuestionText ?? false,
        showEndCaseMessage: properties.showEndCaseMessage ?? true,
        centerForms: properties.centerForms ?? false,
        decimalMarkIsComma: properties.decimalMark === 'comma',
        autoAdvanceOnSelection: properties.autoAdvanceOnSelection ?? false,
        displayCodesAlongsideLabels: properties.displayCodesAlongsideLabels ?? false,
        showFieldLabels: properties.showFieldLabels ?? true,
        showErrorMessageNumbers: properties.showErrorMessageNumbers ?? true,
        comboBoxShowOnlyDiscreteValues: showOnlyDiscreteValuesInComboBoxes,
        showRefusals: properties.showRefusals ?? true
    };
}

/** The sections of a form file in their order: [{ section: 'Field', Name: 'AGE', … }]. (A form can have several boxes: they are a list.) */
function sectionsOf(name, file) {
    const sections = [];

    for( const line of readSource(name, 'fmf', file).split(/\r?\n/) ) {
        const [, section] = /^\[(\w+)\]$/.exec(line) ?? [];
        const [, key, value] = /^(\w+)=(.*)$/.exec(line) ?? [];

        if( section )
            sections.push({ section, boxes: [] });

        else if( key === 'Box' )
            sections.at(-1).boxes.push(value);

        else if( key )
            sections.at(-1)[key] = value;
    }

    return sections;
}

/** The items of a dictionary by their names, with what their fields need. */
function dictionaryItemsOf(name, file) {
    const { levels, defaults } = JSON.parse(readSource(name, 'dcf', file));

    return Object.fromEntries(levels.flatMap(level => [level.ids, ...( level.records ?? [] )]).flatMap(({ items }) => items).map(item => [item.name, {
        isNumeric: item.contentType === 'numeric',
        length: item.length,
        decimals: item.decimals ?? 0,
        decimalChar: !!item.decimals && ( item.decimalMark ?? defaults.decimalMark ),
        zeroFill: item.contentType === 'numeric' && ( item.zeroFill ?? defaults.zeroFill )
    }]));
}

/** What a dictionary calls the lines of its records and items, in its first language: { PEOPLE_REC: { 1: 'Head', … }, … }. */
function occurrenceLabelsOf(name, file) {
    const records = JSON.parse(readSource(name, 'dcf', file)).levels.flatMap(level => level.records ?? []);

    return Object.fromEntries([...records, ...records.flatMap(({ items }) => items)].map(({ name, occurrences }) =>
        [name, Object.fromEntries(( occurrences?.labels ?? [] ).map(({ occurrence, labels }) => [occurrence, labels[0].text]))]));
}

/** A font of a form file: the numbers of the structure LOGFONT of Windows, and its name. */
function designedFont(text) {
    const [, numbers, faceName] = /^((?:-?\d+ ){13})(.*)$/.exec(text);
    const [height, , , , weight, italic, underline, , characterSet] = numbers.split(' ').map(Number);

    return {
        height, bold: weight >= 700, italic: italic !== 0, underline: underline !== 0, faceName,
        ...( characterSet === 178 && { isArabic: true } )
    };
}

/** The forms of a form file as its source has them, in the words that the engine uses for them. (Its dictionary has the same name.) */
function designedForms(name, file) {
    const sections = sectionsOf(name, file);
    const items = dictionaryItemsOf(name, file);
    const occurrenceLabels = occurrenceLabelsOf(name, file);
    const [{ DefaultTextFont, FieldEntryFont }] = sections;
    const forms = [];
    let roster = null;
    let lineLabels = null;
    let column = null;
    let owner = null;

    /** "left,top,right,bottom" */
    const rectangle = text => {
        const [left, top, right, bottom] = text.split(',').map(Number);

        return { x: left, y: top, width: right - left, height: bottom - top };
    };

    for( const { section, boxes, ...entries } of sections ) {
        const { Name, Label, Text, Form } = entries;
        const isSaid = property => entries[property] === 'Yes';
        const textFont = designedFont(entries.Font ?? DefaultTextFont);

        // (what has no color of its own has the one that CSPro gives it)
        const colorOr = usual => Number(entries.Color ?? usual);

        switch( section ) {
            case 'Form': {
                const [width, height] = entries.Size.split(',').map(Number);

                owner = {
                    index: forms.length, name: Name, label: Label, width, height, backgroundColor: colorOr(0xF0F0F0), questionTextHeight: 60,
                    fields: [], rosters: [], texts: [],
                    boxes: boxes.map(box => box.split(/,(?=[A-Z])/)).map(([place, kind]) => ({ ...rectangle(place), boxTypeStr: kind.toLowerCase() }))
                };

                forms.push(owner);
                break;
            }

            case 'Grid':
                owner = roster = {
                    name: Name, label: Label, formIndex: Form - 1, ...rectangle(entries.DisplaySize),
                    orientation: entries.Orientation, maxOccurrences: Number(entries.Max),
                    rightToLeft: sections[0].RTLRosters === 'Yes', useOccurrenceLabels: isSaid('UseOccurrenceLabels'), stubTexts: [], columns: []
                };

                lineLabels = isSaid('UseOccurrenceLabels') ? occurrenceLabels[entries.TypeName] : null;
                forms[Form - 1].rosters.push(roster);
                break;

            case 'Column':
                column = { width: Number(entries.Width), heading: '', fields: [] };
                roster.columns.push(column);
                break;

            case 'HeaderText':
                column.heading = Text;
                break;

            case 'EndColumn':
                column = null;
                break;

            case 'Field':
                owner = {
                    name: Name, formIndex: Form - 1, ...rectangle(entries.Position), text: '', textX: 0, textY: 0, ...items[entries.Item.split(',')[0]],
                    captureTypeName: entries.DataCaptureType ?? 'TextBox',
                    isProtected: isSaid('Protected'), isMirror: isSaid('Mirror'), isPersistent: isSaid('Persistent'), isAutoIncrement: isSaid('AutoIncrement'),
                    isSequential: isSaid('Sequential'), requireEnter: isSaid('UseEnterKey'), isUpperCase: isSaid('UpperCase'),
                    isMultiline: isSaid('AllowMultiLine'), useUnicodeTextBox: isSaid('UseUnicodeTextBox'),
                    font: designedFont(FieldEntryFont)
                };

                ( column ?? forms[Form - 1] ).fields.push(owner);
                break;

            // (the text of a form, of a field, or of a line of the roster: where the roster uses the labels of the dictionary,
            // they stand before its lines, and a line that has none there has its number, whatever the form says)
            case 'Text':
                if( forms.includes(owner) ) {
                    owner.texts.push({ text: Text, ...rectangle(entries.Position), font: textFont, color: colorOr(0) });
                }

                else if( owner === roster && roster !== null ) {
                    const line = roster.stubTexts.length + 1;

                    roster.stubTexts.push(lineLabels ? ( lineLabels[line] ?? `${line}` ) : Text);
                }

                else {
                    const { x, y } = rectangle(entries.Position);

                    Object.assign(owner, { text: Text, textX: x, textY: y, textFont, textColor: colorOr(0) });
                }

                break;
        }
    }

    return forms;
}

/** What the engine says, but only about the things that the design says something about. */
function reduce(value, design) {
    if( value === null || typeof value !== 'object' || design === undefined )
        return value;

    if( Array.isArray(value) )
        return value.map((one, index) => reduce(one, design[index]));

    return Object.fromEntries(Object.keys(design).map(key => [key, reduce(value[key], design[key])]));
}


describe('An application and its forms are as the designer made them', needsTheEngine, () => {
    assert.ok(applications.length >= 15, `the applications of test/fixtures: ${applications}`);

    for( const name of applications ) {
        it(name, async t => {
            const operator = await Operator.open(t, name, { starts: false });

            const settings = designedSettings(name);
            const info = operator.engine.getApplicationInfo();

            assert.deepEqual(reduce(info, settings), settings);
            assert.deepEqual([info.pffPath, info.applicationPath], [operator.file(`${name}.pff`), operator.file(`${name}.ent`)]);

            const { formFiles, centerForms, useQuestionText } = operator.engine.getFormData();
            // (the first form file is that of the case)
            const files = JSON.parse(readSource(name, 'ent')).forms.map(file => path.basename(file, '.fmf'));
            const designed = files.map(file => ({ head: sectionsOf(name, file)[0], forms: designedForms(name, file) }));
            const isSystemControlled = designed[0].head.Type === 'SystemControlled';

            assert.equal(info.isSystemControlled, isSystemControlled);
            assert.deepEqual({ centerForms, useQuestionText }, { centerForms: settings.centerForms, useQuestionText: settings.useQuestionText });

            // (a color is what Windows makes of it: 0x00BBGGRR. What the operator passed over is yellow, what logic skipped is grey.)
            assert.deepEqual(formFiles.map(({ name, label, pathOn, fieldColors }) => ({ name, label, pathOn, fieldColors })), designed.map(({ head }) => ({
                name: head.Name, label: head.Label, pathOn: isSystemControlled,
                fieldColors: { unvisited: 0xFFFFFF, visited: 0x00FF00, current: 0xFFFFFF, skipped: isSystemControlled ? 0x808080 : 0x00FFFF }
            })));

            for( const [index, { forms }] of designed.entries() )
                assert.deepEqual(reduce(formFiles[index].forms, forms), forms, files[index]);
        });
    }
});


describe('What the start file of an application says', needsTheEngine, () => {
    /** The application with some cases, and closed again: each start file opens it anew. */
    async function prepare(t, name, enterCases) {
        const operator = await Operator.open(t, name, { starts: false });

        await enterCases(operator);

        const positions = Object.fromEntries(operator.cases().map(({ key, position }) => [key, position]));

        await operator.session.command('closeApplication');

        /**
         * Opens the application with a start file that has these lines in its section [DataEntryInit], and others
         * in those before and after it; returns what the engine says then.
         */
        const openWith = async (lines, { information = [], files = [] } = { }) => {
            const file = operator.file('Another.pff');

            operator.session.writeFile(file, new TextEncoder().encode([
                '[Run Information]', 'Version=CSPro 8.1', 'AppType=Entry', ...information, '',
                '[DataEntryInit]', ...lines, '',
                '[Files]', `Application=.\\${name}.pen`, `InputData=.\\${name} Data.csdb`, ...files, ''
            ].join('\r\n')));

            assert.equal(await operator.session.command('initApplication', file), true, `the application does not open with ${lines.join(', ')}`);

            return { info: operator.engine.getApplicationInfo(), start: operator.engine.queryPffStartMode() };
        };

        return { operator, positions, openWith };
    }

    /** Props with the houses 1 and 2 of province 3. */
    const twoHouses = async operator => {
        for( const values of [{ PROV: 3, HOUSE: 1 }, { HOUSE: 2 }] ) {
            await operator.session.command('start');
            await operator.fill({ ...values, HEAD: 'ANA', AGE: 34, P_LINE: 1, P_NAME: '', PL_NAME: '' });
            await operator.session.command('onStop');
        }
    };

    it('whether the work begins with a new case, with a case that is there, or with the list of the cases', async t => {
        const { operator, positions, openWith } = await prepare(t, 'Props', twoHouses);
        const add = { action: 'add', levelIndex: 0 };
        const list = { action: 'none', levelIndex: 0 };
        const notFound = key => ({ action: 'modifyError', levelIndex: 0, key });
        const modify = key => ({ action: 'modify', levelIndex: 0, position: positions[key] });

        assert.deepEqual(Object.keys(positions), ['03001', '03002']);

        for( const [lines, start, startKey = ''] of [
            [[], list],
            [['StartMode=ADD'], add],
            [['StartMode=MODIFY;03002'], modify('03002')],
            [['StartMode=MODIFY;03009'], notFound('03009')],
            [['StartMode=MODIFY'], notFound('')],

            // (cases are not verified in CSEntry Web: the page says so)
            [['StartMode=VERIFY'], { action: 'verify', levelIndex: 0 }],

            // the case with this key, which is a new one when there is none
            [['Key=03002'], modify('03002'), '03002'],
            [['StartMode=MODIFY', 'Key=03002'], modify('03002'), '03002'],
            [['Key=03009'], add, '03009']
        ] ) {
            const said = await openWith(lines);

            assert.deepEqual(said.start, start, `the start file says ${lines.join(', ') || 'nothing'}`);
            assert.deepEqual([said.info.startKey, said.info.doNotShowCaseListing], [startKey, startKey !== ''],
                         `with a key there is nothing to choose from: ${lines.join(', ')}`);
        }

        // the position is the one of the case, and a new case has the values of the key already
        await openWith(['StartMode=MODIFY;03002']);
        await operator.session.command('modifyCase', operator.engine.queryPffStartMode().position);
        assert.equal(operator.values().HOUSE, '002');

        await openWith(['Key=03009']);
        await operator.session.command('start');
        assert.deepEqual([operator.values().PROV, operator.values().HOUSE], ['03', '009']);
    });

    it('at which level a case begins, and what is wrong when it names one that there is not', async t => {
        const { positions, openWith } = await prepare(t, 'LevelsIndependent', async operator => {
            await operator.session.command('startAtLevel', 1);
            await operator.fill({ W_LINE: 5, W_NAME: 'EVA', C_NAME: '' });
            await operator.session.command('onStop');
        });

        assert.deepEqual(( await openWith(['StartMode=ADD', 'StartLevel=WOMAN_LEVEL']) ).start, { action: 'add', levelIndex: 1 });
        assert.deepEqual(( await openWith(['StartMode=MODIFY;05', 'StartLevel=WOMAN_LEVEL']) ).start, { action: 'modify', levelIndex: 1, position: positions['05'] });

        assert.deepEqual(( await openWith(['StartMode=ADD', 'StartLevel=NO_LEVEL']) ).start, {
            action: 'startLevelError', levelIndex: 0, errorMessage: 'StartLevel \'NO_LEVEL\' is not a level at which a case of LEVELS_DICT can start'
        });
    });

    it('what the operator must not do', async t => {
        const { openWith } = await prepare(t, 'Props', twoHouses);
        const allowed = { add: false, modify: false, delete: false, verify: false, view: false, caseListing: false };

        assert.deepEqual(( await openWith([]) ).info.locks, allowed);

        for( const [word, name] of [
            ['Add', 'add'], ['Modify', 'modify'], ['Delete', 'delete'], ['Verify', 'verify'], ['View', 'view'], ['CaseListing', 'caseListing']
        ] ) {
            const { info } = await openWith([`Lock=${word}`]);

            assert.deepEqual(info.locks, { ...allowed, [name]: true }, `Lock=${word}`);
            assert.equal(info.doNotShowCaseListing, name === 'caseListing', `Lock=${word}`);
        }

        assert.deepEqual(( await openWith(['Lock=Add,Delete']) ).info.locks, { ...allowed, add: true, delete: true });
    });

    it('what the page shows, and what comes after a case and after the work', async t => {
        const { openWith } = await prepare(t, 'Props', twoHouses);

        // (without a description the start file is called what its name says)
        const usual = { description: 'Another', fullScreen: 'no', disableFileOpen: false, autoAdd: true, operatorId: '', onExitPffPath: '' };

        for( const [setting, ...parameters] of [
            [{ }, []],
            [{ fullScreen: 'yes' }, ['FullScreen=Yes']],
            [{ fullScreen: 'noMenus' }, ['FullScreen=NoMenus']],
            [{ disableFileOpen: true }, ['NoFileOpen=Yes']],
            [{ autoAdd: false }, ['AutoAdd=No']],
            [{ operatorId: 'TESTER' }, ['OperatorID=TESTER']],
            [{ description: 'The census' }, [], { information: ['Description=The census'] }],
            [{ onExitPffPath: '/CSPro/csentry/Menu/Menu.pff' }, [], { files: ['OnExit=..\\Menu\\Menu.pff'] }]
        ] ) {
            const { info } = await openWith(...parameters);

            assert.deepEqual(reduce(info, usual), { ...usual, ...setting }, JSON.stringify(parameters));
        }
    });
});


describe('A page that an application has running in the background', needsTheEngine, () => {
    const page = words => new TextEncoder().encode(`<!DOCTYPE html><title>Background</title><p>${words}</p>`);

    /** The words of the page that an application with these files has running; '' when there is none. */
    async function backgroundPage(t, name, files) {
        const extraFiles = Object.entries(files).map(([file, words]) => ({ path: file, data: page(words) }));
        const operator = await Operator.open(t, name, { starts: false, extraFiles });
        const { backgroundPageUrl } = operator.engine.getApplicationInfo();

        if( backgroundPageUrl === '' )
            return '';

        assert.ok(backgroundPageUrl.startsWith(operator.session.info.baseUrl), backgroundPageUrl);

        return operator.words(backgroundPageUrl);
    }

    it('is the file form-qsf.html, beside the application or in its folder html', async t => {
        assert.equal(await backgroundPage(t, 'Props', { 'form-qsf.html': 'beside it' }), 'Background beside it');
        assert.equal(await backgroundPage(t, 'Props', { 'html/form-qsf.html': 'in the folder' }), 'Background in the folder');
        assert.equal(await backgroundPage(t, 'Props', { 'html/form-qsf.html': 'in the folder', 'form-qsf.html': 'beside it' }), 'Background beside it');
    });

    it('is there for the application that has it only, and only with question texts, as in CSEntry on Windows', async t => {
        assert.equal(await backgroundPage(t, 'Props', { }), '');
        assert.equal(await backgroundPage(t, 'Props', { 'other.html': 'another page', 'form-qsf.html/index.html': 'a folder with this name' }), '');
        assert.equal(await backgroundPage(t, 'Labels', { 'form-qsf.html': 'beside it' }), '', 'Labels has no question texts');
    });
});


describe('Who the operator is', needsTheEngine, () => {
    /** The operator that is stored with a note about the second field of Capture. */
    async function writerOfNote(operator) {
        assert.equal(await operator.session.command('start'), true);
        await operator.fill({ VISIT_ID: 1 });
        operator.engine.setFieldNote('The house is empty');
        await operator.session.command('partialSave');

        return ( await operator.stored() ).notes.map(({ operator_id }) => operator_id);
    }

    it('the page asks and says it, where the engine cannot ask itself', async t => {
        const operator = await Operator.open(t, 'Capture', { starts: false, htmlDialogs: false });
        const { askOperatorId, operatorId, useHtmlDialogs } = operator.engine.getApplicationInfo();

        assert.deepEqual({ askOperatorId, operatorId, useHtmlDialogs }, { askOperatorId: true, operatorId: '', useHtmlDialogs: false });
        assert.deepEqual(operator.asked(), [], 'the engine leaves it to the page');

        assert.equal(operator.engine.setOperatorId('ANA'), true);
        assert.deepEqual(await writerOfNote(operator), ['ANA']);
    });

    it('nobody asks when the start file says it', async t => {
        const operator = await Operator.open(t, 'Capture', { opens: false, htmlDialogs: true });

        operator.session.writeFile(operator.file('Another.pff'),
                                   operator.session.readTextFile(operator.file('Capture.pff')).replace('[DataEntryInit]', '[DataEntryInit]\r\nOperatorID=TESTER'));
        assert.equal(await operator.session.command('initApplication', operator.file('Another.pff')), true);

        const { askOperatorId, operatorId, useHtmlDialogs } = operator.engine.getApplicationInfo();

        assert.deepEqual({ askOperatorId, operatorId, useHtmlDialogs }, { askOperatorId: true, operatorId: 'TESTER', useHtmlDialogs: true });
        assert.deepEqual(operator.asked(), []);
        assert.deepEqual(await writerOfNote(operator), ['TESTER']);
    });
});


describe('The question of a field', needsTheEngine, () => {
    it('is an address for the page, with what is there', async t => {
        const operator = await Operator.open(t, 'Props');
        const { engine } = operator;

        await operator.fill({ PROV: 3 });

        const { fieldName, questionTextUrl, questionTextHtml } = engine.getQuestionText();

        assert.equal(fieldName, 'HOUSE');
        assert.ok(questionTextUrl.startsWith(operator.session.info.baseUrl), questionTextUrl);
        assert.equal(questionTextUrl, operator.page.questionTextUrl, 'the page of the field has the same address');
        assert.equal(operator.words(questionTextUrl), 'The number of the house');
        assert.match(questionTextHtml, /The number of the house/);

        // a field without a text has none
        await operator.fill({ HOUSE: 1 });
        assert.deepEqual(engine.getQuestionText(), { fieldName: 'HEAD' });
        assert.equal(operator.page.questionTextUrl, undefined);
    });

    it('does not stay in the memory of the engine once it was shown', async t => {
        const { instantiate } = WebAssembly;
        let memory = null;

        // (nobody but the engine's program itself knows its memory)
        t.mock.method(WebAssembly, 'instantiate', async (...parameters) => {
            const instance = await instantiate.apply(WebAssembly, parameters);

            memory = Object.values(instance.exports).find(value => value instanceof WebAssembly.Memory);

            return instance;
        });

        const operator = await Operator.open(t, 'Props');

        const copiesInMemory = () => {
            const bytes = Buffer.from(memory.buffer);
            let count = 0;

            for( let place = -1; ( place = bytes.indexOf('The number of the house', place + 1) ) >= 0; )
                ++count;

            return count;
        };

        await operator.fill({ PROV: 3, HOUSE: 1 });

        const before = copiesInMemory();
        const ROUNDS = 100;

        assert.ok(before > 0, 'the test does not find the text at all');

        for( let n = 0; n < ROUNDS; ++n ) {
            assert.equal(await operator.run('previousField'), 'HOUSE[1]');
            assert.equal(operator.words(operator.page.questionTextUrl), 'The number of the house');
            assert.equal(await operator.run('nextField'), 'HEAD[1]');
        }

        const more = copiesInMemory() - before;

        assert.ok(more < ROUNDS / 5, `${more} more copies are in the memory after the text was shown ${ROUNDS} times`);
    });
});
