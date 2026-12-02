package com.moyuu.launchpad;

import android.app.Activity;
import android.content.Intent;
import android.content.ClipboardManager;
import android.content.ClipData;
import java.io.OutputStream;
import android.content.ActivityNotFoundException;
import android.os.Bundle;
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
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {
    private static final String ORIGIN = "launchpad.local";
    private static final String KEY_ALIAS = "launchpad-local-state";
    private WebView web;
    private volatile boolean foreground;
    private boolean keepAwake = true;
    private float brightness = -1;
    private ValueCallback<Uri[]> fileCallback;
    private static final int PICK_MEDIA = 21, SAVE_TRANSFER = 22;
    private boolean pickingTransfer;
    private String pendingSaveId, pendingSaveData;
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private ComputerDiscovery discovery;
    private TransferShelf transferShelf;
    private java.io.File pendingShelfFile;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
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
        if (requestCode == SAVE_TRANSFER && pendingSaveId != null) {
            final String id = pendingSaveId, encoded = pendingSaveData; final java.io.File savedShelf=pendingShelfFile; pendingShelfFile=null; pendingSaveId = null; pendingSaveData = null;
            final Uri destination = resultCode == RESULT_OK && data != null ? data.getData() : null;
            if (destination == null) { callback(id,null,"已取消保存"); return; }
            io.execute(() -> { try (OutputStream output = getContentResolver().openOutputStream(destination,"wt")) {
                if (output == null) throw new Exception("无法打开保存位置");
                if(savedShelf!=null){try(InputStream input=new java.io.FileInputStream(savedShelf)){byte[] chunk=new byte[512*1024];int count;while((count=input.read(chunk))!=-1)output.write(chunk,0,count);}callback(id,"{\"ok\":true}",null);return;}
                byte[] bytes = Base64.decode(encoded,Base64.NO_WRAP);
                if (bytes.length > 20*1024*1024) throw new Exception("文件超过 20 MB");
                output.write(bytes); callback(id,"{\"ok\":true}",null);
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
    @Override protected void onResume() { super.onResume(); foreground=true; if (web != null) { web.onResume(); web.evaluateJavascript("window.launchpadResume && window.launchpadResume()",null); fullscreen(); applyScreen(); } }
    @Override protected void onPause() { foreground=false; if(web!=null)web.evaluateJavascript("window.launchpadSuspend && window.launchpadSuspend()",null); if(transferShelf!=null)io.execute(()->transferShelf.purgeIncomplete()); super.onPause(); if (discovery != null) discovery.stop(); if (web != null) web.onPause(); getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); }
    @Override public void onWindowFocusChanged(boolean focused) { super.onWindowFocusChanged(focused); if (focused) fullscreen(); }
    @Override public void onConfigurationChanged(Configuration configuration) { super.onConfigurationChanged(configuration); }
    @Override public void onBackPressed() { web.evaluateJavascript("window.launchpadBack && window.launchpadBack()", null); }
    @Override protected void onDestroy() { if (discovery != null) discovery.stop(); if (fileCallback != null) fileCallback.onReceiveValue(null); fileCallback = null; pendingSaveId=null; pendingSaveData=null; io.shutdownNow(); if (web != null) { web.removeJavascriptInterface("LaunchpadNative"); web.destroy(); } super.onDestroy(); }

    private synchronized SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey)store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    private void callback(String id, String json, String error) {
        String script = "window.NativeTransport.resolve(" + JSONObject.quote(id) + "," + (json == null ? "null" : json) + "," + (error == null ? "null" : JSONObject.quote(error)) + ")";
        runOnUiThread(() -> { if (!isFinishing() && web != null) web.evaluateJavascript(script, null); });
    }
    public class NativeBridge {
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
        @JavascriptInterface public String loadState() {
            String saved = getPreferences(MODE_PRIVATE).getString("encryptedState", "");
            if (saved.isEmpty()) return "{}";
            try {
                String[] parts = saved.split(":"); Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
            } catch (Exception exception) { return "{}"; }
        }
        @JavascriptInterface public void saveState(String json) {
            if (json.length() > 2000000) return;
            try {
                new JSONObject(json); Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key());
                String data = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(json.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
                getPreferences(MODE_PRIVATE).edit().putString("encryptedState", data).apply();
            } catch (Exception ignored) { }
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
            io.execute(() -> {
                HttpURLConnection connection = null;
                try {
                    URL url = new URL(address);
                    if (!(url.getProtocol().equals("http") || url.getProtocol().equals("https")) || url.getUserInfo() != null || !url.getPath().startsWith("/api/")) throw new Exception("电脑地址无效");
                    if (url.getPath().equals("/api/execute") && !foreground) throw new Exception("启动台已进入后台，场景已暂停");
                    String host = url.getHost();
                    if (!host.equals("localhost") && !host.matches("[0-9.]+")) throw new Exception("请使用电脑的局域网 IPv4 地址");
                    InetAddress ip = InetAddress.getByName(host);
                    if (!(ip.isSiteLocalAddress() || ip.isLoopbackAddress() || ip.isLinkLocalAddress())) throw new Exception("当前版本仅连接局域网内的电脑");
                    if (!(method.equals("GET") || method.equals("POST") || method.equals("DELETE"))) throw new Exception("请求方法无效");
                    connection = (HttpURLConnection)url.openConnection(); connection.setInstanceFollowRedirects(false);
                    boolean fileCheck=url.getPath().endsWith("/finish")||url.getPath().endsWith("/prefix")||(url.getPath().equals("/api/files")&&method.equals("POST"));
                    if(url.getPath().equals("/api/file-mesh/relay")&&!body.isEmpty()){String operation=new JSONObject(body).optString("op");fileCheck=operation.equals("begin")||operation.equals("finish");}
                    boolean fileProbe=url.getPath().equals("/api/info")&&url.getQuery()!=null&&url.getQuery().startsWith("challenge=");
                    connection.setConnectTimeout(fileProbe?1500:6000); connection.setReadTimeout(fileProbe?2000:fileCheck?300000:url.getPath().equals("/api/execute")?30000:20000); connection.setRequestMethod(method);
                    connection.setRequestProperty("Accept", "application/json");
                    if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
                    if (!body.isEmpty()) { connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "application/json"); try (var out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); } }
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
