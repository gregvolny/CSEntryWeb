// The recorded runs of applications that enter their cases themselves (deep-levels.test.mjs): files of text, test/fixtures/<name>/expected.
//
//     start: Application=Deep20Entry_IL.pen, StartMode=Add, StartLevel=L6_LEVEL        a start file (.pff), with these settings
//     L00 preproc mode=1 parameter=                                                    what the application wrote to results.txt
//     …
//     start: …                                                                         the next one, on the same data file
//     …
//     cases:                                                                           what the data file has in the end (case-lines.mjs)
//     …

export const START = 'start: ';
export const CASES = 'cases:';

/** The start file of a line "start: …". */
export function startFileOf(line, dataFile) {
    const { Application, Parameter = '', ...entry } = Object.fromEntries(line.slice(START.length).split(', ').map(setting => setting.split(/=(.*)/s).slice(0, 2)));

    return [
        '[Run Information]', 'Version=CSPro 8.1', 'AppType=Entry', '',
        '[DataEntryInit]', 'OperatorID=operator', ...Object.entries({ AutoAdd: 'No', ...entry }).map(([name, value]) => `${name}=${value}`), '',
        '[Files]', `Application=.\\${Application}`, `InputData=.\\${dataFile}`, '',
        '[Parameters]', `Parameter=${Parameter}`, ''
    ].join('\r\n');
}

/** The lines of a text without what differs from run to run: each UUID is named by its order. */
export function comparable(lines) {
    const uuids = [];

    return lines.map(line => line.trimEnd().replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, uuid => {
        if( !uuids.includes(uuid) )
            uuids.push(uuid);

        return `<uuid ${uuids.indexOf(uuid) + 1}>`;
    }));
}
