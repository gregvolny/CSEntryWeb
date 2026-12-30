/**
 * The menu bar and the toolbar, and the keys of the commands. The names of the commands are those of CSEntry on Windows;
 * what each one does, and when it is available, is decided by the view (index.js).
 */

import { h } from './dom.js';

const SEPARATOR = null;

/** The menus: [name of the command, text, key shown next to it (see commandOfKey), whether it can be switched on]. */
export const MENUS = [
    ['File', [
        ['open', 'Open Application…', 'Ctrl+O'],
        SEPARATOR,
        ['partialSave', 'Save Partial Case', 'Ctrl+R'],
        ['sync', 'Synchronize', 'Ctrl+Shift+S'],
        SEPARATOR,
        ['exit', 'Close Application']
    ]],
    ['Mode', [
        ['addCase', 'Add Case', 'Ctrl+A'],
        ['modifyCase', 'Modify Case', 'Ctrl+M'],
        ['viewCase', 'View Case'],
        SEPARATOR,
        ['stop', 'Stop', 'Esc']
    ]],
    ['Edit', [
        ['insertCase', 'Insert Case', 'Ins'],
        ['deleteCase', 'Delete Case', 'Del'],
        ['findCase', 'Find Case…', 'Ctrl+F'],
        SEPARATOR,
        ['insertOcc', 'Insert Group Occurrence', 'F3'],
        ['insertOccAfter', 'Insert Group Occurrence After', 'Ctrl+F3'],
        ['deleteOcc', 'Delete Group Occurrence', 'F4'],
        ['sortOcc', 'Sort Group Occurrences', 'F5'],
        SEPARATOR,
        ['fieldNote', 'Field Note…', 'Ctrl+N'],
        ['caseNote', 'Case Note…'],
        ['reviewNotes', 'Review Notes…']
    ]],
    ['Navigation', [
        ['previousField', 'Previous Field', 'Shift+Tab'],
        ['nextField', 'Next Field', 'Tab'],
        SEPARATOR,
        ['firstCase', 'First Case', 'Ctrl+Home'],
        ['prevCase', 'Previous Case', 'Ctrl+PgUp'],
        ['nextCase', 'Next Case', 'Ctrl+PgDn'],
        ['lastCase', 'Last Case', 'Ctrl+End'],
        SEPARATOR,
        ['endGroupOcc', 'End Group Occurrence', 'Num /'],
        ['endGroup', 'End Group', 'Ctrl+/'],
        ['endLevelOcc', 'End Level Occurrence', 'F12'],
        ['endLevel', 'End Level', 'Ctrl+F12'],
        ['advanceToEnd', 'Advance to End', 'F10'],
        SEPARATOR,
        ['previousPersistent', 'Previous Persistent Value', 'F7'],
        ['goTo', 'Go To…', 'F6']
    ]],
    ['View', [
        ['fullScreen', 'Full Screen', 'Ctrl+J', true],
        SEPARATOR,
        ['toggleCaseTree', 'Case Tree', '', true],
        ['toggleNames', 'Names in Case Tree', 'Ctrl+T', true],
        SEPARATOR,
        ['fieldHelp', 'Help for the Field', 'F2', true],
        ['showRefusals', 'Show Refusal Options']
    ]],
    ['Options', [
        ['changeLanguage', 'Change Language…', 'Ctrl+L'],
        ['showResponses', 'Show Responses', 'Ctrl+K', true]
    ]],
    ['Help', [
        ['installApp', 'Install CSEntry Web…'],                 // (shown where the browser lets a page offer it)
        ['about', 'About CSEntry Web']
    ]]
];

/** The keys that a browser keeps for itself in a window with tabs. They work, and are shown, where CSEntry Web has a window of its own. */
export const OWN_WINDOW_KEYS = ['Ctrl+N', 'Ctrl+T', 'Ctrl+PgUp', 'Ctrl+PgDn'];

/** The toolbar: [name of the command, symbol, what it does]. */
export const TOOLBAR = [
    ['open', '📂', 'Open Application'],
    SEPARATOR,
    ['addCase', '➕', 'Add Case'],
    ['modifyCase', '✏️', 'Modify Case'],
    ['stop', '⏹️', 'Stop (Esc)'],
    SEPARATOR,
    ['firstCase', '⏮️', 'First Case'],
    ['prevCase', '◀️', 'Previous Case'],
    ['nextCase', '▶️', 'Next Case'],
    ['lastCase', '⏭️', 'Last Case'],
    SEPARATOR,
    ['partialSave', '💾', 'Save Partial Case'],
    ['fieldNote', '📝', 'Field Note']
];

