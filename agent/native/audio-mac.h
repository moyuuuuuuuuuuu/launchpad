#import <CoreAudio/CoreAudio.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
static AudioObjectPropertyAddress prop(AudioObjectPropertySelector selector, AudioObjectPropertyScope scope) { return (AudioObjectPropertyAddress){selector,scope,kAudioObjectPropertyElementMain}; }
static AudioDeviceID defaultDevice(BOOL input) {
    AudioDeviceID device=0; UInt32 size=sizeof(device); AudioObjectPropertyAddress p=prop(input?kAudioHardwarePropertyDefaultInputDevice:kAudioHardwarePropertyDefaultOutputDevice,kAudioObjectPropertyScopeGlobal);
    AudioObjectGetPropertyData(kAudioObjectSystemObject,&p,0,NULL,&size,&device); return device;
}
static NSString *deviceString(AudioDeviceID device, AudioObjectPropertySelector selector) {
    CFStringRef value=NULL; UInt32 size=sizeof(value); AudioObjectPropertyAddress p=prop(selector,kAudioObjectPropertyScopeGlobal);
    if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,&value)!=noErr || !value)return @"";
    return CFBridgingRelease(value);
}
static BOOL channelSupport(AudioDeviceID device,BOOL input) {
    AudioObjectPropertyAddress p=prop(kAudioDevicePropertyStreamConfiguration,input?kAudioDevicePropertyScopeInput:kAudioDevicePropertyScopeOutput); UInt32 size=0;
    if(AudioObjectGetPropertyDataSize(device,&p,0,NULL,&size)!=noErr || !size)return NO;
    AudioBufferList *list=malloc(size); BOOL supported=NO;
    if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,list)==noErr)for(UInt32 i=0;i<list->mNumberBuffers;i++)if(list->mBuffers[i].mNumberChannels>0)supported=YES;
    free(list);return supported;
}
static NSMutableArray *audioDevices(BOOL input) {
    NSMutableArray *result=[NSMutableArray array]; AudioObjectPropertyAddress p=prop(kAudioHardwarePropertyDevices,kAudioObjectPropertyScopeGlobal); UInt32 size=0;
    if(AudioObjectGetPropertyDataSize(kAudioObjectSystemObject,&p,0,NULL,&size)!=noErr)return result;
    AudioDeviceID *devices=malloc(size);AudioDeviceID selected=defaultDevice(input);
    if(AudioObjectGetPropertyData(kAudioObjectSystemObject,&p,0,NULL,&size,devices)==noErr)for(UInt32 i=0;i<size/sizeof(AudioDeviceID);i++) {
        AudioDeviceID device=devices[i];if(!channelSupport(device,input))continue;
        NSString *uid=deviceString(device,kAudioDevicePropertyDeviceUID);if(!uid.length)continue;
        if([uid hasPrefix:@"com.moyuu.launchpad.av."] && ([uid hasSuffix:@".feed"] || [uid hasSuffix:@".monitor"]))continue;
        if([uid hasPrefix:@"com.moyuu.launchpad.av."] && ([uid hasSuffix:@".feed"] || [uid hasSuffix:@".monitor"]))continue;
        [result addObject:@{@"id":uid,@"name":deviceString(device,kAudioObjectPropertyName),@"selected":@(device==selected)}];
    }free(devices);return result;
}
// Use native mute where supported; otherwise mute all controllable input volume elements and remember each value.
static NSString *micStatePath(void) { NSString *dir=[NSProcessInfo.processInfo.environment objectForKey:@"LAUNCHPAD_DATA_DIR"] ?: [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/LaunchpadAgent"]; [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil];return [dir stringByAppendingPathComponent:@"microphone-levels.plist"]; }
static NSArray *micElements(AudioDeviceID device, AudioObjectPropertySelector selector) {
    NSMutableArray *elements=[NSMutableArray array];for(UInt32 i=0;i<=32;i++){AudioObjectPropertyAddress p=prop(selector,kAudioDevicePropertyScopeInput);p.mElement=i;Boolean writable=false;if(AudioObjectHasProperty(device,&p)&&AudioObjectIsPropertySettable(device,&p,&writable)==noErr&&writable){if(i==0)return @[@0];[elements addObject:@(i)];}}return elements;
}
static NSArray *virtualMicMuteControls(AudioDeviceID device) {
    if(![deviceString(device,kAudioDevicePropertyDeviceUID) isEqualToString:@"com.moyuu.launchpad.av.microphone"])return @[];
    AudioObjectPropertyAddress p=prop(kAudioObjectPropertyControlList,kAudioObjectPropertyScopeGlobal);UInt32 size=0;
    if(AudioObjectGetPropertyDataSize(device,&p,0,NULL,&size)!=noErr || !size)return @[];
    AudioObjectID *objects=malloc(size);NSMutableArray *result=[NSMutableArray array];
    if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,objects)==noErr)for(UInt32 i=0;i<size/sizeof(AudioObjectID);i++) {
        AudioClassID cls=0;UInt32 n=sizeof(cls);p=prop(kAudioObjectPropertyClass,kAudioObjectPropertyScopeGlobal);
        if(AudioObjectGetPropertyData(objects[i],&p,0,NULL,&n,&cls)!=noErr || cls!=kAudioMuteControlClassID)continue;
        AudioObjectPropertyScope scope=0;n=sizeof(scope);p=prop(kAudioControlPropertyScope,kAudioObjectPropertyScopeGlobal);
        if(AudioObjectGetPropertyData(objects[i],&p,0,NULL,&n,&scope)==noErr && scope==kAudioObjectPropertyScopeInput)[result addObject:@(objects[i])];
    }
    free(objects);return result;
}
static NSDictionary *micStatus(void) {
    AudioDeviceID virtualDevice=defaultDevice(YES);NSArray *controls=virtualMicMuteControls(virtualDevice);
    if(controls.count){BOOL muted=YES;for(NSNumber *object in controls){UInt32 value=0,size=sizeof(value);AudioObjectPropertyAddress p=prop(kAudioBooleanControlPropertyValue,kAudioObjectPropertyScopeGlobal);if(AudioObjectGetPropertyData(object.unsignedIntValue,&p,0,NULL,&size,&value)!=noErr || !value)muted=NO;}return @{@"available":@YES,@"muted":@(muted),@"deviceId":deviceString(virtualDevice,kAudioDevicePropertyDeviceUID)};}
    AudioDeviceID device=defaultDevice(YES);BOOL muted=NO;NSArray *elements=micElements(device,kAudioDevicePropertyMute);BOOL available=elements.count>0;
    if(available){muted=YES;for(NSNumber *e in elements){UInt32 value=0,size=sizeof(value);AudioObjectPropertyAddress p=prop(kAudioDevicePropertyMute,kAudioDevicePropertyScopeInput);p.mElement=e.unsignedIntValue;if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,&value)!=noErr||!value)muted=NO;}}
    else { elements=micElements(device,kAudioDevicePropertyVolumeScalar);available=elements.count>0;muted=available;for(NSNumber *e in elements){Float32 value=1;UInt32 size=sizeof(value);AudioObjectPropertyAddress p=prop(kAudioDevicePropertyVolumeScalar,kAudioDevicePropertyScopeInput);p.mElement=e.unsignedIntValue;if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,&value)!=noErr||value>0.0001)muted=NO;} }
    return @{@"available":@(available),@"muted":@(muted),@"deviceId":deviceString(device,kAudioDevicePropertyDeviceUID)};
}
static BOOL setMicMuted(BOOL muted) {
    NSArray *controls=virtualMicMuteControls(defaultDevice(YES));
    if(controls.count){for(NSNumber *object in controls){UInt32 value=muted;AudioObjectPropertyAddress p=prop(kAudioBooleanControlPropertyValue,kAudioObjectPropertyScopeGlobal);if(AudioObjectSetPropertyData(object.unsignedIntValue,&p,0,NULL,sizeof(value),&value)!=noErr)return NO;}return YES;}
    AudioDeviceID device=defaultDevice(YES);NSArray *elements=micElements(device,kAudioDevicePropertyMute);
    if(elements.count){for(NSNumber *e in elements){AudioObjectPropertyAddress p=prop(kAudioDevicePropertyMute,kAudioDevicePropertyScopeInput);p.mElement=e.unsignedIntValue;UInt32 v=muted;if(AudioObjectSetPropertyData(device,&p,0,NULL,sizeof(v),&v)!=noErr)return NO;}return YES;}
    elements=micElements(device,kAudioDevicePropertyVolumeScalar);if(!elements.count)return NO;
    NSString *uid=deviceString(device,kAudioDevicePropertyDeviceUID);NSMutableDictionary *saved=[NSMutableDictionary dictionaryWithContentsOfFile:micStatePath()] ?: [NSMutableDictionary dictionary];
    NSMutableDictionary *levels=[saved[uid] mutableCopy] ?: [NSMutableDictionary dictionary];
    // Persist before lowering gain so an interrupted helper can restore the original input levels.
    if(muted){BOOL wasMuted=[micStatus()[@"muted"] boolValue];if(!wasMuted){for(NSNumber *e in elements){Float32 v=0;UInt32 size=sizeof(v);AudioObjectPropertyAddress p=prop(kAudioDevicePropertyVolumeScalar,kAudioDevicePropertyScopeInput);p.mElement=e.unsignedIntValue;if(AudioObjectGetPropertyData(device,&p,0,NULL,&size,&v)==noErr)levels[e.stringValue]=@(v);}} saved[uid]=levels;if(![saved writeToFile:micStatePath() atomically:YES])return NO;chmod(micStatePath().fileSystemRepresentation,0600);}
    for(NSNumber *e in elements){Float32 v=muted?0:(levels[e.stringValue]?[levels[e.stringValue] floatValue]:0.5);AudioObjectPropertyAddress p=prop(kAudioDevicePropertyVolumeScalar,kAudioDevicePropertyScopeInput);p.mElement=e.unsignedIntValue;if(AudioObjectSetPropertyData(device,&p,0,NULL,sizeof(v),&v)!=noErr)return NO;}
    return YES;
}
static NSDictionary *audioSnapshot(void) {return @{@"outputs":audioDevices(NO),@"inputs":audioDevices(YES),@"microphone":micStatus()};}
static BOOL selectAudio(BOOL input,NSString *uid) {
    if([uid hasPrefix:@"com.moyuu.launchpad.av."] && ([uid hasSuffix:@".feed"] || [uid hasSuffix:@".monitor"]))return NO;
    AudioObjectPropertyAddress p=prop(kAudioHardwarePropertyDevices,kAudioObjectPropertyScopeGlobal);UInt32 size=0;AudioObjectGetPropertyDataSize(kAudioObjectSystemObject,&p,0,NULL,&size);AudioDeviceID *devices=malloc(size);BOOL ok=NO;
    if(AudioObjectGetPropertyData(kAudioObjectSystemObject,&p,0,NULL,&size,devices)==noErr)for(UInt32 i=0;i<size/sizeof(AudioDeviceID);i++)if([deviceString(devices[i],kAudioDevicePropertyDeviceUID) isEqualToString:uid]&&channelSupport(devices[i],input)){AudioDeviceID device=devices[i];p=prop(input?kAudioHardwarePropertyDefaultInputDevice:kAudioHardwarePropertyDefaultOutputDevice,kAudioObjectPropertyScopeGlobal);ok=AudioObjectSetPropertyData(kAudioObjectSystemObject,&p,0,NULL,sizeof(device),&device)==noErr;break;}
    free(devices);return ok;
}
