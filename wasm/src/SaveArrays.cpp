#include "StdAfx.h"
#include "SaveArrays.h"
#include "WrappedFunctions.h"
#include <zUtilO/ProcessSummary.h>
#include <zAppO/Application.h>
#include <zBridgeO/NPff.h>
#include <zEngineO/Array.h>
#include <zEngineO/EngineData.h>
#include <zEngineO/SaveArrayFile.h>
#include <zMessageO/SystemMessageIssuer.h>
#include <engine/Entdrv.h>
#include <engine/IntDrive.h>


// CIntDriver::StartApplication, which reads the values of the save arrays. The linker puts the second
// function in the place of the first (-Wl,--wrap in CMakeLists.txt; WebActionReplacements.cpp explains
// how that works and when a function must not be replaced in this way).
void RealStartApplication(CIntDriver* int_driver) __asm__("__real__ZN10CIntDriver16StartApplicationEv");
void WrapStartApplication(CIntDriver* int_driver) __asm__("__wrap__ZN10CIntDriver16StartApplicationEv");


void WrapStartApplication(CIntDriver* const int_driver)
{
    EngineData& engine_data = int_driver->GetEngineData();

    const bool has_save_arrays = std::any_of(engine_data.arrays.cbegin(), engine_data.arrays.cend(),
        [](const LogicArray* const logic_array) { return logic_array->GetUsingSaveArray(); });

    if( has_save_arrays && engine_data.application != nullptr )
        engine_data.application->SetHasSaveArrays();

    RealStartApplication(int_driver);
}


namespace
{
    // The engine tells the operator when the file cannot be written. Here it is told to the page, with
    // the rest of what could not be written.
    class ThrowingMessageIssuer : public SystemMessageIssuer
    {
    protected:
        void OnIssue(MessageType /*message_type*/, int /*message_number*/, const std::string& message_text) override
        {
            throw CSProException(message_text);
        }

        void OnIssue(const Logic::ParserMessage& parser_message) override
        {
            throw CSProException(parser_message.message_text);
        }

        void OnAbort(const std::string& message_text) override
        {
            throw CSProException(message_text);
        }
    };
}


void SaveArrays::Write(CEntryDriver& entry_driver)
{
    // (the conditions and the counts are the ones of CIntDriver::StopApplication)
    const Application* const application = entry_driver.m_pPifFile->GetApplication();

    if( application == nullptr || !application->GetHasSaveArrays() || !application->GetUpdateSaveArrayFile() )
        return;

    const std::shared_ptr<ProcessSummary> process_summary = entry_driver.GetProcessSummary();
    const size_t cases_read = ( process_summary->GetNumberLevels() > 0 ) ? process_summary->GetCaseLevelsRead(0) :
                                                                          0;

    SaveArrayFile().WriteArrays(entry_driver.m_pPifFile, entry_driver.GetEngineData().arrays,
                                std::make_shared<ThrowingMessageIssuer>(), cases_read, true);
}


KEEP_WRAPPED(RealStartApplication)
