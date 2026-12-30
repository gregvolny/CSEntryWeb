// Small files that the engine takes for compiled applications (.pen) as long as it looks only at the
// numbers at their start. The installer asks the engine about a program before it writes it, so its
// tests need programs that pass. What a .pen starts with is in test/pen-versions.test.mjs.

import { packBzip2, unpackBzip2 } from './bzip2.mjs';

const START_LENGTH = 17;

// the mark of an application (PENHeaderID in Application::serialize, zAppO/Application.cpp)
const MARK = 20121109 + 19820605 + 19790404 + 19490117 + 19400129;

/**
 * A program that has a text in the place of its application.
 * @param {string} text
 * @param {object} [numbers] serializer: the number of the serializer that wrote it; version: the version
 *        of CSPro that compiled it (those of CSPro 8.0 when they are not given)
 */
export function makeProgram(text, { serializer = 800004, version = 8.0 } = { }) {
    const content = new TextEncoder().encode(text);
    const bytes = new Uint8Array(START_LENGTH + content.length);
    const view = new DataView(bytes.buffer);

    view.setInt32(0, serializer, true);
    view.setInt32(5, MARK, true);
    view.setFloat64(9, version, true);
    bytes.set(content, START_LENGTH);

    return packBzip2(bytes);
}

/** The text of such a program. */
export function textOfProgram(program) {
    return new TextDecoder().decode(unpackBzip2(program).subarray(START_LENGTH));
}
