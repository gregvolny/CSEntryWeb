#pragma once

class CoreEntryEngineInterface;
class JsonWriter;


// --------------------------------------------------------------------------
// EngineJson
//
// What the user interface needs to know about the application and the case
// that is being entered, written as JSON. The bindings turn the JSON into
// JavaScript objects.
// --------------------------------------------------------------------------

namespace EngineJson
{
    // the application: names, the settings that the user interface follows, levels and languages
    // (auto_add: the AutoAdd setting of the PFF, which the engine itself does not keep)
    void WriteApplicationInfo(JsonWriter& json_writer, CoreEntryEngineInterface& engine, bool auto_add);

    // what the engine is doing: whether a case is open, the mode, the stop code
    void WriteState(JsonWriter& json_writer, CoreEntryEngineInterface* engine);

    // the cases of the data file, for the case listing
    void WriteCases(JsonWriter& json_writer, CoreEntryEngineInterface& engine, bool sort_ascending);

    // the field that is being entered (or null when no case is open)
    void WritePage(JsonWriter& json_writer, CoreEntryEngineInterface& engine);

    // The commands that can be used at the field that is being entered. These are the rules that
    // CSEntry for Windows uses to enable the entries of its menus; the engine itself does not
    // refuse all of these commands, and some of them do damage when they are used where they do
    // not apply (ending a group in a system-controlled application removes an empty occurrence).
    struct PageCommands
    {
        bool end_group = false;
        bool end_group_occ = false;
        bool end_level = false;
        bool end_level_occ = false;
        bool change_occurrences = false; // insert, delete and sort the occurrences of the group
        bool advance_to_end = false;
        bool previous_persistent = false;
        bool partial_save = false;
    };

    PageCommands GetPageCommands(CoreEntryEngineInterface& engine);

    // the forms as they were designed: fields, rosters, texts and boxes with their positions
    void WriteFormData(JsonWriter& json_writer, CoreEntryEngineInterface& engine);

    // the values and the status (not visited, skipped, visited) of the fields of a form, and whether logic
    // hides the value; a negative form index means the form of the current field
    void WriteFieldValues(JsonWriter& json_writer, CoreEntryEngineInterface& engine, int form_index);

    // the case tree (or null when no case is open)
    void WriteCaseTree(JsonWriter& json_writer, CoreEntryEngineInterface& engine);
}
