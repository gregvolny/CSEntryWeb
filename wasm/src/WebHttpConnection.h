#pragma once

#include "CSWebAccess.h"


// --------------------------------------------------------------------------
// WebHttpConnection
//
// The engine's network requests (synchronization, CS.Network, ...) made with
// the fetch function of the browser or of Node. In a browser the usual rules
// apply: the server must allow the page's origin (CORS), unless the host
// supplies its own fetch function that goes through a proxy.
// --------------------------------------------------------------------------

class WebHttpConnection : public HttpConnection
{
public:
    HttpResponse Request(const HttpRequest& request) override;

    std::shared_ptr<SyncListener> GetSharedSyncListener() override { return m_syncListener; }
    void SetSyncListener(std::shared_ptr<SyncListener> sync_listener) override { m_syncListener = std::move(sync_listener); }

private:
    HttpResponse MakeRequest(const HttpRequest& request);

private:
    std::shared_ptr<SyncListener> m_syncListener;
    CSWebAccess m_cswebAccess;
};
