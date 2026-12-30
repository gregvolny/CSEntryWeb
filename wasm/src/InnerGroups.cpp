#include "StdAfx.h"
#include "InnerGroups.h"
#include "OccurrenceValues.h"
#include "PlaceOfCase.h"
#include "WebApplicationInterface.h"
#include "WrappedFunctions.h"
#include <zFormO/FormFile.h>
#include <zIssaLib/CsDriver.h>
#include <zIssaLib/GroupT2.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/Runaple.h>
#include <engine/Engarea.h>
#include <engine/Engdrv.h>
#include <engine/Entdrv.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>


// --------------------------------------------------------------------------
// A group in another one that repeats
//
// A form can come again for each person of a household, with a roster on it that
// has a line for each day. The engine has one set of numbers for a roster: the
// current line, how many there are, and how many of them have data. When it
// goes from one person to another it keeps the numbers of the one that it
// leaves. It needs them in a stored case, where it ends a roster behind the
// last line. So the Enter key passed over the last lines of a person who has
// more of them than the one before, and a click on such a line ended at the
// next field behind the roster; or an empty line was asked for that the person
// does not have. A roster was sorted only as far as the other one goes. The
// functions of logic that go through the lines get the same numbers. CSEntry on
// Windows uses the same code.
//
// So as soon as the engine is in another occurrence of a group, the groups in
// it get the numbers that they have when the engine leaves them
// (CsDriver::GroupTrimOcc in cspro/zIssaLib/CsDriver.cpp): the last line with a
// value is the current one, and there are that many. The linker puts the
// functions below in the place of the engine's own (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works and when a
// function must not be replaced in this way).
//
// The engine also passes the places of the persons who are not there: on its way
// to a field behind the form where the operator leads, and when the operator
// leaves the form at an empty name. The roster has no line there, and with that
// number the engine is back at the last person: "Previous Field" passed over
// that person's lines, a sort took only the first ones, and logic that inserted a
// line lost one. So the numbers of a roster that has no current line, because the
// case is not in it, are also set when the engine says once more in which
// occurrence of the form it is.
//
// GROUPT::SetCurrentOccurrences is also called in the file that defines it,
// which that explanation warns of. The compiler puts the function itself into
// those places: they do not come here, and need not, because they are about a
// case that is being read or cleared, or about an item on no form that gets a
// value from logic. The engine goes to a person only after that, with
// CsDriver::RefreshGroupOccs, and this comes here.
//
// When the persons themselves are moved, the numbers have to be counted as well:
// see MovedOccurrences.cpp.
//
//
// The line of the case
//
// When logic deletes the last line and the case is in it, the case stays there,
// at the empty line behind the others. The engine makes the line before it the
// current one (CIntDriver::ExDeleteWorker in cspro/engine/Intexpr.cpp). The page
// showed that line, what was entered went into the other one, and there was no
// way on: the Enter key asked for a value there again and again. So the line in
// which the case is stays the current one. (PlaceOfCase.cpp says which one that
// is after a deletion.)
//
// In a stored case where the operator leads, the engine does not count that line,
// because it is behind the last one, and it ends the roster there
// (CsDriver::isCurrentPositionEndGroup). A person who was entered in it was not
// asked for anything but the name, and was not stored. So a line counts as soon
// as the operator has entered something in it.
//
//
// The lines of an entered form
//
// Logic can enter the forms of another dictionary (with "enter"). When it gives a
// value to a line behind the last one there, or when the engine moves a value to
// such a line because logic has inserted another one, the engine adds a line as
// it does in a batch application: it becomes the current one. An operator who
// was at the form of the first person was at that of the last one then. So the
// lines in which the case is stay the current ones.
//
// Where the application leads, the last line is that of the place of the case,
// even when there are more. The one with the value is then the last one that has
// data for the engine (CEngineArea::GroupSetCurOccurrence in
// cspro/zIssaLib/GroupT.cpp), and the lines behind it were missing in the case
// tree. A value does not take a line away.
//
//
// The way back
//
// A field without a color is passed over on the way back, unless it could have
// been left out together with its roster: at the first line the engine stops
// (CsDriver::SolvePrevField). But it asks whether the first number of the place
// is the first one, and in a roster of a repeated item that is the number of
// the record. So the way back led through all lines that the first person can
// have, also those that nobody has entered, and the Enter key did not lead away
// from there without a message. The engine then asks for the column of the
// field, and gets the answer that it is not the first one, unless the line is.
// (Not when the operator has clicked on a field: the engine goes back in the same
// way then, and has to find the line also when it is an empty one.)
//
// A roster that the operator has ended at its empty first line has no line at
// all. The way back leads to that line, but the engine makes only lines with
// data the current one when it goes back (CsDriver::RefreshGroupOccs). So logic
// got 0 as the number of the line, with the message that this is no valid
// subscript, and a person who was entered there was not asked for anything but
// the name. The same happens in CSEntry on Windows. So the line of a field is
// the current one on the way back before the procedures of the field run, and it
// counts when the case stays there: that is how it is when the case comes to an
// empty line from before.
//
// In a stored case where the operator leads, "Previous Field" passes over such a
// roster, because the line does not count. That stays so. A click on that line
// was answered with the end of the roster, too, so that nobody could be entered
// there; it is obeyed now.
// --------------------------------------------------------------------------

