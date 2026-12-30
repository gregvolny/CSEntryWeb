/**
 * Dialogs: the message boxes and lists that the engine asks for, and the frames that show the
 * engine's own HTML (its dialogs, reports and other pages that an application views).
 *
 * As long as a dialog is open the keyboard stays in it, as in a window of Windows: what is behind it
 * is inert, Tab goes around in it, and a click on its text does not take the keyboard away. When the
 * last one has closed the page says where the keyboard goes (onIdle).
 */

import { h } from './dom.js';
import { isReloadKey } from './menus.js';

// the buttons of a Windows message box, by its type, with the values that Windows gives them
const ID_OK = 1, ID_CANCEL = 2, ID_YES = 6;

export const ID_NO = 7;

/** What takes the keyboard. */
const FOCUSABLE = 'button, input, textarea, select, iframe, [tabindex]';

/** Where the engine's own dialogs are; every other page that is shown as a dialog is one of an application. */
const ENGINE_DIALOGS = /\/Assets\/html\//;

const MESSAGE_BOX_BUTTONS = {
    0: [['OK', ID_OK]],
    1: [['OK', ID_OK], ['Cancel', ID_CANCEL]],
    3: [['Yes', ID_YES], ['No', ID_NO], ['Cancel', ID_CANCEL]],
    4: [['Yes', ID_YES], ['No', ID_NO]]
};

export class Dialogs {
    /**
     * @param {HTMLElement} layer the element that the dialogs cover (the frame of the application)
     * @param {object} options
     * @param {function(): object} options.getSession the engine session
     * @param {function(): void} [options.onIdle] called when the last dialog has closed
     * @param {function(): boolean} [options.keepsPage] whether something would be lost if the browser loaded the page again
     */
    constructor(layer, options) {
        this.layer = layer;
        this.options = options;
        this._open = new Set();
        this._progress = null;

        // how many windows there have been (each of them needs names of its own for its elements)
        this._count = 0;
    }

    /** Whether a dialog is open (the progress window does not count). */
    get isOpen() {
        return this._open.size > 0;
    }

    /** The largest size of a page of the engine. */
    maxDisplaySize() {
        return {
            width: Math.max(280, Math.floor(this.layer.clientWidth * 0.94)),
            height: Math.max(200, Math.floor(this.layer.clientHeight * 0.92))
        };
    }

    _show(panel, { onEscape, onEnter } = {}) {
        const overlay = this._cover(panel, event => {
            if( event.key === 'Escape' && onEscape ) {
                event.preventDefault();
                onEscape();
            }

            else if( event.key === 'Enter' && onEnter && !event.target.matches('textarea, button') ) {
                event.preventDefault();
                onEnter();
            }
        });

        this._open.add(overlay);

        return () => {
            if( !this._open.delete(overlay) )
                return;

            this._uncover(overlay);

            if( this._open.size === 0 )
                this.options.onIdle?.();
        };
    }

    /** Puts a window over everything that there is, which gets the keyboard and keeps it. */
    _cover(panel, onKeyDown) {
        const overlay = h('div', { class: 'cs-overlay', tabindex: -1 }, panel);

        // (for whoever does not see it: that it is a window, and its title. A page in a window has its own.)
        const title = panel.querySelector('.title > span') ?? panel.querySelector('.title');

        if( title ) {
            title.id = `cs-title-${++this._count}`;
            panel.setAttribute('aria-labelledby', title.id);
            panel.setAttribute('aria-modal', 'true');

            if( !panel.hasAttribute('role') )
                panel.setAttribute('role', 'dialog');
        }

        const active = () => overlay.getRootNode().activeElement;
        let last = null;

        // a click beside the window takes nothing away from it (nor one on its title, when a page has the keyboard: what
        // had it in that page would not get it back)
        overlay.addEventListener('mousedown', event => {
            if( event.target === overlay || ( active()?.tagName === 'IFRAME' && event.target.closest(FOCUSABLE) === overlay ) )
                event.preventDefault();
        });

        overlay.addEventListener('focusin', event => {
            if( event.target !== overlay )
                last = event.target;
        });

        // a click beside the buttons and the boxes: the keyboard goes back to where it was
        overlay.addEventListener('mouseup', event => {
            if( event.target.closest(FOCUSABLE) !== overlay )
                return;

            setTimeout(() => {
                if( active() === overlay || !overlay.contains(active()) )
                    ( last?.isConnected ? last : overlay.querySelector(FOCUSABLE) )?.focus();
            }, 0);
        });

        overlay.addEventListener('keydown', event => {
            // the keys of a dialog are not shortcuts of the application
            event.stopPropagation();

            // (an input method is composing a character: Enter and Escape are for that)
            if( event.isComposing )
                return;

            if( event.key === 'Tab' && !event.ctrlKey && !event.altKey )
                keepInside(overlay, event);

            else
                onKeyDown(event);
        });

        // (what had the keyboard gets it back when nothing else asks for it: see _uncover)
        overlay.keyboardBefore = this.layer.getRootNode().activeElement;

        this.layer.append(overlay);
        this._setInert();

        // (until something in the window gets it)
        overlay.focus({ preventScroll: true });

        return overlay;
    }

