// bzip2, for the tests that need a compiled application (.pen) with other bytes in it.
//
// A .pen is one bzip2 stream (the engine writes and reads it with libbzip2), so its bytes cannot be
// changed where they lie: the file has to be unpacked, changed and packed again, and Node has no
// bzip2. This is as much of it as that takes. The packer does not try to pack well (it does not
// look for the best codes, so its files are about twice the size of bzip2's own); it makes a stream
// that libbzip2 reads.
//
// The format, in short: the text is cut into blocks. In each block, runs of four to 255 equal bytes
// are shortened, the block is sorted (the Burrows-Wheeler transform), each byte is replaced by how
// long ago it was last seen (move to front), the runs of zeros that this gives are counted, and what
// is left is written with Huffman codes.

const BLOCK_START = [0x314159, 0x265359];
const STREAM_END = [0x177245, 0x385090];

// the largest block of "BZh9", as libbzip2 fills it
const BLOCK_SIZE = 900000 - 19;

// the symbols are written in groups of this many; each group names the code table that it uses
const GROUP_SIZE = 50;

const MAX_CODE_LENGTH = 20;

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    let value = n << 24;

    for( let k = 0; k < 8; ++k )
        value = ( value & 0x80000000 ) ? ( ( value << 1 ) ^ 0x04C11DB7 ) : ( value << 1 );

    return value >>> 0;
});

/** The checksum of bzip2 (it is not the one of zip: the bits go the other way). */
function checksum(bytes) {
    let crc = 0xFFFFFFFF;

    for( let i = 0; i < bytes.length; ++i )
        crc = ( crc << 8 ) ^ crcTable[( crc >>> 24 ) ^ bytes[i]];

    return ~crc >>> 0;
}

const combineChecksums = (combined, crc) => ( ( ( combined << 1 ) | ( combined >>> 31 ) ) ^ crc ) >>> 0;

/** The codes that go with code lengths: shorter codes first, and in the order of the symbols. */
function assignCodes(lengths) {
    const codes = new Int32Array(lengths.length);
    let code = 0;

    for( let length = 1; length <= MAX_CODE_LENGTH; ++length ) {
        for( let symbol = 0; symbol < lengths.length; ++symbol ) {
            if( lengths[symbol] === length )
                codes[symbol] = code++;
        }

        code <<= 1;
    }

    return codes;
}


// --------------------------------------------------------------------------------------------------
// unpacking
// --------------------------------------------------------------------------------------------------

class BitReader {
    constructor(bytes) {
        this.bytes = bytes;
        this.position = 0;
    }

    bit() {
        if( this.position >= this.bytes.length * 8 )
            throw new Error('The bzip2 stream ends too early.');

        const bit = ( this.bytes[this.position >> 3] >> ( 7 - ( this.position & 7 ) ) ) & 1;

        ++this.position;

        return bit;
    }

    /** A number of up to 32 bits, the first bit being the highest. */
    bits(count) {
        let value = 0;

        while( count-- > 0 )
            value = value * 2 + this.bit();

        return value;
    }
}

/** Reads one symbol: a code is known by its length and by how far it is from the first code of that length. */
function readSymbol(reader, table) {
    let code = 0;

    for( let length = 1; length <= MAX_CODE_LENGTH; ++length ) {
        code = code * 2 + reader.bit();

        const index = code - table.firstCode[length];

        if( index >= 0 && index < table.count[length] )
            return table.symbols[table.firstIndex[length] + index];
    }

    throw new Error('The bzip2 stream has a code that no symbol has.');
}

function createDecodingTable(lengths) {
    const table = { firstCode: [], firstIndex: [], count: [], symbols: [] };
    let code = 0;

    for( let length = 1; length <= MAX_CODE_LENGTH; ++length ) {
        table.firstCode[length] = code;
        table.firstIndex[length] = table.symbols.length;

        for( let symbol = 0; symbol < lengths.length; ++symbol ) {
            if( lengths[symbol] === length )
                table.symbols.push(symbol);
        }

        table.count[length] = table.symbols.length - table.firstIndex[length];
        code = ( code + table.count[length] ) * 2;
    }

    return table;
}

/**
 * Unpacks a bzip2 stream.
 * @param {Uint8Array} packed
 * @returns {Uint8Array}
 */
