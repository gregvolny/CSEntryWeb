#include "StdAfx.h"
#include "WebActionInvoker.h"
#include "CommonStoreTables.h"
#include "HostBridge.h"
#include "WebApplicationInterface.h"
#include "WebLocalFileServer.h"
#include "WrappedFunctions.h"
#include <zToolsO/CancelFlag.h>
#include <zToolsO/ExceptionHolder.h>
#include <zToolsO/RaiiHelpers.h>
#include <zToolsO/UniqueId.h>
#include <zAction/Listener.h>
#include <zAction/PortableRunner.h>
#include <engine/InterpreterAccessor.h>
#include <engine/IntDrive.h>


// --------------------------------------------------------------------------
// WebActionInvokerListener
//
// registered while a message of a web view is processed, so that actions
// that concern the web view itself (close, display options) reach the host
// --------------------------------------------------------------------------

namespace
{
    class WebActionInvokerListener : public ActionInvoker::Listener
    {
    public:
        WebActionInvokerListener(const int web_view_id, SharableString input_data)
            :   m_webViewId(web_view_id),
                m_inputData(std::move(input_data))
        {
        }

        SharableString OnGetInputData(ActionInvoker::Caller& caller, bool match_caller) override;

        SharableString OnGetDisplayOptions(ActionInvoker::Caller& caller) override;
        std::optional<bool> OnSetDisplayOptions(const JsonNode& json_node, ActionInvoker::Caller& caller) override;

        std::optional<bool> OnClose(CloseResult& close_result, ActionInvoker::Caller& caller) override;

        bool OnEngineProgramControlExecuted() override;

    private:
        const int m_webViewId;
        const SharableString m_inputData;
    };


    std::optional<bool> GetOptionalBoolean(const std::optional<JsonNode>& reply)
    {
        if( reply.has_value() && reply->IsBoolean() )
            return reply->Get<bool>();

        return std::nullopt;
    }
}


SharableString WebActionInvokerListener::OnGetInputData(ActionInvoker::Caller& caller, const bool match_caller)
{
    // what waits for a page to be closed answers this itself; here it is for a page that nobody waits for,
    // and for no other one that is shown at the same time
    return ( match_caller && caller.GetCallerId() == m_webViewId ) ? m_inputData :
                                                                     SharableString();
}


SharableString WebActionInvokerListener::OnGetDisplayOptions(ActionInvoker::Caller& caller)
{
    const std::optional<JsonNode> reply = Host::Notify("webViewGetDisplayOptions", Host::Payload().Add("webViewId", caller.GetCallerId()).Text());

    if( !reply.has_value() || reply->IsNull() )
        return SharableString();

    return SharableString(reply->GetNodeAsString());
}


std::optional<bool> WebActionInvokerListener::OnSetDisplayOptions(const JsonNode& json_node, ActionInvoker::Caller& caller)
{
    Host::Payload payload;
    payload.Add("webViewId", caller.GetCallerId());
    payload.Writer().Key("options").Write(json_node);

    return GetOptionalBoolean(Host::Notify("webViewSetDisplayOptions", payload.Text()));
}


std::optional<bool> WebActionInvokerListener::OnClose(CloseResult& close_result, ActionInvoker::Caller& caller)
{
    Host::Payload payload;
    payload.Add("webViewId", caller.GetCallerId());

    // the result is passed on as JSON text: it is what the function that showed the web view returns
    if( std::holds_alternative<const JsonNode>(close_result) )
        payload.Add("resultText", std::get<const JsonNode>(close_result).GetNodeAsString());

    const std::optional<bool> web_view_closed = GetOptionalBoolean(Host::Notify("webViewClose", payload.Text()));

    // if the web view was closed because of an exception, pass the exception to the topmost ExceptionHolder
    if( web_view_closed == true && std::holds_alternative<std::unique_ptr<const ActionInvoker::Exception>>(close_result) )
    {
        ASSERT(std::get<std::unique_ptr<const ActionInvoker::Exception>>(close_result) != nullptr);

        ExceptionHolder* const exception_holder = WebApplicationInterface::GetInstance().GetTopmostExceptionHolder();

        if( exception_holder != nullptr )
            exception_holder->AddActionInvokerException(std::move(std::get<std::unique_ptr<const ActionInvoker::Exception>>(close_result)));
    }

    return web_view_closed;
}


