// Cases of many levels, and of independent levels, at the engine itself: applications that enter their cases themselves.
//
// They are applications of CSPro-DS (ds/tests/independent-levels), which its own tests run with CSEntry on Windows:
//
//   Deep20      a dictionary with twenty levels, in three variants: Plain has no independent level; in IL the levels 3, 6, 11,
//               16 and 20 are independent; in AllIL all of them are (twenty/Deep20Entry_*.ent)
//   MainEntry   a frame of clusters; the households, an independent level; and their members, a level below
//               (main/entry/MainEntryStreams.ent.apc; the parameter of the start file chooses what the application does)
//
// Logic gives each field its value and writes down what it sees: each procedure with its level, the keys, the case that is
// open, the messages of the system. The files of test/fixtures/<name>/expected (see helpers/recorded-runs.mjs) are what CSEntry
// on Windows, version 8.1.6, wrote with the same start files, and the cases that it stored. The engine of the browser has to
// write the same, line by line: that is all that these tests look at.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { caseLines } from './helpers/case-lines.mjs';
import { Operator } from './helpers/entry.mjs';
import { CASES, comparable, START, startFileOf } from './helpers/recorded-runs.mjs';
import { isEngineBuilt, repositoryDirectory } from './helpers/session.mjs';

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };

/**
 * Opens the application with a start file, and enters or changes the cases that it names, as the page does. Nobody is there to
 * enter anything: a case that waits at a field, and a question, are lines that no file of expected ones has.
 * @returns {Promise<string[]>} what the application wrote to results.txt
 */
async function run(operator, startFile) {
    const { session, engine } = operator;
    const lines = [];

    session.writeFile(operator.file('Run.pff'), startFile);
    assert.equal(await session.command('initApplication', operator.file('Run.pff')), true, 'the application does not open');

    const start = engine.queryPffStartMode();
    const { autoAdd } = engine.getApplicationInfo();

    for( let goesOn = true; goesOn; ) {
        const began = await ( start.action === 'modify' ? session.command('modifyCase', start.position) :
                              start.levelIndex > 0 ? session.command('startAtLevel', start.levelIndex) : session.command('start') );

        if( !began || operator.at )
            lines.push(operator.at ? `the case waits at ${operator.at}` : `no case begins (${JSON.stringify(start)})`);

        goesOn = began && !operator.at && start.action === 'add' && autoAdd && engine.getStopCode() === 0;
        await session.command('onStop');
    }

    lines.push(...operator.questions().map(question => `the operator is asked: ${question}`));
    await session.command('closeApplication');

    const results = operator.file('results.txt');

    if( session.exists(results) ) {
        lines.unshift(...session.readTextFile(results).replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/));
        session.remove(results);
    }

    return lines;
}

/** Runs the start files that a file of expected lines names, one after the other, and compares what comes of them with it. */
async function same(t, name, runs) {
    const expected = fs.readFileSync(path.join(repositoryDirectory, 'test', 'fixtures', name, 'expected', `${runs}.txt`), 'utf8').trimEnd().split(/\r?\n/);
    const operator = await Operator.open(t, name, { opens: false });
    const dataFile = `${name} Data.csdb`;
    const lines = [];

    for( const line of expected.filter(line => line.startsWith(START)) )
        lines.push(line, ...await run(operator, startFileOf(line, dataFile)));

    lines.push(CASES, ...await caseLines(operator.session.readFile(operator.file(dataFile))));

    assert.deepEqual(comparable(lines), expected);
}


describe('A dictionary with twenty levels', needsTheEngine, () => {
    it('a case has nodes on all of them', t => same(t, 'Deep20', 'Plain'));
    it('a case starts at each level that is independent, and has the levels down to the next one', t => same(t, 'Deep20', 'IL'));
    it('all levels are independent: each case has one level', t => same(t, 'Deep20', 'AllIL'));
});

describe('A frame, and households as cases of their own', needsTheEngine, () => {
    it('cases of both levels are in one file, and are changed; logic cannot move out of a case', t => same(t, 'MainEntry', 'cases'));
    it('notes belong to the fields of the case', t => same(t, 'MainEntry', 'notes'));
    it('logic ends a case at its head, and in the middle', t => same(t, 'MainEntry', 'ends'));

    // (the procedures of the application run once, and a counter that they begin goes on from case to case)
    it('households are added one after the other in one session', t => same(t, 'MainEntry', 'one-after-the-other'));
});
