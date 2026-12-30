#include "StdAfx.h"
#include "WrappedFunctions.h"
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/CFlAdmin.h>
#include <engine/Entdrv.h>


// --------------------------------------------------------------------------
// The end of a form that logic has entered
//
// Logic can enter the forms of another dictionary (with "enter"). A driver of
// their own goes through them, and that of the application waits until it has
// come to their end.
//
// "Advance to End" tells the driver to go to the end of the case, and so does
// "End Level Occurrence" where the application leads. The driver goes on until
// it comes to another node, or to the level above the case
// (CsDriver::SearchingTargetNode in cspro/zIssaLib/CsDriver.cpp). In an entered
// form there is neither. When all of its fields were filled, the driver looked
// for them behind the last field again and again, and never came back. CSEntry
// on Windows uses the same code, and does not answer any more either.
//
// So when the form comes to its end, the driver that goes on then has to look
// for the end of the case. The linker puts the function below in the place of
// the engine's own (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp
// explains how that works).
// --------------------------------------------------------------------------

// CFlAdmin::DisableFlow
bool RealDisableFlow(CFlAdmin* flow_administrator, int flow_symbol, bool exit_through_tail)
    __asm__("__real__ZN8CFlAdmin11DisableFlowEib");

bool WrapDisableFlow(CFlAdmin* flow_administrator, int flow_symbol, bool exit_through_tail)
    __asm__("__wrap__ZN8CFlAdmin11DisableFlowEib");


namespace
{
    // a way to the node that the driver looks for, which is private: the compiler does not look at that in an explicit instantiation
    struct GetTargetNodeTag
    {
        using type = int (CsDriver::*)() const;
        friend type GetMemberFunction(GetTargetNodeTag);
    };

    template<typename Tag, typename Tag::type member_function>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return member_function; }
    };

    template struct MemberFunctionAccessor<GetTargetNodeTag, &CsDriver::GetTargetNode>;
}


bool WrapDisableFlow(CFlAdmin* const flow_administrator, const int flow_symbol, const bool exit_through_tail)
{
    CsDriver& driver = *flow_administrator->GetCsDriver();
    const bool goes_to_end_of_case = ( ( driver.*GetMemberFunction(GetTargetNodeTag()) )() != CEntryDriver::NodeAdvanceNone );

    driver.SetTargetNode(CEntryDriver::NodeAdvanceNone);

    const bool disabled = RealDisableFlow(flow_administrator, flow_symbol, exit_through_tail);

    // (a form can also be left by its beginning)
    if( goes_to_end_of_case && exit_through_tail )
        flow_administrator->GetCsDriver()->SetTargetNode(CEntryDriver::NodeAdvanceToEndOfCase);

    return disabled;
}


KEEP_WRAPPED(RealDisableFlow)
