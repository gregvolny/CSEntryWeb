#!/usr/bin/env node
// Starts the CSEntry Web server.
//
//     npm start                        http://localhost:3003
//
//     PORT=8080 npm start              another port
//     HOST=127.0.0.1 npm start         only this computer can connect (by default: the whole network)
//     CSENTRY_APPLICATIONS=<folder>    the applications that the server offers (default: storage/applications)
//     UPDATE_DELAY=0 npm start         browsers are offered a changed web folder at once, and not when nothing
//                                      has changed in it for so many seconds (default: 60)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from './server/app.js';

const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
const webDirectory = path.join(rootDirectory, 'web');
const applicationsDirectory = path.resolve(process.env.CSENTRY_APPLICATIONS || path.join(rootDirectory, 'storage', 'applications'));

const port = Number(process.env.PORT) || 3003;
const host = process.env.HOST || '0.0.0.0';
const { version } = JSON.parse(fs.readFileSync(path.join(rootDirectory, 'package.json'), 'utf8'));
const updateDelay = Number(process.env.UPDATE_DELAY || 'NaN');
const restTime = ( updateDelay >= 0 ) ? updateDelay * 1000 : undefined;

// (what is wrong with the web folder already now is said after the lines below)
const problems = [];
let onProblem = problem => problems.push(problem);

const app = createApp({ webDirectory, applicationsDirectory, version, restTime, onProblem: problem => onProblem(problem) });

const server = app.listen(port, host, () => {
    const shownHost = ( host === '0.0.0.0' || host === '::' ) ? 'localhost' : host;

    console.log(`CSEntry Web ${version}`);
    console.log(`  open          http://${shownHost}:${port}/`);
    console.log(`  applications  ${applicationsDirectory}`);

    // Browsers only run a service worker, which CSEntry Web needs, on https or on localhost.
    if( shownHost === 'localhost' )
        console.log('\n  Other computers need an https address: put this server behind a reverse proxy with a certificate.');

    onProblem = problem => console.log(`\n  ${problem}`);
    problems.forEach(problem => onProblem(problem));
});

server.on('error', error => {
    console.error(( error.code === 'EADDRINUSE' ) ? `Port ${port} is in use. Set the PORT environment variable to another one.` : error.message);
    process.exit(1);
});
