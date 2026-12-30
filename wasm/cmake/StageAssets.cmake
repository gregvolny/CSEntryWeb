# Collects the files that the engine reads from its /Assets directory:
#
#   system.mgf                  the engine's own messages
#   html/                       the engine's HTML pages (dialogs, question text, reports, ...)
#   html/action-invoker.js      the engine's file with the CSEntryWeb bridge put in front of it
#
# Run with: cmake -DCSPRO_DIR=... -DSOURCE_DIR=... -DASSETS_DIR=... -P StageAssets.cmake

foreach(required_variable CSPRO_DIR SOURCE_DIR ASSETS_DIR)
    if(NOT DEFINED ${required_variable})
        message(FATAL_ERROR "StageAssets.cmake: ${required_variable} is not set")
    endif()
endforeach()

file(REMOVE_RECURSE "${ASSETS_DIR}")
file(MAKE_DIRECTORY "${ASSETS_DIR}")

file(COPY "${CSPRO_DIR}/WASM/Assets/system.mgf" DESTINATION "${ASSETS_DIR}")

file(COPY "${CSPRO_DIR}/html" DESTINATION "${ASSETS_DIR}"
     PATTERN "*.bat" EXCLUDE)

# CSProActionInvoker calls the object AndroidActionInvoker when a page defines it, and the bridge
# defines it. Both files are JavaScript without a module system, so they can simply be joined.
file(READ "${SOURCE_DIR}/assets/action-invoker-bridge.js" bridge_script)

# a byte order mark is only valid at the start of a file, so it is not copied
file(READ "${CSPRO_DIR}/html/action-invoker.js" first_bytes LIMIT 3 HEX)

if(first_bytes STREQUAL "efbbbf")
    file(READ "${CSPRO_DIR}/html/action-invoker.js" action_invoker_script OFFSET 3)
else()
    file(READ "${CSPRO_DIR}/html/action-invoker.js" action_invoker_script)
endif()

file(WRITE "${ASSETS_DIR}/html/action-invoker.js" "${bridge_script}\n${action_invoker_script}")
