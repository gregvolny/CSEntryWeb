/**
 * The panel on the left: the cases of the data file when no case is open, the tree of the case
 * while one is entered.
 */

import { clear, h } from './dom.js';

export class CasePanel {
    /**
     * @param {HTMLElement} panel the panel (the frame's .mfc-tree-panel)
     * @param {object} callbacks
     * @param {function(object): void} callbacks.openCase a case was double-clicked
     * @param {function(): void} [callbacks.selectionChanged]
     * @param {function(object): void} callbacks.goToNode a field of the case tree was clicked
     */
    constructor(panel, callbacks) {
        this.panel = panel;
        this.callbacks = callbacks;
        this.header = h('div', { class: 'panel-header' });
        this.content = h('div', { class: 'cs-cases', tabindex: 0 });
        this.cases = [];
        this.selectedIndex = -1;
        this.showNames = false;

        /** Whether the list says of which level each case is: cases of several levels can have the same key. */
        this.showLevels = false;

        /**
         * Where the case that was chosen last is in the data file, and in the list: it is chosen again when the operator
         * comes back from it.
         */
        this.lastPosition = null;
        this.lastIndex = 0;

        clear(panel).append(this.header, this.content);

        this.content.addEventListener('keydown', event => {
            // (with Ctrl they are commands: Ctrl+PageDown, "Next Case")
            if( this.cases.length === 0 || event.ctrlKey || event.altKey || event.metaKey )
                return;

            if( event.key === 'ArrowDown' || event.key === 'ArrowUp' ) {
                event.preventDefault();
                this.selectRelative(( event.key === 'ArrowDown' ) ? 1 : -1);
            }

            else if( event.key === 'Home' || event.key === 'End' ) {
                event.preventDefault();
                this.select(( event.key === 'Home' ) ? 0 : this.cases.length - 1);
            }

            // (by as many cases as are seen at once, less one)
            else if( event.key === 'PageDown' || event.key === 'PageUp' ) {
                const seen = Math.max(1, Math.floor(this.content.clientHeight / Math.max(1, this.content.firstElementChild.offsetHeight)) - 1);

                event.preventDefault();
                this.selectRelative(( event.key === 'PageDown' ) ? seen : -seen);
            }

            else if( event.key === 'Enter' && this.selectedCase ) {
                event.preventDefault();

                // (a key that is still held down has done something else before: it has started the application, or ended a case)
                if( !event.repeat )
                    this.callbacks.openCase(this.selectedCase);
            }
        });
    }

    /** The case that is selected in the listing, or null. */
    get selectedCase() {
        return this.cases[this.selectedIndex] || null;
    }

    /** Gives the keyboard to the list of the cases: the arrow keys choose one, Enter opens it. */
    focus() {
        this.content.focus({ preventScroll: true });
    }

    /** What the list says of a case. */
    nameOf({ label, key, levelLabel }) {
        return ( this.showLevels && levelLabel ) ? `${levelLabel}: ${label || key}` : label || key;
    }

    /**
     * Shows the cases of the data file.
     * @param {Array<object>} cases the engine's case summaries
     * @param {object} [options]
     * @param {boolean} [options.isHidden] whether the application does not show its cases (Lock=CaseListing)
     * @param {boolean} [options.canAdd] whether the operator can add a case now
     * @param {string} [options.chooses] which case is chosen: "last"; "place", the one that is where the chosen one was in
     *        the list; "same", the one that was chosen, or, when it is not there any more, the one in its place. When none
     *        was chosen yet, that is the first one. Without this option none is chosen then.
     */
    showCases(cases, { isHidden = false, canAdd = true, chooses } = {}) {
        const last = cases.length - 1;
        const same = cases.findIndex(caseSummary => caseSummary.position === this.lastPosition);

        this.cases = cases;

        // (as CSEntry on Windows does it: CCaseView::RestoreSelectPos)
        this.selectedIndex = ( chooses === 'last' ) ? last :
                             ( chooses === undefined && this.lastPosition === null ) ? -1 :
                             ( chooses === 'place' || same < 0 ) ? Math.min(this.lastIndex, last) :
                                                                   same;

        if( this.selectedIndex >= 0 ) {
            this.lastIndex = this.selectedIndex;
            this.lastPosition = cases[this.selectedIndex].position;
        }

        this.header.textContent = isHidden ? 'Cases' : ( cases.length === 1 ) ? '1 case' : `${cases.length} cases`;
        this.content.className = 'cs-cases';
        this._describe(cases.length > 0);

        clear(this.content);

        if( cases.length === 0 ) {
            const text = isHidden ? 'This application does not show its cases.' : 'The data file has no cases.';
            this.content.append(h('div', { class: 'cs-empty' }, canAdd ? `${text} Use Mode › Add Case to enter one.` : text));
            return;
        }

        cases.forEach((caseSummary, index) => {
            const name = this.nameOf(caseSummary);

            const row = h('div', {
                class: 'cs-case',
                role: 'option',
                id: `cs-case-${index}`,
                title: caseSummary.note ? `${name}\n${caseSummary.note}` : name,
                onclick: () => this.select(index),
                ondblclick: () => this.callbacks.openCase(caseSummary)
            },
                h('span', { class: 'state', title: caseSummary.isPartial ? 'Partially saved' : '' }, caseSummary.isPartial ? '◐' : ''),
                h('span', null, name));

            this.content.append(row);
        });

        this._showSelection();
    }

