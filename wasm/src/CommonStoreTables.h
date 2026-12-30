#pragma once

struct TransactionGenerator;


// --------------------------------------------------------------------------
// CommonStoreTables
//
// The engine keeps the settings (savesetting, CS.Settings) and the persistent
// variables in one database, the CommonStore, in several tables. The store has
// a current table: whoever uses it switches to the table that it needs, and
// then reads or writes.
//
// Logic does more between the two:
//
//     savesetting("answer", maketext("%d", accept("Keep this?", "Yes", "No")));
//
// switches to the table of the settings, and then asks the operator. On other
// platforms a lock keeps everybody else from the store until the setting has
// been written. The engine in a page has one thread, and a lock does not keep
// anything from what the same thread does while the question is on the screen:
// the page goes away for a moment and has everything written (UnwrittenData),
// or a page of the application reads a setting of its own. The setting would
// then be written in the table that was used last.
//
// An object of this class notes the current table of every store, and makes it
// the current one again when the object goes.
// --------------------------------------------------------------------------

class CommonStoreTables
{
public:
    CommonStoreTables();
    ~CommonStoreTables();

    CommonStoreTables(const CommonStoreTables&) = delete;
    CommonStoreTables& operator=(const CommonStoreTables&) = delete;

    // what the engine has registered to be written when it starts another program: the data files that are
    // text or JSON, the stores, and the persistent variables of the application
    static const std::set<TransactionGenerator*>& GetTransactionGenerators();

private:
    std::vector<std::tuple<TransactionGenerator*, std::string>> m_tableNames;
};
