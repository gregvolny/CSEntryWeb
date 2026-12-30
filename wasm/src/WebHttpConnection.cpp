#include "StdAfx.h"
#include "WebHttpConnection.h"
#include "HostBridge.h"
#include "WebActionInvoker.h"
#include <zNetwork/SyncException.h>
#include <zNetwork/SyncListener.h>
#include <rxcpp/rx-lite.hpp>
#include <iterator>


// --------------------------------------------------------------------------
// JavaScript
//
// The requests are made in pre.js (CSWeb.http), which also has the time
// limits. The functions here pass things between the memory of the engine
// and that code; Host::WaitForNetworkRequest waits for a response. No
// apostrophes in the comments.
// --------------------------------------------------------------------------

EM_JS_DEPS(csweb_http, "$UTF8ToString,$stringToNewUTF8");


// starts a request and returns the identifier of its record
EM_JS(int, csweb_http_start, (const char* method, const char* url, const char* headers,
                              const unsigned char* body, int body_size, int follow_redirects, int owner), {
    const request = {
        method: UTF8ToString(method),
        url: UTF8ToString(url),
        headers: [],
        body: null,
        followRedirects: !!follow_redirects,
        owner: owner
    };

    for( const line of UTF8ToString(headers).split('\n') ) {
        const colon = line.indexOf(':');

        if( colon > 0 )
            request.headers.push([line.substring(0, colon).trim(), line.substring(colon + 1).trim()]);
    }

    // the data is copied now because the memory of the engine can move while the request is made
    if( body_size >= 0 && request.method !== 'GET' && request.method !== 'HEAD' )
        request.body = HEAPU8.slice(body, body + body_size);

    return CSWeb.http.start(request);
});

// ends a request that is in progress: the wait for it ends at once and its outcome is "cancelled"
EM_JS(void, csweb_http_cancel, (int id), {
    CSWeb.http.cancelRequest(id);
});

EM_JS(int, csweb_http_outcome, (int id), {
    const record = CSWeb.http.records[id];
    return record ? record.outcome : CSWeb.http.FAILED;
});

EM_JS(int, csweb_http_status, (int id), {
    const record = CSWeb.http.records[id];
    return record ? record.status : 0;
});

EM_JS(char*, csweb_http_error, (int id), {
    const record = CSWeb.http.records[id];
    return ( record && record.error !== null ) ? stringToNewUTF8(record.error) : 0;
});

EM_JS(char*, csweb_http_headers, (int id), {
    const record = CSWeb.http.records[id];
    return stringToNewUTF8(record ? record.headers : "");
});

EM_JS(int, csweb_http_body_size, (int id), {
    const record = CSWeb.http.records[id];
    return record ? record.received : 0;
});

// copies the next bytes of the body, at most size of them, and returns how many were copied
EM_JS(int, csweb_http_body_read, (int id, unsigned char* buffer, int size), {
    // (HEAPU8 is looked up at every call, and only used during it: the memory of the engine can move)
    return CSWeb.http.read(id, HEAPU8, buffer, size);
});

EM_JS(void, csweb_http_free, (int id), {
    CSWeb.http.free(id);
});



// --------------------------------------------------------------------------
// WebHttpConnection
// --------------------------------------------------------------------------

namespace
{
    constexpr int NetworkErrorMessageNumber = 100101;

    // how a request ended (CSWeb.http in pre.js has the same numbers)
    namespace RequestOutcome
    {
        constexpr int Received  = 1;
        constexpr int Failed    = 2;
        constexpr int TimedOut  = 3;
        constexpr int Cancelled = 4;
    }

    // While it waits for a response, the engine wakes up this often to ask its listener whether the
    // operator has cancelled.
    constexpr int ListenerIntervalMilliseconds = 200;


    // the result of a request, released when the response (and its body) is no longer used
    class HttpResult
    {
    public:
        HttpResult(const int id)
            :   m_id(id)
        {
        }

        ~HttpResult()
        {
            csweb_http_free(m_id);
        }

        HttpResult(const HttpResult&) = delete;
        HttpResult& operator=(const HttpResult&) = delete;

        int GetId() const { return m_id; }

    private:
        const int m_id;
    };


    std::string TakeText(char* text)
    {
        if( text == nullptr )
            return std::string();

        std::string result = text;
        free(text);
        return result;
    }
}


HttpResponse WebHttpConnection::Request(const HttpRequest& request)
{
    return m_cswebAccess.Request(request, [&](const HttpRequest& request_to_make) { return MakeRequest(request_to_make); });
}


