#pragma once

// CSEntryWeb overlay: replaces cspro/WASM/WasmController.h.
//
// The engine's own version serves local files from a Wasm Worker, which needs a multithreaded build.
// CSEntryWeb is single-threaded, and the engine (zHtml/PortableLocalhost.cpp) only needs GetInstance
// and GetLocalFileServer.

#include <memory>
#include <string>

class PortableLocalFileServer;


class WasmController
{
public:
    static WasmController& GetInstance();

    PortableLocalFileServer& GetLocalFileServer() { return *m_localFileServer; }

private:
    WasmController();
    ~WasmController();

private:
    std::unique_ptr<PortableLocalFileServer> m_localFileServer; // non-null
};
