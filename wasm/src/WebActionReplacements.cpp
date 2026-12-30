#include "StdAfx.h"
#include "HostBridge.h"
#include "WrappedFunctions.h"
#include <zAction/ActionInvoker.h>


// --------------------------------------------------------------------------
// Actions of CSPro-DS that are replaced for the browser
//
// Three actions cannot work as they are in an engine that has one thread and
// no sockets, and one ends the engine when it is given a damaged file:
//
//     Socket.open                 a browser has no TCP or UDP sockets; Emscripten
//                                 pretends to connect, and the action gave an ID
//     Geolocation.watchPosition   starts a thread, which fails with an exception
//                                 that nothing in the engine catches
//     MessageBus.wait             waits on a condition variable, which with one
//                                 thread is a loop that holds the thread
//     Map.prepareGeometry         lets the exceptions of the library that reads
//                                 GeoJSON through, which nothing catches either
//
// The engine's sources are not modified, so the linker makes the replacement:
// with -Wl,--wrap=<function> (see CMakeLists.txt) what refers to the function
// from another file of the engine goes to __wrap_<function>, and
// __real_<function> is the function itself. The only reference to an action is
// the table of actions (zAction/ActionFunctionMapping.cpp), so every caller -
// a page, logic, JavaScript, CS.execute - gets the replacement.
//
// The functions are member functions of ActionInvoker::Runtime; they are
// declared here as ordinary functions that take the object first, which is how
// a member function is called, under the names that the linker knows.
//
// When CSPro-DS renames or removes one of them, or when its option is missing
// from CMakeLists.txt, the link fails (see WrappedFunctions.h). Do not wrap a
// function that is also called in the file that defines it: the compiler made
// those calls knowing what the function does with its arguments, and the
// replacement can get arguments that mean nothing.
// --------------------------------------------------------------------------

