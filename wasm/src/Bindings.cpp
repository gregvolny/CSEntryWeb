#include "StdAfx.h"
#include "AddedCases.h"
#include "CompiledApplications.h"
#include "DataFileContents.h"
#include "EngineJson.h"
#include "GroupEnds.h"
#include "HostBridge.h"
#include "InnerGroups.h"
#include "OccurrenceChanges.h"
#include "PartialCases.h"
#include "PlaceOfCase.h"
#include "ProtectedFields.h"
#include "QuestionTexts.h"
#include "UnwrittenData.h"
#include "WebActionInvoker.h"
#include "WebApplicationInterface.h"
#include "WebLocalFileServer.h"
#include "WebUserbar.h"
#include <zToolsO/Hash.h>
#include <zToolsO/RaiiHelpers.h>
#include <zToolsO/VarFuncs.h>
#include <zUtilO/Versioning.h>
#include <zHtml/LocalhostUrl.h>
#include <zHtml/UseHtmlDialogs.h>
#include <zAppO/Application.h>
#include <zFormO/FormFile.h>
#include <zFormO/FormFileIterator.h>
#include <zEngineO/Block.h>
#include <zBridgeO/NPff.h>
#include <zLogicO/SpecialFunction.h>
#include <zLogicO/SymbolTable.h>
#include <zIssaLib/CsDriver.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/CoreEntryPage.h>
#include <zEntryO/CoreEntryPageField.h>
#include <zEntryO/Runaple.h>
#include <engine/Engarea.h>
#include <engine/Entdrv.h>
#include <engine/VarT.h>
#include <sys/stat.h>

using emscripten::val;


// --------------------------------------------------------------------------
// JavaScript (CSWeb is defined in pre.js; no apostrophes in the comments)
// --------------------------------------------------------------------------

EM_JS_DEPS(csweb_bindings, "$Emval,$UTF8ToString,$stringToNewUTF8");


EM_JS(emscripten::EM_VAL, csweb_value_from_json, (const char* json_text), {
    return Emval.toHandle(JSON.parse(UTF8ToString(json_text)));
});

EM_JS(emscripten::EM_VAL, csweb_value_from_text, (const char* text), {
    return Emval.toHandle(UTF8ToString(text));
});

// an error is returned, not thrown: CSWeb.installApi makes the functions of the API throw it,
// so that no exception passes through the frames of the engine
EM_JS(emscripten::EM_VAL, csweb_value_from_error, (const char* message, int unexpected), {
    return Emval.toHandle(new CSWeb.EngineError(UTF8ToString(message), !!unexpected));
});

EM_JS(emscripten::EM_VAL, csweb_value_from_file, (const unsigned char* content, int size, const char* content_type), {
    return Emval.toHandle({ 'content': HEAPU8.slice(content, content + size), 'contentType': UTF8ToString(content_type) });
});

EM_JS(char*, csweb_value_to_json, (emscripten::EM_VAL handle), {
    const text = JSON.stringify(Emval.toValue(handle));
    return ( text === undefined ) ? 0 : stringToNewUTF8(text);
});

EM_JS(int, csweb_activation_count, (), {
    return CSWeb.activations.length;
});

EM_JS(void, csweb_install_api, (), {
    CSWeb.installApi();
    CSWeb.prepareFileSystem();
});



// --------------------------------------------------------------------------
// CoreEntryEngineInterface::ProcessFieldPostMovement
//
// Some commands of CSEntry on Windows are not part of CoreEntryEngineInterface
// (CSEntry on Android does not have them): sorting the occurrences of a
// roster, ending an occurrence, and moving to a field by clicking on it, or to
// a block. (Ending a group is, but see GroupEnds.cpp.) They are functions of
// CRunAplEntry, after which the interface has to be told what the current field
// is, and the member function that does that is private. An explicit template
// instantiation may name a private member ([temp.spec]), which makes the
// function usable here without changing the engine. If the engine renames the
// function, this no longer compiles.
// --------------------------------------------------------------------------

namespace
{
    struct ProcessFieldPostMovementTag
    {
        using type = CoreEntryPage* (CoreEntryEngineInterface::*)(CDEField*);
        friend type GetMemberFunction(ProcessFieldPostMovementTag);
    };

    template<typename Tag, typename Tag::type MemberFunction>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return MemberFunction; }
    };

    template struct MemberFunctionAccessor<ProcessFieldPostMovementTag, &CoreEntryEngineInterface::ProcessFieldPostMovement>;


    void ProcessFieldPostMovement(CoreEntryEngineInterface& engine, CDEItemBase* const reached_item)
    {
        ( engine.*GetMemberFunction(ProcessFieldPostMovementTag()) )(static_cast<CDEField*>(reached_item));
    }
}



// --------------------------------------------------------------------------
// Session: the application that is open
// --------------------------------------------------------------------------

namespace
{
    // CSEntry on Windows enters one field at a time; CSEntry on Android shows the fields of a
    // block together when the block says so
    bool DisplayBlocksTogether = false;


    class Session
    {
    public:
        static Session& GetInstance()
        {
            static Session* const instance = new Session;
            return *instance;
        }

        // the engine of the application, or null when no application is open
        CoreEntryEngineInterface* GetEngineOrNull()
        {
            return m_initialized ? m_engine.get() : nullptr;
        }

        CoreEntryEngineInterface& GetEngine()
        {
            if( !m_initialized )
                throw CSProException("No application is open.");

            return *m_engine;
        }

        // what the PFF says about adding one case after the other (see Open)
        bool GetAutoAdd() const
        {
            return m_auto_add;
        }

        bool Open(const std::string& pff_path);
        void Close();

    private:
        Session()
            :   m_initialized(false),
                m_auto_add(true)
        {
        }

        void Discard();

    private:
        std::unique_ptr<CoreEntryEngineInterface> m_engine;
        bool m_initialized;
        bool m_auto_add;
    };


    bool Session::Open(const std::string& pff_path)
    {
        Close();

        if( !PortableFunctions::FileIsRegular(pff_path) )
            throw CSProException("The file '%s' does not exist.", pff_path.c_str());

        // The interface turns the PFF's AutoAdd setting off when it loads the application. The engine gets back
        // what the PFF says (it is on unless the PFF turns it off): see AddedCases.cpp.
        // (as in CSEntry on Windows, that is no when the operator does not get to see the list of the cases: the application
        // is there for one case then)
        {
            PFF pff(UTF8_TODO::GetCString(pff_path));
            m_auto_add = ( !pff.LoadPifFile(true) || ( pff.GetAutoAddFlag() && !pff.GetCaseListingLockFlag() ) );
        }

        m_engine = std::make_unique<CoreEntryEngineInterface>();

        // while the application is loaded, the engine's own object transporter cannot be used
        WebApplicationInterface::GetInstance().SetCoreEntryEngineInterface(m_engine.get(), false);

        bool initialized = false;

        try
        {
            initialized = m_engine->InitApplication(UTF8_TODO::GetCString(pff_path));
        }

        catch(...)
        {
            Discard();
            throw;
        }

        if( !initialized )
        {
            Discard();
            return false;
        }

        m_initialized = true;
        WebApplicationInterface::GetInstance().SetCoreEntryEngineInterface(m_engine.get(), true);
        AddedCases::SetApplication(m_engine.get(), m_auto_add);

        // A compiled application (.pen) stores the paths of its files relative to its own location. When
        // such a path climbs above the root of this file system (a .pen that was built in a deep folder
        // and is opened from a shallow one), the engine's path functions drop the leading slash. The
        // directory of the question text file is the base of the URLs of the question text, and the
        // local file server only finds a page whose path starts at the root.
        Application* const application = m_engine->GetPifFile()->GetApplication();
        const std::string& question_text_file_path = application->GetQuestionTextFilePath();

        if( !question_text_file_path.empty() && question_text_file_path.front() != '/' )
            application->SetQuestionTextFilePath("/" + question_text_file_path);

        if( !DisplayBlocksTogether )
        {
            const std::function<void(CDEItemBase*, const CDataDict*)> block_modifier =
                [](CDEItemBase* const item, const CDataDict* /*dictionary*/)
                {
                    if( item->isA(CDEFormBase::eItemType::Block) )
                        static_cast<CDEBlock*>(item)->SetDisplayTogether(false);
                };

            for( const std::shared_ptr<CDEFormFile>& form_file : m_engine->GetPifFile()->GetApplication()->GetRuntimeFormFiles() )
            {
                FormFileIterator::Iterator form_file_iterator(FormFileIterator::Iterator::IterateOverType::BlockField, form_file.get(), block_modifier);
                form_file_iterator.Iterate();
            }
        }

        return true;
    }