    _uncover(overlay) {
        overlay.remove();
        this._setInert();

        if( overlay.keyboardBefore?.isConnected && this.layer.getRootNode().activeElement === null )
            overlay.keyboardBefore.focus({ preventScroll: true });
    }

    /** Only the window on top can be used. */
    _setInert() {
        const top = [...this.layer.children].findLast(element => element.classList.contains('cs-overlay'));

        for( const element of this.layer.children )
            element.inert = top !== undefined && element !== top;
    }

    /** F5 and Ctrl+R, pressed in a page that is shown, load the whole page again: not while something would be lost. */
    _keepPageIn(frame) {
        onKeyIn(frame, event => {
            if( isReloadKey(event) && this.options.keepsPage?.() )
                event.preventDefault();
        });
    }

    /** Closes everything without answers (the engine is being closed). */
    closeAll() {
        for( const overlay of [...this._open] ) {
            this._open.delete(overlay);
            this._uncover(overlay);
        }

        this.progress({ action: 'hide' });
    }


    // ----------------------------------------------------------------------------------------------
    // plain dialogs
    // ----------------------------------------------------------------------------------------------

    /**
     * A message with buttons.
     * @param {object} [options] defaultIndex: the button that has the keyboard at first; -1: none has it, so that Enter
     *        does nothing before the operator has gone to a button; cancelIndex; takesLetters: whether the first letter of
     *        a button presses it
     * @returns {Promise<number>} the position of the button; cancelIndex when the dialog was escaped
     */
    message(title, message, buttons = ['OK'], { defaultIndex = 0, cancelIndex = -1, takesLetters = true } = {}) {
        return new Promise(resolve => {
            const answer = index => {
                close();
                resolve(index);
            };

            const buttonElements = buttons.map((caption, index) =>
                h('button', { type: 'button', class: ( index === defaultIndex ) ? 'default' : '', onclick: () => answer(index) }, caption));

            const body = h('div', { class: 'body', id: `cs-message-${this._count}` }, message);

            const panel = h('div', { class: 'cs-dialog', role: 'alertdialog', tabindex: ( defaultIndex < 0 ) ? -1 : null, 'aria-describedby': body.id },
                h('div', { class: 'title' }, title || 'CSEntry'),
                body,
                h('div', { class: 'buttons' }, buttonElements));

            const close = this._show(panel, {
                onEscape: ( cancelIndex >= 0 || buttons.length === 1 ) ? () => answer(( cancelIndex >= 0 ) ? cancelIndex : 0) : null
            });

            panel.addEventListener('keydown', event => useKeyOfButtons(event, panel, buttonElements, takesLetters));

            ( ( defaultIndex < 0 ) ? panel : buttonElements[defaultIndex] ?? buttonElements[0] ).focus();
        });
    }

