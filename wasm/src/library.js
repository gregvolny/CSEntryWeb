// CSEntryWeb: the functions of Emscripten's JavaScript library that the engine needs to be different.
// The linker gets this file with --js-library; what it defines takes the place of Emscripten's own.

addToLibrary({
    // fsync
    //
    // Emscripten's own fd_sync makes the engine wait (it suspends it with JavaScript Promise
    // Integration) until the file system has been written to the browser's storage. The engine must
    // not wait there:
    //
    //   - SQLite calls fsync in the middle of whatever the engine is doing, also when the engine was
    //     called by a function that does not return a promise (an action of a page that is not
    //     "Async"). Such a call cannot be suspended: the attempt ended it with an error, and left
    //     SQLite and the engine in a state that nothing could be done with;
    //   - a call that is suspended there does not wait for its turn (CSWeb.whenCurrent in pre.js), so
    //     it could go on while a call that started later was still using the stack they share.
    //
    // So fsync returns at once. The files of the engine are in memory, and the page writes them to
    // the browser's storage itself, at moments that it chooses (web/engine/file-store.js): before a
    // command gives its answer, before the engine's question to the operator is shown, and after an
    // action of a page.
    fd_sync__deps: ['$SYSCALLS', '$FS'],
    fd_sync__async: false,
    fd_sync: (fd) => {
        try {
            var stream = SYSCALLS.getStreamFromFD(fd);

            // (a file of Node's own file system is written to the disk here)
            return stream.stream_ops?.fsync?.(stream) || 0;
        } catch (e) {
            if (typeof FS === 'undefined' || !(e.name === 'ErrnoError')) throw e;
            return e.errno;
        }
    },
});
