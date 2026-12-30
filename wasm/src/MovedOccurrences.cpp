#include "StdAfx.h"
#include "MovedOccurrences.h"
#include "InnerGroups.h"
#include "OccurrenceValues.h"
#include "WrappedFunctions.h"
#include <zIssaLib/CsDriver.h>
#include <zIssaLib/GroupT2.h>
#include <engine/Defines.h>
#include <engine/Engdrv.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>
#include <engine/VarX.h>
#include <numeric>


// --------------------------------------------------------------------------
// What the engine leaves behind when it moves occurrences
//
// Logic can sort the lines of a roster, exchange two of them, insert some and
// delete some, and so can the operator. The engine moves the values and the
// notes then (GROUPT::DoMoveOcc in cspro/zIssaLib/GroupT2.cpp), but not the
// colors, by which it knows the fields that the case has come to. A field that
// does not have the right color has no value for logic, and it is blank in the
// data file.
//
//   - Where the application leads the operator, only what was entered counts,
//     and not what was skipped. When logic sorted the members of a household,
//     an adult could come to the line of a child, who had not been asked about
//     work: what the adult had answered was lost. When logic inserted a line, the
//     last one came to where nobody had been, and all its answers were lost.
//
//   - Where the operator leads, a field that was passed over counts too. There
//     it goes wrong in a roster on a form that comes again for each person. When
//     a person is inserted or deleted, the engine gives colors and takes them
//     away, but it reckons with the number of the person where that of the line
//     would be right: the lines of later persons lost theirs. A total that logic
//     computed then went without them until the operator had gone through them
//     again, and "Previous Field" passed over them.
//
// CSEntry on Windows uses the same functions.
//
// So the colors go with the values. But they also say how far the case has come:
// behind its place no field counts as entered, and where the application leads
// none has a color at all. That stays so when logic moves lines while the case is
// in one of them; otherwise the engine would refuse to "skip to" such a field.
// An answer that comes from behind the place of the case to one that the case has
// passed counts as entered, because the case does not come there again. (All the
// answers of a stored case are behind its place when it is opened.) What comes to
// a place behind it has to be passed once more. A line that logic inserts before
// the place of the case counts as entered as well where the application leads, so
// that logic can fill it in.
//
// When there is no line any more with the number of the one in which the case is,
// the case gets another place (PlaceOfCase.cpp), and the colors are those that
// belong to the new one.
//
// The numbers of the rosters within the occurrences are wrong, too: the engine
// counts one up, or down, for each line that the roster can have, as if so many
// lines had come or gone. They are counted anew (InnerGroups.cpp).
//
// Two more things of the engine's function are put right here:
//
//   - When logic exchanges two occurrences, the notes come to the right places
//     only when the first occurrence of all is one of the two.
//
//   - A form that has nothing but a roster can come again, too. The place that
//     the engine starts from is then none at all, and answers were lost.
//
// The linker puts the functions below in the place of the engine's own
// (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains how that
// works and when a function must not be replaced in this way). Both are also
// called in the file that defines them, which that explanation warns of. These
// calls come here, too, with all of their arguments, but they are parts of a
// change that is already being followed: DoMoveOcc is what inserts, deletes and
// sorts, and for a group within the occurrences it calls itself, once for each
// line and with the numbers of the outer group. So nothing is done for them.
// (OccurrenceChanges.cpp has the functions that insert and delete.)
// --------------------------------------------------------------------------

// GROUPT::DoMoveOcc (logic calls it to exchange two occurrences)
bool RealMoveOccurrences(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, const CLoopInstruction* loop_instruction)
    __asm__("__real__ZN12CSymbolGroup9DoMoveOccERK10C3DIndexesPK12CLoopControlPK16CLoopInstruction");

bool WrapMoveOccurrences(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, const CLoopInstruction* loop_instruction)
    __asm__("__wrap__ZN12CSymbolGroup9DoMoveOccERK10C3DIndexesPK12CLoopControlPK16CLoopInstruction");

// GROUPT::SortOcc, of the two functions with this name the one that sorts by several fields
bool RealSortOccurrencesByFields(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, const std::vector<int>& field_symbols, std::vector<int>* occurrences)
    __asm__("__real__ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlRKNSt3__26vectorIiNS6_9allocatorIiEEEEPSA_");

