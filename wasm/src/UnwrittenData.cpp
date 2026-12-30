#include "StdAfx.h"
#include "UnwrittenData.h"
#include "CommonStoreTables.h"
#include "SaveArrays.h"
#include <zUtilO/TransactionManager.h>
#include <zDataO/SQLiteRepository.h>
#include <zEngineO/EngineData.h>
#include <zEngineO/EngineDataRepository.h>
#include <zEngineO/EngineDictionary.h>
#include <zEngineO/PersistentVariableProcessor.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/Runaple.h>
#include <zParadataO/Logger.h>
#include <zSql/SQLite.h>
#include <engine/DicT.h>
#include <engine/DicX.h>
#include <engine/Entdrv.h>


namespace
{
    // Commits the transaction that a data file is written in when it was opened to add cases only, and
    // begins the next one.
    void CommitOutputTransaction(DataRepository& data_repository)
    {
        // (only a data file that was opened in this way has a transaction that stays open)
        if( data_repository.GetRepositoryAccess() != DataRepositoryAccess::BatchOutput &&
            data_repository.GetRepositoryAccess() != DataRepositoryAccess::BatchOutputAppend )
        {
            return;
        }

        // (the other types of data files are written with the buffers of the C library: see Write)
        if( data_repository.GetRepositoryType() != DataRepositoryType::SQLite &&
            data_repository.GetRepositoryType() != DataRepositoryType::EncryptedSQLite )
        {
            return;
        }

        SQLiteRepository& sqlite_repository = assert_cast<SQLiteRepository&>(data_repository.GetRealRepository());
        sqlite3* const db = sqlite_repository.GetSqlite();

        if( db == nullptr || sqlite3_get_autocommit(db) != 0 )
            return;

        // SQLite is asked directly first. When a commit does not succeed the transaction stays as it is,
        // but the repository would no longer count it, and would not commit it when it is closed.
        if( sqlite3_exec(db, "COMMIT", nullptr, nullptr, nullptr) != SQLITE_OK ||
            sqlite3_exec(db, "BEGIN", nullptr, nullptr, nullptr) != SQLITE_OK )
        {
            throw CSProException("The data file '%s' could not be written: %s",
                                 data_repository.GetConnectionString().ToDisplayString().c_str(), sqlite3_errmsg(db));
        }

        // the repository notes that a transaction has ended and another one has begun
        sqlite_repository.EndTransaction();
        sqlite_repository.StartTransaction();
    }
}


std::vector<std::string> UnwrittenData::Write(CoreEntryEngineInterface* const engine)
{
    std::vector<std::string> problems;

    // one problem does not keep the rest from being written
    auto attempt = [&](const auto& write_function)
    {
        try
        {
            write_function();
        }

        catch( const std::exception& exception )
        {
            problems.emplace_back(exception.what());
        }
    };

    // Text data files, JSON data files, settings and persistent variables: this is what the engine itself
    // does before it starts another program (TransactionManager::CommitTransactions).
    {
        // logic can be in the middle of using the store that the persistent variables are written in
        const CommonStoreTables common_store_tables;

        for( TransactionGenerator* const transaction_generator : CommonStoreTables::GetTransactionGenerators() )
        {
            // The engine reads the persistent variables while it opens an application, and can show a
            // message in between: those that it has not read yet would be stored without their value.
            // Logic has not changed any of them before the application is open.
            if( engine == nullptr && dynamic_cast<const PersistentVariableProcessor*>(transaction_generator) != nullptr )
                continue;

            attempt([&]() { transaction_generator->CommitTransactions(); });
        }
    }

    if( engine != nullptr && engine->GetRunAplEntry() != nullptr && engine->GetRunAplEntry()->GetEntryDriver() != nullptr )
    {
        CEntryDriver& entry_driver = *engine->GetRunAplEntry()->GetEntryDriver();

        // arrays that are kept for the next time that the application is opened
        attempt([&]() { SaveArrays::Write(entry_driver); });

        // data files that logic adds cases to
        const EngineData& engine_data = entry_driver.GetEngineData();

        for( DICT* const dictionary : engine_data.dictionaries_pre80 )
        {
            DICX* const dictionary_data = dictionary->GetDicX();

            if( dictionary_data != nullptr && dictionary_data->IsDataRepositoryOpen() )
                attempt([&]() { CommitOutputTransaction(dictionary_data->GetDataRepository()); });
        }

        for( EngineDictionary* const engine_dictionary : engine_data.engine_dictionaries )
        {
            if( engine_dictionary->HasEngineDataRepository() )
                attempt([&]() { CommitOutputTransaction(engine_dictionary->GetEngineDataRepository().GetDataRepository()); });
        }
    }

    // the paradata log
    if( Paradata::Logger::IsOpen() && !Paradata::Logger::Flush() )
        problems.emplace_back("The paradata log could not be written.");

    // the text of logic, and every other file that is written with the C library
    if( fflush(nullptr) != 0 )
        problems.emplace_back("A text file could not be written.");

    return problems;
}
