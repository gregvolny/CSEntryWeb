#pragma once

#include <zEngineF/EngineUI.h>
#include <zToolsO/CommonObjectTransporter.h>

class CoreEntryEngineInterface;
struct WebViewController;


// --------------------------------------------------------------------------
// WebApplicationInterface
//
// What the engine asks of the platform it runs on, answered by the page
// through Host. It is the browser counterpart of CSEntryDroid's
// AndroidApplicationInterface.
// --------------------------------------------------------------------------

class WebApplicationInterface : public BaseApplicationInterface
{
public:
    WebApplicationInterface();
    ~WebApplicationInterface();

    // the single instance, owned by the platform interface for the life of the module
    static WebApplicationInterface& GetInstance();

    // The entry application that is loaded, if any. The engine's own object transporter can only be
    // used once the application has been initialized.
    void SetCoreEntryEngineInterface(CoreEntryEngineInterface* core_entry_engine_interface, bool initialized);
    CoreEntryEngineInterface* GetCoreEntryEngineInterface() { return m_coreEntryEngineInterface; }

    // values supplied by the host when the module starts
    void SetUsername(std::string username)             { m_username = std::move(username); }
    void SetDeviceId(std::string device_id)            { m_deviceId = std::move(device_id); }
    void SetLocaleLanguage(std::string locale_language) { m_localeLanguage = std::move(locale_language); }
    void SetBrowserName(std::string browser_name);
    void SetScreenSize(int width, int height)          { m_screenSize = { width, height }; }

    void OnProgressDialogCancel() { m_progressDialogCanceled = true; }

    // ApplicationInterface overrides
    SharableString BarcodeRead(const std::string& message_text) override;
    bool IsNetworkConnected(bool wifi, bool mobile) override;

    // BaseApplicationInterface overrides
    ObjectTransporter* GetObjectTransporter() override;
    void RefreshPage(RefreshPageContents contents) override;
    void DisplayErrorMessage(cs::string_view_sz error_message_sv) override;
    SharableString DisplayCSHtmlDlg(const NavigationAddress& navigation_address, const std::string* action_invoker_access_token_override, ExceptionHolder* exception_holder) override;
    SharableString DisplayHtmlDialogFunctionDlg(const NavigationAddress& navigation_address, const std::string* action_invoker_access_token_override,
                                                const SharableString& display_options_json, ExceptionHolder* exception_holder) override;
    int ShowModalDialog(cs::string_view_sz title_sv, cs::string_view_sz message_sv, int mbType) override;
    int ShowMessage(const CString& title, const CString& message, const std::vector<CString>& aButtons) override;
    bool GpsOpen() override;
    bool GpsClose() override;
    CString GpsRead(int waitTime, int accuracy, const std::optional<std::string>& dialog_text) override;
    CString GpsReadLast() override;
    CString GpsReadInteractive(bool read_interactive_mode, const BaseMapSelection& base_map_selection, const std::optional<std::string>& message, double read_duration) override;
    std::optional<UsernamePassword> ShowLoginDialog(const std::string& server, bool show_invalid_error) override;
    std::optional<BluetoothDeviceInfo> ChooseBluetoothDevice(const GUID& service_uuid) override;
    OAuth2Token OAuth2Authorize(OAuth2Authorizer& oauth2_authorizer) override;
    void EngineAbort() override;
    bool ExecSystem(const std::string& command, bool wait) override;
    bool ExecPff(const std::string& pff_file_path) override;
    std::string GetProperty(const std::string& parameter) override;
    void SetProperty(const std::string& parameter, const std::string& value) override;
    void ShowProgressDialog(const std::string& message) override;
    void HideProgressDialog() override;
    bool UpdateProgressDialog(int progressPercent, const std::string* message) override;
    bool PartialSave(bool bPartialSaveClearSkipped, bool bFromLogic) override;
    int ShowChoiceDialog(const CString& title, const std::vector<std::vector<CString>*>& data) override;
    int ShowShowDialog(const std::vector<CString>* column_titles, const std::vector<PortableColor>* row_text_colors,
                       const std::vector<std::vector<CString>*>& data, const CString& heading) override;
    int ShowSelcaseDialog(const std::vector<CString>* column_titles, const std::vector<std::vector<CString>*>& data, const CString& heading, std::vector<bool>* selections) override;
    std::tuple<int, int> GetMaxDisplaySize() const override;
    std::vector<std::string> GetMediaFilePaths(MediaStore::MediaType media_type) const override;
    std::string GetUsername() const override;
    std::string GetDeviceId() const override;
    std::string GetLocaleLanguage() const override;
    void StoreCredential(const std::string& attribute, const std::string& secret_value) override;
    std::string RetrieveCredential(const std::string& attribute) override;
    std::optional<std::string> GetPassword(const std::string& title, const std::string& description, bool file_exists) override;
    void ParadataDriverManager(Paradata::PortableMessage msg, const Application* application) override;
    void ParadataDeviceInfoQuery(Paradata::ApplicationEvent::DeviceInfo& device_info) override;
    void ParadataDeviceStateQuery(Paradata::DeviceStateEvent::DeviceState& device_state) override;
    double GetUpTime() override;

