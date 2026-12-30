/**
 * The responses of the current field: the window that CSEntry on Windows opens next to a field
 * that has a value set. The field itself stays a box in which the code can be typed; here the
 * operator picks instead.
 *
 * What is ticked, dragged or picked here is in the field at once, as on Windows: the operator goes on
 * with Enter, with Tab or with a click on another field, and none of them knows of this window. The
 * other way round, the window follows what is typed in the field (follow).
 *
 * Where the answers do not all have room, they can be searched (CExtendedControl and CCapiControl::Filter
 * in cspro/zCapiO): only those stay whose text has what was typed.
 */

import { argbToCss, h } from './dom.js';
import { commandOfKey } from './menus.js';

/** Capture types whose value is one of the responses that the engine gives. */
const SINGLE_CHOICE = new Set(['RadioButton', 'DropDown', 'ComboBox']);

/** ... and those where any number of them is ticked, or the only one. */
const TICKED = new Set(['CheckBox', 'ToggleButton']);

/** The largest height of the window; it is smaller where the page has no room for that. */
const MAX_HEIGHT = 320;
const MIN_HEIGHT = 80;

/** How far the window is from the field beside it (as on Windows), and from everything else. */
const DISTANCE = 25;
const MARGIN = 4;

/** The longest code that an operator types. (Others are the identifiers of persons, say.) */
const LONGEST_TYPED_CODE = 10;

/** So many milliseconds after a list has come nobody has read it yet. */
const UNREAD = 300;

export class ResponsesPopup {
    /**
     * @param {HTMLElement} layer the element that the window is put in
     * @param {object} callbacks
     * @param {function(number[]): void} callbacks.select the operator chose a response (its position)
     * @param {function(string): void} callbacks.changed the text that is in the field now (ticked, dragged
     *        or picked); the field is not accepted yet
     * @param {function(string): void} callbacks.enter the operator chose a value that is entered as text
     * @param {function(): void} callbacks.accept the operator accepts the field as it is
     * @param {function(): void} [callbacks.leave] the operator is done here: the keyboard is for the field again
     */
    constructor(layer, callbacks) {
        this.layer = layer;
        this.callbacks = callbacks;
        this.element = null;
        this.anchor = null;
        this._form = null;
        this._text = null;
        this._follow = null;
        this._search = null;

        // the height that the window has at least: that of the whole list while it is searched
        this._height = 0;

        this._reposition = () => this.reposition();
        window.addEventListener('resize', this._reposition);
    }

    /** Whether a field has something to show here. */
    static applies(pageField) {
        return ( Array.isArray(pageField?.responses) && pageField.responses.length > 0 ) ||
               pageField?.captureTypeName === 'Date' ||
               pageField?.captureTypeName === 'Slider';
    }

    hide() {
        this.element?.remove();
        this.element = null;
        this.anchor = null;
        this._form = null;
        this._text = null;
        this._follow = null;
        this._search = null;
        this._height = 0;
    }

    /** Whether the answers can be searched now. */
    get canSearch() {
        return !!this._search && !this._search.hidden;
    }

    /** Gives the keyboard to the search. */
    search() {
        this._search?.focus();
        this._search?.select();
    }

    /** The text of the field was changed (typed, or taken back): the window shows what it means. */
    follow(text) {
        this._follow?.(text);
    }

    /**
     * @param {object} pageField the current field of the engine's page
     * @param {HTMLElement} anchor the box of the field
     * @param {object} options form: the element in which the form is seen; text: the text that stands next to the box, if
     *        there is one; showCodes: show the codes next to the labels, whatever they are; decimalMark: what the
     *        application writes before the decimals of a number ("." or ",")
     */
    show(pageField, anchor, options) {
        this.hide();

        if( !ResponsesPopup.applies(pageField) || !anchor || pageField.isReadOnly )
            return;

        const type = pageField.captureTypeName;
        const element = h('div', { class: 'cs-responses', role: 'listbox', 'aria-label': pageField.label || pageField.name });

        // the keyboard stays in the field, except in the controls that need it
        element.addEventListener('mousedown', event => {
            if( !event.target.closest('input') )
                event.preventDefault();
        });

        // a key pressed here is not a shortcut of the application; Escape goes back to the field
        element.addEventListener('keydown', event => {
            event.stopPropagation();

            if( event.key === 'Escape' && !event.defaultPrevented ) {
                event.preventDefault();
                this.callbacks.leave?.();
            }

            // (nor is it one of the browser, which would search the page or store it)
            else if( event.ctrlKey || /^F\d/.test(event.key) ) {
                const command = commandOfKey(event);

                if( command !== null )
                    event.preventDefault();

                if( command === 'findAnswer' && this.canSearch )
                    this.search();
            }
        });

        if( type === 'Date' )
            this._buildDate(element, pageField);

        else if( type === 'Slider' )
            this._buildSlider(element, pageField, options);

        else
            this._buildList(element, pageField, options);

        this.element = element;
        this.anchor = anchor;
        this._form = options.form;
        this._text = options.text;
        this.layer.append(element);
        this._fit();

        // (a picture has no size before it has arrived)
        for( const image of element.querySelectorAll('img') )
            image.addEventListener('load', () => this.element === element && this._fit());
    }