export function unpackBzip2(packed) {
    const reader = new BitReader(packed);

    if( reader.bits(24) !== 0x425A68 )
        throw new Error('This is not a bzip2 stream: it does not start with "BZh".');

    const level = reader.bits(8) - 0x30;

    if( level < 1 || level > 9 )
        throw new Error('The bzip2 stream has a block size that does not exist.');

    const block = new Uint8Array(level * 100000);
    const unpacked = [];
    let combined = 0;

    while( true ) {
        const mark = [reader.bits(24), reader.bits(24)];

        if( mark[0] === STREAM_END[0] && mark[1] === STREAM_END[1] ) {
            if( reader.bits(32) !== combined )
                throw new Error('The checksum of the bzip2 stream is wrong.');

            return Uint8Array.from(unpacked);
        }

        if( mark[0] !== BLOCK_START[0] || mark[1] !== BLOCK_START[1] )
            throw new Error('The bzip2 stream is damaged: a block does not start as it should.');

        const expected = reader.bits(32);

        if( reader.bit() )
            throw new Error('The bzip2 stream has a randomised block, which bzip2 stopped writing long ago.');

        const start = reader.bits(24);

        // which bytes occur in the block: sixteen ranges of sixteen bytes
        const ranges = reader.bits(16);
        const bytesInUse = [];

        for( let range = 0; range < 16; ++range ) {
            if( !( ranges & ( 0x8000 >> range ) ) )
                continue;

            const used = reader.bits(16);

            for( let i = 0; i < 16; ++i ) {
                if( used & ( 0x8000 >> i ) )
                    bytesInUse.push(range * 16 + i);
            }
        }

        // the symbols: two for the runs of zeros, one for each place in the list but the first, the end
        const symbolCount = bytesInUse.length + 2;
        const END_OF_BLOCK = symbolCount - 1;

        const tableCount = reader.bits(3);
        const selectorCount = reader.bits(15);

        if( bytesInUse.length === 0 || tableCount < 2 || tableCount > 6 || selectorCount < 1 )
            throw new Error('The bzip2 stream is damaged: a block describes itself wrongly.');

        // the table of each group of symbols, each written as its place in a list of the tables
        // in which the one that was used last comes first
        const recentTables = Array.from({ length: tableCount }, (_, index) => index);
        const selectors = [];

        for( let i = 0; i < selectorCount; ++i ) {
            let place = 0;

            while( reader.bit() ) {
                if( ++place >= tableCount )
                    throw new Error('The bzip2 stream is damaged: a group names a table that does not exist.');
            }

            const [table] = recentTables.splice(place, 1);

            recentTables.unshift(table);
            selectors.push(table);
        }

        // the code lengths of each table: the first one, and then the changes from symbol to symbol
        const tables = [];

        for( let table = 0; table < tableCount; ++table ) {
            const lengths = new Uint8Array(symbolCount);
            let length = reader.bits(5);

            for( let symbol = 0; symbol < symbolCount; ++symbol ) {
                while( true ) {
                    if( length < 1 || length > MAX_CODE_LENGTH )
                        throw new Error('The bzip2 stream is damaged: a code has a length that does not exist.');

                    if( !reader.bit() )
                        break;

                    length += reader.bit() ? -1 : 1;
                }

                lengths[symbol] = length;
            }

            tables.push(createDecodingTable(lengths));
        }

        // the sorted block: symbols back to places in the list, places back to bytes
        const recentBytes = bytesInUse.slice();
        let length = 0;
        let run = 0;
        let runWeight = 1;

        for( let read = 0; ; ++read ) {
            if( read >= selectorCount * GROUP_SIZE )
                throw new Error('The bzip2 stream is damaged: a block has more symbols than it says.');

            const symbol = readSymbol(reader, tables[selectors[Math.floor(read / GROUP_SIZE)]]);

            // a run of the byte that was seen last: its length is written in binary, lowest digit
            // first, with the digits 1 and 2
            if( symbol <= 1 ) {
                run += runWeight << symbol;
                runWeight *= 2;

                if( run > block.length )
                    throw new Error('The bzip2 stream is damaged: a block is larger than the stream allows.');

                continue;
            }

            if( length + run + 1 > block.length )
                throw new Error('The bzip2 stream is damaged: a block is larger than the stream allows.');

            block.fill(recentBytes[0], length, length + run);
            length += run;
            run = 0;
            runWeight = 1;

            if( symbol === END_OF_BLOCK )
                break;

            const [byte] = recentBytes.splice(symbol - 1, 1);

            recentBytes.unshift(byte);
            block[length++] = byte;
        }

        if( start >= length )
            throw new Error('The bzip2 stream is damaged: a block starts outside itself.');

        // unsorting: the block is the last column of the sorted rotations of the text. Sorting its
        // bytes (keeping the order of equal ones) gives the first column, and with it where each row goes on.
        const firstRow = new Int32Array(257);

        for( let i = 0; i < length; ++i )
            ++firstRow[block[i] + 1];

        for( let byte = 1; byte <= 256; ++byte )
            firstRow[byte] += firstRow[byte - 1];

        const next = new Int32Array(length);

        for( let i = 0; i < length; ++i )
            next[firstRow[block[i]]++] = i;

        // ... and the runs of equal bytes get their length back: four equal bytes are followed by
        // the number of those that were left out
        const from = unpacked.length;
        let row = next[start];
        let previous = -1;
        let equal = 0;

        for( let i = 0; i < length; ++i ) {
            const byte = block[row];

            row = next[row];

            if( equal === 4 ) {
                for( let k = 0; k < byte; ++k )
                    unpacked.push(previous);

                equal = 0;
                continue;
            }

            equal = ( byte === previous ) ? equal + 1 : 1;
            previous = byte;

            unpacked.push(byte);
        }

        const crc = checksum(unpacked.slice(from));

        if( crc !== expected )
            throw new Error('The checksum of a block of the bzip2 stream is wrong.');

        combined = combineChecksums(combined, crc);
    }
}


