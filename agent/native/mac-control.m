#import <AppKit/AppKit.h>
#include <dlfcn.h>
#include <stdio.h>
#include <sys/stat.h>
#import "audio-mac.h"
#import "switcher-mac.h"
#import "tasks-mac.h"

static void json(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
}
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *command = argc > 1 ? @(argv[1]) : @"";
        if ([command isEqualToString:@"task-list"]) { json(@{@"protocol": @1, @"apps": taskSnapshot()}); return 0; }
        if (([command isEqualToString:@"task-activate"] || [command isEqualToString:@"task-minimize"] || [command isEqualToString:@"task-quit"]) && argc == 5) {
            json(taskControl(command, @(argv[2]), @(argv[3]), @(argv[4]))); return 0;
        }
        if ([command isEqualToString:@"switcher"]) return switchWorker();
        if ([command isEqualToString:@"audio-devices"]) { json(audioSnapshot());return 0; }
        if ([command isEqualToString:@"audio-select"] && argc==4) { if(!selectAudio([@(argv[2]) isEqualToString:@"input"],@(argv[3]))){fputs("无法切换音频设备，请确认设备仍已连接\n",stderr);return 2;}json(audioSnapshot());return 0; }
        if ([command isEqualToString:@"mic-mute"] && argc==3) {if(!setMicMuted([@(argv[2]) isEqualToString:@"true"])){fputs("当前麦克风不支持系统静音，请检查设备控制软件\n",stderr);return 2;}json(micStatus());return 0;}
        if ([command isEqualToString:@"clipboard-read"]) {json(@{@"text":[NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString] ?: @""});return 0;}
        if ([command isEqualToString:@"clipboard-write"]) {NSData *data=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];NSString *text=[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];if(!text||data.length>200000)return 2;[NSPasteboard.generalPasteboard clearContents];[NSPasteboard.generalPasteboard setString:text forType:NSPasteboardTypeString];json(@{@"ok":@YES});return 0;}
        if ([command isEqualToString:@"wake-display-worker"]) {
            IOPMAssertionID assertion = kIOPMNullAssertionID;
            char line[256];
            while (fgets(line, sizeof(line), stdin)) {
                @autoreleasepool {
                    NSData *data = [@(line) dataUsingEncoding:NSUTF8StringEncoding];
                    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    if (![request isKindOfClass:NSDictionary.class] || ![request[@"id"] isKindOfClass:NSNumber.class]) break;
                    // Re-arm the same assertion only on an explicit wake request.
                    // Its system timeout still follows the user's display settings.
                    IOReturn code = IOPMAssertionDeclareUserActivity(CFSTR("Launchpad wake display"), kIOPMUserActiveLocal, &assertion);
                    json(code == kIOReturnSuccess ? @{@"id":request[@"id"], @"ok":@YES} : @{@"id":request[@"id"], @"error":@"Mac 屏幕唤醒失败"});
                    fflush(stdout);
                }
            }
            if (assertion != kIOPMNullAssertionID) IOPMAssertionRelease(assertion);
            return 0;
        }
        if ([command isEqualToString:@"lock"] || [command isEqualToString:@"check-lock"]) {
            void *framework = dlopen("/System/Library/PrivateFrameworks/login.framework/login", RTLD_LAZY);
            void (*lockScreen)(void) = framework ? dlsym(framework, "SACLockScreenImmediate") : NULL;
            if ([command isEqualToString:@"check-lock"]) { json(@{@"available": @(lockScreen != NULL)}); return 0; }
            if (!lockScreen) { fputs("此 macOS 版本不支持直接锁屏，请更新控制端或允许辅助功能后重试。\n", stderr); return 2; }
            lockScreen();
            json(@{@"ok": @YES}); return 0;
        }
        if ([command isEqualToString:@"running"]) {
            NSMutableArray *paths = [NSMutableArray array];
            for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
                if (app.bundleURL.path) [paths addObject:app.bundleURL.path];
            }
            json(@{@"paths": paths}); return 0;
        }
        if ([command isEqualToString:@"state"] && argc > 2) {
            NSBundle *bundle = [NSBundle bundleWithURL:[NSURL fileURLWithPath:@(argv[2])]];
            NSString *identifier = bundle.bundleIdentifier;
            json(@{@"running": @((identifier != nil) && [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier].count > 0)});
            return 0;
        }
        fputs("未知操作\n", stderr); return 2;
    }
}
