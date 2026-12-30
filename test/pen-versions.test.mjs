// Which compiled applications (.pen) the engine runs: those that CSPro 7.7 up to its own version
// compiled. It refuses a newer one, an older one and what is no compiled application; it says why
// in a window, and it goes on working: after every refusal the tests open and start a good
// application with the same engine.
//
// A .pen is packed with bzip2. Unpacked, it starts with
//
//     4 bytes   the number of the serializer that wrote it (low byte first)
//     1 byte    whether a text is kept once
//     4 bytes   the mark of an application
//     8 bytes   the version of CSPro that compiled it, a floating-point number (8.1)
//
// The number of the serializer is a version of CSPro and a count within it: 770001 is the first of
// CSPro 7.7, 800004 the fourth of CSPro 8.0. CSPro-DS numbers what it adds to the format on its own
// (its iteration: 1, 2 ...) and writes both as one number, below zero: -(its iteration x 10,000,000
// + the number of CSPro). An engine runs a .pen when the number of CSPro is 770001 up to its own,
// the iteration of CSPro-DS is not above its own, and the version of CSPro is not above its own
// (cspro-dev: zToolsO/Serializer.h, and Application::serialize in zAppO/Application.cpp).
//
// No .pen of another version is kept here: the tests make them. They take the .pen of
// test/fixtures/Capture out of the engine's file system, unpack it, change those first bytes, pack
// it again (test/helpers/bzip2.mjs) and write it next to a PFF of its own.
//
// The installer asks the engine about a program before it writes it (checkCompiledApplication in
// wasm/src/Bindings.cpp). That function has the rule and the texts of the engine a second time, so the
// tests ask it about every program too, and compare what it says with what the engine says.
//
// So these tests show what the engine does with the numbers that a .pen starts with. They do not
// show that it reads what CSPro 7.7 or 8.1 wrote: the applications that are really run here are the
// samples (compiled by CSPro 8.0) and two of test/fixtures (compiled by the CSPro-DS of the
// engine). Where a test has only the start of a .pen to give, it says so.
//
// The question texts are one thing that CSPro 7.7 wrote in another way: as one text in YAML. The last
// part shows that the engine reads such a text.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import { explainLoadProblem } from '../web/components/csentry-mfc-view/app/load-problems.js';
import { packBzip2, unpackBzip2 } from './helpers/bzip2.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { createRecordingUi, isEngineBuilt, openSession, readFolder, repositoryDirectory, where, withoutSamples } from './helpers/session.mjs';

const skip = !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)';

const fixturesDirectory = path.join(repositoryDirectory, 'test', 'fixtures');

const APPLICATIONS = '/CSPro/csentry';
const CAPTURE = `${APPLICATIONS}/Capture/Capture.pff`;

// the first serializer of CSPro 7.7: the oldest that the engine takes
const OLDEST = 770001;

// what CSPro-DS multiplies its iteration by
const CSPRO_DS_MULTIPLIER = 10_000_000;

// the bytes before what belongs to the application (see above)
const START_LENGTH = 17;
const MARK_AT = 5;
const VERSION_AT = 9;

// the mark of an application (PENHeaderID in Application::serialize)
const MARK = 20121109 + 19820605 + 19790404 + 19490117 + 19400129;

// the window of a refusal has one button, OK; a page answers with its value
const MB_OK = 0;
const ID_OK = 1;

// The part of each refusal that the tests look for. The whole texts are in cspro-dev:
// Application::serialize (zAppO/Application.cpp), Serializer::OpenInputArchive
// (zToolsO/serializer.cpp), PenSerializer (zToolsO/PenSerializer.h) and
// CompiledApplicationModuleLoaderHelper::CompileScript (zEngineO/JavaScriptProcessor.cpp).
const SAYS = {
    // ... (serializer 820002.0) than CSEntry 8.1 can run (serializer 820001.2). Update the software on this device.
    newerSerializer: /compiled using a newer version of the software \(serializer (\d+)\.(\d+)\) than .+ can run \(serializer (\d+)\.(\d+)\)/,

    // This application was created using version 8.2. You cannot run this file on this older version of CSPro (8.1).
    newerVersion: /created using version (\d+\.\d)\. You cannot run this file on this older version of CSPro \((\d+\.\d)\)/,

    // CSEntry 8.1 can no longer run applications created using old versions of CSPro (7.6).
    older: /can no longer run applications created using old versions of CSPro \((\d+\.\d)\)/,

    notValid: /The serialization archive is not valid/,
    notRead: /Error reading from the serialization archive/,
    notFound: /Could not open the serialization archive: (.+)$/,
    bytecodeOnly: /JavaScript bytecode is not compatible/
};

