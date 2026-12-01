#define NOMINMAX
#include <windows.h>
#include <winioctl.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfvirtualcamera.h>
#include <wrl/client.h>
#include <shellapi.h>
#include <io.h>
#include <fcntl.h>
#include <sddl.h>
#include <atomic>
#include <thread>
#include <vector>
#include <iostream>
#include <algorithm>
#include <cmath>
#include "Protocol.h"
#include "FrameBuffer.h"
using Microsoft::WRL::ComPtr;
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mf.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "propsys.lib")
static bool exactRead(void* dst, size_t bytes) {
    auto p = static_cast<BYTE*>(dst);
    while (bytes) { auto n = fread(p, 1, bytes, stdin); if (!n) return false; p += n; bytes -= n; } return true;
}
static std::string json(const std::wstring& value) {
    int n = WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0, nullptr, nullptr);
    std::string utf8(n, 0), out = "\""; WideCharToMultiByte(CP_UTF8, 0, value.data(), int(value.size()), utf8.data(), n, nullptr, nullptr);
    for (unsigned char c : utf8) { if (c == '"' || c == '\\') out += '\\'; if (c >= 32) out += char(c); } return out + '"';
}
struct Endpoint { std::wstring id; ComPtr<IAudioEndpointVolume> volume; };
static Endpoint endpoint(EDataFlow flow) {
    ComPtr<IMMDeviceEnumerator> enumerator; ComPtr<IMMDeviceCollection> collection;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))) || FAILED(enumerator->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &collection))) return {};
    UINT n = 0; collection->GetCount(&n);
    for (UINT i = 0; i < n; ++i) {
        ComPtr<IMMDevice> device; ComPtr<IPropertyStore> properties; PROPVARIANT name; PropVariantInit(&name);
        if (FAILED(collection->Item(i, &device)) || FAILED(device->OpenPropertyStore(STGM_READ, &properties))) continue;
        properties->GetValue(PKEY_Device_FriendlyName, &name);
        bool ours = name.vt == VT_LPWSTR && wcsstr(name.pwszVal, L"Launchpad Tablet"); PropVariantClear(&name);
        if (!ours) continue;
        LPWSTR id = nullptr; Endpoint found;
        if (SUCCEEDED(device->GetId(&id))) { found.id = id; CoTaskMemFree(id); }
        device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(found.volume.GetAddressOf())); return found;
    }
    return {};
}
static float gain(const Endpoint& e) {
    if (!e.volume) return 0; BOOL muted = FALSE; float volume = 0;
    if (FAILED(e.volume->GetMute(&muted)) || FAILED(e.volume->GetMasterVolumeLevelScalar(&volume))) return 0;
    return muted ? 0 : std::clamp(volume, 0.0f, 1.0f);
}
static std::wstring cameraId() {
    ComPtr<IMFAttributes> attrs; if (FAILED(MFCreateAttributes(&attrs, 1))) return {};
    attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
    IMFActivate** list = nullptr; UINT32 count = 0; std::wstring found;
    if (SUCCEEDED(MFEnumDeviceSources(attrs.Get(), &list, &count))) {
        for (UINT32 i = 0; i < count; ++i) {
            WCHAR *name = nullptr, *id = nullptr; UINT32 length = 0;
            if (SUCCEEDED(list[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &name, &length)) && std::wstring(name).rfind(LP_CAMERA_NAME, 0) == 0 && SUCCEEDED(list[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK, &id, &length))) found = id;
            CoTaskMemFree(name); CoTaskMemFree(id); list[i]->Release();
        }
        CoTaskMemFree(list);
    }
    return found;
}
static HANDLE driver() { return CreateFileW(L"\\\\.\\LaunchpadAV", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr); }
static bool driverReady(HANDLE handle) { DWORD version = 0, bytes = 0; return handle != INVALID_HANDLE_VALUE && DeviceIoControl(handle, LP_IOCTL_PROBE, nullptr, 0, &version, sizeof(version), &bytes, nullptr) && bytes == sizeof(version) && version == LP_PROTOCOL_VERSION; }
static int activateCamera() {
    HMODULE library = LoadLibraryExW(L"mfsensorgroup.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) return 1;
    auto create = reinterpret_cast<decltype(&MFCreateVirtualCamera)>(GetProcAddress(library, "MFCreateVirtualCamera"));
    ComPtr<IMFVirtualCamera> camera;
    HRESULT hr = create ? create(MFVirtualCameraType_SoftwareCameraSource, MFVirtualCameraLifetime_System, MFVirtualCameraAccess_CurrentUser, LP_CAMERA_NAME, LP_CAMERA_CLSID, nullptr, 0, &camera) : E_NOTIMPL;
    if (SUCCEEDED(hr)) hr = camera->Start(nullptr);
    camera.Reset(); FreeLibrary(library);
    if (FAILED(hr)) { std::cerr << "Virtual camera activation failed: " << std::hex << unsigned(hr) << '\n'; return 1; }
    return 0;
}
static bool cameraInstalled() {
    WCHAR value[32768]; DWORD bytes = sizeof(value);
    return RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Classes\\CLSID\\{5B7E24A4-9C02-4E7B-B05E-4783E46C9C01}\\InprocServer32", nullptr, RRF_RT_REG_SZ, nullptr, value, &bytes) == ERROR_SUCCESS && GetFileAttributesW(value) != INVALID_FILE_ATTRIBUTES;
}
static int install(bool camera) {
    WCHAR filename[32768]; DWORD n = GetModuleFileNameW(nullptr, filename, 32768);
    if (!n || n >= 32768) return 1;
    std::wstring path(filename, n); path = path.substr(0, path.find_last_of(L"\\/")) + L"\\LaunchpadAVSetup.exe";
    std::wstring args = L"--audio";
    if (camera) {
        HANDLE token = nullptr; if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 1;
        DWORD bytes = 0; GetTokenInformation(token, TokenUser, nullptr, 0, &bytes); std::vector<BYTE> user(bytes);
        bool ok = GetTokenInformation(token, TokenUser, user.data(), bytes, &bytes); CloseHandle(token); if (!ok) return 1;
        LPWSTR sid = nullptr; if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(user.data())->User.Sid, &sid)) return 1;
        args = L"--camera " + std::wstring(sid); LocalFree(sid);
    }
    SHELLEXECUTEINFOW execute{sizeof(execute)}; execute.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC; execute.lpVerb = L"runas"; execute.lpFile = path.c_str(); execute.lpParameters = args.c_str(); execute.nShow = SW_SHOWNORMAL;
    if (!ShellExecuteExW(&execute)) return GetLastError() == ERROR_CANCELLED ? 1223 : 1;
    WaitForSingleObject(execute.hProcess, INFINITE); DWORD code = 1; GetExitCodeProcess(execute.hProcess, &code); CloseHandle(execute.hProcess);
    if (code != 0 && code != 3010) return int(code);
    return camera ? activateCamera() : int(code);
}
int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 2;
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
    if (FAILED(MFStartup(MF_VERSION))) return 1;
    std::wstring command = argv[1];
    if (command == L"--install-camera" || command == L"--install-audio") return install(command == L"--install-camera");
    if (command == L"--activate-camera") return activateCamera();
    HANDLE device = driver(); bool ready = driverReady(device);
    Endpoint mic = endpoint(eCapture), speaker = endpoint(eRender);
    if (command == L"--probe") {
        auto cap = [](bool available, bool installed, const std::wstring& id) { return std::string("{\"available\":") + (available ? "true" : "false") + ",\"installed\":" + (installed ? "true" : "false") + ",\"deviceId\":" + json(id) + ",\"reason\":" + (available ? "\"\"" : "\"请先安装或启用启动台虚拟设备\"") + "}"; };
        auto id = cameraId(); LPCameraMapping frame(true);
        std::cout << "{\"microphone\":" << cap(ready && !mic.id.empty(), ready, mic.id) << ",\"speaker\":" << cap(ready && !speaker.id.empty(), ready, speaker.id) << ",\"camera\":" << cap(!id.empty() && frame.header, cameraInstalled(), id) << "}";
        if (device != INVALID_HANDLE_VALUE) CloseHandle(device); return 0;
    }
    if (command != L"--microphone" && command != L"--speaker" && command != L"--camera") return 2;
    bool cameraMode = command == L"--camera", speakerMode = command == L"--speaker";
    if (!cameraMode && (!ready || (speakerMode ? speaker.id.empty() : mic.id.empty()))) return 1;
    LPCameraMapping frame(cameraMode);
    if (cameraMode && (!frame.header || cameraId().empty())) return 1;
    if (cameraMode) frame.clear();
    std::atomic<bool> running{true};
    std::thread output;
    if (speakerMode) output = std::thread([&] {
        CoInitializeEx(nullptr, COINIT_MULTITHREADED); Endpoint volume = endpoint(eRender);
        int16_t pcm[1920]; float samples[1920];
        while (running) {
            DWORD bytes = 0;
            if (!DeviceIoControl(device, LP_IOCTL_SPEAKER, nullptr, 0, pcm, sizeof(pcm), &bytes, nullptr)) { running = false; break; }
            if (bytes) {
                float scale = gain(volume) / 32768.0f;
                for (DWORD i = 0; i < bytes / 2; ++i) samples[i] = pcm[i] * scale;
                DWORD length = bytes * 2; BYTE header[5]{2}; memcpy(header + 1, &length, 4);
                if (fwrite(header, 1, 5, stdout) != 5 || fwrite(samples, 1, length, stdout) != length || fflush(stdout)) { running = false; break; }
            }
            Sleep(5);
        }
        CoUninitialize();
    });
    while (running) {
        BYTE header[5]; if (!exactRead(header, 5)) break;
        DWORD length; memcpy(&length, header + 1, 4);
        if (cameraMode ? (header[0] != 3 || length != LPFrameBytes) : (speakerMode || header[0] != 1 || !length || length > LP_MAX_PCM_BYTES || length % 8)) break;
        std::vector<BYTE> data(length); if (!exactRead(data.data(), length)) break;
        if (cameraMode) frame.publish(data.data());
        else {
            auto floats = reinterpret_cast<const float*>(data.data()); std::vector<int32_t> pcm(length / 4); float scale = gain(mic);
            for (size_t i = 0; i < pcm.size(); ++i) { double value = std::isfinite(floats[i]) ? std::clamp(double(floats[i]) * scale, -1.0, 1.0) : 0; pcm[i] = int32_t(value * 2147483647.0); }
            DWORD bytes = 0; if (!DeviceIoControl(device, LP_IOCTL_MICROPHONE, pcm.data(), length, nullptr, 0, &bytes, nullptr)) break;
        }
    }
    running = false; if (output.joinable()) output.join(); if (cameraMode) frame.clear();
    if (device != INVALID_HANDLE_VALUE) CloseHandle(device);
    MFShutdown(); CoUninitialize(); return 0;
}
