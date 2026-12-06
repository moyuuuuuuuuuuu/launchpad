package com.moyuu.launchpad;

import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

public final class ComputerTLSFixture {
    public static void main(String[] args) throws Exception {
        HttpsURLConnection connection = null;
        try {
            ComputerTLS pin = new ComputerTLS(args[1], args[2], args[3]);
            URL url = new URL(args[0]);
            if (!url.getProtocol().equals("https")) throw new Exception("No HTTP downgrade");
            connection = (HttpsURLConnection)url.openConnection(); pin.configure(connection);
            connection.setConnectTimeout(3000); connection.setReadTimeout(3000); connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST"); connection.setDoOutput(true);
            connection.setRequestProperty("Authorization","Bearer native-tls-secret-token");
            try (var output = connection.getOutputStream()) { output.write("{\"action\":\"native-tls-secret-action\"}".getBytes(StandardCharsets.UTF_8)); }
            System.out.println(connection.getResponseCode() == 200 ? "accepted" : "rejected");
        } catch (Exception error) { System.out.println("rejected"); }
        finally { if (connection != null) connection.disconnect(); }
    }
}