    void Session::Close()
    {
        if( m_engine == nullptr )
            return;

        // the web views (question text, dialogs) belong to the application
        WebApplicationInterface::GetInstance().ReleaseWebViewControllers();
        QuestionTexts::Clear();

        try
        {
            if( m_initialized )
                m_engine->OnStop();

            // From here on the application is taken apart. The engine can still show a message, and what
            // the page asks for meanwhile must not find one half of it.
            m_initialized = false;

            m_engine->Cleanup();
        }

        catch(...)
        {
            Discard();
            throw;
        }

        Discard();
    }


    void Session::Discard()
    {
        m_initialized = false;
        WebApplicationInterface::GetInstance().SetCoreEntryEngineInterface(nullptr, false);
        AddedCases::SetApplication(nullptr, false);
        m_engine.reset();
    }
}



// --------------------------------------------------------------------------
// conversions between the engine and JavaScript
// --------------------------------------------------------------------------

namespace
{
    val JsonToValue(const std::string& json_text)
    {
        return val::take_ownership(csweb_value_from_json(json_text.c_str()));
    }

    val TextToValue(const std::string& text)
    {
        return val::take_ownership(csweb_value_from_text(text.c_str()));
    }

    val ErrorToValue(const std::string& message, const bool unexpected)
    {
        return val::take_ownership(csweb_value_from_error(message.c_str(), unexpected ? 1 : 0));
    }

    template<typename CF>
    val WriteToValue(CF write_function)
    {
        const std::unique_ptr<JsonStringWriter> json_writer = Json::CreateStringWriter(JsonFormattingOptions::Compact);
        write_function(*json_writer);
        return JsonToValue(json_writer->GetString());
    }

    JsonNode ValueToJsonNode(const val& value)
    {
        char* const json_text = csweb_value_to_json(value.as_handle());

        if( json_text == nullptr )
            return Json::Parse("null");

        const std::string json_text_copy = json_text;
        free(json_text);

        return Json::Parse(json_text_copy);
    }


    // Runs a function of the API. An error becomes a value that the JavaScript side throws.
    //
    // Two kinds of errors exist. A CSProException is raised on purpose, by the engine or by a function
    // of this file ("No case is open."), and leaves the engine as it was (one that cut off a movement in
    // the case has been changed into another kind before it gets here: see Move). Any other exception was not
    // foreseen by the code that it went through: the engine catches the exceptions that it can carry on
    // from, so one that arrives here has cut off what the engine was doing (logic in the middle of a
    // procedure, for example) and nothing can be said about the state that it left behind. The error
    // is marked as unexpected and the page starts a new engine (see EngineSession.failure).
    template<typename CF>
    val Run(CF callback_function)
    {
        std::string error_message;
        bool unexpected = false;

        try
        {
            return callback_function();
        }

        catch( const CSProException& exception )
        {
            error_message = exception.what();
        }

        catch( const std::exception& exception )
        {
            error_message = exception.what();
            unexpected = true;
        }

        catch(...)
        {
            error_message = "The engine stopped what it was doing because of an unexpected error.";
            unexpected = true;
        }

        return ErrorToValue(error_message, unexpected);
    }


    // The field whose value the operator has changed, until it is left: the procedures after the field have not run for
    // this value (see GroupEnds.cpp).
    struct FieldPlace
    {
        int symbol;
        int occurrence;

        bool operator==(const FieldPlace&) const = default;
    };

    std::optional<FieldPlace> ChangedField;


    FieldPlace GetFieldPlace(const CDEField& field)
    {
        return FieldPlace { field.GetSymbol(), ( field.GetParent() != nullptr ) ? field.GetParent()->GetCurOccurrence() : 0 };
    }


    // Whether that is the field that is being entered. (It can be another one without a movement that the operator has
    // asked for: a function of the userbar goes to it, for example.)
    bool IsFieldChanged(CoreEntryEngineInterface& engine)
    {
        const CoreEntryPage* const page = engine.GetCurrentEntryPage();

        return ( page != nullptr && page->GetField() != nullptr && ChangedField == GetFieldPlace(*page->GetField()) );
    }


    // Calls a function of the engine that starts a case or moves in one.
    //
    // What logic, the data files and the operator can get wrong is reported by the engine itself, in a
    // message, and the function returns. An exception that comes out of a movement is one that no part of
    // the engine expected, even when it is a CSProException: it cut the movement off somewhere in the
    // middle, and the engine does not recover from that (after it, CEntryIFaz::C_GoToField moves to no
    // field any more, in any application). So it becomes an unexpected error: see Run.
    template<typename CF>
    auto Move(CF engine_function)
    {
        const RAII::ModifyValueOnDestruction<std::optional<FieldPlace>> field_left(ChangedField, std::nullopt);

        try
        {
            return engine_function();
        }

        catch( const CSProException& exception )
        {
            throw std::runtime_error(exception.what());
        }
    }


    // When logic has deleted the form in which the case was, the case is in another field without a movement: the page is shown
    // for this one (see PlaceOfCase.cpp).
    void ShowFieldOfCase(CoreEntryEngineInterface& engine)
    {
        const CoreEntryPage* const page = engine.GetCurrentEntryPage();

        if( page == nullptr || page->GetField() == nullptr )
            return;

        CRunAplEntry& run_apl = *engine.GetRunAplEntry();
        DEFLD* const field = run_apl.GetEntryDriver()->GetCsDriver()->GetCurDeFld();

        if( field != nullptr && field->GetSymbol() != page->GetField()->GetSymbol() )
            ProcessFieldPostMovement(engine, run_apl.ResetCurrentObjects(field));
    }


    // The operator wants to stop, and the application has a function for that (OnStop). As in CSEntry on Windows
    // (CMainFrame::OnStop in cspro/CSEntry/MainFrm.cpp), the operator stays in the case when the function asks for a movement
    // (reenter, skip, endlevel, ...) or gives 0. Otherwise the case is left as it is stored: what is to be kept the function
    // has kept (savepartial).
    //
    // The portable interface does not look at what the function gives (CoreEntryEngineInterface::RunUserTriggedStop). And it
    // takes the field where the operator is for one that has not been entered when the function asks for a movement, as it is
    // right for a key that logic has taken: a field that is not entered loses its value when the movement leads past it.
    // CSEntry on Windows moves from an entered field here, and checks its value (CEntryrunView::OnMoveToField in RunView.cpp).
    void RunOnStopFunction(CoreEntryEngineInterface& engine)
    {
        CRunAplEntry& run_apl = *engine.GetRunAplEntry();
        const bool is_field_changed = IsFieldChanged(engine);

        const Engine::Value result = run_apl.ExecSpecialFunction(SpecialFunction::Code::OnStop);

        if( run_apl.HasSomeRequest() && !run_apl.IsEndingModifyMode() )
        {
            CDEItemBase* const item = run_apl.RunCsDriver(is_field_changed || engine.IsSystemControlled());

            // (the procedures on the way can have asked for a stop)
            if( run_apl.IsStopRequestedAndTurnOffStop() )
                engine.OnStop();

            else
                ProcessFieldPostMovement(engine, item);

            return;
        }

        const bool stays = ( result.is<double>() && result.get<double>() == 0 );

        engine.ProcessPossibleRequests();
        ShowFieldOfCase(engine);

        // (logic can have asked for a stop)
        if( stays || engine.GetCurrentEntryPage() == nullptr )
            return;

        // (as after stop(0))
        run_apl.GetEntryDriver()->Exit_Code = 0;
        engine.OnStop();
    }


