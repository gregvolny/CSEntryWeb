#pragma once

class CoreEntryEngineInterface;
class CRunAplEntry;


// --------------------------------------------------------------------------
// Cases that are saved before they are complete (PartialCases.cpp)
// --------------------------------------------------------------------------

namespace PartialCases
{
    // Saves the case that is being entered as far as it is, and returns whether that was possible. The operator is told so,
    // but logic only when it was not.
    bool Save(CoreEntryEngineInterface& engine, bool clear_skipped = false, bool from_logic = false);

    // Whether the data of the case is new: the case is being added, or was when it was saved, and has never been complete.
    // (CRunAplEntry::InAddMode says whether the case is being added as the operator sees it.)
    bool IsNewData(const CRunAplEntry& run_apl);
}
