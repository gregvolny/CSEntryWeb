#include "StdAfx.h"
#include "CompiledApplications.h"
#include "WrappedFunctions.h"
#include <zToolsO/Hash.h>
#include <zToolsO/Serializer.h>
#include <zUtilO/AppLoader.h>
#include <zUtilO/TemporaryFile.h>
#include <zUtilO/Versioning.h>
#include <zAppO/PFF.h>
#include <zMessageO/Messages.h>
#include <zBridgeO/NPff.h>
#include <zZip/ZipFile.h>
#include <zNetwork/SyncException.h>
#include <zSyncO/ApplicationPackageManager.h>
#include <zEntryO/Runaple.h>
#include <ctime>
#include <utime.h>


// The rule and its texts are those of Application::serialize (zAppO/Application.cpp), which cannot be
// used without reading the whole application. test/pen-versions.test.mjs compares the two.
void CompiledApplications::Check(std::string pen_file_path)
{
    constexpr int PENHeaderID = 20121109 + 19820605 + 19790404 + 19490117 + 19400129;

    Serializer serializer;
    serializer.OpenInputArchive(std::move(pen_file_path));

    const int header_id = serializer.Read<int>();
    const double version = serializer.Read<double>();

    if( header_id != PENHeaderID )
        throw SerializationException("The serialization archive is not valid: " + serializer.GetArchiveFilePath());

    if( version > Versioning::Number )
    {
        throw CSProException("This application was created using version %0.1f. You cannot run this file on this older version of CSPro (%0.1f).",
                             version, Versioning::Number);
    }

    if( serializer.GetArchiveVersion() < Serializer::GetEarliestSupportedVersion() )
    {
        throw CSProException(CSPRO_ENTRY_PRODUCT_NAME " %0.1f can no longer run applications created using old versions of CSPro (%0.1f).",
                             Versioning::Number, version);
    }

    if( serializer.IsArchiveNewerThanSupported() )
    {
        throw CSProException("This application was compiled using a newer version of the software (serializer %d.%d) than "
                             CSPRO_ENTRY_PRODUCT_NAME " %0.1f can run (serializer %d.%d). Update the software on this device.",
                             serializer.GetArchiveVersion(), serializer.GetForkArchiveVersion(),
                             Versioning::Number,
                             Serializer::GetCurrentVersion(), Serializer::GetCurrentForkVersion());
    }
}


// --------------------------------------------------------------------------
// An application that updates itself (syncapp)
//
// The engine puts the new version in the place of the old one without looking
// at it. Two things are added:
//
//   - A program that this engine does not run does not replace one that it
//     runs: the operator could not go on working until somebody installs the
//     application again. The update is refused, with the reason. The same goes
//     for a .pff file that starts a program which this engine runs, when the new
//     one starts another that it does not run. (Other programs in the package can
//     be for other devices.)
//
//   - A program that was replaced is newer than the one before it. The engine
//     starts the application again when the time of its program says so
//     (LogicInterpreter::ex_syncapp), and gives the new one the time that it
//     has in the package: when it was compiled. On a device that got the old
//     version after that, the operator would go on with the old program without
//     knowing of the new one.
//
// The linker puts the second function in the place of the first (-Wl,--wrap in
// CMakeLists.txt; WebActionReplacements.cpp explains how that works and when a
// function must not be replaced in this way).
// --------------------------------------------------------------------------

// ApplicationPackageManager::InstallApplication
void RealInstallApplication(const ApplicationPackageManager* application_package_manager, const std::string& package_name,
                            const std::string& package_zip_file_path, const ApplicationPackage* current_package)
    __asm__("__real__ZNK25ApplicationPackageManager18InstallApplicationERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEES8_PK18ApplicationPackage");

void WrapInstallApplication(const ApplicationPackageManager* application_package_manager, const std::string& package_name,
                            const std::string& package_zip_file_path, const ApplicationPackage* current_package)
    __asm__("__wrap__ZNK25ApplicationPackageManager18InstallApplicationERKNSt3__212basic_stringIcNS0_11char_traitsIcEENS0_9allocatorIcEEEES8_PK18ApplicationPackage");


namespace
{
    struct InstalledProgram
    {
        std::string file_path;
        std::string md5;
        int64_t modified_time;
    };


    // why this engine does not run a program; blank when it does
    std::string GetRefusal(const std::string& pen_file_path)
    {
        try
        {
            CompiledApplications::Check(pen_file_path);
            return std::string();
        }

        catch( const CSProException& exception )
        {
            return exception.what();
        }
    }


    // the program that a .pff file starts; blank when it starts none
    std::string GetProgramOfPff(const std::string& pff_file_path)
    {
        PFF pff(UTF8_TODO::GetCString(pff_file_path));

        if( !pff.LoadPifFile(true) || pff.GetAppType() != APPTYPE::ENTRY_TYPE || pff.GetAppFName().IsEmpty() )
            return std::string();

        // (it can also name the source of the program)
        return PortableFunctions::PathReplaceFileExtension(UTF8_TODO::GetUtf8(pff.GetAppFName()), FileExtensions::BinaryEntryPen);
    }


    bool IsRunOnThisDevice(const std::string& pen_file_path)
    {
        return ( PortableFunctions::FileIsRegular(pen_file_path) && GetRefusal(pen_file_path).empty() );
    }


