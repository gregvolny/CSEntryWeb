#pragma once

#include <zLogicO/SymbolTable.h>
#include <zIssaLib/GroupT.h>


// --------------------------------------------------------------------------
// Where the case is while logic deletes the occurrences of a group, and where
// it stops on its way back (PlaceOfCase.cpp). The numbers of the occurrences
// begin at 1.
// --------------------------------------------------------------------------

class CsDriver;

// the group in which the case is, or null
const GROUPT* GetGroupOfCase(const GROUPT& group);

// whether the first group is the second one, or one within it
bool IsWithin(const GROUPT* group, const GROUPT& outer_group);

// The occurrence of the group in which the case is. 0 means that it is in none of those that logic changes: these are in the
// current occurrences of the groups around this one.
int GetOccurrenceOfCase(const GROUPT& group);

// Logic has deleted an occurrence, and so many remain. When the one with the number of the case is none of them, or an empty one,
// the case gets another place. Returns the occurrence in which it is now.
int AdjustPlaceOfCase(const GROUPT& group, int occurrence_of_case, int deleted_occurrence, int remaining_occurrences);

// How often the case has got another place in this way: whoever runs a function of logic sees from that whether the page has
// to be shown again.
unsigned GetNumberOfAdjustedPlaces();

// whether the engine is on its way to the previous field, or back to the one on which the operator has clicked
bool IsOnWayBack(CsDriver& driver);

// The engine has come to this field on its way back, and is about to run its procedures. Whether the case stays there, or in this
// occurrence of its group.
bool IsEndOfWayBack(CsDriver& driver, VART& vart);

// The operator clicks on a field of a roster. When the engine has to go back to a line that the case has not come by, it is told to
// go to the first field of that line, and as long as this object exists, the way back can end there. (The field has the numbers of
// all the occurrences in which it is.)
class ClickOnLine
{
public:
    ClickOnLine(CsDriver& driver, const VART& vart, C3DObject field);
    ~ClickOnLine();

    ClickOnLine(const ClickOnLine&) = delete;
    ClickOnLine& operator=(const ClickOnLine&) = delete;

    // the first field of the line; without a symbol when the engine can go to the field of the click
    C3DObject& GetFirstField() { return m_first_field; }

private:
    CsDriver& m_driver;
    C3DObject m_first_field;

    // the field when it has got a mark for the time of the movement, or null
    const VART* m_marked_field;
    CNDIndexes m_index;
};
