package com.moyuu.launchpad;

import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.math.BigInteger;
import java.time.Instant;
import java.util.Base64;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.HashMap;

/** Ephemeral JDK fixture checks Android's shared DER codec without accessing any real Keystore. */
public class LicenseProofFixture {
    static String encode(byte[] bytes) { return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
    static String coordinate(BigInteger value) { byte[] raw=value.toByteArray(), out=new byte[32]; int start=raw.length>32?1:0; System.arraycopy(raw,start,out,32-(raw.length-start),raw.length-start);return encode(out); }
    public static void main(String[] args) throws Exception {
        for (byte[] invalid : new byte[][] { {}, {0x30,0}, {0x30,6,2,1,(byte)0x80,2,1,1}, {0x30,7,2,2,0,1,2,1,1}, {0x30,6,2,0,2,2,1,1} }) {
            try { EcdsaFormat.p1363(invalid); throw new AssertionError("Malformed DER accepted"); } catch(IllegalArgumentException expected) {}
        }
        System.out.print("[");
        for (int i=0;i<12;i++) {
            KeyPairGenerator generator=KeyPairGenerator.getInstance("EC");generator.initialize(new ECGenParameterSpec("secp256r1"));KeyPair pair=generator.generateKeyPair(); ECPublicKey key=(ECPublicKey)pair.getPublic();
            String jwk="{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\""+coordinate(key.getW().getAffineX())+"\",\"y\":\""+coordinate(key.getW().getAffineY())+"\"}";
            byte[] digest=MessageDigest.getInstance("SHA-256").digest(jwk.getBytes(StandardCharsets.UTF_8));StringBuilder hex=new StringBuilder();for(byte b:digest)hex.append(String.format("%02x",b&255));
            Map<String,Object> fields=new HashMap<>();fields.put("accountId",null);fields.put("action","refresh");fields.put("deviceId","d_"+hex);fields.put("expiresAt",Instant.now().plusSeconds(300).toString());fields.put("id","proof_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");fields.put("issuer","https://license.example.test");fields.put("nonce","AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");fields.put("purpose","launchpad-license-device");fields.put("schema",1);
            String payload=LicenseCanonical.encode(fields);
            if(!LicenseCanonical.quote("https://host.test/api/scene-jobs").equals("\"https://host.test/api/scene-jobs\""))throw new AssertionError("URL slash must remain literal");
            if(!LicenseCanonical.quote("a\"\\\n\u0001").equals("\"a\\\"\\\\\\n\\u0001\""))throw new AssertionError("JSON string escaping mismatch");
            Signature signer=Signature.getInstance("SHA256withECDSA");signer.initSign(pair.getPrivate());signer.update(("launchpad-license-device/v1\n"+payload).getBytes(StandardCharsets.UTF_8));
            byte[] raw=EcdsaFormat.p1363(signer.sign());Signature verifier=Signature.getInstance("SHA256withECDSA");verifier.initVerify(pair.getPublic());verifier.update(("launchpad-license-device/v1\n"+payload).getBytes(StandardCharsets.UTF_8));if(!verifier.verify(EcdsaFormat.der(raw)))throw new AssertionError("P1363 inverse failed");
            // Android JSONObject.quote escapes '/' in HTTPS origins. These old bytes must fail.
            signer.initSign(pair.getPrivate());signer.update(("launchpad-license-device/v1\n"+payload.replace("/","\\/")).getBytes(StandardCharsets.UTF_8));
            String legacy=encode(EcdsaFormat.p1363(signer.sign()));
            if(i>0)System.out.print(",");System.out.print("{\"publicKey\":"+jwk+",\"payload\":"+payload+",\"signature\":\""+encode(raw)+"\",\"legacySignature\":\""+legacy+"\"}");
        }
        System.out.println("]");
    }
}
