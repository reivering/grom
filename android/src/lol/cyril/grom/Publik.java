package lol.cyril.grom;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.AtomicFile;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Sign in with publik and usage counting: a Java port of https://publikhq.com/sdk/publik.rn.md (Grom calls no AI model).
 * A phone that has signed in once still opens when publik does not answer, so downloaded music plays offline.
 */
final class Publik {
    static final String APP_SLUG = "grom";
    static final String ORIGIN = "https://publikhq.com";
    private static final String UNREACHABLE = "publik is not reachable. Check your connection.";
    private static final long SESSION_MS = 30 * 60_000L;

    /** Both calls block the gate's thread until the person is done with the screen. */
    interface GateUI {
        void show(String body, String note, String button) throws InterruptedException;
        /** publik's sign-in page inside the app, until it reaches /embed/done or the person closes it. */
        void signIn(String embedUrl) throws InterruptedException;
    }

    /** An answer from publik that the person should read. Any other IOException means publik did not answer. */
    private static final class Refused extends IOException {
        Refused(String message) { super(message); }
    }

    private static final class Reply {
        int status;
        JSONObject body; // null: not JSON, e.g. a captive portal

        /** publik's own error message, or null when this is not an error from publik. */
        String error() {
            JSONObject e = body == null ? null : body.optJSONObject("error");
            return e == null ? null : e.optString("message", "publik answered " + status + ".");
        }
    }

    /** This phone has signed in before. Reads no network, so Grom opens at once, also offline. */
    static boolean signedIn(Context c) {
        JSONObject saved = load(c);
        return saved != null && saved.optBoolean("claimed");
    }

    /** Forgets this phone's key, which also stops usage counting. The next sign-in gets a new one, for any account. */
    static void signOut(Context c) {
        file(c, "install").delete();
    }

    /** Returns once the person is signed in. Runs off the main thread. */
    static void ensureSignedIn(Context c, GateUI ui) throws InterruptedException {
        String note = null;
        int refused = 0;
        while (true) {
            if (Thread.interrupted()) throw new InterruptedException();
            JSONObject saved = load(c);
            try {
                if (saved == null) saved = provision(c);
                Reply r = request("GET", "/api/v1/wallet", null, saved.optString("key"), 15_000);
                if ((r.status == 401 || r.status == 403) && r.error() != null) {
                    // The key is gone: get a new one, once. A second refusal in a row waits for Retry.
                    file(c, "install").delete();
                    if (++refused < 2) continue;
                    refused = 0;
                    throw new Refused(r.error());
                }
                if (r.status != 200 || r.body == null || !r.body.has("claim_state")) throw new IOException("no wallet");
                refused = 0;
                boolean claimed = "claimed".equals(r.body.optString("claim_state"));
                if (saved.optBoolean("claimed") != claimed) save(c, saved.put("claimed", claimed));
                if (claimed) return;
                ui.show("This app uses your publik account. Tap Sign in with publik and sign in here. No browser opens.", note, "Sign in with publik");
                String embed = embedUrl(r.body, saved);
                note = embed == null ? "publik did not send a sign-in link for this phone. Tap Sign in with publik to try again." : null;
                if (embed != null) ui.signIn(embed);
            } catch (Refused e) {
                ui.show(e.getMessage(), null, "Retry");
            } catch (IOException | JSONException e) {
                if (saved != null && saved.optBoolean("claimed")) return;
                ui.show(UNREACHABLE, null, "Retry");
            }
        }
    }

    /** Only publik's own sign-in page. */
    static String embedUrl(JSONObject... sources) {
        for (JSONObject o : sources) {
            for (String url : new String[]{o.optString("embed_url"), o.optString("claim_url").replace("/claim/", "/embed/claim/")}) {
                if (url.startsWith(ORIGIN + "/embed/claim/")) return url;
            }
        }
        return null;
    }

