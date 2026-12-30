/**
 * Web views: the iframes that show pages of the engine (question text, dialogs, reports).
 *
 * Such a page talks to the engine with CSProActionInvoker. The copy of action-invoker.js that the
 * engine serves starts with a small bridge (wasm/assets/action-invoker-bridge.js) that looks for an
 * object named __csproWebViewHost in the windows that contain the page, and gives it the page's
 * messages:
 *
 *     host.run(window, message)        a synchronous call: returns the response (JSON text)
 *     host.runAsync(window, message)   an asynchronous call: returns a promise for the response
 *
 * This class is that object. For each iframe it holds the engine's side of the web view (an
 * identifier that the engine uses to tell the page what concerns it: "close", display options,
 * messages posted to the page).
 */

/**
 * The actions that run logic of the application, or give a value to something in it: Logic.eval, Logic.invoke,
 * Logic.setSymbolValue and Logic.updateSymbolValue. (Their numbers are in cspro/zLogicO/ActionInvoker.h.)
 */
const ACTIONS_WITH_LOGIC = [50799, 41927, 4350, 17970];

export class WebViews {
    constructor(session) {
        this.session = session;
        this._byWindow = new Map();
        this._byId = new Map();

        /** The object that the pages look for; in a browser it is installed in the page's window. */
        this.host = {
            run: (frameWindow, message) => this._run(frameWindow, message),
            runAsync: (frameWindow, message) => this._runAsync(frameWindow, message)
        };

        if( typeof window === 'object' )
            window.__csproWebViewHost = this.host;
    }

    /**
     * Tells the engine about an iframe.
     *
     * @param {Window} frameWindow the window of the iframe (iframe.contentWindow)
     * @param {object} [options]
     * @param {string} [options.accessToken] the access token that came with the engine's request to
     *        show the page (the pages of the engine's own dialogs have one)
     * @param {string} [options.inputData] what CS.UI.getInputData gives to the page, as JSON text, when it
     *        came with the engine's request to show the page
     * @param {function(string|null): void} [options.onClose] called when the page closes itself
     *        (CS.UI.closeDialog), with the result as JSON text. Without it the page cannot be closed.
     * @param {function(): object|null} [options.getDisplayOptions] the size of the dialog, for the page
     * @param {function(object): boolean} [options.setDisplayOptions] the page asks for another size
     * @returns {{ id: number, detach: function(): void }}
     */
    attach(frameWindow, options = {}) {
        const existing = this._byWindow.get(frameWindow);

        if( existing )
            existing.detach();

        const view = {
            id: this.session.engine.createWebView(options.accessToken || null, options.inputData || null),
            window: frameWindow,
            options,
            queue: Promise.resolve(),
            detached: false,
            detach: () => this._detach(view)
        };

        this._byWindow.set(frameWindow, view);
        this._byId.set(view.id, view);

        return view;
    }

    _detach(view) {
        if( view.detached )
            return;

        view.detached = true;

        this._byWindow.delete(view.window);
        this._byId.delete(view.id);

        const { session } = this;

        // The page has gone, so nobody waits any more for what its actions do. The engine is told, also
        // while such an action is still running: it makes no more requests to the network for it, and
        // the one that it is waiting for ends here. (Otherwise the engine would stay busy until the server
        // has answered all of them.)
        //
        // When the page closed itself, the engine is saying so at this moment, in the middle of the
        // action. It can be called as soon as that is over, which is why this happens a moment later.
        queueMicrotask(() => {
            // (an engine that has been given up is not called any more)
            if( session.isGivenUp )
                return;

            try {
                session.query('destroyWebView', view.id);
                session.cancelRequests(view.id);
            }

            catch {
                // the engine is gone
            }
        });
    }

    /** The web view of a window, or of the nearest window that contains it. */
    _viewOf(frameWindow) {
        let candidate = frameWindow;

        for( let depth = 0; depth < 32 && candidate; ++depth ) {
            const view = this._byWindow.get(candidate);

            if( view )
                return view;

            let parent = null;

            try {
                parent = candidate.parent;
            }

            catch {
                // a window of another site
            }

            if( !parent || parent === candidate )
                break;

            candidate = parent;
        }

        throw new Error('This page was not opened by CSEntry, so it cannot use the Action Invoker.');
    }

    _run(frameWindow, message) {
        const view = this._viewOf(frameWindow);
        const session = this.session;

        // an engine that has failed takes no more actions (the page that shows it is being told)
        if( session.failure )
            throw session.failure;

        try {
            return session._guarded(() => session.engine.processWebMessage(view.id, message));
        }

        finally {
            session._afterWebMessage(runsLogic(message));
        }
    }

    _runAsync(frameWindow, message) {
        const view = this._viewOf(frameWindow);
        const session = this.session;

        // the engine processes one asynchronous message of a web view at a time
        const run = async () => {
            if( view.detached )
                return null;

            if( session.failure )
                throw session.failure;

            const response = await session._guarded(() => session.engine.processWebMessageAsync(view.id, message));

            // what the action wrote is in the browser's storage before the page gets its answer
            await session._saveChanges();

            return response;
        };

        const result = view.queue.then(run, run);
        view.queue = result.catch(() => { });

        return result.finally(() => session._afterWebMessage(runsLogic(message))).finally(otherTasks);
    }

    /**
     * What the engine tells a web view. Returns undefined when the notification is not about a web view.
     */
    notify(type, payload) {
        if( !type.startsWith('webView') )
            return undefined;

        const view = this._byId.get(payload?.webViewId);

        if( !view )
            return ( type === 'webViewClose' ) ? false : null;

        const options = view.options;

        switch( type ) {
            // the page closed itself: the result goes to whoever showed the page
            case 'webViewClose':
                if( typeof options.onClose !== 'function' )
                    return false;

                options.onClose(payload.resultText ?? null);
                return true;

            case 'webViewGetDisplayOptions':
                return ( typeof options.getDisplayOptions === 'function' ) ? ( options.getDisplayOptions() ?? null ) : null;

            case 'webViewSetDisplayOptions':
                return ( typeof options.setDisplayOptions === 'function' ) ? !!options.setDisplayOptions(payload.options || { }) : false;

            // CS.UI.postWebMessage
            case 'webViewPostMessage':
                try {
                    view.window.postMessage(payload.message, payload.targetOrigin || '*');
                }

                catch( error ) {
                    this.session._log('error', `A message could not be posted to a page: ${error?.message || error}`);
                }

                return true;

            case 'webViewLog':
                this.session._log('info', payload.message);
                return true;

            // camera, location, microphone: the browser asks the user itself
            case 'webViewSetOptions':
                return true;

            default:
                return null;
        }
    }

    dispose() {
        for( const view of [...this._byId.values()] )
            view.detach();

        if( typeof window === 'object' && window.__csproWebViewHost === this.host )
            delete window.__csproWebViewHost;
    }
}

function runsLogic(message) {
    try {
        return ACTIONS_WITH_LOGIC.includes(JSON.parse(message).action);
    }

    catch {
        // (the engine has said what is wrong with it)
        return false;
    }
}

/**
 * Lets the browser do what else there is to do: show something, take a key of the operator. A page can ask the engine again as
 * soon as it has its answer, and again, without an end: then the browser would never come to anything else.
 */
function otherTasks() {
    return new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();

        port1.onmessage = () => {
            port1.close();
            resolve();
        };

        port2.postMessage(null);
    });
}
