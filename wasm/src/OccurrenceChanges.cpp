#include "StdAfx.h"
#include "OccurrenceChanges.h"
#include "InnerGroups.h"
#include "MovedOccurrences.h"
#include "OccurrenceValues.h"
#include "PlaceOfCase.h"
#include "WrappedFunctions.h"
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/CsDriver.h>
#include <zIssaLib/GroupT2.h>
#include <engine/Engdrv.h>


// --------------------------------------------------------------------------
// Lines that the operator inserts, deletes or sorts
//
// The engine moves the values, goes back to the beginning of the roster, and
// comes from there to the line that the operator is to see
// (CEntryIFaz::C_MoveOcc in cspro/engine/Entifaz.cpp). On that way logic runs
// as if the lines were being entered. In many applications logic ends the
// roster at a line without a name, and then all lines behind it are dropped
// from the case. In two situations that happens to lines that are full:
//
//   - A line is inserted before the first one, or the first column is sorted
//     from the first line. The engine is where it is to go to as soon as it is
//     back at the beginning. But it leaves the field first and looks for the
//     target only then (CsDriver::SolveSkipOrAdvanceTo), and the field that it
//     leaves is the empty one of the new line.
//
//   - The roster is sorted while there is a line in which nothing was entered:
//     the last one, where the operator noticed that there is nobody else. It
//     has its number, so it counts, and in ascending order an empty name comes
//     before all others.
//
// And in a form that comes again for each person, it is always the first line of
// a roster of a repeated item that is deleted, or that the new one is put
// before. The number of the line is one of three: the first counts records, the
// second items, the third subitems. The engine takes the one behind the last
// that the field has: the item's when only the item repeats, but nothing when
// its record repeats too.
//
// The engine also has a number of the lines that have data, and sorts only that
// many. A line behind them loses its color when another one is deleted, and the
// engine then takes it for one that was not entered. The number is too low when
// the operator has gone back and has not come to the last lines again. When all
// lines are full and one is inserted, it is one more than there can be. And when
// the operator deletes the empty line behind the last one, it is one too few
// after that: logic that moved lines then lost the last person.
//
// In an application that the operator controls, the engine enters all fields
// before the new line once more on its way there. It stops at the first one
// that is blank, says that it is out of range, and leaves the operator there: at
// a field that was left out by a click, or at the empty line behind the last day
// of another person.
//
// CSEntry on Windows uses the same functions.
//
// So the engine stays where it is when it has nowhere to go, and where the
// operator leads it goes as after a click on the new line. Lines in which
// nothing was entered keep their places, what is inserted or deleted is the line
// that the operator is in, and every line counts that the case has come to and
// that has a value. (Logic can fill in others in advance, which the engine does
// not count.) The linker puts the functions below in the place of the engine's
// own (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains how that
// works and when a function must not be replaced in this way).
//
// CsDriver::Set3DTarget is also called in the file that defines it, which that
// explanation warns of. The compiler puts the function itself into those places
// of CsDriver.cpp: they do not come here, and need not, because they are not
// about lines that the operator inserts or sorts. And the function uses both
// of its arguments, so what comes here is what the caller gave.
//
// Logic inserts and deletes lines with the same functions, also in the procedures
// that run after the operator's own change. Where the case is after that says
// PlaceOfCase.cpp.
// --------------------------------------------------------------------------

// CsDriver::Set3DTarget
bool RealSetTarget(CsDriver* driver, C3DObject* target)
    __asm__("__real__ZN8CsDriver11Set3DTargetEP14C3DObject_BaseILi1EE");

bool WrapSetTarget(CsDriver* driver, C3DObject* target)
    __asm__("__wrap__ZN8CsDriver11Set3DTargetEP14C3DObject_BaseILi1EE");

// GROUPT::InsertOcc
bool RealInsertOccurrence(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control)
    __asm__("__real__ZN12CSymbolGroup9InsertOccERK10C3DIndexesPK12CLoopControl");

bool WrapInsertOccurrence(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control)
    __asm__("__wrap__ZN12CSymbolGroup9InsertOccERK10C3DIndexesPK12CLoopControl");

// GROUPT::DeleteOcc
bool RealDeleteOccurrence(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control)
    __asm__("__real__ZN12CSymbolGroup9DeleteOccERK10C3DIndexesPK12CLoopControl");

