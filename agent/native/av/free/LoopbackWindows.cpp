// SPDX-License-Identifier: Apache-2.0
// User-mode WASAPI loopback only. Never opens a microphone or installs a driver.
#define MA_ENABLE_ONLY_SPECIFIC_BACKENDS
#define MA_ENABLE_WASAPI
#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_ENGINE
#define MINIAUDIO_IMPLEMENTATION
#include "vendor/miniaudio/miniaudio.h"
#include <array>
#include <atomic>
#include <thread>
#include <cstdio>
#include <cstring>
#include <cmath>
#include <algorithm>
#include <io.h>
#include <fcntl.h>

namespace {
constexpr size_t Capacity = 16384; // bounded stereo Float32 samples, ~170ms
struct Capture {
    std::array<float, Capacity> samples{};
    std::atomic<uint64_t> written{0}, read{0};
    std::atomic<bool> done{false}, failed{false};
    void push(const float* input, size_t count) {
        const auto w = written.load(std::memory_order_relaxed), r = read.load(std::memory_order_acquire);
        if (count > Capacity || w - r + count > Capacity) return;
        for (size_t i = 0; i < count; ++i) samples[(w + i) % Capacity] = input && std::isfinite(input[i]) ? std::clamp(input[i], -1.0f, 1.0f) : 0;
        written.store(w + count, std::memory_order_release);
    }
    bool pop(float* output, size_t count) {
        auto r = read.load(std::memory_order_relaxed), w = written.load(std::memory_order_acquire);
        if (w - r < count) return false;
        for (size_t i = 0; i < count; ++i) output[i] = samples[(r + i) % Capacity];
        read.store(r + count, std::memory_order_release); return true;
    }
} capture;
void audio(ma_device* device, void*, const void* input, ma_uint32 frames) {
    auto* state = static_cast<Capture*>(device->pUserData);
    if (!state->done.load()) state->push(static_cast<const float*>(input), size_t(frames) * 2);
}
void notification(const ma_device_notification* value) {
    auto* state = static_cast<Capture*>(value->pDevice->pUserData);
    if (value->type == ma_device_notification_type_stopped && !state->done.load()) { state->failed = true; state->done = true; }
}
}
int main(int argc, char** argv) {
    if (argc != 2 || (strcmp(argv[1], "--probe") && strcmp(argv[1], "--speaker"))) return 2;
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
    ma_context context;
    if (ma_context_init(nullptr, 0, nullptr, &context) != MA_SUCCESS) { fputs("无法初始化 Windows 系统声音采集\n", stderr); return 3; }
    ma_device_info* outputs = nullptr; ma_uint32 count = 0;
    bool available = ma_context_get_devices(&context, &outputs, &count, nullptr, nullptr) == MA_SUCCESS && count > 0;
    if (!strcmp(argv[1], "--probe")) {
        puts(available ? "{\"speaker\":{\"available\":true,\"deviceId\":\"system-default-output\",\"mode\":\"system-output\",\"reason\":\"\"}}" : "{\"speaker\":{\"available\":false,\"mode\":\"system-output\",\"reason\":\"电脑没有可采集的声音输出设备\"}}");
        ma_context_uninit(&context); return 0;
    }
    if (!available) { ma_context_uninit(&context); return 3; }
    auto config = ma_device_config_init(ma_device_type_loopback);
    config.capture.format = ma_format_f32; config.capture.channels = 2;
    config.sampleRate = 48000; config.dataCallback = audio; config.notificationCallback = notification; config.pUserData = &capture;
    ma_device device;
    if (ma_device_init(&context, &config, &device) != MA_SUCCESS) { fputs("无法采集电脑当前播放的声音，请检查声音设备和系统授权\n", stderr); ma_context_uninit(&context); return 3; }
    if (ma_device_start(&device) != MA_SUCCESS) { ma_device_uninit(&device); ma_context_uninit(&context); return 3; }
    const unsigned char ready[5]{4,0,0,0,0}; fwrite(ready,1,sizeof(ready),stdout); fflush(stdout);
    std::thread([] { while (getchar() != EOF) {} capture.done = true; }).detach();
    std::array<float, 960> block{}; const unsigned char header[5]{2, 0, 15, 0, 0};
    while (!capture.done.load()) {
        if (!capture.pop(block.data(), block.size())) { Sleep(4); continue; }
        if (fwrite(header, 1, sizeof(header), stdout) != sizeof(header) || fwrite(block.data(), 1, sizeof(block), stdout) != sizeof(block) || fflush(stdout)) break;
    }
    capture.done = true; ma_device_uninit(&device); ma_context_uninit(&context);
    if (capture.failed) { fputs("系统声音采集已停止，请重新开启扬声器共享\n", stderr); return 3; }
    return 0;
}
