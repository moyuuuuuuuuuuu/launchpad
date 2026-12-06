package com.moyuu.launchpad;

import javax.net.ssl.HttpsURLConnection;
import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.function.BooleanSupplier;

/** Bounded HTTPS bytes only; native catalog selection happens before this boundary. */
final class ReleaseFileDownload {
    interface Factory { HttpsURLConnection open(URL url) throws Exception; }
    interface Progress { void update(long received,long total); }
    static File fetch(String address,long size,String sha256,File target,BooleanSupplier permitted,Set<HttpURLConnection> active,Progress progress) throws Exception {
        return fetch(address,size,sha256,target,permitted,active,progress,url->(HttpsURLConnection)url.openConnection());
    }
    static File fetch(String address,long size,String sha256,File target,BooleanSupplier permitted,Set<HttpURLConnection> active,Progress progress,Factory factory) throws Exception {
        URL url=new URL(address);if(!"https".equals(url.getProtocol())||url.getUserInfo()!=null||url.getRef()!=null||url.getQuery()!=null||size<1||size>8L*1024*1024*1024||sha256==null||!sha256.matches("[a-f0-9]{64}"))throw new IOException("安装包下载参数无效");
        if(!permitted.getAsBoolean())throw new IOException("下载已取消或暂停");
        File parent=target.getParentFile();if(parent==null||Files.isSymbolicLink(parent.toPath())||!parent.isDirectory())throw new IOException("下载缓存目录无效");
        HttpsURLConnection connection=null;boolean created=false,complete=false;long start=System.nanoTime(),lastNotice=0;
        try{
            connection=factory.open(url);active.add(connection);connection.setInstanceFollowRedirects(false);connection.setUseCaches(false);connection.setConnectTimeout(6000);connection.setReadTimeout(15000);connection.setRequestProperty("Accept","application/octet-stream");connection.setRequestProperty("Accept-Encoding","identity");
            if(!permitted.getAsBoolean())throw new IOException("下载已取消或暂停");
            if(connection.getResponseCode()!=200)throw new IOException("下载服务器未返回完整安装包");long length=connection.getContentLengthLong();String encoding=connection.getContentEncoding();
            if(length!=-1&&length!=size||encoding!=null&&!encoding.equals("identity"))throw new IOException("安装包大小或编码不一致");
            try(InputStream input=connection.getInputStream();FileChannel output=FileChannel.open(target.toPath(),StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)){
                created=true;MessageDigest hash=MessageDigest.getInstance("SHA-256");byte[] bytes=new byte[65536];long received=0;int count;
                if(progress!=null)progress.update(0,size);
                while((count=input.read(bytes))!=-1){if(!permitted.getAsBoolean()||System.nanoTime()-start>30L*60*1000000000L)throw new IOException("下载已取消或超时");received+=count;if(received>size)throw new IOException("安装包超过目录声明大小");hash.update(bytes,0,count);ByteBuffer buffer=ByteBuffer.wrap(bytes,0,count);while(buffer.hasRemaining())output.write(buffer);
                    long now=System.nanoTime();if(progress!=null&&now-lastNotice>=250000000L){progress.update(received,size);lastNotice=now;}
                }
                StringBuilder digest=new StringBuilder();for(byte b:hash.digest())digest.append(String.format(Locale.ROOT,"%02x",b&255));
                if(received!=size||!digest.toString().equals(sha256))throw new IOException("安装包 SHA-256 校验失败");
                if(!permitted.getAsBoolean())throw new IOException("下载已取消或暂停");output.force(true);if(progress!=null)progress.update(size,size);
            }
            complete=true;return target;
        }finally{if(connection!=null){connection.disconnect();active.remove(connection);}if(created&&!complete)Files.deleteIfExists(target.toPath());}
    }
}
