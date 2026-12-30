#include "StdAfx.h"
#include "PlaceOfCase.h"
#include "OccurrenceValues.h"
#include <zFormO/FormFile.h>
#include <zEngineO/Block.h>
#include <zIssaLib/CsDriver.h>
#include <engine/Defines.h>
#include <engine/Engarea.h>
#include <engine/Engdrv.h>
#include <engine/Entdrv.h>
#include <engine/IntDrive.h>
#include <engine/VarT.h>


// --------------------------------------------------------------------------
// The case after logic has deleted a line
//
// The case stays at the number of its line when logic inserts, deletes or sorts
// lines, whoever is in that line then: that is the engine's rule. But there may
// be fewer lines than that number after a deletion.
//
// An operator is at the age of the last person, in the fourth line, and a key, a
// button or a procedure of the application deletes the second one. The person
// is in the third line now, and there is no fourth one. The engine makes the
// third line the current one (CIntDriver::ExDeleteWorker in
// cspro/engine/Intexpr.cpp), but the place of the case is still in the fourth. So
// the answers that followed went into a line without a name, and this person was
// not asked for the rest. Or the operator is at the empty line behind the
// others: then the case was two lines behind the last person, and in between
// one without a name was stored. CSEntry on Windows shows the right line in both
// situations, but it goes on from the wrong one as well.
//
// So the case goes to the line before, together with the person, and to the
// same field. It does so as well when there still is a line with its number, but
// an empty one: in a new case the engine also counts the line behind the last
// person, as soon as the case has been there.
//
// When logic deletes the line of the case itself and nobody comes into it from
// behind, the case stays, at the empty line behind the others: the next person
// can be entered there. It goes to the first field of that line, because at the
// age there is nobody whose age that would be. Not when a procedure has deleted
// the line: the case is on its way to another field then.
//
// The place of a case is a position in a list of all fields with all of their
// occurrences (CFlowCore in cspro/zIssaLib/FlowCore.h). Nothing has to be run to
// change it, and the engine looks at it anew after each procedure
// (CsDriver::RunEventProcs, CsDriver::LocateNextAtom). Every occurrence has the
// same fields in that list, so from one occurrence to the one before it is the
// same distance for each of them.
//
//
// Where the way back ends
//
// The engine goes back from field to field, and it runs procedures of each one
// that it could stop at before it looks whether it does
// (CsDriver::SolvePrevField, CsDriver::SolveReenterTo). InnerGroups.cpp has to
// know that earlier.
//
// It can stop at the fields that the case has come by: they have a mark. Where the
// operator leads, it can also stop at the first field of the first line of a roster
// that has been passed over, so that a click on an empty roster leads there. That
// was not always so:
//
//   - The engine takes the first number of the place for the one of the line. In a
//     roster on a form for each person that is the number of the person: it could
//     stop in all lines of the first person, and in none of the others. A click on
//     the empty roster of the second person led to the field before it.
//
//   - In a stored case a roster ends behind the last line that counts, and a click
//     on a line behind that one is answered in this way. But an empty roster has a
//     line in which the operator can begin, the first one: from before, the case
//     comes to it. A click on its second field was answered with the end of the
//     roster.
//
// So the engine is told to go to the first field of such a line, and this field
// gets a mark before that.
// --------------------------------------------------------------------------

namespace
{
    // ways to members of the driver that are private: the compiler does not look at that in an explicit instantiation
    struct SetPositionTag
    {
        using type = void (CsDriver::*)(int);
        friend type GetMemberFunction(SetPositionTag);
    };

    struct SetPlaceTag
    {
        using type = void (CsDriver::*)(C3DObject*);
        friend type GetMemberFunction(SetPlaceTag);
    };

    struct GoesBackTag
    {
        using type = bool (CsDriver::*)();
        friend type GetMemberFunction(GoesBackTag);
    };

    struct GetMaxOccurrencesTag
    {
        using type = int (CsDriver::*)(GROUPT*);
        friend type GetMemberFunction(GetMaxOccurrencesTag);
    };

    struct TargetOfWayBackTag
    {
        using type = C3DObject CsDriver::*;
        friend type GetMember(TargetOfWayBackTag);
    };

