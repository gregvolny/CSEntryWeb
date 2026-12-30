/**
 * The styles of the entry view, the dialogs and the library. They follow the look that styles.js
 * (one folder up) gives the frame of the application: the menu, the toolbar, the panels.
 */
export function getAppStyles() {
    return `
        .mfc-app { position: relative; background: var(--mfc-window-bg); user-select: none; }

        /* (without a case the menus are the only way to add one, or to leave the application) */
        .mfc-app[data-fullscreen="noMenus"][data-phase="entry"] .mfc-menubar,
        .mfc-app[data-fullscreen="noMenus"][data-phase="entry"] .mfc-toolbar { display: none; }

        /* a menu opens with a click, as on Windows; the others then follow the mouse */
        .menu-item:hover .menu-dropdown { display: none; }
        .menu-item.open .menu-dropdown { display: block; overflow-y: auto; }
        .menu-item.open { background: var(--mfc-selection); color: var(--mfc-selection-text); }

        /* (the keyboard is at one place in the menus, and so is the mouse as soon as it moves) */
        .menu-label { outline: none; }
        .menu-item:has(> .menu-label:focus) { background: var(--mfc-selection); color: var(--mfc-selection-text); }
        .menu-dropdown-item { outline: none; }
        .menu-dropdown-item:focus { background: var(--mfc-selection); color: #ffffff; }
        .menu-dropdown-item:focus .menu-shortcut { color: inherit; }
        .menu-dropdown:focus-within .menu-dropdown-item:hover:not(:focus) { background: none; color: var(--mfc-text); }

        /* (the keys that a browser keeps for itself in a window with tabs) */
        .menu-shortcut.own-window { display: none; }
        @media (display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay) { .menu-shortcut.own-window { display: inline; } }

        .mfc-main { position: relative; min-height: 0; }
        .mfc-form-panel { min-width: 0; overflow: hidden; }
        .mfc-tree-panel { flex: none; overflow: hidden; }
        .mfc-tree-panel.inert { pointer-events: none; opacity: 0.6; }
        .mfc-splitter { flex: none; touch-action: none; }
        .mfc-statusbar { flex: none; white-space: nowrap; overflow: hidden; }
        .mfc-statusbar .status-section:empty { display: none; }
        .mfc-statusbar .status-info { flex: 1; overflow: hidden; text-overflow: ellipsis; border-right: none; }

        /* --- the browser does not store the files --- */
        .cs-storage-warning { flex: none; display: flex; align-items: center; gap: 12px; padding: 7px 10px; background: #a40000; color: #ffffff; font: bold 13px 'Segoe UI', Tahoma, sans-serif; user-select: text; z-index: 30; }
        .cs-storage-warning[hidden] { display: none; }
        .cs-storage-warning .text { flex: 1; }
        .cs-storage-warning button { flex: none; font: inherit; padding: 3px 12px; border: 1px solid #ffffff; border-radius: 3px; background: #ffffff; color: #a40000; cursor: pointer; }
        .mfc-app.working { cursor: progress; }

        .menu-dropdown-item.disabled, .toolbar-btn:disabled { opacity: 0.45; pointer-events: none; }
        .menu-dropdown-item.hidden, .menu-dropdown-sep.hidden { display: none; }
        .toolbar-btn { font: inherit; }
        .toolbar-text { font-size: 12px; padding: 0 2px; }
        .app-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        /* --- the user bar of an application --- */
        .cs-userbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 3px 10px; background: var(--mfc-btn-face); border-bottom: 1px solid var(--mfc-border); }
        .cs-userbar:empty { display: none; }
        .cs-userbar button { font: inherit; padding: 2px 10px; }
        .cs-userbar input { font: inherit; padding: 1px 4px; box-sizing: content-box; max-width: calc(100% - 12px); }
        .cs-userbar span { white-space: pre-wrap; }

        /* --- the question text --- */
        .cs-capi { flex: none; background: #efefef; border-bottom: 1px solid var(--mfc-border); display: none; }
        .cs-capi.visible { display: flex; }
        .cs-capi iframe { flex: 1; min-width: 0; height: 100%; border: 0; display: block; background: #efefef; }
        .cs-background-page { position: fixed; left: 0; bottom: 0; width: 1px; height: 1px; border: 0; opacity: 0; pointer-events: none; }
        .cs-capi .help { flex: none; align-self: flex-start; margin: 4px 6px; padding: 2px 8px; font: 12px 'Segoe UI', Tahoma, sans-serif; }

        /* --- the form --- */
        .cs-form-scroller { flex: 1; overflow: auto; position: relative; background: var(--mfc-form-bg); }
        .cs-form { position: relative; }
        .cs-form.centered { margin: 0 auto; }
        .cs-form.idle { opacity: 0.6; pointer-events: none; }
        .cs-text { position: absolute; white-space: pre; }
        .cs-box { position: absolute; pointer-events: none; border: 1px solid #808080; }
        .cs-box.etched { border: 1px solid #808080; box-shadow: 1px 1px 0 #ffffff, inset 1px 1px 0 #ffffff; }
        .cs-box.raised { border: 1px solid; border-color: #ffffff #808080 #808080 #ffffff; }
        .cs-box.thick { border: 2px solid #000000; }
        .cs-box.thin { border: 1px solid #000000; }

        .cs-field {
            position: absolute; box-sizing: border-box; margin: 0; height: 22px;
            border: 1px solid #7a7a7a; border-radius: 0; outline: none;
            background-color: #ffffff; color: #000000; cursor: default;
            font: 13px Arial, 'Segoe UI', sans-serif; padding: 0 3px; user-select: text;
        }
        textarea.cs-field { resize: none; padding: 2px 3px; }
        .cs-field.ticks {
            font: 15px 'Courier New', Courier, monospace;
            letter-spacing: calc(var(--cell) - 1ch);
            width: calc(var(--len) * var(--cell) + 4px);
            padding: 0 0 0 calc(( var(--cell) - 1ch ) / 2 + 1px);
            background-image: linear-gradient(to right, transparent calc(100% - 1px), #8a8a8a 0);
            background-size: var(--cell) 5px; background-repeat: repeat-x; background-position: 1px 100%;
        }
        .cs-field.current { cursor: text; border-color: #000080; box-shadow: 0 0 0 1px #000080; z-index: 2; }
        .cs-field.secret, .cs-field.secret::selection { color: transparent; caret-color: #000000; forced-color-adjust: none; }
        .cs-field.refused { animation: cs-refused 0.25s; }
        @keyframes cs-refused { 50% { box-shadow: 0 0 0 2px #c00000; } }

        /* --- rosters --- */
        .cs-roster { position: absolute; overflow: auto; background: #ffffff; border: 1px solid #7a7a7a; }
        .cs-roster table { border-collapse: separate; border-spacing: 0; font: 12px Arial, 'Segoe UI', sans-serif; }
        .cs-roster th, .cs-roster td { border-right: 1px solid #b4b4b4; border-bottom: 1px solid #b4b4b4; padding: 2px 4px; white-space: nowrap; }
        .cs-roster th { background: #e6e6e6; font-weight: bold; text-align: center; position: sticky; top: 0; z-index: 3; white-space: normal; }
        .cs-roster th.stub, .cs-roster td.stub { background: #e6e6e6; text-align: center; position: sticky; inset-inline-start: 0; z-index: 4; min-width: 26px; font-weight: normal; }
        .cs-roster th.stub { z-index: 5; }
        .cs-roster tr.current td.stub, .cs-roster th.current { background: #c9d8f0; font-weight: bold; }
        .cs-roster td .cs-field { position: static; display: inline-block; vertical-align: middle; margin: 0 2px; }

        /* --- the responses of the current field --- */
        .cs-responses {
            position: fixed; z-index: 50; min-width: 180px; max-width: 460px; max-height: 320px; overflow: auto;
            display: flex; flex-direction: column;
            background: #ffffff; border: 1px solid #404040; box-shadow: 3px 3px 8px rgba(0, 0, 0, 0.35);
            font: 13px 'Segoe UI', Tahoma, sans-serif; user-select: none;
        }
        .cs-responses.away { opacity: 0; pointer-events: none; }
        .cs-responses > * { flex: none; }
        .cs-responses .row[hidden] { display: none; }
        .cs-responses .row.at { outline: 1px dotted #000000; outline-offset: -2px; }
        .cs-responses .row { display: flex; align-items: center; gap: 8px; padding: 3px 10px 3px 6px; cursor: pointer; }
        .cs-responses .row:hover { background: #e5f1fb; }
        .cs-responses .row.selected { background: var(--mfc-selection); color: var(--mfc-selection-text) !important; }
        .cs-responses .mark { flex: none; width: 13px; height: 13px; border: 1px solid #606060; background: #ffffff; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; line-height: 1; color: #000000; }
        .cs-responses .mark.radio { border-radius: 50%; }
        .cs-responses .code { flex: none; min-width: 22px; font-family: 'Courier New', monospace; color: #404040; }
        .cs-responses .row.selected .code { color: inherit; }
        .cs-responses img { max-height: 40px; max-width: 60px; }
        .cs-responses .tools { display: flex; gap: 6px; align-items: center; margin-top: auto; padding: 6px; border-top: 1px solid #d0d0d0; background: #f4f4f4; position: sticky; bottom: 0; }
        .cs-responses .tools[hidden] { display: none; }
        .cs-responses .tools input[type="search"] { flex: 1; min-width: 90px; font: inherit; padding: 2px 5px; }
        .cs-responses .none { padding: 6px 10px; color: #606060; }
        .cs-responses .tools input[type="range"] { flex: 1; }
        .cs-responses button { font: inherit; padding: 2px 12px; }

        /* --- the case listing and the case tree --- */
        .cs-cases { flex: 1; overflow: auto; }
        .cs-keyboard-place { position: fixed; width: 0; height: 0; outline: none; }
        .cs-case { display: flex; gap: 6px; padding: 3px 8px; cursor: default; white-space: nowrap; }
        .cs-case:hover { background: #e5f1fb; }
        .cs-case.selected { background: var(--mfc-selection); color: var(--mfc-selection-text); }
        .cs-case .state { flex: none; width: 14px; text-align: center; }
        .cs-empty { padding: 12px 10px; color: #606060; white-space: normal; }
        .cs-tree { flex: 1; overflow: auto; padding: 4px 0; font-size: 12px; }
        .cs-tree ul { list-style: none; margin: 0; padding-left: 14px; }
        .cs-tree > ul { padding-left: 4px; }
        .cs-tree .node { display: flex; gap: 6px; padding: 1px 4px; white-space: nowrap; cursor: default; }
        .cs-tree .node.field { cursor: pointer; }
        .cs-tree .node.field:not(.current):hover { background: #e5f1fb; }
        .cs-tree .node.current { background: var(--mfc-selection); color: var(--mfc-selection-text); }
        .cs-tree .node .label { font-weight: 600; }
        .cs-tree .node.field .label { font-weight: normal; }
        .cs-tree .node.never .label, .cs-tree .node.skipped .label { color: #808080; }
        .cs-tree .node.current .label { color: inherit; }
        .cs-tree .node .value { color: #004080; }
        .cs-tree .node.current .value { color: inherit; }

        /* --- dialogs --- */
        .cs-overlay { position: absolute; inset: 0; z-index: 100; display: flex; align-items: safe center; justify-content: safe center; overflow: auto; background: rgba(0, 0, 0, 0.32); outline: none; }
        .cs-dialog { background: #f0f0f0; border: 1px solid #404040; box-shadow: 4px 6px 18px rgba(0, 0, 0, 0.45); min-width: 300px; max-width: min(92%, 760px); max-height: 90%; display: flex; flex-direction: column; font: 13px 'Segoe UI', Tahoma, sans-serif; user-select: text; outline: none; }
        .cs-dialog .title { flex: none; padding: 6px 10px; background: var(--mfc-selection); color: #ffffff; font-weight: 600; display: flex; justify-content: space-between; gap: 12px; }
        .cs-dialog .title button { border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; padding: 0 4px; }
        .cs-dialog .body { padding: 14px 14px 8px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
        .cs-dialog .body label { display: block; margin: 8px 0 3px; white-space: normal; }
        .cs-dialog .body input[type="text"], .cs-dialog .body input[type="password"], .cs-dialog .body textarea { width: 100%; min-width: 280px; font: inherit; padding: 3px 5px; }
        .cs-dialog .body textarea { min-height: 110px; }
        .cs-dialog .body .warning { min-height: 1.4em; margin-top: 4px; color: #a40000; }
        .cs-dialog .list { border: 1px solid #a0a0a0; background: #ffffff; max-height: 340px; overflow: auto; white-space: normal; margin-top: 6px; }
        .cs-dialog .list table { border-collapse: collapse; width: 100%; }
        .cs-dialog .list th { position: sticky; top: 0; background: #e6e6e6; text-align: left; padding: 3px 8px; border-bottom: 1px solid #a0a0a0; }
        .cs-dialog .list td { padding: 3px 8px; cursor: default; }
        .cs-dialog .list tr.item:hover { background: #e5f1fb; }
        .cs-dialog .list tr.item.selected { background: var(--mfc-selection); color: #ffffff !important; }
        .cs-dialog .list tr.item.current { outline: 1px dotted #000000; outline-offset: -1px; }
        .cs-dialog .list:focus { outline: 1px solid #0b5cad; }
        .cs-dialog .buttons { flex: none; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 10px 14px 12px; }
        .cs-dialog .buttons button { font: inherit; min-width: 78px; padding: 4px 12px; }
        .cs-dialog .buttons button.default { outline: 1px solid #000000; }
        .cs-dialog.frame { position: relative; background: #ffffff; min-width: 0; max-width: none; max-height: none; }
        .cs-dialog.frame > .close { position: absolute; top: -13px; right: -13px; width: 26px; height: 26px; padding: 0; border: 1px solid #404040; border-radius: 50%; background: #ffffff; color: #303030; font: 13px/1 'Segoe UI', Tahoma, sans-serif; cursor: pointer; box-shadow: 1px 2px 5px rgba(0, 0, 0, 0.4); }
        .cs-dialog.frame > .close:hover { background: #fdeaea; }
        .cs-dialog.frame iframe { border: 0; display: block; background: #ffffff; }
        .cs-dialog.frame.waiting { visibility: hidden; }

        .cs-progress { min-width: 320px; outline: none; }
        .cs-progress progress { width: 100%; margin-top: 10px; }
        .cs-progress .remaining, .cs-progress .note { margin-top: 6px; color: #404040; white-space: normal; }
        .cs-progress .note:empty { display: none; }
        .cs-recording { outline: none; }
        .cs-recording audio { display: block; width: 100%; margin-top: 10px; }

        /* --- the library --- */
        .cs-library { position: absolute; inset: 0; z-index: 20; overflow: auto; background: #f4f5f7; user-select: text; font: 14px 'Segoe UI', Tahoma, sans-serif; }
        .cs-library .inner { max-width: 880px; margin: 0 auto; padding: 26px 22px 40px; }
        .cs-library .part { display: contents; }
        .cs-library h1 { font-size: 24px; margin: 0 0 4px; font-weight: 600; }
        .cs-library .lead { margin: 0 0 22px; color: #505050; }
        .cs-library h2 { font-size: 15px; margin: 26px 0 8px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: #404040; }
        .cs-library .card { display: flex; align-items: center; gap: 12px; padding: 10px 14px; background: #ffffff; border: 1px solid #d5d8dd; border-radius: 6px; margin-bottom: 8px; }
        .cs-library .card .what { flex: 1; min-width: 0; }
        .cs-library .card .name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
        .cs-library .card .detail { font-size: 12px; color: #606060; overflow: hidden; text-overflow: ellipsis; }
        .cs-library button { font: inherit; padding: 5px 14px; border: 1px solid #9aa0a8; border-radius: 4px; background: #ffffff; cursor: pointer; }
        .cs-library button:hover { background: #eef3fa; }
        .cs-library button.primary { background: #0b5cad; border-color: #0b5cad; color: #ffffff; }
        .cs-library button.primary:hover { background: #094a8c; }
        .cs-library button:disabled { opacity: 0.5; cursor: default; }
        .cs-library .note { color: #606060; font-size: 13px; margin: 6px 0; white-space: pre-line; }
        .cs-library .problem { color: #a40000; background: #fdeaea; border: 1px solid #e6b0b0; border-radius: 6px; padding: 10px 14px; margin: 10px 0; white-space: pre-wrap; }
        .cs-library .busy { display: flex; align-items: center; gap: 12px; padding: 8px 14px; margin: 10px 0; background: #ffffff; border: 1px solid #d5d8dd; border-radius: 6px; }
        .cs-library .busy span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
        .cs-library .actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .cs-library footer { margin-top: 30px; font-size: 12px; color: #707070; }

        /* --- high contrast: the browser takes the backgrounds away, and with them what is chosen --- */
        @media (forced-colors: active) {
            .cs-case.selected, .cs-tree .node.current, .cs-responses .row.selected, .cs-dialog .list tr.item.selected, .menu-item.open > .menu-label, .menu-label:focus, .menu-dropdown-item:hover, .menu-dropdown-item:focus {
                forced-color-adjust: none; background: Highlight; color: HighlightText !important;
            }
        }
    `;
}
