# CSEntryWeb engine: the CSPro data entry engine compiled to WebAssembly.
#
# The engine sources are NOT in this repository. They are read from a checkout of the CSPro-DS fork
# (CSPRO_DIR, by default ../../cspro-dev/cspro) and that checkout is never modified:
#   - overlay/      headers that take the place of engine headers whose WASM version is only a placeholder
#   - src/          the browser/Node bindings and the platform layer
#   - third_party/  a library that has to be compiled with the engine's own compiler
#
# Use build.mjs (npm run build:wasm) rather than running CMake by hand.

cmake_minimum_required(VERSION 3.22)

project(CSEntryWeb LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
    message(FATAL_ERROR "CSEntryWeb must be configured with the Emscripten toolchain file.")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(CMAKE_CXX_SCAN_FOR_MODULES OFF) # no C++ modules are used; scanning every file is slow

# CMake 4.2.0-4.2.5 and 4.3.0-4.3.2 compile everything for Emscripten with -fPIC, which makes the code
# bigger and slower and is only needed for shared libraries: restore the standard compile commands
set(CMAKE_C_COMPILE_OBJECT "<CMAKE_C_COMPILER> <DEFINES> <INCLUDES> <FLAGS> -o <OBJECT> -c <SOURCE>")
set(CMAKE_CXX_COMPILE_OBJECT "<CMAKE_CXX_COMPILER> <DEFINES> <INCLUDES> <FLAGS> -o <OBJECT> -c <SOURCE>")

set(CMAKE_C_FLAGS_RELEASE "-O2 -DNDEBUG")
set(CMAKE_CXX_FLAGS_RELEASE "-O2 -DNDEBUG")

set(CSPRO_BUILD_WASM ON CACHE BOOL "")

# ---------------------------------------------------------------------------
# locations
# ---------------------------------------------------------------------------

set(CSPRO_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../cspro-dev/cspro" CACHE PATH "The cspro directory of the CSPro-DS checkout")
get_filename_component(CSPRO_DIR "${CSPRO_DIR}" ABSOLUTE)

if(NOT EXISTS "${CSPRO_DIR}/zEntryO/CoreEntryEngineInterface.h")
    message(FATAL_ERROR "CSPRO_DIR is not a CSPro checkout: ${CSPRO_DIR}")
endif()

set(THIRD_PARTY_DIR "${CSPRO_DIR}/../third_party")
set(THIRD_PARTY_PREBUILT_DIR "${THIRD_PARTY_DIR}/prebuilt")
set(THIRD_PARTY_PREBUILT_INCLUDE_DIR "${THIRD_PARTY_PREBUILT_DIR}/include")
set(THIRD_PARTY_PREBUILT_LIB_DIR "${THIRD_PARTY_PREBUILT_DIR}/lib/wasm" CACHE PATH "The prebuilt third-party WASM libraries")
set(THIRD_PARTY_SOURCES_DIR "${THIRD_PARTY_DIR}/sources")
set(THIRD_PARTY_LIB_EXT "$<IF:$<CONFIG:Debug>,d.a,.a>")

if(NOT EXISTS "${THIRD_PARTY_PREBUILT_LIB_DIR}/libbzip2.a")
    message(FATAL_ERROR "The prebuilt WASM libraries are missing from ${THIRD_PARTY_PREBUILT_LIB_DIR}")
endif()

# ---------------------------------------------------------------------------
# options shared by the engine libraries and the bindings
# ---------------------------------------------------------------------------

# The prebuilt third-party libraries are single-threaded, so the engine is too: it waits for the
# page with JavaScript Promise Integration (JSPI), not with worker threads.
set(CSENTRYWEB_EXCEPTION_FLAGS
    -fwasm-exceptions
    -sWASM_LEGACY_EXCEPTIONS=0   # the standardized instructions (try_table/exnref)
)

add_compile_options(
    ${CSENTRYWEB_EXCEPTION_FLAGS}

    # require non-void functions to have a return statement
    -Werror=return-type

    -Wno-unused-value
    -Wno-switch
)

add_compile_definitions(
    WASM=1
    CSPRO_NO_DLLS=1
    UNICODE=1
    _UNICODE=1

    # the bundled sqlite3.c is SQLite3 Multiple Ciphers; every module must see the codec as enabled
    SQLITE_HAS_CODEC=1
    SQLITE_USE_URI=1

    # libc++ 23 stopped including many headers indirectly; the engine still relies on them
    _LIBCPP_KEEP_TRANSITIVE_INCLUDES_LLVM23
)

# An overlay header that is added or removed changes what the engine's files are compiled with, and a build
# folder that exists cannot see that: it only knows the headers that a file was compiled with the last time.
# With their names among the compiler's options everything is compiled again.
file(GLOB_RECURSE CSENTRYWEB_OVERLAY_HEADERS RELATIVE "${CMAKE_CURRENT_SOURCE_DIR}/overlay" CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/overlay/*.h")
string(MD5 CSENTRYWEB_OVERLAY_ID "${CSENTRYWEB_OVERLAY_HEADERS}")
add_compile_definitions(CSENTRYWEB_OVERLAY_${CSENTRYWEB_OVERLAY_ID})

include_directories(
    # must come first: see the overlay headers
    ${CMAKE_CURRENT_SOURCE_DIR}/overlay

    ${CSPRO_DIR}
    ${THIRD_PARTY_PREBUILT_INCLUDE_DIR}
    ${THIRD_PARTY_SOURCES_DIR}
)

# ---------------------------------------------------------------------------
# engine libraries
# ---------------------------------------------------------------------------

set(CSPRO_LIBRARIES
    engine zAction zAppO zBridgeO zCaseO zConcatO zDataO zDictO zDiffO zEngineF zEngineO zExcelO
    zExportO zFormatterO zFormO zFreqO zHtml zIndexO zJavaScript zJson zListingO zLogicO zMapping
    zMarkdown zMessageO zMultimediaO zNetwork zPackO zParadataO zPlatformO zReformatO zReportO
    zSortO zSql zSyncO zToolsO zUtilF zUtilO zViewO zXml zZip
)

foreach(library ${CSPRO_LIBRARIES})
    add_subdirectory("${CSPRO_DIR}/${library}" "${library}")
endforeach()

# ---------------------------------------------------------------------------
# yaml-cpp: compiled here, instead of the prebuilt library
#
# The question texts of an application that CSPro 7.7 compiled are YAML. The engine reads them with
# yaml-cpp, whose headers look into objects of the C++ library (std::vector) that the library made. That
# only works when both were compiled with the same C++ library, and the prebuilt library was not: with
# the one of Emscripten 7 a vector holds its size where it used to hold its end. The engine then ran
# over its memory at the first key that a question text does not have.
#
# The other prebuilt libraries are written in C, or (pugixml, webm) their headers exchange nothing with
# the library but numbers and pointers to text.
# ---------------------------------------------------------------------------

set(YAML_CPP_VERSION "0.9.0") # the version of third_party/yaml-cpp

# the engine includes the headers of the checkout, so the version has to be the same
file(READ "${THIRD_PARTY_PREBUILT_DIR}/libraries.json" prebuilt_libraries)

if(NOT prebuilt_libraries MATCHES "\"yaml-cpp\"[^}]*\"version\": *\"([^\"]+)\"" OR NOT CMAKE_MATCH_1 STREQUAL YAML_CPP_VERSION)
    message(FATAL_ERROR "CSPro-DS uses yaml-cpp ${CMAKE_MATCH_1}, and wasm/third_party/yaml-cpp is version ${YAML_CPP_VERSION}. "
                        "Put the sources of that version there (its README.md says how) and change YAML_CPP_VERSION in wasm/CMakeLists.txt.")
endif()

file(GLOB YAML_CPP_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yaml-cpp/src/*.cpp")

add_library(yaml-cpp STATIC ${YAML_CPP_SOURCES})
target_include_directories(yaml-cpp PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/third_party/yaml-cpp/src")
target_compile_definitions(yaml-cpp PRIVATE YAML_CPP_STATIC_DEFINE YAML_CPP_NO_CONTRIB)

# what the engine library links (cspro/engine/CMakeLists.txt) is changed from the prebuilt library to this one
set(PREBUILT_YAML_CPP "${THIRD_PARTY_PREBUILT_LIB_DIR}/libyaml-cpp${THIRD_PARTY_LIB_EXT}")

foreach(property LINK_LIBRARIES INTERFACE_LINK_LIBRARIES)
    get_target_property(engine_links engine ${property})
    string(FIND "${engine_links}" "${PREBUILT_YAML_CPP}" prebuilt_yaml_cpp_position)

    if(prebuilt_yaml_cpp_position EQUAL -1)
        message(FATAL_ERROR "The engine library of CSPro-DS no longer links yaml-cpp in the way that wasm/CMakeLists.txt knows (${property}: ${engine_links}).")
    endif()

    string(REPLACE "${PREBUILT_YAML_CPP}" "yaml-cpp" engine_links "${engine_links}")
    set_property(TARGET engine PROPERTY ${property} "${engine_links}")
endforeach()

# ---------------------------------------------------------------------------
# assets: what the engine reads from /Assets (see cmake/StageAssets.cmake)
# ---------------------------------------------------------------------------

set(CSENTRYWEB_ASSETS_DIR "${CMAKE_CURRENT_BINARY_DIR}/assets")
set(CSENTRYWEB_ASSETS_STAMP "${CMAKE_CURRENT_BINARY_DIR}/assets.stamp")

file(GLOB_RECURSE CSENTRYWEB_HTML_FILES CONFIGURE_DEPENDS "${CSPRO_DIR}/html/*")

add_custom_command(
    OUTPUT "${CSENTRYWEB_ASSETS_STAMP}"
    COMMAND ${CMAKE_COMMAND}
            "-DCSPRO_DIR=${CSPRO_DIR}"
            "-DSOURCE_DIR=${CMAKE_CURRENT_SOURCE_DIR}"
            "-DASSETS_DIR=${CSENTRYWEB_ASSETS_DIR}"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/StageAssets.cmake"
    COMMAND ${CMAKE_COMMAND} -E touch "${CSENTRYWEB_ASSETS_STAMP}"
    DEPENDS ${CSENTRYWEB_HTML_FILES}
            "${CSPRO_DIR}/WASM/Assets/system.mgf"
            "${CMAKE_CURRENT_SOURCE_DIR}/assets/action-invoker-bridge.js"
            "${CMAKE_CURRENT_SOURCE_DIR}/cmake/StageAssets.cmake"
    COMMENT "Collecting the engine assets"
    VERBATIM
)

add_custom_target(CSProAssets DEPENDS "${CSENTRYWEB_ASSETS_STAMP}")

# ---------------------------------------------------------------------------
# the engine module: CSPro.js, CSPro.wasm and CSPro.data
# ---------------------------------------------------------------------------

add_executable(CSPro
    src/AddedCases.cpp
    src/Bindings.cpp
    src/CSWebAccess.cpp
    src/CommonStoreTables.cpp
    src/CompiledApplications.cpp
    src/DataFileContents.cpp
    src/EngineJson.cpp
    src/EnteredForms.cpp
    src/FieldAttributes.cpp
    src/GroupEnds.cpp
    src/HostBridge.cpp
    src/InnerGroups.cpp
    src/LetterCase.cpp
    src/MovedOccurrences.cpp
    src/NamedOccurrences.cpp
    src/OccurrenceChanges.cpp
    src/OccurrenceLabels.cpp
    src/OccurrenceValues.cpp
    src/PartialCases.cpp
    src/PlaceOfCase.cpp
    src/ProtectedFields.cpp
    src/QuestionTexts.cpp
    src/SaveArrays.cpp
    src/UnwrittenData.cpp
    src/WebActionInvoker.cpp
    src/WebActionReplacements.cpp
    src/WebApplicationInterface.cpp
    src/WebHttpConnection.cpp
    src/WebLocalFileServer.cpp
    src/WebUserbar.cpp
)

target_include_directories(CSPro PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")

target_precompile_headers(CSPro PRIVATE src/StdAfx.h)

add_dependencies(CSPro CSProAssets)

set(CSENTRYWEB_PRE_JS "${CMAKE_CURRENT_SOURCE_DIR}/src/pre.js")
set(CSENTRYWEB_JS_LIBRARY "${CMAKE_CURRENT_SOURCE_DIR}/src/library.js")

set_target_properties(CSPro PROPERTIES
    SUFFIX ".js"

    # link again when the assets or the JavaScript that is put into CSPro.js change
    LINK_DEPENDS "${CSENTRYWEB_ASSETS_STAMP};${CSENTRYWEB_PRE_JS};${CSENTRYWEB_JS_LIBRARY}"
)

target_link_options(CSPro PRIVATE
    ${CSENTRYWEB_EXCEPTION_FLAGS}

    # the bindings for JavaScript (src/Bindings.cpp)
    -lembind

    # JavaScript Promise Integration: the engine can wait for the page (a dialog, a network request)
    # without the page freezing. Chrome and Edge have it since version 137 and Node.js since 25; what
    # runs the engine checks for it first (isJspiAvailable in web/engine/cspro-engine.js).
    -sJSPI

    # an ES module that exports a function: import createCSProModule from './CSPro.js'
    -sMODULARIZE
    -sEXPORT_ES6
    -sEXPORT_NAME=createCSProModule
    -sENVIRONMENT=web,worker,node

    -sALLOW_MEMORY_GROWTH
    -sINITIAL_MEMORY=64MB
    -sSTACK_SIZE=8MB

    # the file systems: memory (default) and the real file system (Node). The page keeps the files
    # of /CSPro in the browser's storage itself (web/engine/file-store.js builds on MEMFS).
    -lnodefs.js
    -sEXPORTED_RUNTIME_METHODS=FS,PATH,MEMFS,NODEFS

    # Applications are made on Windows and run on Android, where the case of a file name does not
    # matter, and they depend on that (a folder named "Menu" is opened as "menu").
    -sCASE_INSENSITIVE_FS

    # what the page may pass to createCSProModule, besides csproHost and csproOnUnexpectedError (see
    # src/HostBridge.h) and getPreloadedPackage
    -sINCOMING_MODULE_JS_API=locateFile,print,printErr,preRun,onRuntimeInitialized,onAbort,instantiateWasm,wasmBinary

    # The engine is suspended in one file only, src/HostBridge.cpp, where a call waits for its turn
    # before it goes on: a question to the page, a network request, and a sleep. What else would
    # suspend it, or hold the thread, is replaced:
    #   - fsync returns at once (src/library.js); the page saves the files itself;
    #   - the C library's sleep and its poll with a time limit come to src/HostBridge.cpp, which
    #     suspends the engine in turn, or does not wait when the engine cannot be suspended.
    "SHELL:--js-library \"${CSENTRYWEB_JS_LIBRARY}\""
    -Wl,--wrap=emscripten_thread_sleep
    -Wl,--wrap=poll

    # Some functions of CSPro-DS are replaced: what refers to one of them is linked to its replacement
    # instead, which can call the function itself. The names are the ones that the linker has for them.
    # When CSPro-DS renames one, or an option is missing, the link fails with "undefined symbol:
    # __real_..." (src/WrappedFunctions.h): give the new name here and in the file of the replacement.
    #   - four actions (src/WebActionReplacements.cpp): ActionInvoker::Runtime::Socket_open,
    #     Geolocation_watchPosition, MessageBus_wait and Map_prepareGeometry;
    #   - LogicInterpreter::EvaluateLogic and CIntDriver::RunInvoke (src/WebActionInvoker.cpp);
    #   - EngineParadataDriver::LogEngineEvent and CsDriver::LevelEpilogue (src/AddedCases.cpp);
    #   - CRunAplEntry::ProcessModify, InAddMode and InModifyMode (src/PartialCases.cpp);
    #   - CFlAdmin::DisableFlow (src/EnteredForms.cpp);
    #   - CIntDriver::StartApplication (src/SaveArrays.cpp);
    #   - CIntDriver::frm_varpause and frm_varvisible (src/FieldAttributes.cpp);
    #   - VARX::InRange (src/ProtectedFields.cpp);
    #   - CFlowCore::GetAtomGroupInfo (src/GroupEnds.cpp);
    #   - PortableLocalFileServer::CreateVirtualHtmlFile (src/WebLocalFileServer.cpp);
    #   - CsDriver::Set3DTarget, GROUPT::InsertOcc, DeleteOcc and SortOcc (src/OccurrenceChanges.cpp);
    #   - GROUPT::DoMoveOcc and SortOcc (src/MovedOccurrences.cpp);
    #   - CIntDriver::exinsert_delete (src/NamedOccurrences.cpp);
    #   - GROUPT::SetCurrentOccurrences, CEngineArea::GroupSetCurOccurrence and GroupSetCurOccurrenceUsingVar,
    #     CDEGroup::GetItemIndex and CsDriver::RunEventProcs (src/InnerGroups.cpp);
    #   - GROUPT::SaveOccLabel and ResetOccLabels (src/OccurrenceLabels.cpp);
    #   - ApplicationPackageManager::InstallApplication, CRunAplEntry::LoadCompile (src/CompiledApplications.cpp);
    #   - CEntryDriver::HandleErrorMessage and Screen::Instance (src/WebApplicationInterface.cpp);
    #   - towupper_l and towlower_l of the C library (src/LetterCase.cpp).
    -Wl,--wrap=_ZN13ActionInvoker7Runtime11Socket_openERK8JsonNodeRNS_6CallerE
    -Wl,--wrap=_ZN13ActionInvoker7Runtime25Geolocation_watchPositionERK8JsonNodeRNS_6CallerE
    -Wl,--wrap=_ZN13ActionInvoker7Runtime15MessageBus_waitERK8JsonNodeRNS_6CallerE
    -Wl,--wrap=_ZN13ActionInvoker7Runtime19Map_prepareGeometryERK8JsonNodeRNS_6CallerE
    -Wl,--wrap=_ZN16LogicInterpreter13EvaluateLogicE14SharableStringR10CancelFlag
    -Wl,--wrap=_ZN10CIntDriver9RunInvokeI8JsonNodeEE24InterpreterExecuteResultNSt3__217basic_string_viewIcNS3_11char_traitsIcEEEERKT_P10CancelFlag
    -Wl,--wrap=_ZN20EngineParadataDriver14LogEngineEventE19ParadataEngineEvent
    -Wl,--wrap=_ZN8CsDriver13LevelEpilogueEib
    -Wl,--wrap=_ZN12CRunAplEntry13ProcessModifyEdPbP15PartialSaveModePP11CDEItemBase
    -Wl,--wrap=_ZNK12CRunAplEntry9InAddModeEv
    -Wl,--wrap=_ZNK12CRunAplEntry12InModifyModeEv
    -Wl,--wrap=_ZN8CFlAdmin11DisableFlowEib
    -Wl,--wrap=_ZN10CIntDriver16StartApplicationEv
    -Wl,--wrap=_ZN10CIntDriver12frm_varpauseEi13FieldBehavior
    -Wl,--wrap=_ZN10CIntDriver14frm_varvisibleEib
    -Wl,--wrap=_ZNK4VARX7InRangeEPK10C3DIndexes
    -Wl,--wrap=_ZN9CFlowCore16GetAtomGroupInfoEP9CFlowAtomPi
    -Wl,--wrap=_ZN23PortableLocalFileServer21CreateVirtualHtmlFileERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEENS0_8functionIF14SharableStringvEEE
    -Wl,--wrap=_ZN8CsDriver11Set3DTargetEP14C3DObject_BaseILi1EE
    -Wl,--wrap=_ZN12CSymbolGroup9InsertOccERK10C3DIndexesPK12CLoopControl
    -Wl,--wrap=_ZN12CSymbolGroup9DeleteOccERK10C3DIndexesPK12CLoopControl
    -Wl,--wrap=_ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlib
    -Wl,--wrap=_ZN12CSymbolGroup9DoMoveOccERK10C3DIndexesPK12CLoopControlPK16CLoopInstruction
    -Wl,--wrap=_ZN12CSymbolGroup7SortOccERK10C3DIndexesPK12CLoopControlRKNSt3__26vectorIiNS6_9allocatorIiEEEEPSA_
    -Wl,--wrap=_ZN10CIntDriver15exinsert_deleteEi
    -Wl,--wrap=_ZN12CSymbolGroup21SetCurrentOccurrencesEi
    -Wl,--wrap=_ZN11CEngineArea21GroupSetCurOccurrenceEP12CSymbolGroupiii
    -Wl,--wrap=_ZN11CEngineArea29GroupSetCurOccurrenceUsingVarER14C3DObject_BaseILi1EE
    -Wl,--wrap=_ZNK8CDEGroup12GetItemIndexERK7CStdStrIwE
    -Wl,--wrap=_ZN8CsDriver13RunEventProcsEib
    -Wl,--wrap=_ZN12CSymbolGroup12SaveOccLabelEi
    -Wl,--wrap=_ZN12CSymbolGroup14ResetOccLabelsEv
    -Wl,--wrap=_ZNK25ApplicationPackageManager18InstallApplicationERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEES8_PK18ApplicationPackage
    -Wl,--wrap=_ZN12CRunAplEntry11LoadCompileEv
    -Wl,--wrap=_ZN12CEntryDriver18HandleErrorMessageE11MessageTypeRK14RuntimeMessage
    -Wl,--wrap=_ZN6Screen8InstanceEv
    -Wl,--wrap=towupper_l
    -Wl,--wrap=towlower_l

    "SHELL:--pre-js \"${CSENTRYWEB_PRE_JS}\""
    "SHELL:--preload-file \"${CSENTRYWEB_ASSETS_DIR}@/Assets\""
)

target_link_libraries(CSPro PRIVATE ${CSPRO_LIBRARIES})
