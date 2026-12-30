/**
 * The files that a browser keeps so that CSEntry Web starts without a network.
 *
 * Nobody writes this list by hand. It is what the page really loads, found by starting at
 * index.html and following:
 *
 *   - in the page: the scripts (src), and the links to the manifest, the icons and style sheets;
 *   - in each module: its import and export-from statements, and the addresses that are written
 *     out in import('...') and in new URL('...', import.meta.url);
 *   - in the manifest: its icons;
 *   - in a style sheet: url(...) and @import.
 *
 * The three files of the engine are added: the page loads them through an address that it computes
 * (web/engine/cspro-engine.js). The service worker and its list are left out, because the browser
 * keeps those itself. A file of the web folder that the page does not load is not in the list,
 * however long it has been there.
 *
 *     const list = await listOfflineFiles(webDirectory);
 *     list.version                     changes whenever a file of the list changes
 *     list.files                       [{ url: '/engine/zip.js', size: 5685, sha256: '…' }, …]
 *     list.missing                     what the page refers to and the folder does not have
 *     list.foreign                     those of them that are there, but are of another build of the engine than
 *                                      its script (server/engine-files.js)
 *
 *     toWorkerScript(list)             the list as the script that web/sw.js loads (sw-files.js)
 *     describeProblem({ list, worker })  what is wrong with the web folder, for the person who looks after the server
 *
 * The server answers /sw-files.js with it (server/app.js), "npm run build:pwa" writes it into the
 * web folder for a plain web server (tools/build-pwa.mjs), and the tests use it.
 *
 * A list with something missing is still given, and says so: the service worker keeps nothing of
 * such a list (the page would not work), and gets the next list as soon as the files are there.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { describeEngineProblem, ENGINE_FILES, ENGINE_SCRIPT, filesOfAnotherBuild, readFilesOfBuild } from './engine-files.js';

/** The page: it is the address "/". */
const ENTRY = 'index.html';

/**
 * The engine (built from the wasm folder), with the kind of each file. Only its script is looked
 * into. The other two are not text: CSPro.data holds the pages of the engine, whose own imports
 * are answered by the engine and are no files of the web folder.
 */
const ENGINE_KINDS = { 'CSPro.js': 'module', 'CSPro.wasm': 'file', 'CSPro.data': 'file' };

/** The service worker and its list: the browser keeps them, and asks the server whether they changed. */
const WORKER_FILES = new Set(['sw.js', 'sw-files.js']);

/** Addresses are resolved with a made-up site, so that one which leaves the site is recognized. */
const SITE = 'http://csentry-web.invalid';

/**
 * What was read from a file, by its path. It is used again as long as nothing says that the file has
 * changed, so the engine (18 MB) is read once and not for every request.
 */
const remembered = new Map();

/**
 * @param {string} webDirectory the folder with the web application
 * @returns {Promise<{ version: string, files: Array<{ url: string, size: number, sha256: string }>, missing: string[], foreign: string[] }>}
 * @throws an error with the code "NO_PAGE" when the folder has no index.html
 */
