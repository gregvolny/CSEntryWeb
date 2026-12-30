#include "StdAfx.h"
#include "WebApplicationInterface.h"
#include "HostBridge.h"
#include "PartialCases.h"
#include "WebActionInvoker.h"
#include "WebHttpConnection.h"
#include "WebUserbar.h"
#include "WrappedFunctions.h"
#include <zToolsO/ExceptionHolder.h>
#include <zToolsO/RaiiHelpers.h>
#include <zToolsO/Screen.h>
#include <zUtilO/PortableColor.h>
#include <zUtilO/TemporaryFile.h>
#include <zUtilO/Viewers.h>
#include <zHtml/NavigationAddress.h>
#include <zHtml/PortableLocalhost.h>
#include <zHtml/UseHtmlDialogs.h>
#include <zHtml/WebViewSyncOperationMarker.h>
#include <zMessageO/Messages.h>
#include <zMessageO/RuntimeMessage.h>
#include <zNetwork/FileInfo.h>
#include <zNetwork/FtpConnection.h>
#include <zNetwork/OAuth2Authorizer.h>
#include <zNetwork/OAuth2Token.h>
#include <zNetwork/ParsedUri.h>
#include <zNetwork/SyncException.h>
#include <zNetwork/UsernamePassword.h>
#include <zSyncO/BluetoothDeviceInfo.h>
#include <zSyncO/IBluetoothAdapter.h>
#include <zMapping/IMapUI.h>
#include <zEngineO/PffExecutor.h>
#include <zEngineO/SystemApp.h>
#include <zBridgeO/NPff.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <engine/Entdrv.h>


namespace
{
    // The message of the engine for something that a synchronization cannot do, "Synchronization error: %s":
    // the text given with it is the whole explanation. (A number that the engine has no text for is shown
    // to the operator as "No text provided for message ...".)
    constexpr int SyncErrorMessageNumber = 100114;


    [[noreturn]] void RefuseFtp()
    {
        throw SyncError(SyncErrorMessageNumber, "FTP is not available in the browser.");
    }


    // The connection that the engine gets when it asks for one to an FTP server.
    //
    // The engine asks for the connection at a place where it expects no error: the syncconnect function
    // of logic has nothing there that catches one, so an error cuts off the procedure that called it and
    // the case that is being entered cannot go on. The engine does expect a connection to fail when it
    // connects: it then tells the operator why, and syncconnect gives 0 to logic. So that is where FTP
    // is refused.
    class UnavailableFtpConnection : public FtpConnection
    {
    protected:
        std::string DoConnect(const std::string& /*username*/, const std::string& /*password*/) override { RefuseFtp(); }
        void DoDisconnect() override { }

    public:
        // (never used: the connection does not connect)
        using FileBasedConnection::Download;
        void Download(const std::string& /*remote_file_path*/, std::ostream& /*output_stream*/) override { RefuseFtp(); }

        using FileBasedConnection::Upload;
        void Upload(std::istream& /*input_stream*/, int64_t /*input_size_bytes*/, const std::string& /*remote_file_path*/) override { RefuseFtp(); }

        bool FileExists(const std::string& /*remote_path*/) override { RefuseFtp(); }
        bool FileIsRegular(const std::string& /*remote_path*/) override { RefuseFtp(); }
        bool FileIsDirectory(const std::string& /*remote_path*/) override { RefuseFtp(); }
        int64_t FileModifiedTime(const std::string& /*remote_path*/) override { RefuseFtp(); }
        std::vector<FileInfo> GetDirectoryListing(const std::string& /*remote_directory_path*/, bool /*request_file_md5s*/) override { RefuseFtp(); }

        void FileRename(const std::string& /*old_remote_file_path*/, const std::string& /*new_remote_file_path*/) override { RefuseFtp(); }
        void FileDelete(const std::string& /*remote_file_path*/) override { RefuseFtp(); }
        void DirectoryDelete(const std::string& /*remote_directory_path*/) override { RefuseFtp(); }
    };


    std::vector<std::string> ToUtf8(const std::vector<CString>& texts)
    {
        std::vector<std::string> utf8_texts;
        utf8_texts.reserve(texts.size());

        for( const CString& text : texts )
            utf8_texts.emplace_back(UTF8_TODO::GetUtf8(text));

        return utf8_texts;
    }


    void WriteRows(JsonWriter& json_writer, std::string_view key_sv, const std::vector<std::vector<CString>*>& data)
    {
        json_writer.BeginArray(key_sv);

        for( const std::vector<CString>* const row : data )
        {
            json_writer.BeginArray();

            if( row != nullptr )
            {
                for( const CString& cell : *row )
                    json_writer.Write(UTF8_TODO::GetUtf8(cell));
            }

            json_writer.EndArray();
        }

        json_writer.EndArray();
    }


    // the answer of the host as an integer, or the default when the host did not answer with a number
    int GetInteger(const std::optional<JsonNode>& reply, const int default_value)
    {
        if( reply.has_value() && reply->IsNumber() )
            return static_cast<int>(reply->GetDouble());

        return default_value;
    }


    bool GetBoolean(const std::optional<JsonNode>& reply, const bool default_value)
    {
        if( reply.has_value() && reply->IsBoolean() )
            return reply->Get<bool>();

        return default_value;
    }


