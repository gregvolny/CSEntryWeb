#pragma once


// --------------------------------------------------------------------------
// WebLocalFileServer
//
// The engine gives pages (question text, dialogs, reports) URLs of the form
//
//     <base URL>wlfs/<mapping>/<path>
//
// Nothing listens at such a URL. In the browser, the page's service worker
// receives a request for one (web/sw.js) and the page answers it by asking the
// engine for the content (web/engine/file-server.js).
// --------------------------------------------------------------------------

namespace WebLocalFileServer
{
    // The URL that the content is served under, for example "http://localhost:3003/". It has to be
    // set before the engine creates the first URL.
    void SetBaseUrl(std::string base_url);
    const std::string& GetBaseUrl();

    struct Content
    {
        std::shared_ptr<const std::vector<std::byte>> content;
        std::string content_type;
    };

    // Returns the content for a URL of the file server, or std::nullopt when there is no such content.
    // The URL can be given whole, as its path ("/wlfs/<mapping>/<path>"), or as the part that follows
    // "wlfs/". It is percent-encoded, as it is in a request.
    std::optional<Content> GetContent(std::string_view url_sv);

    // If the URL is one that serves a file of the engine's file system, returns the path of the file.
    std::optional<std::string> GetFilePathFromUrl(std::string_view url_sv);
}