    template<typename Tag, typename Tag::type member_function>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return member_function; }
    };

    template<typename Tag, typename Tag::type member>
    struct MemberAccessor
    {
        friend typename Tag::type GetMember(Tag) { return member; }
    };

    template struct MemberFunctionAccessor<SetPositionTag, &CsDriver::SetCurrAtomIndex>;
    template struct MemberFunctionAccessor<SetPlaceTag, &CsDriver::SetCurObject>;
    template struct MemberFunctionAccessor<GoesBackTag, &CsDriver::IsBackwardWay>;
    template struct MemberFunctionAccessor<GetMaxOccurrencesTag, &CsDriver::getGroupMaxOccsUsingMaxDEField>;
    template struct MemberAccessor<TargetOfWayBackTag, &CsDriver::m_TgtReenter>;


    unsigned NumberOfAdjustedPlaces = 0;


    CsDriver& GetDriver(const GROUPT& group)
    {
        return *group.m_pEngineDriver->m_pIntDriver->GetCsDriver();
    }


    C3DObject GetPlaceOfCase(const GROUPT& group)
    {
        C3DObject place;
        GetDriver(group).FurnishCurObject(&place);

        return place;
    }


    void SetPlaceOfCase(CsDriver& driver, const int position, C3DObject place)
    {
        ( driver.*GetMemberFunction(SetPositionTag()) )(position);
        ( driver.*GetMemberFunction(SetPlaceTag()) )(&place);

        // (the engine has the place in a second form as well, which it derives from the first one here)
        driver.GetCurDeFld();

        ++NumberOfAdjustedPlaces;
    }


    // the position of a field in the list, or -1
    int FindPosition(CsDriver& driver, C3DObject place)
    {
        const int position_of_case = driver.GetCurrAtomIndex();

        // where to look: at the place of the case (0), before it (-1), or behind it (1)
        for( const int way : { 0, -1, 1 } )
        {
            const int position = driver.SearchTargetAtomIndex(&place, position_of_case, way);

            if( position >= 0 )
                return position;
        }

        return -1;
    }


    // how many positions there are from an occurrence to the one before it, or 0
    int GetDistanceToOccurrenceBefore(const GROUPT& group, const int occurrence)
    {
        CsDriver& driver = GetDriver(group);
        int distance = 0;

        // (any field will do that is in the list)
        FindField(group, GetIndexOfOccurrence(group, occurrence),
            [&](const VART& vart, const CNDIndexes& index)
            {
                CNDIndexes index_before = index;
                index_before.setIndexValue(group.GetDimType(), occurrence - 2);

                const int position = FindPosition(driver, GetPlaceOfField(vart, index));
                const int position_before = FindPosition(driver, GetPlaceOfField(vart, index_before));

                if( position < 0 || position_before < 0 )
                    return false;

                distance = position - position_before;
                return true;
            });

        return distance;
    }


    // whether the operator can enter a field
    bool CanBeEntered(const VART& vart)
    {
        return ( !vart.IsProtected() && !vart.IsSequential() );
    }


    // whether nothing was entered in an occurrence (when nothing can be entered in it, that says nothing)
    bool IsEmpty(const GROUPT& group, const int occurrence)
    {
        const CNDIndexes index = GetIndexOfOccurrence(group, occurrence);

        return ( !HasEnteredValue(group, index) &&
                 FindField(group, index, [](const VART& vart, const CNDIndexes& /*index*/) { return CanBeEntered(vart); }) );
    }
}


const GROUPT* GetGroupOfCase(const GROUPT& group)
{
    const C3DObject place = GetPlaceOfCase(group);

    if( place.GetSymbol() <= 0 )
        return nullptr;

    const Symbol& symbol = group.m_pEngineArea->GetSymbolTable().GetAt(place.GetSymbol());

    return symbol.IsA(SymbolType::Variable) ? assert_cast<const VART&>(symbol).GetOwnerGPT() :
           symbol.IsA(SymbolType::Group)    ? &assert_cast<const GROUPT&>(symbol) :
           symbol.IsA(SymbolType::Block)    ? assert_cast<const EngineBlock&>(symbol).GetGroupT() :
                                              nullptr;
}


bool IsWithin(const GROUPT* group, const GROUPT& outer_group)
{
    for( ; group != nullptr; group = group->GetOwnerGPT() )
    {
        if( group == &outer_group )
            return true;
    }

    return false;
}


int GetOccurrenceOfCase(const GROUPT& group)
{
    const C3DObject place = GetPlaceOfCase(group);

    // (in the procedures of the group itself the case is in none of its occurrences)
    if( place.GetSymbol() == group.GetSymbolIndex() || !IsWithin(GetGroupOfCase(group), group) )
        return 0;

    // (logic can also delete a line of another person)
    const CNDIndexes index = GetIndexOfOccurrence(group, 1);

    for( const GROUPT* outer_group = group.GetOwnerGPT();
         outer_group != nullptr && outer_group->GetGroupType() != GROUPT::Level;
         outer_group = outer_group->GetOwnerGPT() )
    {
        if( outer_group->GetMaxOccs() > 1 && place.getIndexValue(outer_group->GetDimType()) != index.getIndexValue(outer_group->GetDimType()) + 1 )
            return 0;
    }

    return place.getIndexValue(group.GetDimType());
}