// --------------------------------------------------------------------------------------------------
// packing
// --------------------------------------------------------------------------------------------------

class BitWriter {
    constructor() {
        this.bytes = [];
        this.pending = 0;
        this.pendingBits = 0;
    }

    /** Writes the lowest bits of a number, the highest of them first. */
    bits(count, value) {
        for( let bit = count - 1; bit >= 0; --bit ) {
            this.pending = ( this.pending << 1 ) | ( ( value >>> bit ) & 1 );

            if( ++this.pendingBits === 8 ) {
                this.bytes.push(this.pending);
                this.pending = 0;
                this.pendingBits = 0;
            }
        }
    }

    finish() {
        if( this.pendingBits > 0 )
            this.bits(8 - this.pendingBits, 0);

        return Uint8Array.from(this.bytes);
    }
}

/**
 * The order of the rotations of a block (the rotation that starts at each place, in sorted order).
 * The rotations are first sorted by their first byte, then by their first two, four, eight ... bytes:
 * the order by twice as many bytes follows from the order so far, because the second half of a
 * rotation is the first half of another one.
 */
function sortRotations(block) {
    const size = block.length;
    const starts = new Int32Array(Math.max(256, size) + 1);

    let order = new Int32Array(size);
    let rank = new Int32Array(size);
    let nextOrder = new Int32Array(size);
    let nextRank = new Int32Array(size);

    for( let i = 0; i < size; ++i )
        ++starts[block[i] + 1];

    for( let byte = 1; byte <= 256; ++byte )
        starts[byte] += starts[byte - 1];

    for( let i = 0; i < size; ++i )
        order[starts[block[i]]++] = i;

    let ranks = 1;

    for( let i = 1; i < size; ++i ) {
        if( block[order[i]] !== block[order[i - 1]] )
            ++ranks;

        rank[order[i]] = ranks - 1;
    }

    for( let width = 1; ranks < size && width < size; width *= 2 ) {
        const before = place => ( place >= width ) ? place - width : place - width + size;
        const after = place => ( place + width < size ) ? place + width : place + width - size;

        // the rotations in the order of their second halves, put in the order of their first halves
        starts.fill(0, 0, ranks + 1);

        for( let i = 0; i < size; ++i )
            ++starts[rank[i] + 1];

        for( let r = 1; r <= ranks; ++r )
            starts[r] += starts[r - 1];

        for( let i = 0; i < size; ++i ) {
            const place = before(order[i]);
            nextOrder[starts[rank[place]]++] = place;
        }

        let nextRanks = 1;

        nextRank[nextOrder[0]] = 0;

        for( let i = 1; i < size; ++i ) {
            const place = nextOrder[i];
            const previous = nextOrder[i - 1];

            if( rank[place] !== rank[previous] || rank[after(place)] !== rank[after(previous)] )
                ++nextRanks;

            nextRank[place] = nextRanks - 1;
        }

        [order, nextOrder] = [nextOrder, order];
        [rank, nextRank] = [nextRank, rank];
        ranks = nextRanks;
    }

    return order;
}