    /**
     * A Windows message box: returns the value of the button (1 OK, 2 Cancel, 6 Yes, 7 No).
     * @param {number} type which buttons it has, and which one gets the keyboard, as Windows has them (MB_...)
     * @param {number} [defaultId] the button that gets the keyboard instead, because its answer does no harm: it is also
     *        the one for Escape. (Otherwise Escape does nothing where there are only Yes and No, as on Windows.)
     */
    async messageBox(title, message, type, defaultId = 0) {
        const buttons = MESSAGE_BOX_BUTTONS[Number(type) & 0xF] || MESSAGE_BOX_BUTTONS[0];
        const cancelIndex = buttons.findIndex(([, id]) => id === ID_CANCEL);
        const defaultIndex = defaultId ? buttons.findIndex(([, id]) => id === defaultId) : ( Number(type) >> 8 ) & 0xF;

        const index = await this.message(title, message, buttons.map(([caption]) => caption), {
            defaultIndex: buttons[defaultIndex] ? defaultIndex : 0,
            cancelIndex: ( cancelIndex >= 0 || !defaultId ) ? cancelIndex : defaultIndex
        });

        return buttons[index][1];
    }

    /** The same while the engine cannot wait: with the browser's own boxes, which stop everything. */
    blockingMessageBox(title, message, type) {
        const text = title ? `${title}\n\n${message}` : message;
        const buttons = Number(type) & 0xF;

        if( buttons === 1 )
            return window.confirm(text) ? ID_OK : ID_CANCEL;

        if( buttons === 3 || buttons === 4 )
            return window.confirm(text) ? ID_YES : ID_NO;

        window.alert(text);

        return ID_OK;
    }

    /**
     * A list to choose from: rows of one or several columns.
     * @param {object} options title, columnTitles, rows (arrays of cells), rowTextColors, multiple; chosen: the row that is
     *        chosen at first (without multiple)
     * @returns {Promise<number|number[]|null>} the position of the row (the positions, with multiple),
     *          or null when the dialog was canceled
     */
    list({ title, columnTitles, rows, rowTextColors, multiple = false, chosen = -1 }) {
        return new Promise(resolve => {
            const selected = new Set();
            const idOfRow = index => `cs-row-${this._count}-${index}`;

            const answer = value => {
                close();
                resolve(value);
            };

            const accept = () => {
                if( multiple )
                    answer([...selected].sort((a, b) => a - b));

                else if( selected.size > 0 )
                    answer([...selected][0]);
            };

            // the row that the keyboard is at
            let current = -1;

            const choose = index => {
                current = index;

                if( multiple ) {
                    selected.has(index) ? selected.delete(index) : selected.add(index);
                }

                else {
                    selected.clear();
                    selected.add(index);
                }

                showSelection();
            };

            const showSelection = () => rowElements.forEach((element, position) => {
                element.classList.toggle('selected', selected.has(position));
                element.classList.toggle('current', multiple && position === current);
                element.setAttribute('aria-selected', String(selected.has(position)));

                if( position === current )
                    list.setAttribute('aria-activedescendant', element.id);
            });

            const rowElements = rows.map((cells, index) => {
                const row = h('tr', { class: 'item', role: 'option', id: idOfRow(index), 'aria-selected': 'false', style: rowTextColors?.[index] ? { color: rowTextColors[index] } : null },
                    cells.map(cell => h('td', null, cell)));

                row.addEventListener('click', () => choose(index));

                row.addEventListener('dblclick', () => {
                    if( !multiple )
                        answer(index);
                });

                return row;
            });

            const list = h('div', { class: 'list', role: 'listbox', tabindex: 0, 'aria-label': title || 'CSEntry', 'aria-multiselectable': String(multiple) },
                h('table', { role: 'presentation' },
                    columnTitles?.length ? h('thead', { role: 'presentation' }, h('tr', null, columnTitles.map(columnTitle => h('th', null, columnTitle)))) : null,
                    h('tbody', { role: 'presentation' }, rowElements)));

            // The list has the keyboard, as on Windows: the arrow keys choose a row, and Enter is OK. Where
            // several rows can be chosen, the arrow keys go to a row and the space bar chooses it.
            list.addEventListener('keydown', event => {
                const page = Math.max(1, Math.floor(list.clientHeight / Math.max(1, rowElements[0]?.offsetHeight ?? 1)) - 1);

                const next = { ArrowDown: current + 1, ArrowUp: ( current < 0 ) ? rows.length - 1 : current - 1, PageDown: current + page, PageUp: current - page,
                               Home: 0, End: rows.length - 1 }[event.key];

                if( rows.length === 0 || event.ctrlKey || event.altKey || event.metaKey )
                    return;

                if( next !== undefined ) {
                    event.preventDefault();

                    const index = Math.max(0, Math.min(rows.length - 1, next));

                    if( multiple ) {
                        current = index;
                        showSelection();
                    }

                    else {
                        choose(index);
                    }

                    rowElements[index].scrollIntoView({ block: 'nearest' });
                }

                else if( event.key === ' ' ) {
                    event.preventDefault();

                    if( current >= 0 && multiple )
                        choose(current);
                }
            });

            const panel = h('div', { class: 'cs-dialog' },
                h('div', { class: 'title' }, title || 'CSEntry'),
                h('div', { class: 'body' }, list),
                h('div', { class: 'buttons' },
                    h('button', { type: 'button', class: 'default', onclick: accept }, 'OK'),
                    h('button', { type: 'button', onclick: () => answer(null) }, 'Cancel')));

            const close = this._show(panel, { onEscape: () => answer(null), onEnter: accept });

            if( chosen >= 0 ) {
                choose(chosen);
                rowElements[chosen].scrollIntoView({ block: 'nearest' });
            }

            list.focus();
        });
    }

