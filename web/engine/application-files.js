/**
 * What the files of an application say about it: its PFF files, and the specification that CSPro adds
 * when it deploys an application.
 *
 * The page (index.js), the applications of the device (app-library.js) and the server (server/app.js)
 * all read them here, so that they come to the same conclusions.
 */

/** What a PFF can run: the values of AppType. "Entry" is CSEntry. */
const APP_TYPES = ['Entry', 'Batch', 'Tabulation', 'Frequencies', 'Sort', 'Export', 'Reformat', 'Compare', 'Concatenate', 'Pack', 'Index',
                   'Sync', 'ParadataConcatenate', 'Excel2CSPro', 'Deploy', 'View'];

/** The name of the program decides what it is, whatever AppType says (but not what is packed or viewed). */
const APP_TYPE_OF_PROGRAM = {
    ent: 'Entry', pen: 'Entry', bch: 'Batch', xtb: 'Tabulation', fqf: 'Frequencies', ssf: 'Sort', exf: 'Export', cmp: 'Compare',
    cspack: 'Pack', xl2cs: 'Excel2CSPro'
};

const LISTINGS = ['Always', 'Hidden', 'Never'];

const PFF_SECTIONS = new Set(['[dataentryinit]', '[files]', '[externalfiles]', '[userfiles]', '[parameters]', '[dataentryids]', '[pipeline]']);

/** The names of the specification of a deployment (package.csds in the older versions of CSPro). */
export const SPECIFICATION_NAMES = ['package.json', 'package.csds'];

/**
 * The text of a file that CSPro wrote, or somebody with an editor: Unicode when the file says so with its
 * first bytes or when it is UTF-8, else the characters of Windows for Western Europe.
 * @param {Uint8Array} bytes
 * @returns {string} without the mark at its start
 */