    std::optional<std::string> GetText(const std::optional<JsonNode>& reply)
    {
        if( reply.has_value() && reply->IsString() )
            return reply->Get<std::string>();

        return std::nullopt;
    }


    // a caller for asking the Action Invoker what a dialog was going to show
    class DialogInputDataCaller : public ActionInvoker::Caller
    {
    public:
        int GetCallerId() const override        { return -1; }
        CancelFlag& GetCancelFlag() override    { return m_cancelFlag; }
        std::string GetRootDirectory() override { return std::string(); }

    private:
        CancelFlag m_cancelFlag;
    };
}


WebApplicationInterface::WebApplicationInterface()
    :   m_coreEntryEngineInterface(nullptr),
        m_coreEntryEngineInterfaceInitialized(false),
        m_engineUIProcessor(*this),
        m_localeLanguage("en_US"),
        m_progressDialogCanceled(false),
        m_lastProgressBreatheTime(0)
{
}


WebApplicationInterface::~WebApplicationInterface()
{
}


WebApplicationInterface& WebApplicationInterface::GetInstance()
{
    // never destroyed: the engine uses it until the module is unloaded
    static WebApplicationInterface* const instance = new WebApplicationInterface;
    return *instance;
}


void WebApplicationInterface::SetCoreEntryEngineInterface(CoreEntryEngineInterface* const core_entry_engine_interface, const bool initialized)
{
    m_coreEntryEngineInterface = core_entry_engine_interface;
    m_coreEntryEngineInterfaceInitialized = ( core_entry_engine_interface != nullptr && initialized );
}


void WebApplicationInterface::ReportCannotWait(const char* const what)
{
    DisplayErrorMessage(FormatText("%s cannot be shown while a synchronous JavaScript call into CSPro is in progress. "
                                   "Change the JavaScript call to be asynchronous.", what));
}



// --------------------------------------------------------------------------
// ApplicationInterface overrides
// --------------------------------------------------------------------------

SharableString WebApplicationInterface::BarcodeRead(const std::string& message_text)
{
    if( !Host::CanWait() )
        return SharableString();

    const std::optional<std::string> barcode = GetText(Host::Request("barcodeRead", Host::Payload().Add("message", message_text).Text()));

    return barcode.has_value() ? SharableString(*barcode) :
                                 SharableString();
}


bool WebApplicationInterface::IsNetworkConnected(const bool wifi, const bool mobile)
{
    return GetBoolean(Host::Notify("isNetworkConnected", Host::Payload().Add("wifi", wifi).Add("mobile", mobile).Text()), true);
}



// --------------------------------------------------------------------------
// BaseApplicationInterface overrides
// --------------------------------------------------------------------------

ObjectTransporter* WebApplicationInterface::GetObjectTransporter()
{
    // the engine's object transporter needs a loaded application; before that (and while one
    // is loading) only the Common Store and the Action Invoker are available
    if( m_coreEntryEngineInterfaceInitialized )
        return m_coreEntryEngineInterface->GetObjectTransporter();

    return &m_fallbackObjectTransporter;
}


void WebApplicationInterface::RefreshPage(const RefreshPageContents contents)
{
    Host::Notify("refreshPage", Host::Payload().Add("contents", ( contents == RefreshPageContents::Notes ) ? "notes" : "all").Text());
}


void WebApplicationInterface::DisplayErrorMessage(const cs::string_view_sz error_message_sv)
{
    ShowModalDialog("", error_message_sv, MB_OK);
}


SharableString WebApplicationInterface::ShowHtmlDialog(const char* const request_type, const NavigationAddress& navigation_address,
                                                       const std::string* const action_invoker_access_token_override,
                                                       const SharableString& display_options_json, ExceptionHolder* const exception_holder)
{
    if( !Host::CanWait() )
    {
        ReportCannotWait("An HTML dialog");
        return SharableString();
    }

    Host::Payload payload;

    if( navigation_address.IsHtmlFilePath() )
    {
        payload.Add("url", PortableLocalhost::CreateFileUrl(navigation_address.GetHtmlFilePath()));
        payload.Add("path", navigation_address.GetHtmlFilePath());
    }

    else
    {
        payload.Add("url", navigation_address.GetUri());
    }

    payload.Add("name", navigation_address.GetName());

    if( action_invoker_access_token_override != nullptr )
        payload.Add("accessToken", *action_invoker_access_token_override);

    if( display_options_json.IsSet() && !display_options_json->empty() )
    {
        try
        {
            const JsonNode display_options_node = Json::Parse(*display_options_json);
            payload.Writer().Key("displayOptions").Write(display_options_node);
        }

        catch( const CSProException& )
        {
        }
    }

    // if the Action Invoker terminates in an exception, it will be held using an ExceptionHolder
    const RAII::PushOnVectorAndPopOnDestruction<ExceptionHolder*> exception_holder_holder(m_exceptionHolders, exception_holder);

    // the result is the JSON text given to CS.UI.closeDialog, or nothing when the dialog was canceled
    const std::optional<JsonNode> reply = Host::Request(request_type, payload.Text());

    if( !reply.has_value() )
        return ShowHtmlDialogWithoutHost(navigation_address);

    if( reply->IsNull() )
        return SharableString();

    return reply->IsString() ? SharableString(reply->Get<std::string>()) :
                               SharableString(reply->GetNodeAsString());
}