int AdjustPlaceOfCase(const GROUPT& group, const int occurrence_of_case, const int deleted_occurrence, const int remaining_occurrences)
{
    if( occurrence_of_case <= remaining_occurrences && !IsEmpty(group, occurrence_of_case) )
        return occurrence_of_case;

    CsDriver& driver = GetDriver(group);

    if( deleted_occurrence < occurrence_of_case )
    {
        const int distance = GetDistanceToOccurrenceBefore(group, occurrence_of_case);

        if( distance > 0 )
        {
            C3DObject place = GetPlaceOfCase(group);
            place.setIndexValue(group.GetDimType(), occurrence_of_case - 1);
            SetPlaceOfCase(driver, driver.GetCurrAtomIndex() - distance, place);

            return occurrence_of_case - 1;
        }
    }

    // (the engine has no request to carry out when the case stands in a field)
    else if( deleted_occurrence == occurrence_of_case && driver.GetRequestNature() == CsDriver::None )
    {
        FindField(group, GetIndexOfOccurrence(group, occurrence_of_case),
            [&](const VART& vart, const CNDIndexes& index)
            {
                const C3DObject place = GetPlaceOfField(vart, index);
                const int position = CanBeEntered(vart) ? FindPosition(driver, place) : -1;

                if( position < 0 )
                    return false;

                SetPlaceOfCase(driver, position, place);
                return true;
            });
    }

    return occurrence_of_case;
}


unsigned GetNumberOfAdjustedPlaces()
{
    return NumberOfAdjustedPlaces;
}


bool IsOnWayBack(CsDriver& driver)
{
    return ( driver.*GetMemberFunction(GoesBackTag()) )();
}


bool IsEndOfWayBack(CsDriver& driver, VART& vart)
{
    C3DObject place;
    driver.FurnishCurObject(&place);

    GROUPT* const group = vart.GetOwnerGPT();
    const int occurrence = ( group->GetMaxOccs() > 1 ) ? place.getIndexValue(group->GetDimType()) : 1;

    // (another field can say how many occurrences the group has)
    if( occurrence > 1 && occurrence > ( driver.*GetMemberFunction(GetMaxOccurrencesTag()) )(group) )
        return false;

    const bool is_protected = vart.IsProtectedOrNoNeedVerif();
    const bool ends_behind_data = ( driver.m_pEngineDriver->m_EngineSettings.IsPathOff() && driver.m_pEntryDriver->IsModification() );

    if( driver.GetRequestNature() == CsDriver::Reenter )
    {
        if( ends_behind_data && occurrence > 1 )
            return false;

        // (without a target the case stays where it is)
        const C3DObject& target = driver.*GetMember(TargetOfWayBackTag());

        if( target.GetSymbol() > 0 && FindPosition(driver, target) < driver.GetCurrAtomIndex() )
            return false;

        // from a protected field, such as the number of a line, the engine goes forward to the next one
        return ( !is_protected || FindField(*group, GetIndexOfOccurrence(*group, occurrence), [](const VART& other_vart, const CNDIndexes& /*index*/)
        {
            return CanBeEntered(other_vart);
        }) );
    }

    // to the previous field: from a protected one the engine goes on to the one before it, and from an occurrence that does not count
    return ( !is_protected && !( ends_behind_data && driver.m_pEntryDriver->GetPartialMode() != ADD_MODE ) );
}


ClickOnLine::ClickOnLine(CsDriver& driver, const VART& vart, C3DObject field)
    :   m_driver(driver),
        m_marked_field(nullptr)
{
    const GROUPT& group = *vart.GetOwnerGPT();
    const int occurrence = ( group.GetMaxOccs() > 1 ) ? field.getIndexValue(group.GetDimType()) : 0;

    if( occurrence <= 0 || group.GetCDEGroup()->GetItemType() != CDEFormBase::Roster || driver.m_pEngineDriver->m_EngineSettings.IsPathOn() )
        return;

    if( driver.m_pEntryDriver->IsModification() )
    {
        if( occurrence > 1 )
            return;
    }

    // in a new case the engine does it right when the first number is the one of the line, or the first person's
    else if( static_cast<int>(group.GetDimType()) == 0 || field.getIndexValue(0) <= 1 )
    {
        return;
    }

    // (on the way forward every line can be reached)
    if( driver.SearchTargetLocation(&field) >= 0 )
        return;

    CNDIndexes index(ZERO_BASED);

    for( int i = 0; i < DIM_MAXDIM; ++i )
        index.setIndexValue(i, std::max(field.getIndexValue(i) - 1, 0));

    CIntDriver& interpreter = *driver.m_pEngineDriver->m_pIntDriver;

    if( interpreter.GetFieldColor(vart.GetVarX(), index) != FLAG_NOLIGHT )
        return;

    FindField(group, index,
        [&](const VART& first_vart, const CNDIndexes& index_of_first_vart)
        {
            if( first_vart.IsProtected() )
                return false;

            m_first_field = GetPlaceOfField(first_vart, index_of_first_vart);

            if( interpreter.GetFieldColor(first_vart.GetVarX(), index_of_first_vart) == FLAG_NOLIGHT )
            {
                interpreter.SetFieldColor(FLAG_MIDLIGHT, first_vart.GetVarX(), index_of_first_vart);

                m_marked_field = &first_vart;
                m_index = index_of_first_vart;
            }

            return true;
        });
}


ClickOnLine::~ClickOnLine()
{
    // when a procedure has sent the case to another place, it has not been in this line
    if( m_marked_field != nullptr && FindPosition(m_driver, m_first_field) < m_driver.GetCurrAtomIndex() )
        m_driver.m_pEngineDriver->m_pIntDriver->SetFieldColor(FLAG_NOLIGHT, m_marked_field->GetVarX(), m_index);
}
