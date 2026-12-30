// Helpers for the tests of the browser's storage.

import assert from 'node:assert/strict';

/** The error of a browser whose storage is full. */
export const quotaExceeded = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });

/** Fails unless the database holds exactly what is under the directory now. */
export function assertStored(FS, directory, database) {
    const inMemory = new Map();

    const walk = parent => {
        for( const name of FS.readdir(parent) ) {
            if( name === '.' || name === '..' )
                continue;

            const child = `${parent}/${name}`;
            const { mode, mtime } = FS.lstat(child);

            if( FS.isDir(mode) ) {
                inMemory.set(child, { mode, mtime });
                walk(child);
            }

            else if( FS.isLink(mode) ) {
                inMemory.set(child, { mode, mtime, link: FS.readlink(child) });
            }

            else {
                inMemory.set(child, { mode, mtime, contents: FS.readFile(child) });
            }
        }
    };

    walk(directory);

    assert.deepEqual([...database.entries.keys()].sort(), [...inMemory.keys()].sort(), 'the database has the files that are in memory, and no others');

    for( const [file, expected] of inMemory ) {
        const entry = database.entries.get(file);

        assert.equal(entry.mode, expected.mode, `the mode of ${file}`);
        assert.equal(entry.timestamp.getTime(), expected.mtime.getTime(), `the time of ${file}`);
        assert.equal(entry.link, expected.link, `the target of ${file}`);

        if( expected.contents )
            assert.ok(Buffer.from(entry.contents).equals(Buffer.from(expected.contents)), `${file} is stored as it is in memory`);
    }
}
