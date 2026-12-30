#pragma once


// --------------------------------------------------------------------------
// As long as an object of this class exists, the engine inserts, deletes or
// sorts the occurrences of a group for the operator (OccurrenceChanges.cpp).
// --------------------------------------------------------------------------

class OccurrenceChange
{
public:
    enum class Type { Insert, InsertAfter, Delete, Sort };

    explicit OccurrenceChange(Type type);
    ~OccurrenceChange();

    OccurrenceChange(const OccurrenceChange&) = delete;
    OccurrenceChange& operator=(const OccurrenceChange&) = delete;
};