    /**
     * A question answered with text.
     * @returns {Promise<string|null>} null when the dialog was canceled
     */
    prompt({ title, label, initialValue = '', password = false, numeric = false, upperCase = false, multiline = false }) {
        return new Promise(resolve => {
            const input = multiline ? h('textarea', null) :
                                      h('input', { type: password ? 'password' : 'text', inputmode: numeric ? 'decimal' : null, autocomplete: 'off' });

            input.value = initialValue;

            if( !label )
                input.setAttribute('aria-label', title || 'CSEntry');

            const corrected = text => {
                const kept = numeric ? text.replace(/[^0-9.,-]/g, '') : text;

                return upperCase ? kept.toUpperCase() : kept;
            };

            // (the caret stays where it is in the text)
            const correct = () => {
                const { value, selectionStart } = input;

                if( corrected(value) !== value ) {
                    const caret = corrected(value.slice(0, selectionStart)).length;

                    input.value = corrected(value);
                    input.setSelectionRange(caret, caret);
                }
            };

            // (what an input method is composing is left alone until it has ended)
            input.addEventListener('input', event => event.isComposing || correct());
            input.addEventListener('compositionend', correct);

            const answer = value => {
                close();
                resolve(value);
            };

            const panel = h('div', { class: 'cs-dialog' },
                h('div', { class: 'title' }, title || 'CSEntry'),
                h('div', { class: 'body' }, label ? h('label', null, label, input) : input),
                h('div', { class: 'buttons' },
                    h('button', { type: 'button', class: 'default', onclick: () => answer(input.value) }, 'OK'),
                    h('button', { type: 'button', onclick: () => answer(null) }, 'Cancel')));

            const close = this._show(panel, { onEscape: () => answer(null), onEnter: () => answer(input.value) });

            input.focus();
            input.select?.();
        });
    }

    /**
     * The password of an encrypted data file. What is typed cannot be read, so the password of a new file is
     * asked for twice, as on Windows: with a slip of the finger in it nothing that is entered could ever be
     * read again.
     * @returns {Promise<string|null>} null when the dialog was canceled
     */
    password({ title, label, isNew = false }) {
        return new Promise(resolve => {
            const [password, again] = [0, 1].map(() => h('input', { type: 'password', autocomplete: 'off' }));
            const difference = h('div', { class: 'warning', role: 'status' });

            const canBeUsed = () => password.value !== '' && ( !isNew || again.value === password.value );

            const answer = value => {
                close();
                resolve(value);
            };

            const accept = () => {
                if( canBeUsed() )
                    answer(password.value);

                // (Enter in the first box)
                else if( isNew && password.value !== '' )
                    again.focus();
            };

            const ok = h('button', { type: 'button', class: 'default', disabled: true, onclick: accept }, 'OK');

            const panel = h('div', { class: 'cs-dialog' },
                h('div', { class: 'title' }, title || 'Password'),
                h('div', { class: 'body' }, label || null,
                    h('label', null, 'Password:', password),
                    isNew ? [h('label', null, 'Reenter password:', again), difference] : null),
                h('div', { class: 'buttons' }, ok,
                    h('button', { type: 'button', onclick: () => answer(null) }, 'Cancel')));

            panel.addEventListener('input', () => {
                ok.disabled = !canBeUsed();

                // (nothing is said while the second one is still being typed)
                difference.textContent = password.value.startsWith(again.value) ? '' : 'The two passwords are not the same.';
            });

            const close = this._show(panel, { onEscape: () => answer(null), onEnter: accept });

            password.focus();
        });
    }

