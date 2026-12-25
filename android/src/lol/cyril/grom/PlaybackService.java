package lol.cyril.grom;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground "now playing" service with a real MediaSession, so Android shows the full
 * media player (album art, seek bar, controls) in the notification shade, quick settings,
 * lock screen, Bluetooth and Android Auto. Without a foreground service Android freezes the
 * app shortly after the screen turns off. Holds wake + Wi-Fi locks only while playing.
 */
public class PlaybackService extends Service {
    static final String ACTION_UPDATE = "lol.cyril.grom.UPDATE";
    static final String ACTION_TOGGLE = "lol.cyril.grom.TOGGLE";
    static final String ACTION_NEXT = "lol.cyril.grom.NEXT";
    static final String ACTION_PREV = "lol.cyril.grom.PREV";

    private static final String CHANNEL_ID = "grom_playback";
    private static final int NOTIFICATION_ID = 1;

    /** What's playing, as reported by the web app. */
    static final class Info {
        String id = "";
        String title = "Grom";
        String artist = "";
        String album = "";
        String art = "";
        long durationMs = 0;
        long positionMs = 0;
        boolean playing = false;
        boolean buffering = false;
    }

    /** Set by MainActivity; receives toggle/play/pause/next/prev/seek:<ms>. */
    interface CommandListener { void onCommand(String cmd); }
    static CommandListener listener;

