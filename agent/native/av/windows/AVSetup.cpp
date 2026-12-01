#define NOMINMAX
#include <windows.h>
#include <setupapi.h>
#include <newdev.h>
#include <devguid.h>
#include <sddl.h>
#include <aclapi.h>
#include <wintrust.h>
#include <softpub.h>
#include <filesystem>
#include <string>
#include <vector>
#include <stdexcept>
#include <memory>
#include "FrameBuffer.h"
#include "Protocol.h"
#pragma comment(lib, "setupapi.lib")
#pragma comment(lib, "newdev.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "wintrust.lib")
namespace fs = std::filesystem;
static void check(bool value, const char* message) { if (!value) throw std::runtime_error(message); }
static bool signedFile(const fs::path& path) {
    WINTRUST_FILE_INFO file{sizeof(file)}; file.pcwszFilePath = path.c_str();
    WINTRUST_DATA data{sizeof(data)}; data.dwUIChoice = WTD_UI_NONE; data.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN; data.dwUnionChoice = WTD_CHOICE_FILE; data.pFile = &file; data.dwStateAction = WTD_STATEACTION_VERIFY;
    GUID action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    LONG status = WinVerifyTrust(nullptr, &action, &data); data.dwStateAction = WTD_STATEACTION_CLOSE; WinVerifyTrust(nullptr, &action, &data); return status == ERROR_SUCCESS;
}
static fs::path moduleDirectory() { WCHAR path[32768]; DWORD n = GetModuleFileNameW(nullptr, path, 32768); check(n && n < 32768, "Installer path unavailable"); return fs::path(std::wstring(path, n)).parent_path(); }
static fs::path programFiles() { PWSTR path = nullptr; check(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramFiles, 0, nullptr, &path)), "Program Files unavailable"); fs::path result(path); CoTaskMemFree(path); return result / L"LaunchpadAV"; }
static bool rootExists() {
    HDEVINFO devices = SetupDiGetClassDevsW(&GUID_DEVCLASS_MEDIA, nullptr, nullptr, DIGCF_PRESENT);
    if (devices == INVALID_HANDLE_VALUE) return false;
    bool found = false; SP_DEVINFO_DATA dev{sizeof(dev)};
    for (DWORD index = 0; SetupDiEnumDeviceInfo(devices, index, &dev); ++index) {
        WCHAR ids[4096]{}; DWORD type;
        if (SetupDiGetDeviceRegistryPropertyW(devices, &dev, SPDRP_HARDWAREID, &type, reinterpret_cast<BYTE*>(ids), sizeof(ids), nullptr) && type == REG_MULTI_SZ)
            for (const WCHAR* id = ids; *id; id += wcslen(id) + 1) if (!_wcsicmp(id, L"ROOT\\LaunchpadAudio")) found = true;
    }
    SetupDiDestroyDeviceInfoList(devices); return found;
}
static int installAudio(const fs::path& source) {
    auto inf = source / L"LaunchpadAudio.inf";
    check(signedFile(source / L"LaunchpadAudio.cat"), "Audio catalog does not have a trusted signature");
    check(fs::is_regular_file(inf) && fs::is_regular_file(source / L"LaunchpadAudio.sys"), "Audio driver package is incomplete");
    check(SetupCopyOEMInfW(inf.c_str(), nullptr, SPOST_PATH, 0, nullptr, 0, nullptr, nullptr), "Windows rejected the audio driver package");
    HDEVINFO devices = INVALID_HANDLE_VALUE; SP_DEVINFO_DATA dev{sizeof(dev)}; bool created = false;
    if (!rootExists()) {
        devices = SetupDiCreateDeviceInfoList(&GUID_DEVCLASS_MEDIA, nullptr);
        check(devices != INVALID_HANDLE_VALUE, "Cannot create audio device list");
        const WCHAR id[] = L"ROOT\\LaunchpadAudio\0";
        created = SetupDiCreateDeviceInfoW(devices, L"LaunchpadAudio", &GUID_DEVCLASS_MEDIA, L"Launchpad Tablet Audio", nullptr, DICD_GENERATE_ID, &dev)
            && SetupDiSetDeviceRegistryPropertyW(devices, &dev, SPDRP_HARDWAREID, reinterpret_cast<const BYTE*>(id), sizeof(id))
            && SetupDiCallClassInstaller(DIF_REGISTERDEVICE, devices, &dev);
        if (!created) { SetupDiDestroyDeviceInfoList(devices); throw std::runtime_error("Cannot register virtual audio device"); }
    }
    BOOL restart = FALSE; bool ok = UpdateDriverForPlugAndPlayDevicesW(nullptr, L"ROOT\\LaunchpadAudio", inf.c_str(), INSTALLFLAG_FORCE, &restart);
    if (!ok && created) SetupDiCallClassInstaller(DIF_REMOVE, devices, &dev);
    if (devices != INVALID_HANDLE_VALUE) SetupDiDestroyDeviceInfoList(devices);
    check(ok, "Windows could not start the signed audio driver"); return restart ? 3010 : 0;
}
static void frameFile(const std::wstring& owner) {
    PSID sid = nullptr; check(ConvertStringSidToSidW(owner.c_str(), &sid) && IsValidSid(sid), "Invalid installing user"); LocalFree(sid);
    auto file = fs::path(LPCameraPath()); check(!file.empty(), "Camera data folder unavailable");
    // Hold each parent without delete sharing so an unprivileged process cannot
    // substitute a junction while this elevated installer creates the file.
    std::vector<std::shared_ptr<void>> directories;
    for (const auto& folder : {file.parent_path().parent_path().parent_path(), file.parent_path().parent_path(), file.parent_path()}) {
        CreateDirectoryW(folder.c_str(), nullptr);
        HANDLE h = CreateFileW(folder.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        check(h != INVALID_HANDLE_VALUE, "Cannot lock camera folder");
        directories.emplace_back(h, [](HANDLE value) { CloseHandle(value); });
        BY_HANDLE_FILE_INFORMATION info{};
        check(GetFileInformationByHandle(h, &info) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT), "Camera folder must not be a link");
    }
    auto acl = L"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;LS)(A;;GRGW;;;" + owner + L")";
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    check(ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.c_str(), SDDL_REVISION_1, &descriptor, nullptr), "Camera permissions unavailable");
    SECURITY_ATTRIBUTES attributes{sizeof(attributes), descriptor, FALSE};
    HANDLE handle = CreateFileW(file.c_str(), GENERIC_READ | GENERIC_WRITE | WRITE_DAC, FILE_SHARE_READ | FILE_SHARE_WRITE, &attributes, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle == INVALID_HANDLE_VALUE) { LocalFree(descriptor); throw std::runtime_error("Cannot prepare camera frame storage"); }
    BY_HANDLE_FILE_INFORMATION info{}; bool regular = GetFileInformationByHandle(handle, &info) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && info.nNumberOfLinks == 1;
    if (!regular) { LocalFree(descriptor); CloseHandle(handle); throw std::runtime_error("Camera storage must be a regular file"); }
    BOOL present = FALSE, inherited = FALSE; PACL access = nullptr;
    bool secured = GetSecurityDescriptorDacl(descriptor, &present, &access, &inherited) && present && SetSecurityInfo(handle, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr, nullptr, access, nullptr) == ERROR_SUCCESS;
    LocalFree(descriptor);
    if (!secured) { CloseHandle(handle); throw std::runtime_error("Cannot secure camera storage"); }
    LARGE_INTEGER size; size.QuadPart = sizeof(LPFrameHeader) + LPFrameBytes;
    bool resized = SetFilePointerEx(handle, size, nullptr, FILE_BEGIN) && SetEndOfFile(handle); CloseHandle(handle); check(resized, "Cannot resize camera storage");
}
static int installCamera(const fs::path& source, const std::wstring& owner) {
    auto dll = source / L"LaunchpadCamera.dll"; check(signedFile(dll), "Camera component does not have a trusted signature");
    auto target = programFiles(); fs::create_directories(target); check(!(GetFileAttributesW(target.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT), "Camera install folder must not be a link");
    check(CopyFileW(dll.c_str(), (target / dll.filename()).c_str(), FALSE), "Cannot install camera component (close camera apps and retry)");
    frameFile(owner);
    HKEY key = nullptr; auto clsid = std::wstring(L"SOFTWARE\\Classes\\CLSID\\") + LP_CAMERA_CLSID + L"\\InprocServer32";
    check(RegCreateKeyExW(HKEY_LOCAL_MACHINE, clsid.c_str(), 0, nullptr, 0, KEY_WRITE | KEY_WOW64_64KEY, nullptr, &key, nullptr) == ERROR_SUCCESS, "Cannot register camera component");
    auto path = (target / dll.filename()).wstring();
    LONG status = RegSetValueExW(key, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(path.c_str()), DWORD((path.size() + 1) * sizeof(WCHAR)));
    const WCHAR threading[] = L"Both"; LONG threadingStatus = RegSetValueExW(key, L"ThreadingModel", 0, REG_SZ, reinterpret_cast<const BYTE*>(threading), sizeof(threading)); RegCloseKey(key);
    check(status == ERROR_SUCCESS && threadingStatus == ERROR_SUCCESS, "Cannot finish camera registration"); return 0;
}
int wmain(int argc, wchar_t** argv) {
    try {
        if (argc < 2) return 2;
        auto source = moduleDirectory(); std::wstring command = argv[1];
        if (command == L"--audio" && argc == 2) return installAudio(source);
        if (command == L"--camera" && argc == 3) return installCamera(source, argv[2]);
        return 2;
    } catch (const std::exception& error) { MessageBoxA(nullptr, error.what(), "Launchpad AV setup", MB_OK | MB_ICONERROR); return 1; }
}