const text = value => new TextEncoder().encode(value);

/** What a .pen starts with. */
function startOf(pen) {
    const plain = unpackBzip2(pen);
    const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
    const stored = view.getInt32(0, true);

    // (the test unpacked a compiled application, and unpacked it well)
    assert.equal(view.getInt32(MARK_AT, true), MARK);

    return {
        // the number of CSPro's serializer, and the iteration of CSPro-DS (0: the format of CSPro itself)
        number: ( stored < 0 ) ? ( -stored % CSPRO_DS_MULTIPLIER ) : stored,
        iteration: ( stored < 0 ) ? Math.floor(-stored / CSPRO_DS_MULTIPLIER) : 0,
        version: view.getFloat64(VERSION_AT, true)
    };
}

/** The version of CSPro in the number of a serializer: "8.0" for 800004. */
const versionOf = number => `${Math.floor(number / 100000)}.${Math.floor(number / 10000) % 10}`;

/** What CSPro-DS writes for its iteration and a number of CSPro's serializer. */
const ofCSProDS = (iteration, number) => -( iteration * CSPRO_DS_MULTIPLIER + number );

/**
 * What the engine says about a .pen when it only looks at its start, as the installer has it do; null
 * when it has nothing against the program.
 */
function saysOfStart(session, penPath) {
    try {
        assert.equal(session.engine.checkCompiledApplication(penPath), true);

        return null;
    }

    catch( error ) {
        // (it says no: it does not fail)
        assert.ok(session.isEngineError(error) && !session.isUnexpectedError(error), String(error?.stack || error));

        return error.message;
    }
}

/** The paths of the files of a folder of the engine with an extension, in its folders too. */
function filesOf(session, directory, extension) {
    return session.list(directory).sort().flatMap(name => {
        const filePath = `${directory}/${name}`;

        if( session.isDirectory(filePath) )
            return filesOf(session, filePath, extension);

        return name.toLowerCase().endsWith(extension) ? [filePath] : [];
    });
}

/** An engine, with a pretend operator who answers what the applications of these tests ask. */
async function openEngine(applications = []) {
    const ui = createRecordingUi();

    ui.failures = [];
    ui.engineFailed = error => ui.failures.push(error);

    const { session, library } = await openSession({ ui, applications });
    const browser = new PretendBrowser(session);

    // the window in which the engine says why an application does not open
    ui.answers.modalDialog = () => ID_OK;

    // Capture asks who the operator is when it opens
    ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
        if( payload.name === 'text-input' )
            return { textInput: 'TESTER' };

        throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);
    });

    // what a device gets of the applications made for the tests: the program and the file that starts it
    for( const name of ['Capture', 'Watch'] )
        await library.installFiles(name, readFolder(path.join(fixturesDirectory, name)).filter(file => /\.(pen|pff)$/i.test(file.path)));

    const engine = {
        session, library, ui, browser,

        /** Opens a program, starts it, sees the field that it starts on, stops it and closes it. */
        async runs(pffPath, field) {
            ui.requests.length = 0;

            assert.equal(await session.command('initApplication', pffPath), true,
                         `${pffPath} did not open; the engine said ${JSON.stringify(ui.requestsOfType('modalDialog'))}`);
            assert.equal(await session.command('start'), true);
            assert.equal(where(session.engine.getCurrentPage()), field);

            await session.command('requestStop');

            if( session.engine.getState().started )
                await session.command('onStop');

            assert.equal(session.engine.getState().started, false);
            assert.equal(await session.command('closeApplication'), true);
        },

        /** Nothing went wrong beside what a test looked at. */
        assertNoFailures() {
            browser.assertNoFailures();

            // (a refusal is not an error that the engine did not expect)
            assert.equal(session.failure, null);
            assert.deepEqual(ui.failures, []);
            assert.equal(session.module.csproActivationCount(), 0);
        }
    };

    return engine;
}