    std::unique_ptr<IBluetoothAdapter> CreateBluetoothAdapter() override;
    std::unique_ptr<HttpConnection> CreateHttpConnection() override;
    std::unique_ptr<FtpConnection> CreateFtpConnection() override;

    bool AudioPlay(const std::string& file_path, const std::string& message_text) override;
    bool AudioStartRecording(const std::string& file_path, std::optional<double> seconds, std::optional<unsigned int> sampling_rate) override;
    bool AudioStopRecording() override;
    std::unique_ptr<TemporaryFile> AudioRecordInteractive(const std::string& message_text, std::optional<unsigned int> sampling_rate) override;

    void CapturePolygonTrace(std::unique_ptr<Geometry::Polygon>& captured_polygon, const Geometry::Polygon* polygon, IMapUI* map) override;
    void CapturePolygonWalk(std::unique_ptr<Geometry::Polygon>& captured_polygon, const Geometry::Polygon* polygon, IMapUI* map) override;

    // for EngineUIProcessor
    LRESULT RunEngineUIProcessor(WPARAM wParam, LPARAM lParam) override;
    bool CaptureImage(EngineUI::CaptureImageNode& capture_image_node) override;
    void CreateMapUI(EngineUI::CreateMapUINode& create_map_ui_node) override;
    void CreateUserbar(std::unique_ptr<Userbar>& userbar) override;
    SharableString EditNote(const SharableString& note, const std::string& title, bool case_note) override;
    bool ExecSystemApp(EngineUI::ExecSystemAppNode& exec_system_app_node) override;
    std::string GetHtmlDialogsDirectory() override;
    void Prompt(EngineUI::PromptNode& prompt_node) override;
    bool RunPffExecutor(EngineUI::RunPffExecutorNode& run_pff_executor_node) override;
    bool View(const Viewer& viewer) override;

    // for the Action Invoker (WebActionInvoker.cpp): one controller for every web view (iframe)
    int CreateWebViewController(SharableString access_token_override, SharableString input_data);
    std::shared_ptr<WebViewController> GetWebViewController(int caller_id, bool release_controller);
    void ReleaseWebViewControllers();
    ExceptionHolder* GetTopmostExceptionHolder();

private:
    // shows a message when something that needs the user cannot be shown because the engine cannot wait
    void ReportCannotWait(const char* what);

    SharableString ShowHtmlDialog(const char* request_type, const NavigationAddress& navigation_address,
                                  const std::string* action_invoker_access_token_override,
                                  const SharableString& display_options_json, ExceptionHolder* exception_holder);

    SharableString ShowHtmlDialogWithoutHost(const NavigationAddress& navigation_address);

    bool ViewInWebView(const Viewer& viewer, const std::string& url);

private:
    CoreEntryEngineInterface* m_coreEntryEngineInterface;
    bool m_coreEntryEngineInterfaceInitialized;
    CommonObjectTransporter m_fallbackObjectTransporter;

    EngineUIProcessor m_engineUIProcessor;

    std::string m_username;
    mutable std::string m_deviceId;
    std::string m_localeLanguage;
    std::tuple<int, int> m_screenSize;

    bool m_progressDialogCanceled;
    double m_lastProgressBreatheTime;

    std::map<std::string, std::string> m_credentials;

    std::map<int, std::shared_ptr<WebViewController>> m_webViewControllers;
    std::vector<ExceptionHolder*> m_exceptionHolders;
};
