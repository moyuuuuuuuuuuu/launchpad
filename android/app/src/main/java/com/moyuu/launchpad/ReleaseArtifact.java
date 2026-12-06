package com.moyuu.launchpad;

import org.json.*;
import java.net.URI;
import java.util.*;

/** Full native descriptor validation; callers cannot supply download URLs or digests. */
final class ReleaseArtifact {
    final String version,url,fileName,sha256,signer,packageId;
    final long size,build;
    private ReleaseArtifact(String version,JSONObject artifact) throws Exception {this.version=version;url=artifact.getString("url");fileName=artifact.getString("fileName");sha256=artifact.getString("sha256");signer=artifact.getString("signerSha256");packageId=artifact.getString("packageId");size=number(artifact.get("size"),8L*1024*1024*1024);build=number(artifact.get("build"),2147483647);}
    private static void exact(JSONObject value,String...fields) throws Exception {if(value.length()!=fields.length)throw new Exception("版本产物字段无效");for(String field:fields)if(!value.has(field))throw new Exception("版本产物字段无效");}
    static long number(Object value,long maximum) throws Exception {if(!(value instanceof Number))throw new Exception("安装包数值无效");double number=((Number)value).doubleValue();if(!Double.isFinite(number)||number<1||number>maximum||number!=Math.rint(number))throw new Exception("安装包数值无效");return (long)number;}
    static ReleaseArtifact select(JSONObject catalog,JSONArray allowedOrigins,String wanted) throws Exception {
        Set<String> versions=new HashSet<>(),urls=new HashSet<>(),origins=new HashSet<>();for(int i=0;i<allowedOrigins.length();i++)origins.add(allowedOrigins.getString(i));
        ReleaseArtifact selected=null;JSONArray releases=catalog.getJSONArray("releases");long generated=ReleaseClient.catalogTime(catalog.getString("generatedAt"));
        for(int i=0;i<releases.length();i++){
            JSONObject release=releases.getJSONObject(i);exact(release,"version","featureVersion","releasedAt","transportProtocol","configurationSchema","artifacts");String version=release.getString("version");
            if(version.length()>128||!version.matches("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)")||!versions.add(version))throw new Exception("正式代码版本无效或重复");String[] parts=version.split("\\.");if(!release.getString("featureVersion").equals(parts[0]+"."+parts[1])||number(release.get("transportProtocol"),1)!=1||number(release.get("configurationSchema"),1)!=1)throw new Exception("回退包缺少兼容的安全或配置支持");
            for(String part:parts)if(new java.math.BigInteger(part).compareTo(java.math.BigInteger.valueOf(9007199254740991L))>0)throw new Exception("正式代码版本数值过大");
            long released=ReleaseClient.catalogTime(release.getString("releasedAt"));if(released>generated)throw new Exception("代码版本尚未发布");JSONArray artifacts=release.getJSONArray("artifacts");if(artifacts.length()<1||artifacts.length()>5)throw new Exception("安装包条目无效");Set<String> targets=new HashSet<>();
            for(int j=0;j<artifacts.length();j++){
                JSONObject artifact=artifacts.getJSONObject(j);exact(artifact,"target","fileName","url","size","sha256","build","packageId","signerSha256","publishedAt");String target=artifact.getString("target"),name=artifact.getString("fileName"),address=artifact.getString("url");
                if(!Arrays.asList("android-universal","mac-arm64","mac-x64","windows-x64","ios-arm64").contains(target)||!targets.add(target)||!name.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,159}")||name.matches("(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\\..*)?"))throw new Exception("安装包平台或文件名无效");
                String extension=name.substring(name.lastIndexOf('.')+1);boolean valid=target.equals("android-universal")?extension.equals("apk"):target.startsWith("mac-")?Arrays.asList("dmg","zip").contains(extension):target.equals("windows-x64")?extension.equals("exe"):extension.equals("ipa");if(!valid)throw new Exception("安装包类型无效");
                URI uri=new URI(address);String origin=ReleaseClient.downloadOrigin(uri);if(address.length()>2048||uri.getRawUserInfo()!=null||uri.getRawQuery()!=null||uri.getRawFragment()!=null||!origins.contains(origin)||!uri.getPath().substring(uri.getPath().lastIndexOf('/')+1).equals(name)||!urls.add(uri.toString()))throw new Exception("安装包不在允许的发布来源");
                number(artifact.get("size"),8L*1024*1024*1024);number(artifact.get("build"),2147483647);if(!artifact.getString("sha256").matches("[a-f0-9]{64}")||!artifact.getString("signerSha256").matches("[a-f0-9]{64}"))throw new Exception("安装包校验指纹无效");
                String packageId=target.startsWith("mac-")||target.equals("windows-x64")?"com.moyuu.launchpad.companion":target.equals("ios-arm64")?"com.moyuu.launchpad.ios":"com.moyuu.launchpad";if(!artifact.getString("packageId").equals(packageId))throw new Exception("安装包更换了原应用标识");
                long published=ReleaseClient.catalogTime(artifact.getString("publishedAt"));if(published<released||published>generated)throw new Exception("安装构建时间无效");
                if(version.equals(wanted)&&target.equals("android-universal"))selected=new ReleaseArtifact(version,artifact);
            }
        }
        if(selected==null)throw new Exception("目录没有此 Android 版本的安装包");return selected;
    }
    boolean sameContent(ReleaseArtifact other){return other!=null&&version.equals(other.version)&&sha256.equals(other.sha256)&&size==other.size&&build==other.build&&packageId.equals(other.packageId)&&signer.equals(other.signer);}
}
