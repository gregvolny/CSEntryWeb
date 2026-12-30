#include "StdAfx.h"
#include "OccurrenceValues.h"
#include <engine/Defines.h>
#include <engine/Engdrv.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>
#include <engine/VarX.h>


CNDIndexes GetIndexOfOccurrence(const GROUPT& group, const int occurrence)
{
    // (the first place in every dimension: the columns of a roster can be subitems, which have one more of them than the roster)
    CNDIndexes index(ZERO_BASED, DEFAULT_INDEXES);
    index.setHomePosition();
    index.setIndexValue(group.GetDimType(), occurrence - 1);

    for( const GROUPT* outer_group = group.GetOwnerGPT();
         outer_group != nullptr && outer_group->GetGroupType() != GROUPT::Level;
         outer_group = outer_group->GetOwnerGPT() )
    {
        if( outer_group->GetMaxOccs() > 1 )
            index.setIndexValue(outer_group->GetDimType(), std::max(outer_group->GetCurrentOccurrences(), 1) - 1);
    }

    return index;
}


C3DObject GetPlaceOfField(const VART& vart, const CNDIndexes& index)
{
    C3DObject place(vart.GetSymbolIndex());

    for( int i = 0; i < vart.GetNumDim(); ++i )
        place.setIndexValue(vart.GetDimType(i), index.getIndexValue(vart.GetDimType(i)) + 1);

    return place;
}


bool FindField(const GROUPT& group, const CNDIndexes& index, const std::function<bool(const VART& vart, const CNDIndexes& index)>& function)
{
    for( int i = 0; i < group.GetNumItems() && group.GetItemSymbol(i) > 0; ++i )
    {
        const Symbol* const symbol = group.GetItemSymbolPtr(i);

        if( symbol->IsA(SymbolType::Variable) )
        {
            if( function(assert_cast<const VART&>(*symbol), index) )
                return true;
        }

        // a group within the occurrence (it has an index of its own: the fields behind it are not in one of its occurrences,
        // and the engine would look for them in another place)
        else if( symbol->IsA(SymbolType::Group) )
        {
            const GROUPT& inner_group = assert_cast<const GROUPT&>(*symbol);
            CNDIndexes inner_index = index;

            for( int occurrence = 0; occurrence < inner_group.GetMaxOccs(); ++occurrence )
            {
                if( inner_group.GetMaxOccs() > 1 )
                    inner_index.setIndexValue(inner_group.GetDimType(), occurrence);

                if( FindField(inner_group, inner_index, function) )
                    return true;
            }
        }
    }

    return false;
}


bool IsFilled(const GROUPT& group, const VART& vart, const CNDIndexes& index)
{
    const TCHAR* const text = group.m_pEngineDriver->m_pIntDriver->GetVarAsciiAddr(vart.GetVarX(), index);

    return ( text != nullptr && std::any_of(text, text + vart.GetLength(), [](const TCHAR ch) { return ( ch != ' ' && ch != 0 ); }) );
}


bool HasValue(const GROUPT& group, const CNDIndexes& index)
{
    return FindField(group, index, [&](const VART& vart, const CNDIndexes& field_index) { return IsFilled(group, vart, field_index); });
}


bool HasEnteredValue(const GROUPT& group, const CNDIndexes& index)
{
    return FindField(group, index,
        [&](const VART& vart, const CNDIndexes& field_index)
        {
            return ( !vart.IsSequential() && !vart.IsProtected() && IsFilled(group, vart, field_index) );
        });
}


bool HasVisitedValue(const GROUPT& group, const CNDIndexes& index)
{
    const CIntDriver& int_driver = *group.m_pEngineDriver->m_pIntDriver;
    const bool path_off = group.m_pEngineDriver->m_EngineSettings.IsPathOff();

    // (the engine asks for the same colors when it counts the occurrences of a group that it leaves: CsDriver::GroupTrimOcc)
    return FindField(group, index,
        [&](const VART& vart, const CNDIndexes& field_index)
        {
            const int color = int_driver.GetFieldColor(vart.GetVarX(), field_index);

            return ( ( color == FLAG_HIGHLIGHT || ( path_off && color == FLAG_MIDLIGHT ) ) && IsFilled(group, vart, field_index) );
        });
}
