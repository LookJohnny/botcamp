package org.botcamp.share;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Keep the destination independent of every value in the sending Intent. */
final class SharePayload {
    static final int LIMIT = 4000;
    private static final Pattern SITE = Pattern.compile(
        "https://([a-z0-9.-]{3,253})(?::([1-9][0-9]{0,4}))?/?");
    private static final Pattern LABEL = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?");
    private static final String HEX = "0123456789ABCDEF";

    static String origin(String site) {
        if (site == null || !site.matches("[!-~]{1,270}")) return null;
        Matcher m = SITE.matcher(site.toLowerCase(Locale.ROOT));
        if (!m.matches()) return null;
        String[] labels = m.group(1).split("\\.", -1);
        if (labels.length < 2 || !labels[labels.length-1].matches("[a-z]{2,63}")) return null;
        for (String label : labels)
            if (label.startsWith("xn--") || !LABEL.matcher(label).matches()) return null;
        String port = m.group(2);
        if (port != null && Integer.parseInt(port) > 65535) return null;
        return "https://" + m.group(1) + (port == null || port.equals("443") ? "" : ":" + port);
    }

    static boolean valid(String text) {
        if (text == null || text.length() > LIMIT) return false;
        boolean content = false;
        for (int i = 0; i < text.length();) {
            int cp = text.codePointAt(i);
            if (cp >= 0xd800 && cp <= 0xdfff) return false;
            if (Character.isISOControl(cp) && cp != '\t' && cp != '\r' && cp != '\n') return false;
            if (!Character.isWhitespace(cp) && !Character.isSpaceChar(cp) && cp != 0xfeff) content = true;
            i += Character.charCount(cp);
        }
        return content;
    }

    static String link(String site, String text) {
        String base = origin(site);
        if (base == null || !valid(text)) throw new IllegalArgumentException();
        StringBuilder url = new StringBuilder(base).append("/#bc-share=");
        for (byte b : text.getBytes(StandardCharsets.UTF_8)) {
            int n = b & 255;
            if ((n >= 'a' && n <= 'z') || (n >= 'A' && n <= 'Z') ||
                (n >= '0' && n <= '9') || "-_.!~*'()".indexOf(n) >= 0)
                url.append((char) n);
            else url.append('%').append(HEX.charAt(n >>> 4)).append(HEX.charAt(n & 15));
        }
        return url.toString();
    }
}
