#include "StdAfx.h"
#include "HostBridge.h"
#include "WrappedFunctions.h"
#include <zHtml/WebViewSyncOperationMarker.h>
#include <zSql/SQLite.h>
#include <poll.h>


// --------------------------------------------------------------------------
// JavaScript
//
// CSWeb is defined in pre.js. The comments in the JavaScript below must not
// contain apostrophes (the C preprocessor reads them as character literals).
// --------------------------------------------------------------------------

EM_JS_DEPS(csweb_host_bridge, "$UTF8ToString,$stringToNewUTF8");


EM_JS(int, csweb_activation_begin, (), {
    return CSWeb.begin();
});

EM_JS(void, csweb_activation_end, (int id), {
    CSWeb.end(id);
});

EM_JS(int, csweb_activation_current, (), {
    return CSWeb.current();
});

EM_JS(int, csweb_is_turn, (int id), {
    return CSWeb.isTurn(id) ? 1 : 0;
});

EM_JS(int, csweb_is_awaited, (), {
    return CSWeb.waiters.some(function(waiter) { return CSWeb.activations.indexOf(waiter.id) >= 0; }) ? 1 : 0;
});


// The functions that suspend the engine. They are only called where the engine takes its turn
// afterwards (see "turns" below).

EM_ASYNC_JS(void, csweb_wait_for_turn, (int id), {
    await CSWeb.whenCurrent(id);
});


EM_ASYNC_JS(char*, csweb_host_request, (const char* type, const char* payload), {
    const host = CSWeb.host();

    if( !host || typeof host['request'] !== 'function' )
        return 0;

    let reply = null;

    try {
        const value = await host['request'](UTF8ToString(type), JSON.parse(UTF8ToString(payload)));

        if( value !== undefined )
            reply = JSON.stringify({ 'value': value });
    }

    catch( error ) {
        reply = JSON.stringify({ 'error': CSWeb.errorText(error) });
    }

    // (an engine that has been given up is not touched any more, not even to hand it the answer)
    if( CSWeb.abandoned )
        await CSWeb.never();

    return ( reply === null ) ? 0 : stringToNewUTF8(reply);
});


EM_ASYNC_JS(void, csweb_breathe, (), {
    await CSWeb.breathe();
});


EM_ASYNC_JS(void, csweb_sleep, (double milliseconds), {
    await new Promise(function(resolve) { setTimeout(resolve, milliseconds); });
});


// waits until a network request has ended and returns 1, or returns 0 when it has not ended within
// the time (0 milliseconds: no limit)
EM_ASYNC_JS(int, csweb_http_wait, (int request_id, int milliseconds), {
    return ( await CSWeb.http.wait(request_id, milliseconds) ) ? 1 : 0;
});


EM_JS(char*, csweb_host_notify, (const char* type, const char* payload), {
    const host = CSWeb.host();

    if( !host || typeof host['notify'] !== 'function' )
        return 0;

    let reply;

    try {
        const value = host['notify'](UTF8ToString(type), JSON.parse(UTF8ToString(payload)));

        // a promise cannot be waited for here
        if( value === undefined || ( value && typeof value.then === 'function' ) ) {
            if( value )
                value.then(undefined, function() { });

            return 0;
        }

        reply = JSON.stringify({ 'value': value });
    }

    catch( error ) {
        reply = JSON.stringify({ 'error': CSWeb.errorText(error) });
    }

    return stringToNewUTF8(reply);
});



// --------------------------------------------------------------------------
// turns
//
// Every call into the engine that waits has a WebAssembly stack of its own,
// but they all share one stack in linear memory (see pre.js). A call that was
// suspended may therefore only go on when every call that started after it
// has ended: it would write over what they have on the shared stack.
//
// What a call waits for can arrive before its turn does, and the browser then
// resumes it. So the first thing that it does is to look whether it is its
// turn, and to let itself be suspended again when it is not. This has to be
// done in the very function that was suspended (it must not return before its
// turn, and must not call anything of the engine), which is why TakeTurn is
// always inlined. It cannot be done in JavaScript alone: the browser resumes
// the engine a few promise turns after the function of JavaScript has ended,
// and a page can start another call in between.
//
//     const int activation_id = BeginWait();
//     (one call of a function that suspends the engine)
//     TakeTurn(activation_id);
//
// All the places where the engine is suspended are in this file.
// --------------------------------------------------------------------------

