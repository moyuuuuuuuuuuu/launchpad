package com.moyuu.launchpad;

import java.util.Map;
import java.util.TreeMap;
import java.util.StringJoiner;

/** Device-proof bytes must match the server's JSON.stringify, including unescaped '/'. */
final class LicenseCanonical {
    static String quote(String value) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                default:
                    boolean lone = Character.isHighSurrogate(c)
                        ? i + 1 >= value.length() || !Character.isLowSurrogate(value.charAt(i + 1))
                        : Character.isLowSurrogate(c) && (i == 0 || !Character.isHighSurrogate(value.charAt(i - 1)));
                    if (c < 32 || lone) out.append(String.format(java.util.Locale.ROOT, "\\u%04x", (int)c));
                    else out.append(c);
            }
        }
        return out.append('"').toString();
    }
    static String encode(Map<String, ?> value) {
        StringJoiner fields = new StringJoiner(",", "{", "}");
        for (Map.Entry<String, ?> entry : new TreeMap<>(value).entrySet()) {
            Object part = entry.getValue();
            if (!(part == null || part instanceof String || part instanceof Integer || part instanceof Long))
                throw new IllegalArgumentException("设备挑战字段无效");
            fields.add(quote(entry.getKey()) + ":" + (part == null ? "null" : part instanceof String ? quote((String)part) : part.toString()));
        }
        return fields.toString();
    }
}