    /** A name and a password. Returns { username, password }, or null when canceled. */
    login({ title, message }) {
        return new Promise(resolve => {
            const username = h('input', { type: 'text', autocomplete: 'username' });
            const password = h('input', { type: 'password', autocomplete: 'current-password' });

            const answer = value => {
                close();
                resolve(value);
            };

            const accept = () => answer({ username: username.value, password: password.value });

            const panel = h('div', { class: 'cs-dialog' },
                h('div', { class: 'title' }, title || 'Sign in'),
                h('div', { class: 'body' }, message || null,
                    h('label', null, 'User name', username),
                    h('label', null, 'Password', password)),
                h('div', { class: 'buttons' },
                    h('button', { type: 'button', class: 'default', onclick: accept }, 'OK'),
                    h('button', { type: 'button', onclick: () => answer(null) }, 'Cancel')));

            const close = this._show(panel, { onEscape: () => answer(null), onEnter: accept });

            username.focus();
        });
    }


    // ----------------------------------------------------------------------------------------------
    // pages of the engine
    // ----------------------------------------------------------------------------------------------

    /**
     * Shows one of the engine's HTML dialogs, or one of an application. The page draws its own title and
     * buttons, says how large it wants to be, and closes itself with a result. The page of an application
     * can fail to do that (an error in its script): Escape, and a small button at its corner, close it
     * without a result.
     *
     * @param {object} payload url, name, accessToken, displayOptions: what the engine asked for
     * @returns {Promise<string|null|undefined>} the result as JSON text; null when the dialog was
     *          closed without one; undefined when the page cannot work as a dialog (the engine then
     *          uses a plain dialog)
     */
    htmlDialog(payload) {
        const session = this.options.getSession();

        return new Promise(resolve => {
            const max = this.maxDisplaySize();
            const isOfApplication = !ENGINE_DIALOGS.test(payload.url);
            const frame = h('iframe', { title: payload.name || 'Dialog' });
            const panel = h('div', { class: 'cs-dialog frame waiting' }, frame,
                isOfApplication ? h('button', { type: 'button', class: 'close', title: 'Close without an answer', 'aria-label': 'Close without an answer', onclick: () => finish(null) }, '✕') : null);

            // until the page says how large it is, it gets all the room there is, unseen
            const size = { width: max.width, height: max.height };
            let revealTimer = null;
            let finished = false;
            let view = null;

            const applySize = options => {
                const limit = this.maxDisplaySize();

                size.width = toPixels(options?.width, limit.width, size.width);
                size.height = toPixels(options?.height, limit.height, size.height);

                frame.style.width = `${size.width}px`;
                frame.style.height = `${size.height}px`;
            };

            /**
             * Gives the keyboard to the first of some elements that can have it, unless the page has given it to one. The text of
             * a box is selected then, as after the Tab key; in one for several lines the operator goes on behind the text, and so
             * in the box of prompt().
             */
            const giveKeyboard = find => {
                try {
                    const page = frame.contentDocument;
                    const isFree = () => !page.activeElement || page.activeElement === page.body;

                    if( finished || !isFree() )
                        return;

                    const chosen = find(page).find(element => { element.focus(); return !isFree(); });

                    if( chosen?.localName === 'textarea' || chosen?.matches('.my-input') )
                        chosen.setSelectionRange(chosen.value.length, chosen.value.length);

                    else if( chosen?.localName === 'input' )
                        chosen.select();
                }

                catch {
                    // the frame is gone
                }
            };

            let revealed = false;

            const reveal = () => {
                clearTimeout(revealTimer);
                panel.classList.remove('waiting');

                try {
                    frame.contentWindow.focus();
                }

                catch {
                    // the frame is gone
                }

                if( !revealed ) {
                    // The window of prompt() gives the keyboard to its box a third of a second after it is seen: what is typed until
                    // then would be lost, and Enter would accept the rest of it.
                    if( payload.name === 'text-input' )
                        setTimeout(() => giveKeyboard(page => [...page.querySelectorAll('.my-input')].filter(element => element.offsetParent !== null)), 0);

                    // As CSEntry on Windows does it (HtmlDlgBase::OnExecuteSizeUpdate in cspro/zHtml). The window of choices waits
                    // for that: it then marks the default answer, and its OK button needs an answer.
                    setTimeout(() => giveKeyboard(page => [...page.querySelectorAll(`${FOCUSABLE}, a[href]`)].filter(element => element.tabIndex >= 0)), 0);

                    // The buttons of the engine's messages do not count for that. This page gives the keyboard to the default
                    // button of the message, and to nothing when the message has none: Enter then does nothing. A message with a
                    // single button has a single answer, so that button gets the keyboard (after the page has had the time to
                    // choose for itself).
                    if( payload.name === 'errmsg' )
                        setTimeout(() => giveKeyboard(page => [...page.querySelectorAll('button')].filter((button, index, { length }) => length === 1)), 250);
                }

                revealed = true;
            };

            const finish = result => {
                if( finished )
                    return;

                finished = true;
                clearTimeout(revealTimer);
                view?.detach();
                close();
                resolve(result);
            };

            applySize(payload.displayOptions);

            const close = this._show(panel, { onEscape: isOfApplication ? () => finish(null) : null });

            view = session.attachWebView(frame.contentWindow, {
                accessToken: payload.accessToken,
                onClose: resultText => finish(resultText),
                getDisplayOptions: () => ({ ...size }),
                setDisplayOptions: options => {
                    applySize(options);
                    reveal();
                    return true;
                }
            });

            frame.addEventListener('load', () => {
                this._keepPageIn(frame);

                let usable = false;

                try {
                    // (the page is asked: a class that a script declares is not a property of its window)
                    usable = frame.contentWindow.eval('typeof CSProActionInvoker') === 'function';
                }

                catch {
                    // a page of another site, or one that does not allow this
                }

                // a page that cannot talk to the engine can never close itself
                if( !usable ) {
                    finish(undefined);
                    return;
                }

                if( isOfApplication )
                    onEscapeIn(frame, () => finish(null));

                // a page that does not say how large it is is shown as it is
                revealTimer = setTimeout(reveal, 700);
            });

            frame.addEventListener('error', () => finish(undefined));

            frame.src = payload.url;
        });
    }