// (the times allow for a computer that is busy: unpacking and opening this many applications takes
// some seconds of a processor)
describe('The compiled applications that the engine runs', { skip: skip || withoutSamples('DeployPSC', 'DeployLaborForceSurvey'), timeout: 180000 }, () => {
    const SAMPLES = ['SimpleCAPI', 'DeployPSC', 'DeployLaborForceSurvey'];

    // no PFF of the Labor Force Survey names its questionnaire: the test writes one
    const QUESTIONNAIRE = `${APPLICATIONS}/DeployLaborForceSurvey/Questionnaire/PopstanLFS.pff`;
    const QUESTIONNAIRE_PFF = [
        '[Run Information]', 'Version=CSPro 8.0', 'AppType=Entry', '', '[Files]', 'Application=.\\PopstanLFS.ent', 'InputData=.\\PopstanLFS.csdb', ''
    ].join('\r\n');

    let engine, session;

    before(async () => {
        engine = await openEngine(SAMPLES);
        ({ session } = engine);

        session.writeFile(QUESTIONNAIRE, QUESTIONNAIRE_PFF);
    });

    afterEach(() => engine.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    it('opens every program of the sample applications, which CSPro 8.0 compiled', async () => {
        const programs = SAMPLES.flatMap(name => filesOf(session, `${APPLICATIONS}/${name}`, '.pen'));

        assert.equal(programs.length, 6);

        // in the format of CSPro itself, and the oldest applications that these tests have
        for( const program of programs ) {
            const { number, iteration, version } = startOf(session.readFile(program));

            assert.deepEqual([versionOf(number), iteration, version], ['8.0', 0, 8.0], program);
            assert.equal(saysOfStart(session, program), null, program);
        }

        const pffs = SAMPLES.flatMap(name => filesOf(session, `${APPLICATIONS}/${name}`, '.pff'));

        assert.equal(pffs.length, programs.length);

        for( const pff of pffs ) {
            assert.equal(await session.command('initApplication', pff), true, pff);
            assert.equal(session.engine.isApplicationLoaded(), true);
            assert.equal(await session.command('closeApplication'), true);
        }

        assert.deepEqual(engine.ui.requestsOfType('modalDialog'), []);
    });

    it('starts the sample applications', async () => {
        // (not the menu and the questionnaire of the Popstan Census: its login starts them, with
        // what it gives them; test/sample-applications.test.mjs goes that way)
        await engine.runs(`${APPLICATIONS}/SimpleCAPI/Simple CAPI.pff`, 'HOUSEHOLD_ID[1]');
        await engine.runs(`${APPLICATIONS}/DeployPSC/Login/Login.pff`, 'L_LOGIN[1]');
        await engine.runs(`${APPLICATIONS}/DeployLaborForceSurvey/Menu/Menu.pff`, 'LOGIN[1]');
        await engine.runs(QUESTIONNAIRE, 'PROVINCE[1]');
    });

    it('opens and starts the applications made for the tests, which CSPro-DS compiled', async () => {
        // in the format of CSPro-DS: an iteration of its own with the number of CSPro's serializer
        for( const name of ['Capture', 'Watch'] ) {
            const { number, iteration } = startOf(session.readFile(`${APPLICATIONS}/${name}/${name}.pen`));

            assert.ok(iteration >= 1 && number >= OLDEST, `${name}.pen starts with ${number} and ${iteration}`);
            assert.equal(saysOfStart(session, `${APPLICATIONS}/${name}/${name}.pen`), null, name);
        }

        await engine.runs(CAPTURE, 'VISIT_ID[1]');
        await engine.runs(`${APPLICATIONS}/Watch/Watch.pff`, 'WATCH_ID[1]');
    });
});

// (after every refusal the good application is opened and started, more than twenty times in all)
describe('A compiled application that the engine cannot run', { skip, timeout: 180000 }, () => {
    const PROBE_DIRECTORY = `${APPLICATIONS}/Probe`;
    const PROBE = `${PROBE_DIRECTORY}/Probe.pff`;
    const PROBE_PFF = '[Run Information]\r\nVersion=CSPro 8.1\r\nAppType=Entry\r\n\r\n[Files]\r\nApplication=.\\Probe.pen\r\nInputData=.\\Probe Data.csdb\r\n';

    let engine, session, library, ui;

    // the .pen of Capture: as it is, unpacked, and what it starts with
    let packed, plain, capture;

    // what the engine says of itself: the number of its serializer, its iteration of CSPro-DS, its version of CSPro
    let own;

    /**
     * The .pen of Capture with other numbers at its start, packed again. What is not given stays.
     * @param {object} [numbers] stored: the number of the serializer, as it is written; version: the
     *        version of CSPro; startOnly: nothing of the application after its start, only zeros
     */
    function penWith({ stored, version, startOnly = false } = {}) {
        const bytes = startOnly ? new Uint8Array(START_LENGTH + 64) : Uint8Array.from(plain);

        if( startOnly )
            bytes.set(plain.subarray(0, START_LENGTH));

        const view = new DataView(bytes.buffer);

        if( stored !== undefined )
            view.setInt32(0, stored, true);

        if( version !== undefined )
            view.setFloat64(VERSION_AT, version, true);

        return packBzip2(bytes);
    }

    /** Puts a .pen (null: none) next to a PFF that names it; returns the path of the PFF. */
    function probe(pen) {
        session.remove(PROBE_DIRECTORY);
        session.writeFile(PROBE, PROBE_PFF);

        if( pen !== null )
            session.writeFile(`${PROBE_DIRECTORY}/Probe.pen`, pen);

        return PROBE;
    }

    /** Has the engine open a program: whether it did, and what it said in windows. */
    async function open(pffPath) {
        ui.requests.length = 0;

        const loaded = await session.command('initApplication', pffPath);

        return { loaded, said: ui.requestsOfType('modalDialog') };
    }

    /** After a refusal nothing is open, and the good application opens and starts. */
    async function assertStillWorks() {
        assert.equal(session.engine.isApplicationLoaded(), false);

        await engine.runs(CAPTURE, 'VISIT_ID[1]');
    }

    /**
     * The .pen of Capture, in which one text is another one that there is not: a text that the program has
     * already is written as a zero and its number, and this puts a wrong number behind another text.
     */
    function penWithUnknownText(behind) {
        const bytes = Buffer.from(plain);
        const place = bytes.indexOf(behind) + Buffer.byteLength(behind);

        assert.equal(bytes[place], 0, `the text behind "${behind}" in Capture.pen is not one that is there already`);
        bytes.writeInt32LE(0x7FFFFFFF, place + 1);

        return packBzip2(bytes);
    }

    /**
     * The .pen of Capture with JavaScript that was kept as bytecode only.
     *
     * CSPro compiles the JavaScript of an application to bytecode for the computer that compiles, and
     * keeps the script with it for the devices where that bytecode cannot run. An application can keep
     * the bytecode alone (its property bytecodeSerialization: "bytecodeOnly"); then this engine has
     * nothing to compile.
     *
     * Capture has no JavaScript: its .pen says so with one byte, which comes after the texts of the
     * logic, two empty lists and one more byte. This puts there what CSPro writes for one script
     * without its text.
     */
    function penWithBytecodeOnly() {
        const lastText = text('os %d; language %s; connected %d; operator %s');
        const bytes = Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength);
        const places = [];

        for( let at = bytes.indexOf(lastText); at >= 0; at = bytes.indexOf(lastText, at + 1) ) {
            const after = at + lastText.length;

            if( plain.subarray(after, after + 10).every(byte => byte === 0) )
                places.push(after + 9);
        }

        assert.equal(places.length, 1,
                     'the test does not find where Capture.pen says that it has no JavaScript: has the logic of test/fixtures/Capture another last text now?');

        const javaScript = [
            1,                              // the application has JavaScript
            16, 0, 0, 0,                    // the size of a value where the bytecode was made (CSPro for Windows)
            2, 0, 0, 0,                     // bytecodeOnly
            1, 0, 0, 0,                     // one script
            0, 0, 0, 0, 0,                  // its file: a text that the .pen has already (the first one)
            0, 0, 0, 0,                     // not a module
            0,                              // not run when the application starts
            4, 0, 0, 0, 0x1b, 0, 0, 0       // four bytes of bytecode
        ];

        const [place] = places;

        return packBzip2(Uint8Array.from([...plain.subarray(0, place), ...javaScript, ...plain.subarray(place + 1)]));
    }

    /**
     * The engine refuses a program: it says why once, in a window with an OK button, which the page
     * explains in its own words, and it still works afterwards. Returns what it said.
     */
    async function refuses(pffPath) {
        const { loaded, said } = await open(pffPath);

        assert.equal(loaded, false);
        assert.equal(said.length, 1, `the engine said ${JSON.stringify(said)}`);
        assert.equal(said[0].type, MB_OK);

        assert.notEqual(explainLoadProblem(said[0].message), null, `the page has nothing to add to: ${said[0].message}`);

        // Looking only at the start of the program, it says the same. It has nothing to say when the
        // start is good, and what is wrong with the program comes later: then that is not its version.
        const saidOfStart = saysOfStart(session, pffPath.replace(/\.pff$/i, '.pen'));

        if( saidOfStart !== null )
            assert.equal(saidOfStart, said[0].message);

        else
            assertNotAboutTheVersion(said[0].message);

        await assertStillWorks();

        return said[0].message;
    }

    /** What the engine said is not about the version of the application. */
    function assertNotAboutTheVersion(said) {
        for( const pattern of [SAYS.older, SAYS.newerSerializer, SAYS.newerVersion] )
            assert.doesNotMatch(said, pattern);
    }

    before(async () => {
        engine = await openEngine();
        ({ session, library, ui } = engine);

        packed = session.readFile(`${APPLICATIONS}/Capture/Capture.pen`);
        plain = unpackBzip2(packed);
        capture = startOf(packed);

        // the engine says which serializer it runs when it refuses a newer one
        // (9,999,999: the highest number that CSPro-DS can write with its iteration)
        const { said } = await open(probe(penWith({ stored: CSPRO_DS_MULTIPLIER - 1 })));
        const numbers = SAYS.newerSerializer.exec(said[0]?.message);

        assert.ok(numbers, `the engine does not say which serializer it runs any more; it said ${JSON.stringify(said)}`);

        own = {
            number: Number(numbers[3]),
            iteration: Number(numbers[4]),
            version: Number(/^\d+\.\d+/.exec(session.info.version)[0])
        };
    });

    afterEach(() => engine.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    it('runs the application that the tests change, when they change nothing', async () => {
        // (so what follows comes from the bytes that a test changes, not from the packing)
        await engine.runs(probe(penWith()), 'VISIT_ID[1]');

        // it was compiled by a CSPro-DS that the engine runs
        assert.ok(capture.number <= own.number && capture.iteration <= own.iteration && capture.version <= own.version,
                  `Capture.pen starts with ${JSON.stringify(capture)}; the engine has ${JSON.stringify(own)}`);
    });

    it('refuses a newer serializer of CSPro, and says which one the application has and which one it runs', async () => {
        const said = await refuses(probe(penWith({ stored: own.number + 1 })));

        assert.deepEqual(SAYS.newerSerializer.exec(said).slice(1).map(Number), [own.number + 1, 0, own.number, own.iteration]);
    });

    it('refuses a higher iteration of CSPro-DS, and its own iteration with a newer serializer of CSPro', async () => {
        let said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration + 1, own.number) })));

        assert.deepEqual(SAYS.newerSerializer.exec(said).slice(1).map(Number), [own.number, own.iteration + 1, own.number, own.iteration]);

        said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration, own.number + 1) })));

        assert.deepEqual(SAYS.newerSerializer.exec(said).slice(1).map(Number), [own.number + 1, own.iteration, own.number, own.iteration]);
    });

    it('refuses a later version of CSPro, whatever the serializer', async () => {
        const later = Math.round(own.version * 10 + 1) / 10;

        let said = await refuses(probe(penWith({ version: later })));

        assert.deepEqual(SAYS.newerVersion.exec(said).slice(1).map(Number), [later, own.version]);

        // (the version is looked at first: a newer serializer is not mentioned then)
        said = await refuses(probe(penWith({ stored: own.number + 1, version: later })));

        assert.match(said, SAYS.newerVersion);
        assert.doesNotMatch(said, SAYS.newerSerializer);
    });

    it('refuses what was compiled before CSPro 7.7', async () => {
        // a serializer of CSPro 7.6; the engine names the version of CSPro that the .pen gives
        let said = await refuses(probe(penWith({ stored: 760001, version: 7.6 })));

        assert.equal(SAYS.older.exec(said)?.[1], '7.6');

        // the number just below the first one of CSPro 7.7
        said = await refuses(probe(penWith({ stored: OLDEST - 1, version: 7.7 })));

        assert.match(said, SAYS.older);

        // (the same in the format of CSPro-DS)
        said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration, OLDEST - 1), version: 7.7 })));

        assert.match(said, SAYS.older);
    });

    it('takes the first serializer of CSPro 7.7: it reads on, past the numbers', async () => {
        // Nothing here was compiled by CSPro 7.7, and the rest of a .pen of this engine is not what
        // CSPro 7.7 wrote. So the probe is only the start of a .pen, with zeros after it: the engine
        // has no application to find there, and says so in words that are not about the version.
        // One number lower, the same probe is refused for its version.
        let said = await refuses(probe(penWith({ stored: OLDEST, version: 7.7, startOnly: true })));

        assertNotAboutTheVersion(said);

        said = await refuses(probe(penWith({ stored: OLDEST - 1, version: 7.7, startOnly: true })));

        assert.match(said, SAYS.older);
    });

    it('takes its own serializer, and one number more is refused', async () => {
        // (the start of a .pen only, as above, to compare like with like)
        let said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration, own.number), startOnly: true })));

        assertNotAboutTheVersion(said);

        said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration, own.number + 1), startOnly: true })));

        assert.match(said, SAYS.newerSerializer);

        said = await refuses(probe(penWith({ stored: ofCSProDS(own.iteration + 1, own.number), startOnly: true })));

        assert.match(said, SAYS.newerSerializer);
    });

    it('takes the number of its own serializer from CSPro itself, and from a lower iteration of CSPro-DS', async () => {
        // An application that CSPro compiled with the same serializer carries no iteration of
        // CSPro-DS, and one that an earlier CSPro-DS compiled carries a lower one. The engine does not
        // refuse them for their numbers. What it then makes of such an application is not shown here:
        // the probes are the start of a .pen only (the rest of a .pen of this engine is not what
        // those compilers wrote).
        const said = await refuses(probe(penWith({ stored: own.number, startOnly: true })));

        assertNotAboutTheVersion(said);

        for( let iteration = 1; iteration < own.iteration; ++iteration )
            assertNotAboutTheVersion(await refuses(probe(penWith({ stored: ofCSProDS(iteration, own.number), startOnly: true }))));
    });

    it('refuses a number that no serializer writes', async () => {
        // below zero with no iteration of CSPro-DS in it, and the lowest number that four bytes hold
        for( const stored of [-1, -( CSPRO_DS_MULTIPLIER - 1 ), -2147483648] )
            assert.match(await refuses(probe(penWith({ stored }))), SAYS.notValid, `the number ${stored}`);
    });

    it('refuses a version of CSPro that there has never been, and the page calls such a program damaged, neither old nor new', async () => {
        const tooLow = await refuses(probe(penWith({ stored: 760001, version: 0 })));
        const tooHigh = await refuses(probe(penWith({ version: 5000 })));

        assert.equal(SAYS.older.exec(tooLow)?.[1], '0.0');
        assert.equal(Number(SAYS.newerVersion.exec(tooHigh)?.[1]), 5000);

        for( const said of [tooLow, tooHigh] )
            assert.match(explainLoadProblem(said).text, /^The compiled program of this application \(its \.pen file\) is damaged/);
    });

    it('refuses a program with numbers that no CSPro writes, and the page calls it damaged: a newer CSEntry Web would not help', async () => {
        // (one wrong byte in a .pen is enough for each of them)
        const damaged = {
            'a serializer of CSPro 1546': [{ stored: 1546046945 }, SAYS.newerSerializer],
            'a 150th iteration of CSPro-DS': [{ stored: ofCSProDS(150, own.number) }, SAYS.newerSerializer],
            'a version below zero': [{ stored: 760001, version: -0.0001 }, /old versions of CSPro \(-0\.0\)/],
            'a version that is no number': [{ stored: 760001, version: NaN }, /old versions of CSPro \(-?nan\)/]
        };

        for( const [what, [change, words]] of Object.entries(damaged) ) {
            const { loaded, said } = await open(probe(penWith(change)));

            assert.equal(loaded, false, what);
            assert.match(said[0].message, words, what);
            assert.match(explainLoadProblem(said[0].message)?.text ?? 'nothing of its own', /^The compiled program of this application \(its \.pen file\) is damaged/,
                         `what the page says about ${what}`);
        }

        await assertStillWorks();
    });

    it('refuses what is not a compiled application: an empty file, a text, a .pen cut off', async () => {
        const notApplications = {
            'an empty file': new Uint8Array(0),
            'a text': text('This is not a compiled application.\r\n'),
            'half of a .pen': packed.subarray(0, packed.length >> 1),
            'the first bytes of a .pen': packed.subarray(0, 100)
        };

        for( const [what, pen] of Object.entries(notApplications) )
            assert.match(await refuses(probe(pen)), SAYS.notRead, what);
    });

    it('refuses a .pen with a wrong byte in the middle', async () => {
        // (bzip2 checks what it unpacked only when all of it has been read. Before that the engine
        // has read nonsense where the numbers are, and what it says about them is nonsense too: the
        // test only looks that it refuses and says something)
        const damaged = Uint8Array.from(packed);

        damaged[damaged.length >> 1] ^= 0x55;

        const { loaded, said } = await open(probe(damaged));

        assert.equal(loaded, false);
        assert.ok(said.length >= 1 && said.every(window => window.message.length > 0), `the engine said ${JSON.stringify(said)}`);
        assert.notEqual(saysOfStart(session, `${PROBE_DIRECTORY}/Probe.pen`), null);

        await assertStillWorks();
    });

    it('refuses a program that is wrong further on, and the operator is told to install the application again', async () => {
        for( const [part, behind] of [
            ['the application', '.\\Capture.ent.mgf'],
            ['the dictionary', 'Signature'],
            ['the forms', 'IDS0_EDT'],
            ['the question texts', '<p>A photograph of the house</p>']
        ] ) {
            const { loaded, said } = await open(probe(penWithUnknownText(behind)));

            assert.equal(loaded, false, part);
            assert.ok(said.length > 0, `the engine does not say what is wrong with ${part}`);
            assert.match(explainLoadProblem(said[0].message)?.text ?? said[0].message, /Install the application again; if it still does not open, ask for a new copy of it\.$/, part);
        }

        await assertStillWorks();
    });

    it('says that the compiled application is missing when only the sources were installed', async () => {
        // what CSPro Designer keeps: the PFF names the .ent, and nobody published the .pen
        const sources = readFolder(path.join(fixturesDirectory, 'Capture')).filter(file => !/\.pen$/i.test(file.path));
        const pff = sources.find(file => /\.pff$/i.test(file.path));

        pff.data = text(new TextDecoder().decode(pff.data).replace('Capture.pen', 'Capture.ent'));

        await library.installFiles('Sources', sources);

        assert.equal(session.exists(`${APPLICATIONS}/Sources/Capture.ent`), true);
        assert.match(session.readTextFile(`${APPLICATIONS}/Sources/Capture.pff`), /^Application=\.\\Capture\.ent\r?$/m);

        // the engine looks for the .pen of that name
        const said = await refuses(`${APPLICATIONS}/Sources/Capture.pff`);

        assert.equal(SAYS.notFound.exec(said)?.[1], `${APPLICATIONS}/Sources/Capture.pen`);

        // the same when the PFF names a .pen that is not there
        assert.equal(SAYS.notFound.exec(await refuses(probe(null)))?.[1], `${PROBE_DIRECTORY}/Probe.pen`);
    });

    it('refuses JavaScript that was kept as bytecode only', async () => {
        assert.match(await refuses(probe(penWithBytecodeOnly())), SAYS.bytecodeOnly);
    });

    it('is explained by the page in words that help the operator', async () => {
        // they name the versions that can be run ...
        const older = await refuses(probe(penWith({ stored: 760001, version: 7.6 })));
        const newer = await refuses(probe(penWith({ version: 8.2 })));
        const newerFormat = await refuses(probe(penWith({ stored: own.number + 1 })));

        assert.match(explainLoadProblem(older).text,
                     /^This application was compiled by CSPro 7\.6, which is too old: this CSEntry Web runs applications compiled by CSPro 7\.7 up to 8\.1\. /);
        assert.match(explainLoadProblem(newer).text,
                     /^This application was compiled by CSPro 8\.2; this CSEntry Web runs applications compiled by CSPro 7\.7 up to 8\.1\. /);
        assert.match(explainLoadProblem(newerFormat).text, /^This application was compiled by a newer CSPro than this CSEntry Web can run\. /);

        // ... or what is missing: to install the same application again would not help
        const missing = await refuses(probe(null));
        const bytecode = await refuses(probe(penWithBytecodeOnly()));

        assert.match(explainLoadProblem(missing).text,
                     /^The compiled program of this application, Probe\.pen, is not on this device\. CSEntry Web runs compiled applications only\. /);
        assert.match(explainLoadProblem(bytecode).text,
                     /^This application keeps its JavaScript only as bytecode .+ It has to be compiled again with its scripts kept /);

        // ... and only a newer CSEntry Web can help with an application that is newer
        assert.deepEqual([older, newer, newerFormat, missing, bytecode].map(said => explainLoadProblem(said).needsNewerEngine), [false, true, true, false, false]);

        // (anything else that the engine says stays as it is)
        assert.equal(explainLoadProblem('Enter a value from 1 to 9.'), null);
        assert.equal(explainLoadProblem(undefined), null);
    });
});


