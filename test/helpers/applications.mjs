// Applications for the tests of the installer (web/engine/app-library.js): their files are given as texts,
// { 'Survey.pff': '…', 'Survey.pen': 'program 1' }, and a server that offers one exists only in the test.

import crypto from 'node:crypto';

import { AppLibrary } from '../../web/engine/app-library.js';
import { makeProgram, textOfProgram } from './programs.mjs';

export const text = value => new TextEncoder().encode(value);

const isProgram = file => /\.pen$/i.test(file);

/**
 * The text of a PFF.
 * @param {object} [options] application, description, appType; data: the data files; more: other lines, after those
 *        of the section [Files]
 */
export function pffOf({ application = '.\\Survey.ent', description = 'A Survey', appType = 'Entry', data = [], more = [] } = { }) {
    return ['[Run Information]', 'Version=CSPro 8.0', `AppType=${appType}`, `Description=${description}`, '', '[Files]', `Application=${application}`,
            ...data.map(file => `InputData=${file}`), ...more, ''].join('\r\n');
}

/** The contents of a file that a test gives as a text (or as bytes); a program has the text in it. */
export function bytesOf(file, contents) {
    return ( typeof contents !== 'string' ) ? contents : isProgram(file) ? makeProgram(contents) : text(contents);
}

/** The files as an installation from this computer gets them. */
export function filesOf(files, folder = '') {
    return Object.entries(files).map(([path, contents]) => ({ path: folder + path, data: bytesOf(path, contents) }));
}

const textOf = (file, bytes) => isProgram(file) ? textOfProgram(bytes) : new TextDecoder().decode(bytes);

/** What a folder of the engine has: { path: text }. */
export function contentsOf(session, directory, prefix = '') {
    return Object.assign({ }, ...session.list(directory).map(name => {
        const path = `${directory}/${name}`;

        return session.isDirectory(path) ? contentsOf(session, path, `${prefix}${name}/`) : { [prefix + name]: textOf(name, session.readFile(path)) };
    }));
}

/** What the browser has stored of a folder: { path: text }. */
export function storedOf(database, directory) {
    return Object.fromEntries([...database.entries].filter(([file, entry]) => file.startsWith(`${directory}/`) && entry.contents)
        .map(([file, entry]) => [file.substring(directory.length + 1), textOf(file, entry.contents)]));
}

/**
 * The library of a session whose server offers one application.
 * @param {object} files { path: text }; a file can be a function instead, whose result is the server's answer
 * @param {object} [options] name: the folder of the application on the server; withoutDigest: the paths of files of which
 *        it does not say what is in them; onlyOnFirstInstall: paths; silenceLimit: see AppLibrary
 * @returns {AppLibrary} with the property asked: the files that it has asked for
 */
export function libraryWithServer(session, files, { name = 'Survey', withoutDigest = [], onlyOnFirstInstall = [], silenceLimit } = { }) {
    const base = `http://server.test/applications/${encodeURIComponent(name)}/`;
    const revision = `revision of ${JSON.stringify(Object.entries(files).map(String))}`;
    const asked = [];

    const list = Object.entries(files).map(([path, contents]) => {
        const bytes = ( typeof contents === 'function' ) ? null : bytesOf(path, contents);

        return {
            path, size: bytes?.length, onlyOnFirstInstall: onlyOnFirstInstall.includes(path),
            sha256: ( bytes === null || withoutDigest.includes(path) ) ? null : crypto.createHash('sha256').update(bytes).digest('hex')
        };
    });

    const fetch = async url => {
        if( url === 'http://server.test/api/applications' )
            return Response.json({ applications: [{ name, revision, label: name }] });

        if( url === `http://server.test/api/applications/${encodeURIComponent(name)}/manifest` )
            return Response.json({ name, revision, files: list });

        if( !url.startsWith(base) )
            return Response.json({ error: 'There is no such file.' }, { status: 404 });

        const file = url.substring(base.length).split('/').map(decodeURIComponent).join('/');

        asked.push(file);

        // (while a file is on its way, whoever wants to can save)
        await new Promise(resolve => setTimeout(resolve, 2));

        return ( typeof files[file] === 'function' ) ? files[file]() : new Response(bytesOf(file, files[file]));
    };

    return Object.assign(new AppLibrary(session, { serverUrl: 'http://server.test/', silenceLimit, fetch }), { asked });
}
