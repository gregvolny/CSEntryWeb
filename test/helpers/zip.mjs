// Writes a .zip archive, for the tests of the reader (web/engine/zip.js), also in the ways in which other
// programs write them.

import zlib from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
    for( let k = 0; k < 8; ++k )
        n = ( n & 1 ) ? ( 0xEDB88320 ^ ( n >>> 1 ) ) : ( n >>> 1 );

    return n >>> 0;
});

function crc32(bytes) {
    let crc = 0xFFFFFFFF;

    for( const byte of bytes )
        crc = crcTable[( crc ^ byte ) & 0xFF] ^ ( crc >>> 8 );

    return ( crc ^ 0xFFFFFFFF ) >>> 0;
}

const NAME_IS_UTF8 = 0x0800;
const SIZES_FOLLOW = 0x0008;

/** The field with numbers of 64 bits. */
function largeNumbers(...numbers) {
    const field = Buffer.alloc(4 + 8 * numbers.length);

    field.writeUInt16LE(0x0001, 0);
    field.writeUInt16LE(8 * numbers.length, 2);
    numbers.forEach((number, index) => field.writeBigUInt64LE(BigInt(number), 4 + 8 * index));

    return field;
}

/**
 * @param {Array<object>} entries
 *        path; data: the contents, or none for a folder; compress: whether they are compressed;
 *        name: the bytes of the name, when they are others than those of the path in UTF-8 (the archive
 *        does not say then what they are); flags: added to those that the entry has; method: another one than
 *        it has; streamed: whether the sizes come only after the contents, as from a program that did not know
 *        them before; large: whether the sizes are in the field for the large ones; modified: a Date, when the
 *        file was changed the last time (the archive does not say it otherwise)
 * @param {object} [options] comment: at the end; large: whether the end is the one of a large archive
 * @returns {Uint8Array}
 */
export function writeZip(entries, { comment = '', large = false } = { }) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for( const entry of entries ) {
        const name = Buffer.from(entry.name ?? Buffer.from(entry.path, 'utf8'));
        const data = Buffer.from(entry.data ?? []);
        const compress = entry.compress ?? ( data.length > 0 );
        const stored = compress ? zlib.deflateRawSync(data) : data;
        const checksum = crc32(data);

        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(( entry.name ? 0 : NAME_IS_UTF8 ) | ( entry.streamed ? SIZES_FOLLOW : 0 ) | ( entry.flags ?? 0 ), 6);
        header.writeUInt16LE(entry.method ?? ( compress ? 8 : 0 ), 8);

        if( entry.modified ) {
            const time = entry.modified;

            header.writeUInt16LE(( time.getHours() << 11 ) | ( time.getMinutes() << 5 ) | ( time.getSeconds() >> 1 ), 10);
            header.writeUInt16LE(( ( time.getFullYear() - 1980 ) << 9 ) | ( ( time.getMonth() + 1 ) << 5 ) | time.getDate(), 12);
        }

        header.writeUInt32LE(checksum, 14);
        header.writeUInt32LE(entry.large ? 0xFFFFFFFF : stored.length, 18);
        header.writeUInt32LE(entry.large ? 0xFFFFFFFF : data.length, 22);
        header.writeUInt16LE(name.length, 26);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        header.copy(central, 8, 6, 30);                  // flags ... lengths of the name and of the extra field
        central.writeUInt32LE(entry.large ? 0xFFFFFFFF : offset, 42);

        const localExtra = entry.large ? largeNumbers(data.length, stored.length) : Buffer.alloc(0);
        const centralExtra = entry.large ? largeNumbers(data.length, stored.length, offset) : Buffer.alloc(0);
        const descriptor = Buffer.alloc(entry.streamed ? 16 : 0);

        header.writeUInt16LE(localExtra.length, 28);
        central.writeUInt16LE(centralExtra.length, 30);

        if( entry.streamed ) {
            header.fill(0, 14, 26);
            descriptor.writeUInt32LE(0x08074b50, 0);
            descriptor.writeUInt32LE(checksum, 4);
            descriptor.writeUInt32LE(stored.length, 8);
            descriptor.writeUInt32LE(data.length, 12);
        }

        localParts.push(header, name, localExtra, stored, descriptor);
        centralParts.push(central, name, centralExtra);
        offset += header.length + name.length + localExtra.length + stored.length + descriptor.length;
    }

    const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
    const text = Buffer.from(comment, 'utf8');
    const end = Buffer.alloc(22);

    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(large ? 0xFFFF : entries.length, 8);
    end.writeUInt16LE(large ? 0xFFFF : entries.length, 10);
    end.writeUInt32LE(large ? 0xFFFFFFFF : centralSize, 12);
    end.writeUInt32LE(large ? 0xFFFFFFFF : offset, 16);
    end.writeUInt16LE(text.length, 20);

    const largeEnd = Buffer.alloc(large ? 56 + 20 : 0);

    if( large ) {
        largeEnd.writeUInt32LE(0x06064b50, 0);
        largeEnd.writeBigUInt64LE(44n, 4);
        largeEnd.writeUInt16LE(45, 12);
        largeEnd.writeUInt16LE(45, 14);
        largeEnd.writeBigUInt64LE(BigInt(entries.length), 24);
        largeEnd.writeBigUInt64LE(BigInt(entries.length), 32);
        largeEnd.writeBigUInt64LE(BigInt(centralSize), 40);
        largeEnd.writeBigUInt64LE(BigInt(offset), 48);

        // where that is
        largeEnd.writeUInt32LE(0x07064b50, 56);
        largeEnd.writeBigUInt64LE(BigInt(offset + centralSize), 64);
        largeEnd.writeUInt32LE(1, 72);
    }

    return new Uint8Array(Buffer.concat([...localParts, ...centralParts, largeEnd, end, text]));
}
