#include "StdAfx.h"
#include "CommonStoreTables.h"
#include <zUtilO/CommonStore.h>
#include <zUtilO/TransactionManager.h>


// The header of the engine does not have this variable (zUtilO/TransactionManager.cpp). When CSPro-DS renames
// it, the link fails with "undefined symbol: TransactionManager::TransactionGenerators".
namespace TransactionManager
{
    extern std::set<TransactionGenerator*> TransactionGenerators;
}


namespace
{
    // the name of the current table is for the classes that derive from the store
    struct CurrentTable : public CommonStore
    {
        static const std::string& GetName(const CommonStore& common_store)
        {
            return ( common_store.*&CurrentTable::GetCurrentTableName )();
        }
    };
}


const std::set<TransactionGenerator*>& CommonStoreTables::GetTransactionGenerators()
{
    return TransactionManager::TransactionGenerators;
}


CommonStoreTables::CommonStoreTables()
{
    for( TransactionGenerator* const transaction_generator : GetTransactionGenerators() )
    {
        const CommonStore* const common_store = dynamic_cast<const CommonStore*>(transaction_generator);

        if( common_store != nullptr && common_store->IsOpen() )
            m_tableNames.emplace_back(transaction_generator, CurrentTable::GetName(*common_store));
    }
}


CommonStoreTables::~CommonStoreTables()
{
    for( const auto& [transaction_generator, table_name] : m_tableNames )
    {
        // (a store that was closed meanwhile is not registered any more)
        if( GetTransactionGenerators().count(transaction_generator) == 0 )
            continue;

        CommonStore* const common_store = dynamic_cast<CommonStore*>(transaction_generator);

        try
        {
            if( common_store != nullptr && common_store->IsOpen() )
                common_store->SwitchTable(table_name, false);
        }

        catch( const CSProException& )
        {
            ASSERT(false);
        }
    }
}