    /**
     * Shows a page that an application views: a report, a document, a web page.
     * @param {object} payload url, title, width, height, accessToken, inputData, displayOptions
     * @returns {Promise<void>} resolves when the user closes it
     */
    view(payload) {
        const session = this.options.getSession();

        return new Promise(resolve => {
            const title = payload.displayOptions?.title || payload.title;
            const frame = h('iframe', { title: title || 'View' });
            const size = { width: 0, height: 0 };
            let finished = false;
            let view = null;

            // (again when the window changes: an operator who zooms in to read must still be able to close it)
            const applySize = () => {
                const max = this.maxDisplaySize();

                size.width = toPixels(payload.displayOptions?.width ?? payload.width, max.width, Math.min(max.width, 1000));
                size.height = toPixels(payload.displayOptions?.height ?? payload.height, max.height - 34, max.height - 34);

                frame.style.width = `${size.width}px`;
                frame.style.height = `${size.height}px`;
            };

            const finish = () => {
                if( finished )
                    return;

                finished = true;
                window.removeEventListener('resize', applySize);
                view?.detach();
                close();
                resolve();
            };

            applySize();
            window.addEventListener('resize', applySize);

            const panel = h('div', { class: 'cs-dialog frame' },
                h('div', { class: 'title' },
                    h('span', null, title || ( payload.path ? String(payload.path).split(/[\\/]/).pop() : fileNameOfUrl(payload.url) )),
                    ( payload.showCloseButton === false ) ? null : h('button', { type: 'button', title: 'Close', onclick: finish }, '✕')),
                frame);

            const close = this._show(panel, { onEscape: finish });

            // the page may use the Action Invoker, and may close itself with it
            if( isSameOrigin(payload.url) ) {
                view = session.attachWebView(frame.contentWindow, {
                    accessToken: payload.accessToken,
                    inputData: payload.inputData,
                    onClose: finish,
                    getDisplayOptions: () => ({ ...size }),
                    setDisplayOptions: () => false
                });
            }

            frame.addEventListener('load', () => {
                this._keepPageIn(frame);
                onEscapeIn(frame, finish);

                try {
                    frame.contentWindow.focus();
                }

                catch {
                    // a page of another site
                }
            });

            frame.src = payload.url;
        });
    }


