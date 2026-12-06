package com.moyuu.launchpad;
import javax.net.ssl.*;
import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.security.*;
import java.security.cert.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
public final class ReleaseDownloadFixture {
    public static void main(String[] args) throws Exception {
        String base=args[0],sha=args[2];long size=Long.parseLong(args[3]);File directory=new File(args[4]);directory.mkdirs();KeyStore store=KeyStore.getInstance(KeyStore.getDefaultType());store.load(null,null);
        try(InputStream input=new FileInputStream(args[1])){store.setCertificateEntry("test-only",CertificateFactory.getInstance("X.509").generateCertificate(input));}
        TrustManagerFactory managers=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());managers.init(store);SSLContext ssl=SSLContext.getInstance("TLS");ssl.init(null,managers.getTrustManagers(),null);
        ReleaseFileDownload.Factory factory=url->{HttpsURLConnection connection=(HttpsURLConnection)url.openConnection();connection.setSSLSocketFactory(ssl.getSocketFactory());return connection;};Set<HttpURLConnection> active=new HashSet<>();int checks=0;
        File good=new File(directory,"good.apk");ReleaseFileDownload.fetch(base+"/ok",size,sha,good,()->true,active,null,factory);if(good.length()!=size)throw new AssertionError();checks++;
        for(String route:new String[]{"corrupt","short","oversize","redirect","gzip"}){File target=new File(directory,route+".apk");try{ReleaseFileDownload.fetch(base+"/"+route,size,sha,target,()->true,active,null,factory);throw new AssertionError("accepted bad download");}catch(Exception ok){if(target.exists())throw new AssertionError("left installable partial file");checks++;}}
        AtomicBoolean cancelled=new AtomicBoolean();File target=new File(directory,"cancel.apk");try{ReleaseFileDownload.fetch(base+"/ok",size,sha,target,()->!cancelled.get(),active,(received,total)->{if(received>0)cancelled.set(true);},factory);throw new AssertionError("accepted cancelled download");}catch(Exception ok){if(target.exists())throw new AssertionError();checks++;}
        File retained=new File(directory,"retained.apk");Files.writeString(retained.toPath(),"retain existing");try{ReleaseFileDownload.fetch(base+"/ok",size,sha,retained,()->true,active,null,factory);throw new AssertionError("overwrote file");}catch(Exception ok){if(!Files.readString(retained.toPath()).equals("retain existing"))throw new AssertionError();checks++;}
        File wrongHost=new File(directory,"wrong-host.apk");try{ReleaseFileDownload.fetch(base.replace("localhost","127.0.0.1")+"/ok",size,sha,wrongHost,()->true,active,null,factory);throw new AssertionError("bypassed hostname verification");}catch(Exception ok){if(wrongHost.exists())throw new AssertionError();checks++;}
        if(!active.isEmpty())throw new AssertionError("left active connection");System.out.println("{\"checks\":"+checks+"}");
    }
}