    /** Puts the window in its place, as large as it is now. */
    _fit() {
        this.reposition();

        if( this._search?.hidden && this.element.scrollHeight > this.element.clientHeight ) {
            this._search.hidden = false;
            this._search.parentElement.hidden = false;
            this.reposition();
        }

        // (nor does it cover an answer that something else has the browser scroll to, a screen reader for example)
        this.element.style.scrollPaddingBottom = `${this.element.querySelector('.tools').offsetHeight}px`;

        this._showChosen();
    }

    /**
     * In a long list the chosen answer is seen, as on Windows (CCapiControl::ScrollToSelectedPosition): the list goes to it
     * when it is somewhere else. (Of check boxes several can be ticked: that list stays where it is.)
     */
    _showChosen() {
        this._scrollTo(this.element?.querySelector('.row.selected'));
    }

    _scrollTo(row) {
        const list = this.element;

        if( !row )
            return;

        // (the search and the button stand over the lower end of the list)
        const height = list.clientHeight - ( list.querySelector('.tools')?.offsetHeight ?? 0 );

        if( row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + height )
            list.scrollTop = row.offsetTop - ( height - row.offsetHeight ) / 2;
    }

    _buildList(element, pageField, options) {
        const type = pageField.captureTypeName;
        const { responses, isNumeric } = pageField;
        const isTicked = TICKED.has(type);
        const usesResponses = isTicked || SINGLE_CHOICE.has(type);
        const chosenIn = text => ( isTicked ? tickedInText(responses, text, isNumeric) : [positionOfCode(responses, text, isNumeric)] ).filter(position => position >= 0);
        const shownAt = performance.now();

        // (of a text box the engine does not say which one it is)
        const selected = new Set(usesResponses ? ( pageField.selectedResponses || [] ) : chosenIn(pageField.dataBuffer ?? ''));
        const maximum = ( type === 'ToggleButton' ) ? 1 : ( pageField.maxCheckboxSelections || Infinity );
        const showCodes = options.showCodes || showsCodes(pageField);
        const rows = [];

        const refresh = () => rows.forEach((row, index) => {
            row.classList.toggle('selected', !isTicked && selected.has(index));
            row.setAttribute('aria-selected', String(selected.has(index)));
            row.querySelector('.mark').textContent = !selected.has(index) ? '' : isTicked ? '✓' : '●';
        });

        responses.forEach((response, index) => {
            const code = String(response.code ?? '').trim();

            const row = h('div', { class: 'row', role: 'option', style: { color: argbToCss(response.textColor) } },
                h('span', { class: `mark${isTicked ? '' : ' radio'}` }),
                ( showCodes && code !== '' ) ? h('span', { class: 'code' }, pageField.isNumeric ? withDecimalMark(code, options) : code) : null,
                response.imageUrl ? h('img', { src: response.imageUrl, alt: '' }) : null,
                h('span', { class: 'label' }, response.label || code));

            row.addEventListener('click', event => {
                // (the second click of a double click on the list that was here before)
                if( event.detail > 1 && performance.now() - shownAt < UNREAD )
                    return;

                if( isTicked ) {
                    if( selected.has(index) )
                        selected.delete(index);

                    else if( selected.size < maximum )
                        selected.add(index);

                    refresh();
                    this.callbacks.changed(textOfTicked(responses, selected));
                }

                // a text box only shows what its codes mean: the code is entered as if it were typed
                else if( !usesResponses ) {
                    if( response.isDiscrete )
                        this.callbacks.enter(code);
                }

                else {
                    this.callbacks.select([index]);
                }
            });

            rows.push(row);
            element.append(row);
        });

        refresh();

        const search = this._buildSearch(element, rows);

        this._follow = text => {
            // (a number that is left blank is "Not Applicable")
            const positions = ( isNumeric && text.trim() === '' ) ? [positionOfBlank(responses)].filter(position => position >= 0) : chosenIn(text);

            selected.clear();
            positions.slice(0, maximum).forEach(position => selected.add(position));
            refresh();

            // (what is chosen is seen, whatever was searched)
            if( positions.some(position => rows[position].hidden) )
                search.clear();

            this._showChosen();
        };

        // (the search is there when it is needed: see _fit)
        element.append(h('div', { class: 'tools', hidden: !isTicked }, search.input,
            isTicked ? h('button', { type: 'button', onclick: () => this.callbacks.accept() }, 'OK') : null,
            ( isTicked && Number.isFinite(maximum) && type === 'CheckBox' ) ? h('span', null, `Up to ${maximum}`) : null));
    }

