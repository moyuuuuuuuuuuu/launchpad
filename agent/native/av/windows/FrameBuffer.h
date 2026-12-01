#pragma once
#include <windows.h>
#include <shlobj.h>
#include <string>
#include <cstring>
#include <climits>
#pragma comment(lib, "shell32.lib")
constexpr DWORD LPWidth = 1280, LPHeight = 720, LPFrameBytes = LPWidth * LPHeight * 4;
struct alignas(8) LPFrameHeader {
    DWORD magic, version, width, height;
    volatile LONG64 sequence;
    ULONGLONG timestamp;
    BYTE reserved[32];
};
static_assert(sizeof(LPFrameHeader) == 64);
inline std::wstring LPCameraPath() {
    PWSTR folder = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramData, 0, nullptr, &folder))) return {};
    std::wstring result = std::wstring(folder) + L"\\Launchpad\\AV\\camera.frame";
    CoTaskMemFree(folder); return result;
}
// The installer creates this fixed file with write access for the installing
// user and read access for FrameServer (LocalService), SYSTEM and administrators.
class LPCameraMapping {
    HANDLE file = INVALID_HANDLE_VALUE, mapping = nullptr;
public:
    LPFrameHeader* header = nullptr;
    explicit LPCameraMapping(bool write) {
        auto path = LPCameraPath(); if (path.empty()) return;
        file = CreateFileW(path.c_str(), GENERIC_READ | (write ? GENERIC_WRITE : 0), FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (file == INVALID_HANDLE_VALUE) return;
        BY_HANDLE_FILE_INFORMATION info{}; LARGE_INTEGER length{};
        if (!GetFileInformationByHandle(file, &info) || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || !GetFileSizeEx(file, &length) || length.QuadPart != sizeof(LPFrameHeader) + LPFrameBytes) return;
        mapping = CreateFileMappingW(file, nullptr, write ? PAGE_READWRITE : PAGE_READONLY, 0, 0, nullptr);
        if (mapping) header = static_cast<LPFrameHeader*>(MapViewOfFile(mapping, write ? FILE_MAP_WRITE : FILE_MAP_READ, 0, 0, sizeof(LPFrameHeader) + LPFrameBytes));
    }
    LPCameraMapping(const LPCameraMapping&) = delete;
    ~LPCameraMapping() { if (header) UnmapViewOfFile(header); if (mapping) CloseHandle(mapping); if (file != INVALID_HANDLE_VALUE) CloseHandle(file); }
    void publish(const BYTE* rgba) {
        if (!header) return;
        InterlockedIncrement64(&header->sequence); MemoryBarrier();
        header->magic = 0x5641504c; header->version = 1; header->width = LPWidth; header->height = LPHeight;
        auto dst = reinterpret_cast<BYTE*>(header + 1);
        for (DWORD i = 0; i < LPFrameBytes; i += 4) { dst[i] = rgba[i + 2]; dst[i + 1] = rgba[i + 1]; dst[i + 2] = rgba[i]; dst[i + 3] = 255; }
        header->timestamp = GetTickCount64(); MemoryBarrier(); InterlockedIncrement64(&header->sequence);
    }
    void clear() { if (header) { InterlockedExchange64(&header->sequence, 1); header->timestamp = 0; ZeroMemory(header + 1, LPFrameBytes); MemoryBarrier(); InterlockedExchange64(&header->sequence, 2); } }
};
inline HRESULT LPReadCameraFrame(BYTE* target, DWORD length, LONG pitch, DWORD width, DWORD height) {
    if (!target || width != LPWidth || height != LPHeight || pitch == LONG_MIN || abs(pitch) < LONG(LPWidth * 4) || ULONGLONG(abs(pitch)) * height > length) return E_INVALIDARG;
    LPCameraMapping frame(false);
    bool valid = false;
    if (frame.header) {
        auto h = frame.header;
        LONG64 sequence = h->sequence; MemoryBarrier();
        if (!(sequence & 1) && h->magic == 0x5641504c && h->version == 1 && h->width == width && h->height == height && h->timestamp && GetTickCount64() - h->timestamp < 1000) {
            auto source = reinterpret_cast<const BYTE*>(h + 1);
            for (DWORD y = 0; y < height; y++) std::memcpy(target + size_t(pitch >= 0 ? y : height - 1 - y) * abs(pitch), source + y * width * 4, width * 4);
            MemoryBarrier(); valid = sequence == h->sequence;
        }
    }
    if (!valid) ZeroMemory(target, length);
    return S_OK;
}