export async function listOfflineFiles(webDirectory) {
    const found = new Map();
    const missing = new Set();

    // the files to look at: [path in the web folder, what kind of file the reference says it is]
    const queue = [[ENTRY, 'page']];

    while( queue.length > 0 ) {
        const [relativePath, kind] = queue.shift();

        if( found.has(relativePath) || WORKER_FILES.has(relativePath) )
            continue;

        const file = await readFile(path.join(webDirectory, ...relativePath.split('/')), kind);

        if( file === null ) {
            // (without the page there is nothing to keep, which the caller has to know)
            if( relativePath === ENTRY )
                throw Object.assign(new Error(`The web folder has no ${ENTRY}: ${webDirectory}`), { code: 'NO_PAGE' });

            missing.add(relativePath);
            continue;
        }

        found.set(relativePath, file);

        for( const reference of file.references ) {
            const target = resolveReference(reference.address, ( relativePath === ENTRY ) ? '' : relativePath);

            if( target !== null )
                queue.push([target, reference.kind]);
        }

        // the engine comes with the page
        if( relativePath === ENTRY )
            queue.push(...Object.entries(ENGINE_KINDS));
    }

    // (a file of the engine that is of another build than the script is as good as missing)
    const foreign = filesOfAnotherBuild(found.get(ENGINE_SCRIPT)?.filesOfBuild,
                                        Object.fromEntries([...found].map(([relativePath, file]) => [relativePath, file.sha256])));

    for( const name of foreign ) {
        found.delete(name);
        missing.add(name);
    }

    // (the address of a file: each part of its path written as encodeURIComponent writes it, which
    // is how the service worker writes the address of a request before it looks it up)
    const files = [...found].map(([relativePath, file]) => ({
        url: ( relativePath === ENTRY ) ? '/' : `/${relativePath.split('/').map(encodeURIComponent).join('/')}`,
        size: file.size,
        sha256: file.sha256
    })).sort((a, b) => ( a.url < b.url ) ? -1 : ( a.url > b.url ) ? 1 : 0);

    const missingFiles = [...missing].sort();
    const hash = crypto.createHash('sha256');

    for( const file of files )
        hash.update(`${file.url}\n${file.size}\n${file.sha256}\n`);

    for( const name of missingFiles )
        hash.update(`missing\n${name}\n`);

    return { version: hash.digest('hex').substring(0, 16), files, missing: missingFiles, foreign };
}

/**
 * The list as a script for the service worker. The same files always give the same text: the
 * browser compares it byte by byte to find out whether CSEntry Web has changed.
 * @param {{ version: string, files: Array<object>, missing: string[] }} list
 */
export function toWorkerScript({ version, files, missing }) {
    return '// The files of CSEntry Web that a browser keeps for working without a network: their addresses,\n' +
           '// sizes and SHA-256. Made by server/precache.js from what the page loads; not to be edited.\n' +
           'self.CSENTRY_FILES = {\n' +
           `    "version": ${JSON.stringify(version)},\n` +
           `    "missing": ${JSON.stringify(missing)},\n` +
           '    "files": [\n' +
           files.map(file => `        { "url": ${JSON.stringify(file.url)}, "size": ${file.size}, "sha256": "${file.sha256}" }`).join(',\n') + '\n' +
           '    ]\n' +
           '};\n';
}

/** How many of the files that are missing are named. */
const NAMED_FILES = 5;

/**
 * What is wrong with a web folder, for the person who looks after the server.
 * @param {{ list: { missing: string[], foreign: string[] }, worker: Buffer|null }} version the list of the folder, and its
 *        service worker (null without one)
 * @returns {string|null} null when nothing is wrong
 */
export function describeProblem({ list, worker }) {
    const absent = [...list.missing.filter(name => !ENGINE_FILES.includes(name)), ...( worker === null ? ['sw.js'] : [] )];
    const more = absent.length - NAMED_FILES;
    const problems = [describeEngineProblem(list)];

    if( absent.length > 0 ) {
        problems.push(`${absent.length > 1 ? 'Files' : 'A file'} of CSEntry Web ${absent.length > 1 ? 'are' : 'is'} missing in the web folder: ` +
                      `${absent.slice(0, NAMED_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}. Copy the whole web folder there again. ` +
                      'Until then browsers go on with the version of CSEntry Web that they have, and in those that have none it does not start, or not all of it works.');
    }

    return problems.filter(problem => problem !== null).join('\n  ') || null;
}


// --------------------------------------------------------------------------------------------------
// reading the files
// --------------------------------------------------------------------------------------------------

/**
 * The size, the SHA-256 and the references of a file; null when there is no such file.
 * @param {string} filePath
 * @param {string} kind "page", "module", "manifest", "styles" or "file" (which refers to nothing)
 */