    // ----------------------------------------------------------------------------------------------
    // waiting
    // ----------------------------------------------------------------------------------------------

    /**
     * A window for something that the operator waits for and can give up on (a GPS reading): a
     * message, the time that is left, a line that says how it is going, and Cancel.
     * @param {object} options title; message; duration: the longest that it takes, in milliseconds;
     *                         onCancel: called when the operator gives up (the window stays open
     *                         until it is closed)
     * @returns {{ note(text: string): void, close(): void }}
     */
    waiting({ title, message, duration, onCancel }) {
        const started = Date.now();
        const bar = h('progress', { max: duration, value: duration });
        const remaining = h('div', { class: 'remaining' });
        const note = h('div', { class: 'note' });
        const cancelButton = h('button', { type: 'button', onclick: () => onCancel() }, 'Cancel');

        const panel = h('div', { class: 'cs-dialog cs-progress', role: 'dialog' },
            h('div', { class: 'title' }, title || 'CSEntry'),
            h('div', { class: 'body' }, h('div', null, message), bar, remaining, note),
            h('div', { class: 'buttons' }, cancelButton));

        const tick = () => {
            const left = Math.max(0, duration - ( Date.now() - started ));

            bar.value = left;
            remaining.textContent = `Time remaining: ${Math.ceil(left / 1000)} s`;
        };

        const close = this._show(panel, { onEscape: onCancel });
        const timer = setInterval(tick, 250);

        tick();
        cancelButton.focus();

        return {
            note: text => note.textContent = text,
            close: () => {
                clearInterval(timer);
                close();
            }
        };
    }

    /**
     * A recording that the operator is to hear. The window closes by itself at the end. Before that the operator
     * can stop it for a while, hear a part of it again, and close it; and so when the browser stops it (for a call,
     * or because somebody pressed the button of a headset).
     * @param {object} options message: what the application says about it; audio: the recording
     * @returns {Promise<boolean>} false when the browser cannot play it
     */
    recording({ message, audio }) {
        return new Promise(resolve => {
            // (what is not in the page any more does not play any more)
            const finish = played => {
                close();
                resolve(played);
            };

            audio.controls = true;
            audio.tabIndex = 0;
            audio.addEventListener('ended', () => finish(true));
            audio.addEventListener('error', () => finish(false));

            // (the window has the keyboard, and not its button: an Enter that was meant for a field does not close it)
            const panel = h('div', { class: 'cs-dialog cs-recording', role: 'dialog', tabindex: -1 },
                h('div', { class: 'title' }, 'Recording'),
                h('div', { class: 'body' }, message ? h('div', null, message) : null, audio),
                h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => finish(true) }, 'Close (Esc)')));

            const close = this._show(panel, { onEscape: () => finish(true) });

            panel.focus();

