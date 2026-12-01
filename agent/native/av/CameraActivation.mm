#import <Foundation/Foundation.h>
#import <SystemExtensions/SystemExtensions.h>
#include <node_api.h>
@interface LPActivation : NSObject <OSSystemExtensionRequestDelegate>
@property(nonatomic,assign) napi_env environment;
@property(nonatomic,assign) napi_deferred deferred;
@property(nonatomic,assign) BOOL settled;
@end
static NSMutableArray<LPActivation*>* pending;
@implementation LPActivation
- (void)finish:(BOOL)approval reboot:(BOOL)reboot error:(NSString*)error {
    if(self.settled)return;self.settled=YES;napi_env env=self.environment;napi_handle_scope scope;napi_open_handle_scope(env,&scope);
    napi_value result,value;napi_create_object(env,&result);
    if(error){napi_create_string_utf8(env,error.UTF8String,NAPI_AUTO_LENGTH,&value);napi_create_error(env,nullptr,value,&result);napi_reject_deferred(env,self.deferred,result);}
    else{napi_get_boolean(env,approval,&value);napi_set_named_property(env,result,"requiresApproval",value);napi_get_boolean(env,reboot,&value);napi_set_named_property(env,result,"rebootRequired",value);napi_resolve_deferred(env,self.deferred,result);}
    napi_close_handle_scope(env,scope);
}
- (void)requestNeedsUserApproval:(OSSystemExtensionRequest*)request {[self finish:YES reboot:NO error:nil];}
- (void)request:(OSSystemExtensionRequest*)request didFinishWithResult:(OSSystemExtensionRequestResult)result {[self finish:NO reboot:result==OSSystemExtensionRequestWillCompleteAfterReboot error:nil];[pending removeObject:self];}
- (void)request:(OSSystemExtensionRequest*)request didFailWithError:(NSError*)error {[self finish:NO reboot:NO error:error.localizedDescription];[pending removeObject:self];}
- (OSSystemExtensionReplacementAction)request:(OSSystemExtensionRequest*)request actionForReplacingExtension:(OSSystemExtensionProperties*)existing withExtension:(OSSystemExtensionProperties*)extension {return OSSystemExtensionReplacementActionReplace;}
@end
static napi_value activate(napi_env env,napi_callback_info info){
    napi_value promise;napi_deferred deferred;napi_create_promise(env,&deferred,&promise);
    LPActivation* delegate=[LPActivation new];delegate.environment=env;delegate.deferred=deferred;
    if(!pending)pending=[NSMutableArray array];[pending addObject:delegate];
    dispatch_async(dispatch_get_main_queue(),^{OSSystemExtensionRequest* request=[OSSystemExtensionRequest activationRequestForExtension:@"com.moyuu.launchpad.camera-extension" queue:dispatch_get_main_queue()];request.delegate=delegate;[[OSSystemExtensionManager sharedManager] submitRequest:request];});return promise;
}
static napi_value initialize(napi_env env,napi_value exports){napi_value fn;napi_create_function(env,"activate",NAPI_AUTO_LENGTH,activate,nullptr,&fn);napi_set_named_property(env,exports,"activate",fn);return exports;}
NAPI_MODULE(NODE_GYP_MODULE_NAME,initialize)
