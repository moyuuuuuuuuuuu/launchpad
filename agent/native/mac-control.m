#import <AppKit/AppKit.h>
#include <dlfcn.h>
#include <stdio.h>

static void json(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
}
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *command = argc > 1 ? @(argv[1]) : @"";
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