// (see overlay/zHtml/UseHtmlDialogs.h)
bool UHD::host_shows_html_dialogs = true;


SharableString WebApplicationInterface::ShowHtmlDialogWithoutHost(const NavigationAddress& navigation_address)
{
    // The host did not show the dialog. (One that can show none says so at the start: see
    // overlay/zHtml/UseHtmlDialogs.h.) Most dialogs can go unanswered, which the engine takes as the user
    // canceling them. An error message cannot: the engine shows it again until a button is chosen. So it is
    // shown as a simple message, and when the host does not show that either, the default button is chosen.
    if( navigation_address.GetName() != "errmsg" )
        return SharableString();

    // what the dialog was going to show: { title, message, defaultButtonIndex, buttons: [ { caption, index } ] }
    std::string title;
    std::string message;
    std::vector<std::string> button_captions;
    std::vector<int> button_indexes;
    int default_button_index = 0;

    {
        try
        {
            // the same question that the dialog asks: CS.UI.getInputData()
            DialogInputDataCaller caller;
            const ActionInvoker::Result input_data = ObjectTransporter::GetActionInvokerRuntime()->ProcessAction(ActionInvoker::Action::UI_getInputData,
                                                                                                                 SharableString(), caller);

            if( input_data.GetType() != ActionInvoker::Result::Type::JsonText )
                throw CSProException("The dialog has no input data.");

            const JsonNode input_node = Json::Parse(*input_data.GetStringResult());

            title = input_node.GetOptional<std::string>("title").value_or(std::string());
            message = input_node.GetOptional<std::string>("message").value_or(std::string());
            default_button_index = input_node.GetOptional<int>("defaultButtonIndex").value_or(0);

            for( const JsonNode& button_node : input_node.GetArrayOrEmpty("buttons") )
            {
                button_captions.emplace_back(button_node.GetOptional<std::string>("caption").value_or(std::string()));
                button_indexes.emplace_back(button_node.GetOptional<int>("index").value_or(static_cast<int>(button_indexes.size()) + 1));
            }
        }

        catch( const CSProException& )
        {
        }
    }

    const auto default_button = std::find(button_indexes.cbegin(), button_indexes.cend(), default_button_index);
    const bool has_default_button = ( default_button != button_indexes.cend() );

    int selected_button_index = has_default_button      ? default_button_index :
                                !button_indexes.empty() ? button_indexes.front() :
                                                          1;

    Host::Payload payload;

    payload.Add("title", title)
           .Add("message", message)
           .Add("buttons", button_captions);

    // (without a default the host decides what the Enter key does)
    if( has_default_button )
        payload.Add("defaultButton", static_cast<int>(std::distance(button_indexes.cbegin(), default_button)));

    const std::optional<JsonNode> reply = Host::Request("messageDialog", payload.Text());

    if( !reply.has_value() )
    {
        Host::Log(SO::Concatenate("[CSPro] ", title, title.empty() ? "" : ": ", message));
    }

    else if( reply->IsNumber() )
    {
        // the zero-based position of the button
        const double button_position = reply->GetDouble();

        if( button_position >= 0 && button_position < button_indexes.size() )
            selected_button_index = button_indexes[static_cast<size_t>(button_position)];
    }

    return SharableString(FormatText("{\"index\":%d}", selected_button_index));
}


SharableString WebApplicationInterface::DisplayCSHtmlDlg(const NavigationAddress& navigation_address,
                                                         const std::string* const action_invoker_access_token_override,
                                                         ExceptionHolder* const exception_holder)
{
    return ShowHtmlDialog("htmlDialog", navigation_address, action_invoker_access_token_override, SharableString(), exception_holder);
}


SharableString WebApplicationInterface::DisplayHtmlDialogFunctionDlg(const NavigationAddress& navigation_address,
                                                                     const std::string* const action_invoker_access_token_override,
                                                                     const SharableString& display_options_json,
                                                                     ExceptionHolder* const exception_holder)
{
    return ShowHtmlDialog("htmlDialog", navigation_address, action_invoker_access_token_override, display_options_json, exception_holder);
}


int WebApplicationInterface::ShowModalDialog(const cs::string_view_sz title_sv, const cs::string_view_sz message_sv, const int mbType)
{
    const int default_button = ( mbType == MB_YESNO )    ? IDNO :
                               ( mbType == MB_OKCANCEL ) ? IDCANCEL :
                                                           IDOK;

    const std::string payload = Host::Payload().Add("title", std::string_view(title_sv))
                                               .Add("message", std::string_view(message_sv))
                                               .Add("type", mbType)
                                               .Text();

    std::optional<JsonNode> reply;

    try
    {
        // during a synchronous call the host can only use a dialog that blocks the page (alert, confirm)
        reply = Host::CanWait() ? Host::Request("modalDialog", payload) :
                                  Host::Notify("blockingDialog", payload);
    }

    catch( const CSProException& exception )
    {
        Host::LogError(exception.what());
    }

    if( !reply.has_value() )
        Host::Log(SO::Concatenate("[CSPro] ", std::string_view(title_sv), title_sv.empty() ? "" : ": ", std::string_view(message_sv)));

    const int button = GetInteger(reply, default_button);

    if( mbType == MB_YESNO )
    {
        return ( button == IDYES ) ? IDYES : IDNO;
    }

    else if( mbType == MB_OKCANCEL )
    {
        return ( button == IDOK ) ? IDOK : IDCANCEL;
    }

    else
    {
        return ( button == IDCANCEL ) ? IDCANCEL : IDOK;
    }
}


