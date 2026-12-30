// An application that updates itself: its logic calls syncapp, and the engine gets a newer version of the
// application from CSWeb (wasm/src/CompiledApplications.cpp says what is added to the engine's own way).
//
// The application is test/fixtures/Sync, and the server a small one of the tests that answers what CSWeb
// answers when an application is asked for.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';

import { packBzip2, unpackBzip2 } from './helpers/bzip2.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { makeProgram } from './helpers/programs.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where } from './helpers/session.mjs';
import { writeZip } from './helpers/zip.mjs';

const DIRECTORY = '/CSPro/csentry/Sync';
const YES = 6;
const DAY = 24 * 60 * 60 * 1000;

const files = isEngineBuilt() ? readFolder(path.join(repositoryDirectory, 'test', 'fixtures', 'Sync')) : [];
const contentOf = name => new Uint8Array(files.find(file => file.path === name).data);
const bytesOf = text => new TextEncoder().encode(text);
const md5 = bytes => crypto.createHash('md5').update(bytes).digest('hex').toUpperCase();

/** The program of the fixture with another label: a new version of it that runs just as well. */
function newVersionOf(program) {
    const content = Buffer.from(unpackBzip2(program));
    const place = content.indexOf('Sync (functions');

    assert.ok(place > 0, 'the program has its label');
    content.write('SYNC (functions', place);

    return packBzip2(content);
}

/** The files of a deployed application, with the specification that names what is in each. */
function packageOf(program, { villages, buildTime, others = [] }) {
    const content = [
        { path: 'Sync.pen', data: program },
        { path: 'Sync.pff', data: contentOf('Sync.pff') },
        { path: 'villages.csv', data: bytesOf(villages) },
        ...others
    ];

    const specification = {
        software: 'CSPro', version: 8.1, fileType: 'deployment', name: 'Sync', description: 'Sync', buildTime, dictionaries: [],
        files: content.map(file => ({ path: file.path, signature: md5(file.data) }))
    };

    return [...content, { path: 'package.json', data: bytesOf(JSON.stringify(specification, null, 2)) }];
}

const old = { villages: 'code,name\n1,first\n', buildTime: '2026-12-01T00:00:00Z' };
const newer = { villages: 'code,name\n1,second\n', buildTime: '2026-12-10T00:00:00Z' };

