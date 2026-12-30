// Reading .zip archives, as the programs that people have write them (web/engine/zip.js).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readZip, ZipError } from '../web/engine/zip.js';
import { writeZip } from './helpers/zip.mjs';

const text = value => new TextEncoder().encode(value);
const PFF = text('[Run Information]\r\nVersion=CSPro 8.0\r\nAppType=Entry\r\n');
const LARGE = text('0123456789'.repeat(5000));

/** The bytes of a name in which some characters are given as numbers. */
const bytesOf = (...parts) => Uint8Array.from(parts.flatMap(part => ( typeof part === 'number' ) ? [part] : [...text(part)]));

describe('.zip archives', () => {
    it('reads stored and compressed files, and leaves folders out', async () => {
        const archive = writeZip([
            { path: 'Survey/' },
            { path: 'Survey\\Data\\' },
            { path: 'Survey/Survey.pff', data: PFF, compress: false },
            { path: 'Survey/données/große.txt', data: LARGE, compress: true },
            { path: 'Survey/empty.dat', data: new Uint8Array(0) }
        ]);

        // (from a file that the operator chose, and from bytes)
        for( const source of [archive, archive.slice().buffer, new Blob([archive])] ) {
            const files = await readZip(source);

            assert.deepEqual(files.map(file => file.path), ['Survey/Survey.pff', 'Survey/données/große.txt', 'Survey/empty.dat']);
            assert.deepEqual(files[0].data, PFF);
            assert.deepEqual(files[1].data, LARGE);
            assert.equal(files[2].data.length, 0);
        }
    });

    it('reads what other programs write: sizes after the contents, the fields of large archives, a comment', async () => {
        const entries = [{ path: 'Survey.pff', data: PFF }, { path: 'Data/large.txt', data: LARGE }, { path: 'Data/stored.txt', data: LARGE, compress: false }];

        for( const archive of [
            writeZip(entries.map(entry => ({ ...entry, streamed: true }))),
            writeZip(entries.map(entry => ({ ...entry, large: true }))),
            writeZip(entries, { large: true }),
            writeZip(entries.map(entry => ({ ...entry, large: true, streamed: true })), { large: true, comment: 'made by a program' }),
            writeZip(entries, { comment: `with a long comment ${'.'.repeat(60000)}` })
        ] ) {
            const files = await readZip(archive);

            assert.deepEqual(files.map(file => file.path), entries.map(entry => entry.path));
            assert.ok(files.every((file, index) => Buffer.from(file.data).equals(entries[index].data)));
        }
    });

    it('reads an archive with as many files as the format has numbers for', async () => {
        const files = await readZip(writeZip(Array.from({ length: 65535 }, (_, index) => ({ path: `${index}.txt` }))));

        assert.equal(files.length, 65535);
        assert.equal(files.at(-1).path, '65534.txt');
    });

    it('reads names with the characters of MS-DOS, which Windows writes, and names in UTF-8 of which the archive does not say so', async () => {
        const files = await readZip(writeZip([
            { name: bytesOf('Enqu', 0x88, 'te 1/Donn', 0x82, 'es/R', 0x82, 'gion n', 0xA7, ' 1.txt'), data: PFF },
            { name: bytesOf('Pesquisa/Regi', 0xC6, 'o.dat'), data: PFF },
            { name: text('Enquête 1/Données/Région nº 2.txt'), data: PFF }
        ]));

        assert.deepEqual(files.map(file => file.path), ['Enquête 1/Données/Région nº 1.txt', 'Pesquisa/Região.dat', 'Enquête 1/Données/Région nº 2.txt']);
    });

    it('refuses what is not an archive, and an archive that is cut off', async () => {
        await assert.rejects(readZip(text('this is not an archive')), { name: 'ZipError', message: 'This file is not a .zip archive.' });
        await assert.rejects(readZip(new Uint8Array(0)), { message: 'This file is not a .zip archive.' });
        await assert.rejects(readZip('Survey.zip'), ZipError);

        const archive = writeZip([{ path: 'a.txt', data: text('hello hello hello hello') }, { path: 'b.txt', data: LARGE }]);

        for( let length = 0; length < archive.length; length += 7 )
            await assert.rejects(readZip(archive.subarray(0, length)), ZipError, `${length} bytes`);

        // (its beginning is missing: the list is there, but the files are not where it says)
        await assert.rejects(readZip(archive.subarray(20)), { name: 'ZipError', message: /^The archive is damaged/ });
    });

    it('refuses an archive in which a file was damaged on its way', async () => {
        for( const compress of [false, true] ) {
            const archive = writeZip([{ path: 'Survey.pff', data: PFF }, { path: 'Survey.pen', data: LARGE, compress }]);
            const start = Buffer.from(archive).indexOf('Survey.pen') + 'Survey.pen'.length;

            // one bit, at some places of the file
            for( const place of compress ? [10, 40, 60] : [0, 12345, LARGE.length - 1] ) {
                const damaged = archive.slice();

                damaged[start + place] ^= 0x04;

                await assert.rejects(readZip(damaged), { name: 'ZipError', message: /^The archive is damaged: Survey\.pen / }, `byte ${place}`);
            }
        }
    });

    it('refuses an archive that has more files than it says', async () => {
        const archive = writeZip([{ path: 'Survey.pff', data: PFF }, { path: 'Survey.pen', data: LARGE }, { path: 'Areas.txt', data: PFF }]);

        // (how many there are is said near its end: an application without its last file would be installed, and nobody would know)
        assert.equal(archive.at(-12), 3);
        archive[archive.length - 12] = 2;

        await assert.rejects(readZip(archive), { name: 'ZipError', message: /^The archive is damaged/ });
    });

    it('gives no contents that were not put in it, whichever byte of the archive is another one', async () => {
        const contents = [PFF, text('hello hello hello hello')];

        for( const large of [false, true] ) {
            const archive = writeZip(contents.map((data, index) => ({ path: `${index}.txt`, data, compress: index === 1, large })), { large });

            for( let place = 0; place < archive.length; ++place ) {
                for( const bits of [0x01, 0x10, 0xFF] ) {
                    const damaged = archive.slice();

                    damaged[place] ^= bits;

                    const files = await readZip(damaged).catch(error => {
                        assert.equal(error.name, 'ZipError', `byte ${place} of ${archive.length}: ${error.stack}`);
                        return [];
                    });

                    assert.ok(files.every(file => contents.some(content => Buffer.from(content).equals(file.data))), `byte ${place} of ${archive.length}`);
                }
            }
        }
    });

    it('refuses a file with a password, and one that is compressed in another way', async () => {
        await assert.rejects(readZip(writeZip([{ path: 'Survey.pff', data: PFF, flags: 0x0001 }])), { message: 'The archive is protected by a password (Survey.pff).' });
        await assert.rejects(readZip(writeZip([{ path: 'Survey.pff', data: PFF, method: 12 }])), { message: 'Survey.pff is compressed with a method that is not supported (12).' });
    });
});