export function decodeText(bytes) {
    if( bytes[0] === 0xFF && bytes[1] === 0xFE )
        return new TextDecoder('utf-16le').decode(bytes);

    if( bytes[0] === 0xFE && bytes[1] === 0xFF )
        return new TextDecoder('utf-16be').decode(bytes);

    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }

    catch {
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

/**
 * Reads the PFF that has these bytes.
 *
 * CSPro says with the first bytes of a file that it is UTF-8. A file that does not say so counts as one with the
 * characters of Windows, also when it is UTF-8 (many editors save it like that): the names of the files in it are
 * others then than what was meant, for the engine and so for everybody. Only the description is what was meant,
 * because people read it.
 *
 * @param {Uint8Array} bytes
 * @returns {object} see parsePff
 */
export function readPff(bytes) {
    const meant = parsePff(decodeText(bytes));
    const isMarked = [[0xEF, 0xBB, 0xBF], [0xFF, 0xFE], [0xFE, 0xFF]].some(mark => mark.every((byte, index) => bytes[index] === byte));

    return isMarked ? meant : { ...parsePff(new TextDecoder('windows-1252').decode(bytes)), description: meant.description };
}

/**
 * Reads a PFF as the engine reads it (CSpecFile::GetLine in zUtilO/SpecFile.cpp, PFF::LoadPifFile and
 * PFF::SetCommandArgumentPair in zAppO/PFF.cpp):
 *
 *   - nothing counts before the line [Run Information], nor in a section that the engine does not know;
 *   - a command counts in all the other sections. When it is given twice, the last one counts, except
 *     for the data files, of which there can be several;
 *   - in [ExternalFiles] and [UserFiles], a name that is no command is that of a file;
 *   - a line that ends with "&" goes on in the next one; a line that starts with a dot is a comment.
 *
 * @param {string} text
 * @returns {{ appType: string|null, description: string, listing: string, application: string, onExit: string, dataFiles: string[] }}
 *          appType: one of APP_TYPES, null for one that the engine does not know; listing: "Always",
 *          "Hidden" or "Never"; application: the program; onExit: what runs next; dataFiles: the files
 *          that the application works with. All the paths are as they are in the PFF (see resolvePffPath).
 */
export function parsePff(text) {
    const pff = { appType: 'Entry', description: '', listing: 'Always', application: '', onExit: '', dataFiles: [] };
    let isStarted = false;
    let section = '';

    const addDataFile = value => {
        if( value !== '' )
            pff.dataFiles.push(value);
    };

    // (a connection string goes on after the path, "Data.csdb|type=...", and can be the address of
    // something that is not a file)
    const addConnection = value => {
        const [resource] = value.split('|');

        if( !/^[a-z][a-z0-9+.-]+:/i.test(resource) )
            addDataFile(resource.trim());
    };

    // (the engine has a character for a new line in a command)
    for( const line of joinLines(text).map(joined => joined.replaceAll('\u2424', '\n')) ) {
        const equals = line.indexOf('=');
        const command = ( ( equals < 0 ) ? line : line.substring(0, equals) ).trim().toLowerCase();
        const value = ( equals < 0 ) ? '' : line.substring(equals + 1).trim();

        if( !isStarted ) {
            isStarted = command === '[run information]';
            continue;
        }

        if( command.startsWith('[') )
            section = PFF_SECTIONS.has(command) ? command : null;

        if( command === '' || command.startsWith('[') || section === null )
            continue;

        switch( command ) {
            case 'apptype':
                pff.appType = findName(APP_TYPES, value);
                break;

            case 'description':
                pff.description = value;
                break;

            case 'showinapplicationlisting':
                pff.listing = findName(LISTINGS, value) ?? 'Always';
                break;

            case 'application':
                pff.application = value;

                if( pff.appType !== 'Pack' && pff.appType !== 'View' )
                    pff.appType = APP_TYPE_OF_PROGRAM[extensionOf(value)] ?? pff.appType;

                break;

            case 'onexit':
                pff.onExit = value;
                break;

            case 'inputdata':
            case 'outputdata':
                addConnection(value);
                break;

            case 'paradata':
            case 'writedata':
            case 'savearray':
            case 'commonstore':
                addDataFile(value);
                break;

            default:
                if( section === '[externalfiles]' )
                    addConnection(value);

                else if( section === '[userfiles]' )
                    addDataFile(value);
        }
    }

    return pff;
}

/** The lines of a file of CSPro, those that are continued put together, without the empty ones and the comments. */
function joinLines(text) {
    const lines = [];
    let joined = '';

    for( const part of text.split(/\r\n|\n|\r/) ) {
        if( part.length > 1 && part.endsWith('&') ) {
            joined += part.slice(0, -1);
            continue;
        }

        joined += part;

        if( joined !== '' && !joined.startsWith('.') )
            lines.push(joined);

        joined = '';
    }

    return lines;
}

function findName(names, value) {
    return names.find(name => name.toLowerCase() === value.toLowerCase()) ?? null;
}

/** The extension of a file, in small letters and without the dot. */
export function extensionOf(path) {
    return /\.([^.\\/]*)$/.exec(path)?.[1].toLowerCase() ?? '';
}

/**
 * The path of a file that a PFF names.
 * @param {string} pffPath the path of the PFF, from the root: "/CSPro/csentry/Survey/Survey.pff"
 * @param {string} path the path as the PFF has it, from the folder of the PFF: "..\\Data\\Survey.csdb"
 * @returns {string} from the root: "/CSPro/csentry/Data/Survey.csdb"
 */
export function resolvePffPath(pffPath, path) {
    const nativePath = path.replaceAll('\\', '/');
    const parts = [];

    for( const part of ( nativePath.startsWith('/') ? nativePath : `${pffPath}/../${nativePath}` ).split('/') ) {
        if( part === '..' )
            parts.pop();

        else if( part !== '' && part !== '.' )
            parts.push(part);
    }

    return `/${parts.join('/')}`;
}

/**
 * The compiled program that the PFF of an entry application starts, from the root; null when it names none.
 * (A PFF can name the program by its sources: the engine then takes the .pen next to them.)
 */
export function resolvePffProgram(pffPath, pff) {
    return ['ent', 'pen'].includes(extensionOf(pff.application)) ? resolvePffPath(pffPath, pff.application.replace(/\.ent$/i, '.pen')) : null;
}

/** What a PFF starts, for the operator: "a tabulation". */
export function describeAppType(appType) {
    switch( appType ) {
        case 'Entry':               return 'data entry';
        case 'Batch':               return 'a batch edit';
        case 'Tabulation':          return 'a tabulation';
        case 'Frequencies':         return 'frequencies';
        case 'Sync':                return 'a synchronization';
        case 'ParadataConcatenate': return 'the tool that concatenates paradata';
        case 'Excel2CSPro':         return 'the tool that converts Excel files';
        case 'Deploy':              return 'the deployment of an application';
        case 'View':                return 'a page to view';
        case null:                  return 'something unknown';
        default:                    return `the tool "${appType}"`;
    }
}

/** Whether a file of an application has the name of the specification of a deployment. */
export function isSpecificationPath(path) {
    return SPECIFICATION_NAMES.includes(path.substring(path.lastIndexOf('/') + 1).toLowerCase());
}

/**
 * Reads the specification of a deployment.
 * @param {string} text
 * @returns {{ name: string, files: string[], onlyOnFirstInstall: string[] }|null} the name of the
 *          application, all its files, and those that an update does not replace: paths from the folder of the
 *          specification; null when it is something else (a package.json of JavaScript)
 */
export function parseSpecification(text) {
    let specification;

    try {
        specification = JSON.parse(text);
    }

    catch {
        return null;
    }

    const files = Array.isArray(specification?.files) ? specification.files.filter(file => typeof file?.path === 'string') : [];
    const pathsOf = some => some.map(file => normalizeRelativePath(file.path)).filter(path => path !== null);

    if( files.length === 0 )
        return null;

    return {
        name: ( typeof specification.name === 'string' ) ? specification.name.trim() : '',
        files: pathsOf(files),
        onlyOnFirstInstall: pathsOf(files.filter(file => file.onlyOnFirstInstall === true)),

        // (what was in each file when the application was deployed: its MD5, by the path in small letters)
        signatures: Object.fromEntries(files.filter(file => typeof file.signature === 'string' && normalizeRelativePath(file.path) !== null)
                                            .map(file => [normalizeRelativePath(file.path).toLowerCase(), file.signature.toLowerCase()]))
    };
}

/**
 * A relative path with forward slashes and without "." parts; null when it is empty, absolute in a
 * way that cannot be made relative, or leaves the folder ("..").
 */
export function normalizeRelativePath(path) {
    if( typeof path !== 'string' || path.includes('\0') )
        return null;

    const parts = [];

    for( const part of path.split(/[\\/]+/) ) {
        if( part === '' || part === '.' )
            continue;

        // a drive letter, or a way out of the folder
        if( part === '..' || part.includes(':') )
            return null;

        // (a Mac can write "é" as an "e" and an accent; a PFF, which Windows wrote, has it in one piece)
        parts.push(part.normalize('NFC'));
    }

    return ( parts.length > 0 ) ? parts.join('/') : null;
}