HttpResponse WebHttpConnection::MakeRequest(const HttpRequest& request)
{
    if( !Host::CanWait() )
        throw SyncError(NetworkErrorMessageNumber, "A network request cannot be made during a synchronous call into the engine.");

    // The page whose action asks has gone, so nobody waits for the answer. An action can make one request
    // after the other (when one server does not answer, logic tries the next), and the engine would be busy
    // with each of them until its time limit.
    if( WebActionInvoker::HasCurrentWebViewGone() )
        throw SyncCancelException();

    const std::shared_ptr<SyncListener> sync_listener = m_syncListener;

    if( sync_listener != nullptr )
    {
        // (a listener only knows that it was cancelled once it has been asked to show progress)
        sync_listener->Progress();

        if( sync_listener->IsCanceled() )
            throw SyncCancelException();
    }

    // the headers, one on each line
    std::string headers;

    for( const std::string& header : request.headers.GetHeaders() )
    {
        if( SO::ContainsNewlineCharacter(header) )
            continue;

        headers.append(header);
        headers.push_back('\n');
    }

    // the data to send
    std::string body;
    int body_size = -1;

    if( request.upload_data != nullptr )
    {
        const std::istream::pos_type start_position = request.upload_data->tellg();

        if( request.upload_data_size_bytes >= 0 )
        {
            body.resize(static_cast<size_t>(request.upload_data_size_bytes));
            request.upload_data->read(body.data(), static_cast<std::streamsize>(body.size()));
            body.resize(static_cast<size_t>(request.upload_data->gcount()));
        }

        else
        {
            body.assign(std::istreambuf_iterator<char>(*request.upload_data), std::istreambuf_iterator<char>());
        }

        body_size = static_cast<int>(body.size());

        // The stream is left where it was: a caller that gets the status 401 renews its access token and
        // makes the same request again, with the same stream.
        if( start_position != std::istream::pos_type(-1) )
        {
            request.upload_data->clear();
            request.upload_data->seekg(start_position);
        }
    }

    const int result_id = csweb_http_start(HttpRequestMethodToString(request.method), request.url.c_str(), headers.c_str(),
                                           reinterpret_cast<const unsigned char*>(body.data()), body_size,
                                           request.follow_redirects ? 1 : 0, WebActionInvoker::GetCurrentWebViewId());

    auto result = std::make_shared<HttpResult>(result_id);

    // JavaScript has its own copy of the data now, so the one here is not kept while the request is made
    std::string().swap(body);

    // Wait until the whole response is here, or until the request has ended in another way (a time
    // limit, the page). Without a listener that is one wait. With a listener the engine wakes up now and
    // then, as the progress callback of curl does on Windows: the listener gets the chance to see that
    // the operator has cancelled, and the request is then ended.
    const int wait_milliseconds = ( sync_listener != nullptr ) ? ListenerIntervalMilliseconds : 0;

    while( !Host::WaitForNetworkRequest(result_id, wait_milliseconds) )
    {
        ASSERT(sync_listener != nullptr);

        sync_listener->Progress();

        if( sync_listener->IsCanceled() )
            csweb_http_cancel(result_id);
    }

    const int outcome = csweb_http_outcome(result_id);

    if( outcome != RequestOutcome::Received )
    {
        const std::string error = TakeText(csweb_http_error(result_id));

        // the operator gave up, or the page that asked has gone
        if( outcome == RequestOutcome::Cancelled )
            throw SyncCancelException();

        // What the network did (no connection, a connection that broke, a server that stays silent) can
        // go well the next time. The places of the engine that try a request again do so for this
        // exception, which is also what Windows and Android throw for such errors.
        if( outcome == RequestOutcome::Failed || outcome == RequestOutcome::TimedOut )
            throw SyncRetryableNetworkError(NetworkErrorMessageNumber, error);

        throw SyncError(NetworkErrorMessageNumber, error);
    }

    HttpResponse response(csweb_http_status(result_id));

    for( const std::string& header : SO::SplitString(TakeText(csweb_http_headers(result_id)), '\n') )
    {
        // the content was decoded by fetch, so the headers about its encoding no longer apply
        if( !header.empty() && !SO::StartsWithNoCase(header, "content-encoding") )
            response.headers.Add(header);
    }

    const int body_length = csweb_http_body_size(result_id);

    if( sync_listener != nullptr && sync_listener->GetProgressTotal() <= 0 && body_length > 0 )
        sync_listener->SetProgressTotal(body_length);

    // The body is held in JavaScript, in the pieces in which it arrived. A piece is let go of there as
    // soon as it has been copied here, so the body can be read once (as on the other platforms).
    response.body.observable = rxcpp::observable<>::create<std::string>(
        [result, sync_listener, body_length](rxcpp::subscriber<std::string> subscriber)
        {
            try
            {
                constexpr int ChunkSize = 64 * 1024;
                int offset = 0;

                while( offset < body_length )
                {
                    const int size = std::min(ChunkSize, body_length - offset);

                    std::string chunk(static_cast<size_t>(size), '\0');
                    const int copied = csweb_http_body_read(result->GetId(), reinterpret_cast<unsigned char*>(chunk.data()), size);

                    if( copied <= 0 )
                        break;

                    chunk.resize(static_cast<size_t>(copied));
                    offset += copied;

                    subscriber.on_next(std::move(chunk));

                    if( sync_listener != nullptr )
                    {
                        sync_listener->Progress(offset);

                        if( sync_listener->IsCanceled() )
                            throw SyncCancelException();
                    }
                }

                subscriber.on_completed();
            }

            catch(...)
            {
                subscriber.on_error(std::current_exception());
            }
        });

    return response;
}
