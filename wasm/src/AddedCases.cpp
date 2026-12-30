#include "StdAfx.h"
#include "AddedCases.h"
#include "WrappedFunctions.h"
#include <zToolsO/RaiiHelpers.h>
#include <zAppO/PFF.h>
#include <zBridgeO/NPff.h>
#include <zLogicO/SymbolTable.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zIssaLib/CsDriver.h>
#include <engine/Entdrv.h>
#include <engine/ParadataDriver.h>


// --------------------------------------------------------------------------
// Adding one case after the other
//
// When a case has been added, CSEntry on Windows goes on with the next one,
// unless the PFF says that it does not (AutoAdd=No). All these cases are added
// in one session: the engine goes from the end of one to the first field of the
// next (CsDriver::LevelEpilogue in cspro/zIssaLib/CsDriver.cpp). The procedures
// of the application itself (those of its form file, PROC …_FF) are around the
// session, and not around each case: what logic asks or reads there is there
// for all of them, and what it does at the end (starting another application,
// for example) is for the end of a case that was modified.
//
// The interface for portable platforms adds one case for each time that it is
// started, and turns the setting of the PFF off
// (CoreEntryEngineInterface::InitApplication): on a phone there is a button for
// a new case. With a page that starts the next case itself, each case is a
// session of its own. Logic then asks at every case what it wants to know once,
// a counter that it sets to 0 before the first case is 0 before every one, and
// after the first case another application is started.
//
// So the engine gets the setting back when it has loaded the application, and
// goes on by itself. The page learns from the number of the cases that another
// one has begun.
//
// Some applications complete a case without asking for anything. The engine
// would add one after the other then, for ever, and nothing else would go on in
// the page. So there is a limit to how many can follow each other in one
// command of the operator.
//
// The engine tells its log when a case begins, whether there is a log or not
// (EngineParadataDriver::LogEngineEvent). The linker puts the functions below in
// the place of that one and of the one that ends a node (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works). They also
// repair three things that the engine gets wrong when it goes on by itself:
//
// - It tells the log at the end of each node that the case has ended and that
//   another one has begun, also when the node is one of a lower level and the
//   case goes on.
//
// - What logic or the operator have asked for on the way to the end of a case
//   (going to its end, or to a field that was then skipped) was still asked for in
//   the next one: it began with "Out of range" at its first field, or behind it.
//
// - When an occurrence of a lower level is left with "End Level", the engine
//   drops it, but does not clear its fields: the first one of the next case had
//   all of its values.
// --------------------------------------------------------------------------

void RealLogEngineEvent(EngineParadataDriver* paradata_driver, ParadataEngineEvent engine_event)
    __asm__("__real__ZN20EngineParadataDriver14LogEngineEventE19ParadataEngineEvent");

void WrapLogEngineEvent(EngineParadataDriver* paradata_driver, ParadataEngineEvent engine_event)
    __asm__("__wrap__ZN20EngineParadataDriver14LogEngineEventE19ParadataEngineEvent");

bool RealLevelEpilogue(CsDriver* driver, int level, bool request_posted)
    __asm__("__real__ZN8CsDriver13LevelEpilogueEib");

bool WrapLevelEpilogue(CsDriver* driver, int level, bool request_posted)
    __asm__("__wrap__ZN8CsDriver13LevelEpilogueEib");


namespace
{
    // how many cases the engine can begin in one command
    constexpr int MaxCasesOfCommand = 20;

    CoreEntryEngineInterface* EngineInterface = nullptr;
    int StartedCases = 0;
    int StartedCasesOfCommand = 0;
    bool LimitIsReached = false;

    // the driver of the flow, while a node comes to its end
    CsDriver* DriverAtEndOfNode = nullptr;


    // ways to the function that forgets where "advance" wanted to go, and to those that clear a level, which are private: the
    // compiler does not look at that in an explicit instantiation
    struct KillPendingAdvancesTag
    {
        using type = void (CsDriver::*)();
        friend type GetMemberFunction(KillPendingAdvancesTag);
    };

