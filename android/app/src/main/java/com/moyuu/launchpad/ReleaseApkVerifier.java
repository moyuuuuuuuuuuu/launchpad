package com.moyuu.launchpad;

import com.android.apksig.ApkVerifier;
import java.io.File;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.Locale;

/** Full APK signing-block verification, not just PackageManager archive metadata. */
final class ReleaseApkVerifier {
    static String signer(File apk,String installedSigner,String declaredSigner,int sdk) throws Exception {
        if(installedSigner==null||!installedSigner.matches("[a-f0-9]{64}")||!installedSigner.equals(declaredSigner))throw new Exception("安装包声明的签名与本机不一致");
        if(sdk<26)throw new Exception("此更新流程需要 Android 8 或以上版本");
        ApkVerifier.Result result=new ApkVerifier.Builder(apk).setMinCheckedPlatformVersion(sdk).setMaxCheckedPlatformVersion(sdk).build().verify();
        if(!result.isVerified()||result.containsErrors()||!(result.isVerifiedUsingV2Scheme()||result.isVerifiedUsingV3Scheme()||result.isVerifiedUsingV31Scheme())||result.getSignerCertificates().size()!=1)throw new Exception("APK 完整签名校验失败，不能安装");
        X509Certificate certificate=result.getSignerCertificates().get(0);StringBuilder fingerprint=new StringBuilder();for(byte b:MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded()))fingerprint.append(String.format(Locale.ROOT,"%02x",b&255));
        if(!fingerprint.toString().equals(installedSigner))throw new Exception("APK 实际签名与本机不一致，不能覆盖升级");return fingerprint.toString();
    }
}