    private static volatile Info latest = new Info();

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private MediaSession session;
    private Info info = new Info();
    private String artKey = "";
    private Bitmap art;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    static void update(Context ctx, Info next) {
        latest = next;
        Intent i = new Intent(ctx, PlaybackService.class).setAction(ACTION_UPDATE);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception ignored) {
            // Background start not allowed right now (e.g. app not in foreground); ignore.
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, PlaybackService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "grom:playback");
        wakeLock.setReferenceCounted(false);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) {
            int mode = Build.VERSION.SDK_INT >= 29
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wm.createWifiLock(mode, "grom:playback");
            wifiLock.setReferenceCounted(false);
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "Now playing", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            ch.setSound(null, null);
            ch.enableVibration(false);
            getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }

        session = new MediaSession(this, "Grom");
        session.setSessionActivity(openAppIntent());
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play"); }
            @Override public void onPause() { send("pause"); }
            @Override public void onStop() { send("pause"); }
            @Override public void onSkipToNext() { send("next"); }
            @Override public void onSkipToPrevious() { send("prev"); }
            @Override public void onSeekTo(long pos) {
                info.positionMs = pos;
                applyState();
                send("seek:" + pos);
            }
        });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_TOGGLE.equals(action)) {
            send("toggle");
        } else if (ACTION_NEXT.equals(action)) {
            send("next");
        } else if (ACTION_PREV.equals(action)) {
            send("prev");
        } else if (ACTION_UPDATE.equals(action)) {
            info = latest;
            loadArtIfNeeded();
            applyMetadata();
            applyState();
        }

        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
        setLocks(info.playing);
        return START_NOT_STICKY;
    }

    private void send(String cmd) {
        CommandListener l = listener;
        if (l != null) l.onCommand(cmd);
    }

    private void setLocks(boolean on) {
        if (on) {
            if (!wakeLock.isHeld()) wakeLock.acquire();
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } else {
            if (wakeLock.isHeld()) wakeLock.release();
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        }
    }

    // ---------- MediaSession ----------

    private void applyMetadata() {
        MediaMetadata.Builder m = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_MEDIA_ID, info.id)
                .putString(MediaMetadata.METADATA_KEY_TITLE, info.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, info.artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, info.album)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, info.title)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, info.artist);
        if (info.durationMs > 0) m.putLong(MediaMetadata.METADATA_KEY_DURATION, info.durationMs);
        if (art != null) {
            m.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
            m.putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, art);
        }
        session.setMetadata(m.build());
    }

    private void applyState() {
        int state = info.buffering
                ? PlaybackState.STATE_BUFFERING
                : info.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        float speed = info.playing && !info.buffering ? 1f : 0f;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                        | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_SEEK_TO)
                .setState(state, info.positionMs, speed, SystemClock.elapsedRealtime())
                .build());
    }

    /** Fetch the cover (http URL or data: URL) off the main thread, then refresh. */
    private void loadArtIfNeeded() {
        final String key = info.art == null ? "" : info.art;
        if (key.equals(artKey)) return;
        artKey = key;
        art = null;
        if (key.isEmpty()) return;
        io.execute(() -> {
            Bitmap bmp = decodeArt(key);
            if (bmp == null) return;
            main.post(() -> {
                if (!key.equals(artKey)) return;
                art = bmp;
                applyMetadata();
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                nm.notify(NOTIFICATION_ID, buildNotification());
            });
        });
    }

    private static final int MAX_ART_BYTES = 10_000_000;

    private static Bitmap decodeArt(String src) {
        try {
            byte[] bytes;
            if (src.startsWith("data:")) {
                bytes = Base64.decode(src.substring(src.indexOf(',') + 1), Base64.DEFAULT);
            } else {
                URL url = new URL(src);
                HttpURLConnection c = null;
                for (int hops = 0; hops < 5; hops++) {
                    c = (HttpURLConnection) url.openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(8000);
                    c.setInstanceFollowRedirects(false);
                    int code = c.getResponseCode();
                    String loc = c.getHeaderField("Location");
                    if (code >= 300 && code < 400 && loc != null) {
                        URL next = new URL(url, loc);
                        c.disconnect();
                        // Grom's server may lead to a cover service, but nobody to an address in the home network.
                        if (!"https".equals(next.getProtocol()) && !next.getHost().equals(url.getHost())) return null;
                        url = next;
                        continue;
                    }
                    break;
                }
                if (c == null || c.getResponseCode() != 200) return null;
                try (InputStream in = c.getInputStream()) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) {
                        out.write(buf, 0, n);
                        if (out.size() > MAX_ART_BYTES) return null;
                    }
                    bytes = out.toByteArray();
                } finally {
                    c.disconnect();
                }
            }
            // A small file can hold a picture that doesn't fit in memory: read it already made smaller.
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            options.inJustDecodeBounds = false;
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 1280) options.inSampleSize *= 2;
            Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            if (bmp == null) return null;
            int max = Math.max(bmp.getWidth(), bmp.getHeight());
            if (max > 640) {
                float s = 640f / max;
                bmp = Bitmap.createScaledBitmap(bmp,
                        Math.round(bmp.getWidth() * s), Math.round(bmp.getHeight() * s), true);
            }
            return bmp;
        } catch (Exception e) {
            return null;
        }
    }

    // ---------- Notification ----------

    private PendingIntent openAppIntent() {
        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent servicePending(String action, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction(action);
        return PendingIntent.getService(this, code, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action action(int icon, String label, String act, int code) {
        return new Notification.Action.Builder(
                Icon.createWithResource(this, icon), label, servicePending(act, code)).build();
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_grom)
                .setContentTitle(info.title)
                .setContentText(info.artist)
                .setContentIntent(openAppIntent())
                .setOngoing(info.playing)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .addAction(action(R.drawable.ic_np_prev, "Previous", ACTION_PREV, 1))
                .addAction(action(info.playing ? R.drawable.ic_np_pause : R.drawable.ic_np_play,
                        info.playing ? "Pause" : "Play", ACTION_TOGGLE, 2))
                .addAction(action(R.drawable.ic_np_next, "Next", ACTION_NEXT, 3))
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
        if (art != null) b.setLargeIcon(art);
        if (Build.VERSION.SDK_INT >= 31) {
            b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return b.build();
    }

    @Override
    public void onDestroy() {
        setLocks(false);
        if (session != null) {
            session.setActive(false);
            session.release();
        }
        io.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