bool WebActionInvokerListener::OnEngineProgramControlExecuted()
{
    // logic run from the web view moved to another field (skip, advance, ...): the host has to
    // let the engine carry out the movement and then show the new page
    const std::optional<JsonNode> reply = Host::Notify("engineProgramControlExecuted", Host::Payload().Add("webViewId", m_webViewId).Text());

    return ( reply.has_value() && reply->IsBoolean() && reply->Get<bool>() );
}



// --------------------------------------------------------------------------
// ActionInvoker::WebListener (the platform-specific members)
// --------------------------------------------------------------------------

void ActionInvoker::WebListener::OnSetWebViewOptions(const std::vector<WebViewPermission>* const permissions)
{
    Host::Payload payload;
    payload.Add("webViewId", m_callerId);

    payload.Writer().BeginArray("permissions");

    if( permissions != nullptr )
    {
        for( const WebViewPermission permission : *permissions )
        {
            payload.Writer().Write(( permission == WebViewPermission::Camera )      ? "camera" :
                                   ( permission == WebViewPermission::Geolocation ) ? "geolocation" :
                                   ( permission == WebViewPermission::Microphone )  ? "microphone" :
                                                                                      "webStorage");
        }
    }

    payload.Writer().EndArray();

    Host::Notify("webViewSetOptions", payload.Text());
}


void ActionInvoker::WebListener::OnPostWebMessage(const std::string& message, const std::optional<std::string>& target_origin)
{
    Host::Payload payload;
    payload.Add("webViewId", m_callerId).Add("message", message);

    if( target_origin.has_value() )
        payload.Add("targetOrigin", *target_origin);

    Host::Notify("webViewPostMessage", payload.Text());
}


void ActionInvoker::WebListener::OnLogDebugMessage(const std::string& message)
{
    if( !Host::Notify("webViewLog", Host::Payload().Add("webViewId", m_callerId).Add("message", message).Text()).has_value() )
        Host::Log(message);
}



// --------------------------------------------------------------------------
// WebApplicationInterface (the web view controllers)
// --------------------------------------------------------------------------

int WebApplicationInterface::CreateWebViewController(SharableString access_token_override, SharableString input_data)
{
    const int web_view_id = UniqueId::CreateInt();
    auto web_controller = std::make_unique<ActionInvoker::WebController>(web_view_id, nullptr);

    if( access_token_override.IsSet() )
        web_controller->GetCaller().AddAccessTokenOverride(std::move(access_token_override));

    // the Action Invoker runtime is bound when the web view sends its first message (see ProcessMessage)
    m_webViewControllers.try_emplace(web_view_id, std::make_shared<WebViewController>(
        WebViewController
        {
            nullptr,
            std::move(web_controller),
            std::move(input_data)
        }));

    return web_view_id;
}


std::shared_ptr<WebViewController> WebApplicationInterface::GetWebViewController(const int caller_id, const bool release_controller)
{
    const auto& lookup = m_webViewControllers.find(caller_id);

    if( lookup == m_webViewControllers.cend() )
        return nullptr;

    std::shared_ptr<WebViewController> web_view_controller = lookup->second;

    if( release_controller )
        m_webViewControllers.erase(lookup);

    return web_view_controller;
}


void WebApplicationInterface::ReleaseWebViewControllers()
{
    std::map<int, std::shared_ptr<WebViewController>> web_view_controllers;
    web_view_controllers.swap(m_webViewControllers);

    // an action of a web view that is waiting for the host keeps its controller alive until it ends
    for( const auto& [web_view_id, web_view_controller] : web_view_controllers )
        web_view_controller->web_controller->CancelActionsInProgress();
}



// --------------------------------------------------------------------------
// WebActionInvoker
// --------------------------------------------------------------------------