bool WrapDeleteOccurrence(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control)
    __asm__("__wrap__ZN12CSymbolGroup9DeleteOccERK10C3DIndexesPK12CLoopControl");

// GROUPT::SortOcc, of the two functions with this name the one that sorts by one field
bool RealSortOccurrences(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, int field_symbol, bool ascending)
    __asm__("__real__ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlib");

bool WrapSortOccurrences(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, int field_symbol, bool ascending)
    __asm__("__wrap__ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlib");


namespace
{
    // whether the engine is changing the occurrences of a group for the operator
    bool ChangingOccurrences = false;

    // what the operator wants, until the engine does it: logic, which runs only after that, uses the same functions
    std::optional<OccurrenceChange::Type> RequestedChange;


    // a way to who has made the request that the driver carries out, which is private: the compiler does not look at that in an explicit instantiation
    struct RequestFromLogicTag
    {
        using type = bool CsDriver::*;
        friend type GetDataMember(RequestFromLogicTag);
    };

    template<typename Tag, typename Tag::type data_member>
    struct DataMemberAccessor
    {
        friend typename Tag::type GetDataMember(Tag) { return data_member; }
    };

    template struct DataMemberAccessor<RequestFromLogicTag, &CsDriver::m_bRequestFromLogic>;


    bool IsRequestFromLogic(const CsDriver& driver)
    {
        return driver.*GetDataMember(RequestFromLogicTag());
    }


    // whether the operator controls the application
    bool IsPathOff(const CsDriver& driver)
    {
        return driver.m_pEngineDriver->m_EngineSettings.IsPathOff();
    }


    // the number of the last occurrence (counted from 1) that the case has come to and that has a value, or 0; the index
    // says in which occurrences the groups around this one are
    int GetLastOccurrence(const GROUPT& group, CNDIndexes index, const CLoopControl& loop_control)
    {
        for( int occurrence = loop_control.GetMaxOcc(); occurrence >= 0; --occurrence )
        {
            index.setIndexValue(loop_control.GetLoopIndex(), occurrence);

            if( HasVisitedValue(group, index) )
                return occurrence + 1;
        }

        return 0;
    }


    // before occurrences are moved for the operator: the engine is to know of all that were entered
    void CountOccurrences(GROUPT& group, const CNDIndexes& index, const CLoopControl& loop_control)
    {
        const int occurrences = index.isZeroBased() ? GetLastOccurrence(group, index, loop_control) : 0;

        if( group.GetDataOccurrences() < occurrences )
            group.SetDataOccurrences(occurrences);
    }


    // the occurrences that are moved when the operator inserts or deletes one: those from the one of the field on (the
    // index is the field's), or from the one behind it when the new one comes after it
    CLoopControl GetOccurrencesToMove(const OccurrenceChange::Type type, const CNDIndexes& index, const CLoopControl& loop_control)
    {
        if( !index.isZeroBased() )
            return loop_control;

        const int first_occurrence = index.getIndexValue(loop_control.GetLoopIndex()) + ( ( type == OccurrenceChange::Type::InsertAfter ) ? 1 : 0 );

        return CLoopControl(loop_control.GetLoopIndex(), first_occurrence, loop_control.GetUntilOcc(), loop_control.GetMaxOcc());
    }
}


OccurrenceChange::OccurrenceChange(const Type type)
{
    ChangingOccurrences = true;
    RequestedChange = type;
}


OccurrenceChange::~OccurrenceChange()
{
    ChangingOccurrences = false;
    RequestedChange.reset();
}


bool WrapSetTarget(CsDriver* const driver, C3DObject* const target)
{
    // (procedures that run on the way can also advance to a field: that is a request from logic)
    if( ChangingOccurrences && target != nullptr && driver->GetRequestNature() == CsDriver::AdvanceTo && !IsRequestFromLogic(*driver) )
    {
        if( driver->SearchTargetLocation(target) <= 0 )
        {
            driver->ResetRequest();
            return true;
        }

        // the way of CEntryIFaz::C_MoveToField; the limit is the one that a roster of a stored case has on that way
        if( IsPathOff(*driver) )
        {
            driver->SetInterRequestNature(CsDriver::SkipTo);
            driver->ResetRefreshGroupOccsLimit();
        }
    }

    return RealSetTarget(driver, target);
}