// GROUPT::SetCurrentOccurrences, of the functions with this name the one without an index
void RealSetCurrentOccurrences(GROUPT* group, int occurrence)
    __asm__("__real__ZN12CSymbolGroup21SetCurrentOccurrencesEi");

void WrapSetCurrentOccurrences(GROUPT* group, int occurrence)
    __asm__("__wrap__ZN12CSymbolGroup21SetCurrentOccurrencesEi");

// CEngineArea::GroupSetCurOccurrenceUsingVar
bool RealSetCurrentOccurrenceOfField(CEngineArea* engine_area, C3DObject& field)
    __asm__("__real__ZN11CEngineArea29GroupSetCurOccurrenceUsingVarER14C3DObject_BaseILi1EE");

bool WrapSetCurrentOccurrenceOfField(CEngineArea* engine_area, C3DObject& field)
    __asm__("__wrap__ZN11CEngineArea29GroupSetCurOccurrenceUsingVarER14C3DObject_BaseILi1EE");

// CEngineArea::GroupSetCurOccurrence, of the functions with this name the one that is given a group and a number
bool RealSetCurrentOccurrence(CEngineArea* engine_area, GROUPT* group, int occurrence, int group_symbol, int item_symbol)
    __asm__("__real__ZN11CEngineArea21GroupSetCurOccurrenceEP12CSymbolGroupiii");

bool WrapSetCurrentOccurrence(CEngineArea* engine_area, GROUPT* group, int occurrence, int group_symbol, int item_symbol)
    __asm__("__wrap__ZN11CEngineArea21GroupSetCurOccurrenceEP12CSymbolGroupiii");

// CDEGroup::GetItemIndex, of the functions with this name the one that is given a name
int RealGetItemIndex(const CDEGroup* group, const CString& name)
    __asm__("__real__ZNK8CDEGroup12GetItemIndexERK7CStdStrIwE");

int WrapGetItemIndex(const CDEGroup* group, const CString& name)
    __asm__("__wrap__ZNK8CDEGroup12GetItemIndexERK7CStdStrIwE");

// CsDriver::RunEventProcs
bool RealRunEventProcedures(CsDriver* driver, int which_procedures, bool enter_field)
    __asm__("__real__ZN8CsDriver13RunEventProcsEib");

bool WrapRunEventProcedures(CsDriver* driver, int which_procedures, bool enter_field)
    __asm__("__wrap__ZN8CsDriver13RunEventProcsEib");


namespace
{
    // the last occurrence with a value, or 0; the groups around this one are in their current occurrences
    int CountOccurrences(const GROUPT& group)
    {
        for( int occurrence = group.GetMaxOccs(); occurrence > 0; --occurrence )
        {
            if( HasValue(group, GetIndexOfOccurrence(group, occurrence)) )
                return occurrence;
        }

        return 0;
    }


    template<typename CF>
    void ForEachInnerGroup(const GROUPT& group, const CF function)
    {
        for( int i = 0; i < group.GetNumItems() && group.GetItemSymbol(i) > 0; ++i )
        {
            Symbol* const symbol = group.GetItemSymbolPtr(i);

            if( !symbol->IsA(SymbolType::Group) )
                continue;

            GROUPT& inner_group = assert_cast<GROUPT&>(*symbol);

            if( inner_group.GetMaxOccs() > 1 )
                function(inner_group);

            ForEachInnerGroup(inner_group, function);
        }
    }


    void SetOccurrences(GROUPT& group, const int current_occurrence, const int total_occurrences, const int data_occurrences)
    {
        RealSetCurrentOccurrences(&group, current_occurrence);
        group.SetTotalOccurrences(total_occurrences);
        group.SetDataOccurrences(data_occurrences);
    }


