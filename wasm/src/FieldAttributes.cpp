#include "StdAfx.h"
#include "WrappedFunctions.h"
#include <zFormO/FormFile.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>


// --------------------------------------------------------------------------
// set attributes(<fields>) return, autoskip, protect, hidden, visible, native
//
// The engine notes what logic asks for in the variable, and leaves the rest to
// the window of CSEntry on Windows: it sends a message, and the window puts
// the attribute into the field of the form (CMainFrame::OnFieldBehavior and
// OnFieldVisibility in cspro/CSEntry/MainFrm.cpp). The field of the form is
// what everything looks at that enters or shows it, and here it is what the
// page is told about (EngineJson.cpp). Without that window it would stay as it
// was designed: a password would be readable, and the cursor would leave a
// field that is to be ended with the Enter key after its last digit.
//
// So these two functions of the engine do here what the window does there. The
// linker puts them in the place of the engine's own (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works and when a
// function must not be replaced in this way).
// --------------------------------------------------------------------------

// CIntDriver::frm_varpause: return, autoskip, protect
int RealSetFieldBehavior(CIntDriver* int_driver, int variable_symbol, FieldBehavior behavior)
    __asm__("__real__ZN10CIntDriver12frm_varpauseEi13FieldBehavior");

int WrapSetFieldBehavior(CIntDriver* int_driver, int variable_symbol, FieldBehavior behavior)
    __asm__("__wrap__ZN10CIntDriver12frm_varpauseEi13FieldBehavior");

// CIntDriver::frm_varvisible: hidden, visible
int RealSetFieldVisible(CIntDriver* int_driver, int variable_symbol, bool visible)
    __asm__("__real__ZN10CIntDriver14frm_varvisibleEib");

int WrapSetFieldVisible(CIntDriver* int_driver, int variable_symbol, bool visible)
    __asm__("__wrap__ZN10CIntDriver14frm_varvisibleEib");


namespace
{
    // the field of the form that a variable is entered in (not the mirrors of the field, as on Windows)
    CDEField* GetFormField(CIntDriver& int_driver, const int variable_symbol)
    {
        return int_driver.GetCDEFieldFromVART(assert_cast<VART*>(&int_driver.GetEngineData().symbol_table.GetAt(variable_symbol)));
    }
}


int WrapSetFieldBehavior(CIntDriver* const int_driver, const int variable_symbol, const FieldBehavior behavior)
{
    const int result = RealSetFieldBehavior(int_driver, variable_symbol, behavior);

    CDEField* const form_field = GetFormField(*int_driver, variable_symbol);

    // (the engine's function has set, or removed, the protection itself)
    if( form_field != nullptr && behavior != AsProtected )
        form_field->IsEnterKeyRequired(behavior == AsEnter);

    return result;
}


int WrapSetFieldVisible(CIntDriver* const int_driver, const int variable_symbol, const bool visible)
{
    const int result = RealSetFieldVisible(int_driver, variable_symbol, visible);

    CDEField* const form_field = GetFormField(*int_driver, variable_symbol);

    if( form_field != nullptr )
        form_field->IsHidden(!visible);

    return result;
}


KEEP_WRAPPED(RealSetFieldBehavior)
KEEP_WRAPPED(RealSetFieldVisible)
