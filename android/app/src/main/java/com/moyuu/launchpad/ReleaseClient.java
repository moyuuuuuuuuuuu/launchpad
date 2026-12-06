package com.moyuu.launchpad;

import android.content.Context;
import android.util.AtomicFile;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.charset.*;
import java.security.MessageDigest;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Public catalog state is isolated from pairing, workspaces and the private account vault. */
final class ReleaseClient {
    private static final Object LOCK=new Object();
    private static long observedRevision=0,observedTime=0;
    private static String observedHash="";
    private final Context context;private final AtomicFile storage;
    private final Set<HttpURLConnection> connections=java.util.concurrent.ConcurrentHashMap.newKeySet();
    private final java.util.concurrent.atomic.AtomicLong operationEpoch=new java.util.concurrent.atomic.AtomicLong();
    private final ReleaseDelivery delivery;
    ReleaseClient(Context context){this.context=context;storage=new AtomicFile(new File(context.getNoBackupFilesDir(),"release-catalog-v1.json"));delivery=new ReleaseDelivery(context,this);}
    private static void exact(JSONObject value,String...fields) throws Exception {if(value.length()!=fields.length)throw new Exception("版本记录字段无效");for(String field:fields)if(!value.has(field))throw new Exception("版本记录字段无效");}
    private static long integer(Object value) throws Exception {if(!(value instanceof Number))throw new Exception("版本修订无效");double number=((Number)value).doubleValue();if(!Double.isFinite(number)||number!=Math.rint(number)||number<1||number>2147483647)throw new Exception("版本修订无效");return (long)number;}
    private static long time(String text) throws Exception {if(!text.matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z"))throw new Exception("版本目录时间无效");Instant value=Instant.parse(text);if(!DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.ROOT).withZone(ZoneOffset.UTC).format(value).equals(text))throw new Exception("版本目录时间无效");return value.toEpochMilli();}
    static long catalogTime(String text) throws Exception {return time(text);}
    private static String iso(long value){return DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.ROOT).withZone(ZoneOffset.UTC).format(Instant.ofEpochMilli(value));}
    private static String hash(byte[] value) throws Exception {StringBuilder out=new StringBuilder();for(byte b:MessageDigest.getInstance("SHA-256").digest(value))out.append(String.format(Locale.ROOT,"%02x",b&255));return out.toString();}
    private static String text(InputStream input,int limit) throws Exception {try(input;ByteArrayOutputStream output=new ByteArrayOutputStream()){byte[] bytes=new byte[4096];int count;while((count=input.read(bytes))!=-1){if(output.size()+count>limit)throw new Exception("版本响应过大");output.write(bytes,0,count);}return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(output.toByteArray())).toString();}}
    private static URI origin(String value) throws Exception {URI uri=new URI(value);String host=uri.getHost();if(!"https".equals(uri.getScheme())||host==null||!host.contains(".")||host.matches("[0-9.]+")||host.contains(":")||host.endsWith(".")||host.toLowerCase(Locale.ROOT).matches(".*(?:^|\\.)(?:localhost|local|internal|home|lan)$")||uri.getRawUserInfo()!=null||uri.getRawQuery()!=null||uri.getRawFragment()!=null||!(uri.getRawPath()==null||uri.getRawPath().isEmpty()))throw new Exception("版本服务必须使用固定公共 HTTPS 来源");return uri;}
    static String downloadOrigin(URI uri) throws Exception {String host=uri.getHost();if(!"https".equals(uri.getScheme())||host==null)throw new Exception("下载来源无效");String value="https://"+host.toLowerCase(Locale.ROOT)+(uri.getPort()==-1||uri.getPort()==443?"":":"+uri.getPort());origin(value);return value;}
    boolean directInstaller() throws Exception {if(!BuildConfig.DIRECT_INSTALLER)return false;PackageManager manager=context.getPackageManager();String source=Build.VERSION.SDK_INT>=30?manager.getInstallSourceInfo(context.getPackageName()).getInstallingPackageName():manager.getInstallerPackageName(context.getPackageName());return !"com.android.vending".equals(source);}
    private Map<String,String> roots() throws Exception {JSONObject values=new JSONObject(text(context.getAssets().open("release-public-keys.json"),65536));if(values.length()>10)throw new Exception("发布公钥过多");Map<String,String> keys=new HashMap<>();for(Iterator<String> names=values.keys();names.hasNext();){String name=names.next();if(!name.matches("[A-Za-z0-9_-]{1,64}"))throw new Exception("发布公钥编号无效");String pem=values.getString(name);ReleaseSignature.key(pem);keys.put(name,pem);}return keys;}
    JSONObject config() throws Exception {
        JSONObject value=new JSONObject(text(context.getAssets().open("release-client.json"),65536));exact(value,"schema","minimumRevision","serviceOrigin","allowedDownloadOrigins");if(integer(value.get("schema"))!=1||!(value.get("allowedDownloadOrigins") instanceof JSONArray))throw new Exception("版本服务配置无效");integer(value.get("minimumRevision"));
        String source=value.isNull("serviceOrigin")?"":value.getString("serviceOrigin");if(!source.isEmpty())origin(source);JSONArray origins=value.getJSONArray("allowedDownloadOrigins");if(origins.length()>20)throw new Exception("下载来源过多");for(int i=0;i<origins.length();i++)origin(origins.getString(i));
        value.put("configured",!source.isEmpty()&&!roots().isEmpty()&&origins.length()>0);value.put("platform","android-universal");value.put("version",BuildConfig.VERSION_NAME);value.put("build",BuildConfig.VERSION_CODE);
        PackageInfo info=context.getPackageManager().getPackageInfo(context.getPackageName(),Build.VERSION.SDK_INT>=28?PackageManager.GET_SIGNING_CERTIFICATES:PackageManager.GET_SIGNATURES);
        android.content.pm.Signature[] signatures=Build.VERSION.SDK_INT>=28?(info.signingInfo==null?null:info.signingInfo.getApkContentsSigners()):info.signatures;
        value.put("version",info.versionName);value.put("build",Build.VERSION.SDK_INT>=28?info.getLongVersionCode():info.versionCode);value.put("downloadSupported",directInstaller());value.put("canInstallPackages",directInstaller()&&context.getPackageManager().canRequestPackageInstalls());
        value.put("signerSha256",signatures!=null&&signatures.length==1?hash(signatures[0].toByteArray()):JSONObject.NULL);return value;
    }
    private JSONObject payload(String token,boolean verify) throws Exception {
        if(token==null||token.length()>262144)throw new Exception("版本目录无效");String[] parts=token.split("\\.",-1);if(parts.length!=4||!parts[0].equals("lpr1")||!parts[1].matches("[A-Za-z0-9_-]{1,64}")||ReleaseSignature.decode(parts[3]).length!=64)throw new Exception("版本目录无效");
        byte[] bytes=verify?ReleaseSignature.verify(token,roots()):ReleaseSignature.decode(parts[2]);String decoded=StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();JSONObject value=new JSONObject(decoded);exact(value,"schema","product","revision","generatedAt","expiresAt","releases");
        if(integer(value.get("schema"))!=1||!value.getString("product").equals("launchpad-releases")||!(value.get("releases") instanceof JSONArray)||value.getJSONArray("releases").length()>100)throw new Exception("版本目录协议无效");integer(value.get("revision"));long generated=time(value.getString("generatedAt")),expires=time(value.getString("expiresAt"));if(expires<=generated||expires-generated>30L*86400000)throw new Exception("版本目录有效期无效");return value;
    }
    private JSONObject read() throws Exception {
        File base=storage.getBaseFile();if(!base.exists()&&!new File(base.getPath()+".bak").exists()&&!new File(base.getPath()+".new").exists())return null;
        String saved=text(storage.openRead(),400000);JSONObject record=new JSONObject(saved);exact(record,"schema","revision","contentHash","generatedAt","clockFloor","catalog");
        JSONObject value=payload(record.getString("catalog"),false);if(integer(record.get("schema"))!=1||integer(record.get("revision"))!=integer(value.get("revision"))||!record.getString("contentHash").equals(hash(ReleaseSignature.decode(record.getString("catalog").split("\\.",-1)[2])))||!record.getString("generatedAt").equals(value.getString("generatedAt"))||time(record.getString("clockFloor"))<time(record.getString("generatedAt")))throw new Exception("原版本记录损坏，已保留");return record;
    }
    private JSONObject accept(String token,BooleanSupplier permitted) throws Exception {synchronized(LOCK){
        JSONObject previous=read(),value=payload(token,true);long revision=integer(value.get("revision")),generated=time(value.getString("generatedAt")),effective=Math.max(System.currentTimeMillis(),Math.max(observedTime,previous==null?0:time(previous.getString("clockFloor"))));String content=hash(ReleaseSignature.decode(token.split("\\.",-1)[2]));
        long floor=Math.max(integer(config().get("minimumRevision")),Math.max(observedRevision,previous==null?0:integer(previous.get("revision"))));if(generated>effective||effective>=time(value.getString("expiresAt"))||revision<floor||revision==observedRevision&&!observedHash.isEmpty()&&!content.equals(observedHash)||previous!=null&&revision==integer(previous.get("revision"))&&!content.equals(previous.getString("contentHash")))throw new Exception("版本目录过期、回退或修订冲突；已有许可不受影响");
        observedRevision=revision;observedHash=content;observedTime=effective;
        JSONObject record=new JSONObject().put("schema",1).put("revision",revision).put("contentHash",content).put("generatedAt",value.getString("generatedAt")).put("clockFloor",iso(effective)).put("catalog",token);
        if(!permitted.getAsBoolean())throw new Exception("版本目录未确认保存，请返回前台后重试");
        String encoded=record.toString();FileOutputStream output=null;
        try{output=storage.startWrite();output.write(encoded.getBytes(StandardCharsets.UTF_8));output.getFD().sync();if(!permitted.getAsBoolean())throw new Exception("版本目录保存已暂停");storage.finishWrite(output);output=null;}
        catch(Exception error){if(output!=null)storage.failWrite(output);throw error;}
        if(!text(storage.openRead(),400000).equals(encoded))throw new Exception("版本目录未确认保存，请检查存储后重试");return new JSONObject().put("record",record);
    }}
    long epoch(){return operationEpoch.get();}
    void cancel(){operationEpoch.incrementAndGet();for(HttpURLConnection connection:connections)connection.disconnect();}
    ReleaseArtifact artifact(String version,BooleanSupplier permitted) throws Exception {synchronized(LOCK){JSONObject record=read();if(record==null)throw new Exception("请先检查并确认正式版本目录");JSONObject saved=accept(record.getString("catalog"),permitted);return ReleaseArtifact.select(payload(saved.getJSONObject("record").getString("catalog"),true),config().getJSONArray("allowedDownloadOrigins"),version);}}
    File installFile(String id,BooleanSupplier permitted) throws Exception {return delivery.verifyForInstall(id,permitted);}
    JSONObject prepared(String id,BooleanSupplier permitted) throws Exception {return delivery.prepared(id,permitted);}
    JSONObject execute(String operation,JSONObject input,BooleanSupplier permitted) throws Exception {
        return execute(operation,input,permitted,null);
    }
    JSONObject execute(String operation,JSONObject input,BooleanSupplier permitted,Consumer<JSONObject> progress) throws Exception {
        if(!permitted.getAsBoolean())throw new Exception("请返回启动台后查看版本");
        switch(operation){
            case "config":return config();
            case "read":synchronized(LOCK){JSONObject record=read();return new JSONObject().put("record",record==null?JSONObject.NULL:record);}
            case "accept":exact(input,"catalog");return accept(input.getString("catalog"),permitted);
            case "download":exact(input,"version");return delivery.download(input.getString("version"),permitted,connections,progress);
            case "prepared":exact(input);return delivery.latest(permitted);
            case "discard":exact(input,"id");delivery.discard(input.getString("id"));return new JSONObject().put("ok",true);
            case "fetch":
                exact(input);JSONObject settings=config();if(!settings.getBoolean("configured"))throw new Exception("版本交付尚未配置");HttpURLConnection connection=(HttpURLConnection)new URL(origin(settings.getString("serviceOrigin"))+"/v1/releases").openConnection();connections.add(connection);
                try{connection.setInstanceFollowRedirects(false);connection.setUseCaches(false);connection.setConnectTimeout(6000);connection.setReadTimeout(16000);connection.setRequestProperty("Accept","application/json");if(!permitted.getAsBoolean())throw new Exception("版本请求已暂停");int status=connection.getResponseCode();if(!permitted.getAsBoolean())throw new Exception("版本请求已暂停");InputStream stream=status>=400?connection.getErrorStream():connection.getInputStream();if(stream==null)throw new Exception("版本服务返回空响应");JSONObject result=new JSONObject().put("status",status).put("body",new JSONObject(text(stream,350000)));if(!permitted.getAsBoolean())throw new Exception("版本请求已暂停");return result;}finally{connection.disconnect();connections.remove(connection);}
            default:throw new Exception("版本目录操作无效");
        }
    }
}