// ActionInvoker::Runtime::Socket_open
ActionInvoker::Result RealSocketOpen(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__real__ZN13ActionInvoker7Runtime11Socket_openERK8JsonNodeRNS_6CallerE");

ActionInvoker::Result WrapSocketOpen(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__wrap__ZN13ActionInvoker7Runtime11Socket_openERK8JsonNodeRNS_6CallerE");

// ActionInvoker::Runtime::Geolocation_watchPosition
ActionInvoker::Result RealGeolocationWatchPosition(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__real__ZN13ActionInvoker7Runtime25Geolocation_watchPositionERK8JsonNodeRNS_6CallerE");

ActionInvoker::Result WrapGeolocationWatchPosition(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__wrap__ZN13ActionInvoker7Runtime25Geolocation_watchPositionERK8JsonNodeRNS_6CallerE");

// ActionInvoker::Runtime::MessageBus_wait
ActionInvoker::Result RealMessageBusWait(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__real__ZN13ActionInvoker7Runtime15MessageBus_waitERK8JsonNodeRNS_6CallerE");

ActionInvoker::Result WrapMessageBusWait(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__wrap__ZN13ActionInvoker7Runtime15MessageBus_waitERK8JsonNodeRNS_6CallerE");

// ActionInvoker::Runtime::Map_prepareGeometry
ActionInvoker::Result RealMapPrepareGeometry(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__real__ZN13ActionInvoker7Runtime19Map_prepareGeometryERK8JsonNodeRNS_6CallerE");

ActionInvoker::Result WrapMapPrepareGeometry(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
    __asm__("__wrap__ZN13ActionInvoker7Runtime19Map_prepareGeometryERK8JsonNodeRNS_6CallerE");




// --------------------------------------------------------------------------
// Socket.open
//
// Emscripten stands in for the sockets of an operating system with WebSocket
// objects, and its connect returns at once as if the connection had been made.
// Nothing in a browser can open a TCP or UDP socket, so the action is refused
// before it gives the ID of a socket that is connected to nothing. The other
// actions of the namespace need that ID and say that no socket has it.
// --------------------------------------------------------------------------

ActionInvoker::Result WrapSocketOpen(ActionInvoker::Runtime* /*runtime*/, const JsonNode& /*json_node*/, ActionInvoker::Caller& /*caller*/)
{
    throw CSProException("Sockets are not available in the browser.");
}



// --------------------------------------------------------------------------
// Geolocation.watchPosition
//
// A watch reads the position in a thread of its own. The engine has one
// thread: creating the second one throws a std::system_error in the middle of
// whatever called the action, which ends the session (see Run in Bindings.cpp).
// --------------------------------------------------------------------------

ActionInvoker::Result WrapGeolocationWatchPosition(ActionInvoker::Runtime* /*runtime*/, const JsonNode& /*json_node*/, ActionInvoker::Caller& /*caller*/)
{
    throw CSProException("Watching the position is not available in the browser. Geolocation.getCurrentPosition reads one position at a time.");
}



// --------------------------------------------------------------------------
// MessageBus.wait
//
// The engine's function waits for a message on a condition variable. With one
// thread nothing can post the message meanwhile, and the wait is a loop that
// holds the thread until the timeout: the page does not repaint and a web view
// cannot run the script that would post the message.
//
// Here the wait suspends the engine instead (see HostBridge.h): the engine's
// function is only used to take a message that is already there, and between
// two attempts the page runs. A web view, or logic that a web view runs, can
// then post the message that is waited for.
//
// This is the wait of logic and of the JavaScript that logic runs. A page that
// calls MessageBus.waitAsync waits in the page (assets/action-invoker-bridge.js),
// so that the engine is free for the operator meanwhile.
// --------------------------------------------------------------------------

ActionInvoker::Result WrapMessageBusWait(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
{
    // the engine's rules for the timeout (zAction/MessageBus.cpp): five seconds when none is given, at
    // most a minute, and a minute for a negative one
    constexpr int DefaultTimeoutMs = 5000;
    constexpr int MaximumTimeoutMs = 60000;

    // how long the page runs between two attempts
    constexpr int PauseMs = 20;

    constexpr std::string_view TimeoutKey_sv = "timeout";

    // without arguments the engine's function says what is missing
    if( !json_node.IsObject() )
        return RealMessageBusWait(runtime, json_node, caller);

    const double requested_ms = json_node.GetOrDefault<double>(TimeoutKey_sv, DefaultTimeoutMs);

    const int timeout_ms = !( requested_ms >= 0 )                ? MaximumTimeoutMs :
                           ( requested_ms >= MaximumTimeoutMs ) ? MaximumTimeoutMs :
                                                                  static_cast<int>(requested_ms);

    // the same arguments with a timeout of zero: the engine's function then checks the arguments,
    // takes a message that is there, and never waits
    const std::unique_ptr<JsonStringWriter> json_writer = Json::CreateStringWriter(JsonFormattingOptions::Compact);

    json_writer->BeginObject();

    json_node.ForeachNode(
        [&](const std::string_view key_sv, const JsonNode& value_node)
        {
            if( key_sv != TimeoutKey_sv )
                json_writer->Key(key_sv).Write(value_node);
        });

    json_writer->Write(TimeoutKey_sv, 0);
    json_writer->EndObject();

    const JsonNode attempt_node = Json::Parse(json_writer->GetString());

    const std::chrono::steady_clock::time_point deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    bool last_attempt = false;

    while( true )
    {
        ActionInvoker::Result result = RealMessageBusWait(runtime, attempt_node, caller);

        if( result.GetType() != ActionInvoker::Result::Type::Undefined || last_attempt )
            return result;

        // no message: the timeout has passed, or the caller (a web view that was closed) gave up
        const std::chrono::steady_clock::time_point now = std::chrono::steady_clock::now();

        if( now >= deadline || caller.GetCancelFlag() )
            return result;

        // A call that the page does not wait for holds the thread until it returns: nothing could post
        // a message meanwhile, so waiting would only freeze the page.
        if( !Host::CanWait() )
        {
            throw CSProException("MessageBus.wait can only wait for a message from an asynchronous call (MessageBus.waitAsync). "
                                 "MessageBus.poll takes the messages that are there.");
        }

        const int remaining_ms = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count());

        Host::Sleep(std::clamp(remaining_ms, 1, PauseMs));

        // when an earlier call is waiting for this one to end, the wait ends without a message, as it
        // does at the timeout, after one more look at the channel
        last_attempt = Host::IsEarlierCallWaiting();
    }
}



// --------------------------------------------------------------------------
// Map.prepareGeometry
//
// The library that reads the GeoJSON has exceptions of its own. The function of
// the engine lets them through, so a damaged file would end the session (see
// Run in Bindings.cpp). As an exception of CSPro it is an ordinary error of the
// action, which a page and logic can deal with.
// --------------------------------------------------------------------------

ActionInvoker::Result WrapMapPrepareGeometry(ActionInvoker::Runtime* runtime, const JsonNode& json_node, ActionInvoker::Caller& caller)
{
    try
    {
        return RealMapPrepareGeometry(runtime, json_node, caller);
    }

    catch( const CSProException& )
    {
        throw;
    }

    catch( const std::bad_alloc& )
    {
        // (the engine cannot go on without memory)
        throw;
    }

    catch( const std::exception& exception )
    {
        throw CSProException("The GeoJSON could not be read: %s", exception.what());
    }
}


KEEP_WRAPPED(RealSocketOpen)
KEEP_WRAPPED(RealGeolocationWatchPosition)
KEEP_WRAPPED(RealMessageBusWait)
KEEP_WRAPPED(RealMapPrepareGeometry)
