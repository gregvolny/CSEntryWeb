#pragma once


// --------------------------------------------------------------------------
// DataFileContents
//
// Whether two CSPro DB data files (.csdb) hold the same cases.
//
// The bytes of a data file do not say it: only opening one in CSEntry
// changes it (a table named "meta" and the header of the database). The
// installer of the page has to know whether anything was collected in a data
// file since it was installed, because it does not replace such a file.
// --------------------------------------------------------------------------

namespace DataFileContents
{
    // Returns a text that is the same for two data files with the same rows in all of their tables but
    // "meta". Tables without rows do not count: the engine adds those that it needs. The file is only
    // read. Throws a CSProException when it cannot be read (it is not a database, it is encrypted, or an
    // operation on it was cut off).
    std::string GetFingerprint(const std::string& file_path);
}
