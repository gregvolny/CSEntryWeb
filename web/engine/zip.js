/**
 * Reads a .zip archive: enough of the format for an application that somebody zipped (stored and
 * deflated entries, whatever program wrote them). Encrypted archives are refused. What does not have
 * the checksum that the archive gives for it is refused too, so that a program that was damaged on its
 * way is not installed.
 *
 *     const entries = await readZip(blobOrBytes);      // [{ path: 'Folder/File.pff', data: Uint8Array }]
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

// What is too large for the fields of the format is elsewhere, in fields of 64 bits (ZIP64), and these
// have the largest number then. Some programs write small archives that way too.
const LARGE_END_LOCATOR = 0x07064b50;
const LARGE_END_OF_CENTRAL_DIRECTORY = 0x06064b50;
const LARGE_SIZES = 0x0001;
const ELSEWHERE_16 = 0xFFFF;
const ELSEWHERE_32 = 0xFFFFFFFF;

/** The characters 128 to 255 of MS-DOS in Western Europe: Windows writes the names of the files with them. */
const CODE_PAGE_850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0';

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
    for( let bit = 0; bit < 8; ++bit )
        value = ( value & 1 ) ? ( ( value >>> 1 ) ^ 0xEDB88320 ) : ( value >>> 1 );

    return value;
});

export class ZipError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ZipError';
    }
}

/**
 * @param {Uint8Array|ArrayBuffer|Blob} source
 * @returns {Promise<Array<{ path: string, data: Uint8Array }>>} the files (directories are left out)
 */
export async function readZip(source) {
    const bytes = await toBytes(source);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const { entryCount, directorySize, directoryOffset } = readEnd(view);

    if( directoryOffset + directorySize > bytes.length )
        throw new ZipError('The archive is damaged: its list of files is incomplete.');

    const entries = [];
    let offset = directoryOffset;

    for( let i = 0; i < entryCount; ++i ) {
        if( offset + 46 > bytes.length || view.getUint32(offset, true) !== CENTRAL_DIRECTORY_ENTRY )
            throw new ZipError('The archive is damaged: its list of files cannot be read.');

        const flags = view.getUint16(offset + 8, true);
        const method = view.getUint16(offset + 10, true);
        const checksum = view.getUint32(offset + 16, true);
        const nameLength = view.getUint16(offset + 28, true);
        const extraLength = view.getUint16(offset + 30, true);
        const commentLength = view.getUint16(offset + 32, true);

        const next = offset + 46 + nameLength + extraLength + commentLength;

        if( next > bytes.length )
            throw new ZipError('The archive is damaged: its list of files cannot be read.');

        const path = decodeName(bytes.subarray(offset + 46, offset + 46 + nameLength), ( flags & 0x0800 ) !== 0);

        const [size, compressedSize, localHeaderOffset] = readSizes(view, [offset + 24, offset + 20, offset + 42],
                                                                    offset + 46 + nameLength, extraLength);

        offset = next;

        // a directory
        if( path.endsWith('/') || path.endsWith('\\') )
            continue;

        if( flags & 0x0001 )
            throw new ZipError(`The archive is protected by a password (${path}).`);

        entries.push({ path, method, checksum, compressedSize, size, localHeaderOffset });
    }

    // (an application must not be installed without the files that were not counted)
    if( offset + 4 <= bytes.length && view.getUint32(offset, true) === CENTRAL_DIRECTORY_ENTRY )
        throw new ZipError('The archive is damaged: it has more files than it says.');

    const files = [];

    for( const entry of entries ) {
        const header = entry.localHeaderOffset;

        if( header + 30 > bytes.length || view.getUint32(header, true) !== LOCAL_FILE_HEADER )
            throw new ZipError(`The archive is damaged (${entry.path}).`);

        const dataOffset = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);

        if( dataOffset + entry.compressedSize > bytes.length )
            throw new ZipError(`The archive is damaged (${entry.path}).`);

        const compressed = bytes.subarray(dataOffset, dataOffset + entry.compressedSize);
        let data;

        if( entry.method === 0 )
            data = compressed.slice();

        else if( entry.method === 8 )
            data = await inflate(compressed, entry.path);

        else
            throw new ZipError(`${entry.path} is compressed with a method that is not supported (${entry.method}).`);

        if( data.length !== entry.size )
            throw new ZipError(`The archive is damaged: ${entry.path} does not have the size that the archive gives for it.`);

        if( crc32(data) !== entry.checksum )
            throw new ZipError(`The archive is damaged: ${entry.path} is not what was put in it.`);

        files.push({ path: entry.path, data });
    }

    return files;
}

