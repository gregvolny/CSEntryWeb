#include "StdAfx.h"
#include "CSWebAccess.h"
#include <zNetwork/SyncException.h>
#include <iterator>


// --------------------------------------------------------------------------
// When a CSWeb server does not take the access token any more
//
// The token that comes when the operator signs in is good for some time. When
// the server refuses it (401), the engine asks for a new one, with the refresh
// token that came with it, and makes its request again
// (cspro/zNetwork/CSWebConnection.cpp). Three things go wrong there:
//
//   - The request that it makes again is the same object, with the old token in
//     it. The operator had to sign in although there was a new token.
//
//   - It does that for the request for a new token as well: when the server
//     refuses the refresh token with 401, the engine asks for another token
//     with it, a hundred times and more in a second, until nothing goes any
//     more and the application ends. (With 400, as the standard for OAuth has
//     it, it asks the operator to sign in.)
//
//   - At first it asks the server what it is. If it has a token from an earlier
//     synchronization, it takes any error there for a refused token. So the
//     operator had to sign in when there was no network, or when the server was
//     out of order, and learned what is wrong only after that.
//
// CSEntry on Windows uses the same code.
//
// So a request that comes again with a refused token gets the new one, a refused
// refresh token always has the number that the standard has for it, and an error
// that is not about the token goes to the engine under another number: with that
// it ends the synchronization and tells the operator why.
// --------------------------------------------------------------------------

namespace
{
    constexpr std::string_view AuthorizationHeader = "Authorization";
    constexpr std::string_view BearerPrefix = "Bearer ";

    // "Synchronization error: %s"
    constexpr int SyncErrorMessageNumber = 100114;


    // (the engine names itself in this way to CSWeb only)
    bool IsForCSWeb(const HttpRequest& request)
    {
        return request.headers.GetValue("User-Agent").starts_with("CSPro sync client/");
    }


    HttpRequest WithAuthorization(const HttpRequest& request, const std::string& authorization)
    {
        HttpRequest changed_request = request;
        changed_request.headers = HeaderList();

        for( const std::string& header : request.headers.GetHeaders() )
        {
            if( !SO::StartsWithNoCase(header, SO::Concatenate(AuthorizationHeader, ":")) )
                changed_request.headers.Add(header);
        }

        changed_request.headers.Add(AuthorizationHeader, authorization);

        return changed_request;
    }


    // whether the request for a token has a refresh token in it, and not a password; the data is still there afterwards
    bool HasRefreshToken(const HttpRequest& request)
    {
        if( request.upload_data == nullptr )
            return false;

        const std::istream::pos_type start_position = request.upload_data->tellg();
        const std::string data(std::istreambuf_iterator<char>(*request.upload_data), { });

        request.upload_data->clear();
        request.upload_data->seekg(start_position);

        try
        {
            return ( Json::Parse(data).GetOptional<std::string>("grant_type") == "refresh_token" );
        }

        catch( const JsonParseException& )
        {
            return false;
        }
    }


    // what the server says about an error, in the words of the engine (CSWebConnection::HandleServerErrorResponse)
    std::string GetErrorText(const HttpResponse& response)
    {
        try
        {
            const std::optional<std::string> message = Json::Parse(response.body.ToString()).GetOptional<std::string>("message");

            if( message.has_value() )
                return FormatText("%s. (%d)", message->c_str(), response.http_status);
        }

        catch( const JsonParseException& )
        {
            // probably a page for a person
        }

        return FormatText("Error %d", response.http_status);
    }


    // the request that tells what the server is; the engine knows itself what a refused token (401) and an address without a
    // CSWeb (404) mean
    HttpResponse RequestServerInfo(const HttpRequest& request, const CSWebAccess::MakeRequest& make_request)
    {
        try
        {
            HttpResponse response = make_request(request);

            if( response.http_status != HttpResponse::Status_200_OK && response.http_status != HttpResponse::Status_401_Unauthorized &&
                response.http_status != HttpResponse::Status_404_NotFound )
            {
                throw SyncError(SyncErrorMessageNumber, response.http_status, GetErrorText(response));
            }

            return response;
        }

        catch( const SyncRetryableNetworkError& exception )
        {
            throw SyncError(SyncErrorMessageNumber, exception.what());
        }
    }
}


HttpResponse CSWebAccess::Request(const HttpRequest& request, const MakeRequest& make_request)
{
    if( !IsForCSWeb(request) )
        return make_request(request);

    if( request.method == HttpRequestMethod::HTTP_POST && request.url.ends_with("/token") )
        return RequestToken(request, make_request);

    const std::string authorization = request.headers.GetValue(AuthorizationHeader);
    const bool has_new_authorization = ( !m_newAuthorization.empty() && authorization == m_refusedAuthorization );
    const HttpRequest& request_to_make = has_new_authorization ? WithAuthorization(request, m_newAuthorization) : request;

    HttpResponse response = ( request.method == HttpRequestMethod::HTTP_GET && request.url.ends_with("/server") ) ? RequestServerInfo(request_to_make, make_request) :
                                                                                                                    make_request(request_to_make);

    if( response.http_status == HttpResponse::Status_401_Unauthorized )
    {
        m_refusedAuthorization = authorization;
        m_newAuthorization.clear();
    }

    return response;
}


HttpResponse CSWebAccess::RequestToken(const HttpRequest& request, const MakeRequest& make_request)
{
    const bool has_refresh_token = HasRefreshToken(request);
    HttpResponse response = make_request(request);

    if( !has_refresh_token )
        return response;

    if( response.http_status == HttpResponse::Status_401_Unauthorized )
    {
        response.http_status = HttpResponse::Status_400_BadRequest;
    }

    else if( response.http_status == HttpResponse::Status_200_OK )
    {
        // (a body can be read only once)
        const std::string body = response.body.ToString();
        response.body.observable = rxcpp::observable<>::just(body);

        try
        {
            const std::optional<std::string> access_token = Json::Parse(body).GetOptional<std::string>("access_token");

            if( access_token.has_value() )
                m_newAuthorization = SO::Concatenate(BearerPrefix, *access_token);
        }

        catch( const JsonParseException& )
        {
            // the engine finds that out as well
        }
    }

    return response;
}
