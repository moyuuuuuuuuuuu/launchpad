package com.moyuu.launchpad;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.KeyStore;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Base64;
import org.json.JSONObject;

/** This alias never exports its private key and is separate from pairing/config encryption. */
final class LicenseIdentity {
    private static final String ALIAS = "launchpad-license-device-v1";
    private static String encoded(byte[] value) { return Base64.getUrlEncoder().withoutPadding().encodeToString(value); }
    private static byte[] coordinate(BigInteger value) throws Exception {
        byte[] bytes = value.toByteArray(); if (bytes.length == 33 && bytes[0] == 0) bytes = Arrays.copyOfRange(bytes, 1, 33);
        if (value.signum() < 0 || bytes.length > 32) throw new Exception("设备公钥无效");
        byte[] padded = new byte[32]; System.arraycopy(bytes, 0, padded, 32 - bytes.length, bytes.length); return padded;
    }
    private static String canonical(JSONObject value) throws Exception {
        java.util.Map<String,Object> fields = new java.util.TreeMap<>();
        java.util.Iterator<String> keys = value.keys();
        while (keys.hasNext()) {
            String key = keys.next(); Object part = value.get(key);
            fields.put(key, part == JSONObject.NULL ? null : part);
        }
        return LicenseCanonical.encode(fields);
    }
    private KeyPair key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (store.containsAlias(ALIAS)) {
            if (!(store.getKey(ALIAS, null) instanceof PrivateKey) || store.getCertificate(ALIAS) == null) throw new Exception("无法读取设备授权身份，原密钥未更改");
            return new KeyPair(store.getCertificate(ALIAS).getPublicKey(), (PrivateKey)store.getKey(ALIAS, null));
        }
        KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
        generator.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build());
        return generator.generateKeyPair();
    }
    private JSONObject view(KeyPair pair) throws Exception {
        ECPublicKey key = (ECPublicKey)pair.getPublic();
        JSONObject jwk = new JSONObject().put("kty", "EC").put("crv", "P-256").put("x", encoded(coordinate(key.getW().getAffineX()))).put("y", encoded(coordinate(key.getW().getAffineY())));
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(canonical(jwk).getBytes(StandardCharsets.UTF_8)); StringBuilder hex = new StringBuilder(); for (byte b : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
        return new JSONObject().put("deviceId", "d_" + hex).put("publicKey", jwk);
    }
    synchronized JSONObject publicIdentity() throws Exception { return view(key()); }
    synchronized JSONObject signChallenge(String json) throws Exception {
        if (json == null || json.getBytes(StandardCharsets.UTF_8).length > 4096) throw new Exception("设备挑战过大");
        KeyPair pair = key(); JSONObject input = new JSONObject(json); validate(input, view(pair).getString("deviceId"));
        Signature signature = Signature.getInstance("SHA256withECDSA"); signature.initSign(pair.getPrivate());
        signature.update(("launchpad-license-device/v1\n" + canonical(input)).getBytes(StandardCharsets.UTF_8));
        return new JSONObject().put("signature", encoded(EcdsaFormat.p1363(signature.sign())));
    }
    static void validate(JSONObject input, String deviceId) throws Exception {
        boolean restore = "launchpad-license-activation".equals(input.optString("purpose"));
        boolean session = "launchpad-license-session".equals(input.optString("purpose")), request = "launchpad-license-request".equals(input.optString("purpose"));
        HashSet<String> expected = new HashSet<>(Arrays.asList("schema", "purpose", "issuer", "deviceId", "nonce", "expiresAt"));
        if (request) expected.addAll(Arrays.asList("sessionId", "pairingId", "method", "route", "bodyHash"));
        else { expected.addAll(Arrays.asList("id", "action")); expected.addAll(restore ? Arrays.asList("pairingId", "credentialHash") : session ? Arrays.asList("pairingId") : Arrays.asList("accountId")); }
        HashSet<String> actual = new HashSet<>(); input.keys().forEachRemaining(actual::add);
        Object schema = input.opt("schema");
        if (!actual.equals(expected) || !(schema instanceof Integer || schema instanceof Long) || ((Number)schema).longValue() != 1 || !deviceId.equals(input.optString("deviceId")) || !input.optString("nonce").matches("[A-Za-z0-9_-]{43}")) throw new Exception("设备挑战身份或格式无效");
        for (String field : actual) { Object value = input.get(field); if (value instanceof String && !((String)value).matches("[\\x21-\\x7e]{1,200}")) throw new Exception("设备挑战内容无效"); }
        String action = input.optString("action"), issuer = input.optString("issuer");
        if (request) {
            String method = input.optString("method"), route = input.optString("route");
            if (!issuer.matches("[a-f0-9]{24}") || !input.optString("sessionId").matches("session_[a-f0-9]{32}") || !input.optString("pairingId").matches("[a-f0-9]{16}") || !input.optString("bodyHash").matches("[a-f0-9]{64}") || !(method.equals("GET") && route.equals("/api/license") || method.equals("POST") && (route.equals("/api/scene-jobs") || route.equals("/api/scene-grants") || route.matches("/api/scene-jobs/[a-f0-9]{32}")))) throw new Exception("Pro 操作挑战无效");
        } else if (session) {
            if (!action.equals("connect") || !issuer.matches("[a-f0-9]{24}") || !input.optString("id").matches("session-proof_[a-f0-9]{32}") || !input.optString("pairingId").matches("[a-f0-9]{16}")) throw new Exception("设备会话挑战无效");
        } else if (restore) {
            if (!action.equals("restore") || !issuer.matches("[a-f0-9]{24}") || !input.optString("id").matches("activation_[a-f0-9]{32}") || !input.optString("pairingId").matches("[a-f0-9]{16}") || !input.optString("credentialHash").matches("[a-f0-9]{64}")) throw new Exception("电脑授权挑战无效");
        } else {
            java.net.URI origin = new java.net.URI(issuer);
            if (!"launchpad-license-device".equals(input.optString("purpose")) || !Arrays.asList("activate", "trial", "refresh").contains(action) || !"https".equals(origin.getScheme()) || origin.getHost() == null || origin.getRawUserInfo() != null || origin.getRawQuery() != null || origin.getRawFragment() != null || !(origin.getRawPath() == null || origin.getRawPath().isEmpty()) || !input.optString("id").matches("proof_[a-f0-9]{32}")) throw new Exception("授权服务挑战无效");
            if (action.equals("refresh") ? !input.isNull("accountId") : !input.optString("accountId").matches("acct_[a-f0-9]{32}")) throw new Exception("授权账户挑战无效");
        }
        long expires = Instant.parse(input.getString("expiresAt")).toEpochMilli(), remaining = expires - System.currentTimeMillis();
        if (remaining <= 0 || remaining > 360000) throw new Exception("设备挑战已过期或系统时间异常");
    }
}