namespace
{
    // A web view reports its own address (window.location.href), which the engine uses to work out
    // the directory that relative paths are based on. The engine only understands the address of a
    // file, so the address of a file served by the local file server is changed to a file URL.
    std::string UseFileUrlInMessage(std::string message)
    {
        try
        {
            const JsonNode message_node = Json::Parse(message);

            if( !message_node.IsObject() || !message_node.Contains(JK::url) || !message_node[JK::url].IsString() )
                return message;

            const std::optional<std::string> file_path = WebLocalFileServer::GetFilePathFromUrl(message_node.Get<std::string>(JK::url));

            if( !file_path.has_value() )
                return message;

            const std::unique_ptr<JsonStringWriter> json_writer = Json::CreateStringWriter(JsonFormattingOptions::Compact);

            json_writer->BeginObject();

            message_node.ForeachNode(
                [&](const std::string_view key_sv, const JsonNode& value_node)
                {
                    if( key_sv == JK::url )
                    {
                        json_writer->Write(key_sv, Encoders::ToFileUrl(*file_path));
                    }

                    else
                    {
                        json_writer->Key(key_sv).Write(value_node);
                    }
                });

            json_writer->EndObject();

            return json_writer->ReleaseString();
        }

        catch( const CSProException& )
        {
            return message;
        }
    }
}


namespace
{
    // The response to an asynchronous call comes as JavaScript for the web view to run:
    //     CSProActionInvoker.$Impl.processAsyncResponse(<request ID>,<the response as a JSON string>);
    // The host delivers the response itself, so it only needs the response.
    SharableString GetResponseFromAsyncScript(SharableString script)
    {
        constexpr std::string_view Prefix_sv = "CSProActionInvoker.$Impl.processAsyncResponse(";
        constexpr std::string_view Suffix_sv = ");";

        if( !script.IsSet() )
            return script;

        const std::string_view script_sv = *script;

        if( script_sv.length() <= ( Prefix_sv.length() + Suffix_sv.length() ) ||
            script_sv.substr(0, Prefix_sv.length()) != Prefix_sv ||
            script_sv.substr(script_sv.length() - Suffix_sv.length()) != Suffix_sv )
        {
            return script;
        }

        const size_t comma_pos = script_sv.find(',', Prefix_sv.length());

        if( comma_pos == std::string_view::npos )
            return script;

        try
        {
            const std::string_view response_json_string_sv = script_sv.substr(comma_pos + 1, script_sv.length() - Suffix_sv.length() - comma_pos - 1);
            return SharableString(Json::Parse(response_json_string_sv).Get<std::string>());
        }

        catch( const CSProException& )
        {
            return script;
        }
    }


    // The web view whose message is being processed. Calls into the engine that wait end in the
    // opposite order to the one in which they started (see pre.js), so when a call goes on after a
    // wait, the value is the one that it set. A command of the page is not carried out while an action
    // of a web view is in progress (RunCommand in Bindings.cpp), so the value is 0 whenever the engine
    // works for the page itself.
    int CurrentWebViewId = 0;
}


int WebActionInvoker::CreateWebView(SharableString access_token_override, SharableString input_data)
{
    return WebApplicationInterface::GetInstance().CreateWebViewController(std::move(access_token_override), std::move(input_data));
}


void WebActionInvoker::DestroyWebView(const int web_view_id)
{
    const std::shared_ptr<WebViewController> web_view_controller = WebApplicationInterface::GetInstance().GetWebViewController(web_view_id, true);

    // an action of the web view that is waiting for the host keeps the controller alive until it ends
    if( web_view_controller != nullptr )
        web_view_controller->web_controller->CancelActionsInProgress();
}


