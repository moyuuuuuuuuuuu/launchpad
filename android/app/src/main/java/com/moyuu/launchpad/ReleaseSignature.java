package com.moyuu.launchpad;

import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.*;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;

/** Independent release roots; never accepts an account/license token as a release catalog. */
final class ReleaseSignature {
    static byte[] decode(String value) throws Exception {
        if(value==null||!value.matches("[A-Za-z0-9_-]+"))throw new Exception("版本目录编码无效");
        byte[] bytes=Base64.getUrlDecoder().decode(value);
        if(!Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(value))throw new Exception("版本目录编码无效");return bytes;
    }
    static ECPublicKey key(String pem) throws Exception {
        if(pem==null||pem.length()>8192||!pem.startsWith("-----BEGIN PUBLIC KEY-----")||pem.contains("PRIVATE KEY"))throw new Exception("发布公钥格式无效");
        ECPublicKey key=(ECPublicKey)KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getMimeDecoder().decode(pem.replace("-----BEGIN PUBLIC KEY-----","").replace("-----END PUBLIC KEY-----",""))));
        AlgorithmParameters parameters=AlgorithmParameters.getInstance("EC");parameters.init(new ECGenParameterSpec("secp256r1"));ECParameterSpec expected=parameters.getParameterSpec(ECParameterSpec.class),actual=key.getParams();
        if(!actual.getCurve().equals(expected.getCurve())||!actual.getGenerator().equals(expected.getGenerator())||!actual.getOrder().equals(expected.getOrder())||actual.getCofactor()!=expected.getCofactor())throw new Exception("发布公钥需要 P-256");return key;
    }
    static byte[] verify(String token,Map<String,String> roots) throws Exception {
        if(token==null||token.length()>262144)throw new Exception("版本目录过大");String[] parts=token.split("\\.",-1);
        if(parts.length!=4||!parts[0].equals("lpr1")||!parts[1].matches("[A-Za-z0-9_-]{1,64}")||!roots.containsKey(parts[1]))throw new Exception("版本目录来源未知");
        byte[] signature=decode(parts[3]);if(signature.length!=64)throw new Exception("版本目录签名无效");
        Signature verifier=Signature.getInstance("SHA256withECDSA");verifier.initVerify(key(roots.get(parts[1])));verifier.update((parts[0]+"."+parts[1]+"."+parts[2]).getBytes(StandardCharsets.UTF_8));
        if(!verifier.verify(EcdsaFormat.der(signature)))throw new Exception("版本目录签名无效");return decode(parts[2]);
    }
}
