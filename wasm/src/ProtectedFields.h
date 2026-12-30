#pragma once

#include <zIssaLib/CsKernel.h>

class CaseItemReference;
class CDEItemBase;
class CRunAplEntry;


// --------------------------------------------------------------------------
// CRunAplEntry::MoveToField for a field that the operator has asked for: with a
// click on it, by its name, or in the case tree or the list of the notes. The
// field can be a protected one that has no value yet (see ProtectedFields.cpp).
// --------------------------------------------------------------------------

// Throws a CSProException when no field has the symbol. A command asks this before the engine moves: an error in a
// movement cannot be recovered from (see Move in Bindings.cpp).
void CheckFieldSymbol(CRunAplEntry& run_apl, int field_symbol);

// (an occurrence of 0 or less: the current one)
CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, int field_symbol, int occurrence);

CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, C3DObject field);

CDEItemBase* MoveToFieldForOperator(CRunAplEntry& run_apl, const CaseItemReference& field);