    // The position of the case whose key the PFF gives with StartMode, or nothing. The portable interface takes the blanks at
    // both ends away before it looks for the key (CoreEntryEngineInterface::QueryPffStartMode). But a key in the data file is as
    // long as the identification, and begins with blanks when that is a number without leading zeros. CSEntry on Windows
    // compares the keys without the blanks at their ends (CEntryrunApp::ProcessStartMode in cspro/CSEntry/CSEntry.cpp).
    std::optional<double> FindCaseOfStartMode(CoreEntryEngineInterface& engine, const size_t level_index)
    {
        const CNPifFile& pff = *engine.GetPifFile();

        if( pff.GetStartMode() != StartMode::Add && pff.GetStartMode() != StartMode::Modify )
            return std::nullopt;

        CRunAplEntry& run_apl = *engine.GetRunAplEntry();
        DataRepository& data_repository = *run_apl.GetInputRepository();

        const std::wstring key = UTF8_TODO::GetWide(SO::TrimRight(UTF8_TODO::GetUtf8(pff.GetStartKeyString())));

        if( key.empty() )
            return std::nullopt;

        std::wstring full_key = key;
        full_key.resize(std::max(key.length(), static_cast<size_t>(run_apl.GetInputDictionaryKeyLength(level_index))), L' ');

        for( const std::wstring& key_to_find : { full_key, key } )
        {
            std::string key_in_file = UTF8_TODO::GetUtf8(key_to_find);
            std::string uuid;
            double position = 0;

            try
            {
                if( level_index == 0 )
                    data_repository.PopulateCaseIdentifiers(key_in_file, uuid, position);

                else
                    data_repository.PopulateCaseIdentifiers(key_in_file, uuid, position, level_index);

                return position;
            }

            catch( const DataRepositoryException::Error& )
            {
                // (there is no such case)
            }
        }

        return std::nullopt;
    }


    // A function that only reads, or that changes something without having to wait for the user.
    template<typename CF>
    val RunNow(CF callback_function)
    {
        const Host::SyncEntry sync_entry;
        return Run(callback_function);
    }


    // A function that changes what is being entered without having to wait for the user. It cannot be
    // used while the engine is in the middle of something else.
    template<typename CF>
    val RunChange(CF callback_function)
    {
        const Host::SyncEntry sync_entry;

        return Run(
            [&]()
            {
                if( csweb_activation_count() > 0 )
                    throw CSProException("The engine is busy. Wait until what it is doing has finished.");

                return callback_function();
            });
    }


    // A command: something that the user does (move to the next field, start a case, ...). It can wait
    // for the user, for example when logic shows a message. The engine carries out one command at a
    // time, and not while a web view is running an action.
    template<typename CF>
    val RunCommand(CF callback_function)
    {
        const Host::AsyncEntry async_entry;

        return Run(
            [&]()
            {
                if( csweb_activation_count() > 1 )
                    throw CSProException("The engine is busy. Wait until what it is doing has finished.");

                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                AddedCases::BeginCommand();

                return callback_function(engine);
            });
    }


    val PageToValue(CoreEntryEngineInterface& engine)
    {
        return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WritePage(json_writer, engine); });
    }


    CoreEntryPage& GetPage(CoreEntryEngineInterface& engine)
    {
        CoreEntryPage* const page = engine.GetCurrentEntryPage();

        if( page == nullptr )
            throw CSProException("No case is open.");

        return *page;
    }


    // the field that is being entered (a page has several fields only when blocks are displayed together)
    CoreEntryPageField& GetCurrentPageField(CoreEntryPage& page)
    {
        const std::vector<CoreEntryPageField>& page_fields = page.GetPageFields();

        for( size_t i = 0; i < page_fields.size(); ++i )
        {
            if( page_fields[i].GetField() == page.GetField() )
                return page.GetPageField(i);
        }

        if( page_fields.empty() )
            throw CSProException("No field is being entered.");

        return page.GetPageField(0);
    }


    bool UsesResponses(const CaptureType capture_type)
    {
        return ( capture_type == CaptureType::RadioButton ||
                 capture_type == CaptureType::CheckBox ||
                 capture_type == CaptureType::DropDown ||
                 capture_type == CaptureType::ComboBox ||
                 capture_type == CaptureType::ToggleButton );
    }


    void SetBlankValue(CoreEntryPageField& page_field)
    {
        if( page_field.IsNumeric() )
        {
            page_field.SetNumericValue(NOTAPPL);
        }

        else
        {
            page_field.SetAlphaValue(SO::Empty_CString);
        }
    }


    double ParseNumber(std::string text, const CoreEntryPageField& page_field)
    {
        // the decimal mark can be a comma
        std::replace(text.begin(), text.end(), ',', '.');

        const char* const text_start = text.c_str();
        char* text_end = nullptr;
        const double number = std::strtod(text_start, &text_end);

        if( text_end == text_start || *text_end != 0 || !std::isfinite(number) )
        {
            throw CSProException("'%s' is not a number, so it cannot be the value of %s.",
                                 text.c_str(), UTF8_TODO::GetUtf8(page_field.GetName()).c_str());
        }

        return number;
    }


    // The engine writes a number with the digits that the field has: of one that has more of them in front of the
    // decimal mark, it takes some of the digits, which is another number, or it writes asterisks. (Decimals that the
    // field does not have are rounded away, as the engine does it everywhere.)
    void SetNumber(CoreEntryPageField& page_field, const double number)
    {
        const CDictItem& dict_item = *page_field.GetField()->GetDictItem();
        const int decimals = static_cast<int>(dict_item.GetDecimal());

        const std::string text = dvaltochar<std::string>(number, static_cast<int>(dict_item.GetLen()), decimals, false, dict_item.GetDecChar());
        const double written_number = chartodval(text, decimals);

        if( std::fabs(written_number - number) > 0.51 * std::pow(10, -decimals) )
            throw CSProException("The number does not fit in %s.", UTF8_TODO::GetUtf8(page_field.GetName()).c_str());

        page_field.SetNumericValue(number);
    }


    // Sets the value of a field of the page. The value can be:
    // - null or a blank text, to clear the field;
    // - a number or a text (for a numeric field, the text of the number);
    // - { "selected": [ ... ] } with the indexes of the responses that are chosen.
    void SetPageFieldValue(CoreEntryPageField& page_field, const JsonNode& value_node)
    {
        if( page_field.IsReadOnly() )
            throw CSProException("The value of %s cannot be changed.", UTF8_TODO::GetUtf8(page_field.GetName()).c_str());

        const CaptureType capture_type = page_field.GetEvaluatedCaptureInfo().GetCaptureType();

        if( value_node.IsObject() )
        {
            if( !UsesResponses(capture_type) )
                throw CSProException("%s is not entered by choosing a response.", UTF8_TODO::GetUtf8(page_field.GetName()).c_str());

            const size_t number_responses = page_field.GetResponses().size();
            std::vector<size_t> selected_responses;

            auto add_selected_response = [&](const JsonNode& index_node)
            {
                const double index = index_node.IsNumber() ? index_node.GetDouble() : -1;

                if( index < 0 || index >= number_responses || index != std::floor(index) )
                    throw CSProException("%s does not have the response that was chosen.", UTF8_TODO::GetUtf8(page_field.GetName()).c_str());

                selected_responses.emplace_back(static_cast<size_t>(index));
            };

            if( value_node.Contains("selected") )
            {
                for( const JsonNode& index_node : value_node.GetArray("selected") )
                    add_selected_response(index_node);
            }

            else if( value_node.Contains("selectedIndex") && !value_node.Get("selectedIndex").IsNull() )
            {
                add_selected_response(value_node.Get("selectedIndex"));
            }

            if( selected_responses.empty() )
            {
                SetBlankValue(page_field);
            }

            else if( capture_type == CaptureType::CheckBox )
            {
                page_field.SetSelectedResponses(selected_responses);
            }

            else
            {
                page_field.SetSelectedResponses(selected_responses.front());
            }
        }

        else if( value_node.IsNull() || value_node.IsEmpty() )
        {
            SetBlankValue(page_field);
        }

        else if( value_node.IsBoolean() || value_node.IsArray() )
        {
            throw CSProException("The value given for %s is not a number or a text.", UTF8_TODO::GetUtf8(page_field.GetName()).c_str());
        }

        else if( page_field.IsNumeric() )
        {
            if( value_node.IsNumber() )
            {
                SetNumber(page_field, value_node.GetDouble());
            }

            else
            {
                std::string text = value_node.Get<std::string>();
                SO::MakeTrim(text);

                if( text.empty() )
                {
                    SetBlankValue(page_field);
                }

                else
                {
                    SetNumber(page_field, ParseNumber(std::move(text), page_field));
                }
            }
        }

        else
        {
            std::string text = value_node.IsString() ? value_node.Get<std::string>() :
                                                       value_node.GetNodeAsString();

            // the engine uses \n for the end of a line, and only fields with several lines can have one
            text.erase(std::remove(text.begin(), text.end(), '\r'), text.end());

            if( capture_type != CaptureType::TextBox || !page_field.IsMultiline() )
                std::replace(text.begin(), text.end(), '\n', ' ');

            page_field.SetAlphaValue(UTF8_TODO::GetCString(text));
        }
    }


    // the same for a value that the operator enters
    void EnterPageFieldValue(CoreEntryEngineInterface& engine, CoreEntryPageField& page_field, const JsonNode& value_node)
    {
        CRunAplEntry& run_apl = *engine.GetRunAplEntry();
        const int symbol = page_field.GetField()->GetDictItem()->GetSymbol();
        const CString previous_value = run_apl.GetVal(symbol, 0);

        SetPageFieldValue(page_field, value_node);

        const CString value = run_apl.GetVal(symbol, 0);

        if( value != previous_value )
            ChangedField = GetFieldPlace(*GetPage(engine).GetField());

        if( !CString(value).Trim().IsEmpty() )
            CountEnteredOccurrences(assert_cast<VART&>(run_apl.GetEntryDriver()->getEngineAreaPtr()->GetSymbolTable().GetAt(symbol)));
    }


    std::optional<std::string> GetVirtualFileText(const std::string_view url_sv)
    {
        const std::optional<WebLocalFileServer::Content> content = WebLocalFileServer::GetContent(url_sv);

        if( !content.has_value() )
            return std::nullopt;

        return std::string(reinterpret_cast<const char*>(content->content->data()), content->content->size());
    }
}



