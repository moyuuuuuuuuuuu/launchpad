package com.moyuu.launchpad;
import java.nio.file.*;
import java.util.*;
public final class ReleaseSignatureFixture {
    public static void main(String[] args) throws Exception {
        String pem=Files.readString(Path.of(args[0])),token=Files.readString(Path.of(args[1]));Map<String,String> roots=Map.of("release-test",pem);
        byte[] payload=ReleaseSignature.verify(token,roots);if(payload.length==0)throw new Exception("empty payload");int rejected=0;
        String[] parts=token.split("\\.",-1);
        for(String invalid:new String[]{token.replace("lpr1.","lp2."),token.replace("release-test","unknown"),parts[0]+"."+parts[1]+"."+parts[2]+"A."+parts[3],token+"=",token+".extra"}){
            try{ReleaseSignature.verify(invalid,roots);throw new AssertionError("accepted invalid release signature");}catch(Exception expected){rejected++;}
        }
        try{ReleaseSignature.verify(token,Map.of());throw new AssertionError("accepted no root");}catch(Exception expected){rejected++;}
        try{ReleaseSignature.verify(token,Map.of("release-test",pem.replace("PUBLIC KEY","PRIVATE KEY")));throw new AssertionError("accepted private key as root");}catch(Exception expected){rejected++;}
        java.security.KeyPairGenerator generator=java.security.KeyPairGenerator.getInstance("EC");generator.initialize(new java.security.spec.ECGenParameterSpec("secp384r1"));String wrongCurve="-----BEGIN PUBLIC KEY-----\n"+java.util.Base64.getEncoder().encodeToString(generator.generateKeyPair().getPublic().getEncoded())+"\n-----END PUBLIC KEY-----";
        try{ReleaseSignature.verify(token,Map.of("release-test",wrongCurve));throw new AssertionError("accepted wrong curve");}catch(Exception expected){rejected++;}
        System.out.println("{\"verified\":1,\"rejected\":"+rejected+"}");
    }
}
