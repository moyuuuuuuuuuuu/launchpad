// SPDX-License-Identifier: Apache-2.0
// A private Core Audio tap; no HAL driver, physical microphone or video capture.
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#include <cstdio>
#include <cstring>

namespace FreeSpeaker {
constexpr size_t Capacity = 32768;
constexpr OSStatus NoData = 'noda';
struct State {
    std::array<float, Capacity> data{};
    std::array<float, 8192> input{};
    std::atomic<uint64_t> written{0}, read{0};
    std::atomic<bool> done{false}, reconfigure{false}, invalid{false};
    void push(const float* left, const float* right, size_t frames, bool interleaved) {
        const auto w = written.load(std::memory_order_relaxed), r = read.load(std::memory_order_acquire);
        if (frames * 2 > Capacity || w - r + frames * 2 > Capacity) return;
        for (size_t i = 0; i < frames; i++) {
            float a = left[i * (interleaved ? 2 : 1)], b = interleaved ? left[i * 2 + 1] : right[i];
            data[(w + i * 2) % Capacity] = std::isfinite(a) ? std::clamp(a, -1.f, 1.f) : 0;
            data[(w + i * 2 + 1) % Capacity] = std::isfinite(b) ? std::clamp(b, -1.f, 1.f) : 0;
        }
        written.store(w + frames * 2, std::memory_order_release);
    }
    UInt32 pop(UInt32 requested) {
        auto r = read.load(std::memory_order_relaxed), w = written.load(std::memory_order_acquire);
        UInt32 frames = static_cast<UInt32>(std::min<uint64_t>({requested, (w-r)/2, input.size()/2}));
        for (size_t i=0; i<size_t(frames)*2; i++) input[i] = data[(r+i)%Capacity];
        read.store(r+frames*2,std::memory_order_release); return frames;
    }
} state;
static OSStatus supply(AudioConverterRef, UInt32* packets, AudioBufferList* buffers, AudioStreamPacketDescription**, void* context) {
    auto* s = static_cast<State*>(context); *packets = s->pop(*packets);
    buffers->mNumberBuffers = 1; buffers->mBuffers[0] = {2, *packets * 8, s->input.data()};
    return *packets ? noErr : NoData;
}
static OSStatus receive(AudioDeviceID, const AudioTimeStamp*, const AudioBufferList* input, const AudioTimeStamp*, AudioBufferList*, const AudioTimeStamp*, void* context) {
    auto* s = static_cast<State*>(context);
    if (!input || !input->mNumberBuffers || s->done) return noErr;
    auto& first = input->mBuffers[0];
    if (first.mNumberChannels == 2 && first.mData && first.mDataByteSize % 8 == 0)
        s->push(static_cast<const float*>(first.mData), nullptr, first.mDataByteSize / 8, true);
    else if (input->mNumberBuffers == 2 && first.mNumberChannels == 1 && input->mBuffers[1].mNumberChannels == 1 && first.mData && input->mBuffers[1].mData && first.mDataByteSize == input->mBuffers[1].mDataByteSize && first.mDataByteSize % 4 == 0)
        s->push(static_cast<const float*>(first.mData), static_cast<const float*>(input->mBuffers[1].mData), first.mDataByteSize / 4, false);
    else s->invalid = true;
    return noErr;
}
static OSStatus changed(AudioObjectID, UInt32, const AudioObjectPropertyAddress[], void* context) { static_cast<State*>(context)->reconfigure = true; return noErr; }
struct API_AVAILABLE(macos(14.2)) Tap {
    AudioObjectID tap = 0; AudioDeviceID aggregate = 0; AudioDeviceIOProcID proc = nullptr;
    AudioConverterRef converter = nullptr; bool listening = false, started = false;
    AudioObjectPropertyAddress formatProperty{kAudioTapPropertyFormat,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    bool open(bool synthetic) {
        AudioStreamBasicDescription input{44100,kAudioFormatLinearPCM,kAudioFormatFlagIsFloat|kAudioFormatFlagIsPacked|kAudioFormatFlagsNativeEndian,8,1,8,2,32,0};
        if (!synthetic) {
            CATapDescription* description = [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:@[]];
            description.name = @"启动台声音共享"; description.privateTap = YES; description.muteBehavior = CATapUnmuted;
            if (AudioHardwareCreateProcessTap(description,&tap) != noErr) return false;
            UInt32 size=sizeof(input); if (AudioObjectGetPropertyData(tap,&formatProperty,0,nullptr,&size,&input) != noErr) return false;
            if (input.mFormatID != kAudioFormatLinearPCM || input.mBitsPerChannel != 32 || input.mChannelsPerFrame != 2 || !(input.mFormatFlags & kAudioFormatFlagIsFloat)) return false;
            NSDictionary* settings = @{@kAudioAggregateDeviceNameKey:@"启动台声音采集", @kAudioAggregateDeviceUIDKey:NSUUID.UUID.UUIDString, @kAudioAggregateDeviceIsPrivateKey:@YES, @kAudioAggregateDeviceTapAutoStartKey:@YES, @kAudioAggregateDeviceTapListKey:@[@{@kAudioSubTapUIDKey:description.UUID.UUIDString,@kAudioSubTapDriftCompensationKey:@YES}]};
            if (AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)settings,&aggregate) != noErr) return false;
            listening = AudioObjectAddPropertyListener(tap,&formatProperty,changed,&state) == noErr;
        }
        input.mFormatFlags &= ~kAudioFormatFlagIsNonInterleaved; input.mBytesPerPacket = input.mBytesPerFrame = 8;
        AudioStreamBasicDescription output{48000,kAudioFormatLinearPCM,kAudioFormatFlagIsFloat|kAudioFormatFlagIsPacked|kAudioFormatFlagsNativeEndian,8,1,8,2,32,0};
        if (AudioConverterNew(&input,&output,&converter) != noErr) return false;
        if (synthetic) return true;
        if (AudioDeviceCreateIOProcID(aggregate,receive,&state,&proc) != noErr) return false;
        started = AudioDeviceStart(aggregate,proc) == noErr; return started;
    }
    ~Tap() {
        if (started) AudioDeviceStop(aggregate,proc);
        if (proc) AudioDeviceDestroyIOProcID(aggregate,proc);
        if (listening) AudioObjectRemovePropertyListener(tap,&formatProperty,changed,&state);
        if (aggregate) AudioHardwareDestroyAggregateDevice(aggregate);
        if (tap) AudioHardwareDestroyProcessTap(tap);
        if (converter) AudioConverterDispose(converter);
    }
};
static NSDictionary* capabilities() {
    bool available=false;
    if (@available(macOS 14.2,*)) {
        AudioDeviceID output=0; UInt32 size=sizeof(output); AudioObjectPropertyAddress p{kAudioHardwarePropertyDefaultOutputDevice,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
        available=AudioObjectGetPropertyData(kAudioObjectSystemObject,&p,0,nullptr,&size,&output)==noErr && output;
    }
    return @{@"available":@(available),@"deviceId":@"system-default-output",@"mode":@"system-output",@"reason":available?@"":@"电脑需要 macOS 14.2 或更新版本及可用的声音输出设备"};
}
static int run(bool synthetic=false) {
    if (@available(macOS 14.2,*)) {
        state.done=false;
        // Parent closes stdin immediately on disable or host switch.
        std::thread([]{ while(getchar()!=EOF){} state.done=true; }).detach();
        std::thread generator;
        if(synthetic) generator=std::thread([]{ std::array<float,882> signal{}; uint64_t frame=0; while(!state.done){for(size_t i=0;i<441;i++){float v=std::sin(double(frame+i)*2*3.141592653589793*440/44100)*.1;signal[i*2]=signal[i*2+1]=v;}frame+=441;state.push(signal.data(),nullptr,441,true);std::this_thread::sleep_for(std::chrono::milliseconds(10));} });
        int result=0;
        do {
            state.reconfigure=false; state.invalid=false; state.read=state.written.load();
            Tap tap;
            if(!tap.open(synthetic)){ fputs("无法采集系统声音，请在系统设置中允许启动台录制系统音频\n",stderr); result=3; break; }
            const uint8_t ready[5]{4,0,0,0,0}; fwrite(ready,1,sizeof(ready),stdout);fflush(stdout);
            std::array<float,960> output{};
            while(!state.done && !state.reconfigure && !state.invalid) {
                UInt32 frames=480; AudioBufferList data{1,{{2,sizeof(output),output.data()}}};
                OSStatus error=AudioConverterFillComplexBuffer(tap.converter,supply,&state,&frames,&data,nullptr);
                if(error!=noErr && error!=NoData){result=3;break;}
                if(frames){ uint32_t bytes=frames*8; uint8_t header[5]{2};memcpy(header+1,&bytes,4);if(fwrite(header,1,5,stdout)!=5 || fwrite(output.data(),1,bytes,stdout)!=bytes || fflush(stdout)){state.done=true;break;} }
                else std::this_thread::sleep_for(std::chrono::milliseconds(4));
            }
            if(state.invalid){fputs("系统声音格式暂不支持共享\n",stderr);result=3;}
            if(result)break;
        } while(!state.done);
        state.done=true; if(generator.joinable())generator.join(); return result;
    }
    fputs("系统声音共享需要 macOS 14.2 或更新版本\n",stderr);return 3;
}
}
