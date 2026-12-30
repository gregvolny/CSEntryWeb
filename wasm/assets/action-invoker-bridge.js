// CSEntryWeb bridge for CSProActionInvoker (the rest of this file is CSPro's own action-invoker.js).
//
// A page of the engine (a dialog, question text, a report) is shown in an iframe. Its calls to
// CSProActionInvoker have to reach the engine, which runs in the page that created the iframe.
// CSProActionInvoker sends its messages to an object named AndroidActionInvoker when there is one,
// so this bridge supplies that object. It passes the messages to the "web view host": an object
// named __csproWebViewHost in one of the windows that contain this one.
//
//     host.run(window, message)        returns the response (JSON text) at once
//     host.runAsync(window, message)   returns a promise for the response (JSON text)
(function() {
    'use strict';

    if( typeof window === 'undefined' || typeof window.AndroidActionInvoker !== 'undefined' )
        return;

    function hostOf(candidate) {
        try {
            return ( candidate && candidate.__csproWebViewHost ) || null;
        }
        catch( error ) {
            // a window of another site cannot be looked into
            return null;
        }
    }

    function findHost() {
        var candidate = window;

        for( var depth = 0; depth < 32 && candidate; ++depth ) {
            var host = hostOf(candidate) || hostOf(candidate.opener);

            if( host )
                return host;

            if( candidate === candidate.parent )
                break;

            candidate = candidate.parent;
        }

        return null;
    }

    function exceptionResponse(message) {
        return JSON.stringify({ type: 'exception', value: String(message) });
    }

    var NoHostMessage = 'This page is not connected to CSEntry, so it cannot use the Action Invoker.';

    // the engine gives no response when the page was closed by the call
    function responseText(response) {
        return ( typeof response === 'string' ) ? response : '{"type":"undefined"}';
    }

    // CS.MessageBus.waitAsync
    //
    // While the engine carries out an action for a page it takes no command, so a wait that the
    // engine carried out would keep the operator from leaving the field until the wait has ended.
    // The page does the waiting instead: it asks the engine for a message that is there (a wait of
    // no time) and asks again a moment later, until a message has come or the time is up. Between
    // two questions the engine is free, and the waiting ends with the page.
    var MessageBusWaitAction = 37099;       // MessageBus.wait in the engine's table of actions
    var MessageBusStepMs = 25;

    // the engine's rules: five seconds when no timeout is given, a minute at most, and a minute for
    // a negative one
    function messageBusTimeoutOf(timeout) {
        var milliseconds = ( typeof timeout === 'number' ) ? timeout : 5000;

        return ( milliseconds >= 0 ) ? Math.min(milliseconds, 60000) : 60000;
    }

    function waitOnMessageBus(host, call) {
        var waitArguments = null;

        try {
            waitArguments = JSON.parse(call.arguments);
        }
        catch( error ) {
            // (no arguments, or not JSON)
        }

        // the engine says what is wrong with arguments that it cannot use
        if( !waitArguments || typeof waitArguments !== 'object' || Array.isArray(waitArguments) ||
            ( waitArguments.timeout !== undefined && typeof waitArguments.timeout !== 'number' ) )
            return Promise.resolve(host.runAsync(window, JSON.stringify(call)));

        var deadline = Date.now() + messageBusTimeoutOf(waitArguments.timeout);

        waitArguments.timeout = 0;
        call.arguments = JSON.stringify(waitArguments);

        var message = JSON.stringify(call);

        return new Promise(function(resolve, reject) {
            function ask() {
                Promise.resolve().then(function() { return host.runAsync(window, message); }).then(function(response) {
                    var text = responseText(response);
                    var nothing = false;

                    try {
                        nothing = ( JSON.parse(text).type === 'undefined' );
                    }
                    catch( error ) {
                        // (not what the engine answers with: the caller gets it as it is)
                    }

                    if( !nothing || Date.now() >= deadline )
                        resolve(text);

                    else
                        setTimeout(ask, Math.max(1, Math.min(MessageBusStepMs, deadline - Date.now())));
                }, reject);
            }

            ask();
        });
    }

    window.AndroidActionInvoker = {
        // a synchronous call: returns the response
        run: function(message) {
            var host = findHost();

            if( !host )
                return exceptionResponse(NoHostMessage);

            try {
                return responseText(host.run(window, message));
            }
            catch( error ) {
                return exceptionResponse(( error && error.message ) || error);
            }
        },

        // an asynchronous call: the response is given to CSProActionInvoker when it is ready
        runAsync: function(message) {
            var call = JSON.parse(message);
            var requestId = call.requestId;

            function deliver(response) {
                // the page may have been replaced or closed in the meantime
                if( typeof CSProActionInvoker !== 'undefined' && CSProActionInvoker.$Impl.callbacks[requestId] )
                    CSProActionInvoker.$Impl.processAsyncResponse(requestId, responseText(response));
            }

            var host = findHost();

            if( !host ) {
                Promise.resolve().then(function() { deliver(exceptionResponse(NoHostMessage)); });
                return;
            }

            var promise;

            try {
                promise = ( call.action === MessageBusWaitAction ) ? waitOnMessageBus(host, call) :
                                                                    Promise.resolve(host.runAsync(window, message));
            }
            catch( error ) {
                promise = Promise.reject(error);
            }

            promise.then(deliver, function(error) {
                deliver(exceptionResponse(( error && error.message ) || error));
            });
        }
    };
})();