// --------------------------------------------------------------------------
// CSProEngine: the API for JavaScript
//
// Every function returns a JavaScript value. The functions registered with
// async() return a promise, because they may have to wait for the user.
// --------------------------------------------------------------------------

class CSProEngine
{
public:
    // ----------------------------------------------------------------------
    // the engine
    // ----------------------------------------------------------------------

    // options: { baseUrl, username, deviceId, localeLanguage, browserName, screenWidth, screenHeight, displayBlocksTogether,
    //            htmlDialogs }
    // (browserName: what logic and the log get as the version of the operating system; htmlDialogs: whether the page can
    // show HTML dialogs, false makes the engine ask with plain ones)
    val configure(val options)
    {
        return RunNow(
            [&]()
            {
                const JsonNode options_node = ValueToJsonNode(options);

                if( !options_node.IsObject() )
                    throw CSProException("The options have to be an object.");

                WebApplicationInterface& application_interface = WebApplicationInterface::GetInstance();

                if( options_node.Contains("baseUrl") )
                    WebLocalFileServer::SetBaseUrl(options_node.Get<std::string>("baseUrl"));

                if( options_node.Contains("username") )
                    application_interface.SetUsername(options_node.Get<std::string>("username"));

                if( options_node.Contains("deviceId") )
                    application_interface.SetDeviceId(options_node.Get<std::string>("deviceId"));

                if( options_node.Contains("localeLanguage") )
                    application_interface.SetLocaleLanguage(options_node.Get<std::string>("localeLanguage"));

                application_interface.SetBrowserName(options_node.GetOrDefault<std::string>("browserName", std::string()));
                application_interface.SetScreenSize(options_node.GetOrDefault<int>("screenWidth", 0), options_node.GetOrDefault<int>("screenHeight", 0));

                if( options_node.Contains("displayBlocksTogether") )
                    DisplayBlocksTogether = options_node.Get<bool>("displayBlocksTogether");

                if( options_node.Contains("htmlDialogs") )
                    UHD::host_shows_html_dialogs = options_node.Get<bool>("htmlDialogs");

                return val(true);
            });
    }


    val getEngineInfo()
    {
        return RunNow(
            [&]()
            {
                return WriteToValue(
                    [&](JsonWriter& json_writer)
                    {
                        const PlatformInterface* const platform_interface = PlatformInterface::GetInstance();

                        json_writer.BeginObject()
                                   .Write("version", Versioning::GetVersionDetailedString())
                                   .Write("releaseDate", Versioning::GetReleaseDateString())
                                   .Write("baseUrl", WebLocalFileServer::GetBaseUrl())
                                   .Write("fileServerPath", LocalhostUrl::WasmBaseUrlSuffix_sv)
                                   .Write("displayBlocksTogether", DisplayBlocksTogether)
                                   .Write("htmlDialogs", UHD::host_shows_html_dialogs)
                                   .BeginObject("directories")
                                   .Write("applications", platform_interface->GetCSEntryDirectory())
                                   .Write("assets", platform_interface->GetAssetsDirectory())
                                   .Write("temporary", platform_interface->GetTempDirectory())
                                   .Write("downloads", platform_interface->GetDownloadsDirectory())
                                   .EndObject()
                                   .EndObject();
                    });
            });
    }


    // ----------------------------------------------------------------------
    // the application
    // ----------------------------------------------------------------------

    // opens the application of a PFF; resolves to false when the application could not be loaded
    // (the engine has then shown why)
    val initApplication(std::string pff_path)
    {
        const Host::AsyncEntry async_entry;

        return Run(
            [&]()
            {
                if( csweb_activation_count() > 1 )
                    throw CSProException("An application cannot be opened while the engine is busy.");

                return val(Session::GetInstance().Open(pff_path));
            });
    }


    val closeApplication()
    {
        const Host::AsyncEntry async_entry;

        return Run(
            [&]()
            {
                if( csweb_activation_count() > 1 )
                    throw CSProException("The application cannot be closed while the engine is busy.");

                Session::GetInstance().Close();

                return val(true);
            });
    }


    val isApplicationLoaded()
    {
        return RunNow([&]() { return val(Session::GetInstance().GetEngineOrNull() != nullptr); });
    }


    // Checks a compiled application (.pen) without loading it, so that the page can ask before it installs
    // one. Fails with the text that the engine shows when it refuses to load the application (see
    // CompiledApplications.h).
    val checkCompiledApplication(std::string pen_file_path)
    {
        return RunNow(
            [&]()
            {
                CompiledApplications::Check(std::move(pen_file_path));

                return val(true);
            });
    }


    // the MD5 of a file, which is how the specification of a deployed application (package.json) names what is
    // in each of its files
    val md5OfFile(std::string file_path)
    {
        return RunNow([&]() { return TextToValue(Hash::Md5::CreateFromFile(file_path, true)); });
    }


    // a text that is the same for two data files (.csdb) that hold the same cases (see DataFileContents.h)
    val fingerprintDataFile(std::string data_file_path)
    {
        return RunNow([&]() { return TextToValue(DataFileContents::GetFingerprint(data_file_path)); });
    }


    // Puts what the engine still has in its own memory into its files (see UnwrittenData.h). It can be
    // called at any time, also while a command waits for the user. Returns a text about each thing that
    // could not be written.
    val writeUnwrittenData()
    {
        return RunNow(
            [&]()
            {
                const std::vector<std::string> problems = UnwrittenData::Write(Session::GetInstance().GetEngineOrNull());

                return WriteToValue([&](JsonWriter& json_writer) { json_writer.Write(problems); });
            });
    }


