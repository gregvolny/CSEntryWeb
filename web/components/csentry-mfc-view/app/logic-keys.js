/**
 * The keys and the characters as the functions OnKey and OnChar of logic know them. An application that has these
 * functions gets everything that the operator types in a field before the field does: it can take a key away, put
 * another one in its place or move the case. The numbers are those of Windows, where the functions come from
 * (CSEntry/DEBaseEdit.cpp and DEEdit.cpp; the topics "OnKey Global Function" and "OnChar Global Function" of
 * CSPro's help).
 */

// what a key has more with Shift, Ctrl and Alt
const SHIFT = 1000;
const CTRL = 2000;
const ALT = 4000;

/** The keys that are no characters. */
const NAMES = {
    8: 'Backspace', 9: 'Tab', 13: 'Enter', 27: 'Escape', 33: 'PageUp', 34: 'PageDown', 35: 'End', 36: 'Home',
    37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 45: 'Insert', 46: 'Delete'
};

/** The characters of the other keys, without and with Shift. (Only those of an American keyboard are known here.) */
const CHARACTERS = {
    32: '  ', 48: '0)', 49: '1!', 50: '2@', 51: '3#', 52: '4$', 53: '5%', 54: '6^', 55: '7&', 56: '8*', 57: '9(',
    186: ';:', 187: '=+', 188: ',<', 189: '-_', 190: '.>', 191: '/?', 192: '`~', 219: '[{', 220: '\\|', 221: ']}', 222: '\'"'
};

/** The keys of the number pad, which are not those with the same characters. */
const NUMBER_PAD = {
    106: ['*', 'NumpadMultiply'], 107: ['+', 'NumpadAdd'], 109: ['-', 'NumpadSubtract'], 110: ['.', 'NumpadDecimal'], 111: ['/', 'NumpadDivide']
};

/** The numbers that Firefox has for some keys, and those of the others. */
const OTHER_NUMBERS = { 59: 186, 61: 187, 173: 189 };

/** Keys that do nothing alone. (On Windows they too go to OnKey, as 1016, 2017 and 4018.) */
const ALONE = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Dead', 'Process', 'Unidentified', 'ContextMenu'];

/** The characters that keys without one of their own are for OnChar, as Windows has them. */
const CONTROL_CHARACTERS = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27 };

/**
 * The number that a key has for OnKey.
 * @param {KeyboardEvent} event
 * @returns {number|null} null for a key that OnKey is not asked about: one that does nothing alone, and one with which
 *          the browser copies, pastes, selects or undoes, because it does that at once or not at all
 */
export function numberOfKey(event) {
    const { key, keyCode, shiftKey, ctrlKey, altKey, metaKey } = event;

    if( metaKey || event.isComposing || !( keyCode > 0 && keyCode < 1000 ) || ALONE.includes(key) )
        return null;

    if( ( ctrlKey && !altKey && /^[acvxyz]$/i.test(key) ) || ( ( ctrlKey || shiftKey ) && key === 'Insert' ) )
        return null;

    return ( OTHER_NUMBERS[keyCode] ?? keyCode ) + ( shiftKey ? SHIFT : 0 ) + ( ctrlKey ? CTRL : 0 ) + ( altKey ? ALT : 0 );
}

/**
 * The key that has a number: what OnKey wants in the place of another key.
 * @param {number} number
 * @param {object} [options]
 * @param {boolean} [options.capsLock] whether letters are capitals without Shift
 * @returns {object|null} what an event of that key says, and isCharacter; null: there is no such key
 */
export function keyOfNumber(number, { capsLock = false } = { }) {
    const keyCode = number % 1000;
    const flags = Math.floor(number / 1000);

    if( !Number.isInteger(number) || flags < 0 || flags > 7 )
        return null;

    const shiftKey = ( flags & 1 ) !== 0;
    const ctrlKey = ( flags & 2 ) !== 0;
    const altKey = ( flags & 4 ) !== 0;

    let key;
    let code = '';

    if( keyCode >= 65 && keyCode <= 90 ) {
        const letter = String.fromCharCode(keyCode);

        key = ( shiftKey !== capsLock ) ? letter : letter.toLowerCase();
        code = `Key${letter}`;
    }

    else if( keyCode >= 96 && keyCode <= 105 ) {
        key = String(keyCode - 96);
        code = `Numpad${key}`;
    }

    else if( keyCode >= 112 && keyCode <= 123 )
        key = code = `F${keyCode - 111}`;

    else if( keyCode in NUMBER_PAD )
        [key, code] = NUMBER_PAD[keyCode];

    else if( keyCode in NAMES )
        key = code = NAMES[keyCode];

    else if( keyCode in CHARACTERS )
        key = CHARACTERS[keyCode][shiftKey ? 1 : 0];

    else
        return null;

    return { key, code, shiftKey, ctrlKey, altKey, metaKey: false, capsLock, isCharacter: key.length === 1 && !ctrlKey && !altKey };
}

/**
 * The character that a key is for OnChar.
 * @returns {number|null} null: none
 */
export function characterOfKey({ key, isCharacter }) {
    return isCharacter ? key.codePointAt(0) : ( CONTROL_CHARACTERS[key] ?? null );
}

/** The key for a character that OnChar wants in the place of another one; null: there is no such character. */
export function keyOfCharacter(character) {
    const name = Object.keys(CONTROL_CHARACTERS).find(candidate => CONTROL_CHARACTERS[candidate] === character);

    if( name )
        return { key: name, code: name, isCharacter: false };

    return ( Number.isInteger(character) && character >= 32 && character <= 0x10FFFF ) ? { key: String.fromCodePoint(character), code: '', isCharacter: true } : null;
}