// The button that has the keyboard in a message with several buttons. The engine shows such a message without a page
// where the browser cannot serve one (see overlay/zHtml/UseHtmlDialogs.h), and does not say then which button it is
// (CEntryDriver::HandleErrorMessage_pre77 in cspro/zEntryO/EntDrv.cpp; on Windows it does): whoever pressed the Enter key out
// of habit accepted a value that is out of range. So the number is kept here on the way of the engine to ShowMessage. The linker
// makes that possible (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains how that works).

// CEntryDriver::HandleErrorMessage
int RealHandleErrorMessage(CEntryDriver* driver, MessageType message_type, const RuntimeMessage& runtime_message)
    __asm__("__real__ZN12CEntryDriver18HandleErrorMessageE11MessageTypeRK14RuntimeMessage");

int WrapHandleErrorMessage(CEntryDriver* driver, MessageType message_type, const RuntimeMessage& runtime_message)
    __asm__("__wrap__ZN12CEntryDriver18HandleErrorMessageE11MessageTypeRK14RuntimeMessage");


namespace
{
    std::optional<size_t> DefaultMessageButton; // (zero-based)
}


int WrapHandleErrorMessage(CEntryDriver* const driver, const MessageType message_type, const RuntimeMessage& runtime_message)
{
    const RAII::SetValueAndRestoreOnDestruction<std::optional<size_t>> default_message_button(DefaultMessageButton,
        ( runtime_message.select_buttons != nullptr ) ? runtime_message.select_buttons->default_button_number : std::nullopt);

    return RealHandleErrorMessage(driver, message_type, runtime_message);
}


int WebApplicationInterface::ShowMessage(const CString& title, const CString& message, const std::vector<CString>& aButtons)
{
    // returns the zero-based index of the button (the caller repeats the message on a negative value)
    if( !Host::CanWait() )
    {
        ShowModalDialog(UTF8_TODO::GetUtf8(title), UTF8_TODO::GetUtf8(message), MB_OK);
        return 0;
    }

    Host::Payload payload;

    payload.AddText("title", title)
           .AddText("message", message)
           .Add("buttons", ToUtf8(aButtons));

    // (without a default the host decides what the Enter key does)
    if( DefaultMessageButton.has_value() )
        payload.Add("defaultButton", static_cast<int>(*DefaultMessageButton));

    const int button_index = GetInteger(Host::Request("messageDialog", payload.Text()), 0);

    return ( button_index >= 0 && ( aButtons.empty() || static_cast<size_t>(button_index) < aButtons.size() ) ) ? button_index :
                                                                                                                 0;
}


bool WebApplicationInterface::GpsOpen()
{
    return GetBoolean(Host::Notify("gpsOpen", "{}"), false);
}


bool WebApplicationInterface::GpsClose()
{
    return GetBoolean(Host::Notify("gpsClose", "{}"), true);
}


CString WebApplicationInterface::GpsRead(const int waitTime, const int accuracy, const std::optional<std::string>& dialog_text)
{
    if( !Host::CanWait() )
        return CString();

    // waitTime: how long to wait for a reading, in milliseconds; accuracy: the accuracy wanted, in
    // meters (0: any reading will do)
    Host::Payload payload;
    payload.Add("waitTime", waitTime).Add("accuracy", accuracy);

    if( dialog_text.has_value() )
        payload.Add("dialogText", *dialog_text);

    // latitude;longitude;altitude;satellites;accuracy;readtime, or blank when there is no reading
    return UTF8_TODO::GetCString(GetText(Host::Request("gpsRead", payload.Text())).value_or(std::string()));
}


CString WebApplicationInterface::GpsReadLast()
{
    return UTF8_TODO::GetCString(GetText(Host::Notify("gpsReadLast", "{}")).value_or(std::string()));
}


CString WebApplicationInterface::GpsReadInteractive(const bool /*read_interactive_mode*/, const BaseMapSelection& /*base_map_selection*/,
                                                    const std::optional<std::string>& message, const double read_duration)
{
    // there is no map to choose a point on, so this is an ordinary reading (whose time to wait is
    // in milliseconds; the duration given here is in seconds)
    return GpsRead(static_cast<int>(read_duration * 1000), 0, message);
}


std::optional<UsernamePassword> WebApplicationInterface::ShowLoginDialog(const std::string& server, const bool show_invalid_error)
{
    // the engine asks for the user name and the password of an FTP server before it connects (see
    // UnavailableFtpConnection): the operator is not asked for what cannot be used
    if( SO::EqualsOneOf(ParsedUri(server).scheme, "ftp", "ftps", "ftpes") )
        RefuseFtp();

    if( !Host::CanWait() )
        return std::nullopt;

    const std::optional<JsonNode> reply = Host::Request("loginDialog", Host::Payload().Add("server", server)
                                                                                       .Add("showInvalidError", show_invalid_error)
                                                                                       .Text());

    if( !reply.has_value() || !reply->IsObject() || !reply->Contains("username") )
        return std::nullopt;

    return UsernamePassword
    {
        reply->GetOrDefault<std::string>("username", std::string()),
        reply->GetOrDefault<std::string>("password", std::string())
    };
}