function writeBlock(writer, block, crc) {
    const size = block.length;

    // sorting: what is written is the last byte of each rotation, and which row holds the text itself
    const order = sortRotations(block);
    const sorted = new Uint8Array(size);
    let start = 0;

    for( let row = 0; row < size; ++row ) {
        if( order[row] === 0 )
            start = row;

        sorted[row] = block[( order[row] === 0 ) ? size - 1 : order[row] - 1];
    }

    writer.bits(24, BLOCK_START[0]);
    writer.bits(24, BLOCK_START[1]);
    writer.bits(32, crc);
    writer.bits(1, 0);
    writer.bits(24, start);

    // which bytes occur
    const inUse = new Uint8Array(256);

    for( let i = 0; i < size; ++i )
        inUse[block[i]] = 1;

    const usedOfRange = range => inUse.subarray(range * 16, range * 16 + 16).reduce((bits, used) => bits * 2 + used, 0);

    writer.bits(16, Array.from({ length: 16 }, (_, range) => usedOfRange(range) ? 1 : 0).reduce((bits, used) => bits * 2 + used, 0));

    for( let range = 0; range < 16; ++range ) {
        if( usedOfRange(range) )
            writer.bits(16, usedOfRange(range));
    }

    // bytes to places in the list of the bytes that were seen last, and the runs of the first place counted
    const recentBytes = [];

    for( let byte = 0; byte < 256; ++byte ) {
        if( inUse[byte] )
            recentBytes.push(byte);
    }

    const symbolCount = recentBytes.length + 2;
    const symbols = [];
    let run = 0;

    const writeRun = () => {
        // (in binary, lowest digit first, with the digits 1 and 2)
        for( ; run > 0; run = ( run - 1 ) >> 1 )
            symbols.push(( run - 1 ) & 1);
    };

    for( let i = 0; i < size; ++i ) {
        const place = recentBytes.indexOf(sorted[i]);

        if( place === 0 ) {
            ++run;
            continue;
        }

        writeRun();

        recentBytes.splice(place, 1);
        recentBytes.unshift(sorted[i]);
        symbols.push(place + 1);
    }

    writeRun();
    symbols.push(symbolCount - 1);

    // The codes: all of the same length, or of two lengths that differ by one, so that every code is
    // in use. bzip2 wants at least two tables; the second one is the first one again, and no group uses it.
    const shortLength = 31 - Math.clz32(symbolCount);
    const shortCount = 2 ** ( shortLength + 1 ) - symbolCount;
    const lengths = Uint8Array.from({ length: symbolCount }, (_, symbol) => ( symbol < shortCount ) ? shortLength : shortLength + 1);
    const codes = assignCodes(lengths);
    const groupCount = Math.ceil(symbols.length / GROUP_SIZE);

    writer.bits(3, 2);
    writer.bits(15, groupCount);

    for( let group = 0; group < groupCount; ++group )
        writer.bits(1, 0);

    for( let table = 0; table < 2; ++table ) {
        let length = lengths[0];

        writer.bits(5, length);

        for( let symbol = 0; symbol < symbolCount; ++symbol ) {
            for( ; length < lengths[symbol]; ++length )
                writer.bits(2, 0b10);

            for( ; length > lengths[symbol]; --length )
                writer.bits(2, 0b11);

            writer.bits(1, 0);
        }
    }

    for( const symbol of symbols )
        writer.bits(lengths[symbol], codes[symbol]);
}

/**
 * Packs bytes as a bzip2 stream.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function packBzip2(bytes) {
    const writer = new BitWriter();
    const block = new Uint8Array(BLOCK_SIZE);
    let combined = 0;

    writer.bits(24, 0x425A68);
    writer.bits(8, 0x39);

    for( let position = 0; position < bytes.length; ) {
        const from = position;
        let size = 0;

        // a run of four to 255 equal bytes becomes four of them and the number of the others
        while( position < bytes.length && size + 5 <= BLOCK_SIZE ) {
            const byte = bytes[position];
            let equal = 1;

            while( equal < 255 && position + equal < bytes.length && bytes[position + equal] === byte )
                ++equal;

            block.fill(byte, size, size + Math.min(equal, 4));
            size += Math.min(equal, 4);

            if( equal >= 4 )
                block[size++] = equal - 4;

            position += equal;
        }

        const crc = checksum(bytes.subarray(from, position));

        writeBlock(writer, block.subarray(0, size), crc);

        combined = combineChecksums(combined, crc);
    }

    writer.bits(24, STREAM_END[0]);
    writer.bits(24, STREAM_END[1]);
    writer.bits(32, combined);

    return writer.finish();
}