    val getApplicationInfo()
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteApplicationInfo(json_writer, Session::GetInstance().GetEngine(), Session::GetInstance().GetAutoAdd()); });
            });
    }


    val getState()
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteState(json_writer, Session::GetInstance().GetEngineOrNull()); });
            });
    }


    val setOperatorId(std::string operator_id)
    {
        return RunChange(
            [&]()
            {
                Session::GetInstance().GetEngine().SetOperatorId(UTF8_TODO::GetCString(operator_id));
                return val(true);
            });
    }


    // what the PFF says to do when the application starts:
    // { action: "none" | "add" | "modify" | "verify" | "modifyError" | "startLevelError", position?, key?, levelIndex, errorMessage? }
    // ("modifyError": there is no case with this key, or the PFF does not name one; "verify": the interface knows nothing of it)
    val queryPffStartMode()
    {
        return RunNow(
            [&]()
            {
                using Action = CoreEntryEngineInterface::PffStartModeParameter::Action;

                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                CoreEntryEngineInterface::PffStartModeParameter parameter = engine.QueryPffStartMode();
                const StartMode start_mode = engine.GetPifFile()->GetStartMode();

                if( parameter.action != Action::StartLevelError )
                {
                    const std::optional<double> position = FindCaseOfStartMode(engine, parameter.stream_index);

                    if( position.has_value() )
                    {
                        parameter.action = Action::ModifyCase;
                        parameter.modify_case_position = *position;
                    }
                }

                return WriteToValue(
                    [&](JsonWriter& json_writer)
                    {
                        json_writer.BeginObject()
                                   .Write("action", ( parameter.action == Action::AddNewCase )      ? "add" :
                                                    ( parameter.action == Action::ModifyCase )      ? "modify" :
                                                    ( parameter.action == Action::ModifyError )     ? "modifyError" :
                                                    ( parameter.action == Action::StartLevelError ) ? "startLevelError" :
                                                    ( start_mode == StartMode::Verify )             ? "verify" :
                                                                                                      "none")
                                   .Write("levelIndex", static_cast<int>(parameter.stream_index));

                        if( parameter.action == Action::ModifyCase )
                            json_writer.Write("position", parameter.modify_case_position);

                        if( parameter.action == Action::ModifyError )
                        {
                            const std::string key = UTF8_TODO::GetUtf8(engine.GetPifFile()->GetStartKeyString());
                            json_writer.Write("key", SO::TrimRight(key));
                        }

                        if( !parameter.error_message.empty() )
                            json_writer.Write("errorMessage", UTF8_TODO::GetUtf8(parameter.error_message));

                        json_writer.EndObject();
                    });
            });
    }


    // ----------------------------------------------------------------------
    // the cases
    // ----------------------------------------------------------------------

    val getSequentialCaseIds()
    {
        return getCases(true);
    }


    val getCases(bool sort_ascending)
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteCases(json_writer, Session::GetInstance().GetEngine(), sort_ascending); });
            });
    }


    // starts adding a case; resolves to whether the case was started
    val start()
    {
        return startAtLevel(0);
    }


    val startAtLevel(int level_index)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                return val(Move([&]() { return engine.Start(std::nullopt, static_cast<size_t>(std::max(level_index, 0))); }));
            });
    }


    val modifyCase(double position)
    {
        return RunCommand([&](CoreEntryEngineInterface& engine) { return val(Move([&]() { return engine.ModifyCase(position); })); });
    }


    val insertCase(double insert_before_position)
    {
        return insertCaseAtLevel(insert_before_position, 0);
    }


    val insertCaseAtLevel(double insert_before_position, int level_index)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                // (CoreEntryEngineInterface::InsertCase begins and ends another case before this one: the listing file and the
                // log of events told of it. CSEntry on Windows does not do that.)
                return val(Move([&]() { return engine.Start(insert_before_position, static_cast<size_t>(std::max(level_index, 0))); }));
            });
    }


    val deleteCase(double position)
    {
        return RunCommand([&](CoreEntryEngineInterface& engine) { return val(engine.DeleteCase(position)); });
    }


    // shows the case as a questionnaire; resolves to false when there is no such case (the engine says so)
    val viewCase(double position)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                CRunAplEntry& run_apl = *engine.GetRunAplEntry();
                bool case_exists = true;

                try
                {
                    std::string key;
                    std::string uuid;
                    double position_of_case = position;
                    run_apl.GetInputRepository()->PopulateCaseIdentifiers(key, uuid, position_of_case);
                }

                catch( const DataRepositoryException::Error& )
                {
                    case_exists = false;
                }

                run_apl.ViewCase(position);

                return val(case_exists);
            });
    }


    val viewCurrentCase()
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);
                engine.GetRunAplEntry()->ViewCurrentCase();
                return val(true);
            });
    }


    // stops entering the case, without asking and without saving
    val onStop()
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                engine.OnStop();
                return val(true);
            });
    }


    // The user asks to stop: the OnStop function of the application runs, or the user is asked what to do
    // with the changes. Resolves to the page; null means that no case is open any more.
    val requestStop()
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                if( engine.GetCurrentEntryPage() != nullptr )
                {
                    if( engine.GetRunAplEntry()->HasSpecialFunction(SpecialFunction::Code::OnStop) )
                    {
                        Move([&]() { RunOnStopFunction(engine); });
                    }

                    else
                    {
                        // (the operator can also choose to go to the end of the case: that is no wish for another one)
                        const AddedCases::NoOtherCase no_other_case;
                        Move([&]() { engine.RunUserTriggedStop(); });
                    }
                }

                // When the case has come to its end instead (the user has chosen to save the changes, or logic has ended
                // it), the interface leaves the engine between two cases, and then no other case can be started.
                if( engine.GetCurrentEntryPage() == nullptr && engine.GetRunAplEntry() != nullptr && engine.GetRunAplEntry()->HasStarted() )
                    engine.OnStop();

                return PageToValue(engine);
            });
    }


    val getStopCode()
    {
        return RunNow([&]() { return val(Session::GetInstance().GetEngine().GetStopCode()); });
    }


    val isSystemControlled()
    {
        return RunNow([&]() { return val(Session::GetInstance().GetEngine().IsSystemControlled()); });
    }


    val partialSave()
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);
                return val(PartialCases::Save(engine));
            });
    }


    val syncApp()
    {
        return RunCommand([&](CoreEntryEngineInterface& engine) { return val(engine.HasSync() && engine.SyncApp()); });
    }


    // ----------------------------------------------------------------------
    // the field that is being entered
    // ----------------------------------------------------------------------

    val getCurrentPage()
    {
        return RunNow([&]() { return PageToValue(Session::GetInstance().GetEngine()); });
    }


    // the values and the status of the fields of a form (a negative index: the form of the current field)
    val getFieldValues(int form_index)
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteFieldValues(json_writer, Session::GetInstance().GetEngine(), form_index); });
            });
    }


    val setFieldValue(val value)
    {
        return RunChange(
            [&]()
            {
                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                EnterPageFieldValue(engine, GetCurrentPageField(GetPage(engine)), ValueToJsonNode(value));
                return val(true);
            });
    }


    val setPageFieldValue(int page_field_index, val value)
    {
        return RunChange(
            [&]()
            {
                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                CoreEntryPage& page = GetPage(engine);

                if( page_field_index < 0 || static_cast<size_t>(page_field_index) >= page.GetPageFields().size() )
                    throw CSProException("The page does not have a field %d.", page_field_index);

                EnterPageFieldValue(engine, page.GetPageField(static_cast<size_t>(page_field_index)), ValueToJsonNode(value));
                return val(true);
            });
    }


    // what pressing Enter in a field does: the value is stored and the engine moves to the next field
    val setFieldValueAndAdvance(val value)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                CoreEntryPageField& page_field = GetCurrentPageField(GetPage(engine));

                if( !page_field.IsReadOnly() )
                    EnterPageFieldValue(engine, page_field, ValueToJsonNode(value));

                Move([&]() { engine.NextField(); });

                return PageToValue(engine);
            });
    }


    // ----------------------------------------------------------------------
    // movement: each function resolves to the page; null means that the case has ended
    //
    // What a function is given is checked before the engine moves (see RunMovement).
    // ----------------------------------------------------------------------

    val nextField()
    {
        return RunMovement([](CoreEntryEngineInterface& engine) { engine.NextField(); });
    }

    val previousField()
    {
        return RunMovement([](CoreEntryEngineInterface& engine) { engine.PreviousField(); });
    }

    val previousPersistentField()
    {
        return RunMovement([](CoreEntryEngineInterface& engine) { engine.PreviousPersistentField(); });
    }

    val goToField(int field_symbol, int index1, int index2, int index3)
    {
        return RunMovement(
            [&](CoreEntryEngineInterface& engine) { CheckFieldSymbol(*engine.GetRunAplEntry(), field_symbol); },
            [&](CoreEntryEngineInterface& engine)
            {
                const int index[3] = { index1, index2, index3 };
                const C3DObject field(field_symbol, CNDIndexes(ONE_BASED, index));
                ProcessFieldPostMovement(engine, MoveToFieldForOperator(*engine.GetRunAplEntry(), field));
            });
    }

    // moves to a field as a click on the field does (an occurrence of 0 or less: the current occurrence)
    val moveToField(int field_symbol, int occurrence)
    {
        return RunMovement(
            [&](CoreEntryEngineInterface& engine) { CheckFieldSymbol(*engine.GetRunAplEntry(), field_symbol); },
            [&](CoreEntryEngineInterface& engine)
            {
                ProcessFieldPostMovement(engine, MoveToFieldForOperator(*engine.GetRunAplEntry(), field_symbol, occurrence));
            });
    }

    // moves to the first field of a block, as the plus key does in CSEntry (see plusKey in EngineJson.cpp);
    // the engine does not run the logic of the block itself then
    val moveToBlock(int block_symbol)
    {
        const CDEBlock* block = nullptr;

        return RunMovement(
            [&](CoreEntryEngineInterface& engine)
            {
                const Logic::SymbolTable& symbol_table = engine.GetRunAplEntry()->GetEntryDriver()->getEngineAreaPtr()->GetSymbolTable();

                if( block_symbol <= 0 || static_cast<size_t>(block_symbol) >= symbol_table.GetTableSize() ||
                    !symbol_table.GetAt(block_symbol).IsA(SymbolType::Block) )
                {
                    throw CSProException("There is no block %d.", block_symbol);
                }

                block = &assert_cast<const EngineBlock&>(symbol_table.GetAt(block_symbol)).GetFormBlock();
            },
            [&](CoreEntryEngineInterface& engine)
            {
                ProcessFieldPostMovement(engine, engine.GetRunAplEntry()->MoveToBlock(block, true));
            });
    }

    // The engine does not end a group in a system-controlled application, but still removes the
    // occurrence when it is empty; so the commands that end a group are only passed on where CSEntry
    // offers them (the field is not left otherwise).
    val endGroup()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                if( EngineJson::GetPageCommands(engine).end_group )
                    ProcessFieldPostMovement(engine, EndGroupForOperator(engine, IsFieldChanged(engine)));
            });
    }

    val endGroupOcc()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                if( EngineJson::GetPageCommands(engine).end_group_occ )
                    ProcessFieldPostMovement(engine, EndOccurrenceForOperator(engine, IsFieldChanged(engine)));
            });
    }

    val endLevel()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                ProcessFieldPostMovement(engine, EndLevelForOperator(engine, IsFieldChanged(engine)));
            });
    }

    val endLevelOcc()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                ProcessFieldPostMovement(engine, EndLevelOccurrenceForOperator(engine, IsFieldChanged(engine)));
            });
    }

    val advanceToEnd()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                // (as in CSEntry on Windows: CEntryrunView::OnAdvToEnd in cspro/CSEntry/RunView.cpp)
                const AddedCases::NoOtherCase no_other_case;
                engine.AdvanceToEnd();
            });
    }

    val insertOcc()
    {
        return ChangeOccurrences(OccurrenceChange::Type::Insert, [](CoreEntryEngineInterface& engine) { return engine.InsertOcc(); });
    }

    val insertOccAfter()
    {
        return ChangeOccurrences(OccurrenceChange::Type::InsertAfter, [](CoreEntryEngineInterface& engine) { return engine.InsertOccAfter(); });
    }

    val deleteOcc()
    {
        return ChangeOccurrences(OccurrenceChange::Type::Delete, [](CoreEntryEngineInterface& engine) { return engine.DeleteOcc(); });
    }

    val sortOcc(bool ascending)
    {
        return ChangeOccurrences(
            OccurrenceChange::Type::Sort,
            [&](CoreEntryEngineInterface& engine)
            {
                bool sorted = false;
                ProcessFieldPostMovement(engine, engine.GetRunAplEntry()->SortOcc(ascending, sorted));

                if( sorted )
                    engine.SetCaseModified();

                return sorted;
            });
    }

    // carries out what logic run from a web view asked for (a skip, an advance, a stop, ...)
    val processPossibleRequests()
    {
        return RunMovement([](CoreEntryEngineInterface& engine) { engine.ProcessPossibleRequests(); });
    }

    val changeLanguage()
    {
        return RunCommand(
            [](CoreEntryEngineInterface& engine)
            {
                // the page is created again when the language changes, so a case has to be open
                GetPage(engine);
                engine.ChangeLanguage();
                return PageToValue(engine);
            });
    }

    val showRefusedValues()
    {
        return RunCommand(
            [](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);
                return val(!engine.GetShowRefusalsFlag() && engine.ShowRefusedValues());
            });
    }


    // ----------------------------------------------------------------------
    // notes
    // ----------------------------------------------------------------------

    val getFieldNote()
    {
        return RunNow(
            [&]()
            {
                const SharableString note = GetCurrentPageField(GetPage(Session::GetInstance().GetEngine())).GetNote();
                return TextToValue(note.IsSet() ? *note : std::string());
            });
    }

    val setFieldNote(std::string note)
    {
        return RunChange(
            [&]()
            {
                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                CoreEntryPageField& page_field = GetCurrentPageField(GetPage(engine));

                if( page_field.IsMirror() )
                    throw CSProException("A mirror field cannot have a note.");

                page_field.SetNote(SharableString(std::move(note)));
                engine.SetCaseModified();

                return val(true);
            });
    }

    // the engine asks the user for the note
    val editFieldNote()
    {
        return RunCommand(
            [](CoreEntryEngineInterface& engine)
            {
                CoreEntryPageField& page_field = GetCurrentPageField(GetPage(engine));

                if( !page_field.IsMirror() )
                    page_field.EditNote();

                return PageToValue(engine);
            });
    }

    val editCaseNote()
    {
        return RunCommand(
            [](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);
                engine.EditCaseNote();
                return PageToValue(engine);
            });
    }

    // Shows the notes of the case; the user can delete some and go to the field of one. (This is what
    // CoreEntryEngineInterface::ReviewNotes does, which however does not say that the case has changed when
    // notes were deleted: without another change the case was then left as it is stored, with the notes.)
    val reviewNotes()
    {
        return RunMovement(
            [](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);

                CRunAplEntry& run_apl = *engine.GetRunAplEntry();
                const size_t number_notes = engine.GetAllNotes().size();
                const std::shared_ptr<const CaseItemReference> field_to_goto = run_apl.ReviewNotes();

                if( engine.GetAllNotes().size() != number_notes )
                    engine.SetCaseModified();

                if( field_to_goto != nullptr )
                    ProcessFieldPostMovement(engine, MoveToFieldForOperator(run_apl, *field_to_goto));
            });
    }


    // ----------------------------------------------------------------------
    // the forms, the case tree and the userbar
    // ----------------------------------------------------------------------

    val getFormData()
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteFormData(json_writer, Session::GetInstance().GetEngine()); });
            });
    }

    val getCaseTree()
    {
        return RunNow(
            [&]()
            {
                return WriteToValue([&](JsonWriter& json_writer) { EngineJson::WriteCaseTree(json_writer, Session::GetInstance().GetEngine()); });
            });
    }

    // what is shown above the form for the field that is being entered (see QuestionTexts.h):
    // { fieldName, questionTextUrl?, questionTextHtml? }
    val getQuestionText()
    {
        return RunNow(
            [&]()
            {
                CoreEntryEngineInterface& engine = Session::GetInstance().GetEngine();
                CoreEntryPage* const page = engine.GetCurrentEntryPage();

                if( page == nullptr )
                    return val::null();

                const CoreEntryPageField& page_field = GetCurrentPageField(*page);
                const std::string question_text_url = QuestionTexts::Get(engine).question_text;

                return WriteToValue(
                    [&](JsonWriter& json_writer)
                    {
                        json_writer.BeginObject()
                                   .Write("fieldName", UTF8_TODO::GetUtf8(page_field.GetName()));

                        if( !question_text_url.empty() )
                        {
                            json_writer.Write("questionTextUrl", question_text_url);

                            const std::optional<std::string> question_text_html = GetVirtualFileText(question_text_url);

                            if( question_text_html.has_value() )
                                json_writer.Write("questionTextHtml", *question_text_html);
                        }

                        json_writer.EndObject();
                    });
            });
    }

    val getUserbar()
    {
        return RunNow(
            [&]()
            {
                const WebUserbar* const userbar = dynamic_cast<const WebUserbar*>(Session::GetInstance().GetEngine().GetUserbar());

                if( userbar == nullptr )
                    return val::null();

                return WriteToValue([&](JsonWriter& json_writer) { userbar->WriteJson(json_writer); });
            });
    }

    // The operator has used an item of the userbar: clicked its button, or pressed Enter in its field. The function of
    // logic that belongs to it runs. (A button can also stand for a command, which is for the page to run: see "command"
    // in WebUserbar.h.)
    val runUserbarFunction(int item_index)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);

                WebUserbar* const userbar = dynamic_cast<WebUserbar*>(engine.GetUserbar());

                if( userbar != nullptr && item_index >= 0 )
                {
                    const std::shared_ptr<UserFunctionArgumentEvaluator> function = userbar->Activate(static_cast<size_t>(item_index));

                    if( function != nullptr )
                    {
                        engine.ExecuteCallbackUserFunction(*function);
                        ShowFieldOfCase(engine);
                    }
                }

                return PageToValue(engine);
            });
    }

    // what the operator has typed in a field of the userbar: logic can ask for it at any time
    val setUserbarFieldText(int item_index, std::string text)
    {
        return RunNow(
            [&]()
            {
                WebUserbar* const userbar = dynamic_cast<WebUserbar*>(Session::GetInstance().GetEngine().GetUserbar());

                if( userbar != nullptr && item_index >= 0 )
                    userbar->SetFieldText(static_cast<size_t>(item_index), std::move(text));

                return val(true);
            });
    }


    // ----------------------------------------------------------------------
    // the functions OnKey and OnChar of logic
    // ----------------------------------------------------------------------

    // An application can have functions that get every key, and every character, that the operator types in a field before
    // it does anything there (hasOnKey and hasOnChar of getApplicationInfo). These resolve to { value, hasRequest }: the
    // key or the character that takes its place (0: none), and whether logic has asked for something meanwhile, a movement
    // or a stop, which processPossibleRequests then carries out.
    //
    // The number of a key is the one that it has on Windows, with 1000 more for Shift, 2000 for Ctrl and 4000 for Alt.
    val runOnKey(int key)
    {
        return RunKeyFunction(SpecialFunction::Code::OnKey, key);
    }

    val runOnChar(int character)
    {
        return RunKeyFunction(SpecialFunction::Code::OnChar, character);
    }


    // ----------------------------------------------------------------------
    // other
    // ----------------------------------------------------------------------

    // the user clicked Cancel in the progress dialog
    val cancelProgress()
    {
        WebApplicationInterface::GetInstance().OnProgressDialogCancel();
        return val(true);
    }


    // Makes the engine fail, for the tests of what the page does then. The kinds: "exception", an error
    // that no part of the engine foresaw; "abort", the end of the program; "trap", what the use of a
    // wrong address does.
    val failForTests(std::string kind)
    {
        const Host::AsyncEntry async_entry;

        return Run(
            [&]() -> val
            {
                if( kind == "abort" )
                    abort();

                if( kind == "trap" )
                    __builtin_trap();

                throw std::runtime_error("The engine was made to fail by a test.");
            });
    }


    // ----------------------------------------------------------------------
    // web views: the pages of the engine (dialogs, question text, reports) that use the Action Invoker
    // ----------------------------------------------------------------------

    // Creates the engine's side of a page that uses CSProActionInvoker, returning its identifier. The pages
    // of the engine's own dialogs come with an access token (see the htmlDialog request); other pages are
    // created without one (null, undefined or an empty text). The input data comes with a page that is shown
    // while the engine does not wait (see the view notification); it is null or undefined for all others.
    val createWebView(val access_token, val input_data)
    {
        return RunNow(
            [&]()
            {
                auto get_text = [](const val& value)
                {
                    return ( value.isString() && value["length"].as<int>() > 0 ) ? SharableString(value.as<std::string>()) :
                                                                                   SharableString();
                };

                return val(WebActionInvoker::CreateWebView(get_text(access_token), get_text(input_data)));
            });
    }

    // The page has gone. It can be called while an action of the page is in progress: the logic that the action
    // runs goes to its end (see WebActionInvoker.cpp), and the engine's side of the web view stays until it has.
    val destroyWebView(int web_view_id)
    {
        return RunNow(
            [&]()
            {
                WebActionInvoker::DestroyWebView(web_view_id);
                return val(true);
            });
    }

    // a synchronous call of CSProActionInvoker: returns the response (JSON text)
    val processWebMessage(int web_view_id, std::string message)
    {
        return RunNow(
            [&]()
            {
                const SharableString response = WebActionInvoker::ProcessMessage(web_view_id, std::move(message), false);
                return response.IsSet() ? TextToValue(*response) : val::null();
            });
    }

    // an asynchronous call of CSProActionInvoker: resolves to the response (JSON text)
    val processWebMessageAsync(int web_view_id, std::string message)
    {
        const Host::AsyncEntry async_entry;

        return Run(
            [&]()
            {
                const SharableString response = WebActionInvoker::ProcessMessage(web_view_id, std::move(message), true);
                return response.IsSet() ? TextToValue(*response) : val::null();
            });
    }