std::optional<BluetoothDeviceInfo> WebApplicationInterface::ChooseBluetoothDevice(const GUID& /*service_uuid*/)
{
    return std::nullopt;
}


OAuth2Token WebApplicationInterface::OAuth2Authorize(OAuth2Authorizer& /*oauth2_authorizer*/)
{
    throw SyncError(SyncErrorMessageNumber, "Signing in to this service is not available in the browser.");
}


void WebApplicationInterface::EngineAbort()
{
    ShowModalDialog(MGF::GetMessageText(MGF::AbortTitle).GetString(), MGF::GetMessageText(MGF::ErrorEngine).GetString(), MB_OK);
}


bool WebApplicationInterface::ExecSystem(const std::string& command, const bool wait)
{
    const std::string payload = Host::Payload().Add("command", command).Add("wait", wait).Text();

    return GetBoolean(( wait && Host::CanWait() ) ? Host::Request("execSystem", payload) :
                                                    Host::Notify("execSystem", payload), false);
}


bool WebApplicationInterface::ExecPff(const std::string& pff_file_path)
{
    return GetBoolean(Host::Notify("execPff", Host::Payload().Add("path", pff_file_path).Text()), false);
}


std::string WebApplicationInterface::GetProperty(const std::string& parameter)
{
    return GetText(Host::Notify("getProperty", Host::Payload().Add("name", parameter).Text())).value_or(std::string());
}


void WebApplicationInterface::SetProperty(const std::string& parameter, const std::string& value)
{
    Host::Notify("setProperty", Host::Payload().Add("name", parameter).Add("value", value).Text());
}


void WebApplicationInterface::ShowProgressDialog(const std::string& message)
{
    m_progressDialogCanceled = false;
    m_lastProgressBreatheTime = 0;

    Host::Notify("progress", Host::Payload().Add("action", "show").Add("message", message).Text());
    Host::Breathe();
}


void WebApplicationInterface::HideProgressDialog()
{
    Host::Notify("progress", Host::Payload().Add("action", "hide").Text());
}


bool WebApplicationInterface::UpdateProgressDialog(const int progressPercent, const std::string* const message)
{
    if( !m_progressDialogCanceled )
    {
        // -2 means that there is no change to the progress
        if( message != nullptr || progressPercent >= -1 )
        {
            Host::Payload payload;
            payload.Add("action", "update").Add("percent", progressPercent);

            if( message != nullptr )
                payload.Add("message", *message);

            Host::Notify("progress", payload.Text());
        }

        // let the page repaint and handle a click on Cancel, but not too often: the interval begins
        // when the engine goes on, so that a pause that lasts long is not followed by the next at once
        constexpr double BreatheIntervalMilliseconds = 100;

        if( ( emscripten_get_now() - m_lastProgressBreatheTime ) >= BreatheIntervalMilliseconds )
        {
            Host::Breathe();
            m_lastProgressBreatheTime = emscripten_get_now();
        }
    }

    return m_progressDialogCanceled;
}


bool WebApplicationInterface::PartialSave(const bool bPartialSaveClearSkipped, const bool bFromLogic)
{
    const bool saved = ( m_coreEntryEngineInterface != nullptr && PartialCases::Save(*m_coreEntryEngineInterface, bPartialSaveClearSkipped, bFromLogic) );

    // (the list of the cases can stand beside the form: the case is in it now, as CSEntry on Windows shows it, see
    // CMainFrame::OnKeyChanged)
    if( saved )
        Host::Notify("partialSave", "{}");

    return saved;
}


int WebApplicationInterface::ShowChoiceDialog(const CString& title, const std::vector<std::vector<CString>*>& data)
{
    // returns the one-based index of the choice, or 0 when the dialog was canceled
    if( !Host::CanWait() )
    {
        ReportCannotWait("A list of choices");
        return 0;
    }

    std::vector<std::string> choices;

    for( const std::vector<CString>* const row : data )
    {
        CString choice = ( row != nullptr && !row->empty() ) ? row->front() : CString();
        choice.TrimRight();
        choices.emplace_back(UTF8_TODO::GetUtf8(choice));
    }

    const int choice_number = GetInteger(Host::Request("choiceDialog", Host::Payload().AddText("title", title)
                                                                                      .Add("choices", choices)
                                                                                      .Text()), 0);

    return ( choice_number >= 1 && static_cast<size_t>(choice_number) <= data.size() ) ? choice_number :
                                                                                         0;
}


int WebApplicationInterface::ShowShowDialog(const std::vector<CString>* const column_titles, const std::vector<PortableColor>* const row_text_colors,
                                            const std::vector<std::vector<CString>*>& data, const CString& heading)
{
    // returns the one-based index of the row, or 0 when the dialog was canceled
    if( !Host::CanWait() )
    {
        ReportCannotWait("A list");
        return 0;
    }

    Host::Payload payload;
    payload.AddText("heading", heading);

    if( column_titles != nullptr )
        payload.Add("columnTitles", ToUtf8(*column_titles));

    if( row_text_colors != nullptr )
    {
        payload.Writer().BeginArray("rowTextColors");

        for( const PortableColor& row_text_color : *row_text_colors )
            payload.Writer().Write(row_text_color.ToStringRGB());

        payload.Writer().EndArray();
    }

    WriteRows(payload.Writer(), "rows", data);

    const int row_number = GetInteger(Host::Request("showDialog", payload.Text()), 0);

    return ( row_number >= 1 && static_cast<size_t>(row_number) <= data.size() ) ? row_number :
                                                                                   0;
}


