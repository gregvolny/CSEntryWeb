#include "StdAfx.h"
#include "WrappedFunctions.h"
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/GroupT.h>
#include <engine/IntDrive.h>
#include <engine/Nodes.h>


// --------------------------------------------------------------------------
// The line that logic inserts or deletes
//
// In a form that comes again for each person, delete(HOURS_ROSTER(3)) is to
// delete the third line of the person that the case is at. The engine has one
// number for each group that repeats, from the outside in, and takes the first
// of them for the line (CIntDriver::exinsert_delete in cspro/engine/Intexpr.cpp).
// That is right when nothing repeats around the roster. Here it is the number
// of the person: at the second person the second line is deleted, whatever line
// logic has named. With a comma, delete(HOURS_ROSTER, 3), the right one is.
//
// Logic can name the person as well, delete(HOURS_ROSTER(1, 3)). The engine
// deletes a line of the person that the case is at all the same.
//
// CSEntry on Windows uses the same function.
//
// So the last number is the one of the line here, and when logic has named
// another person, this one is the current one until the line is deleted. The
// linker puts the function below in the place of the engine's own (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works).
// --------------------------------------------------------------------------

// CIntDriver::exinsert_delete
double RealInsertDelete(CIntDriver* int_driver, int program_index)
    __asm__("__real__ZN10CIntDriver15exinsert_deleteEi");

double WrapInsertDelete(CIntDriver* int_driver, int program_index)
    __asm__("__wrap__ZN10CIntDriver15exinsert_deleteEi");


namespace
{
    // ways to two functions of the interpreter, which are private: the compiler does not look at that in an explicit instantiation
    struct GetSubindexesTag
    {
        using type = void (CIntDriver::*)(GRP_NODE*, double*);
        friend type GetMemberFunction(GetSubindexesTag);
    };

    struct NoteStreamOccurrencesMovedTag
    {
        using type = void (CIntDriver::*)(const GROUPT*);
        friend type GetMemberFunction(NoteStreamOccurrencesMovedTag);
    };

    template<typename Tag, typename Tag::type member_function>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return member_function; }
    };

    template struct MemberFunctionAccessor<GetSubindexesTag, &CIntDriver::grpGetSubindexes>;
    template struct MemberFunctionAccessor<NoteStreamOccurrencesMovedTag, &CIntDriver::NoteStreamOccurrencesMoved>;


    // (what logic has computed can be a special value; there is no occurrence 0, and the engine says so)
    int ToOccurrence(const double value)
    {
        return ( value >= 1 && value <= std::numeric_limits<int>::max() ) ? static_cast<int>(value) : 0;
    }


    // As long as an object of this class exists, the occurrences that logic has named are the current ones of the groups
    // around this one.
    class NamedOccurrences
    {
    public:
        // (one number for each of the groups that repeat, from the outside in; the last one is that of the group itself)
        NamedOccurrences(GROUPT& group, const double* const numbers)
            :   m_exist(true)
        {
            std::vector<std::pair<GROUPT*, int>> outer_occurrences;

            for( int i = group.GetNumDim() - 2; i >= 0; --i )
            {
                GROUPT& inner_group = outer_occurrences.empty() ? group : *outer_occurrences.front().first;
                outer_occurrences.insert(outer_occurrences.begin(), { inner_group.GetParentGPT(), ToOccurrence(numbers[i]) });
            }

            const bool are_current_ones = std::all_of(outer_occurrences.cbegin(), outer_occurrences.cend(),
                [](const auto& outer_occurrence) { return ( outer_occurrence.first->GetCurrentOccurrences() == outer_occurrence.second ); });

            if( are_current_ones )
                return;

            // (when another occurrence becomes the current one, the groups in it are counted: InnerGroups.cpp)
            Keep(*outer_occurrences.front().first);

            for( const auto& [outer_group, occurrence] : outer_occurrences )
            {
                if( occurrence < 1 || occurrence > std::max(outer_group->GetTotalOccurrences(), outer_group->GetDataOccurrences()) )
                {
                    m_exist = false;
                    return;
                }

                outer_group->SetCurrentOccurrences(occurrence);
            }
        }

        ~NamedOccurrences()
        {
            for( const Group& kept : m_kept_groups )
            {
                kept.group->SetCurrentOccurrences(kept.current_occurrence);
                kept.group->SetTotalOccurrences(kept.total_occurrences);
                kept.group->SetDataOccurrences(kept.data_occurrences);
            }
        }

        NamedOccurrences(const NamedOccurrences&) = delete;
        NamedOccurrences& operator=(const NamedOccurrences&) = delete;

        // whether there are such occurrences
        bool Exist() const { return m_exist; }

    private:
        // notes the numbers of the group and of all groups in it
        void Keep(GROUPT& group)
        {
            if( group.GetMaxOccs() > 1 )
                m_kept_groups.emplace_back(Group { &group, group.GetCurrentOccurrences(), group.GetTotalOccurrences(), group.GetDataOccurrences() });

            for( int i = 0; i < group.GetNumItems() && group.GetItemSymbol(i) > 0; ++i )
            {
                Symbol* const symbol = group.GetItemSymbolPtr(i);

                if( symbol->IsA(SymbolType::Group) )
                    Keep(assert_cast<GROUPT&>(*symbol));
            }
        }

        struct Group
        {
            GROUPT* group;
            int current_occurrence;
            int total_occurrences;
            int data_occurrences;
        };

        // (from the outside in; none when nothing was changed)
        std::vector<Group> m_kept_groups;
        bool m_exist;
    };
}


double WrapInsertDelete(CIntDriver* const int_driver, const int program_index)
{
    EngineData& engine_data = int_driver->GetEngineData();
    LogicByteCode& byte_code = engine_data.logic_byte_code;
    const FNINS_NODE& function_node = *reinterpret_cast<const FNINS_NODE*>(byte_code.GetCodeAtPosition(program_index));

    // (a group before a comma has a negative number)
    if( function_node.group_node < 0 )
        return RealInsertDelete(int_driver, program_index);

    GRP_NODE* const group_node = reinterpret_cast<GRP_NODE*>(byte_code.GetCodeAtPosition(function_node.group_node));
    GROUPT& group = assert_cast<GROUPT&>(engine_data.symbol_table.GetAt(group_node->m_iGrpIndex));

    if( group.GetNumDim() <= 1 )
        return RealInsertDelete(int_driver, program_index);

    double numbers[DIM_MAXDIM];
    ( int_driver->*GetMemberFunction(GetSubindexesTag()) )(group_node, numbers);

    const NamedOccurrences named_occurrences(group, numbers);
    const int occurrence = named_occurrences.Exist() ? ToOccurrence(numbers[group.GetNumDim() - 1]) : 0;

    // the rest is what the engine does
    ( int_driver->*GetMemberFunction(NoteStreamOccurrencesMovedTag()) )(&group);

    const bool done = ( function_node.fn_code == FunctionCode::FNINSERT_CODE ) ? int_driver->ExInsertWorker(&group, occurrence) :
                                                                                  int_driver->ExDeleteWorker(&group, occurrence);

    return done ? 1 : 0;
}


KEEP_WRAPPED(RealInsertDelete)