    /** POST /api/v1/installs: this phone's publik key. */
    private static JSONObject provision(Context c) throws IOException, JSONException {
        for (int attempt = 0; attempt < 2; attempt++) {
            String id = UUID.randomUUID().toString();
            Reply r = request("POST", "/api/v1/installs", new JSONObject()
                    .put("app_token", appToken(c)).put("app_slug", APP_SLUG).put("app_version", version(c))
                    .put("os", "android").put("os_version", String.valueOf(android.os.Build.VERSION.SDK_INT))
                    .put("device_name", "Android phone").put("install_id", id).put("disclosure_version", 1)
                    .put("dialects", new org.json.JSONArray().put("chat_completions")), null, 15_000);
            if (r.status == 201 && r.body != null && r.body.optString("key").startsWith("pk_")) {
                JSONObject saved = new JSONObject().put("key", r.body.getString("key")).put("install_id", r.body.optString("install_id", id))
                        .put("claim_url", r.body.optString("claim_url")).put("embed_url", r.body.optString("embed_url"));
                save(c, saved);
                return saved;
            }
            if (r.status == 200) continue; // this install ID already has a key: use a new ID
            if (r.status == 429) throw new Refused("Too many phones on this network signed in to publik in the last hour. Try again later.");
            if (r.status < 500 && r.error() != null) throw new Refused(r.error());
            throw new IOException("installs answered " + r.status);
        }
        throw new IOException("no key");
    }

    // ---------- usage counting ----------
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static Runnable session; // set once the gate has passed in this process

    /** After the gate, on the main thread: app_opened once, then active_session every 30 minutes in the foreground. */
    static void startTelemetry(Context context) {
        if (session != null) return;
        Context c = context.getApplicationContext();
        session = () -> { send(c, "active_session"); main.postDelayed(session, SESSION_MS); };
        send(c, "app_opened");
        setForeground(true);
    }

    static void setForeground(boolean on) {
        if (session == null) return;
        main.removeCallbacks(session);
        if (on) main.postDelayed(session, SESSION_MS);
    }

    private static void send(Context c, String event) {
        if (!signedIn(c)) return;
        new Thread(() -> {
            try {
                AtomicFile f = file(c, "telemetry");
                String id;
                try {
                    id = new String(f.readFully(), StandardCharsets.UTF_8);
                } catch (IOException e) {
                    id = UUID.randomUUID().toString();
                    write(f, id);
                }
                JSONObject saved = load(c);
                request("POST", "/api/v1/telemetry", new JSONObject().put("v", 1).put("app", APP_SLUG).put("install_id", id)
                        .put("event", event).put("app_version", version(c)).put("os", "android"), saved == null ? null : saved.optString("key"), 5_000);
            } catch (IOException | JSONException ignored) {
                // counting never gets in the way of the app
            }
        }).start();
    }

    // ---------- storage and HTTP ----------
    /** Not in Android's backup: a key restored on another phone would make two phones one install. */
    private static AtomicFile file(Context c, String name) {
        return new AtomicFile(new File(c.getNoBackupFilesDir(), "publik-" + name));
    }

    private static JSONObject load(Context c) {
        try {
            JSONObject o = new JSONObject(new String(file(c, "install").readFully(), StandardCharsets.UTF_8));
            return o.optString("key").startsWith("pk_") ? o : null;
        } catch (IOException | JSONException e) {
            return null;
        }
    }

    private static void save(Context c, JSONObject o) throws IOException { write(file(c, "install"), o.toString()); }

    private static void write(AtomicFile f, String text) throws IOException {
        FileOutputStream out = f.startWrite();
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            f.finishWrite(out);
        } catch (IOException e) {
            f.failWrite(out);
            throw e;
        }
    }

    private static String appToken(Context c) throws IOException {
        try (InputStream in = c.getAssets().open("publik-app-token.txt")) {
            return read(in).trim();
        }
    }

    private static String version(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            return "0";
        }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static Reply request(String method, String path, JSONObject body, String key, int timeoutMs) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
        try {
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod(method);
            if (key != null) conn.setRequestProperty("Authorization", "Bearer " + key);
            if (body != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            Reply r = new Reply();
            r.status = conn.getResponseCode();
            try (InputStream in = r.status < 400 ? conn.getInputStream() : conn.getErrorStream()) {
                r.body = in == null ? null : new JSONObject(read(in));
            } catch (JSONException e) {
                r.body = null;
            }
            return r;
        } finally {
            conn.disconnect();
        }
    }
}