async function readFile(filePath, kind) {
    let stats;

    try {
        stats = await fs.stat(filePath);
    }

    catch {
        return null;
    }

    if( !stats.isFile() )
        return null;

    const key = `${kind}\n${filePath}`;
    const known = remembered.get(key);

    // (a program that copies or unpacks files can give another file the size and the time of the one before it;
    // the ctime is another one then: of the moment when it was written, or, on Windows, of the file that was copied)
    if( known && known.size === stats.size && known.modified === stats.mtimeMs && known.changed === stats.ctimeMs )
        return known.file;

    // (the promise is remembered, so two requests that arrive together read the file once)
    const file = (async () => {
        const content = await fs.readFile(filePath);

        return {
            size: content.length,
            sha256: crypto.createHash('sha256').update(content).digest('hex'),
            references: referencesOf(kind, content),
            filesOfBuild: ( path.basename(filePath) === ENGINE_SCRIPT ) ? readFilesOfBuild(content) : null
        };
    })();

    remembered.set(key, { size: stats.size, modified: stats.mtimeMs, changed: stats.ctimeMs, file });

    try {
        return await file;
    }

    catch( error ) {
        remembered.delete(key);

        if( error.code === 'ENOENT' )
            return null;

        throw error;
    }
}

function referencesOf(kind, content) {
    try {
        switch( kind ) {
            case 'page':     return referencesOfPage(content.toString('utf8'));
            case 'module':   return referencesOfScript(content.toString('utf8'));
            case 'manifest': return referencesOfManifest(content.toString('utf8'));
            case 'styles':   return referencesOfStyles(content.toString('utf8'));
        }
    }

    catch {
        // a file that cannot be read as what it should be refers to nothing
    }

    return [];
}

/**
 * The path in the web folder that an address means; null when it is not a file of the web folder.
 * @param {string} address as it is written in the file
 * @param {string} from the path of the file that it is written in ("" for the page, which is "/")
 */
function resolveReference(address, from) {
    let url;

    try {
        url = new URL(address, `${SITE}/${from}`);
    }

    catch {
        return null;
    }

    // another site, or no file at all (data:, blob:, node:url)
    if( url.origin !== SITE )
        return null;

    let relativePath;

    try {
        relativePath = decodeURIComponent(url.pathname).substring(1);
    }

    catch {
        return null;
    }

    if( relativePath === '' )
        return ENTRY;

    if( relativePath.endsWith('/') || relativePath.includes('\0') || relativePath.split(/[\\/]/).includes('..') )
        return null;

    return relativePath;
}


// --------------------------------------------------------------------------------------------------
// what each kind of file refers to
// --------------------------------------------------------------------------------------------------

/** The kinds of links that make a browser load a file, and what kind of file each one loads. */
const LINK_KINDS = {
    manifest: 'manifest', stylesheet: 'styles', modulepreload: 'module', preload: 'file',
    icon: 'file', 'apple-touch-icon': 'file', 'apple-touch-icon-precomposed': 'file', 'mask-icon': 'file'
};

function referencesOfPage(html) {
    const references = [];
    const text = html.replace(/<!--[\s\S]*?-->/g, '');

    for( const [, attributeText, script] of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi) ) {
        const attributes = attributesOf(attributeText);

        if( attributes.src )
            references.push({ address: attributes.src, kind: 'module' });

        // a script that is written in the page can import modules too
        else if( !attributes.type || /^(module|text\/javascript|application\/javascript)$/i.test(attributes.type) )
            references.push(...referencesOfScript(script));
    }

    for( const [, attributeText] of text.matchAll(/<link\b([^>]*)>/gi) ) {
        const attributes = attributesOf(attributeText);
        const kind = ( attributes.rel || '' ).toLowerCase().split(/\s+/).map(rel => LINK_KINDS[rel]).find(Boolean);

        if( attributes.href && kind )
            references.push({ address: attributes.href, kind });
    }

    return references;
}

