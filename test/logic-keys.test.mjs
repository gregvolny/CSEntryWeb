// The keys and the characters as the functions OnKey and OnChar of logic know them. The numbers are those that CSPro's
// help gives (its topics "OnKey Global Function" and "OnChar Global Function"): the logic of an application has them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { characterOfKey, keyOfCharacter, keyOfNumber, numberOfKey } from '../web/components/csentry-mfc-view/app/logic-keys.js';

/** What a browser says about a key that is pressed: its name, its number, and what is held down with it ("Shift+Ctrl"). */
const press = ( key, keyCode, held = '' ) => ({
    key, keyCode, shiftKey: /Shift/.test(held), ctrlKey: /Ctrl/.test(held), altKey: /Alt/.test(held), metaKey: /Meta/.test(held)
});

/** The keys of the help, with their numbers: [what the browser calls it, the number]. */
const KEYS = [
    ...[...'0123456789'].map((digit, index) => [digit, 48 + index]),
    ...[...'abcdefghijklmnopqrstuvwxyz'].map((letter, index) => [letter, 65 + index]),
    ...Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 112 + index]),
    ['Backspace', 8], ['Tab', 9], ['Enter', 13], ['Escape', 27], [' ', 32], ['PageUp', 33], ['PageDown', 34], ['End', 35], ['Home', 36],
    ['ArrowLeft', 37], ['ArrowUp', 38], ['ArrowRight', 39], ['ArrowDown', 40], ['Insert', 45], ['Delete', 46],
    ['*', 106], ['+', 107], ['-', 109], ['.', 110], ['/', 111],
    [';', 186], ['=', 187], [',', 188], ['-', 189], ['.', 190], ['/', 191], ['`', 192], ['[', 219], ['\\', 220], [']', 221], ['\'', 222]
];

describe('The keys that logic gets with OnKey', () => {
    it('have the numbers of the help', () => {
        for( const [key, number] of KEYS )
            assert.equal(numberOfKey(press(key, number)), number, key);
    });

    it('have 1000 more with Shift, 2000 with Ctrl and 4000 with Alt', () => {
        const numbers = ['', 'Shift', 'Ctrl', 'Shift+Ctrl', 'Alt', 'Alt+Shift', 'Alt+Ctrl', 'Alt+Shift+Ctrl'].map(held => numberOfKey(press('e', 69, held)));

        assert.deepEqual(numbers, [69, 1069, 2069, 3069, 4069, 5069, 6069, 7069]);

        // (it is the key that counts, not the character that comes of it)
        assert.equal(numberOfKey(press('E', 69)), 69, 'E because of Caps Lock');
        assert.equal(numberOfKey(press('!', 49, 'Shift')), 1049);
    });

    it('have the same numbers in Firefox, which has others of its own for some of them', () => {
        assert.deepEqual([[';', 59], ['=', 61], ['-', 173]].map(([key, number]) => numberOfKey(press(key, number))), [186, 187, 189]);
    });

    it('are not those that do nothing alone, nor those that the browser needs for copying, pasting, selecting and undoing', () => {
        const alone = [['Shift', 16, 'Shift'], ['Control', 17, 'Ctrl'], ['Alt', 18, 'Alt'], ['CapsLock', 20],
                       ['Meta', 91, 'Meta'], ['Dead', 222], ['Process', 229], ['Unidentified', 229]];
        const browsers = [...'acvxyz'].map(letter => [letter, letter.toUpperCase().charCodeAt(0), 'Ctrl']);

        for( const [key, number, held] of [...alone, ...browsers, ['Insert', 45, 'Ctrl'], ['Insert', 45, 'Shift'], ['r', 82, 'Meta']] )
            assert.equal(numberOfKey(press(key, number, held)), null, `${held ?? ''} ${key}`);

        // (AltGr, with which many keyboards have characters of their own, is Ctrl and Alt for Windows: nothing is copied with it)
        assert.equal(numberOfKey(press('c', 67, 'Ctrl+Alt')), 6067);

        // while an input method puts a word together the keys are for it
        assert.equal(numberOfKey({ ...press('a', 65), isComposing: true }), null);
    });

    it('can be other keys afterwards: a number gives back the key that has it', () => {
        for( const [key, number] of KEYS ) {
            const { key: found, isCharacter } = keyOfNumber(number);

            assert.deepEqual({ found, isCharacter }, { found: key, isCharacter: [...key].length === 1 }, `the key ${number}`);
        }

        const what = ( number, options ) => {
            const { key, shiftKey, ctrlKey, altKey, isCharacter } = keyOfNumber(number, options);
            return [key, shiftKey, ctrlKey, altKey, isCharacter];
        };

        assert.deepEqual(what(1065), ['A', true, false, false, true]);
        assert.deepEqual(what(1049), ['!', true, false, false, true]);
        assert.deepEqual(what(2069), ['e', false, true, false, false]);
        assert.deepEqual(what(4069), ['e', false, false, true, false]);
        assert.deepEqual(what(7121), ['F10', true, true, true, false]);

        // the digits of the number pad
        assert.deepEqual(Array.from({ length: 10 }, (_, digit) => what(96 + digit)), [...'0123456789'].map(digit => [digit, false, false, false, true]));

        // Caps Lock turns letters round, as it does on the keyboard, and only them
        assert.deepEqual([65, 1065, 49, 1049].map(number => what(number, { capsLock: true })[0]), ['A', 'a', '1', '!']);
    });

    it('are none for a number that no key has', () => {
        for( const number of [0, 7, 255, 300, 8065, -1, 65.5, NaN] )
            assert.equal(keyOfNumber(number), null, String(number));
    });
});

describe('The characters that logic gets with OnChar', () => {
    const character = key => characterOfKey({ key, isCharacter: true });

    it('have their numbers in Unicode; what a few keys do has one too, as on Windows', () => {
        assert.deepEqual(['m', 'M', '5', 'é', '帮', '😀'].map(character), [109, 77, 53, 233, 24110, 0x1F600]);
        assert.deepEqual(['Backspace', 'Tab', 'Enter', 'Escape'].map(key => characterOfKey({ key, isCharacter: false })), [8, 9, 13, 27]);

        for( const key of ['ArrowLeft', 'Home', 'Delete', 'F5', 'Shift'] )
            assert.equal(characterOfKey({ key, isCharacter: false }), null, key);
    });

    it('can be other characters afterwards', () => {
        for( const key of ['m', 'é', '帮', '😀', ' '] )
            assert.deepEqual(keyOfCharacter(character(key)), { key, code: '', isCharacter: true });

        assert.deepEqual(keyOfCharacter(13), { key: 'Enter', code: 'Enter', isCharacter: false });

        for( const number of [0, 7, 0x110000, -1, 65.5, NaN] )
            assert.equal(keyOfCharacter(number), null, String(number));
    });
});
