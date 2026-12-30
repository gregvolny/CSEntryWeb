#pragma once

#include <zAction/WebController.h>


// --------------------------------------------------------------------------
// The Action Invoker for web views
//
// A web view is an iframe that shows a page of the engine (a dialog, question
// text, a report). Its JavaScript calls CSPro through CSProActionInvoker
// (action-invoker.js), and the calls arrive here. As on Android, every web
// view has its own ActionInvoker::WebController.
// --------------------------------------------------------------------------

struct WebViewController
{
    std::shared_ptr<ActionInvoker::Runtime> runtime;
    std::unique_ptr<ActionInvoker::WebController> web_controller;
    SharableString input_data; // for CS.UI.getInputData, when nobody waits for the page to be closed (JSON text)
};


namespace WebActionInvoker
{
    // Registers a web view and returns its identifier.
    int CreateWebView(SharableString access_token_override, SharableString input_data);

    // Cancels what the web view is doing and forgets it.
    void DestroyWebView(int web_view_id);

    // Processes a message from CSProActionInvoker and returns the response (JSON text), which the host
    // gives to the web view: as the result of a synchronous call, or for an asynchronous call with
    // CSProActionInvoker.$Impl.processAsyncResponse(request ID, response). Returns nothing when the
    // web view was destroyed in the meantime.
    SharableString ProcessMessage(int web_view_id, std::string message, bool async_call);

    // The web view whose message is being processed, or 0 when the engine was not called by a web view.
    // A network request that is made meanwhile belongs to that web view: when the web view goes away,
    // the host ends its requests (Module.csproCancelRequests in pre.js).
    int GetCurrentWebViewId();

    // Whether the web view whose message is being processed has been destroyed meanwhile.
    bool HasCurrentWebViewGone();
}
