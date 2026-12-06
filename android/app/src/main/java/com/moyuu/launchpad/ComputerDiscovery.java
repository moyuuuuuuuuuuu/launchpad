package com.moyuu.launchpad;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.wifi.WifiManager;
import android.net.nsd.NsdServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.ArrayList;

final class ComputerDiscovery {
    interface Result { void done(String id, String json, String error); }
    private final NsdManager manager;
    private final WifiManager wifi;
    private WifiManager.MulticastLock multicastLock;
    private final Result result;
    private final ConnectivityManager connectivity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private NsdManager.DiscoveryListener listener;
    private String request;
    private boolean resolving;
    private int generation;
    private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
    private final HashSet<String> seen = new HashSet<>();
    private final Map<String,JSONObject> computers = new LinkedHashMap<>();
    private final Runnable timeout = () -> finish(null);
    ComputerDiscovery(Context context, Result result) { this.manager = (NsdManager)context.getSystemService(Context.NSD_SERVICE); this.wifi = (WifiManager)context.getApplicationContext().getSystemService(Context.WIFI_SERVICE); this.connectivity = (ConnectivityManager)context.getSystemService(Context.CONNECTIVITY_SERVICE); this.result = result; }
    void discover(String id) {
        main.post(() -> {
            if (request != null) { result.done(id, null, "正在搜索电脑，请稍后重试"); return; }
            request = id; pending.clear(); seen.clear(); computers.clear(); resolving = false;
            final int scan = ++generation;
            listener = new NsdManager.DiscoveryListener() {
                public void onDiscoveryStarted(String type) {}
                public void onDiscoveryStopped(String type) {}
                public void onStartDiscoveryFailed(String type, int code) { main.post(() -> { if (scan == generation) finish("无法搜索电脑，请检查 Wi-Fi 连接；也可以手动填写地址"); }); }
                public void onStopDiscoveryFailed(String type, int code) {}
                public void onServiceLost(NsdServiceInfo service) {}
                public void onServiceFound(NsdServiceInfo service) {
                    main.post(() -> {
                        if (scan != generation || request == null || !service.getServiceType().startsWith("_launchpad._tcp") || seen.size() >= 32 || !seen.add(service.getServiceName())) return;
                        pending.add(service); resolveNext();
                    });
                }
            };
            try {
                if (wifi != null) { multicastLock = wifi.createMulticastLock("launchpad-discovery"); multicastLock.setReferenceCounted(false); multicastLock.acquire(); }
                manager.discoverServices("_launchpad._tcp.", NsdManager.PROTOCOL_DNS_SD, listener); main.postDelayed(timeout, 6500); }
            catch (Exception error) { finish("自动发现暂不可用，请确认已连接局域网后重试"); }
        });
    }
    private void resolveNext() {
        if (request == null || resolving || pending.isEmpty()) return;
        resolving = true;
        final int scan = generation;
        try {
            manager.resolveService(pending.remove(), new NsdManager.ResolveListener() {
                public void onResolveFailed(NsdServiceInfo service, int code) { main.post(() -> { if (scan != generation) return; resolving = false; resolveNext(); }); }
                public void onServiceResolved(NsdServiceInfo service) {
                    main.post(() -> {
                        if (scan != generation) return;
                        resolving = false;
                        if (request == null) return;
                        try {
                            InetAddress ip = service.getHost();
                            String id = attribute(service,"id");
                            ArrayList<InetAddress> addresses = new ArrayList<>();
                            if (ip instanceof Inet4Address) addresses.add(ip);
                            for (String value : attribute(service,"addresses").split(",")) {
                                if (!value.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) continue;
                                InetAddress candidate = InetAddress.getByName(value);
                                if (candidate instanceof Inet4Address && (candidate.isSiteLocalAddress() || candidate.isLinkLocalAddress()) && !addresses.contains(candidate)) addresses.add(candidate);
                            }
                            for (InetAddress candidate : addresses) if (sameSubnet(candidate)) { ip = candidate; break; }
                            if (ip instanceof Inet4Address && (ip.isSiteLocalAddress() || ip.isLinkLocalAddress()) && id.matches("[a-f0-9]{24}") && service.getPort() > 0 && service.getPort() <= 65535) {
                                String scheme=attribute(service,"scheme"); if (scheme.isEmpty()) scheme="http";
                                if (!scheme.equals("http") && !scheme.equals("https")) { resolveNext(); return; }
                                JSONObject computer = new JSONObject(); computer.put("id",id); computer.put("name",attribute(service,"name")); computer.put("os",attribute(service,"os")); computer.put("version",attribute(service,"version")); computer.put("address",scheme+"://"+ip.getHostAddress()+":"+service.getPort());
                                String keyx=attribute(service,"keyx"),keyy=attribute(service,"keyy");
                                if(scheme.equals("https")&&keyx.matches("[A-Za-z0-9_-]{43}")&&keyy.matches("[A-Za-z0-9_-]{43}"))computer.put("unverifiedIdentity",new JSONObject().put("id",id).put("publicKey",new JSONObject().put("kty","EC").put("crv","P-256").put("x",keyx).put("y",keyy)));
                                computers.put(id,computer);
                            }
                        } catch (Exception ignored) {}
                        resolveNext();
                    });
                }
            });
        } catch (Exception error) { resolving = false; resolveNext(); }
    }
    private static String attribute(NsdServiceInfo service, String name) { byte[] value = service.getAttributes().get(name); return value == null ? "" : new String(value,StandardCharsets.UTF_8); }
    private boolean sameSubnet(InetAddress candidate) {
        try {
            LinkProperties properties = connectivity.getLinkProperties(connectivity.getActiveNetwork());
            if (properties == null) return false;
            for (LinkAddress link : properties.getLinkAddresses()) {
                if (!(link.getAddress() instanceof Inet4Address)) continue;
                int prefix = link.getPrefixLength(); if (prefix <= 0 || prefix > 32) continue;
                long mask = (0xffffffffL << (32-prefix)) & 0xffffffffL;
                if ((ipv4(link.getAddress()) & mask) == (ipv4(candidate) & mask)) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }
    private static long ipv4(InetAddress ip) { long value = 0; for (byte item : ip.getAddress()) value = (value << 8) | (item & 255); return value; }
    private void finish(String error) {
        if (request == null) return;
        String id = request; request = null; main.removeCallbacks(timeout);
        NsdManager.DiscoveryListener previous = listener; listener = null;
        if (previous != null) try { manager.stopServiceDiscovery(previous); } catch (Exception ignored) {}
        if (multicastLock != null) { try { if (multicastLock.isHeld()) multicastLock.release(); } catch (Exception ignored) {} multicastLock = null; }
        pending.clear();
        try { JSONObject data = new JSONObject(); data.put("computers",new JSONArray(computers.values())); result.done(id,data.toString(),error); }
        catch (Exception ignored) { result.done(id,null,"读取发现结果失败，请重试"); }
    }
    void stop() { main.post(() -> finish(null)); }
}
