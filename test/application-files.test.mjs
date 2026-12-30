// What the files of an application say about it (web/engine/application-files.js): the start screen, the
// installer and the server go by that, so it has to be what the engine reads in the same files.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { decodeText, describeAppType, extensionOf, isSpecificationPath, normalizeRelativePath, parsePff, parseSpecification, readPff,
         resolvePffPath, resolvePffProgram } from '../web/engine/application-files.js';
import { isEngineBuilt, openSession, readFolder, repositoryDirectory } from './helpers/session.mjs';

const lines = (...all) => all.join('\r\n');

/** The bytes of a text as other programs save it. */
const encode = {
    utf8: text => new Uint8Array(Buffer.from(text, 'utf8')),
    utf8WithMark: text => new Uint8Array(Buffer.from(`\uFEFF${text}`, 'utf8')),
    utf16: text => new Uint8Array(Buffer.from(`\uFEFF${text}`, 'utf16le')),
    utf16BigEndian: text => new Uint8Array(Buffer.from(`\uFEFF${text}`, 'utf16le').swap16()),

    // (these characters have the same numbers in the characters of Windows for Western Europe)
    windows: text => new Uint8Array(Buffer.from(text, 'latin1'))
};

describe('the text of a file', () => {
    it('is read whatever program saved it', () => {
        const text = lines('[Run Information]', 'Description=Enquête nº 1: ação, niño');

        for( const [name, encoded] of Object.entries(encode) )
            assert.equal(decodeText(encoded(text)), text, name);

        // (characters that only Windows has: “ ” – €)
        assert.equal(decodeText(Uint8Array.from([0x93, 0x31, 0x94, 0x96, 0x80])), '“1”–€');
        assert.equal(decodeText(new Uint8Array(0)), '');
    });
});

