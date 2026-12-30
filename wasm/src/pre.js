// CSEntryWeb: JavaScript state used by the functions that the engine calls (src/HostBridge.cpp,
// src/WebHttpConnection.cpp). This file is placed inside the module factory, so every engine
// instance has its own copy.
//
// The engine waits for the page (a dialog, a network request) by suspending its WebAssembly stack
// with JavaScript Promise Integration. While a call into the engine is suspended, the page may call
// the engine again, for example from a dialog that is on screen. Every such call has its own
// WebAssembly stack, but they all share ONE stack in linear memory, which works like the C stack of
// an ordinary program: the call that started last must finish first. "Activations" keep that order:
// a call that was suspended goes on only when it is the newest again (see "turns" in
// src/HostBridge.cpp, where the engine is suspended).
var CSWeb = {
    // the calls into the engine that return a promise and have not finished, oldest first
    activations: [],
    nextActivationId: 1,

    // suspended calls that are waiting until they are the newest call again
    waiters: [],

    // Whether the page has given up this engine (Module.csproAbandon). It is then nobody's turn any
    // more: what is suspended stays suspended for good.
    abandoned: false,

    never: function() {
        return new Promise(function() { });
    },

    begin: function() {
        var id = CSWeb.nextActivationId++;
        CSWeb.activations.push(id);
        return id;
    },

    end: function(id) {
        var isNewest = ( id !== 0 && CSWeb.current() === id );
        var index = CSWeb.activations.lastIndexOf(id);

        if( index >= 0 )
            CSWeb.activations.splice(index, 1);

        // This must never happen. If it does, the call that ended has written over the part of the
        // stack that a suspended call is still using, and the engine cannot be relied on any more.
        if( !isNewest )
            CSWeb.reported(new CSWeb.EngineError('The calls into the engine did not end in the right order.', true));

        CSWeb.wake();

        if( CSWeb.activations.length === 0 ) {
            var idleWaiters = CSWeb.idleWaiters;
            CSWeb.idleWaiters = [];
            idleWaiters.forEach(function(resolve) { resolve(); });
        }
    },

    current: function() {
        return CSWeb.activations.length ? CSWeb.activations[CSWeb.activations.length - 1] : 0;
    },

    // Whether the call with this identifier may go on: it is the newest call, or there is no such
    // call (nothing would ever wake one that waited in vain).
    isTurn: function(id) {
        return ( !CSWeb.abandoned && ( id === 0 || CSWeb.current() === id || CSWeb.activations.indexOf(id) < 0 ) );
    },

    // Resolves when it is the turn of the call with this identifier. The engine looks again when it
    // really goes on (src/HostBridge.cpp): the browser resumes it a few promise turns after this has
    // resolved, and a page can start another call in between.
    whenCurrent: async function(id) {
        while( !CSWeb.isTurn(id) ) {
            if( CSWeb.abandoned )
                await CSWeb.never();

            await new Promise(function(resolve) {
                CSWeb.waiters.push({ id: id, resolve: resolve });
            });
        }
    },

    wake: function() {
        var current = CSWeb.current();

        for( var i = CSWeb.waiters.length - 1; i >= 0; --i ) {
            var waiter = CSWeb.waiters[i];

            if( waiter.id === current || CSWeb.activations.indexOf(waiter.id) < 0 ) {
                CSWeb.waiters.splice(i, 1);
                waiter.resolve();
            }
        }
    },

    // Lets the page do what is waiting (repaint, handle a click). A browser runs the timers of a page
    // that is not shown only once in a second or less, and a synchronization that reports each case
    // would take a second for each of them, so the wait is not a timer then.
    breathe: function() {
        return new Promise(function(resolve) {
            if( typeof document !== 'undefined' && document.hidden && typeof MessageChannel === 'function' ) {
                var channel = new MessageChannel();

                channel.port1.onmessage = function() {
                    channel.port1.close();
                    resolve();
                };

                channel.port2.postMessage(null);
            }

            else {
                setTimeout(resolve, 0);
            }
        });
    },

    // Resolves when no call into the engine is in progress.
    idleWaiters: [],

    whenIdle: function() {
        if( CSWeb.activations.length === 0 )
            return Promise.resolve();

        return new Promise(function(resolve) { CSWeb.idleWaiters.push(resolve); });
    },

    // The functions of the API do not let a C++ exception leave the engine, because the engine's
    // stack would not be unwound properly. When something fails they return an EngineError, and
    // installApi (called when the module starts) makes them throw it, or reject their promise.
    //
    // unexpected is true when the error is not one that the engine raised on purpose: an exception
    // of another kind cut off what the engine was doing, and the state of the engine can no longer
    // be relied on (see Run in src/Bindings.cpp).
    EngineError: class CSProEngineError extends Error {
        constructor(message, unexpected) {
            super(message);
            this.name = 'CSProEngineError';
            this.unexpected = !!unexpected;
        }
    },

    // An unexpected error concerns everything that uses the engine, not only the caller that gets
    // it, so the page is also told at once (Module.csproOnUnexpectedError, optional).
    reported: function(error) {
        if( error.unexpected && typeof Module['csproOnUnexpectedError'] === 'function' ) {
            try {
                Module['csproOnUnexpectedError'](error);
            }

            catch( problem ) {
                console.error(problem);
            }
        }

        return error;
    },

    wrapApiFunction: function(apiFunction) {
        return function() {
            var result = apiFunction.apply(this, arguments);

            if( result instanceof CSWeb.EngineError )
                throw CSWeb.reported(result);

            if( result && typeof result.then === 'function' ) {
                return result.then(function(value) {
                    if( value instanceof CSWeb.EngineError )
                        throw CSWeb.reported(value);

                    return value;
                });
            }

            return result;
        };
    },

    installApi: function() {
        var prototype = Module['CSProEngine'].prototype;

        Object.getOwnPropertyNames(prototype).forEach(function(name) {
            if( name !== 'constructor' && typeof prototype[name] === 'function' )
                prototype[name] = CSWeb.wrapApiFunction(prototype[name]);
        });

        ['getVirtualFile', 'getVirtualFileContent'].forEach(function(name) {
            Module[name] = CSWeb.wrapApiFunction(Module[name]);
        });

        Module['CSProEngineError'] = CSWeb.EngineError;
    },

    // The engine's file system takes "Data.csdb" and "DATA.CSDB" for the same file (it is built with
    // -sCASE_INSENSITIVE_FS: applications depend on it). Emscripten then finds a file under any
    // spelling, but its memory file system takes a name out of the list of a directory only under
    // the spelling that it is given. A file made as "Data.csdb" and deleted as "DATA.CSDB" would
    // stay in the list of its directory, though nothing can open it any more, and a file that is
    // replaced under another spelling would be listed twice. These three operations take such a
    // name out of the list.
    prepareFileSystem: function() {
        var probe = '/csweb-case-probe';

        FS.mkdir(probe);
        var ignoresCase = FS.analyzePath(probe.toUpperCase()).exists;
        FS.rmdir(probe);

        // (built to distinguish capitals: another spelling is another file)
        if( !ignoresCase )
            return;

        var operations = MEMFS.ops_table.dir.node;
        var unlink = operations.unlink;
        var rmdir = operations.rmdir;
        var rename = operations.rename;

        var isListed = function(directory, name) {
            return Object.prototype.hasOwnProperty.call(directory.contents, name);
        };

        var forget = function(directory, name, except) {
            var lowered = name.toLowerCase();

            Object.keys(directory.contents).forEach(function(key) {
                if( key !== except && key.toLowerCase() === lowered )
                    delete directory.contents[key];
            });
        };

        operations.unlink = function(parent, name) {
            var listed = isListed(parent, name);

            unlink(parent, name);

            if( !listed )
                forget(parent, name);
        };

        operations.rmdir = function(parent, name) {
            var listed = isListed(parent, name);

            rmdir(parent, name);

            if( !listed )
                forget(parent, name);
        };

        operations.rename = function(node, newDirectory, newName) {
            var replacesListedName = isListed(newDirectory, newName);

            rename(node, newDirectory, newName);

            if( !replacesListedName )
                forget(newDirectory, newName, newName);
        };
    },

    // the object, supplied by the page, that shows the user interface for the engine
    host: function() {
        return Module['csproHost'] || null;
    },

    errorText: function(error) {
        return String(( error && error.message ) || error);
    },

    // The network requests of the engine (src/WebHttpConnection.cpp). A request is made with the fetch
    // function of the host (Module.csproHost.fetch) or of the browser. Its record says how it ended
    // and holds the body of the response, in the pieces in which it arrived, until the engine has
    // taken them.
    //
    // Three things end a request that the server has not answered in full: a time limit, the page
    // (Module.csproCancelRequests: the page that asked has gone, or the operator gave up) and the
    // engine (the listener of a synchronization was cancelled). The engine, which is waiting in
    // csweb_http_wait, then goes on at once, whatever fetch does with the request that was aborted.
    http: {
        records: {},
        nextId: 1,

        // how a request ended (src/WebHttpConnection.cpp has the same numbers)
        IN_PROGRESS: 0,
        RECEIVED: 1,            // the whole response is here
        FAILED: 2,              // fetch failed, or the body broke off
        TIMED_OUT: 3,           // a time limit was reached
        CANCELLED: 4,           // the page or the engine ended it
        NOT_POSSIBLE: 5,        // there is no fetch function

        // Time limits in milliseconds (0: none); the page changes them with Module.csproNetworkLimits.
        // A whole transfer has no limit: a large file on a slow line is fine as long as it moves.
        limits: {
            // from the start of the request until the status and the headers of the response are here
            'response': 180000,

            // the longest time that the body of the response may stand still
            'stall': 180000,

            // fetch does not say when the data of a request has been sent, so a request that carries
            // data gets, on top of the response limit, the time that its data takes at this speed
            // (bytes per second; 0: no extra time)
            'uploadSpeed': 4096
        },

        // "180 seconds", for a message
        seconds: function(milliseconds) {
            var seconds = Math.round(milliseconds / 100) / 10;
            return seconds + ( ( seconds === 1 ) ? ' second' : ' seconds' );
        },

        // calls a function whose failure does not matter (it may also return a promise that fails)
        quietly: function(action) {
            try {
                var result = action();

                if( result && typeof result.then === 'function' )
                    result.then(undefined, function() { });
            }

            catch( problem ) {
            }
        },

        // Starts a request and returns the identifier of its record.
        //     request: { method, url, headers: [[name, value]], body: a Uint8Array or null,
        //                followRedirects, owner: the web view whose action asks, or 0 }
        start: function(request) {
            var http = CSWeb.http;

            var record = {
                outcome: http.IN_PROGRESS,
                error: null,
                status: 0,
                headers: "",
                pieces: [],             // the body: Uint8Arrays, in the order in which they arrived
                pieceOffset: 0,         // how much of the first piece the engine has taken
                received: 0,            // the size of the body
                owner: request.owner || 0,
                controller: ( typeof AbortController === 'function' ) ? new AbortController() : null,
                reader: null,
                timer: null,
                waiters: []
            };

            var id = http.nextId++;
            http.records[id] = record;

            http.run(record, request);

            return id;
        },

        // Makes the request of a record: asks, waits for the status and the headers, then reads the
        // body piece by piece. It does not fail: how the request ended is written in the record.
        run: async function(record, request) {
            var http = CSWeb.http;

            try {
                var host = CSWeb.host();
                var fetchFunction = ( host && typeof host['fetch'] === 'function' ) ? host['fetch'].bind(host) : globalThis.fetch;

                if( typeof fetchFunction !== 'function' ) {
                    http.end(record, http.NOT_POSSIBLE, 'Network requests are not available.');
                    return;
                }

                var init = {
                    method: request.method,
                    headers: request.headers,
                    redirect: request.followRedirects ? 'follow' : 'manual',
                    cache: 'no-store'
                };

                if( record.controller )
                    init.signal = record.controller.signal;

                if( request.body )
                    init.body = request.body;

                // the status and the headers
                var responseLimit = http.limits['response'];

                if( responseLimit > 0 && request.body && http.limits['uploadSpeed'] > 0 )
                    responseLimit += Math.ceil(request.body.length * 1000 / http.limits['uploadSpeed']);

                http.limit(record, responseLimit, 'The server did not answer within ' + http.seconds(responseLimit) + '.');

                var response = await fetchFunction(request.url, init);

                if( record.outcome !== http.IN_PROGRESS ) {
                    // the request was ended while the answer was on its way
                    http.quietly(function() { return response.body.cancel(); });
                    return;
                }

                record.status = response.status;

                var lines = [];
                response.headers.forEach(function(value, name) { lines.push(name + ': ' + value); });
                record.headers = lines.join('\n');

                // the body
                var stallLimit = http.limits['stall'];
                var stallMessage = 'The response stopped arriving: no data for ' + http.seconds(stallLimit) + '.';

                if( response.body && typeof response.body.getReader === 'function' ) {
                    record.reader = response.body.getReader();

                    for( ;; ) {
                        http.limit(record, stallLimit, stallMessage);

                        var step = await record.reader.read();

                        if( record.outcome !== http.IN_PROGRESS )
                            return;

                        if( step.done )
                            break;

                        if( step.value && step.value.length > 0 ) {
                            record.pieces.push(step.value);
                            record.received += step.value.length;
                        }
                    }
                }

                // (a fetch function of the host whose responses cannot be read in pieces)
                else if( typeof response.arrayBuffer === 'function' ) {
                    http.limit(record, stallLimit, stallMessage);

                    var whole = new Uint8Array(await response.arrayBuffer());

                    if( record.outcome !== http.IN_PROGRESS )
                        return;

                    if( whole.length > 0 ) {
                        record.pieces.push(whole);
                        record.received = whole.length;
                    }
                }

                http.end(record, http.RECEIVED, null);
            }

            catch( error ) {
                // (when a time limit or a cancel ended the request, fetch fails because the request
                // was aborted; the record already says what happened, and that is kept)
                http.end(record, http.FAILED, CSWeb.errorText(error));
            }
        },

        // Sets the time after which a request is ended; the limit set before no longer counts.
        limit: function(record, milliseconds, message) {
            clearTimeout(record.timer);
            record.timer = null;

            if( milliseconds > 0 ) {
                // (a timer that is asked to wait longer than this, about 24 days, does not wait at all)
                record.timer = setTimeout(function() { CSWeb.http.end(record, CSWeb.http.TIMED_OUT, message); },
                                          Math.min(milliseconds, 2147483647));
            }
        },

        // Writes how a request ended and wakes the engine if it is waiting for it. Only the first
        // call for a record counts.
        end: function(record, outcome, error) {
            var http = CSWeb.http;

            if( record.outcome !== http.IN_PROGRESS )
                return;

            record.outcome = outcome;
            record.error = error;

            clearTimeout(record.timer);
            record.timer = null;

            // nothing more is wanted from the server
            if( outcome !== http.RECEIVED ) {
                record.pieces = [];
                record.pieceOffset = 0;
                record.received = 0;

                if( record.controller )
                    http.quietly(function() { record.controller.abort(); });

                if( record.reader )
                    http.quietly(function() { return record.reader.cancel(); });
            }

            var waiters = record.waiters;
            record.waiters = [];
            waiters.forEach(function(waiter) { waiter(); });
        },

        // Resolves to true when the request has ended, and to false when the time given has passed
        // first (0 milliseconds: only when the request has ended).
        wait: function(id, milliseconds) {
            var record = CSWeb.http.records[id];

            if( !record || record.outcome !== CSWeb.http.IN_PROGRESS )
                return Promise.resolve(true);

            return new Promise(function(resolve) {
                var timer = null;

                var waiter = function() {
                    clearTimeout(timer);
                    resolve(true);
                };

                record.waiters.push(waiter);

                if( milliseconds > 0 ) {
                    timer = setTimeout(function() {
                        var index = record.waiters.indexOf(waiter);

                        if( index >= 0 )
                            record.waiters.splice(index, 1);

                        resolve(false);
                    }, milliseconds);
                }
            });
        },

        // Ends the requests that are in progress: all of them, or (owner is not 0) those that the
        // actions of one web view made. Returns how many were ended.
        cancel: function(owner) {
            var http = CSWeb.http;
            var count = 0;

            Object.keys(http.records).forEach(function(id) {
                var record = http.records[id];

                if( record.outcome === http.IN_PROGRESS && ( !owner || record.owner === owner ) ) {
                    http.end(record, http.CANCELLED, 'The request was cancelled.');
                    ++count;
                }
            });

            return count;
        },

        // Ends one request, if it is in progress.
        cancelRequest: function(id) {
            var record = CSWeb.http.records[id];

            if( record )
                CSWeb.http.end(record, CSWeb.http.CANCELLED, 'The request was cancelled.');
        },

        // Copies the next bytes of the body of a response to the memory of the engine (memory is
        // HEAPU8 as it is now), at most size of them, and lets go of the pieces that were copied in
        // full. Returns how many bytes were copied (0: the engine has taken the whole body).
        read: function(id, memory, buffer, size) {
            var record = CSWeb.http.records[id];
            var copied = 0;

            while( record && copied < size && record.pieces.length > 0 ) {
                var piece = record.pieces[0];
                var count = Math.min(size - copied, piece.length - record.pieceOffset);

                memory.set(piece.subarray(record.pieceOffset, record.pieceOffset + count), buffer + copied);

                copied += count;
                record.pieceOffset += count;

                if( record.pieceOffset >= piece.length ) {
                    record.pieces.shift();
                    record.pieceOffset = 0;
                }
            }

            return copied;
        },

        // The engine no longer uses a request: it is ended if it is still in progress, and forgotten.
        free: function(id) {
            var record = CSWeb.http.records[id];

            if( record ) {
                CSWeb.http.end(record, CSWeb.http.CANCELLED, null);
                delete CSWeb.http.records[id];
            }
        }
    }
};