bool WrapSortOccurrencesByFields(GROUPT* group, const CNDIndexes& index, const CLoopControl* loop_control, const std::vector<int>& field_symbols, std::vector<int>* occurrences)
    __asm__("__wrap__ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlRKNSt3__26vectorIiNS6_9allocatorIiEEEEPSA_");


namespace
{
    // what stands for the number of the occurrence that another one has come from, when there is none
    constexpr int Inserted = -1;
    constexpr int Vacated = -2;

    // whether there is an object that follows a change
    bool FollowingChange = false;


    // The numbers of the occurrences where the engine starts. (It leaves -1 in all of them when no field belongs to the group
    // itself, but only to a roster within it.)
    CNDIndexes CompleteIndex(const CNDIndexes& index)
    {
        CNDIndexes complete_index = index;

        if( index.isZeroBased() )
        {
            for( int i = 0; i < DIM_MAXDIM; ++i )
                complete_index.setIndexValue(i, std::max(complete_index.getIndexValue(i), 0));
        }

        return complete_index;
    }
}


MovedOccurrences::MovedOccurrences(GROUPT& group, const CNDIndexes& index)
    :   m_group(group),
        m_index(CompleteIndex(index)),
        m_is_part_of_another(std::exchange(FollowingChange, true))
{
    if( !m_is_part_of_another && RepeatsOnForm(group) && index.isZeroBased() )
    {
        m_occurrences = ReadOccurrences();
        m_is_field_of_case_entered = IsFieldOfCaseEntered();
        m_passed_fields = CountPassedFields();
    }
}


MovedOccurrences::~MovedOccurrences()
{
    FollowingChange = m_is_part_of_another;
}


// goes through the fields of all occurrences, in the order in which the case comes to them
template<typename CF>
void MovedOccurrences::ForEachField(const CF function) const
{
    CNDIndexes index = m_index;

    for( int occurrence = 0; occurrence < m_group.GetMaxOccs(); ++occurrence )
    {
        index.setIndexValue(m_group.GetDimType(), occurrence);

        FindField(m_group, index,
            [&](const VART& vart, const CNDIndexes& field_index)
            {
                function(occurrence, vart, field_index);
                return false;
            });
    }
}


std::vector<MovedOccurrences::Occurrence> MovedOccurrences::ReadOccurrences() const
{
    const CIntDriver& int_driver = *m_group.m_pEngineDriver->m_pIntDriver;
    std::vector<Occurrence> occurrences(m_group.GetMaxOccs());

    ForEachField(
        [&](const int occurrence, const VART& vart, const CNDIndexes& index)
        {
            const TCHAR* const text = int_driver.GetVarAsciiAddr(vart.GetVarX(), index);
            std::vector<TCHAR>& values = occurrences[occurrence].values;

            values.insert(values.end(), text, text + vart.GetLength());
            occurrences[occurrence].colors.emplace_back(int_driver.GetFieldColor(vart.GetVarX(), index));
        });

    return occurrences;
}


std::vector<int> MovedOccurrences::GetUnmovedOccurrences() const
{
    std::vector<int> sources(m_occurrences.size());
    std::iota(sources.begin(), sources.end(), 0);

    return sources;
}


void MovedOccurrences::FollowInsertion(const int occurrence, const int last_occurrence)
{
    std::vector<int> sources = GetUnmovedOccurrences();

    if( occurrence <= last_occurrence && !sources.empty() )
    {
        for( int i = last_occurrence; i > occurrence; --i )
            sources[i] = i - 1;

        sources[occurrence] = Inserted;
    }

    Follow(sources);
}


void MovedOccurrences::FollowDeletion(const int occurrence, const int last_occurrence)
{
    std::vector<int> sources = GetUnmovedOccurrences();

    if( occurrence <= last_occurrence && !sources.empty() )
    {
        for( int i = occurrence; i < last_occurrence; ++i )
            sources[i] = i + 1;

        sources[last_occurrence] = Vacated;
    }

    Follow(sources);
}