describe('what a PFF says', () => {
    it('is the application, its name, and the files that it works with', () => {
        assert.deepEqual(parsePff(lines(
            '[Run Information]',
            'Version=CSPro 8.0',
            'AppType=Entry',
            '',
            '[DataEntryInit]',
            'StartMode=add;001',
            '',
            '[Files]',
            'Application=.\\Survey.ent',
            'InputData=.\\Survey.csdb',
            'InputData=..\\Data\\More.csdb|type=CSPro DB',
            'Paradata=.\\Survey.cslog',
            'SaveArray=.\\Survey.sva',
            'InputDict=.\\Survey.dcf',
            'OnExit=.\\Menu.pff',
            '',
            '[ExternalFiles]',
            '.OLD=.\\a comment.dat',
            'LOOKUP=.\\Lookup.dat',
            '',
            '[UserFiles]',
            'NOTES=.\\Notes.txt',
            '',
            '[Parameters]',
            'Description= A = B ',
            'Parameter=.\\nothing.txt'
        )), {
            appType: 'Entry', description: 'A = B', listing: 'Always', application: '.\\Survey.ent', onExit: '.\\Menu.pff',
            dataFiles: ['.\\Survey.csdb', '..\\Data\\More.csdb', '.\\Survey.cslog', '.\\Survey.sva', '.\\Lookup.dat', '.\\Notes.txt']
        });
    });

    it('starts at [Run Information], and nothing counts in a section that CSPro does not have', () => {
        const pff = parsePff(lines(
            'Description=before',
            '[Files]',
            'Application=.\\Before.ent',
            '[run information]',
            'apptype=entry',
            '[Comments]',
            'Description=of another program',
            'Application=.\\Other.ent',
            '[FILES]',
            'APPLICATION = .\\Survey.ent '
        ));

        assert.equal(pff.description, '');
        assert.equal(pff.application, '.\\Survey.ent');
        assert.equal(pff.appType, 'Entry');
    });

    it('is what comes last, when something is said twice; and a command counts in any section', () => {
        const pff = parsePff(lines(
            '[Run Information]', 'Description=First', 'ShowInApplicationListing=Always',
            '[DataEntryInit]', 'ShowInApplicationListing=Never', 'ShowInApplicationListing=hidden',
            '[Files]', 'Application=.\\First.ent', 'Application=.\\Second.ent', 'Description=Second'
        ));

        assert.equal(pff.listing, 'Hidden');
        assert.equal(pff.application, '.\\Second.ent');
        assert.equal(pff.description, 'Second');

        // (what CSPro does not know is what it takes without the command)
        assert.equal(parsePff(lines('[Run Information]', 'ShowInApplicationListing=Sometimes')).listing, 'Always');
    });

    it('can go on in the next line, and has comments', () => {
        const pff = parsePff(lines('[Run Information]', '.Description=a comment', 'Description=A survey &', 'of households\u2424in two lines', '[Files]', '.Application=.\\Comment.ent', 'Application=.\\Sur&', 'vey.ent', 'InputData='));

        assert.equal(pff.description, 'A survey of households\nin two lines');
        assert.equal(pff.application, '.\\Survey.ent');
        assert.deepEqual(pff.dataFiles, []);
    });

    it('has the program by its name, whatever AppType says', () => {
        const typeOf = (appType, application) => parsePff(lines('[Run Information]', `AppType=${appType}`, '[Files]', `Application=${application}`)).appType;

        assert.equal(typeOf('Entry', '.\\Survey.pen'), 'Entry');
        assert.equal(typeOf('Batch', '.\\Survey.ent'), 'Entry');
        assert.equal(typeOf('Entry', '.\\Edit.bch'), 'Batch');
        assert.equal(typeOf('Entry', '.\\Tables.xtb'), 'Tabulation');
        assert.equal(typeOf('sync', ''), 'Sync');
        assert.equal(typeOf('Pack', '.\\Survey.ent'), 'Pack');
        assert.equal(typeOf('View', '.\\Survey.ent'), 'View');
        assert.equal(typeOf('Something', ''), null);
        assert.equal(parsePff('').appType, 'Entry');
    });

    it('has the names that the engine reads, and the description that was meant, when nothing says that it is UTF-8', () => {
        const text = lines('[Run Information]', 'Description=Enquête', '[Files]', 'Application=.\\Enquête.ent', 'InputData=.\\Données.csdb');
        const pff = readPff(encode.utf8(text));

        assert.equal(pff.description, 'Enquête');
        assert.equal(pff.application, '.\\EnquÃªte.ent');
        assert.deepEqual(pff.dataFiles, ['.\\DonnÃ©es.csdb']);

        for( const encoded of [encode.utf8WithMark, encode.windows, encode.utf16, encode.utf16BigEndian] )
            assert.deepEqual(readPff(encoded(text)), parsePff(text));
    });

    it('names no data file for the address of a server', () => {
        const pff = parsePff(lines('[Run Information]', '[Files]', 'InputData=https://server.test/api|type=CSWeb', 'OutputData=C:\\Data\\Survey.csdb', '[ExternalFiles]', 'LOOKUP=csweb:LOOKUP'));

        assert.deepEqual(pff.dataFiles, ['C:\\Data\\Survey.csdb']);
    });

    it('is described for people', () => {
        for( const appType of ['Entry', 'Batch', 'Tabulation', 'Frequencies', 'Sync', 'ParadataConcatenate', 'Excel2CSPro', 'Deploy', 'View', null] )
            assert.match(describeAppType(appType), /^(data entry|frequencies|something unknown|(a|the) [a-z]+.*)$/i, String(appType));

        assert.equal(describeAppType('Compare'), 'the tool "Compare"');
    });
});

