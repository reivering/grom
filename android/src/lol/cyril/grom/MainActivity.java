package lol.cyril.grom;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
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

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final int FILE_CHOOSER_REQUEST = 4201;
    private WebView webView;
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
                if (APP_HOST.equals(uri.getHost())) {
                    if ("/__local".equals(uri.getPath())) return serveLocalBackend();
                    if ("/__signout".equals(uri.getPath())) {
                        Publik.signOut(MainActivity.this);
                        return text(200, "OK", "application/json", "{}");
                    }
                    if ("/__publik".equals(uri.getPath())) {
                        runOnUiThread(() -> openGate(root));
                        return text(200, "OK", "text/html", "<body style=background:#000>");
                    }
                    return serveAsset(uri.getPath());
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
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

    /** Grom's page, with the code of a scanned sync QR code (grom://sync/CODE) if the app was opened by one. */
    private static String home(Intent intent) {
        Uri link = Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
        String code = link == null || link.getLastPathSegment() == null ? "" : link.getLastPathSegment().replaceAll("[^0-9A-Z-]", "");
        return "https://" + APP_HOST + "/index.html" + (code.isEmpty() ? "" : "#sync=" + code);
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

        /** Download the APK at url and hand it to the system installer (same signing key = in-place update). */
        @JavascriptInterface
        public void installUpdate(String url) {
            if (!url.startsWith("https://github.com/reivering/grom/releases/")) return;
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
                int id = -1;
                try {
                    id = installer.createSession(new PackageInstaller.SessionParams(
                            PackageInstaller.SessionParams.MODE_FULL_INSTALL));
                    try (PackageInstaller.Session session = installer.openSession(id)) {
                        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                        try (InputStream in = conn.getInputStream();
                             OutputStream out = session.openWrite("grom.apk", 0, conn.getContentLengthLong())) {
                            byte[] buf = new byte[65536];
                            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                            session.fsync(out);
                        }
                        Intent status = new Intent(MainActivity.this, MainActivity.class).setAction(ACTION_INSTALL_STATUS);
                        PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, status,
                                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
                        session.commit(pi.getIntentSender());
                    }
                } catch (Exception e) {
                    if (id != -1) installer.abandonSession(id);
                    runOnUiThread(() -> Toast.makeText(MainActivity.this, "Update download failed", Toast.LENGTH_LONG).show());
                    updateDone("failed");
                }
            }).start();
        }
    }

    private static final String ACTION_INSTALL_STATUS = "lol.cyril.grom.INSTALL_STATUS";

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
            return;
        }
        if (!ACTION_INSTALL_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            // Includes the user tapping Cancel on the system install dialog.
            updateDone("failed");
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
