#include <aspl/Driver.hpp>
#include <mach/mach_time.h>
#include <array>
#include <atomic>
#include <algorithm>
#include <cstring>
#include <limits>

namespace {
constexpr size_t Capacity = 32768; // interleaved stereo samples, 341 ms
struct Ring {
    std::array<std::atomic<float>, Capacity> samples{};
    std::atomic<uint64_t> written{0}, lastTime{0};
    mach_timebase_info_data_t timebase{};
    Ring() { mach_timebase_info(&timebase); }
};
struct Reader : aspl::Client {
    uint64_t cursor = UINT64_MAX;
    explicit Reader(const aspl::ClientInfo& info) : aspl::Client(info) {}
};
class Loopback : public aspl::ControlRequestHandler, public aspl::IORequestHandler {
    std::shared_ptr<Ring> ring;
public:
    Loopback() : ring(std::make_shared<Ring>()) {}
    std::shared_ptr<aspl::Client> OnAddClient(const aspl::ClientInfo& info) override { return std::make_shared<Reader>(info); }
    void OnWriteMixedOutput(const std::shared_ptr<aspl::Stream>&, Float64, Float64, const void* bytes, UInt32 size) override {
        const auto* input = static_cast<const float*>(bytes);
        const auto count = size / sizeof(float);
        uint64_t position = ring->written.load(std::memory_order_relaxed);
        for (size_t i = 0; i < count; ++i) ring->samples[(position + i) % Capacity].store(input[i], std::memory_order_relaxed);
        ring->lastTime.store(mach_absolute_time(), std::memory_order_relaxed);
        ring->written.store(position + count, std::memory_order_release);
    }
    void OnReadClientInput(const std::shared_ptr<aspl::Client>& client, const std::shared_ptr<aspl::Stream>&, Float64, Float64, void* bytes, UInt32 size) override {
        auto reader = std::static_pointer_cast<Reader>(client);
        auto* output = static_cast<float*>(bytes);
        const size_t count = size / sizeof(float);
        const uint64_t end = ring->written.load(std::memory_order_acquire);
        const auto last = ring->lastTime.load(std::memory_order_relaxed);
        const auto age = (mach_absolute_time() - last) * ring->timebase.numer / ring->timebase.denom;
        if (!last || age > 200000000ULL || reader->cursor == UINT64_MAX) { reader->cursor = end; std::memset(bytes, 0, size); return; }
        if (end < reader->cursor || end - reader->cursor > Capacity / 2) reader->cursor = end > 2048 ? end - 2048 : 0;
        const auto available = std::min<uint64_t>(count, end - reader->cursor);
        for (size_t i = 0; i < available; ++i) output[i] = ring->samples[(reader->cursor + i) % Capacity].load(std::memory_order_relaxed);
        std::fill(output + available, output + count, 0.0f);
        reader->cursor += available;
    }
};
std::shared_ptr<aspl::Driver> createDriver() {
    auto context = std::make_shared<aspl::Context>();
    auto plugin = std::make_shared<aspl::Plugin>(context);
    auto microphone = std::make_shared<Loopback>(), speaker = std::make_shared<Loopback>();
    auto add = [&](const char* uid, const char* name, aspl::Direction direction, bool hidden, std::shared_ptr<Loopback> handler) {
        aspl::DeviceParameters deviceParams;
        deviceParams.Name = name; deviceParams.Manufacturer = "启动台";
        deviceParams.DeviceUID = uid; deviceParams.ModelUID = "com.moyuu.launchpad.av";
        deviceParams.SampleRate = 48000; deviceParams.ChannelCount = 2;
        deviceParams.CanBeDefault = !hidden; deviceParams.CanBeDefaultForSystemSounds = !hidden && direction == aspl::Direction::Output;
        auto device = std::make_shared<aspl::Device>(context, deviceParams);
        device->SetIsHidden(hidden);
        aspl::StreamParameters streamParams; streamParams.Direction = direction;
        streamParams.Format = {48000, kAudioFormatLinearPCM, kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked | kAudioFormatFlagsNativeEndian, 8, 1, 8, 2, 32, 0};
        device->AddStreamWithControlsAsync(streamParams);
        device->SetIOHandler(handler); device->SetControlHandler(handler); plugin->AddDevice(device);
    };
    add("com.moyuu.launchpad.av.microphone", "启动台 · 平板麦克风", aspl::Direction::Input, false, microphone);
    add("com.moyuu.launchpad.av.microphone.feed", "启动台音频桥接（输入）", aspl::Direction::Output, true, microphone);
    add("com.moyuu.launchpad.av.speaker", "启动台 · 平板扬声器", aspl::Direction::Output, false, speaker);
    add("com.moyuu.launchpad.av.speaker.monitor", "启动台音频桥接（输出）", aspl::Direction::Input, true, speaker);
    return std::make_shared<aspl::Driver>(context, plugin);
}
}
extern "C" void* LaunchpadAudioEntry(CFAllocatorRef, CFUUIDRef type) {
    if (!CFEqual(type, kAudioServerPlugInTypeUUID)) return nullptr;
    static auto driver = createDriver(); return driver->GetReference();
}