describe('the files that a PFF names', () => {
    const PFF_PATH = '/CSPro/csentry/Survey/Menu/Menu.pff';

    it('are found from its folder', () => {
        assert.equal(resolvePffPath(PFF_PATH, '.\\Data\\Survey.csdb'), '/CSPro/csentry/Survey/Menu/Data/Survey.csdb');
        assert.equal(resolvePffPath(PFF_PATH, 'Survey.csdb'), '/CSPro/csentry/Survey/Menu/Survey.csdb');
        assert.equal(resolvePffPath(PFF_PATH, '..\\..\\Data\\.\\Survey.csdb'), '/CSPro/csentry/Data/Survey.csdb');
        assert.equal(resolvePffPath(PFF_PATH, '../../../../../../Survey.csdb'), '/Survey.csdb');
        assert.equal(resolvePffPath(PFF_PATH, '/CSPro/csentry/Data/Survey.csdb'), '/CSPro/csentry/Data/Survey.csdb');
    });

    it('are the compiled program for an application', () => {
        const programOf = application => resolvePffProgram(PFF_PATH, parsePff(lines('[Run Information]', '[Files]', `Application=${application}`)));

        assert.equal(programOf('.\\Menu.ent'), '/CSPro/csentry/Survey/Menu/Menu.pen');
        assert.equal(programOf('..\\Household\\Household.PEN'), '/CSPro/csentry/Survey/Household/Household.PEN');
        assert.equal(programOf('.\\Edit.bch'), null);
        assert.equal(programOf(''), null);
    });

    it('are known by their extensions', () => {
        assert.equal(extensionOf('Data/Survey.CSDB'), 'csdb');
        assert.equal(extensionOf('Data.old/Survey'), '');
        assert.equal(extensionOf('Survey.'), '');
        assert.equal(extensionOf('.gitignore'), 'gitignore');
    });
});

describe('the specification of a deployment', () => {
    it('names the application, all its files, those that are only for the first installation, and what was in them (the MD5)', () => {
        const specification = parseSpecification(JSON.stringify({
            name: ' Popstan Census ', fileType: 'deployment',
            files: [{ path: 'Census.pff', signature: 'A1B2' }, { path: '.\\Data\\Areas.csdb', signature: 'c3d4', onlyOnFirstInstall: true }, { path: './Settings.txt', onlyOnFirstInstall: true },
                    { path: 'Other.txt', signature: 5, onlyOnFirstInstall: 'yes' }, { path: '..\\outside.txt', signature: 'E5F6', onlyOnFirstInstall: true }, { }, null, 'text']
        }));

        // (what leads out of the folder cannot be a file of the application)
        assert.deepEqual(specification, {
            name: 'Popstan Census', files: ['Census.pff', 'Data/Areas.csdb', 'Settings.txt', 'Other.txt'], onlyOnFirstInstall: ['Data/Areas.csdb', 'Settings.txt'],
            signatures: { 'census.pff': 'a1b2', 'data/areas.csdb': 'c3d4' }
        });
    });

    it('is not every file of that name', () => {
        for( const text of ['', '{ ', 'null', '[]', '{ "name": "a package of JavaScript", "version": "1.0.0" }', '{ "name": "a", "files": ["dist"] }', '{ "files": { } }'] )
            assert.equal(parseSpecification(text), null, text);

        assert.deepEqual(parseSpecification('{ "name": 5, "files": [{ "path": "a.pff" }] }'), { name: '', files: ['a.pff'], onlyOnFirstInstall: [], signatures: { } });
    });

    it('has one of two names', () => {
        assert.ok(isSpecificationPath('package.json') && isSpecificationPath('Survey/Package.CSDS'));
        assert.ok(!isSpecificationPath('packages.json') && !isSpecificationPath('package.json.txt') && !isSpecificationPath('package.json/readme.txt'));
    });
});

describe('a path inside the folder of an application', () => {
    it('is relative, and stays inside', () => {
        assert.equal(normalizeRelativePath('Menu\\Menu.pff'), 'Menu/Menu.pff');
        assert.equal(normalizeRelativePath('./a//b/./c.txt'), 'a/b/c.txt');
        assert.equal(normalizeRelativePath('/a/b'), 'a/b');

        for( const unusable of ['../outside.txt', 'a/../../outside.txt', 'a/..', 'C:\\Windows\\system.ini', 'a:b', '', '.', './/', 'a\0b', null, undefined, 5] )
            assert.equal(normalizeRelativePath(unusable), null, String(unusable));
    });

    it('has its accents in one piece, as Windows writes them', () => {
        assert.equal(normalizeRelativePath('Enque\u0302te/Re\u0301gion.txt'), 'Enqu\u00EAte/R\u00E9gion.txt');
    });
});