    // makes an occurrence of the group the current one; the groups in it get the numbers that they have there
    void SetCurrentOccurrence(GROUPT& group, const int occurrence)
    {
        const bool other_occurrence = ( group.GetCurrentOccurrences() != occurrence );

        RealSetCurrentOccurrences(&group, occurrence);

        if( occurrence <= 0 || !RepeatsOnForm(group) )
            return;

        ForEachInnerGroup(group,
            [&](GROUPT& inner_group)
            {
                if( other_occurrence || inner_group.GetCurrentOccurrences() == 0 )
                {
                    const int last_occurrence = CountOccurrences(inner_group);
                    SetOccurrences(inner_group, last_occurrence, last_occurrence, last_occurrence);
                }
            });
    }


    // the group whose current occurrence is not to be changed by the next call (see KeepOccurrenceOfCase)
    const GROUPT* GroupToKeep = nullptr;


    // An object of this class is made before the engine makes another occurrence of the group, or of one around it, the
    // current one, because this one gets a value. When the object goes away, the occurrences in which the case is are the
    // current ones again, and there are at least as many with data as before.
    class KeptOccurrences
    {
    public:
        explicit KeptOccurrences(GROUPT* group)
        {
            for( ; group != nullptr; group = group->GetOwnerGPT() )
            {
                if( RepeatsOnForm(*group) )
                    m_groups.emplace_back(Group { group, IsWithin(GetGroupOfCase(*group), *group), group->GetCurrentOccurrences(), group->GetDataOccurrences() });
            }
        }

        ~KeptOccurrences()
        {
            for( const Group& kept : m_groups )
            {
                if( kept.has_case && kept.group->GetCurrentOccurrences() != kept.current_occurrence )
                    RealSetCurrentOccurrences(kept.group, kept.current_occurrence);

                if( kept.group->GetDataOccurrences() < kept.data_occurrences )
                    kept.group->SetDataOccurrences(kept.data_occurrences);
            }
        }

        KeptOccurrences(const KeptOccurrences&) = delete;
        KeptOccurrences& operator=(const KeptOccurrences&) = delete;

    private:
        struct Group
        {
            GROUPT* group;
            bool has_case;
            int current_occurrence;
            int data_occurrences;
        };

        std::vector<Group> m_groups;
    };


    // whether the engine is on its way to the previous field and has come to a line of the roster that is not the first one
    bool HasComeBackToLaterLine(const CDEGroup& form_group)
    {
        CoreEntryEngineInterface* const engine = WebApplicationInterface::GetInstance().GetCoreEntryEngineInterface();
        CRunAplEntry* const run_apl = ( engine != nullptr ) ? engine->GetRunAplEntry() : nullptr;
        CEntryDriver* const entry_driver = ( run_apl != nullptr ) ? run_apl->GetEntryDriver() : nullptr;
        CsDriver* const driver = ( entry_driver != nullptr ) ? entry_driver->m_pIntDriver->GetCsDriver() : nullptr;

        if( driver == nullptr || driver->GetRequestNature() != CsDriver::PrevField )
            return false;

        C3DObject place;
        driver->FurnishCurObject(&place);

        if( place.GetSymbol() <= 0 )
            return false;

        const Symbol& symbol = entry_driver->getEngineAreaPtr()->GetSymbolTable().GetAt(place.GetSymbol());

        if( !symbol.IsA(SymbolType::Variable) )
            return false;

        const GROUPT& group = *assert_cast<const VART&>(symbol).GetOwnerGPT();

        return ( group.GetCDEGroup() == &form_group && group.GetMaxOccs() > 1 && place.getIndexValue(group.GetDimType()) > 1 );
    }


    // Makes the occurrences in which the field is the current ones, in the group and in those around it (from the outside in,
    // because the numbers of a group belong to the occurrence that it is in).
    template<typename CF>
    void MakeOccurrencesOfPlaceCurrent(GROUPT* const group, const C3DObject& place, const CF& does_case_stay)
    {
        if( group == nullptr )
            return;

        MakeOccurrencesOfPlaceCurrent(group->GetOwnerGPT(), place, does_case_stay);

        const int occurrence = RepeatsOnForm(*group) ? place.getIndexValue(group->GetDimType()) : 0;

        if( occurrence <= 0 || group->GetCurrentOccurrences() == occurrence )
            return;

        SetCurrentOccurrence(*group, occurrence);

        if( does_case_stay() )
        {
            const bool path_on = group->m_pEngineDriver->m_EngineSettings.IsPathOn();

            SetOccurrences(*group, occurrence, path_on ? occurrence : std::max(group->GetTotalOccurrences(), occurrence),
                                               std::max(group->GetDataOccurrences(), occurrence));
        }
    }
}


