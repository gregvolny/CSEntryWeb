#include "StdAfx.h"
#include "GroupEnds.h"
#include "OccurrenceChanges.h"
#include "PartialCases.h"
#include "WrappedFunctions.h"
#include <zToolsO/RaiiHelpers.h>
#include <zFormO/FormFile.h>
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/CsDriver.h>
#include <zIssaLib/FlowCore.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/CoreEntryPage.h>
#include <zEntryO/Runaple.h>
#include <engine/Entdrv.h>


// --------------------------------------------------------------------------
// The end of a group
//
// Before the engine ends a group it can do with the current field what the
// Enter key does: check the value and run the procedures after the field. Who
// asks for the end of the group says whether it is wanted. CSEntry on Windows
// wants it when the operator has changed the field and not left it yet
// (CEntryrunView::ChkPProcReq in cspro/CSEntry/RunView.cpp). The portable
// interface wants it for every field that has a value, which is not the same:
// it is also asked when an operator goes through a case that is complete.
//
// The engine remembers the wish until the next end of a group that somebody
// asks for (CsDriver::AtEndGroup_SetEnterField), and also applies it when it
// ends a group by itself: behind the last line of a stored case, or when a
// field says how many lines there are. The field is then one of a line that
// does not exist. A number is blank there, so it is out of range, and the
// operator is sent back to it, where the engine ends the group by itself, and
// so on: one message after the other, and no way out but to close the page.
//
// So the wish is taken back as soon as the request that it belongs to is being
// carried out (CsDriver::SolveInterEndGroup reads it and then looks for the
// group of the field, with CFlowCore::GetAtomGroupInfo), and at the latest when
// the command has come to its end. The linker puts the function below in the
// place of that one (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp
// explains how that works and when a function must not be replaced like this).
//
//
// The end of a level
//
// Here, too, the portable interface wants the check for a field that has a
// value. One that has just been cleared is not checked, and the case is stored
// without a value that it has to have. CSEntry on Windows asks the same
// question as for a group. And at the root of a case that has more than one
// level, where the interface does nothing, the end of the level is the end of
// the case (CMainFrame::OnNextLevel in cspro/CSEntry/MainFrm.cpp).
// --------------------------------------------------------------------------

int RealGetAtomGroupInfo(CFlowCore* flow_core, CFlowAtom* atom, int* item_symbol)
    __asm__("__real__ZN9CFlowCore16GetAtomGroupInfoEP9CFlowAtomPi");

int WrapGetAtomGroupInfo(CFlowCore* flow_core, CFlowAtom* atom, int* item_symbol)
    __asm__("__wrap__ZN9CFlowCore16GetAtomGroupInfoEP9CFlowAtomPi");


namespace
{
    // the driver that has been asked to end a group, until it carries out the request
    CsDriver* DriverToEndGroup = nullptr;


    void ForgetFieldChanged(CsDriver& driver)
    {
        driver.AtEndGroup_SetEnterField(false);
        DriverToEndGroup = nullptr;
    }


    // whether the current occurrence of a group has a value in a field other than those that count by themselves
    bool HasEnteredData(CRunAplEntry& run_apl, const CDEGroup& group)
    {
        for( int i = 0; i < group.GetNumItems(); ++i )
        {
            const CDEItemBase* const item = group.GetItem(i);

            if( item == nullptr || !item->isA(CDEFormBase::Field) )
                continue;

            const CDEField& field = *static_cast<const CDEField*>(item);

            if( !field.IsSequential() && field.GetDictItem() != nullptr &&
                !SO::IsBlank(run_apl.GetVal(field.GetDictItem()->GetSymbol(), group.GetCurOccurrence())) )
            {
                return true;
            }
        }

        return false;
    }


    // whether nothing can come after the current occurrence of the group, so that its end is the end of the group:
    // the group does not repeat, or has no more occurrences, or the case is a stored one (CEntryrunView::OnSlashKey)
    bool IsLastOccurrence(const CRunAplEntry& run_apl, const CDEGroup& group)
    {
        const int occurrence = group.GetCurOccurrence();

        return ( group.GetMaxLoopOccs() == occurrence ||
                 ( run_apl.InModifyMode() && ( group.GetDataOccs() == 1 || group.GetDataOccs() == occurrence ) ) );
    }
}


int WrapGetAtomGroupInfo(CFlowCore* const flow_core, CFlowAtom* const atom, int* const item_symbol)
{
    if( DriverToEndGroup != nullptr && DriverToEndGroup->GetRequestNature() == CsDriver::InterEndGroup )
        ForgetFieldChanged(*DriverToEndGroup);

    return RealGetAtomGroupInfo(flow_core, atom, item_symbol);
}


CDEItemBase* EndGroupForOperator(CoreEntryEngineInterface& engine, bool field_changed)
{
    CRunAplEntry& run_apl = *engine.GetRunAplEntry();
    const CDEGroup& group = *engine.GetCurrentEntryPage()->GetField()->GetParent();

    // An occurrence that has nothing but the numbers that the engine gave it is removed when new data is entered
    // (CEntryrunView::OnEndgrp). The interface does the same, but takes everything in the group for a field, also a
    // block.
    if( PartialCases::IsNewData(run_apl) && group.GetMaxLoopOccs() > 1 && !HasEnteredData(run_apl, group) )
    {
        const OccurrenceChange occurrence_change(OccurrenceChange::Type::Delete);
        engine.DeleteOcc();
        field_changed = false;
    }

    CsDriver& driver = *run_apl.GetEntryDriver()->GetCsDriver();

    DriverToEndGroup = &driver;
    const RAII::RunOnDestruction forget_field_changed([&]() { ForgetFieldChanged(driver); });

    return run_apl.EndGroup(field_changed);
}


CDEItemBase* EndOccurrenceForOperator(CoreEntryEngineInterface& engine, const bool field_changed)
{
    CRunAplEntry& run_apl = *engine.GetRunAplEntry();

    return IsLastOccurrence(run_apl, *engine.GetCurrentEntryPage()->GetField()->GetParent()) ? EndGroupForOperator(engine, field_changed) :
                                                                                               run_apl.EndGroupOcc(field_changed);
}


CDEItemBase* EndLevelForOperator(CoreEntryEngineInterface& engine, const bool field_changed)
{
    CRunAplEntry& run_apl = *engine.GetRunAplEntry();
    const int level = run_apl.GetCurrentLevel();

    // (level 1 is also the level of a form file that logic enters while a case of a lower level is open)
    if( level <= 1 || level == run_apl.GetCaseRootLevel() )
        return EndLevelOccurrenceForOperator(engine, field_changed);

    return run_apl.EndLevel(field_changed, false, level - 1, true);
}


CDEItemBase* EndLevelOccurrenceForOperator(CoreEntryEngineInterface& engine, const bool field_changed)
{
    CRunAplEntry& run_apl = *engine.GetRunAplEntry();

    // The engine does not end a level in a system-controlled application, it says so in a message. The portable
    // interface goes through the rest of the case instead, and so do we: every field is checked on the way.
    return run_apl.IsPathOn() ? run_apl.AdvanceToEnd(false, FALSE) :
                                run_apl.EndLevel(field_changed, false, run_apl.GetCurrentLevel(), true);
}


KEEP_WRAPPED(RealGetAtomGroupInfo)
