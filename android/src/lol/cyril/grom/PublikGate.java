package lol.cyril.grom;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.util.concurrent.CountDownLatch;

/** The publik sign-in screens, on top of Grom from picking publik until the person is signed in or goes back. */
@SuppressLint("ViewConstructor")
final class PublikGate extends FrameLayout implements Publik.GateUI {
    private final Thread thread;
    private volatile CountDownLatch answer = new CountDownLatch(0);
    private final Runnable onDone;
    private WebView signIn;
    private boolean cancelled; // main thread only
    private boolean opened; // gate thread only: the sign-in page has been shown

    /** onDone runs on the main thread, signed in or not. */
    PublikGate(Activity activity, Runnable onDone) {
        super(activity);
        this.onDone = onDone;
        setBackgroundColor(Color.BLACK);
        setClickable(true); // touches do not reach the web view below
        showProgress();
        thread = new Thread(() -> {
            try {
                Publik.ensureSignedIn(activity.getApplicationContext(), this);
                activity.runOnUiThread(() -> { if (!cancelled) onDone.run(); });
            } catch (InterruptedException ignored) {
                // the activity is gone, or the person went back
            }
        });
        thread.start();
    }

    void cancel() {
        cancelled = true;
        thread.interrupt();
        closeSignIn();
    }

    /** Back closes the sign-in page, then the gate. */
    void back() {
        if (closeSignIn()) return;
        cancel();
        onDone.run();
    }

    /** False when the sign-in page is not open. */
    boolean closeSignIn() {
        if (signIn == null) return false;
        signIn.destroy();
        signIn = null;
        // Keep nothing of the publik session. Grom itself uses no cookies.
        CookieManager.getInstance().removeAllCookies(null);
        WebStorage.getInstance().deleteOrigin(Publik.ORIGIN);
        showProgress();
        answer.countDown();
        return true;
    }

    @Override
    public void show(String body, String note, String button) throws InterruptedException {
        // The person has just pressed Sign in with publik on Grom's own screen: do not ask twice.
        if (!opened && button.equals("Sign in with publik")) {
            opened = true;
            return;
        }
        waitFor(() -> {
            LinearLayout card = column();
            card.setPadding(dp(32), dp(32), dp(32), dp(32));
            card.setGravity(Gravity.CENTER);
            TextView title = text("Sign in with publik", 22, Color.WHITE);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);
            card.addView(text(body, 16, 0xFFAAAAAA));
            if (note != null) card.addView(text(note, 13, 0xFFAAAAAA));
            Button b = new Button(getContext());
            b.setText(button);
            b.setAllCaps(false);
            b.setTextSize(16);
            b.setTextColor(Color.BLACK);
            b.setTypeface(Typeface.DEFAULT_BOLD);
            b.setPadding(dp(28), dp(14), dp(28), dp(14));
            GradientDrawable pill = new GradientDrawable();
            pill.setColor(Color.WHITE);
            pill.setCornerRadius(dp(100));
            b.setBackground(pill);
            b.setOnClickListener(v -> { showProgress(); answer.countDown(); });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
            p.topMargin = dp(20);
            card.addView(b, p);
            Button back = new Button(getContext(), null, android.R.attr.borderlessButtonStyle);
            back.setText("Back");
            back.setAllCaps(false);
            back.setTextColor(0xFFAAAAAA);
            back.setOnClickListener(v -> back());
            card.addView(back, new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));
            setContent(card);
        });
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    public void signIn(String embedUrl) throws InterruptedException {
        waitFor(() -> {
            LinearLayout page = column();
            Button close = new Button(getContext(), null, android.R.attr.borderlessButtonStyle);
            close.setText("Close");
            close.setAllCaps(false);
            close.setTextColor(Color.WHITE);
            close.setOnClickListener(v -> closeSignIn());
            LinearLayout.LayoutParams right = new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
            right.gravity = Gravity.END;
            page.addView(close, right);

            signIn = new WebView(getContext());
            signIn.getSettings().setJavaScriptEnabled(true);
            signIn.getSettings().setDomStorageEnabled(true);
            signIn.getSettings().setAllowFileAccess(false);
            signIn.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return !"https".equals(request.getUrl().getScheme()); // no link opens another app
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    if (url.startsWith(Publik.ORIGIN + "/embed/done")) post(PublikGate.this::closeSignIn);
                }
            });
            page.addView(signIn, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));
            setContent(page);
            signIn.loadUrl(embedUrl);
        });
    }

    private void waitFor(Runnable draw) throws InterruptedException {
        CountDownLatch latch = answer = new CountDownLatch(1);
        Activity activity = (Activity) getContext();
        activity.runOnUiThread(() -> { if (!activity.isDestroyed()) draw.run(); });
        latch.await();
    }

    private void showProgress() {
        removeAllViews();
        addView(new ProgressBar(getContext()), new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    }

    private void setContent(LinearLayout view) {
        removeAllViews();
        addView(view, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    private LinearLayout column() {
        LinearLayout l = new LinearLayout(getContext());
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(getContext());
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
