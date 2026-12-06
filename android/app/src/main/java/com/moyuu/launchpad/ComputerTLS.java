package com.moyuu.launchpad;

import java.math.BigInteger;
import java.net.Socket;
import java.net.InetAddress;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collection;
import java.util.List;
import javax.net.ssl.*;

/** Per-connection trust for an already paired computer. Never changes process-wide TLS defaults. */
final class ComputerTLS implements X509TrustManager {
    private final byte[] key;
    private final String name;
    ComputerTLS(String hostId, String x, String y) throws Exception {
        if (hostId == null || !hostId.matches("[a-f0-9]{24}")) throw new CertificateException("电脑身份无效");
        AlgorithmParameters parameters = AlgorithmParameters.getInstance("EC");
        parameters.init(new ECGenParameterSpec("secp256r1"));
        key = KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(coordinate(x), coordinate(y)), parameters.getParameterSpec(ECParameterSpec.class))).getEncoded();
        name = "launchpad-" + hostId + ".local";
    }
    private static BigInteger coordinate(String value) throws Exception {
        if (value == null || !value.matches("[A-Za-z0-9_-]{43}")) throw new CertificateException("电脑公钥无效");
        byte[] bytes = Base64.getUrlDecoder().decode(value);
        if (bytes.length != 32 || !Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(value)) throw new CertificateException("电脑公钥无效");
        return new BigInteger(1, bytes);
    }
    public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException { throw new CertificateException("不接受客户端证书"); }
    public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        try {
            if (chain == null || chain.length != 1) throw new CertificateException();
            X509Certificate certificate = chain[0];
            certificate.checkValidity();
            if (!MessageDigest.isEqual(key, certificate.getPublicKey().getEncoded()) || certificate.getBasicConstraints() != -1 || !"1.2.840.10045.4.3.2".equals(certificate.getSigAlgOID())) throw new CertificateException();
            if (!certificate.getSubjectX500Principal().equals(certificate.getIssuerX500Principal())) throw new CertificateException();
            certificate.verify(certificate.getPublicKey());
            boolean[] usage = certificate.getKeyUsage();
            if (usage == null || !usage[0]) throw new CertificateException();
            for (int i = 1; i < usage.length; i++) if (usage[i]) throw new CertificateException();
            if (!java.util.Collections.singletonList("1.3.6.1.5.5.7.3.1").equals(certificate.getExtendedKeyUsage())) throw new CertificateException();
            Collection<List<?>> names = certificate.getSubjectAlternativeNames();
            if (names == null || names.stream().noneMatch(item -> Integer.valueOf(2).equals(item.get(0)) && name.equals(item.get(1)))) throw new CertificateException();
            if (certificate.hasUnsupportedCriticalExtension()) throw new CertificateException();
        } catch (Exception error) { throw new CertificateException("电脑安全身份不匹配或证书已过期，请核对电脑控制端；连接未降级", error); }
    }
    void configure(HttpsURLConnection connection) throws Exception {
        SSLContext context = SSLContext.getInstance("TLS"); context.init(null, new TrustManager[]{this}, null);
        connection.setSSLSocketFactory(new RestrictedFactory(context.getSocketFactory()));
        // The DNS identity inside the leaf was checked above. The URL uses a changing private IP.
        connection.setHostnameVerifier((host, session) -> {
            try { checkServerTrusted(Arrays.copyOf(session.getPeerCertificates(), 1, X509Certificate[].class), "EC"); return true; }
            catch (Exception error) { return false; }
        });
    }
    private static final class RestrictedFactory extends SSLSocketFactory {
        private final SSLSocketFactory source;
        RestrictedFactory(SSLSocketFactory source) { this.source = source; }
        private Socket restrict(Socket socket) {
            SSLSocket tls = (SSLSocket)socket;
            tls.setEnabledProtocols(Arrays.stream(tls.getSupportedProtocols()).filter(p -> p.equals("TLSv1.2") || p.equals("TLSv1.3")).toArray(String[]::new));
            tls.setEnabledCipherSuites(Arrays.stream(tls.getSupportedCipherSuites()).filter(c -> c.matches("TLS_(AES_(128|256)_GCM_SHA(256|384)|CHACHA20_POLY1305_SHA256|ECDHE_ECDSA_WITH_(AES_(128|256)_GCM_SHA(256|384)|CHACHA20_POLY1305_SHA256))")).toArray(String[]::new));
            return tls;
        }
        public String[] getDefaultCipherSuites() { return source.getDefaultCipherSuites(); }
        public String[] getSupportedCipherSuites() { return source.getSupportedCipherSuites(); }
        public Socket createSocket() throws java.io.IOException { return restrict(source.createSocket()); }
        public Socket createSocket(Socket s, String h, int p, boolean close) throws java.io.IOException { return restrict(source.createSocket(s,h,p,close)); }
        public Socket createSocket(String h, int p) throws java.io.IOException { return restrict(source.createSocket(h,p)); }
        public Socket createSocket(String h, int p, InetAddress local, int lp) throws java.io.IOException { return restrict(source.createSocket(h,p,local,lp)); }
        public Socket createSocket(InetAddress h, int p) throws java.io.IOException { return restrict(source.createSocket(h,p)); }
        public Socket createSocket(InetAddress h, int p, InetAddress local, int lp) throws java.io.IOException { return restrict(source.createSocket(h,p,local,lp)); }
    }
}
