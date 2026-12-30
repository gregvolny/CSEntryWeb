#include "StdAfx.h"
#include "EngineJson.h"
#include "AddedCases.h"
#include "QuestionTexts.h"
#include <zHtml/PortableLocalhost.h>
#include <zHtml/UseHtmlDialogs.h>
#include <zToolsO/Path.h>
#include <zAppO/Application.h>
#include <zDictO/DDClass.h>
#include <zDictO/ValueSetResponse.h>
#include <zFormO/Block.h>
#include <zFormO/FormFile.h>
#include <zFormO/Roster.h>
#include <zBridgeO/NPff.h>
#include <zEngineO/ResponseProcessor.h>
#include <zEngineO/ValueSet.h>
#include <zLogicO/SpecialFunction.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/CoreEntryPage.h>
#include <zEntryO/CoreEntryPageField.h>
#include <engine/Entdrv.h>
#include <engine/Entifaz.h>
#include <engine/VarT.h>


namespace
{
    // the engine uses wide strings in some places and UTF-8 strings in others
    std::string U8(const wstring_view text_sv)
    {
        return UTF8_TODO::GetUtf8(text_sv);
    }

    const std::string& U8(const std::string& text)
    {
        return text;
    }


    std::string TrimRight(std::string text)
    {
        while( !text.empty() && text.back() == ' ' )
            text.pop_back();

        return text;
    }


    std::string Trim(std::string text)
    {
        text = TrimRight(std::move(text));

        const size_t first_non_space_pos = text.find_first_not_of(' ');

        return ( first_non_space_pos == std::string::npos ) ? std::string() :
                                                              text.substr(first_non_space_pos);
    }


    bool UsesResponses(const CaptureType capture_type)
    {
        return ( capture_type == CaptureType::RadioButton ||
                 capture_type == CaptureType::CheckBox ||
                 capture_type == CaptureType::DropDown ||
                 capture_type == CaptureType::ComboBox ||
                 capture_type == CaptureType::ToggleButton );
    }


    void WriteCaptureType(JsonWriter& json_writer, const CaptureInfo& capture_info)
    {
        // the number is the one that the user interface has always received (0 is a text box)
        const CaptureType capture_type = capture_info.IsSpecified() ? capture_info.GetCaptureType() :
                                                                      CaptureType::TextBox;

        json_writer.Write("captureType", static_cast<int>(capture_type))
                   .Write("captureTypeName", CaptureInfo::GetCaptureTypeName(capture_type));
    }


    void WriteImage(JsonWriter& json_writer, const std::string& image_file_path)
    {
        json_writer.Write("imageFilename", image_file_path);

        // a file of the engine's file system is shown using a URL of the local file server
        if( !image_file_path.empty() )
            json_writer.Write("imageUrl", PortableLocalhost::CreateFileUrl(image_file_path));
    }


    void WriteResponses(JsonWriter& json_writer, const std::vector<std::shared_ptr<const ValueSetResponse>>& responses)
    {
        json_writer.BeginArray("responses");

        for( const std::shared_ptr<const ValueSetResponse>& response : responses )
        {
            if( response == nullptr )
                continue;

            json_writer.BeginObject()
                       .Write("code", response->GetCode())
                       .Write("label", response->GetLabel());

            WriteImage(json_writer, response->GetImageFilePath());

            json_writer.Write("isDiscrete", response->IsDiscrete())
                       .Write("textColor", response->GetTextColor().ToColorInt())
                       .EndObject();
        }

        json_writer.EndArray();
    }


    // The values of the value set that a field has now (logic can set another one than the first of the dictionary),
    // for fields that are not entered by choosing a response: a text box can still show what its codes mean. The
    // refused ones are left out as CEntryDriver::GetResponseProcessor does it for the other fields: when the
    // application says so, and until the user asks for them.
    void WriteCurrentValues(JsonWriter& json_writer, CRunAplEntry& run_apl, const CoreEntryPageField& page_field)
    {
        CEntryDriver& entry_driver = *run_apl.GetEntryDriver();
        const Symbol& symbol = entry_driver.getEngineAreaPtr()->GetSymbolTable().GetAt(page_field.GetSymbol());
        const ValueSet* const value_set = assert_cast<const VART&>(symbol).GetCurrentValueSet();

        if( value_set == nullptr )
            return;

        ResponseProcessor& response_processor = *value_set->GetResponseProcessor();

        if( response_processor.ResponsesIncludeRefused() )
        {
            response_processor.ShowRefusedValue(entry_driver.GetApplication()->GetShowRefusals() ||
                                                ( page_field.IsNumeric() && page_field.GetNumericEngineValue() == REFUSED ));
        }

        WriteResponses(json_writer, response_processor.GetResponses());
    }


    // the occurrence (starting at 1) of the group that the field being entered is in
    int GetOccurrence(const CDEField& field)
    {
        const CDEGroup* const group = field.GetParent();

        return ( group != nullptr && group->GetMaxLoopOccs() > 1 ) ? std::max(group->GetCurOccurrence(), 1) :
                                                                     1;
    }


    void WriteRectangle(JsonWriter& json_writer, const CRect& rectangle)
    {
        json_writer.Write("x", static_cast<int>(rectangle.left))
                   .Write("y", static_cast<int>(rectangle.top))
                   .Write("width", static_cast<int>(rectangle.right - rectangle.left))
                   .Write("height", static_cast<int>(rectangle.bottom - rectangle.top));
    }


    // the name of a font is stored as UTF-16, also where wchar_t has four bytes
    std::string GetFaceName(const LOGFONT& logfont)
    {
        const size_t max_length = std::size(logfont.lfFaceName);
        std::wstring face_name;

        for( size_t i = 0; i < max_length && logfont.lfFaceName[i] != 0; ++i )
        {
            char32_t code_point = logfont.lfFaceName[i];

            // two units that make one character
            if( code_point >= 0xD800 && code_point <= 0xDBFF && ( i + 1 ) < max_length &&
                logfont.lfFaceName[i + 1] >= 0xDC00 && logfont.lfFaceName[i + 1] <= 0xDFFF )
            {
                code_point = 0x10000 + ( ( code_point - 0xD800 ) << 10 ) + ( logfont.lfFaceName[i + 1] - 0xDC00 );
                ++i;
            }

            face_name.push_back(static_cast<wchar_t>(code_point));
        }

        return UTF8_TODO::GetUtf8(face_name);
    }


    void WriteFont(JsonWriter& json_writer, const std::string_view key_sv, const PortableFont& font)
    {
        constexpr LONG BoldWeight = 700; // FW_BOLD

        const LOGFONT& logfont = font.GetLOGFONT();

        json_writer.BeginObject(key_sv)
                   .Write("height", static_cast<int>(logfont.lfHeight))
                   .Write("bold", ( logfont.lfWeight >= BoldWeight ))
                   .Write("italic", ( logfont.lfItalic != 0 ))
                   .Write("underline", ( logfont.lfUnderline != 0 ))
                   .Write("faceName", GetFaceName(logfont));

        // (what is entered in such a font runs from right to left, and its letters are joined)
        if( font.IsArabic() )
            json_writer.Write("isArabic", true);

        json_writer.EndObject();
    }


    // the symbol that the engine knows the field by (a mirror field shows the item of another field)
    int GetItemSymbol(const CDEField& field)
    {
        return ( field.GetDictItem() != nullptr ) ? field.GetDictItem()->GetSymbol() :
                                                    field.GetSymbol();
    }
}



// --------------------------------------------------------------------------
// the lines of a group in another one that repeats
//
// The engine keeps one number of occurrences for each group of the forms: the
// one of the lines that were entered last. When the group is in another one
// that repeats (a form for each person, with a line for each day), these are
// the lines of another person as soon as the operator goes from one to the
// other. So the lines of such a group are counted here, as the engine does it
// when it reads a case (GROUPT::CalculateOccurrence): up to the last one with a value,
// or up to the one that is being entered.
// --------------------------------------------------------------------------

