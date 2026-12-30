#pragma once

class CoreEntryEngineInterface;


// --------------------------------------------------------------------------
// UnwrittenData
//
// Some of what the engine has been told to store stays in its own memory for
// a time, and reaches its files only when the application is closed:
//
//     - the events of the paradata log, until there are 5000 of them;
//     - the text that logic writes to a file, until a buffer is full;
//     - the cases that logic writes to a dictionary that needs no index
//       (writecase(DICT(noindex))): one transaction, committed every 2500 cases;
//     - the values of the persistent variables;
//     - the values of the arrays that are kept for the next time (array save).
//
// On a computer the engine goes on until the operator closes the application.
// A page can go away at any time, and the browser only keeps what is in the
// files, so the page asks for this at the moments after which it can go away.
// --------------------------------------------------------------------------

namespace UnwrittenData
{
    // Puts all of it into the files. Nothing changes for the engine, which can be in the middle of
    // something else (a command that waits for the operator). What cannot be written stays where it is,
    // for the next time; a text about each problem is returned. The engine is null when no application is
    // open, and while one is being opened or closed.
    std::vector<std::string> Write(CoreEntryEngineInterface* engine);
}
