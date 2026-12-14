package org.botcamp.share;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import javax.tools.ToolProvider;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import com.sun.source.util.JavacTask;

/** Runs actual Android serialization on the JVM. Android APIs still need an SDK build. */
public final class Contract {
    private static String decode(String part) {
        return new String(Base64.getDecoder().decode(part), StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws Exception {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var errors = new DiagnosticCollector<JavaFileObject>();
        try (var fs = compiler.getStandardFileManager(errors, null, StandardCharsets.UTF_8)) {
            JavacTask task = (JavacTask) compiler.getTask(null, fs, errors, null, null,
                fs.getJavaFileObjects(args[0]));
            task.parse();
            if (!errors.getDiagnostics().isEmpty()) throw new AssertionError(errors.getDiagnostics());
        }
        if (SharePayload.valid("\ud800") || SharePayload.valid("\udc00") || SharePayload.valid(null))
            throw new AssertionError("Malformed text was accepted");
        var lines = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = lines.readLine()) != null) {
            String[] parts = line.split(":", -1);
            try {
                System.out.println(SharePayload.link(decode(parts[0]), decode(parts[1])));
            } catch (IllegalArgumentException e) {
                System.out.println("INVALID");
            }
        }
    }
}
