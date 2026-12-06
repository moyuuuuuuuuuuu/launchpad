package com.moyuu.launchpad;

import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.util.Base64;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

/** Keeps the existing iv:ciphertext format; reading never creates a missing key. */
final class StateCipher {
    interface Keys { SecretKey get(boolean create) throws Exception; }
    static final int LIMIT=2000000;
    static final int ENCRYPTED_LIMIT=8000100;
    static String decode(String saved,Keys keys) throws Exception {
        if(saved.isEmpty())return "{}";
        if(saved.length()>ENCRYPTED_LIMIT)throw new Exception("配置记录过大");
        String[] parts=saved.split(":",-1);if(parts.length!=2)throw new Exception("配置记录格式无效");
        byte[] iv=Base64.getDecoder().decode(parts[0]),body=Base64.getDecoder().decode(parts[1]);
        if(iv.length!=12||body.length<16||body.length>LIMIT*3+16)throw new Exception("配置记录长度无效");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.DECRYPT_MODE,keys.get(false),new GCMParameterSpec(128,iv));
        byte[] plain=cipher.doFinal(body);if(plain.length>LIMIT*3)throw new Exception("配置内容过大");
        return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(plain)).toString();
    }
    static String encode(String json,Keys keys) throws Exception {
        byte[] plain=json.getBytes(StandardCharsets.UTF_8);if(json.length()>LIMIT||plain.length>LIMIT*3)throw new Exception("配置内容过大");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,keys.get(true));
        return Base64.getEncoder().encodeToString(cipher.getIV())+":"+Base64.getEncoder().encodeToString(cipher.doFinal(plain));
    }
}