describe('The question texts as CSPro 7.7 wrote them', { skip, timeout: 60000 }, () => {
    // The engine reads them when an application of CSPro 7.7 opens, also when it has none. There is no such .pen
    // here; but the file from which they are compiled (.qsf) has the same text, and the same code reads it for the
    // pages of an application (CS.Application.getQuestionText).
    const QUESTION_TEXTS = [
        '---', 'fileType: Question Text', 'version: CSPro 7.7',
        'languages:', '  - name: EN', '    label: English', '  - name: FR', '    label: Français',
        'styles:', '  - name: Normal', '    className: normal', '    css: |', '      font-family: Arial;font-size: 16px;',
        'questions:',
        '  - name: SURVEY_DICT.AGE', '    conditions:',
        '      - logic: SEX = 1', '        questionText:', '          EN: |', '            <p>How old is he?</p>',
        '          FR: |', '            <p>Quel est son âge ?</p>',
        '      - questionText:', '          EN: |', '            <p>How old is ~~NAME~~?</p>',
        '  - name: SURVEY_DICT.SEX', '    conditions:', '      - questionText:', '          EN: <p>Male or female</p>',
        '...', ''
    ];

    let engine, readTexts;

    before(async () => {
        engine = await openEngine();

        // (the operator allows the page to use the functions of CSPro)
        const ID_YES = 6;

        engine.ui.answers.modalDialog = () => ID_YES;

        const page = engine.browser.openPage('http://localhost/e/test/page.html');

        page.run('var CS = new CSProActionInvoker();');

        readTexts = async content => {
            engine.session.writeFile('/tmp/questions.qsf', text(content));

            return JSON.parse(await page.run(`CS.Application.getQuestionTextAsync({ path: '/tmp/questions.qsf' }).then(JSON.stringify)`));
        };
    });

    afterEach(() => engine.assertNoFailures());

    after(async () => {
        await engine?.session.close();
    });

    it('are read, with their languages, styles and conditions', async () => {
        for( const lineEnd of ['\n', '\r\n'] ) {
            const { languages, styles, questions } = await readTexts(QUESTION_TEXTS.join(lineEnd));

            assert.deepEqual(languages, [{ name: 'EN', label: 'English' }, { name: 'FR', label: 'Français' }]);
            assert.deepEqual(styles.map(({ name, css }) => [name, css.trim()]), [['Normal', 'font-family: Arial;font-size: 16px;']]);

            const read = questions.map(({ dictionary, name, conditions }) =>
                [dictionary, name, ...conditions.map(({ logic, texts }) => [logic ?? 'always', ...texts.map(({ language, html }) => `${language} ${html.trim()}`)])]);

            assert.deepEqual(read, [
                ['SURVEY_DICT', 'AGE', ['SEX = 1', 'EN <p>How old is he?</p>', 'FR <p>Quel est son âge ?</p>'], ['always', 'EN <p>How old is ~~NAME~~?</p>']],
                ['SURVEY_DICT', 'SEX', ['always', 'EN <p>Male or female</p>']]
            ]);
        }
    });

    it('are read when there are none', async () => {
        const [start, end] = [QUESTION_TEXTS.indexOf('questions:'), QUESTION_TEXTS.length];
        const { languages, questions } = await readTexts([...QUESTION_TEXTS.slice(0, start), 'questions:', '  []', ...QUESTION_TEXTS.slice(end - 2)].join('\n'));

        assert.deepEqual([languages.length, questions], [2, []]);
    });

    it('are an error when they are none or are damaged, and the engine goes on', async () => {
        const good = QUESTION_TEXTS.join('\n');

        for( const damaged of ['', '<html><body>Not found</body></html>', 'questions: [', good.replace('  - name: FR', '  - nam: FR'),
                               good.replace('      - logic: SEX = 1', '      - logic: [SEX')] )
            await assert.rejects(readTexts(damaged), /Error reading question text: /, `the file is ${JSON.stringify(damaged)}`);

        assert.equal(( await readTexts(good) ).questions.length, 2);
    });
});