    // Returns the programs on this device that the package has too.
    // Throws a SyncError when one that this engine runs would be replaced by one that it does not run, or a .pff file by one
    // that starts such a program.
    std::vector<InstalledProgram> CheckProgramsOfPackage(const std::string& package_name, const std::string& package_zip_file_path,
                                                         const std::string& application_directory)
    {
        ZipReader zip_reader(package_zip_file_path);

        // the files of the package with this extension: where they are in the package, and where they are to come to
        const auto get_files = [&](const char* const extension)
        {
            std::vector<std::pair<std::string, std::string>> files;

            zip_reader.ForeachFilePath(
                [&](const char* const path_in_zip)
                {
                    if( SO::EqualsNoCase(PortableFunctions::PathGetFileExtension(path_in_zip), extension) )
                        files.emplace_back(path_in_zip, Path::Combine(application_directory, PortableFunctions::PathToNativeSlash(path_in_zip)));

                    return true;
                });

            return files;
        };

        const auto check_program = [&](const std::string& path_in_zip)
        {
            const TemporaryFile new_program;
            zip_reader.Extract(path_in_zip, new_program.GetPath());

            const std::string refusal = GetRefusal(new_program.GetPath());

            if( !refusal.empty() )
            {
                // (the text of this error is "Synchronization error: %s")
                throw SyncError(100114, FormatText("The new version of %s was not installed, because this version of " CSPRO_ENTRY_PRODUCT_NAME " does not run it. %s",
                                                   package_name.c_str(), refusal.c_str()));
            }
        };

        const std::vector<std::pair<std::string, std::string>> programs = get_files(FileExtensions::BinaryEntryPen);
        std::vector<InstalledProgram> installed_programs;

        for( const auto& [path_in_zip, file_path] : programs )
        {
            if( !PortableFunctions::FileIsRegular(file_path) )
                continue;

            if( IsRunOnThisDevice(file_path) )
                check_program(path_in_zip);

            installed_programs.push_back({ file_path, Hash::Md5::CreateFromFile(file_path), PortableFunctions::FileModifiedTime(file_path) });
        }

        for( const auto& [path_in_zip, file_path] : get_files(FileExtensions::Pff) )
        {
            if( !PortableFunctions::FileIsRegular(file_path) || !IsRunOnThisDevice(GetProgramOfPff(file_path)) )
                continue;

            // (what a .pff file names is relative to its own folder)
            const TemporaryFile new_pff(PortableFunctions::PathGetDirectory(file_path));
            zip_reader.Extract(path_in_zip, new_pff.GetPath());

            const std::string new_program = GetProgramOfPff(new_pff.GetPath());
            const auto program_in_package = std::find_if(programs.cbegin(), programs.cend(),
                [&](const auto& program) { return SO::EqualsNoCase(program.second, new_program); });

            if( program_in_package != programs.cend() )
                check_program(program_in_package->first);
        }

        return installed_programs;
    }
}


void WrapInstallApplication(const ApplicationPackageManager* const application_package_manager, const std::string& package_name,
                            const std::string& package_zip_file_path, const ApplicationPackage* const current_package)
{
    std::vector<InstalledProgram> installed_programs;

    if( current_package != nullptr )
    {
        try
        {
            installed_programs = CheckProgramsOfPackage(package_name, package_zip_file_path, current_package->GetInstallPath());
        }

        catch( const ZipException& )
        {
            // (the engine finds that out too, and says it)
        }
    }

    RealInstallApplication(application_package_manager, package_name, package_zip_file_path, current_package);

    for( const InstalledProgram& program : installed_programs )
    {
        if( PortableFunctions::FileModifiedTime(program.file_path) > program.modified_time || Hash::Md5::CreateFromFile(program.file_path) == program.md5 )
            continue;

        const time_t now = std::max<time_t>(time(nullptr), program.modified_time + 1);
        const utimbuf times { now, now };

        utime(program.file_path.c_str(), &times);
    }
}



// --------------------------------------------------------------------------
// A program that cannot be read to its end
//
// The engine says why it cannot read the dictionaries, the forms or the logic
// of a program. For what stands behind them (the question texts) it does not:
// the exception ends the loading without a word
// (CoreEntryEngineInterface::InitApplication). Here it is shown as the others
// are (CNPifFile::LoadEDicts).
// --------------------------------------------------------------------------

// CRunAplEntry::LoadCompile
bool RealLoadCompile(CRunAplEntry* run_apl_entry) __asm__("__real__ZN12CRunAplEntry11LoadCompileEv");
bool WrapLoadCompile(CRunAplEntry* run_apl_entry) __asm__("__wrap__ZN12CRunAplEntry11LoadCompileEv");


bool WrapLoadCompile(CRunAplEntry* const run_apl_entry)
{
    try
    {
        return RealLoadCompile(run_apl_entry);
    }

    catch( const std::exception& exception )
    {
        const std::string pen_file_path = run_apl_entry->GetPifFile()->GetApplication()->GetAppLoader()->GetArchiveFilePath();

        ErrorMessage::Display(FormatText(MGF::GetMessageText(MGF::ErrorReadingPen)->c_str(),
                                         Path::GetFilename(pen_file_path).c_str(), exception.what()));
        return false;
    }
}


KEEP_WRAPPED(RealInstallApplication)
KEEP_WRAPPED(RealLoadCompile)
