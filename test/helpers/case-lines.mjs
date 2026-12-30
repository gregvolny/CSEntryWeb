// The cases of a data file as lines of text that can be compared with a file of expected ones, whatever levels their
// dictionary has: see deep-levels.test.mjs.

import { tablesOf } from './entry.mjs';

/** The columns that hold a row and the rows below it together, and the number of an occurrence. */
const isKept = column => !/(^|-)id$/.test(column) && column !== 'occ';

/** "a6=5, d6=e6-1": the items of a row that have a value. */
const itemsOf = row => Object.entries(row).filter(([column, value]) => isKept(column) && value !== null && value !== '').map(([column, value]) => `${column}=${value}`).join(', ');

const inOrder = rows => [...rows].sort((one, two) => ( one.occ ?? 1 ) - ( two.occ ?? 1 ));

/**
 * Each case with its key and its level, its notes, and a line for each of its nodes: the ID of the node and what its records
 * have. The nodes of a lower level stand further to the right. What differs from run to run is left out: the UUIDs, the times
 * and the device.
 * @param {Uint8Array} bytes the data file
 * @returns {Promise<string[]>}
 */
export async function caseLines(bytes) {
    const tables = await tablesOf(bytes);
    const lines = [];

    const visit = (level, node, indent) => {
        const id = `level-${level}-id`;
        const isBelow = row => row[id] === node[id];
        const records = Object.entries(tables).filter(([table, rows]) => !table.startsWith('level-') && rows.length > 0 && id in rows[0]);

        lines.push(`${indent}level ${level}: ` + [itemsOf(node), ...records.flatMap(([table, rows]) => inOrder(rows.filter(isBelow))
            .map(row => `${table}${'occ' in row ? `[${row.occ}]` : ''} ${itemsOf(row)}`))].join(' | '));

        inOrder(( tables[`level-${level + 1}`] ?? [] ).filter(isBelow)).forEach(below => visit(level + 1, below, `${indent}  `));
    };

    for( const summary of [...tables.cases].sort((one, two) => one.file_order - two.file_order) ) {
        // (a file without independent levels does not say the level: it is the first one)
        const level = summary.root_level ?? 1;

        lines.push(`case ${summary.key} of level ${level}${summary.deleted ? ', deleted' : ''}` +
            ( summary.partial_save_mode ? `, partially saved (${summary.partial_save_mode}) at ${summary.partial_save_field_name}` : '' ));

        for( const note of tables.notes.filter(({ case_id: id }) => id === summary.id) )
            lines.push(`  note on ${note.field_name}${note.level_key ? ` of ${note.level_key}` : ''}: ${note.content}`);

        tables[`level-${level}`].filter(row => row['case-id'] === summary.id).forEach(root => visit(level, root, '  '));
    }

    return lines;
}
