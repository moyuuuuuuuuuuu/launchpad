#import <Foundation/Foundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreMediaIO/CoreMediaIO.h>
#include <array>
#include <atomic>
#include <thread>
#include <chrono>
#include <vector>
#include <algorithm>
#include <csignal>
#include <cmath>
#include <sys/mman.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <mach/mach_time.h>
#include "free/LoopbackMac.h"

constexpr size_t Samples = 65536, FrameBytes = 1280 * 720 * 4;
struct PCM {
    std::array<float, Samples> data{};
    std::atomic<uint64_t> written{0}, read{0};
    void push(const float* p, size_t n) {
        const auto w = written.load(std::memory_order_relaxed), r = read.load(std::memory_order_acquire);
        if (n > Samples || w - r + n > Samples) return;
        for (size_t i=0;i<n;i++) data[(w+i)%Samples]=std::isfinite(p[i])?std::clamp(p[i],-1.0f,1.0f):0;
        written.store(w+n,std::memory_order_release);
    }
    size_t pop(float* p, size_t n, bool partial=true) {
        const auto r=read.load(std::memory_order_relaxed), w=written.load(std::memory_order_acquire);
        if (!partial && w-r<n) return 0;
        const size_t count=std::min<uint64_t>(n,w-r);
        for(size_t i=0;i<count;i++)p[i]=data[(r+i)%Samples];
        std::fill(p+count,p+n,0); read.store(r+count,std::memory_order_release); return count;
    }
};
static AudioDeviceID device(NSString* uid) {
    AudioDeviceID result=0; UInt32 size=sizeof(result); CFStringRef value=(__bridge CFStringRef)uid;
    AudioObjectPropertyAddress prop={kAudioHardwarePropertyTranslateUIDToDevice,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    AudioObjectGetPropertyData(kAudioObjectSystemObject,&prop,sizeof(value),&value,&size,&result); return result;
}
static bool cameraInstalled() {
    CMIOObjectPropertyAddress p={kCMIOHardwarePropertyDevices,kCMIOObjectPropertyScopeGlobal,kCMIOObjectPropertyElementMain};
    UInt32 size=0;if(CMIOObjectGetPropertyDataSize(kCMIOObjectSystemObject,&p,0,nullptr,&size)!=noErr)return false;
    std::vector<CMIODeviceID> ids(size/sizeof(CMIODeviceID));
    if(CMIOObjectGetPropertyData(kCMIOObjectSystemObject,&p,0,nullptr,size,&size,ids.data())!=noErr)return false;
    for(auto id:ids){CFStringRef uid=nullptr;UInt32 n=sizeof(uid);CMIOObjectPropertyAddress q={kCMIODevicePropertyDeviceUID,kCMIOObjectPropertyScopeGlobal,kCMIOObjectPropertyElementMain};if(CMIOObjectGetPropertyData(id,&q,0,nullptr,n,&n,&uid)==noErr&&uid){bool match=CFEqual(uid,CFSTR("com.moyuu.launchpad.av.camera"));CFRelease(uid);if(match)return true;}}
    return false;
}
static NSString* cameraPath() {
    NSURL* url=[[NSFileManager defaultManager] containerURLForSecurityApplicationGroupIdentifier:@"group.com.moyuu.launchpad.camera"];
    return url ? [[url URLByAppendingPathComponent:@"camera-frames.bin"] path] : nil;
}
struct Header { uint32_t magic,width,height,stride; uint64_t sequence,timestamp; uint8_t padding[32]; };
static_assert(sizeof(Header)==64);
class Camera {
    int fd=-1; void* memory=MAP_FAILED;
public:
    bool openFile(const char* name) {
        NSString* expected=cameraPath(); if(!expected || ![expected isEqualToString:@(name)])return false;
        fd=open(name,O_RDWR|O_CREAT|O_NOFOLLOW,0600);if(fd<0)return false;
        struct stat st{};if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=getuid())return false;
        if(ftruncate(fd,64+FrameBytes))return false;
        memory=mmap(nullptr,64+FrameBytes,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0);if(memory==MAP_FAILED)return false;
        memset(memory,0,64+FrameBytes);auto* h=static_cast<Header*>(memory);h->magic=0x4C504356;h->width=1280;h->height=720;h->stride=5120;return true;
    }
    void frame(const uint8_t* rgba) {
        if(memory==MAP_FAILED)return;auto* h=static_cast<Header*>(memory);auto* bgra=static_cast<uint8_t*>(memory)+64;
        __atomic_fetch_add(&h->sequence,1,__ATOMIC_SEQ_CST);
        for(size_t i=0;i<FrameBytes;i+=4){bgra[i]=rgba[i+2];bgra[i+1]=rgba[i+1];bgra[i+2]=rgba[i];bgra[i+3]=255;}
        mach_timebase_info_data_t timebase{};mach_timebase_info(&timebase);h->timestamp=mach_absolute_time()*timebase.numer/timebase.denom;
        __atomic_fetch_add(&h->sequence,1,__ATOMIC_SEQ_CST);
    }
    ~Camera(){if(memory!=MAP_FAILED){auto* h=static_cast<Header*>(memory);__atomic_fetch_add(&h->sequence,1,__ATOMIC_SEQ_CST);h->timestamp=0;memset(static_cast<uint8_t*>(memory)+64,0,FrameBytes);__atomic_fetch_add(&h->sequence,1,__ATOMIC_SEQ_CST);munmap(memory,64+FrameBytes);}if(fd>=0)close(fd);}
};
static void outputCallback(void* p,AudioQueueRef q,AudioQueueBufferRef b){static_cast<PCM*>(p)->pop(static_cast<float*>(b->mAudioData),1024);b->mAudioDataByteSize=4096;AudioQueueEnqueueBuffer(q,b,0,nullptr);}
static void inputCallback(void* p,AudioQueueRef q,AudioQueueBufferRef b,const AudioTimeStamp*,UInt32,const AudioStreamPacketDescription*){static_cast<PCM*>(p)->push(static_cast<float*>(b->mAudioData),b->mAudioDataByteSize/4);AudioQueueEnqueueBuffer(q,b,0,nullptr);}
static AudioQueueRef queue(bool input,PCM* pcm,NSString* uid){
    if(!device(uid))return nullptr;
    AudioStreamBasicDescription format={48000,kAudioFormatLinearPCM,kAudioFormatFlagIsFloat|kAudioFormatFlagIsPacked|kAudioFormatFlagsNativeEndian,8,1,8,2,32,0};
    AudioQueueRef q=nullptr;OSStatus result=input?AudioQueueNewInput(&format,inputCallback,pcm,nullptr,kCFRunLoopCommonModes,0,&q):AudioQueueNewOutput(&format,outputCallback,pcm,nullptr,kCFRunLoopCommonModes,0,&q);
    if(result!=noErr)return nullptr;CFStringRef value=(__bridge CFStringRef)uid;
    if(AudioQueueSetProperty(q,kAudioQueueProperty_CurrentDevice,&value,sizeof(value))!=noErr){AudioQueueDispose(q,true);return nullptr;}
    for(int i=0;i<3;i++){AudioQueueBufferRef b=nullptr;if(AudioQueueAllocateBuffer(q,4096,&b)!=noErr){AudioQueueDispose(q,true);return nullptr;}if(input)AudioQueueEnqueueBuffer(q,b,0,nullptr);else outputCallback(pcm,q,b);}
    if(AudioQueueStart(q,nullptr)!=noErr){AudioQueueDispose(q,true);return nullptr;}return q;
}
static bool readAll(void* data,size_t size){auto* p=static_cast<uint8_t*>(data);while(size){ssize_t n=read(STDIN_FILENO,p,size);if(n<0&&errno==EINTR)continue;if(n<=0)return false;p+=n;size-=n;}return true;}
static bool writeAll(const void* data,size_t size){const auto* p=static_cast<const uint8_t*>(data);while(size){ssize_t n=write(STDOUT_FILENO,p,size);if(n<0&&errno==EINTR)continue;if(n<=0)return false;p+=n;size-=n;}return true;}
int main(int argc,char** argv){@autoreleasepool{
    signal(SIGPIPE,SIG_IGN);
    NSString* mic=@"com.moyuu.launchpad.av.microphone",*feed=@"com.moyuu.launchpad.av.microphone.feed",*speaker=@"com.moyuu.launchpad.av.speaker",*monitor=@"com.moyuu.launchpad.av.speaker.monitor";
    if(argc==2&&!strcmp(argv[1],"--probe")){
        bool m=device(mic)&&device(feed),s=device(speaker)&&device(monitor),c=cameraInstalled()&&cameraPath();
        NSDictionary* result=@{@"microphone":@{@"available":@(m),@"reason":m?@"":@"请安装启动台虚拟音频驱动",@"deviceId":mic},@"speaker":@{@"available":@(s),@"reason":s?@"":@"请安装启动台虚拟音频驱动",@"deviceId":speaker},@"camera":@{@"available":@(c),@"reason":c?@"":@"请安装并允许启动台相机扩展",@"framePath":cameraPath()?:@"",@"deviceId":@"com.moyuu.launchpad.av.camera"}};
        NSMutableDictionary* report=[result mutableCopy]; report[@"speaker"]=FreeSpeaker::capabilities();
        NSData* data=[NSJSONSerialization dataWithJSONObject:report options:0 error:nil];fwrite(data.bytes,1,data.length,stdout);return 0;
    }
    if(argc==2&&!strcmp(argv[1],"--speaker-test-signal"))return FreeSpeaker::run(true);
    const bool micMode=argc==2&&!strcmp(argv[1],"--microphone"),speakerMode=argc==2&&!strcmp(argv[1],"--speaker"),cameraMode=argc==3&&!strcmp(argv[1],"--camera");
    if(!micMode&&!speakerMode&&!cameraMode)return 2;
    if(speakerMode)return FreeSpeaker::run();
    PCM pcm; Camera camera;
    AudioQueueRef q=micMode?queue(false,&pcm,feed):speakerMode?queue(true,&pcm,monitor):nullptr;
    if((!cameraMode&&!q)||(cameraMode&&!camera.openFile(argv[2]))){fputs("无法打开启动台虚拟设备，请检查安装及系统授权\n",stderr);return 3;}
    std::atomic<bool> done{false};std::thread writer;
    if(speakerMode)writer=std::thread([&]{std::array<float,960> block{};while(!done.load()){if(pcm.pop(block.data(),block.size(),false)){uint8_t header[5]={2,0,15,0,0};if(!writeAll(header,5)||!writeAll(block.data(),3840)){done=true;break;}}else std::this_thread::sleep_for(std::chrono::milliseconds(4));}});
    uint8_t header[5];
    while(!done.load()&&readAll(header,5)){
        const uint32_t n=uint32_t(header[1])|(uint32_t(header[2])<<8)|(uint32_t(header[3])<<16)|(uint32_t(header[4])<<24);
        if(!((micMode&&header[0]==1&&n>0&&n<=16384&&n%8==0)||(cameraMode&&header[0]==3&&n==FrameBytes)))break;
        std::vector<uint8_t> bytes(n);if(!readAll(bytes.data(),n))break;
        if(micMode)pcm.push(reinterpret_cast<float*>(bytes.data()),n/4);else camera.frame(bytes.data());
    }
    done=true;if(q)AudioQueueDispose(q,true);if(writer.joinable())writer.join();return 0;
}}
