// Helpers for the tests: an engine session in Node with the sample applications installed in the
// engine's own (in-memory) file system, the way the browser has them. The applications in
// storage/applications are only read.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createEngineSession } from '../../web/engine/cspro-engine.js';
import { AppLibrary } from '../../web/engine/app-library.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const repositoryDirectory = path.resolve(here, '..', '..');
export const samplesDirectory = path.join(repositoryDirectory, 'storage', 'applications');

/** Whether the engine has been built (npm run build:wasm). */
export function isEngineBuilt() {
    return ['CSPro.js', 'CSPro.wasm', 'CSPro.data'].every(name => fs.existsSync(path.join(repositoryDirectory, 'web', name)));
}

/** Why tests that need these sample applications are skipped, or false when all of them are there. (Git has only Simple CAPI.) */
export function withoutSamples(...names) {
    const missing = names.filter(name => !fs.existsSync(path.join(samplesDirectory, name)));

    return ( missing.length > 0 ) && `not in storage/applications: ${missing.join(', ')}`;
}

/** The files of a folder, as the application library takes them. */
export function readFolder(directory, prefix = '') {
    const files = [];

    for( const entry of fs.readdirSync(directory, { withFileTypes: true }) ) {
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

        if( entry.isDirectory() )
            files.push(...readFolder(path.join(directory, entry.name), relativePath));

        else
            files.push({ path: relativePath, data: new Uint8Array(fs.readFileSync(path.join(directory, entry.name))) });
    }

    return files;
}

/**
 * A start file with which the engine does not begin the next new case by itself when one is complete, as it does for an operator:
 * most tests want to look at the end of a case. Any other file is left as it is.
 */
export function withoutNextCase(file) {
    if( !/\.pff$/i.test(file.path) )
        return file;

    const text = Buffer.from(file.data).toString('latin1');

    if( /^AutoAdd=/im.test(text) )
        return file;

    const section = /^\[DataEntryInit\]\r?\n/im;
    const changed = section.test(text) ? text.replace(section, line => `${line}AutoAdd=No\r\n`) :
                                         text.replace(/^\[Files\]/im, line => `[DataEntryInit]\r\nAutoAdd=No\r\n\r\n${line}`);

    return { ...file, data: new Uint8Array(Buffer.from(changed, 'latin1')) };
}

/**
 * A user interface that records what the engine asks and answers with the functions given:
 *
 *     const ui = createRecordingUi({ messageDialog: payload => 0 });
 *     ui.requests    [{ type, payload }]
 *     ui.notices     [{ type, payload }]
 *     ui.pages       the pages given to pageChanged
 */
export function createRecordingUi(answers = {}) {
    const ui = {
        answers,
        requests: [],
        notices: [],
        pages: [],
        messages: [],

        async request(type, payload) {
            ui.requests.push({ type, payload });

            // a real user interface never answers at once
            await new Promise(resolve => setTimeout(resolve, 1));

            return ( typeof ui.answers[type] === 'function' ) ? ui.answers[type](payload) : undefined;
        },

        notify(type, payload) {
            if( type !== 'refreshPage' && type !== 'progress' )
                ui.notices.push({ type, payload });

            return ( typeof ui.answers[`notify:${type}`] === 'function' ) ? ui.answers[`notify:${type}`](payload) : undefined;
        },

        pageChanged(page) {
            ui.pages.push(page);
            ui.onPageChanged?.(page);
        },

        log(level, text) {
            ui.messages.push({ level, text });
        },

        requestsOfType(type) {
            return ui.requests.filter(request => request.type === type).map(request => request.payload);
        },

        noticesOfType(type) {
            return ui.notices.filter(notice => notice.type === type).map(notice => notice.payload);
        }
    };

    return ui;
}

/**
 * Opens an engine session and installs sample applications in it.
 * @param {object} [options] ui: see createRecordingUi; applications: names of folders of storage/applications;
 *        database: where the session keeps its files between visits (memoryDatabase() of
 *        web/engine/file-store.js); without one (and without files), the session keeps nothing;
 *        files, saveTimeLimit: as for createEngineSession
 */
export async function openSession(options = {}) {
    const ui = options.ui || createRecordingUi();

    const session = await createEngineSession({
        ui,
        baseUrl: 'http://localhost/e/test/',
        username: 'tester',
        deviceId: 'test-device',
        localeLanguage: 'en',
        persistent: !!( options.database || options.files ),
        database: options.database,
        files: options.files,
        saveTimeLimit: options.saveTimeLimit
    });

    const library = new AppLibrary(session);

    for( const name of options.applications || [] )
        await library.installFiles(name, readFolder(path.join(samplesDirectory, name)));

    return { session, library, ui };
}

/** The field that the engine is on, from a page. */
export function currentField(page) {
    return page.fields[page.currentFieldIndex];
}

/** "NAME[occurrence]" of the current field; null at the end of a case. */
export function where(page) {
    return page ? `${page.fieldName}[${page.occurrence}]` : null;
}

/** The value for setFieldValueAndAdvance that selects the response with a code or a label. */
export function select(field, { code, label }) {
    const index = field.responses.findIndex(response =>
        ( code !== undefined && response.code.trim() === String(code) ) ||
        ( label !== undefined && response.label.includes(label) ));

    if( index < 0 )
        throw new Error(`${field.name} has no response ${code ?? label}: ${field.responses.map(response => `${response.code.trim()}=${response.label}`).join(', ')}`);

    return { selected: [index] };
}