namespace
{
    bool IsInRepeatingGroup(const CDEGroup& group)
    {
        for( const CDEGroup* parent = group.GetParent(); parent != nullptr; parent = parent->GetParent() )
        {
            if( parent->GetMaxLoopOccs() > 1 )
                return true;
        }

        return false;
    }


    // the fields of a group in which something is entered (a mirror only shows what is in another field)
    std::vector<const CDEField*> GetEnteredFields(const CDEGroup& group)
    {
        std::vector<const CDEField*> fields;

        for( int i = 0; i < group.GetNumItems(); ++i )
        {
            const CDEItemBase* const item = group.GetItem(i);

            if( item != nullptr && item->GetItemType() == CDEFormBase::Field && !static_cast<const CDEField*>(item)->IsMirror() )
                fields.emplace_back(static_cast<const CDEField*>(item));
        }

        return fields;
    }


    bool HasValue(CRunAplEntry& run_apl, const std::vector<const CDEField*>& fields, const int occurrence)
    {
        return std::any_of(fields.cbegin(), fields.cend(),
            [&](const CDEField* const field)
            {
                const int symbol = GetItemSymbol(*field);
                return ( symbol > 0 && !SO::IsBlank(run_apl.GetVal(symbol, occurrence)) );
            });
    }


    // the lines that such a group has in the occurrence of the other group that the operator is in
    int CountOccurrences(CRunAplEntry& run_apl, const CDEGroup& group, const CDEField& current_field)
    {
        const std::vector<const CDEField*> fields = GetEnteredFields(group);
        const int current_occurrence = ( current_field.GetParent() == &group ) ? group.GetCurOccurrence() : 0;

        for( int occurrence = group.GetMaxLoopOccs(); occurrence > current_occurrence; --occurrence )
        {
            if( HasValue(run_apl, fields, occurrence) )
                return occurrence;
        }

        return current_occurrence;
    }


    // How many occurrences a group can have at the moment: a field can say it (CEntryrunView::GetDynamicMaxOccs).
    int GetPossibleOccurrences(CRunAplEntry& run_apl, const CDEGroup& group)
    {
        const int max_occurrences = group.GetMaxLoopOccs();

        if( group.GetMaxDEField() == nullptr )
            return max_occurrences;

        const int symbol = group.GetMaxDEField()->GetSymbol();
        const int occurrence = std::max(run_apl.GetEntryDriver()->GetEntryIFaz()->C_GetGroupOcc(symbol), 1);
        const std::string text = Trim(U8(run_apl.GetVal(symbol, occurrence)));

        if( text.empty() || !std::all_of(text.cbegin(), text.cend(), [](const char ch) { return ( ch >= '0' && ch <= '9' ); }) )
            return max_occurrences;

        return std::min(std::atoi(text.c_str()), max_occurrences);
    }
}



// --------------------------------------------------------------------------
// the application
// --------------------------------------------------------------------------

namespace
{
    // An application can bring a page that runs as long as the application is open, without being seen: CSEntry on Windows
    // starts it with the question texts (QSFView::SetUpFormLevelView in cspro/zCapiO/QSFView.cpp).
    std::string GetBackgroundPageUrl(const Application& application, const CNPifFile& pff)
    {
        if( application.GetUseQuestionText() )
        {
            const std::string directory = PortableFunctions::PathGetDirectory(U8(pff.GetAppFName()));

            for( const std::string& file_path : { Path::Combine(directory, "form-qsf.html"),
                                                  Path::Combine(directory, "html", "form-qsf.html") } )
            {
                if( PortableFunctions::FileIsRegular(file_path) )
                    return PortableLocalhost::CreateFileUrl(file_path);
            }
        }

        return std::string();
    }
}


