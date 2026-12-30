#pragma once

#include <zLogicO/SymbolTable.h>
#include <zIssaLib/GroupT.h>


// --------------------------------------------------------------------------
// The groups in the occurrences of a group that repeats on a form
// (InnerGroups.cpp).
// --------------------------------------------------------------------------

// Whether the group repeats on one of the forms, and the engine has begun to go through them; before that, while it loads
// the application, the values of the fields have no place yet.
bool RepeatsOnForm(const GROUPT& group);

// Gives the groups within the group the numbers that they have in its current occurrence: the occurrences have been moved.
void CountInnerGroups(const GROUPT& group);

// Logic has deleted an occurrence of the group, and the case is in the one with this number (from 1). The engine says next which
// one is the current one: it is this one.
void KeepOccurrenceOfCase(GROUPT& group, int occurrence);

// The operator has entered a value in the field: the occurrences in which it is count now.
void CountEnteredOccurrences(VART& vart);
