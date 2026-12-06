package com.moyuu.launchpad;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.function.BooleanSupplier;

/** Sends only fixed-size Magic Packets to locally attached IPv4 broadcast networks. */
public final class WakeOnLan {
    private static long lastSend = Long.MIN_VALUE;
    private static boolean sending;
    public static byte[] packet(String value) throws Exception {
        if (value == null || !value.trim().matches("(?i)([0-9a-f]{12}|([0-9a-f]{2}:){5}[0-9a-f]{2}|([0-9a-f]{2}-){5}[0-9a-f]{2}|([0-9a-f]{4}\\.){2}[0-9a-f]{4})")) throw new Exception("MAC 地址格式无效");
        String compact = value.trim().replaceAll("[:.\\-]", "").toUpperCase(Locale.ROOT);
        if (compact.equals("000000000000") || (Integer.parseInt(compact.substring(0, 2), 16) & 1) != 0) throw new Exception("请选择有效的单播网卡 MAC 地址");
        byte[] data = new byte[102]; java.util.Arrays.fill(data, 0, 6, (byte)255);
        for (int i = 0; i < 96; i++) data[6 + i] = (byte)Integer.parseInt(compact.substring((i % 6) * 2, (i % 6) * 2 + 2), 16);
        return data;
    }
    public static boolean privateIPv4(String value) {
        if (value == null || !value.matches("(0|[1-9][0-9]{0,2})(\\.(0|[1-9][0-9]{0,2})){3}")) return false;
        String[] parts = value.split("\\."); int[] a = new int[4];
        for (int i = 0; i < 4; i++) { a[i] = Integer.parseInt(parts[i]); if (a[i] > 255) return false; }
        return a[0] == 10 || a[0] == 172 && a[1] >= 16 && a[1] <= 31 || a[0] == 192 && a[1] == 168;
    }
    public static int send(String mac, String broadcast, int port, BooleanSupplier active) throws Exception {
        byte[] data = packet(mac);
        if (port != 7 && port != 9) throw new Exception("唤醒端口仅支持 UDP 7 或 9");
        boolean automatic = "auto".equals(broadcast), limited = "255.255.255.255".equals(broadcast);
        if (!automatic && !limited && !privateIPv4(broadcast)) throw new Exception("广播地址无效，请使用本地 IPv4 广播地址");
        List<InterfaceAddress> chosen = new ArrayList<>();
        var networks = NetworkInterface.getNetworkInterfaces();
        if (networks == null) throw new Exception("本机暂无可用网络，请连接 Wi-Fi 后重试");
        for (NetworkInterface network : Collections.list(networks)) {
            if (!network.isUp() || network.isLoopback() || network.isPointToPoint()) continue;
            for (InterfaceAddress address : network.getInterfaceAddresses()) {
                if (!(address.getAddress() instanceof Inet4Address) || address.getBroadcast() == null || !privateSubnet(address.getAddress().getHostAddress(), address.getNetworkPrefixLength(), address.getBroadcast().getHostAddress())) continue;
                if (automatic || limited || address.getBroadcast().getHostAddress().equals(broadcast)) chosen.add(address);
                if (chosen.size() >= 32) break;
            }
            if (chosen.size() >= 32) break;
        }
        if (chosen.isEmpty()) throw new Exception("本机未连接到指定广播子网，请检查 Wi-Fi 和广播地址");
        synchronized (WakeOnLan.class) {
            long current = System.nanoTime();
            if (sending || lastSend != Long.MIN_VALUE && current - lastSend < 5_000_000_000L) throw new Exception("唤醒发送过于频繁，请 5 秒后重试");
            sending = true; lastSend = current;
        }
        int sent = 0;
        try {
            for (InterfaceAddress address : chosen) {
                if (!active.getAsBoolean() || Thread.currentThread().isInterrupted()) throw new Exception("启动台已进入后台，已停止发送");
                try (DatagramSocket socket = new DatagramSocket(null)) {
                    socket.setBroadcast(true); socket.bind(new InetSocketAddress(address.getAddress(), 0));
                    InetAddress destination = limited ? InetAddress.getByAddress(new byte[]{-1,-1,-1,-1}) : address.getBroadcast();
                    socket.send(new DatagramPacket(data, data.length, destination, port)); sent++;
                } catch (java.io.IOException error) { /* Try the remaining attached interfaces. */ }
            }
            if (sent == 0) throw new Exception("唤醒包发送失败，请检查本地网络权限和 Wi-Fi 连接");
            return sent;
        } finally { synchronized (WakeOnLan.class) { sending = false; } }
    }
    public static boolean privateSubnet(String ip, int prefix, String broadcast) {
        if (!privateIPv4(ip) || !privateIPv4(broadcast) || prefix > 30) return false;
        int minimum = ip.startsWith("10.") ? 8 : ip.startsWith("172.") ? 12 : 16;
        return prefix >= minimum;
    }
}
