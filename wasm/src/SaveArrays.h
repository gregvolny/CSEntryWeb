#pragma once

class CEntryDriver;


// --------------------------------------------------------------------------
// SaveArrays
//
// An array that logic declares with "save" keeps its values from one run of
// the application to the next. The engine reads them from <application>.sva
// when the application starts and writes them when it is closed, but only
// when the application says that it has such arrays, and a compiled one never
// says so: this is written into the .pen before the logic is compiled (see
// APP_LOAD_TODO in cspro/zAppO/Application.cpp). SaveArrays.cpp therefore
// looks at the arrays themselves when the application starts.
//
// A page can go away without closing the application, so the values are also
// written at the moments when a page asks for what is only in memory (see
// UnwrittenData.h).
// --------------------------------------------------------------------------

namespace SaveArrays
{
    // Writes the values that the arrays have now, as the engine does when the application is closed.
    // Nothing changes for the engine. Throws an exception when the file cannot be written.
    void Write(CEntryDriver& entry_driver);
}
