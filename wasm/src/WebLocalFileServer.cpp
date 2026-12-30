#include "StdAfx.h"
#include "WebLocalFileServer.h"
#include "WrappedFunctions.h"
#include <WASM/WasmController.h> // the CSEntryWeb overlay (wasm/overlay), not the engine's header
#include <zHtml/LocalhostUrl.h>
#include <zHtml/PortableLocalFileServer.h>
#include <zHtml/VirtualFileMapping.h>


namespace
{
    std::string& BaseUrl()
    {
        static std::string base_url = "http://localhost/";
        return base_url;
    }

    bool LocalFileServerCreated = false;

    std::string_view RemoveQueryAndFragment(std::string_view url_sv)
    {
        const size_t query_or_fragment_pos = url_sv.find_first_of("?#");

        return ( query_or_fragment_pos == std::string_view::npos ) ? url_sv :
                                                                     url_sv.substr(0, query_or_fragment_pos);
    }

    // the part of a URL of the file server that follows wlfs/: <mapping>/<path>
    std::string_view RemoveFileServerPrefix(std::string_view url_sv)
    {
        const std::string_view base_url_sv = SO::TrimRight(std::string_view(BaseUrl()), '/');

        if( !base_url_sv.empty() && url_sv.starts_with(base_url_sv) )
            url_sv.remove_prefix(base_url_sv.length());

        while( !url_sv.empty() && url_sv.front() == '/' )
            url_sv.remove_prefix(1);

        // a mapping is a number, so a path that starts with wlfs/ can only be the prefix
        if( url_sv.starts_with(LocalhostUrl::WasmBaseUrlSuffix_sv) )
            url_sv.remove_prefix(LocalhostUrl::WasmBaseUrlSuffix_sv.length());

        return url_sv;
    }
}



// --------------------------------------------------------------------------
// WasmController (declared in overlay/WASM/WasmController.h)
// --------------------------------------------------------------------------

WasmController::WasmController()
{
    std::string base_url = BaseUrl();

    if( base_url.empty() || base_url.back() != '/' )
        base_url.push_back('/');

    base_url.append(LocalhostUrl::WasmBaseUrlSuffix_sv);

    m_localFileServer = std::make_unique<PortableLocalFileServer>(std::move(base_url));

    LocalFileServerCreated = true;
}


WasmController::~WasmController()
{
}


WasmController& WasmController::GetInstance()
{
    // never destroyed: virtual file mappings refer to the local file server until the module is unloaded
    static WasmController* const instance = new WasmController;
    return *instance;
}



// --------------------------------------------------------------------------
// PortableLocalFileServer::CreateVirtualHtmlFile
//
// The engine makes a URL for every page that it writes itself, a question text
// for example, and gives the file server a function that returns the page. The
// URL ends when the page is replaced, but the file server never lets go of the
// function, and with it of the page: everything that was ever shown would stay
// in memory until the browser's page is closed. So the functions are kept here
// and are emptied when their URL has ended.
//
// The linker puts the second function in the place of the first (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works and when a
// function must not be replaced in this way).
// --------------------------------------------------------------------------

VirtualFileMapping RealCreateVirtualHtmlFile(PortableLocalFileServer* file_server, const std::string& directory, std::function<SharableString()> callback)
    __asm__("__real__ZN23PortableLocalFileServer21CreateVirtualHtmlFileERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEENS0_8functionIF14SharableStringvEEE");

VirtualFileMapping WrapCreateVirtualHtmlFile(PortableLocalFileServer* file_server, const std::string& directory, std::function<SharableString()> callback)
    __asm__("__wrap__ZN23PortableLocalFileServer21CreateVirtualHtmlFileERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEENS0_8functionIF14SharableStringvEEE");


// Only a friend of VirtualFileMapping can see whether a URL has ended. The class of the engine that has
// this name is only part of the programs for Windows.
class LocalFileServer
{
public:
    static const std::shared_ptr<bool>& GetMappingActive(const VirtualFileMapping& mapping) { return mapping.m_mappingActive; }
};


