/**
 * The form: what CSEntry shows of a case while it is entered.
 *
 * As in CSEntry on Windows, every field is a box at the place that the designer gave it, numbers and
 * codes in boxes with tick marks, repeating records in a grid (a roster). The engine decides where
 * the operator is: one field is the current one, and only that one can be typed in. The values and
 * the colors of all the other fields come from the engine after every move.
 */

import { clear, colorRefToCss, fontToStyle, h } from './dom.js';

// the state of a field, as the engine gives it, in the order of the colors
const STATUS_COLORS = ['unvisited', 'skipped', 'visited'];

const DEFAULT_COLORS = { unvisited: 0xFFFFFF, visited: 0x00FF00, current: 0xFFFFFF, skipped: 0x808080 };

// the width of the place of one character in a box with tick marks, in pixels
const MIN_CELL = 9;
const MAX_CELL = 16;
const DEFAULT_CELL = 13;

const ROSTER_ROW_HEIGHT = 27;

/** So much of a box that is wider than the room that it has is seen at least, in pixels: enough to type in it. */
const MIN_SEEN = 160;

/** The kinds of an input event that brings what was not typed. */
const PASTED = /^insertFrom(Paste|Drop|Yank)/;

/** The keys that do something in a field, besides the characters: alone, together with Shift, and with Ctrl. */
const FIELD_KEYS = ['Enter', 'Tab', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
const FIELD_KEYS_WITH_SHIFT = ['Enter', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
const FIELD_KEYS_WITH_CTRL = ['Enter', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];

// The colors of what cannot be entered (a protected field, a mirror) and of what fills itself in (a persistent field, one that
// counts by itself), whatever the state of the field is: gray, and half as gray, as in CSEntry on Windows (CSEntry/DEBaseEdit.cpp).
const PROTECTED_COLOR = '#f0f0f0';
const SELF_FILLING_COLOR = '#f7f7f7';

export class FormView {
    /**
     * @param {HTMLElement} scroller the element that the form is shown in; it scrolls
     * @param {object} callbacks
     * @param {function(*): void} callbacks.advance the operator accepted the current field with a value
     * @param {function(): void} callbacks.previous the operator goes back one field
     * @param {function(number, number): void} callbacks.moveTo the operator clicked another field
     *        (the engine's number of the field, and the occurrence)
     * @param {function(): boolean} [callbacks.plusKey] the plus key of the number pad was pressed; false: it
     *        is a character like any other
     * @param {function(string): void} [callbacks.edited] the operator changed the text of the current field
     */
    constructor(scroller, callbacks) {
        this.scroller = scroller;
        this.callbacks = callbacks;

        this.formData = null;
        this.formKey = null;
        this.formElement = null;
        this.colors = DEFAULT_COLORS;

        /** What the application writes between a number and its decimals: "." or ",". (Both can be typed.) */
        this.decimalMark = '.';

        /**
         * "name:occurrence" (occurrence 0 outside rosters) -> { element, field, text }: the box, what the form
         * says about the field, and the element with the text that stands next to the box (outside rosters).
         * (Not the engine's number of the field: a mirror, which shows a field once more, has the number of that
         * field, but its own name.)
         */
        this.inputs = new Map();
        this.rosters = [];

        /**
         * The field that the operator is on: { element, field, pageField, place, text, engineText, textBeside, touched, isOffered }.
         *   place       where the case is (see placeOf)
         *   text        what the box shows at first
         *   engineText  what the engine has: nothing yet for a number that the field only proposes
         *   touched     whether the operator has changed the text
         *   isOffered   whether what is typed next takes the place of the whole text, as in a field that was just reached
         */
        this.current = null;

        /** What was being typed when a command of the operator began, or null (see rememberTyped). */
        this._typed = null;

        scroller.addEventListener('mousedown', event => this._onMouseDown(event));
        scroller.addEventListener('keydown', event => this._onKeyDown(event));
        scroller.addEventListener('beforeinput', event => this._onBeforeInput(event));
        scroller.addEventListener('input', event => this._onInput(event));
        scroller.addEventListener('compositionend', event => this._onComposed(event));
    }

    /** The forms of the application that was opened (the engine's getFormData), or null. */
    setApplication(formData) {
        this.formData = formData;
        this.clear();
    }

    clear() {
        clear(this.scroller);
        this.formKey = null;
        this.formElement = null;
        this.inputs.clear();
        this.rosters = [];
        this.current = null;
    }

    /**
     * Shows what has changed on the form without a movement: logic has run, for a page of the application or for a key. The
     * current field stays as the operator has it.
     * @param {object} values the engine's getFieldValues for the form of the page
     */
    showValues(values) {
        this._setValues(values, this.current?.element);
    }

    /** Shows the first form without values: an application is open, but no case. */
    showIdle() {
        const formFile = this.formData?.formFiles?.[0];
        const form = formFile?.forms?.[0];

        if( !form ) {
            this.clear();
            return;
        }

        this._showForm(formFile, form);
        this._release();

        for( const { element, field } of this.inputs.values() ) {
            element.value = '';
            element.style.backgroundColor = this._colorOf(field, field.isProtected);
        }

        for( const roster of this.rosters ) {
            this._setOccurrences(roster, Math.max(roster.occurrences, this._initialOccurrences(roster)));
            this._showLabels(roster, roster.definition.stubTexts);
            this._highlightOccurrence(roster, 0);
        }

        this.formElement.classList.add('idle');
    }

    /**
     * Shows where the case is.
     * @param {object} page the engine's current page
     * @param {object} values the engine's getFieldValues for the form of the page
     */
    show(page, values) {
        const formFile = this.formData?.formFiles?.find(candidate => candidate.name === page.formFileName) || this.formData?.formFiles?.[0];
        const form = formFile?.forms?.find(candidate => candidate.index === page.formIndex);

        if( !form ) {
            this.clear();
            return;
        }

        this._showForm(formFile, form);
        this.formElement.classList.remove('idle');
        this._setValues(values);
        this._setCurrent(page);
    }

    /** Gives the keyboard to the current field. */
    focus() {
        const element = this.current?.element;

        if( !element )
            return;

        element.focus({ preventScroll: true });

        if( this.current.isOffered )
            element.select();
    }

    /** Whether the keyboard is in the current field. */
    get hasFocus() {
        return !!this.current && this.scroller.getRootNode().activeElement === this.current.element;
    }

    /** The value of the current field as the operator left it, for the engine. */
    getValue() {
        if( !this.current )
            return null;

        const { element, pageField } = this.current;

        if( pageField.isNumeric ) {
            const text = element.value.trim();
            const number = Number(text.replace(',', '.'));

            // blank is "not applicable", and the engine says so when the field does not allow it; what is
            // no number, such as a minus alone, is not taken for blank: the engine says that it is none
            return ( text === '' ) ? null : Number.isFinite(number) ? number : text;
        }

        return pageField.isUpperCase ? toCapitals(element.value) : element.value;
    }

    /** Whether the operator changed the text of the current field since the engine showed it. */
    get edited() {
        return !!this.current?.touched;
    }

    /** The element of the current field, or null. */
    get currentElement() {
        return this.current?.element || null;
    }

    /** Puts a text in the current field, as if the operator had typed it; what is typed next takes its place, as on Windows. */
    setText(text) {
        if( !this.current )
            return;

        this.current.element.value = this.current.pageField.isNumeric ? withDecimalMark(text, this.decimalMark) : text;
        this.current.touched = true;
        this.selectText();
    }

    /** Selects the text of the current field: the next key replaces it. */
    selectText() {
        if( !this.current )
            return;

        this.current.isOffered = true;

        // (a browser can take the keyboard to the box for that: not away from the slider or the date beside it. See focus)
        if( this.hasFocus )
            this.current.element.select();
    }

    /**
     * Before a command of the operator: when it leaves the case where it is, and the engine has the same value there as before,
     * the operator goes on with what was being typed, or changed.
     */
    rememberTyped() {
        this._typed = null;

        if( this.current && ( this.current.touched || !this.current.isOffered ) ) {
            const { element, place, text, touched, isOffered } = this.current;
            const { value, selectionStart: start, selectionEnd: end, scrollTop } = element;

            this._typed = { place, text, value, start, end, scrollTop, touched, isOffered };
        }
    }

    /** ... except when the command is about that text: Enter accepts it, and after an insertion another line is there. */
    forgetTyped() {
        this._typed = null;
    }

    /** Whether the operator has typed something that the engine does not have yet. */
    get hasTyped() {
        return this.edited && this.current.element.value !== this.current.engineText;
    }

    /** The engine has the text of the box now: Escape does not take it back any more. */
    noteKept() {
        if( this.current )
            this.current.text = this.current.engineText = this.current.element.value;
    }

    /**
     * Takes back what the operator typed in the current field since the engine showed it.
     * @returns {boolean} whether there was something to take back
     */
    restore() {
        if( !this.current?.touched )
            return false;

        const { element, text } = this.current;
        const wasChanged = element.value !== text;

        element.value = text;
        this.current.touched = false;
        this.current.isOffered = true;

        if( wasChanged ) {
            this.focus();
            this.callbacks.edited?.(text);
        }

        return wasChanged;
    }

    /**
     * Does in the current field what the browser does there with a key: a character takes the place of what is
     * selected, Backspace and Delete take something away, an arrow moves the caret. (For the keys that were
     * pressed while the engine worked, or that logic wanted to see: the browser does nothing with a key that is passed on.)
     * @param {object} typed what the event of the key said, and isCharacter
     */
    press({ key, isCharacter = false, ctrlKey = false, shiftKey = false, altKey = false, metaKey = false }) {
        if( !this.current || ( !isCharacter && ( altKey || metaKey ) ) )
            return;

        if( !isCharacter && ( ctrlKey || ( shiftKey && key !== 'Backspace' ) || key === 'ArrowUp' || key === 'ArrowDown' ) ) {
            this._pressAsBrowser(key, ctrlKey, shiftKey);
            return;
        }

        if( key === 'Backspace' )
            this._goToLastCharacter();

        const { element, pageField } = this.current;
        const { value, selectionStart: start, selectionEnd: end } = element;

        // the places before and after one in the text (a character can take two of them)
        const before = place => place - ( [...value.slice(0, place)].at(-1) ?? '' ).length;
        const after = place => place + ( [...value.slice(place)][0] ?? '' ).length;

        if( key === 'ArrowLeft' || key === 'ArrowRight' ) {
            const isBack = ( key === 'ArrowLeft' ) === ( getComputedStyle(element).direction !== 'rtl' );
            const place = isBack ? ( start === end ? before(start) : start ) : ( start === end ? after(end) : end );

            this.current.isOffered = false;
            element.setSelectionRange(place, place);
        }

        // (of the line that the caret is in)
        else if( key === 'Home' || key === 'End' ) {
            const place = ( key === 'Home' ) ? value.slice(0, start).lastIndexOf('\n') + 1 : end + value.slice(end).split('\n')[0].length;

            this.current.isOffered = false;
            element.setSelectionRange(place, place);
        }

        else if( pageField.isReadOnly ) {
            return;
        }

        else if( key === 'Backspace' || key === 'Delete' ) {
            const [from, to] = ( start !== end ) ? [start, end] : ( key === 'Backspace' ) ? [before(start), start] : [start, after(start)];

            if( from !== to ) {
                element.setRangeText('', from, to, 'end');
                this._edited(false, false);
            }
        }

        else if( isCharacter ) {
            if( !this._hasRoomFor(key) || ( pageField.isNumeric && !this._staysNumberWith(key) ) ) {
                this.refuse();
                return;
            }

            element.setRangeText(key, start, end, 'end');
            this._edited(true, element.selectionEnd === element.value.length);
        }
    }

    /**
     * ... and with a key that selects something, or that goes by words and lines. Only the browser knows where these are, and it
     * says so only of the box that has the keyboard.
     */
    _pressAsBrowser(key, ctrlKey, shiftKey) {
        const { element, pageField } = this.current;
        const isLine = key === 'ArrowUp' || key === 'ArrowDown';
        const takesAway = key === 'Backspace' || key === 'Delete';

        const isPossible = takesAway ? ctrlKey && !pageField.isReadOnly : isLine ? element.tagName === 'TEXTAREA' && !ctrlKey : /^(Arrow(Left|Right)|Home|End)$/.test(key);

        if( !isPossible || !this.hasFocus )
            return;

        const way = ( key === 'ArrowLeft' ) ? 'left' : ( key === 'ArrowRight' ) ? 'right' : ['ArrowUp', 'Home', 'Backspace'].includes(key) ? 'backward' : 'forward';
        const step = isLine ? 'line' : ( key === 'Home' || key === 'End' ) ? ( ctrlKey ? 'documentboundary' : 'lineboundary' ) : ctrlKey ? 'word' : 'character';

        if( !takesAway || element.selectionStart === element.selectionEnd )
            getSelection().modify(( shiftKey || takesAway ) ? 'extend' : 'move', way, step);

        this.current.isOffered = false;

        if( takesAway && element.selectionStart !== element.selectionEnd ) {
            element.setRangeText('', element.selectionStart, element.selectionEnd, 'end');
            this._edited(false, false);
        }
    }

    /** Takes a text away that an input method has just put in front of the caret. */
    takeBack(text) {
        const { element } = this.current;
        const end = element.selectionStart;
        const start = end - text.length;

        if( start >= 0 && element.value.slice(start, end) === text )
            element.setRangeText('', start, end, 'end');
    }

    /**
     * Puts a text that was pasted in the place of what is selected. A number comes as it is or not at all: "12.7"
     * without its mark, or "123" without its last digit, would be another number.
     */
    paste(text) {
        if( !this.current || this.current.pageField.isReadOnly )
            return;

        const { element, pageField } = this.current;

        // (the blanks around a number come from the table or the document that it was copied from)
        if( pageField.isNumeric )
            text = text.trim();

        // (as the browser does it)
        else {
            text = text.replace(/\r\n?/g, '\n');

            if( element.tagName !== 'TEXTAREA' )
                text = text.replace(/\n+$/, '').replaceAll('\n', ' ');

            // (and no half of a character that JavaScript counts as two)
            if( !this._hasRoomFor(text) )
                text = text.slice(0, this._room()).replace(/[\uD800-\uDBFF]$/, '');
        }

        if( text === '' )
            return;

        if( pageField.isNumeric && !( this._hasRoomFor(text) && this._staysNumberWith(text) ) ) {
            this.refuse();
            return;
        }

        element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end');
        this._edited(false, false);
    }

    /** How long a text can be that takes the place of what is selected in the current field. */
    _room() {
        const { element } = this.current;

        return ( element.maxLength <= 0 ) ? Infinity : Math.max(0, element.maxLength - element.value.length + element.selectionEnd - element.selectionStart);
    }

    _hasRoomFor(text) {
        return text.length <= this._room();
    }

    /** Whether the current field, a number, is still one with a text in the place of what is selected. */
    _staysNumberWith(text) {
        const { element, pageField } = this.current;
        const number = element.value.slice(0, element.selectionStart) + text + element.value.slice(element.selectionEnd);

        return numberText(number, pageField).length === number.length && hasPlaces(number, pageField);
    }

    /**
     * Whether an occurrence of a roster shows something else than the numbers that count by themselves. (True for a
     * group that is no roster of this form: its other occurrences are not seen here.)
     */
    hasData(rosterName, occurrence) {
        const roster = this.rosters.find(({ definition }) => definition.name === rosterName);

        return !roster || roster.definition.fields.some(({ name, isSequential }) =>
            !isSequential && ( this.inputs.get(`${name}:${occurrence}`)?.element.value ?? '' ).trim() !== '');
    }

    /** Shows that the engine refused what the operator asked for. */
    refuse() {
        const element = this.current?.element;

        if( !element )
            return;

        element.classList.remove('refused');
        void element.offsetWidth;
        element.classList.add('refused');
    }


    // ----------------------------------------------------------------------------------------------
    // building the form
    // ----------------------------------------------------------------------------------------------

    _showForm(formFile, form) {
        const formKey = `${formFile.name}/${form.index}`;

        if( this.formKey === formKey && this.formElement )
            return;

        this.clear();

        this.formKey = formKey;
        this.colors = { ...DEFAULT_COLORS, ...formFile.fieldColors };

        const element = h('div', {
            class: `cs-form${this.formData.centerForms ? ' centered' : ''}`,
            style: {
                width: `${Math.max(form.width, 200)}px`,
                height: `${Math.max(form.height, 100)}px`,
                backgroundColor: colorRefToCss(form.backgroundColor)
            }
        });

        // the scroller has the color of the form, so that a small form does not look like a card
        this.scroller.style.backgroundColor = colorRefToCss(form.backgroundColor);

        for( const box of form.boxes || [] ) {
            element.append(h('div', {
                class: `cs-box ${box.boxTypeStr || 'etched'}`,
                style: { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }
            }));
        }

        for( const text of form.texts || [] )
            element.append(createText(text.text, text.x, text.y, text.font, text.color));

        for( const field of form.fields || [] ) {
            const text = field.text ? createText(field.text, field.textX, field.textY, field.textFont, field.textColor) : null;

            if( text )
                element.append(text);

            const input = this._createInput(field, 0, text);

            input.style.left = `${field.x}px`;
            input.style.top = `${field.y}px`;

            element.append(input);
        }

        for( const roster of form.rosters || [] )
            element.append(this._createRoster(roster));

        this.formElement = element;
        this.scroller.append(element);
        this.scroller.scrollTo(0, 0);
    }

    _createInput(field, occurrence, text = null) {
        const multiline = !field.isNumeric && field.isMultiline;
        const isArabic = !field.isNumeric && !!field.font?.isArabic;

        const input = h(multiline ? 'textarea' : 'input', {
            class: 'cs-field',
            readonly: true,
            tabindex: -1,
            spellcheck: 'false',
            autocomplete: 'off',
            autocapitalize: field.isUpperCase ? 'characters' : 'off',
            inputmode: field.isNumeric ? ( field.decimals > 0 ? 'decimal' : 'numeric' ) : null,
            'aria-label': field.label || field.text || field.name,
            title: field.label || field.name,
            dir: field.isNumeric ? 'ltr' : isArabic ? 'rtl' : 'auto',
            dataset: { symbol: field.symbol, occurrence }
        });

        if( !multiline )
            input.type = 'text';

        const length = displayLength(field);

        // numbers and codes are in boxes with a tick mark between the characters (the letters of Arabic are
        // joined to each other: they have no places of their own)
        if( !multiline && !isArabic && ( field.isNumeric || !field.useUnicodeTextBox ) ) {
            const designed = ( field.width > 8 ) ? ( field.width - 4 ) / length : DEFAULT_CELL;
            const cell = Math.min(MAX_CELL, Math.max(MIN_CELL, designed));

            input.classList.add('ticks');
            input.style.setProperty('--len', String(length));
            input.style.setProperty('--cell', `${cell.toFixed(2)}px`);
        }

        else {
            input.style.width = `${Math.max(field.width || 0, 40)}px`;

            if( multiline )
                input.style.height = `${Math.max(field.height || 0, 44)}px`;
        }

        this.inputs.set(`${field.name}:${occurrence}`, { element: input, field, text });

        return input;
    }

    _createRoster(definition) {
        const horizontal = definition.orientation !== 'Vertical';

        // the first column is the one with the numbers (or the labels) of the occurrences
        const hasStub = definition.columns.length > 0 && definition.columns[0].fields.length === 0;
        const stubHeading = hasStub ? definition.columns[0].heading : '';
        const columns = ( hasStub ? definition.columns.slice(1) : definition.columns ).filter(column => column.fields.length > 0);

        const table = h('table');
        const head = h('thead');
        const body = h('tbody');

        table.append(head, body);

        const roster = {
            definition, horizontal, columns, head, body,
            occurrences: 0,
            element: h('div', {
                class: 'cs-roster',
                dir: definition.rightToLeft ? 'rtl' : 'ltr',
                style: { left: `${definition.x}px`, top: `${definition.y}px`, width: `${definition.width}px`, height: `${definition.height}px` }
            }, table)
        };

        if( horizontal ) {
            head.append(h('tr', null, h('th', { class: 'stub' }, stubHeading), columns.map(column => h('th', null, column.heading))));
        }

        else {
            // the occurrences go across; each field has a row
            roster.headRow = h('tr', null, h('th', { class: 'stub' }, stubHeading));
            head.append(roster.headRow);

            roster.fieldRows = columns.map(column => {
                const row = h('tr', null, h('td', { class: 'stub' }, column.heading));
                body.append(row);
                return row;
            });
        }

        this.rosters.push(roster);
        this._setOccurrences(roster, this._initialOccurrences(roster));

        return roster.element;
    }

    _initialOccurrences(roster) {
        const visible = roster.horizontal ? Math.floor(( roster.definition.height - 30 ) / ROSTER_ROW_HEIGHT) : 6;
        return Math.max(1, Math.min(roster.definition.maxOccurrences, visible));
    }

    /** Adds or removes rows (or columns) so that the roster shows this many occurrences. */
    _setOccurrences(roster, count) {
        const { definition } = roster;

        count = Math.min(count, definition.maxOccurrences);

        while( roster.occurrences > count ) {
            const occurrence = roster.occurrences--;

            for( const { name } of roster.columns.flatMap(column => column.fields) )
                this.inputs.delete(`${name}:${occurrence}`);

            for( const element of roster.horizontal ? [roster.body] : [roster.headRow, ...roster.fieldRows] )
                element.lastElementChild.remove();
        }

        while( roster.occurrences < count ) {
            const occurrence = ++roster.occurrences;
            const label = labelOf(definition.stubTexts, occurrence);
            const cells = roster.columns.map(column =>
                h('td', { dataset: { occurrence } }, column.fields.map(field => this._createInput(field, occurrence))));

            if( roster.horizontal ) {
                roster.body.append(h('tr', { dataset: { occurrence } }, h('td', { class: 'stub' }, label), cells));
            }

            else {
                roster.headRow.append(h('th', { dataset: { occurrence } }, label));
                roster.fieldRows.forEach((row, index) => row.append(cells[index]));
            }
        }
    }

    /** What stands before the occurrences (logic can change it: setocclabel). */
    _showLabels(roster, texts) {
        const cells = roster.horizontal ? Array.from(roster.body.children, row => row.firstElementChild) : Array.from(roster.headRow.children).slice(1);

        cells.forEach((cell, index) => {
            const label = labelOf(texts, index + 1);

            if( cell.textContent !== label )
                cell.textContent = label;
        });
    }

    _highlightOccurrence(roster, occurrence) {
        if( roster.horizontal ) {
            for( const row of roster.body.children )
                row.classList.toggle('current', Number(row.dataset.occurrence) === occurrence);
        }

        else {
            for( const heading of roster.headRow.children )
                heading.classList.toggle('current', Number(heading.dataset.occurrence) === occurrence);
        }
    }


    // ----------------------------------------------------------------------------------------------
    // values and the current field
    // ----------------------------------------------------------------------------------------------

    /** (kept: the box that stays as it is) */
    _setValues(values, kept = null) {
        const shown = new Set();

        // (logic can protect a field, and take that back)
        const isProtected = new Map();

        const set = (key, value) => {
            const entry = this.inputs.get(key);

            if( !entry )
                return;

            shown.add(key);
            isProtected.set(value.name, !!value.isProtected);

            if( entry.element === kept )
                return;

            entry.element.value = displayValue(value.value, entry.field, this.decimalMark);
            entry.element.style.backgroundColor = this._colorOf(entry.field, !!value.isProtected, STATUS_COLORS[value.status]);

            // (logic hides what is in the field: a password, say. The field stays where it is.)
            entry.element.classList.toggle('secret', !!value.isHidden);
        };

        for( const field of values?.fields || [] )
            set(`${field.name}:0`, field);

        for( const rosterValues of values?.rosters || [] ) {
            const roster = this.rosters.find(candidate => candidate.definition.name === rosterValues.name);

            if( !roster )
                continue;

            const { possibleOccurrences, maxOccurrences, currentOccurrence, totalOccurrences, rows } = rosterValues;

            // when a field says how many occurrences there are, that many are shown, as in CSEntry; otherwise there is
            // room for those that exist and for the next one, and for those that logic has filled in
            const count = ( possibleOccurrences > 0 && possibleOccurrences < maxOccurrences ) ?
                Math.max(possibleOccurrences, currentOccurrence) :
                Math.max(roster.occurrences, this._initialOccurrences(roster), totalOccurrences + 1, currentOccurrence, rows.length);

            this._setOccurrences(roster, count);
            this._showLabels(roster, rosterValues.stubTexts);
            this._highlightOccurrence(roster, currentOccurrence);

            for( const row of rosterValues.rows ) {
                for( const field of row.fields )
                    set(`${field.name}:${row.occurrence}`, field);
            }
        }

        // the engine gives no value for what does not exist: an occurrence that was not entered
        for( const [key, entry] of this.inputs ) {
            if( !shown.has(key) && entry.element !== kept ) {
                entry.element.value = '';
                entry.element.style.backgroundColor = this._colorOf(entry.field, isProtected.get(entry.field.name) ?? entry.field.isProtected);
            }
        }
    }

    _colorOf(field, isProtected, status = 'unvisited') {
        return ( isProtected || field.isMirror ) ? PROTECTED_COLOR : ( field.isPersistent || field.isAutoIncrement ) ? SELF_FILLING_COLOR :
                                                                                                                       colorRefToCss(this.colors[status]);
    }

    _release() {
        if( !this.current )
            return;

        const { element } = this.current;

        element.readOnly = true;
        element.tabIndex = -1;
        element.classList.remove('current', 'refused');
        element.removeAttribute('maxlength');

        this.current = null;
    }

    _setCurrent(page) {
        const pageField = page.fields[page.currentFieldIndex];
        const entry = this.inputs.get(`${page.fieldName}:${page.occurrence}`) || this.inputs.get(`${page.fieldName}:0`);

        const typed = this._typed;

        this._release();
        this._typed = null;

        // (a field that the form does not show cannot be typed in; the operator can still move on)
        if( !entry || !pageField )
            return;

        const { element, field } = entry;

        // a field that counts by itself (the line numbers of a roster) comes up with the next number
        const engineText = editText(pageField, field, this.decimalMark);
        const text = engineText || ( page.sequence?.isProposed ? String(page.sequence.number) : '' );

        element.readOnly = !!pageField.isReadOnly;
        element.tabIndex = 0;
        element.classList.add('current');
        element.style.backgroundColor = colorRefToCss(this.colors.current);
        element.value = text;
        element.maxLength = editLength(pageField, field);

        this.current = { element, field, pageField, place: placeOf(page), text, engineText, textBeside: entry.text ?? null, touched: false, isOffered: true };

        this._bringIntoView(entry);

        // (the command did not move the case, and logic has not given the field another value)
        if( typed !== null && typed.place === this.current.place && !pageField.isReadOnly && isSameValue(typed.text, text, pageField) ) {
            element.value = typed.value;
            element.setSelectionRange(typed.start, typed.end);
            element.scrollTop = typed.scrollTop;

            this.current.touched = typed.touched;
            this.current.isOffered = typed.isOffered;
        }
    }

    /**
     * Scrolls so that a field is seen with the text that stands next to it, as CSEntry on Windows does (ScrollToField in
     * CSEntry/RunView.cpp). Where there is no room for both, that is the text and as much of the box as there is room for.
     */
    _bringIntoView({ element, text }) {
        const bring = what => what.scrollIntoView({ block: 'nearest', inline: 'nearest' });

        this._keepClearOfHeadings(element.closest('.cs-roster'));
        bring(element);

        if( !text )
            return;

        bring(text);

        // (the text is too far away: then the box alone)
        const room = this.scroller.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        const seen = Math.min(box.right, room.right) - Math.max(box.left, room.left);

        if( seen < Math.min(box.width, MIN_SEEN) || box.top < room.top || box.bottom > room.bottom )
            bring(element);
    }

    /** The headings of a roster stay where they are when it is scrolled: a field has to come out from under them. */
    _keepClearOfHeadings(roster) {
        const corner = roster?.querySelector('th.stub');

        if( corner ) {
            roster.style.scrollPaddingBlockStart = `${corner.offsetHeight}px`;
            roster.style.scrollPaddingInlineStart = `${corner.offsetWidth}px`;
        }
    }


    // ----------------------------------------------------------------------------------------------
    // what the operator does
    // ----------------------------------------------------------------------------------------------

    _onMouseDown(event) {
        const element = event.target.closest?.('.cs-field');

        if( !element )
            return;

        // In the current field the click places the caret. Not in a number: there the next digit takes the place of what the box
        // has, as on Windows, also when something was typed (OnMoveToField in CSEntry/RunView.cpp).
        if( element === this.current?.element ) {
            if( event.button !== 0 )
                return;

            if( this.current.pageField.isNumeric ) {
                event.preventDefault();
                this.selectText();
                this.focus();
            }

            else
                this.current.isOffered = false;

            return;
        }

        // a click on another field asks the engine to go there; the keyboard stays where it is
        event.preventDefault();

        // (a field that stands in no roster has the occurrence 0: that of the form which is shown, when the form repeats)
        if( event.button === 0 )
            this.callbacks.moveTo(Number(element.dataset.symbol), Number(element.dataset.occurrence));
    }

    _onKeyDown(event) {
        // (Enter and the arrows are for an input method while it composes a character)
        if( !this.current || event.target !== this.current.element || event.altKey || event.metaKey || event.isComposing )
            return;

        // (which keys these are: isFieldKey)
        if( event.code === 'NumpadAdd' && !event.ctrlKey && this.callbacks.plusKey?.() ) {
            event.preventDefault();
            return;
        }

        const multiline = event.target.tagName === 'TEXTAREA';
        const { isNumeric, isReadOnly } = this.current.pageField;
        const isAlone = !event.ctrlKey && !event.shiftKey;

        // In a number the arrows to the left and right go to the field before and after, as on Windows (CDEEdit::OnKeyDown):
        // what is typed next would be added to the number. (Once something was typed in it they move the caret.)
        const leavesNumber = isNumeric && this.current.isOffered && isAlone;

        // in a field of several lines Ctrl+Enter begins a new line; Enter accepts it like every other field
        if( event.key === 'Enter' && multiline && event.ctrlKey ) {
            event.preventDefault();
            this._insertLineBreak();
        }

        else if( event.key === 'Enter' ) {
            event.preventDefault();
            this.callbacks.advance(this.getValue());
        }

        else if( event.key === 'Tab' && !event.ctrlKey ) {
            event.preventDefault();

            if( event.shiftKey )
                this.callbacks.previous();

            else
                this.callbacks.advance(this.getValue());
        }

        // (in a field of several lines from its first line)
        else if( ( event.key === 'ArrowUp' && ( multiline ? isAlone && this._isInOuterLine(true) : !event.ctrlKey ) ) || ( event.key === 'ArrowLeft' && leavesNumber ) ) {
            event.preventDefault();
            this.callbacks.previous();
        }

        // (... and from its last one)
        else if( ( event.key === 'ArrowDown' && ( multiline ? isAlone && this._isInOuterLine(false) : !event.ctrlKey ) ) || ( event.key === 'ArrowRight' && leavesNumber ) ) {
            event.preventDefault();
            this.callbacks.advance(this.getValue());
        }

        else if( event.key === 'Backspace' && !event.ctrlKey )
            this._goToLastCharacter();

        // The space bar empties a number, as on Windows, and so does Delete behind its last digit, where a browser finds nothing to
        // take away. (Inside of a number it takes the next digit away.)
        else if( isNumeric && ( ( event.key === ' ' && !event.ctrlKey ) || ( event.key === 'Delete' && isAlone && isBehindText(event.target) ) ) ) {
            event.preventDefault();

            if( !isReadOnly && event.target.value !== '' ) {
                event.target.value = '';
                this._edited(false, false);
            }
        }

        // (whoever moves the caret, or selects, wants to change the text and not to type another one)
        else if( /^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(event.key) || ( event.ctrlKey && event.key.toLowerCase() === 'a' ) )
            this.current.isOffered = false;
    }

    /**
     * Backspace takes the last character away in a field that the operator has just come to, as on Windows in a number
     * (CDEEdit::OnChar in cspro/CSEntry), and not all of them: they are selected only so that another text takes their place.
     */
    _goToLastCharacter() {
        const { element, isOffered } = this.current;

        if( isOffered )
            element.setSelectionRange(element.value.length, element.value.length);
    }

    /**
     * Whether the caret is in the first line, or in the last one, of a field of several lines: from there the arrow keys leave the
     * field, as on Windows (CDETextEdit::OnKeyDown in cspro/CSEntry). In a text that was just reached the caret is at its beginning.
     */
    _isInOuterLine(isFirst) {
        const { element, isOffered } = this.current;

        if( isOffered )
            element.setSelectionRange(0, 0);

        const { value, selectionStart: start, selectionEnd: end, selectionDirection, scrollTop } = element;

        // Only the browser knows where a line ends that is longer than the box is wide: the caret goes to the other end of the
        // outer line, and back again.
        const outside = isFirst ? 0 : value.length;

        element.setSelectionRange(outside, outside);
        getSelection().modify('move', isFirst ? 'forward' : 'backward', 'lineboundary');

        let inside = element.selectionStart;

        element.setSelectionRange(start, end, selectionDirection);
        element.scrollTop = scrollTop;

        // (one that cannot say it: then the lines are those of the text)
        if( inside === outside )
            inside = isFirst ? ( `${value}\n` ).indexOf('\n') : value.lastIndexOf('\n') + 1;

        // (between two lines of which the second only goes on with the first, the caret is in the second)
        return isFirst ? start < inside || ( start === inside && ( value[inside] ?? '\n' ) === '\n' ) : end >= inside;
    }

    _insertLineBreak() {
        const { element, pageField } = this.current;

        // (a field that was just reached is selected: a line is added to it, and nothing is taken away)
        this._goToLastCharacter();

        const length = element.value.length - ( element.selectionEnd - element.selectionStart );

        if( pageField.isReadOnly || ( element.maxLength > 0 && length >= element.maxLength ) )
            return;

        element.setRangeText('\n', element.selectionStart, element.selectionEnd, 'end');
        this._edited(false, false);
    }

    /**
     * What cannot stand in a number does not get into it, and nothing of the number is lost for it: a letter, a
     * second mark, a digit for which there is no place on its side of the mark.
     */
    _onBeforeInput(event) {
        // (the browser has one list of changes for the whole page: Ctrl+Z in a field that nothing was typed in would take
        // back what was typed in the one before, and leave the keyboard there, where it does nothing any more)
        if( /^history/.test(event.inputType) && event.target !== this.current?.element ) {
            event.preventDefault();
            return;
        }

        if( !this.current || event.target !== this.current.element )
            return;

        const { isNumeric } = this.current.pageField;
        const text = textOfInput(event);

        if( isNumeric && isPasted(event) ) {
            event.preventDefault();
            this.paste(text);
        }

        // (what an input method composes is looked at when it is there: _edited)
        else if( event.inputType === 'insertText' && event.cancelable && !event.isComposing && text !== '' &&
                 !( isNumeric ? this._staysNumberWith(text) : this._hasRoomFor(text) ) ) {
            event.preventDefault();
            this.refuse();
        }
    }

    _onInput(event) {
        if( !this.current || event.target !== this.current.element )
            return;

        // what an input method (for Chinese, say) is composing is no text of the field yet: see _onComposed
        if( event.isComposing ) {
            this.current.touched = true;
            this.current.isOffered = false;
            return;
        }

        // (what was pasted waits for the Enter key, as on Windows: the operator sees what of it had room)
        const typing = typeof event.inputType !== 'string' || ( event.inputType.startsWith('insert') && !isPasted(event) );

        this._edited(typing, this.current.element.selectionEnd === this.current.element.value.length);
    }

    /** An input method has put what it composed into the field. */
    _onComposed(event) {
        if( this.current && event.target === this.current.element )
            this._edited(true, this.current.element.selectionEnd === this.current.element.value.length);
    }

    /** The text of the current field changed. */
    _edited(typing, caretAtEnd) {
        const { element, pageField } = this.current;

        this.current.touched = true;
        this.current.isOffered = false;
        this._typed = null;

        if( pageField.isNumeric ) {
            const typed = element.value;
            const text = withDecimalMark(numberText(typed, pageField), this.decimalMark);

            if( text !== typed ) {
                const caret = numberText(typed.slice(0, element.selectionStart), pageField).length;

                element.value = text;
                element.setSelectionRange(caret, caret);

                if( text.length !== typed.length )
                    this.refuse();
            }
        }

        else if( pageField.isUpperCase ) {
            const { value, selectionStart, selectionEnd } = element;
            const capitals = toCapitals(value);

            if( capitals !== value ) {
                element.value = capitals;
                element.setSelectionRange(selectionStart, selectionEnd);
            }
        }

        this.callbacks.edited?.(element.value);

        // a field that is full is accepted, unless the designer asked for the Enter key
        if( typing && caretAtEnd && !pageField.requireEnter && !pageField.isReadOnly && isFull(element.value, pageField, this.current.field) )
            this.callbacks.advance(this.getValue());
    }
}


function createText(text, x, y, font, color) {
    return h('div', {
        class: 'cs-text',
        style: { left: `${x}px`, top: `${y}px`, color: colorRefToCss(color ?? 0), ...fontToStyle(font) }
    }, text);
}

/** How many characters a field shows: its length, and a decimal mark that the data does not store. */
function displayLength(field) {
    const impliedMark = field.isNumeric && field.decimals > 0 && !field.decimalChar;
    return Math.max(1, ( field.length || 1 ) + ( impliedMark ? 1 : 0 ));
}

/** What stands before an occurrence of a roster: its label, or its number. */
function labelOf(texts, occurrence) {
    return texts?.[occurrence - 1] ?? String(occurrence);
}

/**
 * A text in capitals, letter by letter, as in CSEntry. A letter whose capital is more than one letter stays as it is: the
 * text would be longer than it was typed, and have no room in its field ("SS" for "ß").
 */
function toCapitals(text) {
    return Array.from(text, letter => {
        const capital = letter.toUpperCase();

        return ( capital.length === letter.length ) ? capital : letter;
    }).join('');
}

/** A number with the mark of the application before its decimals, whichever it was typed or stored with. */
function withDecimalMark(text, decimalMark) {
    return text.replace(/[.,]/, decimalMark);
}

/** Whether the caret stands behind the text of a box. (Not when there is no text, or when some of it is selected.) */
function isBehindText({ value, selectionStart, selectionEnd }) {
    return value !== '' && selectionStart === selectionEnd && selectionEnd === value.length;
}

/** Whether two texts of a field are the same value for the engine ("007" and "7", "Ana " and "Ana"). */
function isSameValue(one, other, { isNumeric }) {
    if( !isNumeric || one.trim() === '' || other.trim() === '' )
        return one.trimEnd() === other.trimEnd();

    return Number(one.replace(',', '.')) === Number(other.replace(',', '.'));
}

/** Where the case is on a page of the engine: another text for each case, field and occurrence, also of the groups around it. */
export function placeOf(page) {
    return page && JSON.stringify([page.caseNumber, page.formFileName, page.fieldName, page.occurrence, page.fields?.[page.currentFieldIndex]?.indexes]);
}

/** The text of a field as the engine stores it ("  34", "0021", "ANA      "), for the form. */
function displayValue(raw, field, decimalMark) {
    if( typeof raw !== 'string' || raw.trim() === '' )
        return '';

    if( !field.isNumeric )
        return raw.replace(/\s+$/, '');

    // the leading blanks stay: every character has its place between the tick marks
    if( field.decimals > 0 && !field.decimalChar && raw.length > field.decimals )
        return `${raw.slice(0, raw.length - field.decimals)}${decimalMark}${raw.slice(-field.decimals)}`;

    return withDecimalMark(raw, decimalMark);
}

/** The text of the current field as the operator edits it. */
function editText(pageField, field, decimalMark) {
    if( !pageField.isNumeric )
        return pageField.alphaValue ?? String(pageField.dataBuffer ?? '').replace(/\s+$/, '');

    return displayValue(String(pageField.dataBuffer ?? ''), field, decimalMark).trim();
}

function editLength(pageField, field) {
    if( !pageField.isNumeric )
        return Math.max(1, pageField.alphaLength || field.length || 1);

    return displayLength(field);
}

/**
 * Whether a key does something in a field that is no character: the keys of _onKeyDown, and those that the
 * browser knows (press does the same with them).
 */
export function isFieldKey(event) {
    if( event.altKey || event.metaKey )
        return false;

    return ( event.ctrlKey ? FIELD_KEYS_WITH_CTRL : event.shiftKey ? FIELD_KEYS_WITH_SHIFT : FIELD_KEYS ).includes(event.key);
}

/** Whether an input event brings a text that was not typed. */
export function isPasted(event) {
    return PASTED.test(event.inputType);
}

/** The text that an input event brings. */
export function textOfInput(event) {
    return event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
}

/** Whether a number has no more characters than there are places before its mark (a minus takes one) and after it. */
function hasPlaces(number, { integerPartLength, fractionalPartLength }) {
    const [whole, decimals = ''] = number.split(/[.,]/);

    return whole.length <= integerPartLength && decimals.length <= fractionalPartLength;
}

/** What of a text can stand in a number: digits, a minus before them and, in a number with decimals, one mark. */
function numberText(text, pageField) {
    let number = '';
    let hasMark = !( pageField.fractionalPartLength > 0 );

    for( const character of text ) {
        const isMark = character === '.' || character === ',';

        if( /\d/.test(character) || ( character === '-' && number === '' ) || ( isMark && !hasMark ) )
            number += character;

        hasMark ||= isMark;
    }

    return number;
}

function isFull(text, pageField, field) {
    if( !pageField.isNumeric )
        return text.length >= ( pageField.alphaLength || field.length );

    if( pageField.fractionalPartLength > 0 ) {
        const mark = Math.max(text.indexOf('.'), text.indexOf(','));
        return mark >= 0 && ( text.length - mark - 1 ) >= pageField.fractionalPartLength;
    }

    return text.length >= ( field.length || pageField.integerPartLength );
}