/** The attributes of a tag, with lower-case names. */
function attributesOf(text) {
    const attributes = { };

    for( const [, name, double, single, bare] of text.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g) )
        attributes[name.toLowerCase()] = ( double ?? single ?? bare ?? '' ).trim();

    return attributes;
}

function referencesOfManifest(json) {
    const manifest = JSON.parse(json.replace(/^\uFEFF/, ''));

    return ( Array.isArray(manifest?.icons) ? manifest.icons : [] )
        .filter(icon => typeof icon?.src === 'string')
        .map(icon => ({ address: icon.src, kind: 'file' }));
}

function referencesOfStyles(css) {
    const references = [];
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');

    for( const [, double, single] of text.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/gi) )
        references.push({ address: double ?? single, kind: 'styles' });

    for( const [, double, single, bare] of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi) )
        references.push({ address: double ?? single ?? bare, kind: 'file' });

    return references;
}

/**
 * The modules that a script names: in import and export-from statements, in import('...') and in
 * new URL('...', import.meta.url). An address that the script computes cannot be known here.
 *
 * The script is cut into its words first, so that something that only looks like an import (in a
 * comment, in a text) is not taken for one.
 */
function referencesOfScript(source) {
    const tokens = tokenize(source);
    const references = [];

    // (a name without a path, like 'express' or 'node:fs', is no file of the web folder: a browser
    // does not load such a module)
    const add = address => {
        if( /^\.{0,2}\//.test(address) || /^https?:/i.test(address) )
            references.push({ address, kind: 'module' });
    };

    const is = (index, value) => tokens[index]?.value === value && tokens[index].type !== 'text';

    for( let index = 0; index < tokens.length; ++index ) {
        const token = tokens[index];

        // (a property that happens to be called import or export is something else)
        if( token.type !== 'word' || is(index - 1, '.') )
            continue;

        if( token.value === 'import' ) {
            // import './module.js'
            if( tokens[index + 1]?.type === 'text' )
                add(tokens[index + 1].value);

            // import('./module.js')
            else if( is(index + 1, '(') ) {
                if( tokens[index + 2]?.type === 'text' && ( is(index + 3, ')') || is(index + 3, ',') ) )
                    add(tokens[index + 2].value);
            }

            // import { a, b } from './module.js'   (but not import.meta)
            else if( !is(index + 1, '.') ) {
                const address = addressAfterFrom(tokens, index + 1);

                if( address !== null )
                    add(address);
            }
        }

        // export { a, b } from './module.js', export * from './module.js'
        else if( token.value === 'export' && ( is(index + 1, '{') || is(index + 1, '*') ) ) {
            const address = addressAfterFrom(tokens, index + 1);

            if( address !== null )
                add(address);
        }

        // new URL('./file', import.meta.url)
        else if( token.value === 'URL' && is(index - 1, 'new') && is(index + 1, '(') && tokens[index + 2]?.type === 'text' && is(index + 3, ',') &&
                 is(index + 4, 'import') && is(index + 5, '.') && is(index + 6, 'meta') && is(index + 7, '.') && is(index + 8, 'url') ) {
            references.push({ address: tokens[index + 2].value, kind: 'file' });
        }
    }

    return references;
}

/** The address that follows "from" at the end of the names of an import or export statement, or null. */
function addressAfterFrom(tokens, start) {
    for( let index = start; index < tokens.length; ++index ) {
        const token = tokens[index];

        if( token.type === 'text' ) {
            if( tokens[index - 1].type === 'word' && tokens[index - 1].value === 'from' )
                return token.value;

            // (a name that is written as a text: export { "a b" as c } from …)
        }

        else if( token.type !== 'word' && !'{},*'.includes(token.value) )
            return null;
    }

    return null;
}

// a slash after one of these words starts a regular expression, not a division
const WORDS_BEFORE_EXPRESSION = new Set([
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'
]);

/**
 * Cuts JavaScript into words, texts ('…' and "…", with what they say), numbers and signs. Comments
 * are left out; of a template and of a regular expression only the place is kept (the code inside
 * ${…} of a template is cut into its parts like the rest).
 * @returns {Array<{ type: 'word'|'text'|'number'|'sign'|'other', value: string }>}
 */
function tokenize(source) {
    const tokens = [];
    const length = source.length;
    let position = source.startsWith('#!') ? source.indexOf('\n') >>> 0 : 0;

    const regularExpressionCanStart = () => {
        const last = tokens.at(-1);

        if( !last || last.type === 'sign' )
            return !last || !')]}'.includes(last.value);

        return last.type === 'word' && WORDS_BEFORE_EXPRESSION.has(last.value);
    };

    // the code up to the brace that closes ${ of a template (or to the end)
    const code = insideTemplate => {
        let depth = 0;

        while( position < length ) {
            const character = source[position];
            const next = source[position + 1];

            if( character === '/' && next === '/' ) {
                const end = source.indexOf('\n', position);
                position = ( end < 0 ) ? length : end;
            }

            else if( character === '/' && next === '*' ) {
                const end = source.indexOf('*/', position + 2);
                position = ( end < 0 ) ? length : end + 2;
            }

            else if( character === '\'' || character === '"' ) {
                let value = '';

                for( ++position; position < length && source[position] !== character && source[position] !== '\n'; ++position ) {
                    if( source[position] === '\\' )
                        ++position;

                    value += source[position] ?? '';
                }

                ++position;
                tokens.push({ type: 'text', value });
            }

            else if( character === '`' ) {
                for( ++position; position < length && source[position] !== '`'; ++position ) {
                    if( source[position] === '\\' ) {
                        ++position;
                    }

                    else if( source[position] === '$' && source[position + 1] === '{' ) {
                        position += 2;
                        code(true);
                    }
                }

                ++position;
                tokens.push({ type: 'other', value: '`' });
            }

            else if( character === '/' && regularExpressionCanStart() ) {
                const end = endOfRegularExpression(source, position);

                if( end < 0 ) {
                    tokens.push({ type: 'sign', value: '/' });
                    ++position;
                }

                else {
                    tokens.push({ type: 'other', value: '/' });
                    position = end;
                }
            }

            else if( /[A-Za-z_$\u0080-\uFFFF]/.test(character) ) {
                const start = position;

                while( position < length && /[\w$\u0080-\uFFFF]/.test(source[position]) )
                    ++position;

                tokens.push({ type: 'word', value: source.substring(start, position) });
            }

            else if( /[0-9]/.test(character) || ( character === '.' && /[0-9]/.test(next ?? '') ) ) {
                const start = position;

                while( position < length && /[\w.]/.test(source[position]) )
                    ++position;

                tokens.push({ type: 'number', value: source.substring(start, position) });
            }

            else if( /\s/.test(character) ) {
                ++position;
            }

            else {
                if( insideTemplate && character === '{' )
                    ++depth;

                // the end of ${…}: the template goes on
                if( insideTemplate && character === '}' && depth-- === 0 )
                    return;

                tokens.push({ type: 'sign', value: character });
                ++position;
            }
        }
    };

    code(false);

    return tokens;
}

/** Where the regular expression that starts at a slash ends; -1 when it is not one (no end on its line). */
function endOfRegularExpression(source, start) {
    let inClass = false;

    for( let position = start + 1; position < source.length; ++position ) {
        const character = source[position];

        if( character === '\n' )
            return -1;

        if( character === '\\' )
            ++position;

        else if( character === '[' )
            inClass = true;

        else if( character === ']' )
            inClass = false;

        else if( character === '/' && !inClass ) {
            // (its flags follow)
            for( ++position; /[a-z]/i.test(source[position] ?? ''); ++position );

            return position;
        }
    }

    return -1;
}
