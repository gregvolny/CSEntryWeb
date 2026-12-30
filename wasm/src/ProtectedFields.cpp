#include "StdAfx.h"
#include "ProtectedFields.h"
#include "PlaceOfCase.h"
#include "WrappedFunctions.h"
#include <zToolsO/RaiiHelpers.h>
#include <zFormO/FormFile.h>
#include <zCaseO/CaseItemReference.h>
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/CsDriver.h>
#include <zEntryO/Runaple.h>
#include <engine/Entdrv.h>
#include <engine/Entifaz.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>
#include <engine/VarX.h>


// --------------------------------------------------------------------------
// Protected fields that have no value yet
//
// The value of a protected field comes from logic, or from the engine when the
// field is a number that counts by itself. When the engine comes by such a
// field and there is no valid value in it, it takes that for a mistake of the
// application and ends the program (CsDriver::AcceptFieldValue in
// cspro/zIssaLib/CsDriver.cpp, the messages 1010 and 1011). Everything that has
// been entered in the case since it was last saved is lost then.
//
// An operator gets there without any mistake of the application:
//
//   - The operator controls the application, and leaves out the field that the
//     value is computed from. A click on the computed field is enough.
//
//   - The operator has gone past a roster and clicks on the number of a line
//     that is still empty, or asks for it by name. (CSEntry on Windows does
//     nothing at a click on a protected field of a roster for this reason: see
//     CDEGrid in cspro/CSEntry/DEGrid.cpp.)
//
// In these cases the engine goes on to the next field, as it does when there is
// a value, and a line that does not exist is treated as with any other field of
// the roster: the engine goes to the last line that does. A value that is there
// and not valid, and a blank one that the engine comes to by itself in a
// system-controlled application, still end the program, as in CSEntry.
//
//   - The operator adds a line to a stored case, and the number of the line is
//     protected and counts by itself. The engine gives these numbers only while
//     a case is new (CsDriver::ProcessSequentialFld).
//
// Here the line gets the number that it would have in a new case, in every
// application.
//
// The engine asks VARX::InRange whether the value is valid. The linker puts the
// function below in its place (-Wl,--wrap in CMakeLists.txt;
// WebActionReplacements.cpp explains how that works and when a function must
// not be replaced in this way).
// --------------------------------------------------------------------------

bool RealInRange(const VARX* varx, const CNDIndexes* index)
    __asm__("__real__ZNK4VARX7InRangeEPK10C3DIndexes");

bool WrapInRange(const VARX* varx, const CNDIndexes* index)
    __asm__("__wrap__ZNK4VARX7InRangeEPK10C3DIndexes");


namespace
{
    // whether the engine is going back to a field that the operator has asked for
    bool GoingBack = false;


    // the field with its indexes, as CEntryIFaz::C_MoveToField completes them
    C3DObject CompleteIndexes(VART& vart, const C3DObject& field)
    {
        if( !field.isUsingOnlyOneDimension() )
            return field;

        CNDIndexes zero_based_index(ZERO_BASED);
        vart.GetVarX()->BuildIntParentIndexes(zero_based_index, std::max(field.getIndexValue(0), 1));

        C3DObject complete_field(field.GetSymbol());

        for( int i = 0; i < vart.GetNumDim(); ++i )
        {
            const CDimension::VDimType type = vart.GetDimType(i);
            complete_field.setIndexValue(type, zero_based_index.getIndexValue(type) + 1);
        }

        return complete_field;
    }


    bool OccurrenceExists(const VART& vart, const CDEGroup& group, const C3DObject& field)
    {
        if( vart.GetNumDim() == 0 || group.GetMaxLoopOccs() <= 1 )
            return true;

        const int occurrence = field.getIndexValue(vart.GetDimType(vart.GetNumDim() - 1));

        return ( occurrence <= std::max({ group.GetTotalOccs(), group.GetDataOccs(), group.GetCurOccurrence() }) );
    }


    // Gives a line that has no number the next one, if the field is a number that counts by itself, and the number is
    // valid: one more than the line before has. (The rule is the one of CsDriver::ProcessSequentialFld.)
    bool GiveLineNumber(VARX& varx, const CNDIndexes& index)
    {
        VART& vart = *varx.GetVarT();

        if( !vart.IsSequential() || !vart.IsNumeric() || vart.GetNumDim() == 0 || vart.GetOwnerGPT()->GetCDEGroup()->GetMaxLoopOccs() <= 1 )
            return false;

        const CDimension::VDimType line = vart.GetDimType(vart.GetNumDim() - 1);
        int number = index.getIndexValue(line) + 1;

        if( number > 1 )
        {
            CNDIndexes previous_index(index);
            previous_index.setIndexValue(line, number - 2);

            const int previous_number = std::atoi(UTF8_TODO::GetUtf8(varx.GetValue(previous_index)).c_str());

            if( previous_number != 0 )
                number = previous_number + 1;
        }

        std::string text = IntToString(number);
        const size_t length = static_cast<size_t>(vart.GetLength());

        if( text.length() > length )
            return false;

        text.insert(0, length - text.length(), ' ');
        varx.SetValue(index, UTF8_TODO::GetCString(text));

        if( RealInRange(&varx, &index) )
            return true;

        varx.SetValue(index, UTF8_TODO::GetCString(std::string(length, ' ')));

        return false;
    }


