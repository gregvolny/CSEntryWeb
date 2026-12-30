#pragma once

// CSEntryWeb overlay: replaces cspro/zToolsO/ApplicationInterfaceCreator.h, whose WASM branch only
// throws "WASM_TODO: create an ApplicationInterface". The browser build works like Android: one
// application interface exists for the whole session and is owned by the platform interface.

#include <zToolsO/ApplicationInterface.h>
#include <zPlatformO/PlatformInterface.h>


inline cs::non_null_shared_or_raw_ptr<ApplicationInterface> ApplicationInterface::Create()
{
    ApplicationInterface* const application_interface = PlatformInterface::GetInstance()->GetApplicationInterface();

    if( application_interface == nullptr )
        throw CSProException("The application interface has not been set up.");

    return application_interface;
}
