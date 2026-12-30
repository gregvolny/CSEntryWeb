/**
 * What the page tells the operator when the engine does not open an application.
 *
 * The engine says why in its own words, which are those of CSEntry on a device ("Update the software
 * on this device") or of its code ("Could not open the serialization archive"). The page knows the
 * engine's texts by a part of them and adds what an operator of CSEntry Web can do. The texts are in
 * CSPro-DS: Application::serialize (zAppO/Application.cpp), Serializer::OpenInputArchive
 * (zToolsO/serializer.cpp), PenSerializer (zToolsO/PenSerializer.h) and
 * CompiledApplicationModuleLoaderHelper::CompileScript (zEngineO/JavaScriptProcessor.cpp),
 * CNPifFile (zBridgeO/NPff.cpp) and message 89273 (CSProRuntime.en.mgf); test/pen-versions.test.mjs
 * fails when one of them changes.
 */

// the oldest CSPro whose compiled applications the engine runs
const OLDEST_VERSION = 7.7;

const TELL = 'Tell the person who gave you the application what is written here.';

const UPDATE = 'There may be a newer CSEntry Web: on the start page, choose "Check for an update".';

const DAMAGED = 'The compiled program of this application (its .pen file) is damaged, or it is not a compiled application. ' +
                'Install the application again; if it still does not open, ask for a new copy of it.';

// CSPro numbers the formats of its files by its versions: 820001 was the first one of CSPro 8.2, so 2000000 would come with
// CSPro 20. A number that is larger is what a damaged file has in this place.
const IMPOSSIBLE_SERIALIZER = 2000000;
const IMPOSSIBLE_ITERATION = 100;

/** What the start page says when the engine did not open an application and said nothing. */
export const NOT_SAID = 'The engine did not say why. Install the application again; if it still does not open, ask for a new copy of it.';

/**
 * @param {string} said what the engine said in its window
 * @returns {{ text: string, needsNewerEngine: boolean }|null} the explanation; null when the page has
 *          nothing to add to the engine's text
 */
export function explainLoadProblem(said) {
    const text = explain(String(said ?? ''));

    return ( text !== null ) ? { text, needsNewerEngine: text.includes(UPDATE) } : null;
}

function explain(text) {
    let found;

    // compiled by a newer CSPro: the format of the compiled application is newer ...
    if( /compiled using a newer version of the software/.test(text) ) {
        found = /\(serializer (\d+)\.(\d+)\)/.exec(text);

        if( found && ( Number(found[1]) >= IMPOSSIBLE_SERIALIZER || Number(found[2]) >= IMPOSSIBLE_ITERATION ) )
            return DAMAGED;

        return `This application was compiled by a newer CSPro than this CSEntry Web can run. ${UPDATE} ` +
               `If the application still does not open after that, CSEntry Web has to be updated on its server to the version of that CSPro. ${TELL}`;
    }

    // ... or the version of CSPro is later. (A damaged file gives the same sentence, with a number that is no version.)
    if( ( found = /created using version (\S+?)\. You cannot run this file on this older version of CSPro \((\d+\.\d)\)/.exec(text) ) ) {
        if( /^\d{1,2}\.\d$/.test(found[1]) ) {
            return `This application was compiled by CSPro ${found[1]}; this CSEntry Web runs applications compiled by CSPro ${OLDEST_VERSION} up to ${found[2]}. ${UPDATE} ` +
                   `If the application still does not open after that, CSEntry Web has to be updated on its server, or the application compiled again with CSPro ${found[2]}. ${TELL}`;
        }

        return DAMAGED;
    }

    // compiled before CSPro 7.7 (the engine names the version that the file gives, which a damaged file gets wrong)
    if( ( found = /(\d+\.\d) can no longer run applications created using old versions of CSPro \((-?(?:\d+\.\d|nan|inf))\)/.exec(text) ) ) {
        if( !( Number(found[2]) >= 1 ) )
            return DAMAGED;

        const by = ( Number(found[2]) < OLDEST_VERSION ) ? `CSPro ${found[2]}, which is too old` : 'a version of CSPro that is too old';

        return `This application was compiled by ${by}: this CSEntry Web runs applications compiled by CSPro ${OLDEST_VERSION} up to ${found[1]}. ` +
               `It has to be compiled again with such a CSPro (in CSPro Designer: File, Publish Entry Application) and installed again. ${TELL}`;
    }

    // no .pen: the sources were installed, or the .pen was left out
    if( ( found = /Could not open the serialization archive: (?:.*[\\/])?([^\\/]+\.pen)\s*$/i.exec(text) ) ) {
        return `The compiled program of this application, ${found[1]}, is not on this device. CSEntry Web runs compiled applications only. ` +
               'In CSPro Designer, make the .pen file (File, Publish Entry Application) or deploy the application (File, Publish and Deploy), ' +
               `then install the folder again with the .pen file in it. ${TELL}`;
    }

    // JavaScript kept as bytecode only
    if( /JavaScript bytecode is not compatible/.test(text) ) {
        return 'This application keeps its JavaScript only as bytecode for the computer that compiled it, which a browser cannot run. ' +
               'It has to be compiled again with its scripts kept (in CSPro Designer: the properties of the application, JavaScript, ' +
               `"Scripts and bytecode" or "Scripts only") and installed again. ${TELL}`;
    }

    // not a compiled application, or a damaged one
    if( /Error reading from the serialization archive|The serialization archive is not valid|String conserver index not valid|Error closing the serialization archive/.test(text) ||
        /There was an error reading from the binary file|Verify that the file exists and that it is a valid CSPro \.pen file/.test(text) ) {
        return DAMAGED;
    }

    return null;
}
