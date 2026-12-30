#include "StdAfx.h"
#include "WrappedFunctions.h"
#include <zFormO/FormFile.h>
#include <zFormO/Roster.h>
#include <zIssaLib/CFlow.h>
#include <zIssaLib/GroupT.h>
#include <engine/VarT.h>


// --------------------------------------------------------------------------
// setocclabel(<roster>(<occurrence>), <text>)
//
// What logic calls an occurrence is in two places: before the line of the
// roster, and in the dictionary, with the record or the item that the roster
// repeats. The engine puts both back when the next case begins, but it has
// remembered only the label of the dictionary (GROUPT::SaveOccLabel and
// ResetOccLabels in cspro/zIssaLib/GroupT.cpp):
//
//   - A line that had the number of the occurrence before it has nothing before
//     it from then on.
//   - When the language has changed in between, a line that shows the label of
//     the dictionary gets the one of the language of before.
//   - The labels of an item are written into those of its record.
//
// CSEntry on Windows does not show what is there after it has drawn the roster
// the first time; the page does (EngineJson.cpp).
//
// So these two functions also remember the text of the roster, take the labels
// of the dictionary in the language of now, and give the labels of an item back
// to the item. The linker puts them in the place of the engine's own
// (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains how that
// works and when a function must not be replaced in this way).
// --------------------------------------------------------------------------

void RealSaveOccLabel(GROUPT* group, int occurrence_index) __asm__("__real__ZN12CSymbolGroup12SaveOccLabelEi");
void WrapSaveOccLabel(GROUPT* group, int occurrence_index) __asm__("__wrap__ZN12CSymbolGroup12SaveOccLabelEi");

void RealResetOccLabels(GROUPT* group) __asm__("__real__ZN12CSymbolGroup14ResetOccLabelsEv");
void WrapResetOccLabels(GROUPT* group) __asm__("__wrap__ZN12CSymbolGroup14ResetOccLabelsEv");


namespace
{
    // a way to what the engine has remembered, which is private: the compiler does not look at that in an explicit instantiation
    struct SavedLabelsTag
    {
        using type = std::map<int, LabelSet> GROUPT::*;
        friend type GetDataMember(SavedLabelsTag);
    };

    template<typename Tag, typename Tag::type data_member>
    struct DataMemberAccessor
    {
        friend typename Tag::type GetDataMember(Tag) { return data_member; }
    };

    template struct DataMemberAccessor<SavedLabelsTag, &GROUPT::m_mapSavedOccLabels>;


    // Whether logic has changed the label of an occurrence since the case began.
    bool IsLabelChanged(const GROUPT& group, const int occurrence_index)
    {
        return ( group.*GetDataMember(SavedLabelsTag()) ).count(occurrence_index) != 0;
    }


    CDERoster* GetRoster(const GROUPT& group)
    {
        CDEGroup* const form_group = group.GetCDEGroup();

        return ( form_group != nullptr && form_group->GetItemType() == CDEFormBase::Roster ) ? static_cast<CDERoster*>(form_group) : nullptr;
    }


    // the item of the dictionary that the group repeats, or null
    CDictItem* GetRepeatedItem(const GROUPT& group)
    {
        const CDEGroup& form_group = *group.GetCDEGroup();

        if( form_group.GetRIType() != CDEFormBase::Item && form_group.GetRIType() != CDEFormBase::SubItem )
            return nullptr;

        const CDictItem* dict_item = nullptr;
        group.GetFlow()->GetFormFile()->GetDictionary()->LookupName(UTF8_TODO::GetUtf8(form_group.GetRepeatName()), nullptr, nullptr, &dict_item);

        // (the engine keeps what logic says in the dictionary of the application, too)
        return const_cast<CDictItem*>(dict_item);
    }


    // What stood before the lines of the rosters whose labels logic has changed. (What is left of an application that was
    // closed is not used: the engine has not remembered those lines for the group that has the same address now.)
    std::map<const GROUPT*, std::map<int, CString>> RosterTexts;
}


void WrapSaveOccLabel(GROUPT* const group, const int occurrence_index)
{
    CDERoster* const roster = GetRoster(*group);

    if( roster != nullptr && !IsLabelChanged(*group, occurrence_index) )
        RosterTexts[group].insert_or_assign(occurrence_index, roster->GetStubTextSet().GetText(occurrence_index).GetText());

    RealSaveOccLabel(group, occurrence_index);
}


void WrapResetOccLabels(GROUPT* const group)
{
    std::map<int, CString> texts;

    if( auto lookup = RosterTexts.find(group); lookup != RosterTexts.end() )
    {
        texts = std::move(lookup->second);
        RosterTexts.erase(lookup);
    }

    // (a copy: the engine forgets them)
    const std::map<int, LabelSet> saved_labels = group->*GetDataMember(SavedLabelsTag());

    if( saved_labels.empty() )
    {
        RealResetOccLabels(group);
        return;
    }

    if( CDictItem* const dict_item = GetRepeatedItem(*group); dict_item != nullptr )
    {
        const OccurrenceLabels record_labels = dict_item->GetRecord()->GetOccurrenceLabels();

        RealResetOccLabels(group);

        dict_item->GetRecord()->GetOccurrenceLabels() = record_labels;

        for( const auto& [occurrence_index, label_set] : saved_labels )
            dict_item->GetOccurrenceLabels().SetLabels(static_cast<size_t>(occurrence_index), label_set);
    }

    else
    {
        RealResetOccLabels(group);
    }

    CDERoster* const roster = GetRoster(*group);

    if( roster == nullptr )
        return;

    if( roster->GetUseOccurrenceLabels() )
    {
        roster->RefreshStubsFromOccurrenceLabels(*group->GetFlow()->GetFormFile());
        return;
    }

    for( const auto& [occurrence_index, text] : texts )
    {
        if( saved_labels.count(occurrence_index) != 0 )
            roster->GetStubTextSet().GetText(occurrence_index).SetText(text);
    }
}


KEEP_WRAPPED(RealSaveOccLabel)
KEEP_WRAPPED(RealResetOccLabels)