    select(index) {
        if( index < 0 || index >= this.cases.length )
            return;

        this.selectedIndex = index;
        this.lastIndex = index;
        this.lastPosition = this.cases[index].position;
        this._showSelection();
        this.callbacks.selectionChanged?.();
    }

    /** Another application is opened: no case of it was chosen yet. */
    forgetSelection() {
        this.lastPosition = null;
        this.lastIndex = 0;
    }

    selectRelative(delta) {
        const index = ( this.selectedIndex < 0 ) ? ( delta > 0 ? 0 : this.cases.length - 1 ) : this.selectedIndex + delta;
        this.select(Math.max(0, Math.min(this.cases.length - 1, index)));
    }

    /**
     * Selects the first case whose key or label contains a text, one of the level of the chosen case if there is any;
     * returns whether there is one.
     * @param {string} text
     * @param {object} [options] goesOn: the text was looked for before, and the next case that has it is wanted: the first one
     *        behind the chosen case, or at the top of the list again
     */
    find(text, { goesOn = false } = {}) {
        const needle = text.trim().toLowerCase();
        const start = goesOn ? this.selectedIndex + 1 : 0;
        const found = [...this.cases.keys()].filter(index => [this.cases[index].key, this.cases[index].label ?? ''].some(name => name.toLowerCase().includes(needle)));

        const level = this.selectedCase?.levelIndex;
        const ofLevel = found.filter(index => this.cases[index].levelIndex === level);
        const meant = ( ofLevel.length > 0 ) ? ofLevel : found;

        this.select(meant.find(index => index >= start) ?? meant[0] ?? -1);

        return meant.length > 0;
    }

    /** Selects the case whose whole identifier a text is, and returns it; null when there is none, or more than one (of several levels). */
    findByKey(text) {
        const found = [...this.cases.keys()].filter(index => this.cases[index].key.trim() === text.trim());

        if( found.length !== 1 )
            return null;

        this.select(found[0]);

        return this.selectedCase;
    }

    _showSelection() {
        [...this.content.children].forEach((row, index) => {
            row.classList.toggle('selected', index === this.selectedIndex);
            row.setAttribute('aria-selected', String(index === this.selectedIndex));

            if( index === this.selectedIndex ) {
                this.content.setAttribute('aria-activedescendant', row.id);
                row.scrollIntoView({ block: 'nearest' });
            }
        });
    }

    /** Says what the panel is to whoever does not see it: a list in which one case is chosen, or not. */
    _describe(isList) {
        ['role', 'aria-label', 'aria-activedescendant'].forEach(name => this.content.removeAttribute(name));

        if( isList ) {
            this.content.setAttribute('role', 'listbox');
            this.content.setAttribute('aria-label', 'Cases');
        }
    }

    /**
     * Shows the tree of the case that is being entered.
     * @param {object|null} tree the engine's getCaseTree
     */
    showTree(tree) {
        this.cases = [];
        this.selectedIndex = -1;
        this.header.textContent = 'Case';
        this.content.className = 'cs-tree';
        this._describe(false);

        clear(this.content);

        if( !tree )
            return;

        const build = node => {
            if( node.visible === false )
                return null;

            const isField = node.typeName === 'field';
            const value = String(node.value ?? '').trim();

            const line = h('div', { class: `node ${isField ? 'field' : 'group'} ${node.colorName || ''}` },
                h('span', { class: 'label' }, ( this.showNames ? node.name : node.label ) || node.name),
                value ? h('span', { class: 'value' }, value) : null);

            if( isField )
                line.addEventListener('click', () => this.callbacks.goToNode(node));

            const children = ( node.children || [] ).map(build).filter(Boolean);

            return h('li', null, line, children.length ? h('ul', null, children) : null);
        };

        const root = build(tree);

        if( root )
            this.content.append(h('ul', null, root));

        this.content.querySelector('.node.current')?.scrollIntoView({ block: 'nearest' });
    }
}
