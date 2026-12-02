#import <AppKit/AppKit.h>
@interface TaskFixtureDelegate : NSObject <NSApplicationDelegate>
@property(strong) NSWindow *window;
@end
@implementation TaskFixtureDelegate
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(100, 100, 340, 140) styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
    self.window.releasedWhenClosed = NO;
    self.window.title = @"应用控制验证窗口（仅测试）";
    NSTextField *label = [NSTextField labelWithString:@"临时测试窗口，不包含用户数据"];
    label.frame = NSMakeRect(30, 55, 290, 24);
    [self.window.contentView addSubview:label];
    [self.window orderBack:nil];
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    return [NSProcessInfo.processInfo.arguments containsObject:@"--refuse-quit"] ? NSTerminateCancel : NSTerminateNow;
}
@end
int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        TaskFixtureDelegate *delegate = [TaskFixtureDelegate new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
