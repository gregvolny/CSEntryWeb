// Pictures for the tests that give one to the engine.

import zlib from 'node:zlib';

/** A PNG picture of one color. */
export function png(width, height, [red, green, blue] = [40, 90, 200]) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const length = Buffer.alloc(4);
        const checksum = Buffer.alloc(4);

        length.writeUInt32BE(data.length);
        checksum.writeUInt32BE(zlib.crc32(body));

        return Buffer.concat([length, body, checksum]);
    };

    // 8 bits for each of red, green and blue
    const header = Buffer.alloc(13);

    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);

    // (each row starts with the number of its filter: none)
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([red, green, blue]))]);
    const rows = Buffer.concat(Array.from({ length: height }, () => row));

    return new Uint8Array(Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(rows)),
        chunk('IEND', Buffer.alloc(0))
    ]));
}