/** What CSWeb answers to syncconnect and syncapp. */
async function startCSWeb(newPackage, { modified } = { }) {
    const server = http.createServer((request, response) => {
        const json = value => {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(value));
        };

        request.resume();

        switch( request.url ) {
            case '/api/token':
                return json({ credentials: { access_token: 'A', expires_in: 3600, token_type: 'Bearer', scope: null, refresh_token: 'R' },
                              user: { id: '7', roleName: 'Standard User' } });

            case '/api/server':
                return json({ deviceId: 'pretend', apiVersion: 3 });

            case '/api/apps/Sync': {
                const zip = Buffer.from(writeZip(newPackage.map(file => ({ ...file, modified }))));

                response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) });
                return response.end(zip);
            }

            default:
                response.writeHead(404);
                return response.end();
        }
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}/api`,
        close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); }
    };
}

/** An engine that has the old version of the application, and what the operator sees while it updates itself. */
async function openOldVersion(t) {
    const ui = createRecordingUi();
    const { session, library } = await openSession({ ui });
    const browser = new PretendBrowser(session);
    const messages = [];
    const started = [];

    t.after(() => session.close());

    // (a page may only run logic when the operator allows it)
    ui.answers.modalDialog = () => YES;

    ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
        if( payload.name === 'errmsg' )
            messages.push(input.message);

        return { index: input.buttons?.[0]?.index };
    });

    ui.answers['notify:blockingDialog'] = payload => { messages.push(payload.message); };
    ui.answers['notify:execPff'] = payload => { started.push(payload); };

    await library.installFiles('Sync', packageOf(contentOf('Sync.pen'), old));

    return {
        session, library, messages, started,

        /** Opens the application and lets its logic call syncapp; what the function gives. */
        update: async url => {
            await session.command('initApplication', `${DIRECTORY}/Sync.pff`);
            await session.command('start');

            const view = browser.openPage(currentField(session.engine.getCurrentPage()).questionTextUrl);

            view.run('var CS = new CSProActionInvoker();');

            return view.run(`CS.Logic.evalAsync({ logic: ${JSON.stringify(`UpdateFrom("${url}");`)} })`).then(value => value, error => error);
        },

        program: () => md5(session.readFile(`${DIRECTORY}/Sync.pen`)),
        villages: () => session.readTextFile(`${DIRECTORY}/villages.csv`)
    };
}

describe('An application that updates itself with syncapp', { skip: !isEngineBuilt() && 'the engine has not been built' }, () => {
    const program = isEngineBuilt() ? contentOf('Sync.pen') : null;

    it('starts again with the new version, also when that was compiled before this device got the old one', async t => {
        const next = newVersionOf(program);

        for( const [when, modified] of [['yesterday', new Date(Date.now() - DAY)], ['tomorrow', new Date(Date.now() + DAY)]] ) {
            const device = await openOldVersion(t);
            const csweb = await startCSWeb(packageOf(next, newer), { modified });

            t.after(csweb.close);

            await device.update(csweb.url);

            assert.equal(device.program(), md5(next), when);
            assert.equal(device.villages(), newer.villages, when);
            assert.equal(JSON.stringify(device.started).includes('Sync.pff'), true, `${when}: ${JSON.stringify(device.started)}`);
        }
    });

    it('goes on with its version when this engine does not run the new one, and says why', async t => {
        const device = await openOldVersion(t);
        const csweb = await startCSWeb(packageOf(makeProgram('from the future', { serializer: 990001, version: 9.9 }), newer));

        t.after(csweb.close);

        assert.equal(await device.update(csweb.url), 0);

        assert.deepEqual(device.messages, [
            'Synchronization error: The new version of Sync was not installed, because this version of CSEntry does not run it. ' +
            'This application was created using version 9.9. You cannot run this file on this older version of CSPro (8.1).'
        ]);

        // nothing of the new version is there, so the next syncapp asks for it again
        assert.equal(device.program(), md5(program));
        assert.equal(device.villages(), old.villages);
        assert.equal(JSON.parse(device.session.readTextFile(`${DIRECTORY}/package.json`)).buildTime, old.buildTime);
        assert.deepEqual(device.started, []);

        await device.session.command('closeApplication');
        await device.session.command('initApplication', `${DIRECTORY}/Sync.pff`);
        assert.equal(await device.session.command('start'), true);
        assert.equal(where(device.session.engine.getCurrentPage()), 'SYNC_ID[1]');
    });

    it('gets a new version that has a program for something else, which this engine does not run', async t => {
        const device = await openOldVersion(t);
        const next = newVersionOf(program);
        const csweb = await startCSWeb(packageOf(next, { ...newer, others: [{ path: 'Tablets.pen', data: makeProgram('for a newer CSEntry', { serializer: 990001, version: 9.9 }) }] }));

        t.after(csweb.close);

        await device.update(csweb.url);

        assert.equal(device.program(), md5(next));
        assert.equal(device.session.exists(`${DIRECTORY}/Tablets.pen`), true);
    });

    it('is renewed by the start page afterwards, with the files that it had renewed itself', async t => {
        const device = await openOldVersion(t);
        const csweb = await startCSWeb(packageOf(newVersionOf(program), newer));

        t.after(csweb.close);

        await device.update(csweb.url);
        await device.session.command('closeApplication');
        assert.equal(device.villages(), newer.villages);

        // (removing the application would lose no more than the data file)
        assert.deepEqual(device.library.dataFiles('Sync').map(file => file.relativePath).filter(name => !/\.csdb$/.test(name)), []);

        const latest = { villages: 'code,name\n1,third\n', buildTime: '2026-12-20T00:00:00Z' };
        const result = await device.library.installFiles('Sync', packageOf(program, latest));

        assert.deepEqual(result.kept, []);
        assert.equal(device.villages(), latest.villages);

        // what somebody has changed on this device since then stays, as with every update
        device.session.writeFile(`${DIRECTORY}/villages.csv`, 'code,name\n1,first\n2,written here\n');
        assert.deepEqual(device.library.dataFiles('Sync').map(file => file.relativePath).filter(name => !/\.csdb$/.test(name)), ['villages.csv']);

        const again = await device.library.installFiles('Sync', packageOf(program, { villages: 'code,name\n1,fourth\n', buildTime: '2026-12-24T00:00:00Z' }));

        assert.deepEqual(again.kept, ['villages.csv']);
        assert.equal(device.villages(), 'code,name\n1,first\n2,written here\n');
    });
});
