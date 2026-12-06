package com.moyuu.launchpad;

/** P-256 X9.62 DER from platform signatures to the protocol's fixed-width P1363. */
final class EcdsaFormat {
    static byte[] der(byte[] raw) {
        if (raw == null || raw.length != 64) throw new IllegalArgumentException("Invalid P1363 signature");
        java.io.ByteArrayOutputStream integers = new java.io.ByteArrayOutputStream();
        for (int part = 0; part < 2; part++) {
            int start = part * 32, end = start + 32; while (start < end - 1 && raw[start] == 0) start++;
            boolean pad = (raw[start] & 128) != 0; integers.write(2); integers.write(end - start + (pad ? 1 : 0)); if (pad) integers.write(0); integers.write(raw,start,end-start);
        }
        byte[] body = integers.toByteArray(), result = new byte[body.length + 2]; result[0] = 0x30; result[1] = (byte)body.length; System.arraycopy(body,0,result,2,body.length); return result;
    }
    static byte[] p1363(byte[] der) {
        if (der == null || der.length < 8 || der.length > 72 || der[0] != 0x30 || (der[1] & 255) != der.length - 2) throw new IllegalArgumentException("Invalid ECDSA signature");
        byte[] result = new byte[64]; int cursor = 2;
        for (int part = 0; part < 2; part++) {
            if (cursor + 2 > der.length || der[cursor++] != 2) throw new IllegalArgumentException("Invalid ECDSA integer");
            int length = der[cursor++] & 255;
            if (length < 1 || length > 33 || cursor + length > der.length || (der[cursor] & 128) != 0) throw new IllegalArgumentException("Invalid ECDSA integer");
            if (length > 1 && der[cursor] == 0) { if ((der[cursor + 1] & 128) == 0) throw new IllegalArgumentException("Noncanonical ECDSA integer"); cursor++; length--; }
            if (length > 32) throw new IllegalArgumentException("Oversized ECDSA integer");
            System.arraycopy(der, cursor, result, part * 32 + 32 - length, length); cursor += length;
        }
        if (cursor != der.length) throw new IllegalArgumentException("Trailing ECDSA data");
        return result;
    }
}
