// Application identity includes launch time so a reused PID cannot select a new app.
#import <ApplicationServices/ApplicationServices.h>
#include <libproc.h>
#include <sys/proc_info.h>

static NSArray *taskWindows(NSRunningApplication *app) {
    if (!AXIsProcessTrusted()) return nil;
    AXUIElementRef application = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(application, 0.15);
    CFTypeRef windows = NULL;
    AXError error = AXUIElementCopyAttributeValue(application, kAXWindowsAttribute, &windows);
    CFRelease(application);
    if (error != kAXErrorSuccess || !windows) return nil;
    if (CFGetTypeID(windows) != CFArrayGetTypeID()) { CFRelease(windows); return nil; }
    return CFBridgingRelease(windows);
}
static NSDictionary *taskWindowState(NSRunningApplication *app) {
    if (!AXIsProcessTrusted()) return @{@"canMinimize": @NO, @"minimized": @NO, @"minimizeReason": @"最小化需要辅助功能权限，请在电脑控制端检查权限设置"};
    NSArray *windows = taskWindows(app);
    NSInteger count = 0, minimized = 0;
    for (id item in windows) {
        AXUIElementRef window = (__bridge AXUIElementRef)item;
        Boolean settable = false;
        if (AXUIElementIsAttributeSettable(window, kAXMinimizedAttribute, &settable) != kAXErrorSuccess || !settable) continue;
        CFTypeRef value = NULL;
        if (AXUIElementCopyAttributeValue(window, kAXMinimizedAttribute, &value) != kAXErrorSuccess || !value) continue;
        if (CFGetTypeID(value) == CFBooleanGetTypeID()) { count++; if (CFBooleanGetValue(value)) minimized++; }
        CFRelease(value);
    }
    return @{@"canMinimize": @(count > 0), @"minimized": @(count > 0 && count == minimized), @"restored": @(count > 0 && minimized == 0),
        @"minimizeReason": count ? @"" : @"此应用当前没有可最小化的窗口，或窗口处于全屏状态"};
}
static NSString *taskSetMinimized(NSRunningApplication *app, BOOL minimized) {
    if (!AXIsProcessTrusted()) return @"最小化需要辅助功能权限，请在电脑控制端检查权限设置";
    NSArray *windows = taskWindows(app);
    NSInteger changed = 0, failures = 0;
    for (id item in windows) {
        AXUIElementRef window = (__bridge AXUIElementRef)item;
        Boolean settable = false;
        if (AXUIElementIsAttributeSettable(window, kAXMinimizedAttribute, &settable) != kAXErrorSuccess || !settable) continue;
        AXError error = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute, minimized ? kCFBooleanTrue : kCFBooleanFalse);
        if (error == kAXErrorSuccess) changed++; else failures++;
    }
    if (failures) return @"部分窗口未接受操作，请在电脑上检查后重试";
    if (!changed) return @"此应用当前没有可操作的窗口，或窗口处于全屏状态";
    // AX requests can return before the application has applied their state.
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:1.0];
    do {
        if ([taskWindowState(app)[minimized ? @"minimized" : @"restored"] boolValue]) return nil;
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    } while (deadline.timeIntervalSinceNow > 0);
    return @"窗口尚未完成操作，请稍后刷新检查";
}

static NSString *taskStart(NSRunningApplication *app) {
    struct proc_bsdinfo info = {0};
    if (proc_pidinfo(app.processIdentifier, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info))
        return [NSString stringWithFormat:@"%llu.%06llu", (unsigned long long)info.pbi_start_tvsec, (unsigned long long)info.pbi_start_tvusec];
    return app.launchDate ? [NSString stringWithFormat:@"%.6f", app.launchDate.timeIntervalSince1970] : @"";
}
static BOOL taskCanQuit(NSRunningApplication *app) {
    NSString *identifier = app.bundleIdentifier ?: @"";
    return app.activationPolicy == NSApplicationActivationPolicyRegular &&
        ![identifier isEqualToString:@"com.apple.finder"] &&
        ![identifier hasPrefix:@"com.moyuu.launchpad"] &&
        ![app.localizedName hasPrefix:@"启动台"];
}
static NSString *taskIcon(NSRunningApplication *app) {
    NSImage *image = app.icon;
    if (!image) return @"";
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:80 pixelsHigh:80 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    if (!bitmap) return @"";
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
    [image drawInRect:NSMakeRect(0, 0, 80, 80) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
    [NSGraphicsContext restoreGraphicsState];
    NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return data ? [@"data:image/png;base64," stringByAppendingString:[data base64EncodedStringWithOptions:0]] : @"";
}
static NSArray *taskSnapshot(void) {
    NSMutableArray *apps = [NSMutableArray array];
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.terminated || app.activationPolicy != NSApplicationActivationPolicyRegular || !app.bundleURL.path || !taskStart(app).length) continue;
        NSMutableDictionary *entry = [@{@"pid": @(app.processIdentifier), @"startedAt": taskStart(app),
            @"target": app.bundleURL.path, @"name": app.localizedName ?: app.bundleURL.lastPathComponent,
            @"active": @(app.active), @"canQuit": @(taskCanQuit(app)), @"iconData": taskIcon(app)} mutableCopy];
        [entry addEntriesFromDictionary:taskWindowState(app)];
        [apps addObject:entry];
    }
    return apps;
}
static NSDictionary *taskControl(NSString *command, NSString *pidText, NSString *startedAt, NSString *target) {
    NSScanner *scanner = [NSScanner scannerWithString:pidText];
    int pid = 0;
    if (![scanner scanInt:&pid] || !scanner.isAtEnd || pid <= 0) return @{@"error": @"应用标识无效"};
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (!app || app.terminated || ![taskStart(app) isEqualToString:startedAt] || ![app.bundleURL.path isEqualToString:target] || app.activationPolicy != NSApplicationActivationPolicyRegular)
        return @{@"error": @"应用已退出或重新启动，请刷新列表"};
    if ([command isEqualToString:@"task-activate"]) {
        if ([taskWindowState(app)[@"canMinimize"] boolValue]) {
            NSString *error = taskSetMinimized(app, NO);
            if (error) return @{@"error": error};
        }
        [app unhide];
        BOOL accepted = [app activateWithOptions:NSApplicationActivateIgnoringOtherApps | NSApplicationActivateAllWindows];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:0.75];
        while (accepted && !app.active && deadline.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        return app.active ? @{@"status": @"activated"} : @{@"error": @"无法切换到应用，请在电脑上检查"};
    }
    if ([command isEqualToString:@"task-minimize"]) {
        NSString *error = taskSetMinimized(app, YES);
        return error ? @{@"error": error} : @{@"status": @"minimized"};
    }
    if (![command isEqualToString:@"task-quit"]) return @{@"error": @"应用操作无效"};
    if (!taskCanQuit(app)) return @{@"error": @"此应用需要在电脑上退出"};
    if (![app terminate]) return @{@"error": @"应用未接受退出请求，请在电脑上检查"};
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:1.5];
    while (!app.terminated && deadline.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    }
    return @{@"status": app.terminated ? @"exited" : @"pending"};
}