describe('the engine reads a PFF in the same way', { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 }, () => {
    const DIRECTORY = '/CSPro/csentry/Keep';
    let session, library;

    before(async () => {
        ({ session, library } = await openSession());
        await library.installFiles('Keep', readFolder(path.join(repositoryDirectory, 'test', 'fixtures', 'Keep')));
    });

    after(async () => {
        await session?.close();
    });

    const usual = lines('[Run Information]', 'Version=CSPro 8.0', 'AppType=Entry', 'Description=Enquête nº 1: ação', '', '[Files]', 'Application=.\\Keep.ent', 'InputData=.\\Données.csdb', 'OnExit=.\\Région.pff');

    // (it does not read UTF-16)
    const variants = {
        'in UTF-8, as CSPro writes it': encode.utf8WithMark(usual),
        'in UTF-8, without the mark': encode.utf8(usual),
        'with the characters of Windows': encode.windows(usual.replace('nº 1', '\u0093one\u0094 \u0096 \u0080').replace('Données', 'Donn\u0082es')),
        'with something before its start': encode.utf8(lines('Description=before', '[Files]', 'Application=.\\Before.ent', usual)),
        'with an unknown section': encode.utf8(lines('[Run Information]', '[Comments]', 'Description=of another program', 'Application=.\\Other.ent', '[Files]', 'Application=.\\Keep.pen', 'InputData=.\\unknown.csdb')),
        'with things said twice': encode.utf8(lines('[Run Information]', 'Description=First', 'Description=Second', '[Files]', 'Application=.\\First.ent', 'Application=.\\Keep.ent', 'InputData=.\\twice.csdb|type=CSProDB')),
        'with lines that go on, and comments': encode.utf8(lines('[Run Information]', 'Description=A survey &', 'of households', '.Description=a comment', '[Files]', 'Application=.\\Ke&', 'ep.ent', 'InputData=.\\Data\\lines.csdb')),
        'in small letters, and in another section': encode.utf8(lines('[run information]', 'apptype=entry', '[parameters]', 'application=.\\keep.ent', 'inputdata=.\\small.csdb', 'description=Small')),
        'with the application of the type after its type': encode.utf8(lines('[Run Information]', 'AppType=Batch', '[Files]', 'Application=.\\Keep.ent', 'InputData=.\\type.csdb'))
    };

    for( const [name, bytes] of Object.entries(variants) ) {
        it(name, async () => {
            const pffPath = `${DIRECTORY}/Variant.pff`;
            const pff = readPff(bytes);

            session.removeWhole(session.list(DIRECTORY).filter(file => file.endsWith('.csdb')).map(file => `${DIRECTORY}/${file}`));
            session.writeFile(pffPath, bytes);

            assert.equal(pff.appType, 'Entry');
            assert.equal(await session.command('initApplication', pffPath), true);

            const info = session.engine.getApplicationInfo();

            // (the engine shows the description with the characters that it has read)
            const description = parsePff(new TextDecoder(( bytes[0] === 0xEF ) ? 'utf-8' : 'windows-1252').decode(bytes)).description;

            assert.equal(info.description, description || 'Variant');
            assert.equal(info.applicationPath.replace(/\.ent$/i, '.pen').toLowerCase(), resolvePffProgram(pffPath, pff).toLowerCase());
            assert.equal(info.onExitPffPath, pff.onExit === '' ? '' : resolvePffPath(pffPath, pff.onExit));

            assert.equal(await session.command('closeApplication'), true);

            // (the engine has made the data file)
            assert.equal(pff.dataFiles.length, 1);
            assert.equal(session.exists(resolvePffPath(pffPath, pff.dataFiles[0])), true, `${pff.dataFiles[0]} among ${session.list(DIRECTORY).join(', ')}`);
        });
    }
});
