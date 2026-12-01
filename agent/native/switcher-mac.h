#import <ApplicationServices/ApplicationServices.h>
#include <sys/select.h>
#include <unistd.h>
static void switchKey(CGKeyCode key,BOOL down,CGEventFlags flags){CGEventRef event=CGEventCreateKeyboardEvent(NULL,key,down);CGEventSetFlags(event,flags);CGEventPost(kCGHIDEventTap,event);CFRelease(event);}
static void switchTap(CGKeyCode key,CGEventFlags flags){switchKey(key,YES,flags);switchKey(key,NO,flags);}
static int switchWorker(void){
    BOOL held=NO;char line[2048];
    @try {
        while(YES){fd_set reads;FD_ZERO(&reads);FD_SET(STDIN_FILENO,&reads);struct timeval timeout={10,0};if(select(STDIN_FILENO+1,&reads,NULL,NULL,&timeout)<=0)break;if(!fgets(line,sizeof(line),stdin))break;
            @autoreleasepool {NSData *data=[[@(line) stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] dataUsingEncoding:NSUTF8StringEncoding];NSDictionary *request=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];if(![request isKindOfClass:NSDictionary.class])break;NSString *command=request[@"command"],*error=nil;
                if([command isEqualToString:@"begin"]){if(held)error=@"切换会话已经开始";else if([CFBridgingRelease(CGSessionCopyCurrentDictionary())[@"CGSSessionScreenIsLocked"] boolValue])error=@"请先在电脑上解锁，再切换应用";else if(!CGPreflightPostEventAccess())error=@"请在系统设置的辅助功能中允许启动台控制端，再重新打开控制端";else if(CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState)&(kCGEventFlagMaskCommand|kCGEventFlagMaskAlternate|kCGEventFlagMaskControl|kCGEventFlagMaskShift))error=@"请先松开电脑键盘上的修饰键";else{held=YES;switchKey(55,YES,kCGEventFlagMaskCommand);switchTap(48,kCGEventFlagMaskCommand);}}
                else if([command isEqualToString:@"step"]){if(!held)error=@"切换会话已结束";else{NSInteger delta=[request[@"delta"] integerValue];if(delta==0||labs(delta)>5)error=@"切换步数无效";else for(NSInteger i=0;i<labs(delta);i++)switchTap(48,kCGEventFlagMaskCommand|(delta<0?kCGEventFlagMaskShift:0));}}
                else if([command isEqualToString:@"commit"]||[command isEqualToString:@"cancel"]){if(held){if([command isEqualToString:@"cancel"])switchTap(53,kCGEventFlagMaskCommand);switchKey(55,NO,0);held=NO;}}
                else if(![command isEqualToString:@"ping"])error=@"未知切换操作";
                NSDictionary *reply=error?@{@"id":request[@"id"] ?: @0,@"error":error}:@{@"id":request[@"id"] ?: @0,@"ok":@YES};NSData *out=[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];fwrite(out.bytes,1,out.length,stdout);fputc('\n',stdout);fflush(stdout);
                if(error||[command isEqualToString:@"cancel"]||[command isEqualToString:@"commit"])break;
            }
        }
    }@finally{if(held){switchTap(53,kCGEventFlagMaskCommand);switchKey(55,NO,0);}}
    return 0;
}