// the number of calls into the engine that are in progress (a command, or an action of a web view)
Module['csproActivationCount'] = function() {
    return CSWeb.activations.length;
};

Module['csproWhenIdle'] = function() {
    return CSWeb.whenIdle();
};

// Gives up this engine: the page calls this when the engine has failed, before it starts another one.
// Nothing of the engine goes on after that. A call that is suspended (a synchronization that waits for
// the server, a command that waits for a dialog) stays suspended, whatever happens to what it waits
// for, and its promise is never settled. The network requests are ended.
Module['csproAbandon'] = function() {
    CSWeb.abandoned = true;
    CSWeb.http.cancel(0);
};

// Ends the network requests of the engine that are in progress: all of them, or those that the
// actions of one web view made (its identifier). The engine takes them as cancelled, not as failed.
// Returns how many requests were ended.
Module['csproCancelRequests'] = function(webViewId) {
    return CSWeb.http.cancel(webViewId || 0);
};

// The time limits of the engine's network requests, in milliseconds (see CSWeb.http.limits). Given
// an object, it changes the limits that the object names. Returns the limits as they are then.
Module['csproNetworkLimits'] = function(limits) {
    Object.keys(limits || {}).forEach(function(name) {
        if( name in CSWeb.http.limits && typeof limits[name] === 'number' && isFinite(limits[name]) && limits[name] >= 0 )
            CSWeb.http.limits[name] = limits[name];
    });

    return Object.assign({}, CSWeb.http.limits);
};