    /**
     * The search of a list: only the answers stay that have the text. The arrow keys go to one of them and Enter chooses it,
     * or the only one that is left; otherwise it goes back to the field, where its code can be typed.
     */
    _buildSearch(element, rows) {
        const input = h('input', { type: 'search', placeholder: 'Search (Ctrl+F)', 'aria-label': 'Search the answers', autocomplete: 'off', spellcheck: 'false', hidden: true });
        const nothing = h('div', { class: 'none', hidden: true }, 'No answer has this text.');
        const texts = rows.map(row => row.querySelector('.label').textContent.toLowerCase());
        let current = null;

        const goTo = row => {
            current?.classList.remove('at');
            current = row ?? null;
            current?.classList.add('at');
            this._scrollTo(current);
        };

        const filter = () => {
            const wanted = input.value.trim().toLowerCase();

            // (the window does not become smaller under the hands of the operator)
            element.style.minWidth = ( wanted === '' ) ? '' : `${element.offsetWidth}px`;
            this._height = ( wanted === '' ) ? 0 : element.offsetHeight;

            rows.forEach((row, index) => row.hidden = !texts[index].includes(wanted));
            nothing.hidden = rows.some(row => !row.hidden);
            goTo(null);
            this.reposition();
        };

        const clear = () => {
            input.value = '';
            filter();
        };

        input.addEventListener('input', filter);

        input.addEventListener('keydown', event => {
            const shown = rows.filter(row => !row.hidden);

            if( event.isComposing )
                return;

            if( event.key === 'ArrowDown' || event.key === 'ArrowUp' ) {
                const position = shown.indexOf(current);

                event.preventDefault();
                goTo(( event.key === 'ArrowDown' ) ? shown[position + 1] ?? shown[0] : shown[( position < 0 ? shown.length : position ) - 1] ?? shown.at(-1));
            }

            else if( event.key === 'Enter' || event.key === 'Tab' ) {
                const meant = current ?? ( ( shown.length === 1 && input.value.trim() !== '' ) ? shown[0] : null );

                event.preventDefault();

                // (of check boxes the next one can be searched then)
                if( event.key === 'Enter' && meant ) {
                    meant.click();
                    input.select();
                }

                else
                    this.callbacks.leave?.();
            }

            // (Escape goes back to the field: see show)
            else if( event.key === 'Escape' )
                clear();
        });

        element.append(nothing);

        this._search = input;

        return { input, clear };
    }

    _buildDate(element, pageField) {
        const format = pageField.dateFormat || 'yyyyMMdd';

        // (without limits a year that is typed with two digits is the year 20, and one with five digits fits too)
        const picker = h('input', { type: 'date', min: '1000-01-01', max: '9999-12-31' });

        picker.value = toIsoDate(String(pageField.dataBuffer ?? pageField.alphaValue ?? ''), format) || '';

        // while a date is being typed it is no date, or one of the first years of our era: the field waits
        picker.addEventListener('input', () => {
            if( picker.validity.valid )
                this.callbacks.changed(picker.value ? fromIsoDate(picker.value, format) : '');
        });

        const accept = () => {
            if( picker.reportValidity() )
                this.callbacks.accept();
        };

        picker.addEventListener('keydown', event => {
            if( event.key === 'Enter' ) {
                event.preventDefault();
                accept();
            }
        });

        this._follow = text => picker.value = toIsoDate(text, format) || '';

        element.append(h('div', { class: 'tools' }, picker, h('button', { type: 'button', onclick: accept }, 'OK')));
    }