async function toBytes(source) {
    if( source instanceof Uint8Array )
        return source;

    if( source instanceof ArrayBuffer )
        return new Uint8Array(source);

    if( source && typeof source.arrayBuffer === 'function' )
        return new Uint8Array(await source.arrayBuffer());

    throw new ZipError('The archive cannot be read.');
}

/** Where the list of the files is, from the record at the end of the archive. */
function readEnd(view) {
    const offset = findEndOfCentralDirectory(view);

    const end = {
        entryCount: view.getUint16(offset + 10, true),
        directorySize: view.getUint32(offset + 12, true),
        directoryOffset: view.getUint32(offset + 16, true)
    };

    if( end.entryCount !== ELSEWHERE_16 && end.directorySize !== ELSEWHERE_32 && end.directoryOffset !== ELSEWHERE_32 )
        return end;

    // (an archive can also just have so many files)
    if( offset < 20 || view.getUint32(offset - 20, true) !== LARGE_END_LOCATOR )
        return end;

    const large = Number(view.getBigUint64(offset - 20 + 8, true));

    if( large + 56 > view.byteLength || view.getUint32(large, true) !== LARGE_END_OF_CENTRAL_DIRECTORY )
        throw new ZipError('The archive is damaged: its list of files cannot be read.');

    return {
        entryCount: Number(view.getBigUint64(large + 32, true)),
        directorySize: Number(view.getBigUint64(large + 40, true)),
        directoryOffset: Number(view.getBigUint64(large + 48, true))
    };
}

function findEndOfCentralDirectory(view) {
    // the record is at the end, followed only by a comment of at most 65535 bytes
    const first = Math.max(0, view.byteLength - 22 - 0xFFFF);

    for( let offset = view.byteLength - 22; offset >= first; --offset ) {
        if( view.getUint32(offset, true) === END_OF_CENTRAL_DIRECTORY )
            return offset;
    }

    throw new ZipError('This file is not a .zip archive.');
}

/**
 * Reads the numbers of an entry that can be elsewhere: in a field that follows the name.
 * @param {DataView} view
 * @param {number[]} offsets where each number is, in the order in which that field has those that are in it
 * @param {number} extraOffset where the fields that follow the name begin
 * @param {number} extraLength how long they are together
 */
function readSizes(view, offsets, extraOffset, extraLength) {
    const sizes = offsets.map(offset => view.getUint32(offset, true));
    const end = extraOffset + extraLength;

    if( !sizes.includes(ELSEWHERE_32) )
        return sizes;

    for( let field = extraOffset; field + 4 <= end; field += 4 + view.getUint16(field + 2, true) ) {
        if( view.getUint16(field, true) !== LARGE_SIZES )
            continue;

        let offset = field + 4;

        return sizes.map(size => {
            if( size !== ELSEWHERE_32 || offset + 8 > end )
                return size;

            offset += 8;

            return Number(view.getBigUint64(offset - 8, true));
        });
    }

    return sizes;
}

function decodeName(bytes, isUtf8) {
    if( isUtf8 )
        return new TextDecoder('utf-8').decode(bytes);

    // The names of most programs are UTF-8 also when they do not say so. Windows writes a name with the
    // characters of MS-DOS when they have all of its letters.
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }

    catch {
        return Array.from(bytes, byte => ( byte < 128 ) ? String.fromCharCode(byte) : CODE_PAGE_850[byte - 128]).join('');
    }
}

function crc32(bytes) {
    let crc = 0xFFFFFFFF;

    for( let i = 0; i < bytes.length; ++i )
        crc = CRC_TABLE[( crc ^ bytes[i] ) & 0xFF] ^ ( crc >>> 8 );

    return ( crc ^ 0xFFFFFFFF ) >>> 0;
}

async function inflate(compressed, path) {
    if( typeof DecompressionStream !== 'function' )
        throw new ZipError('This browser cannot open compressed archives.');

    try {
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    catch {
        throw new ZipError(`The archive is damaged: ${path} cannot be decompressed.`);
    }
}
