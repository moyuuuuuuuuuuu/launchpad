import com.moyuu.launchpad.WakeOnLan;
public class WakeOnLanFixture {
    public static void main(String[] args) throws Exception {
        byte[] packet = WakeOnLan.packet(args[0]);
        StringBuilder hex = new StringBuilder(); for (byte value : packet) hex.append(String.format("%02x", value));
        for (String invalid : new String[]{"00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF", "02:11-22:33:44:55", "02:11:22:33:44:55; x"}) {
            boolean rejected = false; try { WakeOnLan.packet(invalid); } catch (Exception expected) { rejected = true; }
            if (!rejected) throw new AssertionError("Invalid MAC accepted");
        }
        if (!WakeOnLan.privateIPv4("172.16.0.1") || WakeOnLan.privateIPv4("172.32.0.1") || WakeOnLan.privateIPv4("192.168.001.1") || WakeOnLan.privateIPv4("8.8.8.8")) throw new AssertionError("IPv4 validation");
        if (!WakeOnLan.privateSubnet("192.168.4.20", 22, "192.168.7.255") || !WakeOnLan.privateSubnet("172.20.1.2", 12, "172.31.255.255") || !WakeOnLan.privateSubnet("10.2.3.4", 8, "10.255.255.255")) throw new AssertionError("Private subnet rejected");
        if (WakeOnLan.privateSubnet("192.168.4.20", 8, "192.255.255.255") || WakeOnLan.privateSubnet("172.20.1.2", 11, "172.31.255.255") || WakeOnLan.privateSubnet("10.2.3.4", 0, "255.255.255.255") || WakeOnLan.privateSubnet("192.168.1.2", 31, "192.168.1.3")) throw new AssertionError("Non-private or point-to-point subnet accepted");
        System.out.println(hex);
    }
}
