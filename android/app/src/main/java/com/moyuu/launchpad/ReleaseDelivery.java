package com.moyuu.launchpad;

import android.content.Context;
import android.content.pm.*;
import android.os.Build;
import org.json.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.*;

/** App-private prepared packages; no caller paths and no automatic installer launch. */
final class ReleaseDelivery {
    private static final Object CACHE_LOCK=new Object();
    private static final AtomicBoolean DOWNLOADING=new AtomicBoolean();
    private final Context context;private final ReleaseClient client;
    ReleaseDelivery(Context context,ReleaseClient client){this.context=context;this.client=client;}
    private File directory() throws Exception {File value=new File(context.getNoBackupFilesDir(),"release-downloads");if(!value.exists()&&!value.mkdirs())throw new IOException("无法创建下载缓存");if(!value.isDirectory()||Files.isSymbolicLink(value.toPath()))throw new IOException("更新缓存目录无效");return value;}
    private String id() {byte[] bytes=new byte[16];new SecureRandom().nextBytes(bytes);StringBuilder out=new StringBuilder();for(byte b:bytes)out.append(String.format(Locale.ROOT,"%02x",b&255));return out.toString();}
    private File owned(String id,String suffix) throws Exception {if(id==null||!id.matches("[a-f0-9]{32}"))throw new IOException("更新下载标识无效");File file=new File(directory(),id+suffix);if(Files.isSymbolicLink(file.toPath()))throw new IOException("更新缓存文件无效");return file;}
    private static String digest(File file,BooleanSupplier permitted) throws Exception {MessageDigest hash=MessageDigest.getInstance("SHA-256");try(InputStream input=new FileInputStream(file)){byte[] bytes=new byte[65536];int count;while((count=input.read(bytes))!=-1){if(!permitted.getAsBoolean())throw new IOException("安装包校验已暂停");hash.update(bytes,0,count);}}StringBuilder value=new StringBuilder();for(byte b:hash.digest())value.append(String.format(Locale.ROOT,"%02x",b&255));return value.toString();}
    private void compatible(ReleaseArtifact artifact) throws Exception {JSONObject installed=client.config();if(!client.directInstaller())throw new Exception("此安装渠道不使用直接下载安装，请通过原渠道更新");if(!artifact.packageId.equals(context.getPackageName())||artifact.build<=installed.getLong("build")||installed.isNull("signerSha256")||!artifact.signer.equals(installed.getString("signerSha256")))throw new Exception("回退包构建号或签名不兼容，不能卸载重装或安装低版本 APK");}
    private void verifyApk(File file,ReleaseArtifact artifact,BooleanSupplier permitted) throws Exception {
        compatible(artifact);if(!permitted.getAsBoolean()||!file.isFile()||file.length()!=artifact.size||!digest(file,permitted).equals(artifact.sha256))throw new Exception("安装包已改变或校验已暂停");
        ReleaseApkVerifier.signer(file,client.config().getString("signerSha256"),artifact.signer,Build.VERSION.SDK_INT);
        PackageManager manager=context.getPackageManager();PackageInfo archive=manager.getPackageArchiveInfo(file.getAbsolutePath(),0),installed=manager.getPackageInfo(context.getPackageName(),0);
        long build=archive==null?0:Build.VERSION.SDK_INT>=28?archive.getLongVersionCode():archive.versionCode;
        if(archive==null||archive.applicationInfo==null||!context.getPackageName().equals(archive.packageName)||!artifact.version.equals(archive.versionName)||build!=artifact.build||archive.applicationInfo.minSdkVersion>Build.VERSION.SDK_INT||archive.applicationInfo.targetSdkVersion<installed.applicationInfo.targetSdkVersion||(archive.applicationInfo.flags&ApplicationInfo.FLAG_DEBUGGABLE)!=0)throw new Exception("APK 版本、应用标识或安全目标与发布目录不一致");
        if(!permitted.getAsBoolean())throw new Exception("安装包校验已暂停");
    }
    JSONObject download(String version,BooleanSupplier permitted,Set<HttpURLConnection> connections,Consumer<JSONObject> progress) throws Exception {
        if(!DOWNLOADING.compareAndSet(false,true))throw new Exception("已有安装包正在下载，请先完成或取消");String id=id();File part=null,apk=null,metadata=null;boolean published=false,ownPart=false,ownApk=false,ownMetadata=false;
        try{
            ReleaseArtifact artifact=client.artifact(version,permitted);compatible(artifact);cleanup();File directory=directory();if(directory.getUsableSpace()<artifact.size+64L*1024*1024)throw new Exception("安装包下载空间不足");part=owned(id,".pending.apk");apk=owned(id,".apk");metadata=owned(id,".json");
            ReleaseFileDownload.fetch(artifact.url,artifact.size,artifact.sha256,part,permitted,connections,(received,total)->{if(progress!=null)try{progress.accept(new JSONObject().put("version",version).put("received",received).put("total",total));}catch(Exception ignored){}});
            ownPart=true;
            verifyApk(part,artifact,permitted);if(!artifact.sameContent(client.artifact(version,permitted)))throw new Exception("发布目录已改变，请重新检查版本后下载");
            JSONObject record=new JSONObject().put("schema",1).put("id",id).put("version",version).put("sha256",artifact.sha256).put("build",artifact.build).put("size",artifact.size).put("createdAt",System.currentTimeMillis());
            synchronized(CACHE_LOCK){if(!permitted.getAsBoolean())throw new Exception("下载已暂停");Files.createLink(apk.toPath(),part.toPath());ownApk=true;try(java.nio.channels.FileChannel channel=java.nio.channels.FileChannel.open(metadata.toPath(),StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)){ownMetadata=true;java.nio.ByteBuffer bytes=java.nio.ByteBuffer.wrap(record.toString().getBytes(StandardCharsets.UTF_8));while(bytes.hasRemaining())channel.write(bytes);channel.force(true);}published=true;}
            return summary(record);
        }finally{try{if(ownPart)Files.deleteIfExists(part.toPath());}finally{try{if(!published&&ownApk)Files.deleteIfExists(apk.toPath());}finally{try{if(!published&&ownMetadata)Files.deleteIfExists(metadata.toPath());}finally{DOWNLOADING.set(false);}}}}
    }
    private JSONObject record(String id) throws Exception {
        File metadata=owned(id,".json");if(!metadata.isFile()||metadata.length()>4096)throw new Exception("已校验下载记录不可用");JSONObject value=new JSONObject(new String(Files.readAllBytes(metadata.toPath()),StandardCharsets.UTF_8));String[] fields={"schema","id","version","sha256","build","size","createdAt"};if(value.length()!=fields.length)throw new Exception("下载记录损坏，已保留");for(String field:fields)if(!value.has(field))throw new Exception("下载记录损坏，已保留");
        if(ReleaseArtifact.number(value.get("schema"),1)!=1||!id.equals(value.getString("id"))||!value.getString("sha256").matches("[a-f0-9]{64}"))throw new Exception("下载记录无效");long created=ReleaseArtifact.number(value.get("createdAt"),9007199254740991L);if(System.currentTimeMillis()<created-300000||System.currentTimeMillis()-created>=86400000)throw new Exception("安装包缓存已过期，请重新下载");return value;
    }
    private JSONObject summary(JSONObject record) throws Exception {return new JSONObject().put("id",record.getString("id")).put("version",record.getString("version")).put("build",record.getLong("build")).put("size",record.getLong("size")).put("verified",true).put("installed",false);}
    JSONObject prepared(String id,BooleanSupplier permitted) throws Exception {synchronized(CACHE_LOCK){JSONObject record=record(id);ReleaseArtifact artifact=client.artifact(record.getString("version"),permitted);compatible(artifact);File apk=owned(id,".apk");if(!apk.isFile()||apk.length()!=artifact.size||!record.getString("sha256").equals(artifact.sha256)||record.getLong("build")!=artifact.build||record.getLong("size")!=artifact.size)throw new Exception("已下载文件与当前发布目录不匹配");return summary(record);}}
    JSONObject latest(BooleanSupplier permitted) throws Exception {if(!client.directInstaller())return new JSONObject().put("prepared",JSONObject.NULL);File[] files=directory().listFiles((dir,name)->name.matches("[a-f0-9]{32}\\.json"));if(files!=null){Arrays.sort(files,(a,b)->Long.compare(b.lastModified(),a.lastModified()));for(File file:files)try{return new JSONObject().put("prepared",prepared(file.getName().substring(0,32),permitted));}catch(Exception ignored){}}return new JSONObject().put("prepared",JSONObject.NULL);}
    File verifyForInstall(String id,BooleanSupplier permitted) throws Exception {JSONObject record;ReleaseArtifact artifact;File apk;synchronized(CACHE_LOCK){record=record(id);artifact=client.artifact(record.getString("version"),permitted);apk=owned(id,".apk");if(!record.getString("sha256").equals(artifact.sha256)||record.getLong("build")!=artifact.build)throw new Exception("下载与当前发布不匹配");}verifyApk(apk,artifact,permitted);if(!artifact.sameContent(client.artifact(artifact.version,permitted)))throw new Exception("发布目录已改变，未提交系统安装");return apk;}
    void discard(String id) throws Exception {synchronized(CACHE_LOCK){for(String suffix:new String[]{".json",".apk"})Files.deleteIfExists(owned(id,suffix).toPath());}}
    private void cleanup() throws Exception {synchronized(CACHE_LOCK){File[] files=directory().listFiles();if(files==null)return;long now=System.currentTimeMillis();for(File file:files){String name=file.getName();if(name.matches("[a-f0-9]{32}(?:\\.apk|\\.json|\\.pending\\.apk)")&&!Files.isSymbolicLink(file.toPath())&&file.isFile()&&now-file.lastModified()>86400000)Files.deleteIfExists(file.toPath());}}}
}
