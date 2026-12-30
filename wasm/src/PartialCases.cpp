#include "StdAfx.h"
#include "PartialCases.h"
#include "WrappedFunctions.h"
#include <zLogicO/SymbolTable.h>
#include <zMessageO/Messages.h>
#include <zPlatformO/PlatformInterface.h>
#include <engine/RunModes.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/Runaple.h>
#include <engine/Entdrv.h>


// --------------------------------------------------------------------------
// Cases that are saved before they are complete
//
// Two things are not as in CSEntry on Windows when the engine is used through
// the interface for portable platforms:
//
//   - When such a case is opened again, the operator is asked whether to go to
//     the place where it was left. After a "No" the case begins at its first
//     field, with all that has been entered. From then on CSEntry on Windows
//     treats it as a complete case that is modified
//     (CMainFrame::PostCaseLoadingStartActions in cspro/CSEntry/MainFrm.cpp).
//     So an operator who stops can also go to the end of the case. The functions
//     of the engine that say what is being done with a case
//     (CRunAplEntry::InAddMode and InModifyMode) only look at how it was saved,
//     and the interface asks them what to offer.
//
//     (There is one question for which CSEntry on Windows uses these functions
//     as well: whether "End Group" removes an empty line. IsNewData is for that.)
//
//   - In an occurrence of a lower level, the interface saves the case only when
//     the identification of this occurrence has been entered. The one of the
//     case has been by then, and CSEntry on Windows saves it
//     (CMainFrame::OnUpdatePartialSaveCase). That is also where logic can ask
//     for it, and the menu offers it.
//
// The linker puts the functions below in the place of the engine's own
// (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains how that
// works and when a function must not be replaced in this way).
// --------------------------------------------------------------------------

// CRunAplEntry::ProcessModify, of the functions with this name the one that the interface uses
bool RealProcessModify(CRunAplEntry* run_apl, double position_in_repository, bool* moved, PartialSaveMode* partial_save_mode, CDEItemBase** item)
    __asm__("__real__ZN12CRunAplEntry13ProcessModifyEdPbP15PartialSaveModePP11CDEItemBase");

bool WrapProcessModify(CRunAplEntry* run_apl, double position_in_repository, bool* moved, PartialSaveMode* partial_save_mode, CDEItemBase** item)
    __asm__("__wrap__ZN12CRunAplEntry13ProcessModifyEdPbP15PartialSaveModePP11CDEItemBase");

// CRunAplEntry::InAddMode and InModifyMode
bool RealInAddMode(const CRunAplEntry* run_apl) __asm__("__real__ZNK12CRunAplEntry9InAddModeEv");
bool WrapInAddMode(const CRunAplEntry* run_apl) __asm__("__wrap__ZNK12CRunAplEntry9InAddModeEv");

bool RealInModifyMode(const CRunAplEntry* run_apl) __asm__("__real__ZNK12CRunAplEntry12InModifyModeEv");
bool WrapInModifyMode(const CRunAplEntry* run_apl) __asm__("__wrap__ZNK12CRunAplEntry12InModifyModeEv");


namespace
{
    // whether the case that was opened last began at its first field, and not where it was left
    bool BeganAtFirstField = false;


    bool IsModifiedFromFirstField(const CRunAplEntry& run_apl)
    {
        return ( BeganAtFirstField && run_apl.GetAppMode() == CRUNAPL_MODIFY );
    }
}


bool WrapProcessModify(CRunAplEntry* const run_apl, const double position_in_repository, bool* const moved, PartialSaveMode* const partial_save_mode, CDEItemBase** const item)
{
    BeganAtFirstField = false;

    const bool opened = RealProcessModify(run_apl, position_in_repository, moved, partial_save_mode, item);

    // (the mode is only given back when the case goes on where it was left)
    BeganAtFirstField = ( opened && *partial_save_mode == PartialSaveMode::None );

    return opened;
}


bool WrapInAddMode(const CRunAplEntry* const run_apl)
{
    return ( RealInAddMode(run_apl) && !IsModifiedFromFirstField(*run_apl) );
}


bool WrapInModifyMode(const CRunAplEntry* const run_apl)
{
    return ( RealInModifyMode(run_apl) || IsModifiedFromFirstField(*run_apl) );
}


bool PartialCases::IsNewData(const CRunAplEntry& run_apl)
{
    return RealInAddMode(&run_apl);
}


bool PartialCases::Save(CoreEntryEngineInterface& engine, const bool clear_skipped/* = false*/, const bool from_logic/* = false*/)
{
    CRunAplEntry& run_apl = *engine.GetRunAplEntry();
    const int level = run_apl.GetCurrentLevel();

    if( level <= run_apl.GetCaseRootLevel() || run_apl.QidReady(level) )
        return engine.PartialSave(clear_skipped, from_logic);

    // the rest is what CoreEntryEngineInterface::PartialSave does
    const APP_MODE mode = ( run_apl.GetAppMode() == CRUNAPL_ADD )    ? ADD_MODE :
                          ( run_apl.GetAppMode() == CRUNAPL_MODIFY ) ? MODIFY_MODE :
                                                                       VERIFY_MODE;

    const bool saved = run_apl.PartialSaveCase(mode, clear_skipped);

    if( saved )
        engine.SetCaseModified(false);

    if( !saved || !from_logic )
    {
        PlatformInterface::GetInstance()->GetApplicationInterface()->ShowModalDialog(
            MGF::GetMessageText(MGF::PartialSaveTitle).GetString(),
            MGF::GetMessageText(saved ? MGF::PartialSaveSuccess : MGF::PartialSaveFailure).GetString(), MB_OK);
    }

    return saved;
}


KEEP_WRAPPED(RealProcessModify)
KEEP_WRAPPED(RealInAddMode)
KEEP_WRAPPED(RealInModifyMode)