void MovedOccurrences::FollowExchange(const int first_occurrence, const std::vector<int>& sources)
{
    std::vector<int> all_sources = GetUnmovedOccurrences();

    if( !all_sources.empty() )
        std::copy(sources.cbegin(), sources.cend(), all_sources.begin() + first_occurrence);

    Follow(all_sources);
}


void MovedOccurrences::FollowSort()
{
    // Two occurrences can have the same values. One that has those that it had before was not moved; of the others with the
    // same values, the one that was first is the first one again.
    const std::vector<Occurrence> occurrences = m_occurrences.empty() ? std::vector<Occurrence>() : ReadOccurrences();
    std::vector<int> sources(occurrences.size(), Inserted);
    std::vector<bool> found(occurrences.size(), false);

    for( size_t i = 0; i < occurrences.size(); ++i )
    {
        if( occurrences[i].values == m_occurrences[i].values )
        {
            sources[i] = static_cast<int>(i);
            found[i] = true;
        }
    }

    for( size_t i = 0; i < occurrences.size(); ++i )
    {
        for( size_t j = 0; sources[i] == Inserted && j < occurrences.size(); ++j )
        {
            if( !found[j] && occurrences[i].values == m_occurrences[j].values )
            {
                sources[i] = static_cast<int>(j);
                found[j] = true;
            }
        }
    }

    Follow(sources);
}


// whether the field in which the case is, when it is one of these, counts as entered
bool MovedOccurrences::IsFieldOfCaseEntered() const
{
    const CIntDriver& int_driver = *m_group.m_pEngineDriver->m_pIntDriver;
    C3DObject place;
    m_group.m_pEngineDriver->m_pIntDriver->GetCsDriver()->FurnishCurObject(&place);

    bool is_entered = false;

    ForEachField(
        [&](int /*occurrence*/, const VART& vart, const CNDIndexes& index)
        {
            if( vart.GetSymbolIndex() == place.GetSymbol() && GetPlaceOfField(vart, index) == place )
                is_entered = ( int_driver.GetFieldColor(vart.GetVarX(), index) == FLAG_HIGHLIGHT );
        });

    return is_entered;
}


// how many of the fields, in the order in which the case comes to them, are before its place
size_t MovedOccurrences::CountPassedFields() const
{
    std::vector<C3DObject> fields;

    ForEachField([&](int /*occurrence*/, const VART& vart, const CNDIndexes& index) { fields.emplace_back(GetPlaceOfField(vart, index)); });

    if( fields.empty() )
        return 0;

    CsDriver& driver = *m_group.m_pEngineDriver->m_pIntDriver->GetCsDriver();
    const int place = driver.GetCurrAtomIndex();

    // the last argument says where to look: before the place (-1), at the place (0), or behind it (1)
    const auto is_at = [&](C3DObject& field, const int way) { return ( driver.SearchTargetAtomIndex(&field, place, way) >= 0 ); };

    // (logic can run before the field is entered and after that)
    const auto passed_fields_end = std::partition_point(fields.begin(), fields.end(),
        [&](C3DObject& field) { return ( is_at(field, -1) || ( m_is_field_of_case_entered && is_at(field, 0) ) ); });

    // the group can also be on a form that the case is not going through at the moment, because logic has entered another form file
    if( passed_fields_end == fields.begin() && !is_at(fields.front(), 0) && !is_at(fields.front(), 1) )
    {
        const bool has_colors = std::any_of(m_occurrences.cbegin(), m_occurrences.cend(),
            [](const Occurrence& occurrence)
            {
                return std::any_of(occurrence.colors.cbegin(), occurrence.colors.cend(), [](const int color) { return ( color != FLAG_NOLIGHT ); });
            });

        return has_colors ? fields.size() : 0;
    }

    return static_cast<size_t>(std::distance(fields.begin(), passed_fields_end));
}