bool WrapInsertOccurrence(GROUPT* const group, const CNDIndexes& index, const CLoopControl* const loop_control)
{
    CLoopControl occurrences_to_move = *loop_control;

    if( const std::optional<OccurrenceChange::Type> requested_change = std::exchange(RequestedChange, std::nullopt); requested_change.has_value() )
    {
        CountOccurrences(*group, index, *loop_control);
        occurrences_to_move = GetOccurrencesToMove(*requested_change, index, *loop_control);
    }

    MovedOccurrences moved_occurrences(*group, index);
    const bool inserted = RealInsertOccurrence(group, index, &occurrences_to_move);

    if( group->GetDataOccurrences() > group->GetMaxOccs() )
        group->SetDataOccurrences(group->GetMaxOccs());

    moved_occurrences.FollowInsertion(occurrences_to_move.GetFromOcc(), occurrences_to_move.GetUntilOcc());

    return inserted;
}


bool WrapDeleteOccurrence(GROUPT* const group, const CNDIndexes& index, const CLoopControl* const loop_control)
{
    if( const std::optional<OccurrenceChange::Type> requested_change = std::exchange(RequestedChange, std::nullopt); requested_change.has_value() )
    {
        CountOccurrences(*group, index, *loop_control);

        const CLoopControl occurrences_to_move = GetOccurrencesToMove(*requested_change, index, *loop_control);

        // (the engine takes one away from both numbers, also when it has not counted the line of the operator)
        group->SetTotalOccurrences(std::max(group->GetTotalOccurrences(), occurrences_to_move.GetFromOcc() + 1));

        MovedOccurrences moved_occurrences(*group, index);
        const bool deleted = RealDeleteOccurrence(group, index, &occurrences_to_move);
        moved_occurrences.FollowDeletion(occurrences_to_move.GetFromOcc(), occurrences_to_move.GetUntilOcc());

        return deleted;
    }

    // logic deletes one; the numbers begin at 1 here
    const int deleted_occurrence = loop_control->GetFromOcc() + 1;
    const int remaining_occurrences = loop_control->GetUntilOcc();
    const int occurrence_of_case = RepeatsOnForm(*group) ? GetOccurrenceOfCase(*group) : 0;

    MovedOccurrences moved_occurrences(*group, index);
    const bool deleted = RealDeleteOccurrence(group, index, loop_control);

    if( occurrence_of_case > 0 )
        KeepOccurrenceOfCase(*group, AdjustPlaceOfCase(*group, occurrence_of_case, deleted_occurrence, remaining_occurrences));

    // (the case can be in the empty occurrence behind those that the engine has counted: it is moved as well)
    moved_occurrences.FollowDeletion(deleted_occurrence - 1, std::max(remaining_occurrences, occurrence_of_case - 1));

    return deleted;
}


bool WrapSortOccurrences(GROUPT* const group, const CNDIndexes& index, const CLoopControl* const loop_control, const int field_symbol, const bool ascending)
{
    RequestedChange.reset();

    CountOccurrences(*group, index, *loop_control);

    const CLoopControl all_occurrences(loop_control->GetLoopIndex(), loop_control->GetFromOcc(),
                                       std::max(loop_control->GetUntilOcc(), GetLastOccurrence(*group, index, *loop_control) - 1),
                                       loop_control->GetMaxOcc());
    std::vector<int> occurrences;
    CNDIndexes occurrence_index = index;

    for( int occurrence = all_occurrences.GetFromOcc(); occurrence <= all_occurrences.GetUntilOcc(); ++occurrence )
    {
        occurrence_index.setIndexValue(all_occurrences.GetLoopIndex(), occurrence);

        if( HasEnteredValue(*group, occurrence_index) )
            occurrences.emplace_back(occurrence + 1);
    }

    // (the other function with this name: it sorts these occurrences only; MovedOccurrences.cpp has its replacement)
    return group->SortOcc(index, &all_occurrences, std::vector<int> { ascending ? field_symbol : -field_symbol }, &occurrences);
}


KEEP_WRAPPED(RealSetTarget)
KEEP_WRAPPED(RealInsertOccurrence)
KEEP_WRAPPED(RealDeleteOccurrence)
KEEP_WRAPPED(RealSortOccurrences)
