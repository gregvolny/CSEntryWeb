#pragma once

#include <zJson/Json.h>


// --------------------------------------------------------------------------
// Host
//
// The bridge between the engine and its host: the page in a browser, or a
// program of Node (the tests run the engine there).
//
// The host is the JavaScript object Module.csproHost. It can have:
//
//     request(type, payload)   may return a promise; the engine waits for it
//     notify(type, payload)    must return at once; the engine goes on when it has returned, so a
//                              call into the engine that is made from inside it cannot wait
//     fetch(url, init)         replaces the global fetch for the engine's network requests
//
// Returning undefined means "not handled", and the engine then uses a default.
//
// The host can also give the function Module.csproOnUnexpectedError(error),
// which is called when an exception that the engine did not raise itself has
// gone through it (see Run in Bindings.cpp, and EngineError in pre.js).
// --------------------------------------------------------------------------

namespace Host
{
    // The engine waits for the host by suspending its WebAssembly stack (JavaScript Promise
    // Integration). That is only possible when the engine was entered through a function that
    // returns a promise. Every function exported to JavaScript starts with one of these objects.

    class AsyncEntry
    {
    public:
        AsyncEntry();
        ~AsyncEntry();

        AsyncEntry(const AsyncEntry&) = delete;
        AsyncEntry& operator=(const AsyncEntry&) = delete;

    private:
        int m_activationId;
        bool m_previousCanWait;
        bool m_previousRunning;
    };


    class SyncEntry
    {
    public:
        SyncEntry();
        ~SyncEntry();

        SyncEntry(const SyncEntry&) = delete;
        SyncEntry& operator=(const SyncEntry&) = delete;

    private:
        bool m_previousCanWait;
        bool m_previousRunning;
    };


    // Returns whether the engine can wait for the host right now.
    bool CanWait();

    // Returns whether a call into the engine that started before this one could go on if this one ended
    // (calls that wait end in the opposite order to the one in which they started).
    bool IsEarlierCallWaiting();

    // Asks the host for something and waits for the answer. Returns std::nullopt when the host did
    // not handle the request. Throws a CSProException when the engine cannot wait, or when the host
    // reported an error.
    std::optional<JsonNode> Request(const char* type, const std::string& payload_json);

    // Tells the host something without waiting. Returns std::nullopt when the host did not handle it.
    std::optional<JsonNode> Notify(const char* type, const std::string& payload_json);

    // Lets the host repaint and handle input (does nothing when the engine cannot wait).
    void Breathe();

    // Waits. The page stays alive meanwhile when the engine can wait; when it cannot (a synchronous
    // call into the engine), the thread is kept busy until the time has passed. Everything in the
    // engine that sleeps ends here (see "sleeping and polling" in HostBridge.cpp).
    void Sleep(double milliseconds);

    // Waits until a network request (CSWeb.http in pre.js) has ended, and returns true; returns false
    // when it has not ended within the time (0 milliseconds: no limit).
    bool WaitForNetworkRequest(int request_id, int milliseconds);

    // Called once, when the engine starts.
    void Initialize();

    void Log(const std::string& message);
    void LogError(const std::string& message);


    // a small helper to build the payload of a request
    class Payload
    {
    public:
        Payload()
            :   m_jsonWriter(Json::CreateStringWriter(JsonFormattingOptions::Compact))
        {
            m_jsonWriter->BeginObject();
        }

        JsonWriter& Writer() { return *m_jsonWriter; }

        template<typename T>
        Payload& Add(std::string_view key_sv, const T& value)
        {
            m_jsonWriter->Write(key_sv, value);
            return *this;
        }

        Payload& AddText(std::string_view key_sv, wstring_view text_sv)
        {
            m_jsonWriter->Write(key_sv, UTF8_TODO::GetUtf8(text_sv));
            return *this;
        }

        std::string Text()
        {
            m_jsonWriter->EndObject();
            return m_jsonWriter->ReleaseString();
        }

    private:
        std::unique_ptr<JsonStringWriter> m_jsonWriter;
    };
}