    struct LevelCleanDataTag
    {
        using type = bool (CsDriver::*)(int);
        friend type GetMemberFunction(LevelCleanDataTag);
    };

    struct LevelCleanColorsTag
    {
        using type = bool (CsDriver::*)(int);
        friend type GetMemberFunction(LevelCleanColorsTag);
    };

    template<typename Tag, typename Tag::type member_function>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return member_function; }
    };

    template struct MemberFunctionAccessor<KillPendingAdvancesTag, &CsDriver::KillPendingAdvances>;
    template struct MemberFunctionAccessor<LevelCleanDataTag, &CsDriver::LevelCleanData>;
    template struct MemberFunctionAccessor<LevelCleanColorsTag, &CsDriver::LevelCleanColors>;


    void OnCaseStart()
    {
        ++StartedCases;

        // what was asked for was for the case before
        if( DriverAtEndOfNode != nullptr )
        {
            DriverAtEndOfNode->SetTargetNode(CEntryDriver::NodeAdvanceNone);
            ( DriverAtEndOfNode->*GetMemberFunction(KillPendingAdvancesTag()) )();

            for( int level = DriverAtEndOfNode->GetRootLevel() + 1; level <= DriverAtEndOfNode->GetLastLevel(); ++level )
            {
                ( DriverAtEndOfNode->*GetMemberFunction(LevelCleanDataTag()) )(level);
                ( DriverAtEndOfNode->*GetMemberFunction(LevelCleanColorsTag()) )(level);
            }
        }

        if( EngineInterface == nullptr )
            return;

        // nothing has been entered in this case (CoreEntryEngineInterface::Start says so for a case that it starts)
        EngineInterface->SetCaseModified(false);

        // (this one is the last)
        if( ++StartedCasesOfCommand >= MaxCasesOfCommand && EngineInterface->GetPifFile()->GetAutoAddFlag() )
        {
            EngineInterface->GetPifFile()->SetAutoAddFlag(false);
            LimitIsReached = true;
        }
    }
}


void AddedCases::SetApplication(CoreEntryEngineInterface* const engine, const bool goes_on)
{
    EngineInterface = engine;
    StartedCases = 0;
    LimitIsReached = false;

    if( engine != nullptr )
        engine->GetPifFile()->SetAutoAddFlag(goes_on);
}


int AddedCases::GetNumberOfStartedCases()
{
    return StartedCases;
}


void AddedCases::BeginCommand()
{
    StartedCasesOfCommand = 0;

    if( LimitIsReached )
    {
        EngineInterface->GetPifFile()->SetAutoAddFlag(true);
        LimitIsReached = false;
    }
}


AddedCases::NoOtherCase::NoOtherCase()
    :   m_goes_on(EngineInterface != nullptr && EngineInterface->GetPifFile()->GetAutoAddFlag())
{
    if( m_goes_on )
        EngineInterface->GetPifFile()->SetAutoAddFlag(false);
}


AddedCases::NoOtherCase::~NoOtherCase()
{
    if( m_goes_on && EngineInterface != nullptr )
        EngineInterface->GetPifFile()->SetAutoAddFlag(true);
}


bool WrapLevelEpilogue(CsDriver* const driver, const int level, const bool request_posted)
{
    const RAII::SetValueAndRestoreOnDestruction driver_modifier(DriverAtEndOfNode, driver);

    return RealLevelEpilogue(driver, level, request_posted);
}


void WrapLogEngineEvent(EngineParadataDriver* const paradata_driver, const ParadataEngineEvent engine_event)
{
    // (only the end of its root is the end of the case)
    if( DriverAtEndOfNode != nullptr && DriverAtEndOfNode->m_pEntryDriver->GetActiveLevel() != DriverAtEndOfNode->GetRootLevel() )
        return;

    RealLogEngineEvent(paradata_driver, engine_event);

    if( engine_event == ParadataEngineEvent::CaseStart )
        OnCaseStart();
}


KEEP_WRAPPED(RealLogEngineEvent)
KEEP_WRAPPED(RealLevelEpilogue)