// (for each occurrence: the number of the one that it comes from)
void MovedOccurrences::Follow(const std::vector<int>& sources)
{
    if( m_occurrences.empty() )
        return;

    CIntDriver& int_driver = *m_group.m_pEngineDriver->m_pIntDriver;
    const bool path_on = m_group.m_pEngineDriver->m_EngineSettings.IsPathOn();
    const size_t fields_per_occurrence = m_occurrences.front().colors.size();
    const size_t passed_fields = CountPassedFields();
    const bool passed_all_fields = ( passed_fields == m_occurrences.size() * fields_per_occurrence );
    const bool has_other_place = ( passed_fields != m_passed_fields );
    size_t next_field = 0;

    ForEachField(
        [&](const int occurrence, const VART& vart, const CNDIndexes& index)
        {
            const size_t field = next_field++;
            const size_t field_in_occurrence = field % fields_per_occurrence;
            const int source = sources[occurrence];

            // (when the case has got another place, more fields can be behind it than before)
            if( source == occurrence && !has_other_place )
                return;

            // (a deletion leaves the last place empty; when the case is in it, it has passed the fields before its own)
            const bool passed_in_empty_place = ( source == Vacated && field < passed_fields && !passed_all_fields );
            int color = ( source >= 0 ) ? m_occurrences[source].colors[field_in_occurrence] : FLAG_NOLIGHT;

            // (a field from behind the place of the case that has no value may have been skipped: "Previous Field" would lead to it)
            const bool comes_from_behind = ( source >= 0 && source * fields_per_occurrence + field_in_occurrence >= m_passed_fields );

            if( path_on )
            {
                if( source == Inserted || passed_in_empty_place || ( comes_from_behind && IsFilled(m_group, vart, index) ) )
                    color = FLAG_HIGHLIGHT;
            }

            else
            {
                if( passed_in_empty_place || ( field < passed_fields && comes_from_behind && IsFilled(m_group, vart, index) ) )
                    color = std::max<int>(color, FLAG_MIDLIGHT);

                // the engine has given colors to the fields of the group itself; it is right about them, but it does nothing when it sorts
                if( vart.GetOwnerGPT() == &m_group )
                    color = std::max(color, int_driver.GetFieldColor(vart.GetVarX(), index));
            }

            if( field >= passed_fields )
                color = std::min(color, path_on ? FLAG_NOLIGHT : FLAG_MIDLIGHT);

            int_driver.SetFieldColor(static_cast<csprochar>(color), vart.GetVarX(), index);
        });

    CountInnerGroups(m_group);
}


bool WrapMoveOccurrences(GROUPT* const group, const CNDIndexes& index, const CLoopControl* const loop_control, const CLoopInstruction* const loop_instruction)
{
    MovedOccurrences moved_occurrences(*group, index);
    bool moved;

    // (the engine gives the notes their new places as if the first of the exchanged occurrences were the first one of all: so
    // the ones before it are exchanged with themselves)
    if( loop_instruction->m_eMode == GROUPT::GrouptSortOcc && loop_control->GetFromOcc() > 0 )
    {
        std::vector<int> sources(loop_control->GetFromOcc());
        std::iota(sources.begin(), sources.end(), 0);
        sources.insert(sources.end(), loop_instruction->m_pTarget->cbegin(), loop_instruction->m_pTarget->cend());

        const CLoopControl all_occurrences(loop_control->GetLoopIndex(), 0, loop_control->GetUntilOcc(), loop_control->GetMaxOcc());
        const CLoopInstruction all_instruction(GROUPT::GrouptSortOcc, &sources);
        moved = RealMoveOccurrences(group, CompleteIndex(index), &all_occurrences, &all_instruction);
    }

    else
    {
        moved = RealMoveOccurrences(group, CompleteIndex(index), loop_control, loop_instruction);
    }

    moved_occurrences.FollowExchange(loop_control->GetFromOcc(), *loop_instruction->m_pTarget);

    return moved;
}


bool WrapSortOccurrencesByFields(GROUPT* const group, const CNDIndexes& index, const CLoopControl* const loop_control, const std::vector<int>& field_symbols, std::vector<int>* const occurrences)
{
    MovedOccurrences moved_occurrences(*group, index);
    const bool sorted = RealSortOccurrencesByFields(group, index, loop_control, field_symbols, occurrences);
    moved_occurrences.FollowSort();

    return sorted;
}


KEEP_WRAPPED(RealMoveOccurrences)
KEEP_WRAPPED(RealSortOccurrencesByFields)