private:
    // Moves in the case. What the caller has to be told of comes from the function that is called first: an error is an
    // ordinary one as long as the engine does not move, and the case goes on (see Move).
    template<typename CheckFunction, typename MovementFunction>
    val RunMovement(CheckFunction check_function, MovementFunction movement_function)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);
                check_function(engine);

                Move(
                    [&]()
                    {
                        movement_function(engine);
                        ShowFieldOfCase(engine);
                    });

                return PageToValue(engine);
            });
    }

    template<typename MovementFunction>
    val RunMovement(MovementFunction movement_function)
    {
        return RunMovement([](CoreEntryEngineInterface& /*engine*/) { }, movement_function);
    }

    val RunKeyFunction(const SpecialFunction::Code special_function, const int argument)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);

                CRunAplEntry& run_apl = *engine.GetRunAplEntry();
                const unsigned adjusted_places = GetNumberOfAdjustedPlaces();
                double value = argument;

                if( run_apl.HasSpecialFunction(special_function) )
                {
                    const Engine::Value result = run_apl.ExecSpecialFunction(special_function, argument);

                    // (a function that returns nothing takes the key away)
                    value = ( result.is<double>() && !IsSpecial(result.get<double>()) ) ? result.get<double>() : 0;
                }

                return WriteToValue(
                    [&](JsonWriter& json_writer)
                    {
                        json_writer.BeginObject()
                                   .Write("value", value)
                                   .Write("hasRequest", run_apl.HasSomeRequest() || run_apl.IsStopRequested() || GetNumberOfAdjustedPlaces() != adjusted_places)
                                   .EndObject();
                    });
            });
    }

    // inserts, deletes or sorts the occurrences of a group; resolves to whether that was done
    template<typename ChangeFunction>
    val ChangeOccurrences(const OccurrenceChange::Type type, ChangeFunction change_function)
    {
        return RunCommand(
            [&](CoreEntryEngineInterface& engine)
            {
                GetPage(engine);

                return val(Move(
                    [&]()
                    {
                        const OccurrenceChange occurrence_change(type);
                        return static_cast<bool>(change_function(engine));
                    }));
            });
    }
};