namespace
{
    // Whether the code of the engine is running. It is not while nothing calls the engine, and while
    // every call is suspended.
    bool RunningFlag = false;


    __attribute__((always_inline)) inline int BeginWait()
    {
        RunningFlag = false;

        return csweb_activation_current();
    }


    __attribute__((always_inline)) inline void TakeTurn(const int activation_id)
    {
        while( csweb_is_turn(activation_id) == 0 )
            csweb_wait_for_turn(activation_id);

        RunningFlag = true;
    }
}



// --------------------------------------------------------------------------
// Host
// --------------------------------------------------------------------------

extern "C"
{
    // the functions of the C library whose calls are sent to this file (see "sleeping and polling")
    void __real_emscripten_thread_sleep(double milliseconds);
    int __real_poll(struct pollfd* descriptors, nfds_t count, int timeout);
}


namespace
{
    bool CanWaitFlag = false;


    std::optional<JsonNode> ProcessReply(const char* type, char* reply_text)
    {
        if( reply_text == nullptr )
            return std::nullopt;

        std::optional<JsonNode> reply;

        try
        {
            reply.emplace(Json::Parse(reply_text));
        }

        catch( const CSProException& )
        {
        }

        free(reply_text);

        if( !reply.has_value() )
            throw CSProException("The host returned an invalid answer to '%s'.", type);

        if( reply->Contains("error") )
            throw CSProException(reply->GetOrDefault<std::string>("error", "The host reported an error."));

        return reply->GetOrEmpty("value");
    }
}


Host::AsyncEntry::AsyncEntry()
    :   m_activationId(csweb_activation_begin()),
        m_previousCanWait(CanWaitFlag),
        m_previousRunning(RunningFlag)
{
    // A page that calls the engine while the engine is running does so from inside a notification
    // (Notify). Such a call cannot be suspended: the engine would go on with what it was doing at
    // once, out of turn.
    CanWaitFlag = !RunningFlag;
    RunningFlag = true;
}


Host::AsyncEntry::~AsyncEntry()
{
    RunningFlag = m_previousRunning;
    CanWaitFlag = m_previousCanWait;
    csweb_activation_end(m_activationId);
}


Host::SyncEntry::SyncEntry()
    :   m_previousCanWait(CanWaitFlag),
        m_previousRunning(RunningFlag)
{
    CanWaitFlag = false;
    RunningFlag = true;
}


Host::SyncEntry::~SyncEntry()
{
    RunningFlag = m_previousRunning;
    CanWaitFlag = m_previousCanWait;
}


bool Host::CanWait()
{
    return ( CanWaitFlag && !WebViewSyncOperationMarker::IsOperationInProgress() );
}


bool Host::IsEarlierCallWaiting()
{
    return ( csweb_is_awaited() != 0 );
}


std::optional<JsonNode> Host::Request(const char* const type, const std::string& payload_json)
{
    if( !CanWait() )
        throw CSProException("'%s' needs an answer from the user, which is not possible during a synchronous call into the engine.", type);

    const int activation_id = BeginWait();
    char* const reply_text = csweb_host_request(type, payload_json.c_str());
    TakeTurn(activation_id);

    return ProcessReply(type, reply_text);
}


std::optional<JsonNode> Host::Notify(const char* const type, const std::string& payload_json)
{
    return ProcessReply(type, csweb_host_notify(type, payload_json.c_str()));
}


void Host::Breathe()
{
    if( !CanWait() )
        return;

    const int activation_id = BeginWait();
    csweb_breathe();
    TakeTurn(activation_id);
}