int WebApplicationInterface::ShowSelcaseDialog(const std::vector<CString>* const column_titles, const std::vector<std::vector<CString>*>& data,
                                               const CString& heading, std::vector<bool>* const selections)
{
    // one selection: returns the one-based index of the row, or 0 when the dialog was canceled;
    // several selections: sets the selections and returns 1, or 0 when the dialog was canceled
    if( !Host::CanWait() )
    {
        ReportCannotWait("A list");
        return 0;
    }

    const bool multiple_selections = ( selections != nullptr );

    Host::Payload payload;
    payload.AddText("heading", heading).Add("multiple", multiple_selections);

    if( column_titles != nullptr )
        payload.Add("columnTitles", ToUtf8(*column_titles));

    WriteRows(payload.Writer(), "rows", data);

    const std::optional<JsonNode> reply = Host::Request("selectDialog", payload.Text());

    if( !reply.has_value() )
        return 0;

    // the host answers with the zero-based indexes of the selected rows
    std::vector<size_t> selected_rows;

    if( reply->IsArray() )
    {
        for( const JsonNode& row_node : reply->GetArray() )
        {
            if( row_node.IsNumber() && row_node.GetDouble() >= 0 && row_node.GetDouble() < data.size() )
                selected_rows.emplace_back(static_cast<size_t>(row_node.GetDouble()));
        }
    }

    else if( reply->IsNumber() && reply->GetDouble() >= 0 && reply->GetDouble() < data.size() )
    {
        selected_rows.emplace_back(static_cast<size_t>(reply->GetDouble()));
    }

    if( !multiple_selections )
        return selected_rows.empty() ? 0 : static_cast<int>(selected_rows.front() + 1);

    if( !reply->IsArray() )
        return 0;

    for( const size_t selected_row : selected_rows )
    {
        if( selected_row < selections->size() )
            selections->at(selected_row) = true;
    }

    return 1;
}


std::tuple<int, int> WebApplicationInterface::GetMaxDisplaySize() const
{
    int width = 1024;
    int height = 768;

    const std::optional<JsonNode> reply = Host::Notify("getMaxDisplaySize", "{}");

    if( reply.has_value() && reply->IsObject() )
    {
        width = std::max(reply->GetOrDefault<int>("width", width), 100);
        height = std::max(reply->GetOrDefault<int>("height", height), 100);
    }

    return std::make_tuple(width, height);
}


// The engine asks for this size once (the constructor of Screen in cspro/zToolsO/Screen.cpp). But the window of a browser
// can become larger or smaller, and a tablet can be turned. So it is asked for again whenever somebody wants to know it:
// the linker puts the function below in the place of Screen::Instance (-Wl,--wrap in CMakeLists.txt).
const Screen& RealGetScreen() __asm__("__real__ZN6Screen8InstanceEv");
const Screen& WrapGetScreen() __asm__("__wrap__ZN6Screen8InstanceEv");

namespace
{
    // a way to the size, which is private: the compiler does not look at that in an explicit instantiation
    struct MaxDisplaySizeTag
    {
        using type = CSize Screen::*;
        friend type GetDataMember(MaxDisplaySizeTag);
    };

    template<typename Tag, typename Tag::type data_member>
    struct DataMemberAccessor
    {
        friend typename Tag::type GetDataMember(Tag) { return data_member; }
    };

    template struct DataMemberAccessor<MaxDisplaySizeTag, &Screen::m_maxDisplaySize>;
}

const Screen& WrapGetScreen()
{
    const Screen& screen = RealGetScreen();
    CSize& max_display_size = const_cast<Screen&>(screen).*GetDataMember(MaxDisplaySizeTag());

    std::tie(max_display_size.cx, max_display_size.cy) = PlatformInterface::GetInstance()->GetApplicationInterface()->GetMaxDisplaySize();

    return screen;
}


std::vector<std::string> WebApplicationInterface::GetMediaFilePaths(const MediaStore::MediaType /*media_type*/) const
{
    return { };
}


// Logic gets a version of the operating system (getos), and the log of an application has it. The engine has none for the web,
// and a placeholder in its place (GetOperatingSystemDetails in cspro/zToolsO/Tools.cpp): the browser says what the application
// runs in. (The object is not a constant, only the reference to it is.)
void WebApplicationInterface::SetBrowserName(std::string browser_name)
{
    const_cast<OperatingSystemDetails&>(GetOperatingSystemDetails()).version_number = std::move(browser_name);
}


std::string WebApplicationInterface::GetUsername() const
{
    return m_username;
}


std::string WebApplicationInterface::GetDeviceId() const
{
    // the host supplies an identifier that it keeps between sessions
    if( m_deviceId.empty() )
        m_deviceId = CreateUuid();

    return m_deviceId;
}


std::string WebApplicationInterface::GetLocaleLanguage() const
{
    return m_localeLanguage;
}


void WebApplicationInterface::StoreCredential(const std::string& attribute, const std::string& secret_value)
{
    m_credentials[attribute] = secret_value;

    Host::Notify("storeCredential", Host::Payload().Add("attribute", attribute).Add("value", secret_value).Text());
}