SharableString WebActionInvoker::ProcessMessage(const int web_view_id, std::string message, const bool async_call)
{
    const std::shared_ptr<WebViewController> web_view_controller = WebApplicationInterface::GetInstance().GetWebViewController(web_view_id, false);

    if( web_view_controller == nullptr )
        throw CSProException("The web view %d is not known to the engine.", web_view_id);

    // The web controller binds the Action Invoker runtime when it processes its first message, and the
    // listener has to be registered with that same runtime, so it is looked up at the same moment.
    if( web_view_controller->runtime == nullptr )
        web_view_controller->runtime = ObjectTransporter::GetActionInvokerRuntime();

    const int message_id = web_view_controller->web_controller->PushMessage(UseFileUrlInMessage(std::move(message)), false);

    auto listener = std::make_shared<WebActionInvokerListener>(web_view_id, web_view_controller->input_data);
    ActionInvoker::ListenerHolder listener_holder = web_view_controller->runtime->RegisterListener(listener);

    const RAII::SetValueAndRestoreOnDestruction current_web_view_id_modifier(CurrentWebViewId, web_view_id);

    // the action can use the settings while logic, which is waiting, is in the middle of doing so
    const CommonStoreTables common_store_tables;

    SharableString response = web_view_controller->web_controller->ProcessMessage(message_id, async_call);

    return async_call ? GetResponseFromAsyncScript(std::move(response)) :
                        response;
}


int WebActionInvoker::GetCurrentWebViewId()
{
    return CurrentWebViewId;
}


bool WebActionInvoker::HasCurrentWebViewGone()
{
    return ( CurrentWebViewId != 0 &&
             WebApplicationInterface::GetInstance().GetWebViewController(CurrentWebViewId, false) == nullptr );
}



// --------------------------------------------------------------------------
// the logic that a page runs (CS.Logic.eval and CS.Logic.invoke)
//
// When a page goes away, its actions are canceled (DestroyWebView). The engine
// passes that on to the interpreter as a stop. The interpreter keeps it: the
// logic ends where it is, and with the next movement the engine ends the case
// that is open, without saving it.
//
// So the interpreter is not told. The logic goes to its end, and does not take
// long: a page that has gone waits neither for the network (see
// WebHttpConnection::Request) nor for the message bus.
//
// (How the linker replaces a function: WebActionReplacements.cpp.)
// --------------------------------------------------------------------------

// LogicInterpreter::EvaluateLogic
InterpreterExecuteResult RealEvaluateLogic(LogicInterpreter* interpreter, SharableString logic, CancelFlag& cancel_flag)
    __asm__("__real__ZN16LogicInterpreter13EvaluateLogicE14SharableStringR10CancelFlag");

InterpreterExecuteResult WrapEvaluateLogic(LogicInterpreter* interpreter, SharableString logic, CancelFlag& cancel_flag)
    __asm__("__wrap__ZN16LogicInterpreter13EvaluateLogicE14SharableStringR10CancelFlag");

InterpreterExecuteResult WrapEvaluateLogic(LogicInterpreter* const interpreter, SharableString logic, CancelFlag& /*cancel_flag*/)
{
    CancelFlag never_canceled;

    return RealEvaluateLogic(interpreter, std::move(logic), never_canceled);
}


// CIntDriver::RunInvoke, with the arguments as JSON
InterpreterExecuteResult RealRunInvoke(CIntDriver* interpreter, std::string_view function_name_sv, const JsonNode& json_arguments, CancelFlag* cancel_flag)
    __asm__("__real__ZN10CIntDriver9RunInvokeI8JsonNodeEE24InterpreterExecuteResultNSt3__217basic_string_viewIcNS3_11char_traitsIcEEEERKT_P10CancelFlag");

InterpreterExecuteResult WrapRunInvoke(CIntDriver* interpreter, std::string_view function_name_sv, const JsonNode& json_arguments, CancelFlag* cancel_flag)
    __asm__("__wrap__ZN10CIntDriver9RunInvokeI8JsonNodeEE24InterpreterExecuteResultNSt3__217basic_string_viewIcNS3_11char_traitsIcEEEERKT_P10CancelFlag");

InterpreterExecuteResult WrapRunInvoke(CIntDriver* const interpreter, const std::string_view function_name_sv, const JsonNode& json_arguments, CancelFlag* /*cancel_flag*/)
{
    return RealRunInvoke(interpreter, function_name_sv, json_arguments, nullptr);
}



// --------------------------------------------------------------------------
// ActionInvoker::PortableRunner
// --------------------------------------------------------------------------

SharableString ActionInvoker::PortableRunner::Clipboard_GetText()
{
    const std::optional<JsonNode> reply = Host::CanWait() ? Host::Request("clipboardGetText", "{}") :
                                                            Host::Notify("clipboardGetText", "{}");

    if( !reply.has_value() || !reply->IsString() )
        throw CSProException("The clipboard cannot be read here.");

    return SharableString(reply->Get<std::string>());
}