    _buildSlider(element, pageField, options) {
        const slider = h('input', {
            type: 'range',
            min: pageField.sliderMinValue ?? 0,
            max: pageField.sliderMaxValue ?? 100,
            step: pageField.sliderStep || 1
        });

        const shown = h('span', null);

        // (a field without a value has none before the slider is moved, wherever the slider stands)
        const show = value => {
            const isNumber = typeof value === 'number' && Number.isFinite(value);

            if( isNumber )
                slider.value = String(value);

            shown.textContent = isNumber ? withDecimalMark(slider.value, options) : '–';
        };

        slider.addEventListener('input', () => {
            shown.textContent = withDecimalMark(slider.value, options);
            this.callbacks.changed(slider.value);
        });

        slider.addEventListener('keydown', event => {
            if( event.key === 'Enter' ) {
                event.preventDefault();
                this.callbacks.accept();
            }
        });

        show(pageField.numericValue);

        this._follow = text => show(( text.trim() === '' ) ? null : Number(text.replace(',', '.')));

        element.append(h('div', { class: 'tools' }, slider, shown,
            h('button', { type: 'button', onclick: () => this.callbacks.accept() }, 'OK')));
    }

    /**
     * Puts the window beside the field, as on Windows (CExtendedControl in cspro/zCapiO), so that the fields that come next can
     * be seen and clicked: to the right of it, or to the left when its text stands on the right. Where there is no room for
     * that, it stands under the field, or above it when there is more room there. It is never higher than the room that it
     * has: what does not fit is reached by scrolling in it.
     */
    reposition() {
        if( !this.element || !this.anchor )
            return;

        const { style } = this.element;
        const anchor = this.anchor.getBoundingClientRect();
        const form = this._form.getBoundingClientRect();

        // (it would be narrower near the right edge of the page)
        style.left = '0';

        const width = this.element.offsetWidth;
        const isTextOnRight = !!this._text && this._text.getBoundingClientRect().left >= anchor.right;
        const beside = isTextOnRight ? anchor.left - DISTANCE - width : anchor.right + DISTANCE;
        const isBeside = beside >= MARGIN && beside + width <= window.innerWidth - MARGIN;

        const below = window.innerHeight - anchor.bottom - 2 * MARGIN;
        const above = anchor.top - 2 * MARGIN;
        const maxHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, isBeside ? form.height - 2 * MARGIN : Math.max(below, above)));

        style.maxHeight = `${maxHeight}px`;
        style.minHeight = `${Math.min(this._height, maxHeight)}px`;

        const height = this.element.offsetHeight;
        let top, left;

        // (the question text above the form is not covered)
        if( isBeside ) {
            top = Math.max(form.top + MARGIN, Math.min(( anchor.top + anchor.bottom - height ) / 2, form.bottom - height - MARGIN));
            left = beside;
        }

        else {
            top = ( height > below && above > below ) ? anchor.top - height - MARGIN : anchor.bottom + MARGIN;
            left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN));
        }

        style.top = `${Math.max(MARGIN, Math.min(top, window.innerHeight - height - MARGIN))}px`;
        style.left = `${left}px`;

        // (the field was scrolled out of sight: its answers would stand beside another one)
        this.element.classList.toggle('away', !isInSight(this.anchor));
    }

    dispose() {
        this.hide();
        window.removeEventListener('resize', this._reposition);
    }
}


/**
 * Whether the codes stand beside the answers, as they always do in CSEntry on Windows: they are what the operator types in
 * the field. Codes that nobody types would only take the room of the text.
 */
function showsCodes({ isNumeric, captureTypeName, responses }) {
    return isNumeric || TICKED.has(captureTypeName) || responses.every(response => codeOf(response).trim().length <= LONGEST_TYPED_CODE);
}

/** A number of the engine, or a range of them ("0.5 - 99.5"), as the application writes it. */
function withDecimalMark(number, { decimalMark = '.' }) {
    return number.replaceAll('.', decimalMark);
}

/**
 * Whether something of a field is seen. The form scrolls, and so does each roster in it, whose headings stay where they are
 * and cover what goes under them.
 */
function isInSight(field) {
    let { left, top, right, bottom } = field.getBoundingClientRect();

    for( let around = field.parentElement; around !== null; around = around.parentElement ) {
        if( getComputedStyle(around).overflow !== 'visible' ) {
            const box = around.getBoundingClientRect();

            left = Math.max(left, box.left);
            top = Math.max(top, box.top);
            right = Math.min(right, box.right);
            bottom = Math.min(bottom, box.bottom);
        }
    }

    const roster = field.closest('.cs-roster');
    const corner = roster?.querySelector('th.stub')?.getBoundingClientRect();

    if( corner ) {
        top = Math.max(top, corner.bottom);

        if( getComputedStyle(roster).direction === 'rtl' )
            right = Math.min(right, corner.left);

        else
            left = Math.max(left, corner.right);
    }

    return left < right && top < bottom;
}


