/**
 * The three files of the engine, and whether they belong together.
 *
 * One build of the engine makes CSPro.js, CSPro.wasm and CSPro.data, and they only work with each other. With
 * files of two builds the engine does not start; or it starts, and does something wrong. They are easy to mix
 * up: git keeps only CSPro.js (.gitignore leaves out the other two, which are large), so "git pull" brings the
 * script of a newer engine and leaves the rest as it was.
 *
 * That is why the script says which files belong to it: a build writes the SHA-256 of CSPro.wasm and CSPro.data
 * into its last line (wasm/build.mjs), and the script exports it. A script without that line was made in another
 * way, and nothing is known about its files.
 *
 * Browsers are offered no engine with a file of another build: such a file counts as missing in the list of what they
 * keep (server/precache.js), and CSEntry Web goes on with the version that they have. The server does not give it
 * either (server/app.js). And the page compares the files itself (web/engine/cspro-engine.js), for the other web servers.
 */

import crypto from 'node:crypto';

export const ENGINE_SCRIPT = 'CSPro.js';
export const ENGINE_FILES = [ENGINE_SCRIPT, 'CSPro.wasm', 'CSPro.data'];

const LINE_START = 'export const filesOfBuild = {';
const LINE_END = '}; // the other files of this build of the engine, with their SHA-256 (see server/engine-files.js)';

// (git may give a script other line ends on another computer)
const LINE = /^export const filesOfBuild = \{[^\r\n]*\r?\n?/gm;

/**
 * The script of the engine with the line that says which files belong to it.
 * @param {Record<string, Buffer>} contents what is in each of ENGINE_FILES
 * @returns {Buffer}
 */
export function nameFilesOfBuild(contents) {
    const script = contents[ENGINE_SCRIPT].toString('latin1').replace(LINE, '').trimEnd();
    const files = ENGINE_FILES.filter(name => name !== ENGINE_SCRIPT)
        .map(name => `"${name}": "${crypto.createHash('sha256').update(contents[name]).digest('hex')}"`);

    return Buffer.from(`${script}\n${LINE_START} ${files.join(', ')} ${LINE_END}\n`, 'latin1');
}

/**
 * The files that belong to a script of the engine, as it says itself.
 * @param {Buffer} script
 * @returns {Record<string, string>|null} the SHA-256 of each one; null when the script says nothing
 */
export function readFilesOfBuild(script) {
    const line = script.toString('latin1').match(LINE)?.at(-1);

    return line ? Object.fromEntries([...line.matchAll(/"([^"\s]+)": "([0-9a-f]{64})"/g)].map(([, name, sha256]) => [name, sha256])) : null;
}

/**
 * The files of the engine that are of another build than its script.
 * @param {Record<string, string>|null} files what readFilesOfBuild says of the script
 * @param {Record<string, string>} present the SHA-256 of those of the ENGINE_FILES that are there
 * @returns {string[]}
 */
export function filesOfAnotherBuild(files, present) {
    return ENGINE_FILES.filter(name => typeof files?.[name] === 'string' && typeof present[name] === 'string' && files[name] !== present[name]);
}

/**
 * What is wrong with the engine in a web folder, for the person who looks after the server.
 * @param {{ missing: string[], foreign: string[] }} list what listOfflineFiles says of the folder (server/precache.js)
 * @returns {string|null} null when nothing is wrong
 */
export function describeEngineProblem({ missing, foreign }) {
    const absent = ENGINE_FILES.filter(name => missing.includes(name) && !foreign.includes(name));

    if( absent.length === ENGINE_FILES.length )
        return 'The engine has not been built: run "npm run build:wasm" (see wasm/README.md).';

    if( absent.length > 0 )
        return `The engine is not complete: ${absent.join(' and ')} ${absent.length > 1 ? 'are' : 'is'} missing in the web folder. ` +
               'Copy CSPro.js, CSPro.wasm and CSPro.data of one build there, or run "npm run build:wasm" (see wasm/README.md).';

    if( foreign.length > 0 )
        return `The files of the engine do not belong together: ${foreign.join(' and ')} ${foreign.length > 1 ? 'are' : 'is'} of another build than ${ENGINE_SCRIPT}. ` +
               'Copy CSPro.js, CSPro.wasm and CSPro.data of one build into the web folder, or run "npm run build:wasm" (see wasm/README.md). ' +
               'Until then browsers go on with the version of CSEntry Web that they have, and in those that have none it does not start.';

    return null;
}
