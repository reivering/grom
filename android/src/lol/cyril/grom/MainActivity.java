package lol.cyril.grom;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.Signature;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.webkit.ValueCallback;
import android.widget.Toast;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.Manifest;
import android.content.pm.PackageManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final int FILE_CHOOSER_REQUEST = 4201;
    private WebView webView;
    /** The page in webView is Grom's own. Only then does the bridge do anything. */
    private volatile boolean ownPage;
    private PublikGate gate; // null unless the sign-in is open

    static { System.loadLibrary("grom_backend"); }
    /** Starts the built-in backend (backend/src/lib.rs). JSON with its address, or an error text. */
    private static native String localBackend(String dbPath);

    private ValueCallback<Uri[]> fileCallback;
    private long lastBackAt = 0L;
    private OnBackInvokedCallback backCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = this;

        Window window = getWindow();
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);
        window.getDecorView().setBackgroundColor(Color.BLACK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController ctrl = window.getInsetsController();
            if (ctrl != null) {
                ctrl.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
                ctrl.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        }

        // Pure black root container that absorbs system bar & cutout insets so WebView never overlaps status/nav bars
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener((View v, WindowInsets windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        } else {
            root.setFitsSystemWindows(true);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setAllowFileAccess(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setTextZoom(100);
        // Bridge for the foreground "now playing" service (keeps playback alive with the screen off)
        webView.addJavascriptInterface(new PlaybackBridge(), "GromNative");
        PlaybackService.listener = cmd -> runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.__gromMedia && window.__gromMedia('" + cmd + "')", null);
            }
        });

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebChromeClient(new WebChromeClient() {
            // <input type="file"> support, used by "Local files" (files stay on this device)
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                // Audio pickers (Local files) filter to audio; anything else (e.g. the
                // CSV playlist import) allows all files, since Android file managers
                // label .csv inconsistently (text/csv, text/comma-separated-values, ...).
                boolean audioOnly = false;
                String[] accept = params.getAcceptTypes();
                if (accept != null) {
                    for (String a : accept) {
                        for (String t : a.split(",")) {
                            t = t.trim().toLowerCase();
                            if (t.isEmpty()) continue;
                            if (t.startsWith("audio/")) { audioOnly = true; }
                            else if (t.equals(".csv") || t.startsWith("text/")) { audioOnly = false; break; }
                        }
                    }
                }
                intent.setType(audioOnly ? "audio/*" : "*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                        params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isOwn(uri)) {
                    if ("/__local".equals(uri.getPath())) return serveLocalBackend();
                    // A cover can have any address, these too. A picture can't make a POST with a header,
                    // nor open a page.
                    if ("/__signout".equals(uri.getPath()) && isFromPage(request)) {
                        Publik.signOut(MainActivity.this);
                        return text(200, "OK", "application/json", "{}");
                    }
                    if ("/__publik".equals(uri.getPath()) && request.isForMainFrame()) {
                        runOnUiThread(() -> openGate(root));
                        return text(200, "OK", "text/html", "<body style=background:#000>");
                    }
                    return serveAsset(uri.getPath());
                }
                return super.shouldInterceptRequest(view, request);
            }

            /** Only Grom's own page opens in here; every other link goes to the browser. */
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isOwn(uri)) return false;
                if (request.isForMainFrame() && ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (android.content.ActivityNotFoundException e) {
                        Toast.makeText(MainActivity.this, "No browser to open this link", Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                ownPage = isOwn(Uri.parse(url));
                view.evaluateJavascript("window.GromAndroid = true;", null);
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
        setContentView(root);
        webView.loadUrl(home(getIntent()));

        // Android 13+ (and always with targetSdk 36) routes back through
        // OnBackInvokedDispatcher; onBackPressed is no longer called there.
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::handleBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        }
    }

    private static boolean isOwn(Uri uri) {
        return "https".equals(uri.getScheme()) && APP_HOST.equals(uri.getHost());
    }

    private static boolean isFromPage(WebResourceRequest request) {
        if (!"POST".equals(request.getMethod())) return false;
        for (String name : request.getRequestHeaders().keySet()) if (name.equalsIgnoreCase("X-Grom")) return true;
        return false;
    }

    /** Grom's page, with the code of a scanned sync QR code (grom://sync/CODE) if the app was opened by one. */
    private static String home(Intent intent) {
        Uri link = Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
        String code = link == null || !"sync".equals(link.getHost()) ? null : link.getLastPathSegment();
        boolean valid = code != null && code.matches("[0-9A-Z]{4}(-[0-9A-Z]{4}){4}");
        return "https://" + APP_HOST + "/index.html" + (valid ? "#sync=" + code : "");
    }

    /** Sign in with publik, picked on Grom's first screen. Grom opens again after it, signed in or not. */
    private void openGate(FrameLayout root) {
        if (gate != null || isDestroyed()) return;
        gate = new PublikGate(this, () -> {
            root.removeView(gate);
            gate = null;
            webView.loadUrl("https://" + APP_HOST + "/index.html");
        });
        root.addView(gate, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
    }

    /** Ask the web app to close the top layer / go back a page. Only exit when
     * it's already at the root AND back is pressed twice within 2 seconds. */
    private void handleBack() {
        if (webView == null) {
            finish();
            return;
        }
        if (gate != null) {
            gate.back();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return window.__gromBack?!!window.__gromBack():false}catch(e){return false}})()",
                result -> {
                    if ("true".equals(result)) {
                        lastBackAt = 0L;
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackAt < 2000) {
                        // Keep playback alive like a music app: send to background instead of destroying
                        moveTaskToBack(true);
                        lastBackAt = 0L;
                    } else {
                        lastBackAt = now;
                        Toast.makeText(MainActivity.this, "Press back again to exit", Toast.LENGTH_SHORT).show();
                    }
                });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    result = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        result[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            if (fileCallback != null) {
                fileCallback.onReceiveValue(result);
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** Playing with a publik account: the backend runs inside the app, so no server is needed. */
    private WebResourceResponse serveLocalBackend() {
        if (!Publik.signedIn(this)) return text(401, "Unauthorized", "text/plain", "Sign in with publik first");
        runOnUiThread(() -> Publik.startTelemetry(this));
        String answer = localBackend(new java.io.File(getFilesDir(), "library.db").getPath());
        boolean ok = answer.startsWith("{");
        return ok ? text(200, "OK", "application/json", answer) : text(500, "Error", "text/plain", answer);
    }

    private static WebResourceResponse text(int status, String reason, String mime, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, "UTF-8", status, reason, headers,
                new java.io.ByteArrayInputStream(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    private WebResourceResponse serveAsset(String path) {
        if (path == null || path.isEmpty() || path.equals("/")) {
            path = "/index.html";
        }
        String assetPath = "www" + (path.startsWith("/") ? path : "/" + path);
        AssetManager assets = getAssets();
        try {
            InputStream stream = assets.open(assetPath);
            String mime = guessMime(assetPath);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", assetPath.endsWith(".html") ? "no-cache" : "public, max-age=86400");
            return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream);
        } catch (IOException e) {
            if (!assetPath.contains(".")) {
                try {
                    InputStream fallback = assets.open("www/index.html");
                    return new WebResourceResponse("text/html", "UTF-8", fallback);
                } catch (IOException ignored) {
                }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
        }
    }

    private static String guessMime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    private boolean askedNotifications = false;

    private class PlaybackBridge {
        @JavascriptInterface
        public void updateMedia(String json) {
            if (!ownPage) return;
            PlaybackService.Info info = new PlaybackService.Info();
            try {
                org.json.JSONObject o = new org.json.JSONObject(json);
                info.id = o.optString("id", "");
                info.title = o.optString("title", "Grom");
                info.artist = o.optString("artist", "");
                info.album = o.optString("album", "");
                info.art = o.optString("art", "");
                info.durationMs = o.optLong("durationMs", 0);
                info.positionMs = o.optLong("positionMs", 0);
                info.playing = o.optBoolean("playing", false);
                info.buffering = o.optBoolean("buffering", false);
            } catch (org.json.JSONException e) {
                return;
            }
            runOnUiThread(() -> {
                if (info.playing && !askedNotifications && Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    askedNotifications = true;
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4202);
                }
                PlaybackService.update(MainActivity.this, info);
            });
        }

        @JavascriptInterface
        public void stop() {
            if (!ownPage) return;
            runOnUiThread(() -> PlaybackService.stop(MainActivity.this));
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException e) {
                return "";
            }
        }

        /** Read the latest release tag from GitHub's redirect (no API rate limit), reply via window.__gromLatest. */
        @JavascriptInterface
        public void checkUpdate() {
            if (!ownPage) return;
            new Thread(() -> {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL("https://github.com/reivering/grom/releases/latest").openConnection();
                    c.setInstanceFollowRedirects(false);
                    String loc = c.getHeaderField("Location"); // .../releases/tag/v0.2.9
                    c.disconnect();
                    if (loc == null) return;
                    String tag = loc.substring(loc.lastIndexOf('/') + 1).replaceAll("[^0-9A-Za-z.]", "");
                    runOnUiThread(() -> {
                        if (webView != null) webView.evaluateJavascript(
                                "window.__gromLatest && window.__gromLatest('" + tag + "')", null);
                    });
                } catch (Exception ignored) {
                    // offline: try again next launch
                }
            }).start();
        }

        /** Download the APK of a Grom release and hand it to the system installer (in-place update). */
        @JavascriptInterface
        public void installUpdate(String version) {
            // Only a version, so the page can't point this at another file.
            if (!ownPage || !version.matches("[0-9]{1,4}(\\.[0-9]{1,4}){1,3}")) return;
            if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                runOnUiThread(() -> {
                    Toast.makeText(MainActivity.this, "Allow Grom to install updates, then tap Update again", Toast.LENGTH_LONG).show();
                    startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName())));
                });
                updateDone("blocked");
                return;
            }
            new Thread(() -> {
                PackageInstaller installer = getPackageManager().getPackageInstaller();
                File apk = new File(getCacheDir(), "update.apk");
                int id = -1;
                try {
                    HttpURLConnection conn = (HttpURLConnection) new URL(
                            "https://github.com/reivering/grom/releases/download/v" + version + "/grom-android.apk").openConnection();
                    try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                        copy(in, out);
                    }
                    if (!isGrom(apk)) throw new IOException("Not an update of this app");
                    PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                            PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                    params.setAppPackageName(getPackageName());
                    id = installer.createSession(params);
                    installSession = id;
                    try (PackageInstaller.Session session = installer.openSession(id)) {
                        try (InputStream in = new FileInputStream(apk);
                             OutputStream out = session.openWrite("grom.apk", 0, apk.length())) {
                            copy(in, out);
                            session.fsync(out);
                        }
                        Intent status = new Intent(MainActivity.this, InstallStatus.class);
                        PendingIntent pi = PendingIntent.getBroadcast(MainActivity.this, 0, status,
                                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
                        session.commit(pi.getIntentSender());
                    }
                } catch (Exception e) {
                    if (id != -1) installer.abandonSession(id);
                    runOnUiThread(() -> Toast.makeText(MainActivity.this, "Update download failed", Toast.LENGTH_LONG).show());
                    updateDone("failed");
                } finally {
                    apk.delete();
                }
            }).start();
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[65536];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
    }

    /** Whether the file is this app, signed with the same key as the one that is running. */
    private boolean isGrom(File apk) throws PackageManager.NameNotFoundException {
        PackageManager pm = getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo update = pm.getPackageArchiveInfo(apk.getPath(), flags);
        if (update == null || !getPackageName().equals(update.packageName)) return false;
        Signature[] theirs = signers(update), ours = signers(pm.getPackageInfo(getPackageName(), flags));
        // Some Android versions don't tell for a file. The installer compares the keys itself, too,
        // because the update has this app's name.
        if (theirs == null || ours == null) return true;
        return new HashSet<>(Arrays.asList(theirs)).equals(new HashSet<>(Arrays.asList(ours)));
    }

    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    /** The update being installed. */
    private static volatile int installSession = -1;
    /** The activity that is there, for InstallStatus. Main thread only. */
    private static MainActivity current;

    /** What the system installer says about an update. Not exported, so no other app can say it. */
    public static class InstallStatus extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (current == null || intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -2) != installSession) return;
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                // setFlags: whatever else it asks for, such as access to files, is dropped.
                if (confirm != null) current.startActivity(confirm.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                // Includes the user tapping Cancel on the system install dialog.
                current.updateDone("failed");
            }
        }
    }

    private void updateDone(String result) {
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript(
                    "window.__gromUpdate && window.__gromUpdate('" + result + "')", null);
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            webView.loadUrl(home(intent)); // only what follows # differs: the page and the music stay
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        Publik.setForeground(true);
    }

    @Override
    protected void onStop() {
        Publik.setForeground(false);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        if (gate != null) gate.cancel();
        PlaybackService.listener = null;
        PlaybackService.stop(this);
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