void EngineJson::WriteApplicationInfo(JsonWriter& json_writer, CoreEntryEngineInterface& engine, const bool auto_add)
{
    CNPifFile* const pff = engine.GetPifFile();
    CRunAplEntry* const run_apl = engine.GetRunAplEntry();
    const Application* const application = ( pff != nullptr ) ? pff->GetApplication() : nullptr;

    if( application == nullptr || run_apl == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    json_writer.BeginObject();

    json_writer.Write("name", U8(application->GetName()))
               .Write("label", U8(application->GetLabel()))
               .Write("description", U8(pff->GetEvaluatedAppDescription()))
               .Write("pffPath", U8(pff->GetPifFileName()))
               .Write("applicationPath", U8(pff->GetAppFName()))
               .Write("onExitPffPath", U8(pff->GetOnExitFilename()));

    // the operator
    json_writer.Write("askOperatorId", engine.GetAskOpIDFlag())
               .Write("operatorId", U8(pff->GetOpID()));

    // how cases are entered
    json_writer.Write("isSystemControlled", engine.IsSystemControlled())
               .Write("allowsPartialSave", engine.AllowsPartialSave())
               .Write("hasMultipleLanguages", engine.ContainsMultipleLanguages())
               .Write("hasSync", engine.HasSync())
               .Write("useHtmlDialogs", UseHtmlDialogs());

    // the functions of logic that get what is typed before the field does (see runOnKey in Bindings.cpp)
    json_writer.Write("hasOnKey", run_apl->HasSpecialFunction(SpecialFunction::Code::OnKey))
               .Write("hasOnChar", run_apl->HasSpecialFunction(SpecialFunction::Code::OnChar));

    // what the user interface shows
    json_writer.Write("showCaseTree", engine.GetShowCaseTreeFlag())
               .Write("useQuestionText", application->GetUseQuestionText())
               .Write("backgroundPageUrl", GetBackgroundPageUrl(*application, *pff))
               .Write("showEndCaseMessage", application->GetShowEndCaseMessage())
               .Write("centerForms", application->GetCenterForms())
               .Write("decimalMarkIsComma", application->GetDecimalMarkIsComma())
               .Write("autoAdvanceOnSelection", engine.GetAutoAdvanceOnSelectionFlag())
               .Write("displayCodesAlongsideLabels", engine.GetDisplayCodesAlongsideLabelsFlag())
               .Write("showFieldLabels", application->GetShowFieldLabels())
               .Write("showErrorMessageNumbers", application->GetShowErrorMessageNumbers())
               .Write("comboBoxShowOnlyDiscreteValues", application->GetComboBoxShowOnlyDiscreteValues())
               .Write("showRefusals", engine.GetShowRefusalsFlag());

    // what the PFF does not allow
    json_writer.BeginObject("locks")
               .Write("add", static_cast<bool>(pff->GetAddLockFlag()))
               .Write("modify", static_cast<bool>(pff->GetModifyLockFlag()))
               .Write("delete", static_cast<bool>(pff->GetDeleteLockFlag()))
               .Write("verify", static_cast<bool>(pff->GetVerifyLockFlag()))
               .Write("view", static_cast<bool>(pff->GetViewLockFlag()))
               .Write("caseListing", static_cast<bool>(pff->GetCaseListingLockFlag()))
               .EndObject();

    json_writer.Write("doNotShowCaseListing", engine.DoNotShowCaseListing())
               .Write("startKey", U8(engine.GetStartPffKey()));

    // AutoAdd: when a case has been added, start the next one; FullScreen: no case listing (and no menus)
    json_writer.Write("autoAdd", auto_add)
               .Write("fullScreen", ( pff->GetFullScreenFlag() == FULLSCREEN_NOMENUS ) ? "noMenus" :
                                    ( pff->GetFullScreenFlag() == FULLSCREEN_YES )     ? "yes" :
                                                                                         "no")
               .Write("disableFileOpen", static_cast<bool>(pff->GetFileOpenFlag()));

    // the levels at which a case can start
    json_writer.BeginArray("levels");

    for( const size_t stream_index : engine.GetStartableLevels() )
    {
        json_writer.BeginObject()
                   .Write("index", static_cast<int>(stream_index))
                   .Write("label", U8(engine.GetLevelLabel(stream_index)))
                   .EndObject();
    }

    json_writer.EndArray();

    // the languages
    json_writer.BeginArray("languages");

    for( const Language& language : run_apl->GetLanguages(false) )
    {
        json_writer.BeginObject()
                   .Write("name", language.GetName())
                   .Write("label", language.GetLabel())
                   .EndObject();
    }

    json_writer.EndArray();

    json_writer.Write("currentLanguage", run_apl->GetEntryDriver()->GetCurrentLanguageName());

    json_writer.EndObject();
}


void EngineJson::WriteState(JsonWriter& json_writer, CoreEntryEngineInterface* const engine)
{
    CRunAplEntry* const run_apl = ( engine != nullptr ) ? engine->GetRunAplEntry() : nullptr;

    json_writer.BeginObject();

    json_writer.Write("applicationLoaded", ( run_apl != nullptr ));

    if( run_apl != nullptr )
    {
        const bool started = run_apl->HasStarted();
        const bool case_open = ( engine->GetCurrentEntryPage() != nullptr );

        json_writer.Write("started", started)
                   .Write("caseOpen", case_open)
                   .Write("stopCode", engine->GetStopCode())
                   .Write("isSystemControlled", engine->IsSystemControlled());

        // (no case is "open" while the engine is between two fields, but logic can show something then, so the operator
        // may want to know whether something would be lost)
        if( started )
        {
            json_writer.Write("mode", run_apl->InAddMode()    ? "add" :
                                      run_apl->InModifyMode() ? "modify" :
                                                                "verify")
                       .Write("caseModified", ( engine->GetCaseModifiedFlagIfNotModified() == nullptr ));
        }

        if( case_open )
            json_writer.Write("level", run_apl->GetCurrentLevel());
    }

    json_writer.EndObject();
}



// --------------------------------------------------------------------------
// the cases
// --------------------------------------------------------------------------

void EngineJson::WriteCases(JsonWriter& json_writer, CoreEntryEngineInterface& engine, const bool sort_ascending)
{
    std::map<size_t, std::string> level_labels;

    json_writer.BeginArray();

    for( const CoreEntryEngineInterface::CaseSummaryWithLatLong& case_summary_with_lat_long : engine.GetSequentialCaseIds(sort_ascending) )
    {
        const CaseSummary& case_summary = case_summary_with_lat_long.case_summary;
        const size_t stream_index = case_summary.GetStreamIndex();

        auto level_label_lookup = level_labels.find(stream_index);

        if( level_label_lookup == level_labels.end() )
            level_label_lookup = level_labels.try_emplace(stream_index, U8(engine.GetLevelLabel(stream_index))).first;

        json_writer.BeginObject()
                   .Write("key", case_summary.GetKey())
                   .Write("ids", case_summary.GetKey()) // the name that the user interface has always used
                   .Write("label", case_summary.GetCaseLabelOrKey())
                   .Write("note", case_summary.GetCaseNote())
                   .Write("position", case_summary.GetPositionInRepository())
                   .Write("isPartial", case_summary.IsPartial())
                   .Write("levelIndex", static_cast<int>(stream_index))
                   .Write("levelLabel", level_label_lookup->second)
                   .EndObject();
    }

    json_writer.EndArray();
}



// --------------------------------------------------------------------------
// the page: the field that is being entered
// --------------------------------------------------------------------------

namespace
{
    void WritePageField(JsonWriter& json_writer, CRunAplEntry& run_apl, const CoreEntryPageField& page_field)
    {
        const CaptureInfo& capture_info = page_field.GetEvaluatedCaptureInfo();
        const CaptureType capture_type = capture_info.GetCaptureType();
        const CDEField* const form_field = page_field.GetField();
        const bool numeric = page_field.IsNumeric();

        json_writer.BeginObject();

        json_writer.Write("name", U8(page_field.GetName()))
                   .Write("label", U8(page_field.GetLabel()))
                   .Write("isReadOnly", page_field.IsReadOnly())
                   .Write("symbol", page_field.GetSymbol())
                   .Write("isMirror", page_field.IsMirror())
                   .Write("isNumeric", numeric);

        if( page_field.GetQuestionTextUrl() != nullptr )
            json_writer.Write("questionTextUrl", *page_field.GetQuestionTextUrl());

        if( page_field.GetHelpTextUrl() != nullptr )
            json_writer.Write("helpTextUrl", *page_field.GetHelpTextUrl());

        const SharableString note = page_field.GetNote();
        json_writer.Write("note", note.IsSet() ? *note : std::string());

        WriteCaptureType(json_writer, capture_info);

        // the value
        json_writer.Write("dataBuffer", U8(page_field.GetDataBuffer()));

        if( numeric )
        {
            json_writer.Write("integerPartLength", page_field.GetIntegerPartLength())
                       .Write("fractionalPartLength", page_field.GetFractionalPartLength());

            // a blank field has no numeric value
            const double numeric_value = page_field.GetNumericValue();

            if( numeric_value != NOTAPPL )
                json_writer.Write("numericValue", numeric_value);
        }

        else
        {
            json_writer.Write("alphaLength", page_field.GetAlphaLength())
                       .Write("isUpperCase", ( capture_type == CaptureType::TextBox || capture_type == CaptureType::ComboBox ) && page_field.IsUpperCase())
                       .Write("isMultiline", ( capture_type == CaptureType::TextBox ) && page_field.IsMultiline())
                       .Write("alphaValue", TrimRight(U8(page_field.GetAlphaValue())));
        }

        // how the field looks in CSEntry on Windows: tick marks are used unless the text box is one for any text
        if( form_field != nullptr )
        {
            const bool use_unicode_text_box = form_field->UseUnicodeTextBox();
            const bool arabic_font = form_field->GetFont().IsArabic();

            json_writer.Write("useUnicodeTextBox", use_unicode_text_box)
                       .Write("isArabic", arabic_font)
                       .Write("tickmarks", ( numeric || ( !use_unicode_text_box && !arabic_font ) ))
                       .Write("isSequential", form_field->IsSequential())
                       .Write("isPersistent", form_field->IsPersistent())
                       .Write("requireEnter", form_field->IsEnterKeyRequired())
                       .Write("occurrence", GetOccurrence(*form_field));
        }

        // what depends on how the value is captured
        if( capture_type == CaptureType::Date )
        {
            // the format with the letters that date pickers use: yyyy, MM and dd
            std::string date_format = capture_info.GetExtended<DateCaptureInfo>().GetFormat();

            for( char& ch : date_format )
            {
                ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));

                if( ch == 'm' )
                    ch = 'M';
            }

            json_writer.Write("dateFormat", date_format);
        }

        else if( capture_type == CaptureType::Slider )
        {
            double min_value = 0;
            double max_value = 0;
            double step = 0;
            page_field.GetSliderProperties(min_value, max_value, step);

            json_writer.Write("sliderMinValue", min_value)
                       .Write("sliderMaxValue", max_value)
                       .Write("sliderStep", step);
        }

        if( UsesResponses(capture_type) )
        {
            WriteResponses(json_writer, page_field.GetResponses());

            json_writer.BeginArray("selectedResponses");

            for( const size_t selected_response : page_field.GetSelectedResponses() )
                json_writer.Write(static_cast<int>(selected_response));

            json_writer.EndArray();

            if( capture_type == CaptureType::CheckBox )
            {
                const int max_checkbox_selections = page_field.GetMaxCheckboxSelections();

                if( max_checkbox_selections > 0 )
                    json_writer.Write("maxCheckboxSelections", max_checkbox_selections);
            }

            else
            {
                json_writer.Write("selectedIndex", page_field.GetSelectedResponses().empty() ? -1 :
                                                                                               static_cast<int>(page_field.GetSelectedResponses().front()));
            }
        }

        else
        {
            WriteCurrentValues(json_writer, run_apl, page_field);
        }

        // where the field is in the case
        const C3DIndexes& indexes = page_field.GetIndexes();

        json_writer.BeginArray("indexes")
                   .Write(indexes.getIndexValue(0))
                   .Write(indexes.getIndexValue(1))
                   .Write(indexes.getIndexValue(2))
                   .EndArray();

        json_writer.EndObject();
    }


    // A number that counts by itself (the property "Sequential": the line numbers of a roster). What belongs
    // into the field is one more than the occurrence before has, or else the number of the occurrence. The
    // engine works it out for an empty field and leaves it in the field of the form
    // (CsDriver::ProcessSequentialFld). Showing it there, and asking when the operator enters another number,
    // is done by the window of CSEntry on Windows (CMainFrame::OnSetSequential, and
    // CEntryrunView::OutOfSequence, whose rule this is), and here by the page.
    void WriteSequence(JsonWriter& json_writer, CRunAplEntry& run_apl, const CDEField& field)
    {
        if( !field.IsSequential() || field.GetDictItem() == nullptr || !IsNumeric(*field.GetDictItem()) )
            return;

        const CDEGroup* group = field.GetParent();

        while( group != nullptr && group->GetMaxLoopOccs() == 1 )
            group = group->GetParent();

        if( group == nullptr )
            return;

        const int symbol = GetItemSymbol(field);
        const int occurrence = group->GetCurOccurrence();
        int number = occurrence;

        if( occurrence > 1 )
        {
            const int previous_number = std::atoi(U8(run_apl.GetVal(symbol, occurrence - 1)).c_str());

            if( previous_number != 0 )
                number = previous_number + 1;
        }

        // the engine proposes the number in an empty field, but not while a case is modified
        CEntryDriver& entry_driver = *run_apl.GetEntryDriver();
        const bool modification = ( entry_driver.IsModification() &&
                                    entry_driver.GetPartialMode() != ADD_MODE &&
                                    !entry_driver.GetEntryIFaz()->C_IsNewNode() );
        const bool proposed = ( !modification &&
                                Trim(U8(run_apl.GetVal(symbol, occurrence))).empty() &&
                                Trim(U8(field.GetData())) == std::to_string(number) );

        json_writer.BeginObject("sequence")
                   .Write("number", number)
                   .Write("isProposed", proposed)
                   .EndObject();
    }


    // Where the plus key of the number pad goes in an application that the operator controls: the property
    // "Skip To" of a field names something beside the field, or the end of the occurrence. The rule is the one
    // of CEntryrunView::OnPlusKey. Without the property the key does what the Enter key does.
    void WritePlusKey(JsonWriter& json_writer, const CDEField& field)
    {
        const std::string& target_name = field.GetPlusTarget();
        const CDEGroup* const group = field.GetParent();
        const CDEItemBase* target = nullptr;
        const CDEGroup* group_of_target = group;

        for( int i = 0; target == nullptr && !target_name.empty() && group != nullptr && i < group->GetNumItems(); ++i )
        {
            const CDEItemBase* const item = group->GetItem(i);

            if( item == nullptr || !SO::EqualsNoCase(target_name, U8(item->GetName())) )
                continue;

            if( item->isA(CDEFormBase::Field) || item->isA(CDEFormBase::Block) )
            {
                target = item;
            }

            // of a group: what is entered first in it
            else if( item->isA(CDEFormBase::Group) || item->isA(CDEFormBase::Roster) )
            {
                group_of_target = static_cast<const CDEGroup*>(item);

                for( int j = 0; target == nullptr && j < group_of_target->GetNumItems(); ++j )
                {
                    if( group_of_target->GetItem(j)->isA(CDEFormBase::Field) || group_of_target->GetItem(j)->isA(CDEFormBase::Block) )
                        target = group_of_target->GetItem(j);
                }
            }
        }

        json_writer.BeginObject("plusKey");

        if( SO::EqualsNoCase(target_name, "<END>") )
        {
            json_writer.Write("command", "endGroupOcc");
        }

        // (the form is the one of the group: a compiled application does not say on which form a block is)
        else if( target == nullptr || group_of_target->GetFormNum() != field.GetFormNum() )
        {
            json_writer.Write("command", "nextField");
        }

        else if( target->isA(CDEFormBase::Block) )
        {
            json_writer.Write("command", "moveToBlock")
                       .Write("symbol", target->GetSymbol());
        }

        else
        {
            json_writer.Write("command", "moveToField")
                       .Write("symbol", GetItemSymbol(*static_cast<const CDEField*>(target)));
        }

        json_writer.EndObject();
    }
}