// --------------------------------------------------------------------------------------------------
// check boxes: the field has the codes of the ticked ones, one after the other and each with as many
// characters as the longest has (ResponseProcessor in zEngineO/ResponseProcessor.cpp)
// --------------------------------------------------------------------------------------------------

const codeOf = response => String(response.code ?? '');

const widthOfCodes = responses => Math.max(1, ...responses.map(response => [...codeOf(response)].length));

function textOfTicked(responses, selected) {
    const width = widthOfCodes(responses);

    return responses.filter((response, index) => selected.has(index)).map(response => codeOf(response).padEnd(width)).join('').trimEnd();
}

/** The positions of the responses whose codes are in a text, in the order of the responses. */
function tickedInText(responses, text, isNumeric) {
    const width = widthOfCodes(responses);
    const characters = [...text];
    const positions = new Set();

    for( let start = 0; start < characters.length; start += width )
        positions.add(positionOfCode(responses, characters.slice(start, start + width).join(''), isNumeric));

    positions.delete(-1);

    return [...positions].sort((a, b) => a - b);
}

/**
 * The position of the response with a code, or -1. (In a number "1" is the code "01" as well, and 12 is in the range "0 - 97";
 * a text is a code or it is none.)
 */
function positionOfCode(responses, text, isNumeric) {
    const wanted = text.trim();

    if( wanted === '' )
        return -1;

    const position = responses.findIndex(response => codeOf(response).trim() === wanted);

    if( position >= 0 || !isNumeric || !/^-?\d+([.,]\d+)?$/.test(wanted) )
        return position;

    const number = Number(wanted.replace(',', '.'));

    return responses.findIndex(response => {
        const [, from, to = from] = /^(-?\d+(?:\.\d+)?)(?: - (-?\d+(?:\.\d+)?))?$/.exec(codeOf(response).trim()) ?? [];

        return number >= Number(from) && number <= Number(to);
    });
}

/** Whether a response of a number stands for no number: "Not Applicable" has no code, or its own name for one when the engine has added it. */
export const isBlankAnswer = response => response?.isDiscrete !== false && !/^-?[\d.,]/.test(codeOf(response).trim());

function positionOfBlank(responses) {
    return responses.findLastIndex(isBlankAnswer);
}


// --------------------------------------------------------------------------------------------------
// dates
// --------------------------------------------------------------------------------------------------

/** The positions of the year, the month and the day in a format such as "yyyyMMdd" or "dd/MM/yyyy"; null for one that it lacks. */
function dateParts(format) {
    const part = pattern => {
        const match = pattern.exec(format);
        return match ? { start: match.index, length: match[0].length } : null;
    };

    return { year: part(/y+/), month: part(/M+/), day: part(/d+/) };
}

/**
 * The date of a text, as a date picker wants it; null when it is none. What the format lacks is taken
 * from today (the year) or is the first (the month, the day). A year of two digits is that of CSEntry
 * on Windows: from 70 on it is one of the last century (CCapiControl::TranslateDateToCOleDateTime).
 */
export function toIsoDate(text, format) {
    if( text.trim() === '' || text.trim().length > format.length )
        return null;

    // (a number without leading zeros has blanks in their place, or nothing)
    const digits = text.trimEnd().replaceAll(' ', '0').padStart(format.length, '0');
    const { year, month, day } = dateParts(format);
    const read = (part, otherwise) => part ? digits.substring(part.start, part.start + part.length) : String(otherwise);

    const shownYear = read(year, new Date().getFullYear());
    const fullYear = ( shownYear.length !== 2 ) ? shownYear : ( Number(shownYear) >= 70 ) ? `19${shownYear}` : `20${shownYear}`;
    const iso = `${fullYear}-${read(month, 1).padStart(2, '0')}-${read(day, 1).padStart(2, '0')}`;

    // (the 31st of June is the 1st of July for JavaScript, and no date for a date picker)
    return ( /^[1-9]\d{3}-\d{2}-\d{2}$/.test(iso) && new Date(`${iso}T00:00:00Z`).toJSON()?.startsWith(iso) ) ? iso : null;
}

export function fromIsoDate(iso, format) {
    const [year, month, day] = iso.split('-');

    return format.replace(/y+/, match => ( match.length === 2 ) ? year.slice(-2) : year)
                 .replace(/M+/, match => ( match.length === 1 ) ? String(Number(month)) : month)
                 .replace(/d+/, match => ( match.length === 1 ) ? String(Number(day)) : day);
}