/** The commands that a button of the userbar can stand for, by the names that logic has for them: do("NextField"). */
export const USERBAR_COMMANDS = {
    NextField: 'nextField', PreviousField: 'previousField', AdvanceToEnd: 'advanceToEnd', EditNote: 'fieldNote',
    ChangeLanguage: 'changeLanguage', PartialSave: 'partialSave', FieldHelp: 'fieldHelp',
    InsertGroupOcc: 'insertOcc', InsertGroupOccAfter: 'insertOccAfter', DeleteGroupOcc: 'deleteOcc', SortGroupOcc: 'sortOcc',
    EndGroupOcc: 'endGroupOcc', EndGroup: 'endGroup', EndLevelOcc: 'endLevelOcc', EndLevel: 'endLevel',
    FullScreen: 'fullScreen', ToggleResponses: 'showResponses', ToggleAllResponses: 'showResponses'
};


// --------------------------------------------------------------------------------------------------
// the keys of the commands: those of CSEntry on Windows (CSEntry/CSEntry.rc and DEEdit.cpp)
// --------------------------------------------------------------------------------------------------

const KEYS = {
    Escape: 'stop', F2: 'fieldHelp', F3: 'insertOcc', F4: 'deleteOcc', F5: 'sortOcc', F6: 'goTo', F7: 'previousPersistent',
    F10: 'advanceToEnd', F12: 'endLevelOcc'
};

const KEYS_WITH_CTRL = { F3: 'insertOccAfter', F12: 'endLevel', '/': 'endGroup' };

/** (Ctrl and A, C, V, X, Y or Z are what a browser does with a text; and Ctrl+W closes its window.) */
const LETTERS_WITH_CTRL = {
    F: 'findAnswer', J: 'fullScreen', K: 'showResponses', L: 'changeLanguage', M: 'modifyCase', N: 'fieldNote', O: 'open',
    R: 'partialSave', S: 'stop', T: 'toggleNames'
};

/** While no case is open the keyboard is in the list of the cases, where there is no text. */
const KEYS_OF_LISTING = { Insert: 'insertCase', Delete: 'deleteCase' };
const KEYS_OF_LISTING_WITH_CTRL = { Home: 'firstCase', PageUp: 'prevCase', PageDown: 'nextCase', End: 'lastCase' };
const LETTERS_OF_LISTING_WITH_CTRL = { A: 'addCase', F: 'findCase' };

/**
 * The command that a key stands for, or null.
 * @param {KeyboardEvent|object} event
 * @param {object} [options]
 * @param {boolean} [options.isListing] whether no case is open
 */
export function commandOfKey(event, { isListing = false } = { }) {
    if( event.altKey || event.metaKey )
        return null;

    if( event.ctrlKey ) {
        const letter = letterOfKey(event);

        if( event.shiftKey )
            return ( letter === 'S' ) ? 'sync' : ( event.key === '/' ) ? 'endGroup' : null;

        return ( isListing ? KEYS_OF_LISTING_WITH_CTRL[event.key] ?? LETTERS_OF_LISTING_WITH_CTRL[letter] : null ) ??
               KEYS_WITH_CTRL[event.key] ?? LETTERS_WITH_CTRL[letter] ?? null;
    }

    if( event.code === 'NumpadDivide' )
        return 'endGroupOcc';

    // (with Shift they are others: Shift+F10 opens the menu of a field, with "Paste")
    if( event.shiftKey )
        return ( event.key === 'Escape' ) ? 'stop' : null;

    return ( isListing ? KEYS_OF_LISTING[event.key] : null ) ?? KEYS[event.key] ?? null;
}

/** Whether a browser loads the page again with a key. (Two of these keys are commands.) */
export function isReloadKey(event) {
    return ( event.key === 'F5' && !event.altKey ) || ( ( event.ctrlKey || event.metaKey ) && !event.altKey && letterOfKey(event) === 'R' );
}

/** The menu that a key opens, by its position; -1: none. (With Option, a Mac types other characters.) */
export function menuOfKey(event) {
    if( !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || isMac() )
        return -1;

    const letter = letterOfKey(event);

    return MENUS.findIndex(([title]) => title[0] === letter);
}

/** The letter of a key; that of the place where it is, on the keyboard of another alphabet. */
function letterOfKey({ key, code }) {
    return /^[a-z]$/i.test(key) ? key.toUpperCase() : ( /^[\x20-\x7e]$/.test(key) ? null : /^Key([A-Z])$/.exec(code ?? '')?.[1] ) ?? null;
}

