package com.moyuu.launchpad;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import java.net.*;
import java.io.*;
import java.util.Base64;

/** Native storage and fixed-origin network boundary. Account secrets never enter ordinary app state. */
final class LicenseClient {
    private static final String ALIAS = "launchpad-license-vault-v1";
    private static final Object VAULT_LOCK = new Object();
    private final Context context;
    private final SharedPreferences preferences;
    LicenseClient(Context context) { this.context=context; preferences=context.getSharedPreferences("license-vault-v1",Context.MODE_PRIVATE); }
    private static String text(InputStream input,int limit) throws Exception {
        try(input; ByteArrayOutputStream output=new ByteArrayOutputStream()) { byte[] buffer=new byte[4096];int count;while((count=input.read(buffer))!=-1){if(output.size()+count>limit)throw new Exception("授权服务响应过大");output.write(buffer,0,count);}return output.toString("UTF-8"); }
    }
    JSONObject config() throws Exception {
        JSONObject value=new JSONObject(text(context.getAssets().open("license-client.json"),65536));
        if(value.optInt("schema")!=1||!(value.opt("version") instanceof String)||!(value.opt("publicKeys") instanceof JSONObject))throw new Exception("授权配置无效");
        JSONObject keys=value.getJSONObject("publicKeys"); if(keys.length()>10)throw new Exception("授权公钥配置无效");
        String origin=value.isNull("serviceOrigin")?"":value.optString("serviceOrigin");
        if(!origin.isEmpty())origin(origin);
        value.put("configured",!origin.isEmpty()&&keys.length()>0);value.put("accountConfigured",!origin.isEmpty());return value;
    }
    private static URI origin(String value) throws Exception {
        URI uri=new URI(value);
        if(!"https".equals(uri.getScheme())||uri.getHost()==null||uri.getRawUserInfo()!=null||uri.getRawQuery()!=null||uri.getRawFragment()!=null||!(uri.getRawPath()==null||uri.getRawPath().isEmpty()))throw new Exception("授权服务需要固定 HTTPS 地址");
        return uri;
    }
    private SecretKey storageKey(boolean create) throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        if(store.containsAlias(ALIAS))return (SecretKey)store.getKey(ALIAS,null);
        if(!create)throw new Exception("无法读取安全授权存储，原数据已保留");
        KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());return generator.generateKey();
    }
    synchronized JSONObject read() throws Exception {
        String saved=preferences.getString("record","");if(saved.isEmpty())return null;
        if(saved.length()>400000)throw new Exception("安全授权存储过大，原数据已保留");
        String[] parts=saved.split(":",-1);if(parts.length!=2)throw new Exception("安全授权存储格式无效，原数据已保留");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.DECRYPT_MODE,storageKey(false),new GCMParameterSpec(128,Base64.getDecoder().decode(parts[0])));
        byte[] bytes=cipher.doFinal(Base64.getDecoder().decode(parts[1]));if(bytes.length>262144)throw new Exception("安全授权存储过大");return new JSONObject(new String(bytes,StandardCharsets.UTF_8));
    }
    synchronized void write(JSONObject record) throws Exception {
        read(); // Refuse to overwrite an unreadable record or silently replace a missing key.
        byte[] bytes=record.toString().getBytes(StandardCharsets.UTF_8);if(bytes.length>262144)throw new Exception("安全授权记录过大");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,storageKey(true));
        String saved=Base64.getEncoder().encodeToString(cipher.getIV())+":"+Base64.getEncoder().encodeToString(cipher.doFinal(bytes));
        if(!preferences.edit().putString("record",saved).commit())throw new Exception("授权记录未能安全保存，请检查存储后重试");
    }
    boolean verify(String credential) throws Exception {
        if(credential==null||credential.length()>16384)return false;String[] parts=credential.split("\\.",-1);
        if(parts.length!=4||!parts[0].matches("lp[12]")||!parts[1].matches("[A-Za-z0-9_-]{1,64}")||!parts[2].matches("[A-Za-z0-9_-]+")||!parts[3].matches("[A-Za-z0-9_-]{86}"))return false;
        JSONObject keys=config().getJSONObject("publicKeys");if(!keys.has(parts[1]))return false;
        String pem=keys.getString(parts[1]);if(pem.length()>8192||!pem.startsWith("-----BEGIN PUBLIC KEY-----"))return false;
        byte[] der=Base64.getMimeDecoder().decode(pem.replace("-----BEGIN PUBLIC KEY-----","").replace("-----END PUBLIC KEY-----",""));
        ECPublicKey key=(ECPublicKey)KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(der));
        AlgorithmParameters parameters=AlgorithmParameters.getInstance("EC");parameters.init(new ECGenParameterSpec("secp256r1"));ECParameterSpec expected=parameters.getParameterSpec(ECParameterSpec.class),actual=key.getParams();
        if(!actual.getCurve().equals(expected.getCurve())||!actual.getGenerator().equals(expected.getGenerator())||!actual.getOrder().equals(expected.getOrder())||actual.getCofactor()!=expected.getCofactor())return false;
        byte[] raw=Base64.getUrlDecoder().decode(parts[3]);if(raw.length!=64||!Base64.getUrlEncoder().withoutPadding().encodeToString(raw).equals(parts[3]))return false;
        Signature verifier=Signature.getInstance("SHA256withECDSA");verifier.initVerify(key);verifier.update((parts[0]+"."+parts[1]+"."+parts[2]).getBytes(StandardCharsets.UTF_8));return verifier.verify(EcdsaFormat.der(raw));
    }
    private static boolean route(String method,String path) {
        if(method.equals("GET"))return path.equals("/v1/metadata")||path.equals("/v1/account")||path.equals("/v1/account/export");
        if(method.equals("DELETE"))return path.matches("/v1/devices/d_[a-f0-9]{64}");
        return method.equals("POST")&&java.util.Arrays.asList("/v1/auth/code","/v1/auth/register","/v1/auth/login","/v1/auth/recover","/v1/auth/logout","/v1/devices/challenge","/v1/devices/activate","/v1/devices/refresh","/v1/trial/start").contains(path);
    }
    JSONObject request(JSONObject input) throws Exception {
        JSONObject settings=config();if(!settings.getBoolean("accountConfigured"))throw new Exception("官方授权服务尚未配置，暂不能登录或开始试用");
        String method=input.getString("method"),path=input.getString("route"),token=input.optString("token"),body=input.optString("body");
        if(!settings.getBoolean("configured")&&!((method.equals("GET")&&java.util.Arrays.asList("/v1/metadata","/v1/account","/v1/account/export").contains(path))||(method.equals("POST")&&path.startsWith("/v1/auth/"))))throw new Exception("Pro 授权尚未开放，账户注册登录可正常使用");
        if(!route(method,path)||!token.isEmpty()&&!token.matches("[A-Za-z0-9_-]{43}")||body.getBytes(StandardCharsets.UTF_8).length>16384||!method.equals("POST")&&!body.isEmpty())throw new Exception("授权请求参数无效");
        URI base=origin(settings.getString("serviceOrigin"));HttpURLConnection connection=null;
        try {
            connection=(HttpURLConnection)new URL(base.toString()+path).openConnection();connection.setInstanceFollowRedirects(false);connection.setUseCaches(false);connection.setConnectTimeout(6000);connection.setReadTimeout(16000);connection.setRequestMethod(method);connection.setRequestProperty("Accept","application/json");
            if(!token.isEmpty())connection.setRequestProperty("Authorization","Bearer "+token);
            if(!body.isEmpty()){connection.setDoOutput(true);connection.setRequestProperty("Content-Type","application/json");try(OutputStream output=connection.getOutputStream()){output.write(body.getBytes(StandardCharsets.UTF_8));}}
            int status=connection.getResponseCode();InputStream stream=status>=400?connection.getErrorStream():connection.getInputStream();if(stream==null)throw new Exception("授权服务返回了空响应");
            return new JSONObject().put("status",status).put("body",new JSONObject(text(stream,1048576)));
        } finally {if(connection!=null)connection.disconnect();}
    }
    JSONObject execute(String operation,JSONObject input) throws Exception {
        switch(operation){
            case "config":return config();
            case "read":synchronized(VAULT_LOCK){JSONObject record=read();return new JSONObject().put("record",record==null?JSONObject.NULL:record).put("etag",etag());}
            case "write":synchronized(VAULT_LOCK){if(!etag().equals(input.optString("expectedTag")))throw new Exception("授权记录已由其他窗口更新，请刷新后重试");write(input.getJSONObject("record"));return new JSONObject().put("ok",true).put("etag",etag());}
            case "verify":return new JSONObject().put("valid",verify(input.getString("credential")));
            case "request":return request(input);
            default:throw new Exception("授权账户操作无效");
        }
    }
    private String etag() throws Exception {
        String saved=preferences.getString("record","");if(saved.isEmpty())return "empty";
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(saved.getBytes(StandardCharsets.UTF_8));StringBuilder value=new StringBuilder();for(byte b:digest)value.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return value.toString();
    }
}