void EngineJson::WritePage(JsonWriter& json_writer, CoreEntryEngineInterface& engine)
{
    CoreEntryPage* const page = engine.GetCurrentEntryPage();

    if( page == nullptr || page->GetField() == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    const CDEField* const current_field = page->GetField();
    const std::vector<CoreEntryPageField>& page_fields = page->GetPageFields();

    json_writer.BeginObject();

    json_writer.Write("blockName", U8(page->GetBlockName()))
               .Write("blockLabel", U8(page->GetBlockLabel()))
               .Write("occurrenceLabel", page->GetOccurrenceLabel());

    if( page->GetBlockQuestionTextUrl() != nullptr )
        json_writer.Write("blockQuestionTextUrl", *page->GetBlockQuestionTextUrl());

    if( page->GetBlockHelpTextUrl() != nullptr )
        json_writer.Write("blockHelpTextUrl", *page->GetBlockHelpTextUrl());

    // what is shown above the form: the texts of the level, the form, the block and the field together
    const QuestionTexts::Urls question_text_urls = QuestionTexts::Get(engine);

    if( !question_text_urls.question_text.empty() )
        json_writer.Write("questionTextUrl", question_text_urls.question_text);

    if( !question_text_urls.help_text.empty() )
        json_writer.Write("helpTextUrl", question_text_urls.help_text);

    // the fields
    int current_field_index = 0;

    json_writer.BeginArray("fields");

    for( size_t i = 0; i < page_fields.size(); ++i )
    {
        if( page_fields[i].GetField() == current_field )
            current_field_index = static_cast<int>(i);

        WritePageField(json_writer, *engine.GetRunAplEntry(), page_fields[i]);
    }

    json_writer.EndArray();

    json_writer.Write("currentFieldIndex", current_field_index)
               .Write("caseNumber", AddedCases::GetNumberOfStartedCases())
               .Write("stopCode", engine.GetStopCode())
               .Write("isSystemControlled", engine.IsSystemControlled());

    // where the field is on the forms
    json_writer.Write("fieldName", U8(current_field->GetName()))
               .Write("fieldSymbol", GetItemSymbol(*current_field))
               .Write("occurrence", GetOccurrence(*current_field))
               .Write("formIndex", current_field->GetFormNum());

    CRunAplEntry* const run_apl = engine.GetRunAplEntry();
    const CDEFormFile* const form_file = ( run_apl != nullptr ) ? run_apl->GetFormFileInProcess() : nullptr;

    if( form_file != nullptr )
    {
        json_writer.Write("formFileName", U8(form_file->GetName()));

        if( current_field->GetFormNum() >= 0 && current_field->GetFormNum() < form_file->GetNumForms() )
            json_writer.Write("formName", U8(form_file->GetForm(current_field->GetFormNum())->GetName()));
    }

    const CDEGroup* const group = current_field->GetParent();

    if( group != nullptr )
    {
        int total_occurrences = group->GetTotalOccs();
        int data_occurrences = group->GetDataOccs();

        if( run_apl != nullptr && group->GetMaxLoopOccs() > 1 && IsInRepeatingGroup(*group) )
            total_occurrences = data_occurrences = CountOccurrences(*run_apl, *group, *current_field);

        json_writer.BeginObject("group")
                   .Write("name", U8(group->GetName()))
                   .Write("label", U8(group->GetLabel()))
                   .Write("isRoster", group->isA(CDEFormBase::Roster))
                   .Write("occurrence", group->GetCurOccurrence())
                   .Write("totalOccurrences", total_occurrences)
                   .Write("dataOccurrences", data_occurrences)
                   .Write("maxOccurrences", group->GetMaxLoopOccs())
                   .Write("possibleOccurrences", ( run_apl != nullptr ) ? GetPossibleOccurrences(*run_apl, *group) :
                                                                          group->GetMaxLoopOccs())
                   .EndObject();
    }

    if( run_apl != nullptr )
    {
        json_writer.Write("level", run_apl->GetCurrentLevel())
                   .Write("mode", run_apl->InAddMode()    ? "add" :
                                  run_apl->InModifyMode() ? "modify" :
                                                            "verify");

        WriteSequence(json_writer, *run_apl, *current_field);

        if( !engine.IsSystemControlled() )
            WritePlusKey(json_writer, *current_field);
    }

    const PageCommands commands = GetPageCommands(engine);

    json_writer.BeginObject("commands")
               .Write("endGroup", commands.end_group)
               .Write("endGroupOcc", commands.end_group_occ)
               .Write("endLevel", commands.end_level)
               .Write("endLevelOcc", commands.end_level_occ)
               .Write("changeOccurrences", commands.change_occurrences)
               .Write("advanceToEnd", commands.advance_to_end)
               .Write("previousPersistent", commands.previous_persistent)
               .Write("partialSave", commands.partial_save)
               .EndObject();

    json_writer.EndObject();
}


EngineJson::PageCommands EngineJson::GetPageCommands(CoreEntryEngineInterface& engine)
{
    PageCommands commands;

    CRunAplEntry* const run_apl = engine.GetRunAplEntry();
    const CoreEntryPage* const page = engine.GetCurrentEntryPage();

    if( run_apl == nullptr || page == nullptr || page->GetField() == nullptr )
        return commands;

    const bool add_mode = run_apl->InAddMode();
    const bool modify_mode = run_apl->InModifyMode();

    if( !add_mode && !modify_mode )
        return commands;

    const CDEField* const field = page->GetField();
    const CDEGroup* const group = field->GetParent();
    const CDictItem* const dict_item = field->GetDictItem();

    const bool path_on = run_apl->IsPathOn();
    const bool id_field = ( dict_item != nullptr && dict_item->GetRecord()->GetSonNumber() == COMMON );
    const bool free_movement = ( group != nullptr && group->isA(CDEFormBase::Roster) &&
                                 static_cast<const CDERoster*>(group)->UsingFreeMovement() );
    const bool below_root_level = ( run_apl->GetCurrentLevel() > run_apl->GetCaseRootLevel() );
    const bool new_case = run_apl->IsNewCase();

    // CMainFrame::OnUpdateNextGroup and OnUpdateNextGroupOcc
    commands.end_group = ( ( free_movement || !path_on ) && !id_field );
    commands.end_group_occ = ( !path_on && !id_field );

    // CMainFrame::OnUpdateNextLevel and OnUpdateNextLevelOcc
    commands.end_level = ( modify_mode || ( !path_on && ( below_root_level || !new_case ) ) );
    commands.end_level_occ = ( modify_mode || ( path_on ? !new_case : ( below_root_level || !new_case ) ) );

    // CMainFrame::OnUpdateInsertGroupocc, OnUpdateDeleteGrpocc and OnUpdateSortgrpocc
    if( group != nullptr && group->GetMaxLoopOccs() > 1 )
    {
        const int occurrences = ( modify_mode && run_apl->IsAutoEndGroup() ) ? group->GetDataOccs() :
                                                                               group->GetTotalOccs();
        commands.change_occurrences = ( occurrences <= group->GetMaxLoopOccs() );
    }

    // CMainFrame::OnUpdateAdvtoend
    commands.advance_to_end = path_on;

    // The menu of CSEntry offers this only in an application that the operator controls (OnUpdatePreviousPersistent), but
    // its key works in all of them (F7 in CDEEdit::OnKeyDown, cspro/CSEntry/DEEdit.cpp). It is the only way back to a
    // persistent field when the application is system-controlled: without it the value of the first case stays for ever.
    commands.previous_persistent = engine.HasPersistentFields();

    // CMainFrame::OnUpdatePartialSaveCase
    commands.partial_save = ( engine.AllowsPartialSave() &&
                              engine.GetCaseModifiedFlagIfNotModified() == nullptr &&
                              ( below_root_level || run_apl->QidReady(run_apl->GetCurrentLevel()) ) );

    return commands;
}



// --------------------------------------------------------------------------
// the forms
// --------------------------------------------------------------------------

namespace
{
    void WriteFormField(JsonWriter& json_writer, const CDEField& field)
    {
        const CDEText& field_text = field.GetCDEText();
        const CRect& text_dims = field_text.GetDims();

        json_writer.BeginObject();

        json_writer.Write("name", U8(field.GetName()))
                   .Write("label", U8(field.GetLabel()))
                   .Write("symbol", GetItemSymbol(field))
                   .Write("formIndex", field.GetFormNum());

        WriteRectangle(json_writer, field.GetDims());

        // the text that goes with the field
        json_writer.Write("textX", static_cast<int>(text_dims.left))
                   .Write("textY", static_cast<int>(text_dims.top))
                   .Write("textWidth", static_cast<int>(text_dims.right - text_dims.left))
                   .Write("textHeight", static_cast<int>(text_dims.bottom - text_dims.top))
                   .Write("text", U8(field_text.GetText()))
                   .Write("textColor", static_cast<int>(field_text.GetColor().ToCOLORREF()));

        WriteFont(json_writer, "textFont", field_text.GetFont());
        WriteFont(json_writer, "font", field.GetFont());

        json_writer.Write("isProtected", field.IsProtected())
                   .Write("isSequential", field.IsSequential())
                   .Write("isMirror", field.IsMirror())
                   .Write("isPersistent", field.IsPersistent())
                   .Write("isAutoIncrement", field.IsAutoIncrement())
                   .Write("requireEnter", field.IsEnterKeyRequired())
                   .Write("isUpperCase", field.IsUpperCase())
                   .Write("useUnicodeTextBox", field.UseUnicodeTextBox())
                   .Write("isMultiline", field.AllowMultiLine());

        const CDictItem* const dict_item = field.GetDictItem();

        if( dict_item != nullptr )
        {
            json_writer.Write("itemName", dict_item->GetName())
                       .Write("length", static_cast<int>(dict_item->GetLen()))
                       .Write("decimals", static_cast<int>(dict_item->GetDecimal()))
                       .Write("isNumeric", IsNumeric(*dict_item))
                       .Write("zeroFill", dict_item->GetZeroFill())
                       .Write("decimalChar", dict_item->GetDecChar());

            WriteCaptureType(json_writer, field.GetEvaluatedCaptureInfo());
        }

        json_writer.EndObject();
    }


    // what stands before the lines of a roster
    void WriteStubTexts(JsonWriter& json_writer, const CDERoster& roster)
    {
        json_writer.BeginArray("stubTexts");

        const CDETextSet& stub_text_set = roster.GetStubTextSet();

        for( size_t i = 0; i < stub_text_set.GetNumTexts(); ++i )
            json_writer.Write(U8(stub_text_set.GetText(i).GetText()));

        json_writer.EndArray();
    }


    void WriteFormRoster(JsonWriter& json_writer, const CDERoster& roster)
    {
        json_writer.BeginObject();

        json_writer.Write("name", U8(roster.GetName()))
                   .Write("label", U8(roster.GetLabel()))
                   .Write("formIndex", roster.GetFormNum());

        WriteRectangle(json_writer, roster.GetDims());

        json_writer.Write("maxOccurrences", roster.GetMaxLoopOccs())
                   .Write("orientation", ( roster.GetOrientation() == RosterOrientation::Horizontal ) ? "Horizontal" : "Vertical")
                   .Write("freeMovement", roster.UsingFreeMovement())
                   .Write("freeMovementMode", static_cast<int>(roster.GetFreeMovement())) // 0: disabled; 1: horizontal; 2: vertical
                   .Write("fieldRowHeight", roster.GetFieldRowHeight())
                   .Write("headingRowHeight", roster.GetHeadingRowHeight())
                   .Write("stubColWidth", roster.GetStubColWidth())
                   .Write("colWidth", roster.GetColWidth())
                   .Write("rightToLeft", roster.GetRightToLeft())
                   .Write("useOccurrenceLabels", roster.GetUseOccurrenceLabels());

        // the columns (the first one is the column of the stubs and has no fields)
        json_writer.BeginArray("columns");

        for( int c = 0; c < roster.GetNumCols(); ++c )
        {
            const CDECol* const column = roster.GetCol(c);

            if( column == nullptr )
                continue;

            json_writer.BeginObject()
                       .Write("width", column->GetWidth())
                       .Write("heading", U8(column->GetHeaderText().GetText()))
                       .Write("offsetX", static_cast<int>(column->GetOffset().x))
                       .Write("offsetY", static_cast<int>(column->GetOffset().y));

            json_writer.BeginArray("fields");

            for( int f = 0; f < column->GetNumFields(); ++f )
            {
                if( column->GetField(f) != nullptr )
                    WriteFormField(json_writer, *column->GetField(f));
            }

            json_writer.EndArray();

            json_writer.EndObject();
        }

        json_writer.EndArray();

        // the fields in the order in which they are entered
        json_writer.BeginArray("fields");

        for( int i = 0; i < roster.GetNumItems(); ++i )
        {
            const CDEItemBase* const item = roster.GetItem(i);

            if( item != nullptr && item->GetItemType() == CDEFormBase::Field )
                WriteFormField(json_writer, *static_cast<const CDEField*>(item));
        }

        json_writer.EndArray();

        WriteStubTexts(json_writer, roster);

        json_writer.EndObject();
    }


    void WriteFormText(JsonWriter& json_writer, const CDEText& text)
    {
        json_writer.BeginObject()
                   .Write("text", U8(text.GetText()));

        WriteRectangle(json_writer, text.GetDims());

        WriteFont(json_writer, "font", text.GetFont());

        json_writer.Write("color", static_cast<int>(text.GetColor().ToCOLORREF()))
                   .EndObject();
    }


    void WriteFormBox(JsonWriter& json_writer, const CDEBox& box)
    {
        const BoxType box_type = box.GetBoxType();

        json_writer.BeginObject();

        WriteRectangle(json_writer, box.GetDims());

        json_writer.Write("boxType", static_cast<int>(box_type))
                   .Write("boxTypeStr", ( box_type == BoxType::Raised ) ? "raised" :
                                        ( box_type == BoxType::Thin )   ? "thin" :
                                        ( box_type == BoxType::Thick )  ? "thick" :
                                                                          "etched")
                   .EndObject();
    }


    void WriteForm(JsonWriter& json_writer, const CDEForm& form, const int form_index)
    {
        const CRect& dims = form.GetDims();

        json_writer.BeginObject();

        json_writer.Write("name", U8(form.GetName()))
                   .Write("label", U8(form.GetLabel()))
                   .Write("index", form_index)
                   .Write("width", static_cast<int>(dims.right - dims.left))
                   .Write("height", static_cast<int>(dims.bottom - dims.top))
                   .Write("backgroundColor", static_cast<int>(form.GetBackgroundColor().ToCOLORREF()))
                   .Write("questionTextHeight", static_cast<int>(form.GetQuestionTextHeight()));

        // the items of each kind
        auto write_items = [&](const char* const key, const CDEFormBase::eItemType item_type)
        {
            json_writer.BeginArray(key);

            for( int i = 0; i < form.GetNumItems(); ++i )
            {
                const CDEItemBase* const item = form.GetItem(i);

                if( item == nullptr || item->GetItemType() != item_type )
                    continue;

                if( item_type == CDEFormBase::Field )
                {
                    WriteFormField(json_writer, *static_cast<const CDEField*>(item));
                }

                else if( item_type == CDEFormBase::Roster )
                {
                    WriteFormRoster(json_writer, *static_cast<const CDERoster*>(item));
                }

                else
                {
                    WriteFormText(json_writer, *static_cast<const CDEText*>(item));
                }
            }

            json_writer.EndArray();
        };

        write_items("fields", CDEFormBase::Field);
        write_items("rosters", CDEFormBase::Roster);
        write_items("texts", CDEFormBase::Text);

        json_writer.BeginArray("boxes");

        const CDEBoxSet& box_set = form.GetBoxSet();

        for( size_t i = 0; i < box_set.GetNumBoxes(); ++i )
            WriteFormBox(json_writer, box_set.GetBox(i));

        json_writer.EndArray();

        json_writer.EndObject();
    }
}


void EngineJson::WriteFormData(JsonWriter& json_writer, CoreEntryEngineInterface& engine)
{
    const CNPifFile* const pff = engine.GetPifFile();
    const Application* const application = ( pff != nullptr ) ? pff->GetApplication() : nullptr;

    if( application == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    json_writer.BeginObject();

    json_writer.Write("success", true)
               .Write("applicationName", U8(application->GetLabel()))
               .Write("useQuestionText", application->GetUseQuestionText())
               .Write("centerForms", application->GetCenterForms());

    json_writer.BeginArray("formFiles");

    for( const std::shared_ptr<CDEFormFile>& form_file : application->GetRuntimeFormFiles() )
    {
        if( form_file == nullptr )
            continue;

        const FieldColors field_colors = form_file->GetEvaluatedFieldColors();

        // a form file that comes from a .pen file can have no dictionary name of its own, so the name
        // is taken from the dictionary that the form file is attached to, when there is one
        const CDataDict* const dictionary = form_file->GetDictionary();
        const std::string& dictionary_name = ( dictionary != nullptr ) ? dictionary->GetName() :
                                                                         form_file->GetDictionaryName();

        json_writer.BeginObject()
                   .Write("name", U8(form_file->GetName()))
                   .Write("label", U8(form_file->GetLabel()))
                   .Write("dictionaryName", dictionary_name)
                   .Write("pathOn", form_file->IsPathOn());

        // the colors of the fields, as Windows COLORREF values (0x00BBGGRR)
        json_writer.BeginObject("fieldColors")
                   .Write("unvisited", static_cast<int>(field_colors.GetColor(FieldStatus::Unvisited).ToCOLORREF()))
                   .Write("visited", static_cast<int>(field_colors.GetColor(FieldStatus::Visited).ToCOLORREF()))
                   .Write("current", static_cast<int>(field_colors.GetColor(FieldStatus::Current).ToCOLORREF()))
                   .Write("skipped", static_cast<int>(field_colors.GetColor(FieldStatus::Skipped).ToCOLORREF()))
                   .EndObject();

        json_writer.BeginArray("forms");

        for( int i = 0; i < form_file->GetNumForms(); ++i )
        {
            if( form_file->GetForm(i) != nullptr )
                WriteForm(json_writer, *form_file->GetForm(i), i);
        }

        json_writer.EndArray();

        json_writer.EndObject();
    }

    json_writer.EndArray();

    json_writer.EndObject();
}



// --------------------------------------------------------------------------
// the values of the fields of a form
// --------------------------------------------------------------------------

namespace
{
    void WriteFieldValue(JsonWriter& json_writer, CRunAplEntry& run_apl, const CDEField& field, const int occurrence)
    {
        const int symbol = GetItemSymbol(field);

        json_writer.BeginObject()
                   .Write("name", U8(field.GetName()))
                   .Write("symbol", symbol);

        if( symbol > 0 )
        {
            // the status: 0 when the field has not been entered, 1 when it was skipped, 2 when it was entered
            json_writer.Write("value", U8(run_apl.GetVal(symbol, occurrence)))
                       .Write("status", run_apl.GetStatus(symbol, occurrence));

            // logic can hide what is in a field (see FieldAttributes.cpp): the field stays, its text cannot be read
            if( field.IsHidden() )
                json_writer.Write("isHidden", true);

            // (logic can also protect a field, and lift the protection, so the form does not say this once for all)
            if( field.IsProtected() )
                json_writer.Write("isProtected", true);
        }

        json_writer.EndObject();
    }
}


void EngineJson::WriteFieldValues(JsonWriter& json_writer, CoreEntryEngineInterface& engine, int form_index)
{
    CoreEntryPage* const page = engine.GetCurrentEntryPage();
    CRunAplEntry* const run_apl = engine.GetRunAplEntry();
    const CDEFormFile* const form_file = ( page != nullptr && page->GetField() != nullptr && run_apl != nullptr ) ? run_apl->GetFormFileInProcess() :
                                                                                                                    nullptr;

    if( form_file != nullptr && form_index < 0 )
        form_index = page->GetField()->GetFormNum();

    const CDEForm* const form = ( form_file != nullptr && form_index >= 0 && form_index < form_file->GetNumForms() ) ? form_file->GetForm(form_index) :
                                                                                                                       nullptr;

    if( form == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    const CDEField* const current_field = page->GetField();

    json_writer.BeginObject();

    json_writer.Write("formIndex", form_index)
               .Write("formName", U8(form->GetName()))
               .Write("currentFieldName", U8(current_field->GetName()))
               .Write("currentFieldSymbol", GetItemSymbol(*current_field))
               .Write("currentFormIndex", current_field->GetFormNum())
               .Write("currentOccurrence", ( current_field->GetParent() != nullptr ) ? current_field->GetParent()->GetCurOccurrence() : 0);

    // the fields that are not in a roster
    json_writer.BeginArray("fields");

    for( int i = 0; i < form->GetNumItems(); ++i )
    {
        const CDEItemBase* const item = form->GetItem(i);

        if( item != nullptr && item->GetItemType() == CDEFormBase::Field )
        {
            const CDEField& field = *static_cast<const CDEField*>(item);
            WriteFieldValue(json_writer, *run_apl, field, field.GetRuntimeOccurrence());
        }
    }

    json_writer.EndArray();

    // the rosters, one row for each occurrence that exists or that logic has put something in
    json_writer.BeginArray("rosters");

    for( int i = 0; i < form->GetNumItems(); ++i )
    {
        const CDEItemBase* const item = form->GetItem(i);

        if( item == nullptr || item->GetItemType() != CDEFormBase::Roster )
            continue;

        const CDERoster& roster = *static_cast<const CDERoster*>(item);

        std::vector<const CDEField*> roster_fields;

        for( int c = 0; c < roster.GetNumCols(); ++c )
        {
            const CDECol* const column = roster.GetCol(c);

            for( int f = 0; column != nullptr && f < column->GetNumFields(); ++f )
            {
                if( column->GetField(f) != nullptr )
                    roster_fields.emplace_back(column->GetField(f));
            }
        }

        int current_occurrence = roster.GetCurOccurrence();
        int total_occurrences = roster.GetTotalOccs();
        int data_occurrences = roster.GetDataOccs();

        if( IsInRepeatingGroup(roster) )
        {
            // (which line was the last one is not known of the other occurrences of the form either)
            if( current_field->GetParent() != &roster )
                current_occurrence = 0;

            total_occurrences = data_occurrences = CountOccurrences(*run_apl, roster, *current_field);
        }

        int occurrences = std::min(std::max({ total_occurrences, data_occurrences, current_occurrence }),
                                   roster.GetMaxLoopOccs());

        const int possible_occurrences = GetPossibleOccurrences(*run_apl, roster);

        // Logic can fill in lines that the operator has not come to yet. They do not count as occurrences, but CSEntry
        // shows what is in them (CDEGrid::SetGridData).
        for( int occurrence = possible_occurrences; occurrence > occurrences; --occurrence )
        {
            if( HasValue(*run_apl, roster_fields, occurrence) )
                occurrences = occurrence;
        }

        json_writer.BeginObject()
                   .Write("name", U8(roster.GetName()))
                   .Write("currentOccurrence", current_occurrence)
                   .Write("totalOccurrences", total_occurrences)
                   .Write("dataOccurrences", data_occurrences)
                   .Write("maxOccurrences", roster.GetMaxLoopOccs())
                   .Write("possibleOccurrences", possible_occurrences);

        // (logic can give the lines other texts: setocclabel)
        WriteStubTexts(json_writer, roster);

        json_writer.BeginArray("rows");

        for( int occurrence = 1; occurrence <= occurrences; ++occurrence )
        {
            json_writer.BeginObject()
                       .Write("occurrence", occurrence)
                       .BeginArray("fields");

            for( const CDEField* const roster_field : roster_fields )
                WriteFieldValue(json_writer, *run_apl, *roster_field, occurrence);

            json_writer.EndArray()
                       .EndObject();
        }

        json_writer.EndArray();

        json_writer.EndObject();
    }

    json_writer.EndArray();

    json_writer.EndObject();
}



// --------------------------------------------------------------------------
// the case tree
// --------------------------------------------------------------------------

namespace
{
    const char* ToString(const CaseTreeNode::Type type)
    {
        return ( type == CaseTreeNode::Type::LEVEL )                  ? "level" :
               ( type == CaseTreeNode::Type::GROUP_SINGLE )           ? "group" :
               ( type == CaseTreeNode::Type::GROUP_WITH_OCCURRENCES ) ? "groupWithOccurrences" :
               ( type == CaseTreeNode::Type::GROUP_OCC )              ? "groupOccurrence" :
                                                                        "field";
    }


    const char* ToString(const CaseTreeNode::Color color)
    {
        return ( color == CaseTreeNode::Color::PARENT )       ? "parent" :
               ( color == CaseTreeNode::Color::NEVERVISITED ) ? "neverVisited" :
               ( color == CaseTreeNode::Color::SKIPPED )      ? "skipped" :
               ( color == CaseTreeNode::Color::VISITED )      ? "visited" :
               ( color == CaseTreeNode::Color::CURRENT )      ? "current" :
                                                                "protected";
    }


    // The case tree shows all occurrences of all groups, and the portable code gives each group as many lines as the
    // one that was entered last has (see "the lines of a group in another one that repeats"). While this object exists,
    // the groups that are in another one have the largest number that one of them needs; the lines that are too many
    // are left out when the tree is written.
    class LinesOfInnerGroups
    {
    public:
        using Index = std::array<int, 3>; // for records, items and subitems, beginning at 1; 0: not used

        LinesOfInnerGroups(CRunAplEntry& run_apl, const CoreEntryPage& page)
            :   m_symbolTable(run_apl.GetEntryDriver()->getEngineAreaPtr()->GetSymbolTable()),
                m_currentField(page.GetField()),
                m_currentIndex({ 0, 0, 0 })
        {
            for( const CoreEntryPageField& page_field : page.GetPageFields() )
            {
                if( page_field.GetField() == m_currentField )
                {
                    for( size_t i = 0; i < m_currentIndex.size(); ++i )
                        m_currentIndex[i] = page_field.GetIndexes().getIndexValue(static_cast<int>(i));
                }
            }

            const CDEFormFile* const form_file = run_apl.GetFormFileInProcess();

            for( int level = 0; form_file != nullptr && level < form_file->GetNumLevels(); ++level )
            {
                for( int i = 0; i < form_file->GetLevel(level)->GetNumGroups(); ++i )
                    Count(*form_file->GetLevel(level)->GetGroup(i), { 0, 0, 0 }, false);
            }

            for( auto& [group, lines] : m_groups )
                group->SetDataOccs(lines.largest_count);
        }

        ~LinesOfInnerGroups()
        {
            for( const auto& [group, lines] : m_groups )
                group->SetDataOccs(lines.data_occurrences);
        }

        LinesOfInnerGroups(const LinesOfInnerGroups&) = delete;
        LinesOfInnerGroups& operator=(const LinesOfInnerGroups&) = delete;

        // how many of the lines of a group are to be shown (the index is the one of the occurrence that the group is in)
        size_t GetCount(const CDEFormBase* const form_item, const Index& index, const size_t lines_in_tree) const
        {
            const auto& lookup = std::find_if(m_groups.cbegin(), m_groups.cend(),
                                              [&](const auto& group_and_lines) { return ( group_and_lines.first == form_item ); });

            if( lookup == m_groups.cend() )
                return lines_in_tree;

            const auto& count_lookup = lookup->second.counts.find(index);

            return ( count_lookup == lookup->second.counts.cend() ) ? 0 :
                                                                      std::min(static_cast<size_t>(count_lookup->second), lines_in_tree);
        }

    private:
        struct Lines
        {
            int data_occurrences;        // what the engine has said
            int largest_count = 0;
            std::map<Index, int> counts;
        };

        static size_t GetDimension(const CDEGroup& group)
        {
            return ( group.GetRIType() == CDEFormBase::Record ) ? 0 :
                   ( group.GetRIType() == CDEFormBase::Item )   ? 1 :
                                                                  2;
        }

        void Count(CDEGroup& group, Index index, const bool is_in_repeating_group)
        {
            if( group.GetMaxLoopOccs() <= 1 )
            {
                CountInItems(group, index, is_in_repeating_group);
                return;
            }

            int occurrences = group.GetDataOccs();

            if( is_in_repeating_group )
            {
                Lines& lines = m_groups.try_emplace(&group, Lines { occurrences }).first->second;

                occurrences = CountLines(group, index);

                lines.counts.try_emplace(index, occurrences);
                lines.largest_count = std::max(lines.largest_count, occurrences);
            }

            for( int occurrence = 1; occurrence <= occurrences; ++occurrence )
            {
                index[GetDimension(group)] = occurrence;
                CountInItems(group, index, true);
            }
        }

        void CountInItems(const CDEGroup& group, const Index& index, const bool is_in_repeating_group)
        {
            for( int i = 0; i < group.GetNumItems(); ++i )
            {
                CDEItemBase* const item = group.GetItem(i);

                if( item != nullptr && ( item->GetItemType() == CDEFormBase::Group || item->GetItemType() == CDEFormBase::Roster ) )
                    Count(*static_cast<CDEGroup*>(item), index, is_in_repeating_group);
            }
        }

        int CountLines(const CDEGroup& group, Index index) const
        {
            const std::vector<const CDEField*> fields = GetEnteredFields(group);
            const size_t dimension = GetDimension(group);

            // the line that is being entered is shown also while there is nothing in it
            index[dimension] = m_currentIndex[dimension];
            const int current_occurrence = ( m_currentField->GetParent() == &group && index == m_currentIndex ) ? index[dimension] : 0;

            for( int occurrence = group.GetMaxLoopOccs(); occurrence > current_occurrence; --occurrence )
            {
                index[dimension] = occurrence;

                if( std::any_of(fields.cbegin(), fields.cend(), [&](const CDEField* const field) { return HasValueAt(*field, index); }) )
                    return occurrence;
            }

            return current_occurrence;
        }

        bool HasValueAt(const CDEField& field, const Index& index) const
        {
            const int symbol = GetItemSymbol(field);

            if( symbol <= 0 )
                return false;

            VARX* const varx = assert_cast<const VART&>(m_symbolTable.GetAt(symbol)).GetVarX();
            CNDIndexes engine_index(ONE_BASED, index.data());

            return !SO::IsBlank(varx->GetValue(varx->PassIndexFrom3DToEngine(engine_index)));
        }

    private:
        const Logic::SymbolTable& m_symbolTable;
        const CDEField* const m_currentField;
        Index m_currentIndex;
        std::map<CDEGroup*, Lines> m_groups;
    };


    void WriteCaseTreeNode(JsonWriter& json_writer, const CaseTreeNode& node, const LinesOfInnerGroups& lines_of_inner_groups)
    {
        // what logic hides in a field (see FieldAttributes.cpp) is not to be read here either: the case tree of
        // CSEntry on Windows leaves it out (CCapiRunAplEntry::GetInfo), the one of the portable code does not
        const CDEField* const field = dynamic_cast<const CDEField*>(node.getFormItem());
        const bool is_hidden = ( field != nullptr && field->IsHidden() );

        json_writer.BeginObject()
                   .Write("id", node.getId())
                   .Write("name", U8(node.getName()))
                   .Write("label", U8(node.getLabel()))
                   .Write("value", is_hidden ? std::string() : U8(node.getValue()))
                   .Write("type", static_cast<int>(node.getType()))
                   .Write("typeName", ToString(node.getType()))
                   .Write("color", static_cast<int>(node.getColor()))
                   .Write("colorName", ToString(node.getColor()))
                   .Write("fieldSymbol", ( node.getFormItem() != nullptr ) ? node.getFieldSymbol() : -1)
                   .Write("visible", node.getVisible());

        json_writer.BeginArray("index");

        for( const int index : node.getIndex() )
            json_writer.Write(index);

        json_writer.EndArray();

        const size_t children = ( node.getType() == CaseTreeNode::Type::GROUP_WITH_OCCURRENCES ) ?
            lines_of_inner_groups.GetCount(node.getFormItem(), node.getIndex(), node.getChildren().size()) :
            node.getChildren().size();

        json_writer.BeginArray("children");

        for( size_t i = 0; i < children; ++i )
        {
            if( node.getChildren()[i] != nullptr )
                WriteCaseTreeNode(json_writer, *node.getChildren()[i], lines_of_inner_groups);
        }

        json_writer.EndArray();

        json_writer.EndObject();
    }
}


void EngineJson::WriteCaseTree(JsonWriter& json_writer, CoreEntryEngineInterface& engine)
{
    const CoreEntryPage* const page = engine.GetCurrentEntryPage();
    CRunAplEntry* const run_apl = engine.GetRunAplEntry();

    if( page == nullptr || page->GetField() == nullptr || run_apl == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    const LinesOfInnerGroups lines_of_inner_groups(*run_apl, *page);
    const std::shared_ptr<CaseTreeNode> case_tree = engine.GetCaseTree();

    if( case_tree == nullptr )
    {
        json_writer.WriteNull();
        return;
    }

    WriteCaseTreeNode(json_writer, *case_tree, lines_of_inner_groups);
}