// --------------------------------------------------------------------------
// the local file server
// --------------------------------------------------------------------------

namespace
{
    // Returns the content for a URL of the local file server as { content: Uint8Array, contentType }, or null
    // when there is no such content. The URL can be whole, its path (/wlfs/...), or the part that follows wlfs/.
    val GetVirtualFile(std::string url)
    {
        return RunNow(
            [&]()
            {
                const std::optional<WebLocalFileServer::Content> content = WebLocalFileServer::GetContent(url);

                if( !content.has_value() )
                    return val::null();

                return val::take_ownership(csweb_value_from_file(reinterpret_cast<const unsigned char*>(content->content->data()),
                                                                 static_cast<int>(content->content->size()),
                                                                 content->content_type.c_str()));
            });
    }


    // Returns the content of a URL of the local file server as text, or null.
    val GetVirtualFileContent(std::string url)
    {
        return RunNow(
            [&]()
            {
                const std::optional<std::string> text = GetVirtualFileText(url);
                return text.has_value() ? TextToValue(*text) : val::null();
            });
    }
}



// --------------------------------------------------------------------------
// start-up
// --------------------------------------------------------------------------

int main()
{
    // files that the engine creates can be written to again (Emscripten masks the write permission by default)
    umask(0);

    for( const char* const directory : { "/tmp", "/Assets", "/CSPro", "/CSPro/app", "/CSPro/csentry", "/CSPro/downloads" } )
        mkdir(directory, 0777);

    InitializeCSProEnvironment();

    Host::Initialize();

    PlatformInterface* const platform_interface = PlatformInterface::GetInstance();

    platform_interface->SetApplicationInterface(&WebApplicationInterface::GetInstance());

    platform_interface->SetTempDirectory("/tmp/");
    platform_interface->SetApplicationDirectory("/CSPro/app");
    platform_interface->SetCSEntryDirectory("/CSPro/csentry");
    platform_interface->SetExternalMemoryCardDirectory(std::string());
    platform_interface->SetInternalStorageDirectory("/CSPro");
    platform_interface->SetAssetsDirectory("/Assets");
    platform_interface->SetDownloadsDirectory("/CSPro/downloads");

    // the functions of the API throw the errors that the engine returns
    csweb_install_api();

    return 0;
}


