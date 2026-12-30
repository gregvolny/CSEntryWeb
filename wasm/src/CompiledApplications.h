#pragma once


// --------------------------------------------------------------------------
// CompiledApplications
//
// Which compiled applications (.pen) this engine runs: those of CSPro 7.7 and
// later, up to its own version. A program is checked before it takes the place
// of another one: by the page when it installs an application, and by the
// engine when logic gets a newer version of its application (syncapp).
// --------------------------------------------------------------------------

namespace CompiledApplications
{
    // Checks a compiled application by the numbers at its start, without loading it. Throws an
    // exception, with the text that the engine shows when it refuses to load the application, when it was
    // compiled by a newer CSPro than the engine or before CSPro 7.7, or when the file is no compiled
    // application.
    void Check(std::string pen_file_path);
}
