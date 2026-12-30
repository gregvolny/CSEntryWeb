#pragma once

#include <zNetwork/HttpConnection.h>
#include <functional>


// --------------------------------------------------------------------------
// CSWebAccess
//
// Makes the requests of the engine to a CSWeb server, and helps it when the
// server does not take its access token any more or is out of order
// (CSWebAccess.cpp). Each connection has an object of this class.
// --------------------------------------------------------------------------

class CSWebAccess
{
public:
    // the function that makes a request and returns the response
    using MakeRequest = std::function<HttpResponse(const HttpRequest& request)>;

    // (requests to other servers are only passed on)
    HttpResponse Request(const HttpRequest& request, const MakeRequest& make_request);

private:
    HttpResponse RequestToken(const HttpRequest& request, const MakeRequest& make_request);

private:
    // values of the header "Authorization": the one that the server has refused, and the one that came for it (or empty)
    std::string m_refusedAuthorization;
    std::string m_newAuthorization;
};
