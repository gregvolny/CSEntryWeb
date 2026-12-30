#pragma once

class CDEItemBase;
class CoreEntryEngineInterface;


// --------------------------------------------------------------------------
// The end of a group, of a level, and of one of their occurrences, when the
// operator asks for it. (GroupEnds.cpp says why the functions of
// CoreEntryEngineInterface are not used.)
//
// field_changed: whether the operator has changed the value of the field that
// is being entered, and has not left the field since then.
//
// All return the field that the engine has gone to (null when the case has
// ended). The page of the interface has to be told about it.
// --------------------------------------------------------------------------

CDEItemBase* EndGroupForOperator(CoreEntryEngineInterface& engine, bool field_changed);

CDEItemBase* EndOccurrenceForOperator(CoreEntryEngineInterface& engine, bool field_changed);

CDEItemBase* EndLevelForOperator(CoreEntryEngineInterface& engine, bool field_changed);

CDEItemBase* EndLevelOccurrenceForOperator(CoreEntryEngineInterface& engine, bool field_changed);
