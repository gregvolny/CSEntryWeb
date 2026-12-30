#pragma once

// CSEntryWeb overlay: replaces cspro/zHtml/UseHtmlDialogs.h.
//
// An application says whether its messages, questions and lists are HTML dialogs or plain ones. HTML
// dialogs are pages of the engine's file server, and a browser only gives a page that file server (a
// service worker) at https addresses and on the same computer. So UseHtmlDialogs() also asks here
// whether the page can show them: when it cannot, the engine asks everything with its plain dialogs,
// as it does for an application that wants no HTML dialogs.

#include <zHtml/zHtml.h>


namespace UHD
{
    ZHTML_API extern bool flag;            // what the application says
    extern bool host_shows_html_dialogs;   // what the page says (configure in src/Bindings.cpp)
}

inline bool UseHtmlDialogs()            { return ( UHD::flag && UHD::host_shows_html_dialogs ); }
inline void SetUseHtmlDialogs(bool use) { UHD::flag = use; }


// (the rest is as it is in the engine's header)
namespace OldCSProJavaScriptInterface
{
    ZHTML_API const std::string& GetAccessToken();
}
