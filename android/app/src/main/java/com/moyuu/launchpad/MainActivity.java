package com.moyuu.launchpad;

import android.app.Activity;
import android.content.Intent;
import android.content.ClipboardManager;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.pm.ResolveInfo;
import android.content.pm.ApplicationInfo;
import java.io.OutputStream;
import android.content.ActivityNotFoundException;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.JsPromptResult;
import android.webkit.ValueCallback;
import android.app.AlertDialog;
import android.widget.EditText;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Map;
import java.util.HashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

public class MainActivity extends Activity {
    private static final String ORIGIN = "launchpad.local";
    private static final String KEY_ALIAS = "launchpad-local-state";
    private WebView web;
    private volatile boolean foreground;
    private volatile long licenseEpoch;
    private boolean keepAwake = true;
    private float brightness = -1;
    private ValueCallback<Uri[]> fileCallback;
    private static final int PICK_MEDIA = 21, SAVE_TRANSFER = 22, INSTALL_UPDATE = 23;
    private Uri pendingInstallUri;
    private boolean pickingTransfer;
    private String pendingSaveId, pendingSaveData;
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private ComputerDiscovery discovery;
    private TransferShelf transferShelf;
    private final LicenseIdentity licenseIdentity = new LicenseIdentity();
    private LicenseClient licenseClient;
    private ReleaseClient releaseClient;
    private LocalStateStore localState;
    private boolean recoveryPrompt;
    private java.io.File pendingShelfFile;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        licenseClient = new LicenseClient(this);
        releaseClient = new ReleaseClient(this);
        localState = new LocalStateStore(getPreferences(MODE_PRIVATE),this::key,new java.io.File(getNoBackupFilesDir(),"state-checkpoints-v1"));
        try { transferShelf=new TransferShelf(getFilesDir()); } catch(Exception error) { throw new IllegalStateException(error); }
        web = new WebView(this);
        discovery = new ComputerDiscovery(this, this::callback);
        web.setBackgroundColor(Color.rgb(12, 12, 14));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.addJavascriptInterface(new NativeBridge(), "LaunchpadNative");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !"https".equals(request.getUrl().getScheme()) || !ORIGIN.equals(request.getUrl().getHost());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!ORIGIN.equals(uri.getHost()) || !"https".equals(uri.getScheme())) return response(403, "text/plain", "Blocked");
                String file = uri.getPath();
                if (file == null || file.equals("/")) file = "/index.html";
                if (file.contains("..") || file.contains("\\")) return response(403, "text/plain", "Blocked");
                try {
                    String mime = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
                    Map<String,String> headers = new HashMap<>();
                    headers.put("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'none'; object-src 'none'; frame-src 'none'");
                    headers.put("X-Content-Type-Options", "nosniff");
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, getAssets().open(file.substring(1)));
                } catch (Exception exception) { return response(404, "text/plain", "Not found"); }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT); intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] types = params.getAcceptTypes();
                pickingTransfer = types.length == 0 || types[0].isEmpty() || types[0].equals("*/*");
                if (!pickingTransfer) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
                try { startActivityForResult(intent, PICK_MEDIA); }
                catch (ActivityNotFoundException error) { fileCallback.onReceiveValue(null); fileCallback = null; }
                return true;
            }
            @Override public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                EditText input = new EditText(MainActivity.this); input.setSingleLine(true); input.setText(defaultValue);
                new AlertDialog.Builder(MainActivity.this).setTitle(message).setView(input)
                    .setPositiveButton("保存", (dialog, which) -> result.confirm(input.getText().toString()))
                    .setNegativeButton("取消", (dialog, which) -> result.cancel()).setOnCancelListener(dialog -> result.cancel()).show();
                return true;
            }
        });
        setContentView(web);
        fullscreen(); applyScreen();
        web.loadUrl("https://" + ORIGIN + "/index.html");
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if(requestCode==INSTALL_UPDATE){if(pendingInstallUri!=null){revokeUriPermission(pendingInstallUri,Intent.FLAG_GRANT_READ_URI_PERMISSION);pendingInstallUri=null;}return;}
        if (requestCode == SAVE_TRANSFER && pendingSaveId != null) {
            final String id = pendingSaveId, encoded = pendingSaveData; final java.io.File savedShelf=pendingShelfFile; pendingShelfFile=null; pendingSaveId = null; pendingSaveData = null;
            final Uri destination = resultCode == RESULT_OK && data != null ? data.getData() : null;
            if (destination == null) { callback(id,null,"已取消保存"); return; }
            io.execute(() -> { try { try (OutputStream output = getContentResolver().openOutputStream(destination,"wt")) {
                if (output == null) throw new Exception("无法打开保存位置");
                if(savedShelf!=null){try(InputStream input=new java.io.FileInputStream(savedShelf)){byte[] chunk=new byte[512*1024];int count;while((count=input.read(chunk))!=-1)output.write(chunk,0,count);}}
                else {byte[] bytes = Base64.decode(encoded,Base64.NO_WRAP);
                    if (bytes.length > 20*1024*1024) throw new Exception("文件超过 20 MB");
                    output.write(bytes);}
            } callback(id,"{\"ok\":true}",null);
            } catch (Exception error) { callback(id,null,"保存失败："+error.getMessage()); } }); return;
        }
        if (requestCode != PICK_MEDIA || fileCallback == null) return;
        Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
        if (uri != null) {
            try {
                String mime = "content".equals(uri.getScheme()) ? getContentResolver().getType(uri) : null;
                if (!pickingTransfer && (mime == null || !(mime.startsWith("image/") || mime.equals("video/mp4") || mime.equals("video/webm")))) uri = null;
            } catch (SecurityException error) { uri = null; }
        }
        fileCallback.onReceiveValue(uri == null ? null : new Uri[]{uri}); fileCallback = null; pickingTransfer = false;
    }

    private WebResourceResponse response(int code, String mime, String value) {
        return new WebResourceResponse(mime, "UTF-8", code, code == 403 ? "Forbidden" : "Not found", new HashMap<>(), new ByteArrayInputStream(value.getBytes(StandardCharsets.UTF_8)));
    }
    private void fullscreen() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }
    private void applyScreen() {
        if (keepAwake) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowManager.LayoutParams params = getWindow().getAttributes(); params.screenBrightness = brightness; getWindow().setAttributes(params);
    }
    @Override protected void onResume() { super.onResume(); licenseEpoch++; foreground=true; if (web != null) { web.onResume(); web.evaluateJavascript("window.launchpadResume && window.launchpadResume()",null); fullscreen(); applyScreen(); } }
    @Override protected void onPause() { foreground=false; licenseEpoch++; if(releaseClient!=null)releaseClient.cancel(); if(web!=null)web.evaluateJavascript("window.launchpadSuspend && window.launchpadSuspend()",null); if(transferShelf!=null)io.execute(()->transferShelf.purgeIncomplete()); super.onPause(); if (discovery != null) discovery.stop(); if (web != null) web.onPause(); getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); }
    @Override public void onWindowFocusChanged(boolean focused) { super.onWindowFocusChanged(focused); if (focused) fullscreen(); }
    @Override public void onConfigurationChanged(Configuration configuration) { super.onConfigurationChanged(configuration); }
    @Override public void onBackPressed() { web.evaluateJavascript("window.launchpadBack && window.launchpadBack()", null); }
    @Override protected void onDestroy() { if (releaseClient != null) releaseClient.cancel(); if (discovery != null) discovery.stop(); if (fileCallback != null) fileCallback.onReceiveValue(null); fileCallback = null; pendingSaveId=null; pendingSaveData=null; io.shutdownNow(); if (web != null) { web.removeJavascriptInterface("LaunchpadNative"); web.destroy(); } super.onDestroy(); }

    private synchronized SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey)store.getKey(KEY_ALIAS, null);
        if (!create) throw new Exception("本机配置密钥不可用，原数据已保留");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    private void callback(String id, String json, String error) {
        String script = "window.NativeTransport.resolve(" + JSONObject.quote(id) + "," + (json == null ? "null" : json) + "," + (error == null ? "null" : JSONObject.quote(error)) + ")";
        runOnUiThread(() -> { if (!isFinishing() && web != null) web.evaluateJavascript(script, null); });
    }
    public class NativeBridge {
        @JavascriptInterface public void wakeOnLan(String id, String json) {
            final long ticket = licenseEpoch;
            io.execute(() -> {
                try {
                    if (!foreground || ticket != licenseEpoch) throw new Exception("请返回启动台后手动发送唤醒请求");
                    if (json == null || json.length() > 2048) throw new Exception("网络唤醒参数无效");
                    JSONObject input = new JSONObject(json);
                    Object rawPort = input.opt("port");
                    if (!(rawPort instanceof Number) || ((Number)rawPort).doubleValue() != ((Number)rawPort).intValue()) throw new Exception("唤醒端口无效");
                    int sent = WakeOnLan.send(input.getString("mac"), input.optString("broadcast", "auto"), ((Number)rawPort).intValue(), () -> foreground && ticket == licenseEpoch);
                    callback(id, new JSONObject().put("sent", true).put("packets", sent).put("confirmedOnline", false).toString(), null);
                } catch (Exception error) { callback(id, null, error.getMessage()); }
            });
        }
        @JavascriptInterface public void licenseAccount(String id,String operation,String json) {
            final long ticket=licenseEpoch;
            io.execute(()->{try{
                if(!foreground||ticket!=licenseEpoch)throw new Exception("应用状态已改变，请重新操作账户");
                if(json==null||json.getBytes(StandardCharsets.UTF_8).length>270000)throw new Exception("账户操作参数过大");
                callback(id,licenseClient.execute(operation,new JSONObject(json)).toString(),null);
            }catch(Exception error){callback(id,null,"授权账户操作未完成，请检查网络、系统时间与安全存储后重试；原有授权未删除");}});
        }
        @JavascriptInterface public void releaseCatalog(String id,String operation,String json) {
            final long ticket=licenseEpoch;
            if("cancel".equals(operation)){releaseClient.cancel();callback(id,"{\"ok\":true}",null);return;}
            final long releaseTicket=releaseClient.epoch(),deadline=SystemClock.elapsedRealtime()+("download".equals(operation)?30L*60*1000:20000);
            io.execute(()->{try{
                if(!foreground||ticket!=licenseEpoch||json==null||json.getBytes(StandardCharsets.UTF_8).length>270000)throw new Exception("请返回启动台后查看版本");
                java.util.function.BooleanSupplier permitted=()->foreground&&ticket==licenseEpoch&&releaseTicket==releaseClient.epoch()&&SystemClock.elapsedRealtime()<deadline;
                JSONObject input=new JSONObject(json);
                if("install".equals(operation)||"installSettings".equals(operation)){
                    if(input.length()!=1||!input.has("id")||!releaseClient.directInstaller())throw new Exception("此安装渠道不使用直接安装");String downloadId=input.getString("id");releaseClient.prepared(downloadId,permitted);
                    if("install".equals(operation)&&!getPackageManager().canRequestPackageInstalls()){callback(id,"{\"needsPermission\":true,\"installed\":false}",null);return;}
                    if("install".equals(operation)){
                        releaseClient.installFile(downloadId,permitted);
                        JSONObject current=releaseClient.config(),prepared=releaseClient.prepared(downloadId,permitted);
                        try{localState.checkpoint(current.getString("version"),current.getLong("build"),prepared.getString("version"),prepared.getLong("build"));}
                        catch(Exception error){callback(id,null,"安装前配置检查点未确认保存，已停止安装；请检查本机存储和密钥，原配置已保留");return;}
                    }
                    runOnUiThread(()->{try{
                        if(!permitted.getAsBoolean())throw new Exception("安装操作已暂停或超时，请重新确认");
                        if("installSettings".equals(operation)){startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName())));callback(id,"{\"openedSettings\":true,\"installed\":false}",null);return;}
                        if(!getPackageManager().canRequestPackageInstalls())throw new Exception("请先在系统设置中允许此来源");
                        Uri uri=new Uri.Builder().scheme("content").authority(getPackageName()+".release-packages").appendPath("packages").appendPath(downloadId).build();Intent install=new Intent(Intent.ACTION_INSTALL_PACKAGE).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_RETURN_RESULT,true);
                        java.util.List<ResolveInfo> handlers=getPackageManager().queryIntentActivities(install,android.content.pm.PackageManager.MATCH_DEFAULT_ONLY|android.content.pm.PackageManager.MATCH_SYSTEM_ONLY);if(handlers.isEmpty())throw new Exception("系统没有可用的安装确认页面，请通过原渠道更新");ResolveInfo chosen=handlers.get(0);if((chosen.activityInfo.applicationInfo.flags&(ApplicationInfo.FLAG_SYSTEM|ApplicationInfo.FLAG_UPDATED_SYSTEM_APP))==0)throw new Exception("未找到受信任的系统安装程序");
                        install.setComponent(new ComponentName(chosen.activityInfo.packageName,chosen.activityInfo.name));pendingInstallUri=uri;
                        try{startActivityForResult(install,INSTALL_UPDATE);}catch(Exception error){revokeUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);pendingInstallUri=null;throw error;}
                        callback(id,"{\"handedToSystem\":true,\"installed\":false}",null);
                    }catch(Exception error){callback(id,null,"未提交安装，请检查系统安装权限或重新下载；原应用与配置未删除");}});return;
                }
                JSONObject result=releaseClient.execute(operation,input,permitted,progress->runOnUiThread(()->{if(permitted.getAsBoolean())web.evaluateJavascript("window.dispatchEvent(new CustomEvent('launchpad-release-progress',{detail:"+progress.toString()+"}));",null);}));
                if(!permitted.getAsBoolean())throw new Exception("版本请求已暂停");callback(id,result.toString(),null);
            }catch(Exception error){callback(id,null,"版本目录未确认，请检查网络、系统时间与存储后重试；已有许可和配对未改变");}});
        }
        @JavascriptInterface public void licenseIdentity(String id, String operation, String json) {
            final long ticket = licenseEpoch;
            io.execute(() -> { try {
                if (!foreground || ticket != licenseEpoch) throw new Exception("请返回启动台后验证授权身份");
                JSONObject result;
                if ("public".equals(operation)) result = licenseIdentity.publicIdentity();
                else if ("sign".equals(operation)) result = licenseIdentity.signChallenge(json);
                else throw new Exception("授权身份操作无效");
                callback(id, result.toString(), null);
            } catch (Exception error) { callback(id, null, "无法验证本机授权身份，请检查系统时间并保持设备解锁后重试"); } });
        }
        @JavascriptInterface public void shelf(String id,String op,String json) {
            io.execute(()->{try {
                JSONObject input=new JSONObject(json);
                if(op.equals("export")){
                    final java.io.File source=transferShelf.exportFile(input.getString("id"));final String name=transferShelf.name(input.getString("id"));
                    runOnUiThread(()->{if(pendingSaveId!=null){callback(id,null,"请先完成上一个保存操作");return;}pendingSaveId=id;pendingShelfFile=source;
                        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("application/octet-stream");intent.putExtra(Intent.EXTRA_TITLE,name);
                        try{startActivityForResult(intent,SAVE_TRANSFER);}catch(Exception e){pendingSaveId=null;pendingShelfFile=null;callback(id,null,e.getMessage());}
                    });return;
                }
                if((op.equals("begin")||op.equals("append")||op.equals("finish"))&&!foreground)throw new Exception("启动台进入后台，未完成分片已清理");
                callback(id,transferShelf.execute(op,input),null);
            }catch(Exception e){callback(id,null,e.getMessage());}});
        }

        @JavascriptInterface public void readLocalClipboard(String id) { runOnUiThread(() -> { try {
            ClipboardManager manager = (ClipboardManager)getSystemService(CLIPBOARD_SERVICE);
            CharSequence text = manager.hasPrimaryClip() && manager.getPrimaryClip().getItemCount()>0 ? manager.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this) : "";
            if(text.toString().getBytes(StandardCharsets.UTF_8).length>200000)throw new Exception("本机剪贴板文字过长");
            callback(id,new JSONObject().put("text",text.toString()).toString(),null);
        } catch(Exception error){callback(id,null,error.getMessage());} }); }
        @JavascriptInterface public void writeLocalClipboard(String id,String text) { runOnUiThread(() -> { if(text.getBytes(StandardCharsets.UTF_8).length>200000){callback(id,null,"文字超过 200 KB");return;} ClipboardManager manager=(ClipboardManager)getSystemService(CLIPBOARD_SERVICE);manager.setPrimaryClip(ClipData.newPlainText("启动台",text));callback(id,"{\"ok\":true}",null); }); }
        @JavascriptInterface public void saveFile(String id,String name,String encoded) { runOnUiThread(() -> {
            if(pendingSaveId!=null){callback(id,null,"请先完成上一个文件的保存");return;}
            if(name==null||name.length()>240||name.contains("/")||name.contains("\\")||encoded==null||encoded.length()>27962028){callback(id,null,"文件信息无效或超过 20 MB");return;}
            pendingSaveId=id;pendingSaveData=encoded;
            Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("application/octet-stream");intent.putExtra(Intent.EXTRA_TITLE,name);
            try{startActivityForResult(intent,SAVE_TRANSFER);}catch(ActivityNotFoundException error){pendingSaveId=null;pendingSaveData=null;callback(id,null,"系统未提供文件保存器");}
        }); }

        @JavascriptInterface public void discover(String id) { discovery.discover(id); }
        @JavascriptInterface public String stateStatus() { return localState.status().toString(); }
        @JavascriptInterface public void recoverState() { runOnUiThread(()->{
            if(!foreground||recoveryPrompt)return;recoveryPrompt=true;
            new AlertDialog.Builder(MainActivity.this).setTitle("恢复升级前配置？")
                .setMessage("将恢复最近可读取的安装前配置检查点，包括当时的配对、场景和设置。当前原记录会另行保留。媒体文件和授权不回退，之后新增的配置不会自动合并。")
                .setNegativeButton("取消",(dialog,which)->recoveryPrompt=false)
                .setOnCancelListener(dialog->recoveryPrompt=false)
                .setPositiveButton("恢复",(dialog,which)->io.execute(()->{try{if(!foreground)throw new Exception("请返回应用后恢复");localState.restore();runOnUiThread(()->{recoveryPrompt=false;recreate();});}catch(Exception error){runOnUiThread(()->{recoveryPrompt=false;new AlertDialog.Builder(MainActivity.this).setTitle("暂时无法恢复").setMessage("请检查本机密钥和存储。原配置记录与检查点均已保留，不会重置应用。").setPositiveButton("知道了",null).show();});}})).show();
        }); }
        @JavascriptInterface public String loadState() {
            try { return localState.read(); } catch(Exception error) { throw new IllegalStateException("Local configuration is unavailable; original data retained"); }
        }
        @JavascriptInterface public void saveState(String json) {
            try { localState.write(json); } catch(Exception ignored) { }
        }
        @JavascriptInterface public boolean saveStateConfirmed(String json) {
            try { if(json==null||json.getBytes(StandardCharsets.UTF_8).length>2000000)return false;localState.write(json); return true; } catch(Exception error) { return false; }
        }
        @JavascriptInterface public void backgroundApp() { runOnUiThread(() -> moveTaskToBack(true)); }
        @JavascriptInterface public void setTheme(String theme) { runOnUiThread(() -> { int color = "light".equals(theme) ? Color.rgb(241,242,246) : Color.rgb(12,12,14); web.setBackgroundColor(color); getWindow().setNavigationBarColor(color); getWindow().setStatusBarColor(color); }); }
        @JavascriptInterface public void screenPolicy(boolean awake, String direction, double dim) {
            runOnUiThread(() -> {
                keepAwake = awake;
                brightness = dim < 0 ? -1 : (float)Math.max(.01, Math.min(1, dim));
                int orientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR;
                if ("landscape".equals(direction)) orientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
                if ("portrait".equals(direction)) orientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
                if ("reverseLandscape".equals(direction)) orientation = ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE;
                if ("reversePortrait".equals(direction)) orientation = ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT;
                if (getRequestedOrientation() != orientation) setRequestedOrientation(orientation);
                applyScreen();
            });
        }
        @JavascriptInterface public void request(String id, String method, String address, String token, String body) {
            requestComputer(id, method, address, token, body, null, null);
        }
        @JavascriptInterface public void secureRequest(String id, String method, String address, String token, String body, String publicKey, String hostId) {
            if (publicKey == null || hostId == null) { callback(id, null, "缺少已配对的电脑身份，安全连接未发送"); return; }
            requestComputer(id, method, address, token, body, publicKey, hostId);
        }
        private void requestComputer(String id, String method, String address, String token, String body, String publicKey, String hostId) {
            final long wakeTicket = licenseEpoch;
            io.execute(() -> {
                HttpURLConnection connection = null;
                try {
                    if (address == null || token == null || body == null || token.length() > 1024 || body.getBytes(StandardCharsets.UTF_8).length > 800000) throw new Exception("请求参数无效或过大");
                    URL url = new URL(address);
                    ComputerTLS pin = null;
                    if (publicKey != null) {
                        if (!"https".equals(url.getProtocol()) || publicKey.length() > 4096) throw new Exception("安全连接不能降级为 HTTP");
                        JSONObject jwk = new JSONObject(publicKey);
                        if (!"EC".equals(jwk.optString("kty")) || !"P-256".equals(jwk.optString("crv")) || jwk.has("d")) throw new Exception("电脑公钥无效");
                        pin = new ComputerTLS(hostId, jwk.getString("x"), jwk.getString("y"));
                    } else if (hostId != null || "https".equals(url.getProtocol())) throw new Exception("安全连接需要已配对的电脑公钥，请更新客户端连接方式");
                    if (!(url.getProtocol().equals("http") || url.getProtocol().equals("https")) || url.getUserInfo() != null || url.getRef() != null || !url.getPath().startsWith("/api/")) throw new Exception("电脑地址无效");
                    if (url.getPath().equals("/api/execute") && !foreground) throw new Exception("启动台已进入后台，场景已暂停");
                    if (url.getPath().equals("/api/wake-on-lan") && (!foreground || wakeTicket != licenseEpoch)) throw new Exception("应用状态已改变，请手动重新发起唤醒请求");
                    if (!foreground && method.equals("POST")) {
                        String route = url.getPath();
                        if (route.equals("/api/scene-jobs") || route.equals("/api/scene-grants")) throw new Exception("启动台已进入后台，新任务未提交");
                        if (route.matches("/api/scene-jobs/[a-f0-9]{32}")) {
                            String operation = new JSONObject(body.isEmpty() ? "{}" : body).optString("action");
                            if (operation.equals("resume") || operation.equals("retry") || operation.equals("skip")) throw new Exception("启动台已进入后台，继续操作未提交");
                        }
                    }
                    String host = url.getHost();
                    if (!host.equals("localhost") && !host.matches("[0-9.]+")) throw new Exception("请使用电脑的局域网 IPv4 地址");
                    InetAddress ip = InetAddress.getByName(host);
                    if (!(ip.isSiteLocalAddress() || ip.isLoopbackAddress() || ip.isLinkLocalAddress())) throw new Exception("当前版本仅连接局域网内的电脑");
                    if (!(method.equals("GET") || method.equals("POST") || method.equals("DELETE"))) throw new Exception("请求方法无效");
                    connection = (HttpURLConnection)url.openConnection(); connection.setInstanceFollowRedirects(false);
                    if (pin != null) pin.configure((javax.net.ssl.HttpsURLConnection)connection);
                    boolean fileCheck=url.getPath().endsWith("/finish")||url.getPath().endsWith("/prefix")||(url.getPath().equals("/api/files")&&method.equals("POST"));
                    if(url.getPath().equals("/api/file-mesh/relay")&&!body.isEmpty()){String operation=new JSONObject(body).optString("op");fileCheck=operation.equals("begin")||operation.equals("finish");}
                    boolean fileProbe=url.getPath().equals("/api/info")&&url.getQuery()!=null&&url.getQuery().startsWith("challenge=");
                    connection.setConnectTimeout(fileProbe?1500:6000); connection.setReadTimeout(fileProbe?2000:fileCheck?300000:url.getPath().equals("/api/execute")?30000:20000); connection.setRequestMethod(method);
                    connection.setRequestProperty("Accept", "application/json");
                    if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
                    if (!body.isEmpty()) { connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "application/json"); try (var out = connection.getOutputStream()) { if (url.getPath().equals("/api/wake-on-lan") && (!foreground || wakeTicket != licenseEpoch)) throw new Exception("应用状态已改变，唤醒请求未提交"); out.write(body.getBytes(StandardCharsets.UTF_8)); } }
                    int status = connection.getResponseCode();
                    InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                    if (input == null) throw new Exception("电脑返回了空响应");
                    ByteArrayOutputStream output = new ByteArrayOutputStream(); byte[] buffer = new byte[4096]; int count;
                    try (input) { while ((count = input.read(buffer)) != -1) { output.write(buffer,0,count); if (output.size() > 4000000) throw new Exception("电脑响应过大"); } }
                    String json = output.toString("UTF-8"); JSONObject data = new JSONObject(json);
                    if (status < 200 || status >= 300) throw new Exception(data.optString("error", "电脑拒绝了操作"));
                    callback(id, data.toString(), null);
                } catch (Exception exception) { callback(id, null, exception.getMessage() == null ? "连接失败" : exception.getMessage()); }
                finally { if (connection != null) connection.disconnect(); }
            });
        }
    }
}
