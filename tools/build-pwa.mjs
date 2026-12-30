#!/usr/bin/env node
// Writes web/sw-files.js: the list of the files that a browser keeps so that CSEntry Web starts
// without a network. server/precache.js makes the list from what the page loads.
//
//     npm run build:pwa            (or: node tools/build-pwa.mjs [the web folder])
//
// The server of this repository does not need the file: it answers /sw-files.js itself, from the
// files as they are at that moment, also when the file is there. The file is for a plain web server
// that only hands out the web folder. Write it again after every change of that folder, and after
// the engine was built: a browser compares what it downloads with the list, and keeps nothing when
// they differ.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeEngineProblem } from '../server/engine-files.js';
import { listOfflineFiles, toWorkerScript } from '../server/precache.js';

const webDirectory = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web'));
const listFile = path.join(webDirectory, 'sw-files.js');

try {
    const list = await listOfflineFiles(webDirectory);

    // a list with a hole in it would only tell the browsers to keep nothing
    if( list.missing.length > 0 ) {
        const absent = list.missing.filter(name => !list.foreign.includes(name));
        const engineProblem = describeEngineProblem(list);

        console.error([
            ...( absent.length > 0 ? [`The page refers to files that ${webDirectory} does not have:\n\n${absent.map(name => `    ${name}\n`).join('')}`] : [] ),
            ...( engineProblem !== null ? [`${engineProblem}\n`] : [] ),
            'The list was not written.'
        ].join('\n'));

        process.exit(1);
    }

    fs.writeFileSync(listFile, toWorkerScript(list));

    const size = list.files.reduce((total, file) => total + file.size, 0);

    console.log(`${listFile}: version ${list.version}, ${list.files.length} files, ${size} bytes`);
}

catch( error ) {
    console.error(error.message);
    process.exit(1);
}