std::string WebApplicationInterface::RetrieveCredential(const std::string& attribute)
{
    const std::optional<std::string> value = GetText(Host::Notify("retrieveCredential", Host::Payload().Add("attribute", attribute).Text()));

    if( value.has_value() )
        return *value;

    const auto& lookup = m_credentials.find(attribute);

    return ( lookup != m_credentials.cend() ) ? lookup->second :
                                                std::string();
}


std::optional<std::string> WebApplicationInterface::GetPassword(const std::string& title, const std::string& description, const bool file_exists)
{
    if( !Host::CanWait() )
        return std::nullopt;

    return GetText(Host::Request("passwordDialog", Host::Payload().Add("title", title)
                                                                  .Add("description", description)
                                                                  .Add("fileExists", file_exists)
                                                                  .Text()));
}


void WebApplicationInterface::ParadataDriverManager(const Paradata::PortableMessage /*msg*/, const Application* /*application*/)
{
    // there is no background collection (GPS readings) in the browser
}


// The first line of an application's log says who worked, and on which device. The engine fills in these two before it asks
// for the rest, but the wrong way round (Paradata::ApplicationEvent::GetDeviceInfo in cspro/zParadataO/ApplicationEvent.cpp).
void WebApplicationInterface::ParadataDeviceInfoQuery(Paradata::ApplicationEvent::DeviceInfo& device_info)
{
    device_info.user_name = GetUsername();
    device_info.device_id = GetDeviceId();

    const auto& [width, height] = m_screenSize;

    if( width > 0 && height > 0 )
    {
        device_info.screen_width = IntToString(width);
        device_info.screen_height = IntToString(height);
    }
}


void WebApplicationInterface::ParadataDeviceStateQuery(Paradata::DeviceStateEvent::DeviceState& /*device_state*/)
{
}


double WebApplicationInterface::GetUpTime()
{
    return emscripten_get_now() / 1000;
}


std::unique_ptr<IBluetoothAdapter> WebApplicationInterface::CreateBluetoothAdapter()
{
    return nullptr;
}


std::unique_ptr<HttpConnection> WebApplicationInterface::CreateHttpConnection()
{
    return std::make_unique<WebHttpConnection>();
}


std::unique_ptr<FtpConnection> WebApplicationInterface::CreateFtpConnection()
{
    return std::make_unique<UnavailableFtpConnection>();
}


bool WebApplicationInterface::AudioPlay(const std::string& file_path, const std::string& message_text)
{
    const std::string payload = Host::Payload().Add("url", PortableLocalhost::CreateFileUrl(file_path))
                                               .Add("path", file_path)
                                               .Add("message", message_text)
                                               .Text();

    const bool played = GetBoolean(Host::CanWait() ? Host::Request("audioPlay", payload) :
                                                     Host::Notify("audioPlay", payload), false);

    // (the engine only knows that it failed, and would say so twice: "Failed to play audio: Failed to play audio")
    if( !played )
        throw CSProException("the browser could not play the recording");

    return true;
}


bool WebApplicationInterface::AudioStartRecording(const std::string& /*file_path*/, const std::optional<double> /*seconds*/,
                                                  const std::optional<unsigned int> /*sampling_rate*/)
{
    return false;
}


bool WebApplicationInterface::AudioStopRecording()
{
    return false;
}


std::unique_ptr<TemporaryFile> WebApplicationInterface::AudioRecordInteractive(const std::string& /*message_text*/,
                                                                              const std::optional<unsigned int> /*sampling_rate*/)
{
    return nullptr;
}


void WebApplicationInterface::CapturePolygonTrace(std::unique_ptr<Geometry::Polygon>& /*captured_polygon*/, const Geometry::Polygon* /*polygon*/, IMapUI* /*map*/)
{
}


void WebApplicationInterface::CapturePolygonWalk(std::unique_ptr<Geometry::Polygon>& /*captured_polygon*/, const Geometry::Polygon* /*polygon*/, IMapUI* /*map*/)
{
}



// --------------------------------------------------------------------------
// for EngineUIProcessor
// --------------------------------------------------------------------------

LRESULT WebApplicationInterface::RunEngineUIProcessor(const WPARAM wParam, const LPARAM lParam)
{
    return m_engineUIProcessor.ProcessMessage(wParam, lParam);
}


bool WebApplicationInterface::CaptureImage(EngineUI::CaptureImageNode& capture_image_node)
{
    if( !Host::CanWait() )
        return false;

    const bool photo = ( capture_image_node.action == EngineUI::CaptureImageNode::Action::TakePhoto );

    // The image goes to a file that this function names: the engine loads the file and then deletes
    // it. A photo is a JPEG file; a signature is a drawing, so a PNG file.
    const std::string output_file_path = PortableFunctions::GetUniqueFilePathInDirectory(PlatformInterface::GetInstance()->GetTempDirectory(),
                                                                                         photo ? "jpg" : "png");

    Host::Payload payload;
    payload.Add("action", photo ? "photo" : "signature")
           .Add("outputPath", output_file_path);

    if( capture_image_node.overlay_message.IsSet() )
        payload.Add("message", *capture_image_node.overlay_message);

    // the host writes the image to the output path (in the engine's file system) and answers true
    if( !GetBoolean(Host::Request("captureImage", payload.Text()), false) || !PortableFunctions::FileIsRegular(output_file_path) )
        return false;

    capture_image_node.output_file_path = output_file_path;

    return true;
}