    // the first field of a group that the operator enters, or 0
    int GetFirstEnteredField(const CDEGroup& group, const Logic::SymbolTable& symbol_table)
    {
        for( int i = 0; i < group.GetNumItems(); ++i )
        {
            const CDEItemBase* const item = group.GetItem(i);

            if( !item->isA(CDEFormBase::eItemType::Field) )
                continue;

            const CDEField& form_field = static_cast<const CDEField&>(*item);

            if( form_field.IsMirror() || form_field.GetDictItem() == nullptr )
                continue;

            const int symbol = form_field.GetDictItem()->GetSymbol();

            if( symbol > 0 && !assert_cast<const VART&>(symbol_table.GetAt(symbol)).IsProtected() )
                return symbol;
        }

        return 0;
    }


    VART& GetField(CRunAplEntry& run_apl, const int field_symbol)
    {
        const Logic::SymbolTable& symbol_table = run_apl.GetEntryDriver()->getEngineAreaPtr()->GetSymbolTable();

        if( field_symbol <= 0 || static_cast<size_t>(field_symbol) >= symbol_table.GetTableSize() ||
            !symbol_table.GetAt(field_symbol).IsA(SymbolType::Variable) )
        {
            throw CSProException("There is no field %d.", field_symbol);
        }

        return assert_cast<VART&>(symbol_table.GetAt(field_symbol));
    }
}


bool WrapInRange(const VARX* const varx, const CNDIndexes* const index)
{
    if( RealInRange(varx, index) )
        return true;

    VART& vart = *varx->GetVarT();

    if( index == nullptr || !vart.IsProtected() || !SO::IsBlank(UTF8_TODO::GetUtf8(varx->GetValue(*index))) )
        return false;

    return ( GiveLineNumber(*vart.GetVarX(), *index) || GoingBack || varx->m_pEngineDriver->m_EngineSettings.IsPathOff() );
}


void CheckFieldSymbol(CRunAplEntry& run_apl, const int field_symbol)
{
    GetField(run_apl, field_symbol);
}


CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, const int field_symbol, int occurrence)
{
    GetField(run_apl, field_symbol);

    if( occurrence <= 0 )
        occurrence = std::max(run_apl.GetEntryDriver()->GetEntryIFaz()->C_GetGroupOcc(field_symbol), 1);

    C3DObject field(field_symbol);
    field.useOnlyOneDimension(occurrence);

    return MoveToFieldForOperator(run_apl, field);
}


CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, C3DObject field)
{
    VART& vart = GetField(run_apl, field.GetSymbol());

    if( !vart.IsInAForm() )
        return run_apl.MoveToField(&field, true);

    C3DObject complete_field = CompleteIndexes(vart, field);
    CEntryDriver& entry_driver = *run_apl.GetEntryDriver();

    if( !vart.IsProtected() )
    {
        ClickOnLine click(*entry_driver.GetCsDriver(), vart, complete_field);

        return run_apl.MoveToField(( click.GetFirstField().GetSymbol() > 0 ) ? &click.GetFirstField() : &field, true);
    }

    // on the way forward the engine comes by the fields in between, or skips to the field
    if( entry_driver.GetCsDriver()->SearchTargetLocation(&complete_field) >= 0 )
        return run_apl.MoveToField(&field, true);

    const CDEGroup& group = *vart.GetOwnerGPT()->GetCDEGroup();

    if( !OccurrenceExists(vart, group, complete_field) )
    {
        const int entered_field = GetFirstEnteredField(group, entry_driver.getEngineAreaPtr()->GetSymbolTable());

        if( entered_field != 0 )
        {
            field.SetSymbol(entered_field);
            return MoveToFieldForOperator(run_apl, field);
        }
    }

    const RAII::SetValueAndRestoreOnDestruction<bool> going_back(GoingBack, true);

    return run_apl.MoveToField(&field, true);
}


CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, const CaseItemReference& field)
{
    return MoveToFieldForOperator(run_apl, *run_apl.GetEntryDriver()->m_pIntDriver->ConvertIndex(field));
}


KEEP_WRAPPED(RealInRange)