EMSCRIPTEN_BINDINGS(csentry_web)
{
    using emscripten::async;

    emscripten::function("getVirtualFile", &GetVirtualFile);
    emscripten::function("getVirtualFileContent", &GetVirtualFileContent);

    emscripten::class_<CSProEngine>("CSProEngine")
        .constructor<>()

        // the engine
        .function("configure", &CSProEngine::configure)
        .function("getEngineInfo", &CSProEngine::getEngineInfo)

        // the application
        .function("initApplication", &CSProEngine::initApplication, async())
        .function("closeApplication", &CSProEngine::closeApplication, async())
        .function("isApplicationLoaded", &CSProEngine::isApplicationLoaded)
        .function("checkCompiledApplication", &CSProEngine::checkCompiledApplication)
        .function("md5OfFile", &CSProEngine::md5OfFile)
        .function("fingerprintDataFile", &CSProEngine::fingerprintDataFile)
        .function("writeUnwrittenData", &CSProEngine::writeUnwrittenData)
        .function("getApplicationInfo", &CSProEngine::getApplicationInfo)
        .function("getState", &CSProEngine::getState)
        .function("setOperatorId", &CSProEngine::setOperatorId)
        .function("queryPffStartMode", &CSProEngine::queryPffStartMode)

        // the cases
        .function("getSequentialCaseIds", &CSProEngine::getSequentialCaseIds)
        .function("getCases", &CSProEngine::getCases)
        .function("start", &CSProEngine::start, async())
        .function("startAtLevel", &CSProEngine::startAtLevel, async())
        .function("modifyCase", &CSProEngine::modifyCase, async())
        .function("insertCase", &CSProEngine::insertCase, async())
        .function("insertCaseAtLevel", &CSProEngine::insertCaseAtLevel, async())
        .function("deleteCase", &CSProEngine::deleteCase, async())
        .function("viewCase", &CSProEngine::viewCase, async())
        .function("viewCurrentCase", &CSProEngine::viewCurrentCase, async())
        .function("onStop", &CSProEngine::onStop, async())
        .function("requestStop", &CSProEngine::requestStop, async())
        .function("getStopCode", &CSProEngine::getStopCode)
        .function("isSystemControlled", &CSProEngine::isSystemControlled)
        .function("partialSave", &CSProEngine::partialSave, async())
        .function("syncApp", &CSProEngine::syncApp, async())

        // the field that is being entered
        .function("getCurrentPage", &CSProEngine::getCurrentPage)
        .function("getFieldValues", &CSProEngine::getFieldValues)
        .function("setFieldValue", &CSProEngine::setFieldValue)
        .function("setPageFieldValue", &CSProEngine::setPageFieldValue)
        .function("setFieldValueAndAdvance", &CSProEngine::setFieldValueAndAdvance, async())

        // movement
        .function("nextField", &CSProEngine::nextField, async())
        .function("previousField", &CSProEngine::previousField, async())
        .function("previousPersistentField", &CSProEngine::previousPersistentField, async())
        .function("goToField", &CSProEngine::goToField, async())
        .function("moveToField", &CSProEngine::moveToField, async())
        .function("moveToBlock", &CSProEngine::moveToBlock, async())
        .function("endGroup", &CSProEngine::endGroup, async())
        .function("endGroupOcc", &CSProEngine::endGroupOcc, async())
        .function("endLevel", &CSProEngine::endLevel, async())
        .function("endLevelOcc", &CSProEngine::endLevelOcc, async())
        .function("advanceToEnd", &CSProEngine::advanceToEnd, async())
        .function("insertOcc", &CSProEngine::insertOcc, async())
        .function("insertOccAfter", &CSProEngine::insertOccAfter, async())
        .function("deleteOcc", &CSProEngine::deleteOcc, async())
        .function("sortOcc", &CSProEngine::sortOcc, async())
        .function("processPossibleRequests", &CSProEngine::processPossibleRequests, async())
        .function("changeLanguage", &CSProEngine::changeLanguage, async())
        .function("showRefusedValues", &CSProEngine::showRefusedValues, async())

        // notes
        .function("getFieldNote", &CSProEngine::getFieldNote)
        .function("setFieldNote", &CSProEngine::setFieldNote)
        .function("editFieldNote", &CSProEngine::editFieldNote, async())
        .function("editCaseNote", &CSProEngine::editCaseNote, async())
        .function("reviewNotes", &CSProEngine::reviewNotes, async())

        // the forms, the case tree and the userbar
        .function("getFormData", &CSProEngine::getFormData)
        .function("getCaseTree", &CSProEngine::getCaseTree)
        .function("getQuestionText", &CSProEngine::getQuestionText)
        .function("getUserbar", &CSProEngine::getUserbar)
        .function("runUserbarFunction", &CSProEngine::runUserbarFunction, async())
        .function("setUserbarFieldText", &CSProEngine::setUserbarFieldText)

        // the functions OnKey and OnChar of logic
        .function("runOnKey", &CSProEngine::runOnKey, async())
        .function("runOnChar", &CSProEngine::runOnChar, async())

        // other
        .function("cancelProgress", &CSProEngine::cancelProgress)
        .function("failForTests", &CSProEngine::failForTests, async())

        // web views
        .function("createWebView", &CSProEngine::createWebView)
        .function("destroyWebView", &CSProEngine::destroyWebView)
        .function("processWebMessage", &CSProEngine::processWebMessage)
        .function("processWebMessageAsync", &CSProEngine::processWebMessageAsync, async())
        ;
}