void WebApplicationInterface::CreateMapUI(EngineUI::CreateMapUINode& /*create_map_ui_node*/)
{
    // maps are not available yet: the engine reports that the map could not be created
}


void WebApplicationInterface::CreateUserbar(std::unique_ptr<Userbar>& userbar)
{
    userbar = std::make_unique<WebUserbar>();
}


SharableString WebApplicationInterface::EditNote(const SharableString& note, const std::string& title, const bool case_note)
{
    if( !Host::CanWait() )
    {
        ReportCannotWait("The note editor");
        return note;
    }

    const std::optional<std::string> new_note = GetText(Host::Request("editNote", Host::Payload().Add("note", note.IsSet() ? *note : std::string())
                                                                                                 .Add("title", title)
                                                                                                 .Add("caseNote", case_note)
                                                                                                 .Text()));

    // no answer means that the user canceled
    return new_note.has_value() ? SharableString(*new_note) :
                                  note;
}


bool WebApplicationInterface::ExecSystemApp(EngineUI::ExecSystemAppNode& /*exec_system_app_node*/)
{
    // other applications cannot be started from a browser
    return false;
}


std::string WebApplicationInterface::GetHtmlDialogsDirectory()
{
    if( m_coreEntryEngineInterface == nullptr || m_coreEntryEngineInterface->GetPifFile() == nullptr )
        return std::string();

    return UTF8_TODO::GetUtf8(m_coreEntryEngineInterface->GetPifFile()->GetHtmlDialogsDirectory());
}


void WebApplicationInterface::Prompt(EngineUI::PromptNode& prompt_node)
{
    if( !Host::CanWait() )
    {
        ReportCannotWait("A prompt");
        return;
    }

    const std::optional<std::string> text = GetText(Host::Request("prompt", Host::Payload()
        .Add("title", prompt_node.title.IsSet() ? *prompt_node.title : std::string())
        .Add("initialValue", prompt_node.initial_value.IsSet() ? *prompt_node.initial_value : std::string())
        .Add("numeric", prompt_node.numeric)
        .Add("password", prompt_node.password)
        .Add("upperCase", prompt_node.upper_case)
        .Add("multiline", prompt_node.multiline)
        .Text()));

    if( text.has_value() )
        prompt_node.return_value = *text;
}


bool WebApplicationInterface::RunPffExecutor(EngineUI::RunPffExecutorNode& run_pff_executor_node)
{
    try
    {
        return run_pff_executor_node.pff_executor->Execute(run_pff_executor_node.pff);
    }

    catch(...)
    {
        run_pff_executor_node.thrown_exception = std::current_exception();
        return false;
    }
}


bool WebApplicationInterface::ViewInWebView(const Viewer& viewer, const std::string& url)
{
    const Viewer::Data& data = viewer.GetData();
    const ViewerOptions& options = viewer.GetOptions();

    Host::Payload payload;
    payload.Add("url", url);

    if( data.content_type == Viewer::Data::Type::FilePath )
        payload.Add("path", data.content);

    if( options.title.IsSet() )
        payload.Add("title", *options.title);

    if( options.requested_size.has_value() )
        payload.Add("width", static_cast<int>(options.requested_size->cx)).Add("height", static_cast<int>(options.requested_size->cy));

    if( options.show_close_button.has_value() )
        payload.Add("showCloseButton", *options.show_close_button);

    if( options.display_options_node != nullptr )
        payload.Writer().Key("displayOptions").Write(*options.display_options_node);

    if( data.action_invoker_access_token_override != nullptr )
        payload.Add("accessToken", *data.action_invoker_access_token_override);

    // during a synchronous call the view is shown without waiting for it to be closed (and what the page may
    // ask for has to go with it: Viewer::View gives it only until this function returns)
    if( !Host::CanWait() )
    {
        if( options.action_invoker_ui_get_input_data.IsSet() )
            payload.Add("inputData", *options.action_invoker_ui_get_input_data);

        payload.Add("modal", false);
        return GetBoolean(Host::Notify("view", payload.Text()), false);
    }

    // if the Action Invoker terminates in an exception, it will be held using an ExceptionHolder
    const RAII::PushOnVectorAndPopOnDestruction<ExceptionHolder*> exception_holder_holder(m_exceptionHolders, data.exception_holder.get());

    payload.Add("modal", true);
    Host::Request("view", payload.Text());

    return true;
}


bool WebApplicationInterface::View(const Viewer& viewer)
{
    const Viewer::Data& data = viewer.GetData();

    // files are served from the engine's file system by the local file server
    return ViewInWebView(viewer, ( data.content_type == Viewer::Data::Type::FilePath ) ? PortableLocalhost::CreateFileUrl(data.content) :
                                                                                       data.content);
}



// --------------------------------------------------------------------------
// for the Action Invoker
// --------------------------------------------------------------------------

ExceptionHolder* WebApplicationInterface::GetTopmostExceptionHolder()
{
    return !m_exceptionHolders.empty() ? m_exceptionHolders.back() :
                                         nullptr;
}


KEEP_WRAPPED(RealGetScreen)
KEEP_WRAPPED(RealHandleErrorMessage)