VirtualFileMapping WrapCreateVirtualHtmlFile(PortableLocalFileServer* const file_server, const std::string& directory, std::function<SharableString()> callback)
{
    struct Page
    {
        std::shared_ptr<std::function<SharableString()>> callback;
        std::shared_ptr<bool> active;
    };

    static std::vector<Page> pages;

    std::erase_if(pages,
        [](const Page& page)
        {
            if( *page.active )
                return false;

            *page.callback = nullptr;
            return true;
        });

    auto shared_callback = std::make_shared<std::function<SharableString()>>(std::move(callback));

    VirtualFileMapping mapping = RealCreateVirtualHtmlFile(file_server, directory,
        [shared_callback]() { return ( *shared_callback ) ? ( *shared_callback )() : SharableString(); });

    pages.emplace_back(Page { std::move(shared_callback), LocalFileServer::GetMappingActive(mapping) });

    return mapping;
}



// --------------------------------------------------------------------------
// VirtualFileMappingResponse (the response object is a WebLocalFileServer::Content)
// --------------------------------------------------------------------------

void VirtualFileMappingResponse::SetContent(const void* const content_data, const size_t content_size, const std::string& content_type)
{
    ASSERT(content_data != nullptr || content_size == 0);
    const std::byte* const bytes = static_cast<const std::byte*>(content_data);

    SetContent(std::make_shared<const std::vector<std::byte>>(bytes, bytes + content_size), content_type);
}


void VirtualFileMappingResponse::SetContent(std::shared_ptr<const std::vector<std::byte>> content, const std::string& content_type)
{
    WebLocalFileServer::Content& response_content = *static_cast<WebLocalFileServer::Content*>(m_responseObject);

    response_content.content = std::move(content);
    response_content.content_type = content_type;
}



// --------------------------------------------------------------------------
// WebLocalFileServer
// --------------------------------------------------------------------------

void WebLocalFileServer::SetBaseUrl(std::string base_url)
{
    if( base_url.empty() || base_url == BaseUrl() )
        return;

    // URLs that were already given out cannot be changed
    if( LocalFileServerCreated )
        throw CSProException("The base URL must be set before the engine is used.");

    BaseUrl() = std::move(base_url);
}


const std::string& WebLocalFileServer::GetBaseUrl()
{
    return BaseUrl();
}


std::optional<WebLocalFileServer::Content> WebLocalFileServer::GetContent(const std::string_view url_sv)
{
    // the path arrives as it is in the URL: percent-encoded
    const std::string path = Encoders::FromPercentEncoding(RemoveFileServerPrefix(RemoveQueryAndFragment(url_sv)));

    Content content;
    VirtualFileMappingResponse response(&content);

    if( !WasmController::GetInstance().GetLocalFileServer().GetVirtualFile(path, response) || content.content == nullptr )
        return std::nullopt;

    return content;
}


std::optional<std::string> WebLocalFileServer::GetFilePathFromUrl(const std::string_view url_sv)
{
    // <anything>/wlfs/<mapping>/<path of the file, without the leading slash>
    const std::string suffix = SO::Concatenate("/", LocalhostUrl::WasmBaseUrlSuffix_sv);
    const size_t suffix_pos = url_sv.find(suffix);

    if( suffix_pos == std::string_view::npos )
        return std::nullopt;

    const std::string_view mapping_and_path_sv = RemoveQueryAndFragment(url_sv.substr(suffix_pos + suffix.length()));
    const size_t slash_pos = mapping_and_path_sv.find('/');

    if( slash_pos == std::string_view::npos || ( slash_pos + 1 ) >= mapping_and_path_sv.length() )
        return std::nullopt;

    return "/" + Encoders::FromPercentEncoding(mapping_and_path_sv.substr(slash_pos + 1));
}


KEEP_WRAPPED(RealCreateVirtualHtmlFile)
