// Pretend pages: what the browser's iframes are to the engine, without a browser.
//
// Each page runs the action-invoker.js that the engine serves (the real one, with the CSEntryWeb
// bridge in front), in a JavaScript context of its own, inside a pretend top window that carries
// the session's web view host. So a test can do what the script of a question text or of a dialog
// does: new CSProActionInvoker(...), CS.UI.getInputData(), CS.Logic.evalAsync(...), CS.UI.closeDialog(...).

import vm from 'node:vm';

export class PretendBrowser {
    constructor(session) {
        this.session = session;
        this.topWindow = { __csproWebViewHost: session.webViews.host };
        this.topWindow.parent = this.topWindow;
        this.actionInvokerScript = session.readTextFile('/Assets/html/action-invoker.js');
        this.dialogs = [];

        /** What went wrong in a pretend page; a test checks it with assertNoFailures. */
        this.failures = [];
    }

    /** Fails when the script of a pretend page failed since the last call. */
    assertNoFailures() {
        const [failure] = this.failures.splice(0);

        if( failure )
            throw failure;
    }

    /**
     * Opens a page.
     * @param {string} url
     * @param {object} [webViewOptions] what the user interface gives to session.attachWebView
     */
    openPage(url, webViewOptions = {}) {
        const context = vm.createContext({ console, setTimeout, clearTimeout });
        const window = vm.runInContext('var window = globalThis; var self = globalThis; globalThis', context);

        window.parent = this.topWindow;
        window.opener = null;
        window.location = { href: url };

        vm.runInContext(this.actionInvokerScript, context, { filename: 'action-invoker.js' });

        const page = {
            url,
            window,
            view: this.session.attachWebView(window, webViewOptions),
            run: code => vm.runInContext(code, context),
            close: () => page.view.detach()
        };

        return page;
    }

    /**
     * Answers the engine's request to show one of its HTML dialogs the way the dialog's page does:
     * it reads its input, and closes itself with a result.
     *
     * @param {object} payload the payload of the htmlDialog request
     * @param {function(object, object): object|Promise<object>} respond gets the dialog's input data
     *        and the payload, returns the result (undefined: the dialog is closed without one)
     * @returns {Promise<string|null>} what the user interface returns to the engine
     */
    showDialog(payload, respond) {
        return new Promise(resolve => {
            let page = null;

            const finish = resultText => {
                page?.close();
                resolve(resultText);
            };

            page = this.openPage(payload.url, { accessToken: payload.accessToken, onClose: finish });

            // the page's script runs when the page has loaded
            setTimeout(async () => {
                try {
                    page.window.__accessToken = payload.accessToken ?? null;
                    page.run('var CS = new CSProActionInvoker(__accessToken);');

                    // (the page's objects belong to its own JavaScript context; the test gets plain ones)
                    const input = JSON.parse(page.run('JSON.stringify(CS.UI.getInputData() ?? null)'));
                    this.dialogs.push({ name: payload.name, input });

                    page.window.__result = await respond(input, payload);
                    page.run('CS.UI.closeDialog(( __result === undefined ) ? undefined : { result: __result })');
                }

                catch( error ) {
                    this.failures.push(error);
                    finish(null);
                }
            }, 1);
        });
    }
}