bool RepeatsOnForm(const GROUPT& group)
{
    return ( group.GetMaxOccs() > 1 && group.GetGroupType() != GROUPT::Level && group.GetSource() == GROUPT::Source::FrmFile &&
             group.m_pEngineDriver->m_pIntDriver->GetCsDriver() != nullptr );
}


void CountInnerGroups(const GROUPT& group)
{
    const GROUPT* const group_of_case = GetGroupOfCase(group);
    const bool path_on = group.m_pEngineDriver->m_EngineSettings.IsPathOn();

    ForEachInnerGroup(group,
        [&](GROUPT& inner_group)
        {
            const int last_occurrence = CountOccurrences(inner_group);

            // logic can also move the persons while the case is in a line of the roster: this one stays the current one
            // (after "Previous Field" the engine has no number for it where the application leads, but the form has)
            if( IsWithin(group_of_case, inner_group) )
            {
                const int current_occurrence = std::max(inner_group.GetCurrentOccurrences(), inner_group.GetCDEGroup()->GetCurOccurrence());
                const int data_occurrences = std::max(current_occurrence, last_occurrence);

                SetOccurrences(inner_group, current_occurrence, path_on ? current_occurrence : data_occurrences, data_occurrences);
            }

            else
            {
                SetOccurrences(inner_group, last_occurrence, last_occurrence, last_occurrence);
            }
        });
}


void KeepOccurrenceOfCase(GROUPT& group, const int occurrence)
{
    // (the groups in it keep their numbers, because the case can be in one of them: see CountInnerGroups)
    if( group.GetCurrentOccurrences() != occurrence )
        RealSetCurrentOccurrences(&group, occurrence);

    GroupToKeep = &group;
}


void CountEnteredOccurrences(VART& vart)
{
    for( GROUPT* group = vart.GetOwnerGPT(); group != nullptr; group = group->GetOwnerGPT() )
    {
        // (the number of those with data goes up together with this one)
        if( RepeatsOnForm(*group) && group->GetTotalOccurrences() < group->GetCurrentOccurrences() )
            group->SetTotalOccurrences(group->GetCurrentOccurrences());
    }
}


void WrapSetCurrentOccurrences(GROUPT* const group, const int occurrence)
{
    if( std::exchange(GroupToKeep, nullptr) != group )
        SetCurrentOccurrence(*group, occurrence);
}


bool WrapRunEventProcedures(CsDriver* const driver, const int which_procedures, const bool enter_field)
{
    C3DObject place;

    if( IsOnWayBack(*driver) )
        driver->FurnishCurObject(&place);

    if( place.GetSymbol() > 0 )
    {
        Symbol& symbol = driver->m_pEntryDriver->getEngineAreaPtr()->GetSymbolTable().GetAt(place.GetSymbol());

        if( symbol.IsA(SymbolType::Variable) )
        {
            VART& vart = assert_cast<VART&>(symbol);
            MakeOccurrencesOfPlaceCurrent(vart.GetOwnerGPT(), place, [&]() { return IsEndOfWayBack(*driver, vart); });
        }
    }

    return RealRunEventProcedures(driver, which_procedures, enter_field);
}


bool WrapSetCurrentOccurrenceOfField(CEngineArea* const engine_area, C3DObject& field)
{
    const KeptOccurrences kept_occurrences(assert_cast<VART&>(engine_area->GetSymbolTable().GetAt(field.GetSymbol())).GetOwnerGPT());

    return RealSetCurrentOccurrenceOfField(engine_area, field);
}


bool WrapSetCurrentOccurrence(CEngineArea* const engine_area, GROUPT* const group, const int occurrence, const int group_symbol, const int item_symbol)
{
    const KeptOccurrences kept_occurrences(group);

    return RealSetCurrentOccurrence(engine_area, group, occurrence, group_symbol, item_symbol);
}


int WrapGetItemIndex(const CDEGroup* const group, const CString& name)
{
    const int item_index = RealGetItemIndex(group, name);

    return ( item_index == 0 && HasComeBackToLaterLine(*group) ) ? -1 : item_index;
}


KEEP_WRAPPED(RealSetCurrentOccurrences)
KEEP_WRAPPED(RealSetCurrentOccurrenceOfField)
KEEP_WRAPPED(RealSetCurrentOccurrence)
KEEP_WRAPPED(RealGetItemIndex)
KEEP_WRAPPED(RealRunEventProcedures)
