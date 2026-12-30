#pragma once

#include <zLogicO/SymbolTable.h>
#include <zIssaLib/GroupT.h>
#include <functional>


// --------------------------------------------------------------------------
// What is in an occurrence of a group. The index begins at 0; it also says in
// which occurrences the groups around this one are.
// --------------------------------------------------------------------------

// The index of an occurrence whose number (from 1) is given, in the current occurrences of the groups around this one.
CNDIndexes GetIndexOfOccurrence(const GROUPT& group, int occurrence);

// The place of a field in the case: the numbers in it begin at 1, and 0 means that the field does not repeat in this way.
C3DObject GetPlaceOfField(const VART& vart, const CNDIndexes& index);

// Goes through the fields of the occurrence, also those in the groups within it, until the function returns true;
// returns whether it did.
bool FindField(const GROUPT& group, const CNDIndexes& index, const std::function<bool(const VART& vart, const CNDIndexes& index)>& function);

// whether a field has a value
bool IsFilled(const GROUPT& group, const VART& vart, const CNDIndexes& index);

// whether one of the fields has a value
bool HasValue(const GROUPT& group, const CNDIndexes& index);

// whether one of the fields that the operator can enter has a value
bool HasEnteredValue(const GROUPT& group, const CNDIndexes& index);

// whether one of the fields that the case has come to has a value (logic can fill in others in advance)
bool HasVisitedValue(const GROUPT& group, const CNDIndexes& index);