function isMac() {
    return /^mac/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
}


// --------------------------------------------------------------------------------------------------
// the menu bar
// --------------------------------------------------------------------------------------------------

/**
 * Builds the menu bar. A menu that is open has the keyboard, as on Windows: the arrow keys go through it and to the other
 * menus, Enter or the first letter of a command runs it, Escape leaves the menus.
 * @param {function(string): void} run runs a command
 * @param {function(): void} leave the keyboard is for the form again
 */
export function createMenuBar(run, leave) {
    const bar = h('div', { class: 'mfc-menubar', role: 'menubar' });
    const menus = [];

    const active = () => {
        const element = bar.getRootNode().activeElement ?? null;
        return bar.contains(element) ? element : null;
    };

    const closeAll = () => menus.filter(menu => menu.isOpen).forEach(menu => {
        menu.isOpen = false;
        menu.element.classList.remove('open');
        menu.label.setAttribute('aria-expanded', 'false');
    });

    // (in a low window, or a page that is shown larger, a menu scrolls)
    const open = menu => {
        closeAll();
        menu.isOpen = true;
        menu.element.classList.add('open');
        menu.label.setAttribute('aria-expanded', 'true');
        menu.dropdown.style.maxHeight = `${Math.max(60, window.innerHeight - menu.element.getBoundingClientRect().bottom - 6)}px`;
        menu.label.focus({ preventScroll: true });
    };

    const close = () => {
        closeAll();
        active()?.blur();
    };

    const choose = item => {
        close();
        leave();
        run(item.dataset.action);
    };

    /** The commands of a menu that can be chosen. */
    const itemsOf = menu => [...menu.dropdown.querySelectorAll('.menu-dropdown-item')].filter(item => !item.matches('.disabled, .hidden'));

    for( const [title, items] of MENUS ) {
        const dropdown = h('div', { class: 'menu-dropdown', role: 'menu' });

        for( const item of items ) {
            if( item === SEPARATOR ) {
                dropdown.append(h('div', { class: 'menu-dropdown-sep' }));
                continue;
            }

            const [command, text, shortcut, checkable] = item;

            const element = h('div', {
                class: `menu-dropdown-item${checkable ? ' checkable' : ''}`,
                role: checkable ? 'menuitemcheckbox' : 'menuitem',
                tabindex: -1,
                dataset: { action: command },
                onclick: () => choose(element),
                // (the one that the mouse is on is the one that Enter runs)
                onmousemove: () => {
                    if( active() !== element )
                        element.focus({ preventScroll: true });
                }
            },
                checkable ? h('span', { class: 'menu-check' }) : null,
                h('span', { class: 'menu-text' }, text),
                h('span', { class: `menu-shortcut${OWN_WINDOW_KEYS.includes(shortcut) ? ' own-window' : ''}` }, shortcut || ''));

            dropdown.append(element);
        }

        const label = h('span', { class: 'menu-label', role: 'menuitem', tabindex: -1, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, h('u', null, title[0]), title.slice(1));
        const menu = { element: h('div', { class: 'menu-item' }, label, dropdown), label, dropdown, letter: title[0], isOpen: false };

        // (a click on a gray command, or between two of them, does nothing, as on Windows)
        label.addEventListener('click', () => {
            if( menu.isOpen ) {
                close();
                leave();
            }

            else
                open(menu);
        });

        // with a menu open, moving the mouse along the bar opens the others
        menu.element.addEventListener('mouseenter', () => {
            if( !menu.isOpen && menus.some(other => other.isOpen) )
                open(menu);
        });

        menus.push(menu);
        bar.append(menu.element);
    }

    bar.addEventListener('mousedown', event => event.preventDefault());

    // (the operator clicked in a page that is shown, say)
    bar.addEventListener('focusout', event => {
        if( !bar.contains(event.relatedTarget) )
            closeAll();
    });

    bar.addEventListener('keydown', event => {
        const element = active();
        const index = menus.findIndex(({ element: menu }) => menu.contains(element));

        // (Alt alone leads out of the menus when it is released: that is for whoever led into them with it)
        if( index < 0 || event.isComposing || event.key === 'Alt' )
            return;

        // (the keys of a menu are not those of the form, nor of the browser)
        event.preventDefault();
        event.stopPropagation();

        const menu = menus[index];
        const items = itemsOf(menu);
        const goTo = item => ( item ?? menu.label ).focus();

        const goToMenu = next => {
            const { isOpen } = menu;
            const other = menus[( next + menus.length ) % menus.length];

            if( isOpen ) {
                open(other);
                itemsOf(other)[0]?.focus();
            }

            else
                other.label.focus();
        };

        // (this also takes a key that is pressed for the menus as such: Alt+E while another menu is open)
        const wanted = menuOfKey(event);

        if( wanted >= 0 ) {
            bar.openMenu(wanted);
            return;
        }

        if( event.ctrlKey || event.altKey || event.metaKey )
            return;

        const position = items.indexOf(element);

        switch( event.key ) {
            case 'Escape':
            case 'Tab':
                close();
                leave();
                return;

            case 'ArrowLeft':
                goToMenu(index - 1);
                return;

            case 'ArrowRight':
                goToMenu(index + 1);
                return;

            case 'ArrowDown':
            case 'ArrowUp':
                if( !menu.isOpen )
                    open(menu);

                goTo(( event.key === 'ArrowDown' ) ? items[position + 1] ?? items[0] : items[( position < 0 ? items.length : position ) - 1] ?? items.at(-1));
                return;

            case 'Home':
            case 'End':
                if( menu.isOpen )
                    goTo(( event.key === 'Home' ) ? items[0] : items.at(-1));

                return;

            case 'Enter':
            case ' ':
                if( position >= 0 )
                    choose(element);

                else {
                    open(menu);
                    goTo(items[0]);
                }

                return;
        }

        if( [...event.key].length !== 1 )
            return;

        const letter = event.key.toUpperCase();

        // a letter: that of a menu, when none is open; else that of a command
        if( !menu.isOpen ) {
            const other = menus.findIndex(candidate => candidate.letter === letter);

            if( other >= 0 )
                bar.openMenu(other);

            return;
        }

        const meant = items.filter(item => item.querySelector('.menu-text').textContent.toUpperCase().startsWith(letter));

        if( meant.length === 1 )
            choose(meant[0]);

        else if( meant.length > 1 )
            goTo(meant.find(item => items.indexOf(item) > position) ?? meant[0]);
    });

    /** Closes the menu that is open; returns whether the menus had the keyboard. */
    bar.closeMenus = () => {
        const hadKeyboard = bar.hasKeyboard;
        close();
        return hadKeyboard;
    };

    /** Opens a menu and goes to its first command; -1: goes to the first menu, and opens none. */
    bar.openMenu = index => {
        // (an application can leave the menus out)
        if( bar.getClientRects().length === 0 )
            return;

        if( index < 0 ) {
            closeAll();
            menus[0].label.focus({ preventScroll: true });
        }

        else {
            open(menus[index]);
            itemsOf(menus[index])[0]?.focus();
        }
    };

    Object.defineProperty(bar, 'hasKeyboard', { get: () => active() !== null });

    return bar;
}

/**
 * Builds the toolbar.
 * @param {function(string): void} run runs a command
 */
export function createToolbar(run) {
    const toolbar = h('div', { class: 'mfc-toolbar', role: 'toolbar' });

    for( const item of TOOLBAR ) {
        if( item === SEPARATOR ) {
            toolbar.append(h('div', { class: 'toolbar-sep' }));
            continue;
        }

        const [command, symbol, title] = item;

        toolbar.append(h('button', {
            type: 'button', class: 'toolbar-btn', title, 'aria-label': title,
            dataset: { action: command },
            onclick: () => run(command),
            onmousedown: event => event.preventDefault()
        }, h('span', { class: 'toolbar-icon' }, symbol)));
    }

    toolbar.append(h('div', { class: 'toolbar-sep' }), h('span', { class: 'app-name' }));

    return toolbar;
}

/**
 * Shows which commands are available.
 * @param {ParentNode} root what contains the menu bar and the toolbar
 * @param {function(string): { enabled: boolean, checked?: boolean, hidden?: boolean }} stateOf
 */
export function updateCommands(root, stateOf) {
    for( const element of root.querySelectorAll('[data-action]') ) {
        const state = stateOf(element.dataset.action);

        // a command that is not offered at all here is left out of its menu
        element.classList.toggle('hidden', !!state.hidden);

        if( element.tagName === 'BUTTON' ) {
            element.disabled = !state.enabled;
            continue;
        }

        element.classList.toggle('disabled', !state.enabled);
        element.setAttribute('aria-disabled', String(!state.enabled));

        const check = element.querySelector('.menu-check');

        if( check ) {
            check.textContent = state.checked ? '✓' : '';
            element.setAttribute('aria-checked', String(!!state.checked));
        }
    }
}
