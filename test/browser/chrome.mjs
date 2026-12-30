// Drives a headless Chrome (or Edge) over the DevTools protocol. No dependencies: Node's own
// WebSocket and fetch.
//
//     const page = await launchChrome({ profileDirectory });
//     await page.goto('http://localhost:3003/');
//     await page.waitFor(`document.querySelector('h1')`);
//     await page.type('abc');
//     await page.quit();
//
// What is typed and clicked goes through the browser's input handling, as a keyboard and a mouse
// do, so focus, default actions and the events of the page are the real ones.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export { sleep };

/** The browser's program: the CHROME environment variable, or where Chrome and Edge usually are. */
export function findChrome() {
    const environment = process.env;

    const candidates = [
        environment.CHROME,

        // Windows
        environment.ProgramFiles && path.join(environment.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        environment['ProgramFiles(x86)'] && path.join(environment['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
        environment.LOCALAPPDATA && path.join(environment.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        environment['ProgramFiles(x86)'] && path.join(environment['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        environment.ProgramFiles && path.join(environment.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),

        // macOS
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',

        // Linux: on the PATH
        ...( environment.PATH || '' ).split(path.delimiter).flatMap(directory =>
            ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(name => directory && path.join(directory, name)))
    ];

    return candidates.find(candidate => candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ?? null;
}

const KEYS = {
    Enter: [13, '\r'], Tab: [9, ''], Escape: [27, ''], Backspace: [8, ''], Delete: [46, ''], Home: [36, ''], End: [35, ''],
    ArrowUp: [38, ''], ArrowDown: [40, ''], ArrowLeft: [37, ''], ArrowRight: [39, ''],
    PageUp: [33, ''], PageDown: [34, ''], Insert: [45, ''], Alt: [18, ''], ' ': [32, ' '],
    F1: [112, ''], F2: [113, ''], F3: [114, ''], F4: [115, ''], F5: [116, ''], F6: [117, ''],
    F7: [118, ''], F8: [119, ''], F9: [120, ''], F10: [121, ''], F11: [122, ''], F12: [123, ''],

    // the number pad: the last one is what the key writes, and what a page gets as its "key"
    NumpadEnter: [13, '\r', 'Enter'], NumpadAdd: [107, '+', '+'], NumpadSubtract: [109, '-', '-'], NumpadDivide: [111, '/', '/'], NumpadDecimal: [110, '.', '.']
};

// The keys of the signs that people type in numbers and dates. (The code of a character is that of its key only
// for letters, digits and the blank: a point would be the Delete key, a minus sign the Insert key.)
const SIGNS = { '.': [190, 'Period'], ',': [188, 'Comma'], '-': [189, 'Minus'], '+': [187, 'Equal'], '/': [191, 'Slash'] };

/** The key of a character: its number on Windows, and its place; for others than those of SIGNS none of a key. */
function keyOf(character) {
    if( SIGNS[character] )
        return SIGNS[character];

    if( /^[a-z]$/i.test(character) )
        return [character.toUpperCase().charCodeAt(0), `Key${character.toUpperCase()}`];

    if( /^[0-9]$/.test(character) )
        return [character.charCodeAt(0), `Digit${character}`];

    return ( character === ' ' ) ? [32, 'Space'] : [0, ''];
}

/** The modifiers of page.press. */
export const ALT = 1, CTRL = 2, SHIFT = 8;

/**
 * Starts the browser with a profile of its own and connects to its first page.
 *
 * @param {object} options
 * @param {string} options.profileDirectory where the browser keeps its files (created when missing)
 * @param {string} [options.chrome] the browser's program; findChrome() by default
 * @param {number} [options.width]
 * @param {number} [options.height]
 * @param {string[]} [options.flags] more command line flags
 */
export async function launchChrome({ profileDirectory, chrome = findChrome(), width = 1366, height = 900, flags = [] }) {
    if( !chrome )
        throw new Error('Chrome was not found. Set the CHROME environment variable to the program of Chrome or Edge.');

    fs.mkdirSync(profileDirectory, { recursive: true });

    // the browser chooses a free port and writes it into this file
    const portFile = path.join(profileDirectory, 'DevToolsActivePort');

    fs.rmSync(portFile, { force: true });

    const browser = spawn(chrome, [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDirectory}`,
        '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-gpu',

        // (nothing of what a browser fetches and updates for itself: a test does not need it, and it
        // writes into the profile for a while after the test has ended)
        '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
        '--disable-features=OptimizationGuideModelDownloading,OptimizationHintsFetching,OptimizationTargetPrediction,OptimizationHints,Translate,MediaRouter',

        // (and nothing of what a browser still sends to its maker with those flags: a time check, the
        // sign-in state, a question about the kind of each field of a form it shows, usage statistics.
        // Only this computer's own names resolve, so no such request can leave. A test that needs
        // another host passes its own --host-resolver-rules in flags, which come later and win.)
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
        '--no-pings', '--disable-domain-reliability', '--metrics-recording-only',

        `--window-size=${width},${height}`, ...flags, 'about:blank'
    ], { stdio: 'ignore' });

    let exited = false;

    browser.once('exit', () => exited = true);

    try {
        let port = null;

        for( let attempt = 0; attempt < 300 && port === null && !exited; ++attempt ) {
            if( fs.existsSync(portFile) )
                port = parseInt(fs.readFileSync(portFile, 'utf8').split('\n')[0], 10) || null;

            if( port === null )
                await sleep(100);
        }

        if( port === null )
            throw new Error(`The browser did not start (${chrome}).`);

        let target = null;

        for( let attempt = 0; attempt < 100 && !target; ++attempt ) {
            const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()).catch(() => []);

            target = targets.find(candidate => candidate.type === 'page');

            if( !target )
                await sleep(100);
        }

        if( !target )
            throw new Error('The browser has no page to connect to.');

        const page = await connect(target.webSocketDebuggerUrl);
        const tabs = new Set();

        /**
         * Opens another page of the same browser, with the same profile, and connects to it: a window
         * of its own, so that both pages are visible and neither is slowed down. What it returns works as
         * page does, and has close() to close it.
         */
        page.openTab = async () => {
            const { targetId } = await page.send('Target.createTarget', { url: 'about:blank', newWindow: true });
            const tab = await connect(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);

            tabs.add(tab);

            tab.close = async () => {
                tabs.delete(tab);

                // (the answer does not come when the page goes first)
                await Promise.race([tab.send('Page.close').catch(() => { }), sleep(2000)]);
                tab.socket.close();
            };

            return tab;
        };

        /** Closes the browser. */
        page.quit = async () => {
            // (through another page when this one has been closed; the answer does not come when the
            // browser closes the connection first)
            const [open] = [page, ...tabs].filter(candidate => candidate.socket.readyState === WebSocket.OPEN);

            if( open )
                await Promise.race([open.send('Browser.close').catch(() => { }), sleep(2000)]);

            for( let attempt = 0; attempt < 30 && !exited; ++attempt )
                await sleep(100);

            if( !exited )
                browser.kill();

            for( const candidate of [page, ...tabs] )
                candidate.socket.close();
        };

        /**
         * Waits until nothing is left of a browser that was closed. (quit gives it five seconds and then ends it, which
         * takes a busy computer still longer. Until then its files are in use, and another browser with the same
         * profile gives up at once.)
         */
        page.whenGone = async (timeout = 120000) => {
            for( const start = Date.now(); !exited; await sleep(100) ) {
                if( Date.now() - start > timeout )
                    throw new Error('The browser was closed, and is still there.');
            }
        };

        return page;
    }

    catch( error ) {
        browser.kill();
        throw error;
    }
}

async function connect(url) {
    const socket = new WebSocket(url);

    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('The connection to the browser failed.')), { once: true });
    });

    let nextId = 0;
    const pending = new Map();
    const requestUrls = new Map();

    const page = {
        socket,

        /** What the page wrote with console.error and console.warn, and the browser's own complaints. */
        problems: [],

        /** The exceptions that nothing in the page caught, in any of its frames. */
        errors: [],

        /** The requests that failed or were answered with an error status. */
        failedRequests: []
    };

    socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);

        if( message.id !== undefined ) {
            const { resolve, reject } = pending.get(message.id);

            pending.delete(message.id);
            message.error ? reject(new Error(`${message.error.message} ${message.error.data || ''}`.trim())) : resolve(message.result);
        }

        else if( message.method === 'Runtime.consoleAPICalled' ) {
            if( message.params.type === 'error' || message.params.type === 'warning' ) {
                const text = message.params.args.map(argument => argument.value ?? argument.description ?? argument.type).join(' ');
                page.problems.push(`[${message.params.type}] ${text}`);
            }
        }

        else if( message.method === 'Runtime.exceptionThrown' ) {
            const details = message.params.exceptionDetails;
            page.errors.push(`${details.text} ${details.exception?.description || ''} (${details.url || ''}:${details.lineNumber})`);
        }

        else if( message.method === 'Log.entryAdded' ) {
            const { entry } = message.params;

            if( entry.level === 'error' )
                page.problems.push(`[browser] ${entry.text} ${entry.url || ''}`);
        }

        else if( message.method === 'Network.requestWillBeSent' ) {
            requestUrls.set(message.params.requestId, message.params.request.url);
        }

        else if( message.method === 'Network.responseReceived' ) {
            if( message.params.response.status >= 400 )
                page.failedRequests.push(`${message.params.response.status} ${message.params.response.url}`);
        }

        else if( message.method === 'Network.loadingFailed' ) {
            // (a navigation that the next one replaced was canceled, which is no failure)
            if( !message.params.canceled )
                page.failedRequests.push(`${message.params.errorText} ${requestUrls.get(message.params.requestId) || ''}`);
        }
    });

    /** Sends a command of the DevTools protocol. */
    page.send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++nextId;

        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
    });

    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Log.enable');
    await page.send('Network.enable');

    /** Evaluates an expression in the page. A promise is awaited; the value comes back as JSON. */
    page.evaluate = async expression => {
        const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });

        if( result.exceptionDetails )
            throw new Error(`In the page: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);

        return result.result.value;
    };

    page.goto = url => page.send('Page.navigate', { url });

    page.reload = ({ ignoreCache = false } = {}) => page.send('Page.reload', { ignoreCache });

    /** Waits until an expression is true in the page, and returns its value. */
    page.waitFor = async (expression, { timeout = 30000, what = expression } = {}) => {
        const start = Date.now();

        for(;;) {
            // (while the page loads, there is nothing to evaluate in)
            const value = await page.evaluate(expression).catch(() => false);

            if( value )
                return value;

            if( Date.now() - start > timeout )
                throw new Error(`Timed out waiting for ${what}`);

            await sleep(80);
        }
    };

    page.screenshot = async filePath => {
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });

        fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
    };

    /** Presses a key by its name (Enter, Tab, Escape, F10, NumpadAdd ...) or its character ("r"), with ALT, CTRL or SHIFT. */
    page.press = async (name, modifiers = 0) => {
        const isCharacter = !KEYS[name] && [...name].length === 1;

        if( !KEYS[name] && !isCharacter )
            throw new Error(`press: unknown key ${name}`);

        // (with Ctrl or Alt a letter writes nothing)
        const [number, text, key = name] = KEYS[name] ?? [keyOf(name)[0], ( modifiers & ( ALT | CTRL ) ) ? '' : name];
        const base = {
            key, code: isCharacter ? keyOf(name)[1] : ( name === ' ' ) ? 'Space' : name, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number,
            isKeypad: name.startsWith('Numpad')
        };

        // (a key like Alt is one of the modifiers itself while it is held down)
        await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, modifiers: modifiers | ( ( name === 'Alt' ) ? ALT : 0 ), ...( text ? { text } : {} ) });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers });
    };

    /** Types text, one key at a time. */
    page.type = async text => {
        for( const character of text ) {
            const [number, code] = keyOf(character);
            const base = { key: character, code, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number };

            await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: character });
            await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        }
    };

    /**
     * Types text with an input method, as for Chinese or on the keyboard of a phone: the text is there, underlined,
     * while it is put together, and changes until it is what the operator wants.
     * @param {string[]} steps what is there after each key; the last one is the text
     * @param {object} [options] commit: false leaves the text underlined
     */
    page.compose = async (steps, { commit = true } = {}) => {
        for( const text of steps )
            await page.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });

        if( commit )
            await page.send('Input.insertText', { text: steps.at(-1) });
    };

    /** Clicks at a place of the window; count 2 is a double click. */
    page.click = async (x, y, { count = 1 } = {}) => {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });

        for( let click = 1; click <= count; ++click ) {
            await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: click });
            await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: click });
        }
    };

    /** Draws a line with the mouse, its button held down, through places of the window: [[x, y], …]. */
    page.drag = async points => {
        const [[startX, startY]] = points;
        const [endX, endY] = points.at(-1);

        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: startY });
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', buttons: 1, clickCount: 1 });

        for( const [x, y] of points.slice(1) )
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });

        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 });
    };

    /**
     * Chooses files in a file input, as its window for choosing files does.
     * @param {string} expression gives the input, evaluated in the page
     * @param {string[]} files the paths of the files
     */
    page.chooseFiles = async (expression, files) => {
        const { result } = await page.send('Runtime.evaluate', { expression });

        if( !result?.objectId )
            throw new Error(`There is no input to choose files in: ${expression}`);

        await page.send('DOM.setFileInputFiles', { files, objectId: result.objectId });
    };

    /**
     * The middle of an element, as soon as a person could click it: when the element is there, is
     * not disabled, and has stopped moving (a page that is still being laid out moves what is on it).
     * @param {string} expression gives the element, evaluated in the page
     * @param {object} [options] frame: an expression that gives the iframe that the element is in;
     *                           timeout: how long to wait for the element, in milliseconds
     * @returns {Promise<{ x: number, y: number }>}
     */
    page.locate = async (expression, { frame = null, timeout = 10000 } = {}) => {
        const locate = () => page.evaluate(`(() => {
            const element = ${expression};

            if( !element || element.disabled )
                return null;

            element.scrollIntoView({ block: 'nearest' });

            const box = element.getBoundingClientRect();
            const frameBox = ${frame ? `( ${frame} ).getBoundingClientRect()` : '{ left: 0, top: 0 }'};

            return ( box.width > 0 ) ? { x: frameBox.left + box.left + box.width / 2, y: frameBox.top + box.top + box.height / 2 } : null;
        })()`);

        const start = Date.now();
        let previous = null;

        for(;;) {
            let box = null;
            let problem = null;

            // (an expression that reaches into something that is not there yet throws)
            try {
                box = await locate();
            }

            catch( error ) {
                problem = error;
            }

            if( box && previous && Math.abs(box.x - previous.x) < 1 && Math.abs(box.y - previous.y) < 1 )
                return box;

            if( Date.now() - start > timeout )
                throw problem ?? new Error(`There is nothing to click: ${expression}`);

            previous = box;
            await sleep(box ? 40 : 100);
        }
    };

    /**
     * Clicks the middle of an element, as soon as a person could (see locate).
     * @param {string} expression gives the element, evaluated in the page
     * @param {object} [options] count: 2 is a double click; frame and timeout as for locate
     */
    page.clickElement = async (expression, { count = 1, frame = null, timeout = 10000 } = {}) => {
        const { x, y } = await page.locate(expression, { frame, timeout });

        await page.click(x, y, { count });
    };

    return page;
}