            // (a browser that plays nothing before somebody has clicked leaves it to the operator: the player has a button)
            audio.play().catch(() => { });
        });
    }


    // ----------------------------------------------------------------------------------------------
    // progress
    // ----------------------------------------------------------------------------------------------

    /**
     * The engine's progress window (a synchronization, a long operation). It has the keyboard: what is
     * typed meanwhile is not for the form behind it, and Escape is its Cancel.
     * @param {object} payload action: "show", "update" or "hide"; message; percent
     */
    progress(payload) {
        if( payload.action === 'hide' ) {
            if( this._progress === null )
                return;

            this._uncover(this._progress.overlay);
            this._progress = null;

            if( this._open.size === 0 )
                this.options.onIdle?.();

            return;
        }

        if( this._progress === null ) {
            const message = h('div', null);
            const bar = h('progress', { max: 100 });
            const cancel = () => this.options.getSession()?.engine.cancelProgress();

            // (the window itself has the keyboard, and not its button: an Enter that was meant for a field
            // when the window came does not cancel)
            const panel = h('div', { class: 'cs-dialog cs-progress', tabindex: -1 },
                h('div', { class: 'title' }, 'CSEntry'),
                h('div', { class: 'body' }, message, bar),
                h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: cancel }, 'Cancel')));

            const overlay = this._cover(panel, event => {
                if( event.key === 'Escape' ) {
                    event.preventDefault();
                    cancel();
                }
            });

            panel.focus();

            this._progress = { overlay, message, bar };
        }

        if( typeof payload.message === 'string' )
            this._progress.message.textContent = payload.message;

        if( typeof payload.percent === 'number' && payload.percent >= 0 )
            this._progress.bar.value = Math.min(100, payload.percent);

        else if( payload.action === 'show' )
            this._progress.bar.removeAttribute('value');
    }
}


/**
 * What the keys do in a message box of Windows: the arrow keys go from button to button (and Enter presses the one that has
 * the keyboard), and the first letter of a button presses it, when no other one begins with it. OK and Cancel have no letter:
 * a message that comes while the operator types the next answer is not gone before it was read. For the same reason no letter
 * does anything as long as the window has the keyboard, and none of its buttons.
 */
function useKeyOfButtons(event, panel, buttons, takesLetters) {
    const position = buttons.indexOf(event.target);

    if( event.isComposing || event.ctrlKey || event.altKey || event.metaKey || ( position < 0 && event.target !== panel ) )
        return;

    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];

    if( step !== undefined ) {
        event.preventDefault();
        buttons.at(( position < 0 ) ? Math.min(0, step) : ( position + step ) % buttons.length).focus();
    }

    else if( takesLetters && position >= 0 && [...event.key].length === 1 && event.key !== ' ' ) {
        const meant = buttons.filter(button => button.textContent.toLowerCase().startsWith(event.key.toLowerCase()));

        if( buttons.length > 1 && meant.length === 1 && !/^(OK|Cancel)$/.test(meant[0].textContent) ) {
            event.preventDefault();
            meant[0].click();
        }
    }
}


/** Tab in a window: after its last control comes its first one, and the other way round. */
function keepInside(overlay, event) {
    const controls = [...overlay.querySelectorAll(FOCUSABLE)].filter(element => element.tabIndex >= 0 && !element.disabled && element.offsetParent !== null);

    if( controls.length === 0 ) {
        event.preventDefault();
        return;
    }

    const active = overlay.getRootNode().activeElement;

    if( event.shiftKey ? ( active === controls[0] || !controls.includes(active) ) : active === controls.at(-1) ) {
        event.preventDefault();
        ( event.shiftKey ? controls.at(-1) : controls[0] ).focus();
    }
}

/** Calls a function when Escape is pressed in a page that is shown, unless the page did something with the key. */
function onEscapeIn(frame, escaped) {
    onKeyIn(frame, event => {
        if( event.key === 'Escape' && !event.defaultPrevented )
            escaped();
    });
}

function onKeyIn(frame, pressed) {
    try {
        frame.contentWindow.addEventListener('keydown', pressed);
    }

    catch {
        // a page of another site: its keys do not arrive here
    }
}

/** A size that a page asked for (a number of pixels, "640px" or "80%"), within a limit. */
function toPixels(value, limit, fallback) {
    let pixels = NaN;

    if( typeof value === 'number' )
        pixels = value;

    else if( typeof value === 'string' && value.trim().endsWith('%') )
        pixels = limit * parseFloat(value) / 100;

    else if( typeof value === 'string' )
        pixels = parseFloat(value);

    if( !Number.isFinite(pixels) || pixels <= 0 )
        return Math.min(fallback, limit);

    return Math.round(Math.min(Math.max(pixels, 120), limit));
}

function fileNameOfUrl(url) {
    try {
        return decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop()) || 'View';
    }

    catch {
        return 'View';
    }
}

function isSameOrigin(url) {
    try {
        return new URL(url, location.href).origin === location.origin;
    }

    catch {
        return false;
    }
}