void Host::Sleep(const double milliseconds)
{
    if( !( milliseconds > 0 ) )
        return;

    if( CanWait() )
    {
        const int activation_id = BeginWait();
        csweb_sleep(milliseconds);
        TakeTurn(activation_id);
    }

    else
    {
        __real_emscripten_thread_sleep(milliseconds);
    }
}


bool Host::WaitForNetworkRequest(const int request_id, const int milliseconds)
{
    if( !CanWait() )
        throw CSProException("A network request cannot be waited for during a synchronous call into the engine.");

    const int activation_id = BeginWait();
    const int ended = csweb_http_wait(request_id, milliseconds);
    TakeTurn(activation_id);

    return ( ended != 0 );
}


void Host::Initialize()
{
    // SQLite sleeps between its attempts to get a file that another connection has locked. Here the
    // other connection belongs to the same engine, on the same and only thread: it cannot let go
    // while SQLite waits, so every such wait lasted until SQLite gave up (10 seconds during which the
    // page stood still). The wait must not suspend the engine either, because a page could then use
    // the connection that is in the middle of a statement. So SQLite does not sleep here at all, and
    // reports at once that the file is locked.
    sqlite3_initialize();

    for( sqlite3_vfs* vfs = sqlite3_vfs_find(nullptr); vfs != nullptr; vfs = vfs->pNext )
        vfs->xSleep = [](sqlite3_vfs*, const int microseconds) { return microseconds; };
}



// --------------------------------------------------------------------------
// sleeping and polling
//
// The linker sends the calls of two functions of the C library here
// (-Wl,--wrap in CMakeLists.txt).
//
// emscripten_thread_sleep is where usleep, nanosleep and
// std::this_thread::sleep_for end. With one thread it can only spin until
// the time has passed, and the page stands still meanwhile: a retry that
// waits between two attempts, for example. (A wait on a condition variable
// does not come here: see MessageBus.wait in WebActionReplacements.cpp.)
//
// poll with a time limit suspends the engine in Emscripten, but without
// waiting for its turn (see "turns"), and it cannot be called at all when the
// engine cannot be suspended.
// --------------------------------------------------------------------------

extern "C"
{
    void __wrap_emscripten_thread_sleep(const double milliseconds)
    {
        Host::Sleep(milliseconds);
    }


    int __wrap_poll(struct pollfd* const descriptors, const nfds_t count, const int timeout)
    {
        // what is ready now: this form never suspends
        int ready = __real_poll(descriptors, count, 0);

        if( ready != 0 || timeout == 0 )
            return ready;

        // Nothing is ready, and nothing can become ready while the engine keeps the thread: when it
        // cannot be suspended, the wait is over at once.
        if( !Host::CanWait() )
            return 0;

        // nothing to wait for but the time
        if( count == 0 )
        {
            if( timeout < 0 )
            {
                errno = EINTR;
                return -1;
            }

            Host::Sleep(timeout);
            return 0;
        }

        // Wait a little and look again, until the time is up (forever when the timeout is negative).
        // The time is read from the clock: a timer is late, and very late in a page that is not shown.
        constexpr double SliceMilliseconds = 20;
        const double deadline = emscripten_get_now() + timeout;

        while( true )
        {
            const double remaining = ( timeout < 0 ) ? SliceMilliseconds : ( deadline - emscripten_get_now() );

            if( remaining <= 0 )
                return 0;

            Host::Sleep(std::min(SliceMilliseconds, remaining));

            // (also after the last wait)
            ready = __real_poll(descriptors, count, 0);

            if( ready != 0 )
                return ready;
        }
    }
}


void Host::Log(const std::string& message)
{
    emscripten_console_log(message.c_str());
}


void Host::LogError(const std::string& message)
{
    emscripten_console_error(message.c_str());
}


KEEP_WRAPPED(__real_emscripten_thread_sleep)
KEEP_WRAPPED(__real_poll)
