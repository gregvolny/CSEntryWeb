#pragma once

#include <zLogicO/SymbolTable.h>
#include <zIssaLib/GroupT.h>


// --------------------------------------------------------------------------
// The occurrences of a group while they are being moved. An object of this
// class is made before the engine moves them. When it has done so, the function
// for what it did brings what the engine leaves behind to where the values are
// now (MovedOccurrences.cpp). While there is such an object, another one does
// nothing: it is made for a part of the same change.
// --------------------------------------------------------------------------

class MovedOccurrences
{
public:
    // (the index is the one of the change: it says in which occurrences the groups around this one are)
    MovedOccurrences(GROUPT& group, const CNDIndexes& index);
    ~MovedOccurrences();

    MovedOccurrences(const MovedOccurrences&) = delete;
    MovedOccurrences& operator=(const MovedOccurrences&) = delete;

    // One was inserted, or deleted, and those behind it have moved by one place. The numbers of the occurrences begin at 0;
    // the last one is that of the last place that the change has reached.
    void FollowInsertion(int occurrence, int last_occurrence);
    void FollowDeletion(int occurrence, int last_occurrence);

    // each occurrence, from the first one on, has the values of the one whose number is given for it
    void FollowExchange(int first_occurrence, const std::vector<int>& sources);

    // they were sorted: where each of them comes from is seen from its values
    void FollowSort();

private:
    struct Occurrence
    {
        // of its fields, also of those in the groups within it
        std::vector<TCHAR> values;
        std::vector<int> colors;
    };

    template<typename CF>
    void ForEachField(CF function) const;

    std::vector<Occurrence> ReadOccurrences() const;
    std::vector<int> GetUnmovedOccurrences() const;
    bool IsFieldOfCaseEntered() const;
    size_t CountPassedFields() const;
    void Follow(const std::vector<int>& sources);

private:
    GROUPT& m_group;
    CNDIndexes m_index;
    bool m_is_part_of_another;

    // as they were before the change; empty when there is nothing to do
    std::vector<Occurrence> m_occurrences;

    // where the case was before the change: whether the field had been entered already, and how many are before it
    bool m_is_field_of_case_entered = false;
    size_t m_passed_fields = 0;
};