void ActionInvoker::PortableRunner::Clipboard_PutText(const std::string_view text_sv)
{
    Host::Notify("clipboardPutText", Host::Payload().Add("text", text_sv).Text());
}


void ActionInvoker::PortableRunner::System_CreateShortcut(const std::string& /*shortcut_id*/, const std::string& /*target_file_path*/,
                                                          const std::optional<std::string>& /*icon_file_path*/,
                                                          const std::string& /*label*/, const std::optional<std::string>& /*long_label*/)
{
    throw CSProException("Shortcuts cannot be created from a browser.");
}


std::vector<std::tuple<std::string, std::string>> ActionInvoker::PortableRunner::System_ShowSelectDocumentDialog(const std::vector<std::string>& mime_types,
                                                                                                                  const bool multiple)
{
    // the host lets the user choose files, copies them to the engine's file system, and answers
    // with [ { path, name } ]
    std::vector<std::tuple<std::string, std::string>> paths_and_names;

    if( !Host::CanWait() )
        throw CSProException("Documents can only be selected from an asynchronous call.");

    const std::optional<JsonNode> reply = Host::Request("selectDocument", Host::Payload().Add("mimeTypes", mime_types)
                                                                                         .Add("multiple", multiple)
                                                                                         .Text());

    if( reply.has_value() && reply->IsArray() )
    {
        for( const JsonNode& document_node : reply->GetArray() )
        {
            if( document_node.IsObject() && document_node.Contains("path") )
            {
                paths_and_names.emplace_back(document_node.Get<std::string>("path"),
                                             document_node.GetOrDefault<std::string>("name", std::string()));
            }
        }
    }

    return paths_and_names;
}


std::wstring ActionInvoker::PortableRunner::Geolocation_Read(const int timeout_ms, const int desired_accuracy)
{
    // GpsRead takes its wait in milliseconds, as the action gives it (the engine's gps function multiplies its
    // seconds by 1000 before it calls GpsRead: engine/GpsFuncs.cpp)
    return std::wstring(WebApplicationInterface::GetInstance().GpsRead(std::max(1, timeout_ms), desired_accuracy, std::nullopt));
}


std::wstring ActionInvoker::PortableRunner::Geolocation_ReadLast()
{
    return std::wstring(WebApplicationInterface::GetInstance().GpsReadLast());
}


void ActionInvoker::PortableRunner::SetGeolocationReader(GeolocationReader /*reader*/)
{
    // Windows desktop only
}


namespace
{
    [[noreturn]] void ThrowSerialNotSupported()
    {
        throw CSProException("Serial ports are not available in the browser.");
    }
}


std::string ActionInvoker::PortableRunner::Serial_ListPorts()
{
    ThrowSerialNotSupported();
}


int64_t ActionInvoker::PortableRunner::Serial_Open(const std::string& /*open_arguments_json*/)
{
    ThrowSerialNotSupported();
}


size_t ActionInvoker::PortableRunner::Serial_Write(const int64_t /*handle*/, const void* /*data*/, const size_t /*size*/)
{
    ThrowSerialNotSupported();
}


std::vector<std::byte> ActionInvoker::PortableRunner::Serial_Read(const int64_t /*handle*/, const size_t /*max_bytes*/, const int /*timeout_ms*/)
{
    ThrowSerialNotSupported();
}


void ActionInvoker::PortableRunner::Serial_Close(const int64_t /*handle*/)
{
    // called from a destructor, and a handle cannot exist because Serial_Open never returns one
}


SharableString ActionInvoker::PortableRunner::WifiP2p_Call(const std::string& /*method*/, const std::string& /*arguments_json*/)
{
    return SharableString(std::string("{\"ok\":true,\"supported\":false}"));
}


void ActionInvoker::PortableRunner::Network_MulticastLock(bool /*acquire*/)
{
}


KEEP_WRAPPED(RealEvaluateLogic)
KEEP_WRAPPED(RealRunInvoke)
