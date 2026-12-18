package com.flick.app;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.RoundedCorner;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import android.webkit.WebViewClient;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final String TAG = "Flick";
    private static final int REQ_PICK = 41;

    WebView web;
    final Handler ui = new Handler(Looper.getMainLooper());
    volatile float insetTop = 28, insetBottom = 16, insetLeft = 0, insetRight = 0, cornerRadius = 0;
    private Discovery discovery;
    private Transfers transfers;
    private volatile boolean ready = false;
    private final ArrayList<String> queue = new ArrayList<String>();
    private String devId, devName;
    private volatile AppLock lock;                   // "Lock Flick" (Settings)

    AppLock lock() { return lock; }

    private String crashLater;                       // what made Flick close, shown once Lock Flick is unlocked (main thread)

    /** Lock Flick was unlocked (main thread): a crash report that waited for it shows now. */
    void unlocked() {
        String c = crashLater;
        crashLater = null;
        if (c == null) return;
        try { startActivity(new Intent(this, CrashActivity.class).putExtra(CrashActivity.EXTRA, c)); }
        catch (Throwable e) { /* Settings › Send feedback still offers it */ }
    }

    // ------------------------------------------------------------ lifecycle
    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Flick closed unexpectedly last time: say what happened (once), instead of starting as usual. Not when it was
        // opened to take something (another app's share, the phone on a USB cable): that would be lost behind the report
        // and its Open Flick; the report waits for the next time Flick is opened as usual
        String crash = null;
        Intent launch = getIntent();
        String act = launch == null ? null : launch.getAction();
        boolean taking = act != null && !Intent.ACTION_MAIN.equals(act) && (launch.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0;
        if (!taking) { try { crash = CrashReport.take(this); } catch (Throwable e) { /* ignore */ } }
        if (crash != null && !crash.contains("CrashActivity")) {     // (never a loop of crash screens)
            // with Lock Flick on it waits until Flick is unlocked: what went wrong can name a file or a device
            if (AppLock.on(this) && AppLock.secure(this)) crashLater = crash;
            else {
                try { startActivity(new Intent(this, CrashActivity.class).putExtra(CrashActivity.EXTRA, crash)); finish(); return; }
                catch (Throwable e) { /* start as usual */ }
            }
        }
        Page.attach(this);                           // background features reach the page through it
        lock = new AppLock(this);
        setupWindow();
        if (Build.VERSION.SDK_INT >= 33) Api33.onBack(this);

        try {
            web = new WebView(this);
        } catch (Throwable e) {
            // Android's WebView is missing, turned off or being updated this very moment: said so, instead of Flick
            // closing at once (and again after "Open Flick" on the crash report)
            Log.w(TAG, "no WebView: " + e);
            lock = null;
            noWebView();
            return;
        }
        web.setBackgroundColor(Color.BLACK);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setHapticFeedbackEnabled(true);
        web.setLongClickable(false);
        web.setOnLongClickListener(new View.OnLongClickListener() { @Override public boolean onLongClick(View v) { return true; } });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        // the page's text at the size the user picked for the phone (Settings › Display › Font size), before it's drawn
        zoom = textZoom(getResources().getConfiguration());
        s.setTextZoom(zoom);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setMediaPlaybackRequiresUserGesture(false);   // muted animation previews in the picker
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.addJavascriptInterface(new Bridge(this), "FlickNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri uri = req.getUrl();
                String u = uri != null ? uri.toString() : null;
                if (u == null || !u.startsWith("https://flick.local/")) return null;
                if ("/t".equals(uri.getPath())) return Thumbs.respond(MainActivity.this, uri);
                if (uri.getPath() != null && uri.getPath().startsWith("/hand/")) return handFile(uri.getPath().substring(6));
                if (uri.getPath() != null && uri.getPath().startsWith("/notice/")) return noticeFile(uri.getPath().substring(8));
                if (uri.getPath() != null && uri.getPath().startsWith("/sound/")) return soundFile(uri.getPath().substring(7));
                return Library.get(MainActivity.this).intercept(u);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) { return true; }
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                renderGone(view, detail != null && detail.didCrash());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public Bitmap getDefaultVideoPoster() {
                // no grey play-button placeholder while a preview clip loads
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
            @Override
            public void onPermissionRequest(final PermissionRequest req) {
                // Air grab: only the camera, only for Flick's own page, and only once Android allowed Flick to use it
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        boolean video = false;
                        for (String r : req.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) video = true;
                        String origin = String.valueOf(req.getOrigin());
                        boolean ours = origin.startsWith("file:") || origin.startsWith("https://flick.local");
                        if (video && ours && cameraGranted()) req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        else req.deny();
                    }
                });
            }
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, "js: " + m.message() + " @" + m.lineNumber());
                return true;
            }
        });
        web.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets in) {
                readInsets(in);
                return in;
            }
        });
        setContentView(web);
        lock.onCreate();                             // covered from the start when Flick is locked
        oldWebView();
        web.loadUrl("file:///android_asset/www/index.html");
        // a share is handled once: not again when Android restores the activity after killing the app (state != null)
        if (state == null) handleIntent(getIntent());
        io().execute(new Runnable() {
            @Override
            public void run() {
                // sends that were under way when Flick was closed carry on (Sends reads what was written down)
                try { Sends.get(getApplicationContext()); } catch (Throwable e) { Log.w(TAG, "sends: " + e); }
                try { if (!Store.play(getApplicationContext())) Updater.cleanupInstalled(getApplicationContext()); } catch (Throwable e) { /* ignore */ }
                // what a killed app left half-done: downloads in Download/Flick, imports onto the shelf
                try { if (Files.granted(getApplicationContext())) Files.sweepParts(); } catch (Throwable e) { /* ignore */ }
                try { Library.get(getApplicationContext()).sweep(); } catch (Throwable e) { /* ignore */ }
            }
        });
        Thumbs.trimSoon(this);                       // the thumbnail cache stays a reasonable size
        try { Peers.get(this).opened(this); opened = true; } catch (Throwable e) { Log.w(TAG, "peers: " + e); }   // other phones can send here
        // a USB cable to a computer: the page hears it at once, and a PC over the cable is looked for fast
        usb = new UsbWatch.Listener() {
            @Override public void changed(boolean cable, boolean tether) { if (cable) { try { discovery().boost(8000); } catch (Throwable e) { /* ignore */ } } }
        };
        UsbWatch.start(this, usb);
        UsbPeer.start(this);                         // another phone on the same cable
    }

    /** What shows when there's no WebView to show the page with; a tap tries again. */
    private void noWebView() {
        message("Flick shows its screen with Android System WebView, and that isn't available right now: it may be "
                + "updating, or turned off.\n\nTap to try again, or turn it on in Settings › Apps › Android System WebView.");
    }

    /** The Chromium version the page's screens are made for: on an older Android System WebView they still work, plainer. */
    static final int WEBVIEW_MIN = 87;

    /**
     * An Android System WebView that was never updated (no Play updates, updates turned off) draws the page with an old
     * engine: it works, plainer than it should look. Said once for each such version, in a short note that doesn't stop
     * anything, with what to update.
     */
    private void oldWebView() {
        try {
            // (the engine's own version, from its user agent: a vendor's WebView package may number itself its own way)
            String ua = web != null ? web.getSettings().getUserAgentString() : null;
            int major = chromeMajor(ua != null && ua.length() > 0 ? ua : WebSettings.getDefaultUserAgent(this));
            if (major <= 0 || major >= WEBVIEW_MIN) return;
            SharedPreferences p = getSharedPreferences("flick", MODE_PRIVATE);
            if (p.getInt("oldWebViewSaid", 0) == major) return;
            p.edit().putInt("oldWebViewSaid", major).apply();
            Toast.makeText(this, "Flick looks best with a newer Android System WebView. Update “Android System WebView” "
                    + "in the Play Store.", Toast.LENGTH_LONG).show();
        } catch (Throwable e) { /* (nothing to say then) */ }
    }

    /** "... Chrome/86.0.4240.198 Mobile ..." -> 86; 0 when it can't be read (then nothing is said). */
    static int chromeMajor(String ua) {
        if (ua == null) return 0;
        int at = ua.indexOf("Chrome/");
        if (at < 0) return 0;
        int i = at + 7, n = 0, d = 0;
        while (i < ua.length() && Character.isDigit(ua.charAt(i)) && d < 6) { n = n * 10 + (ua.charAt(i++) - '0'); d++; }
        return d == 0 ? 0 : n;
    }

    /** A few words instead of the page; a tap tries again (a new page). */
    private void message(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        t.setGravity(Gravity.CENTER);
        int pad = Math.round(32 * getResources().getDisplayMetrics().density);
        t.setPadding(pad, pad, pad, pad);
        t.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { crashedAt = 0; recreate(); } });
        setContentView(t);
    }

    // ------------------------------------------------------------ the page's renderer
    private static long crashedAt;                   // when the page last crashed on screen (elapsedRealtime; main thread)
    private static boolean remadeUnseen;             // a page was made anew out of sight since Flick was last on screen
    private boolean visible, gone, remaking, opened;
    private UsbWatch.Listener usb;                   // what the USB cable's news reaches this activity through (until onDestroy)

    /**
     * The page's renderer is gone: Android needed its memory (mostly while Flick is out of sight), or it crashed. That
     * WebView can't be used again: it goes now, and whatever was on its way to it goes nowhere. On screen, a new page is
     * made at once, unless the page crashed there within the last minute too: then Flick says so and a tap tries again
     * (a page that crashes as it starts would otherwise come back and crash for good). Out of sight, a new page is made
     * once, ready for when the user comes back; if Android kills that one as well, the next is made when Flick is back on
     * screen, not again and again for nobody while memory is short.
     */
    private void renderGone(WebView view, boolean crashed) {
        if (view == null || view != web) return;
        web = null;
        try { if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view); } catch (Throwable e) { /* ignore */ }
        try { view.destroy(); } catch (Throwable e) { /* ignore */ }
        if (visible) {
            long now = SystemClock.elapsedRealtime();
            boolean again = crashed && crashedAt > 0 && now - crashedAt < 60000;
            if (crashed) crashedAt = now;
            if (!again) { remake(); return; }
            if (lock != null) { lock.onDestroy(); lock = null; }      // (nothing of the page is left to cover)
            message("Flick's screen stopped unexpectedly.\n\nTap to try again.");
        } else if (!remadeUnseen) {
            remadeUnseen = true;
            remake();
        } else {
            gone = true;                                 // made anew in onStart
        }
    }

    private void remake() {
        if (remaking) return;
        remaking = true;
        ui.post(new Runnable() { @Override public void run() { recreate(); } });
    }

    // ------------------------------------------------------------ the phone's font size
    private volatile int zoom = 100;                 // the page's text, in percent of its own sizes

    /**
     * The page's text zoom for Android's font size, in percent: from Android's Small (85) to 200 (Android 14's largest;
     * past that Flick's rows can't hold the text). Text grows, and what's sized by it (em, rem); px and pictures don't.
     */
    static int textZoom(android.content.res.Configuration c) {
        float f = c == null || !(c.fontScale > 0) ? 1f : c.fontScale;
        return Math.max(85, Math.min(200, Math.round(f * 100)));
    }

    // The font size changed while Flick runs (the manifest keeps the activity through it): the page follows at once,
    // and hears so ({t:"font", zoom: percent})
    @Override
    public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        int z = textZoom(c);
        if (z == zoom || web == null) return;
        zoom = z;
        web.getSettings().setTextZoom(z);
        try { JSONObject o = new JSONObject(); o.put("t", "font"); o.put("zoom", z); emit(o.toString()); } catch (Throwable e) { /* ignore */ }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
        if (gone) { gone = false; remake(); }        // the page went while Flick was out of sight: a new one now
        if (lock != null) lock.onStart();            // locks again after more than 30 s away
        try { Peers.get(this).visible(true); } catch (Throwable e) { /* ignore */ }   // other phones' broadcasts reach it
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        emitEvent("resume");
        onScreen = true;
        remadeUnseen = false;
        Updater u = Updater.peek();
        if (u != null) u.onResume(this);
        Page.onResume(this);                         // features
        if (lock != null && !remaking) lock.onResume();   // (being made anew: the new one asks)
        if (settingsFor != 0) { int req = settingsFor; settingsFor = 0; answered(req); }
        nearbyWifiToo();
    }

    // Android hands the clipboard over only while Flick's window has focus, which can come a moment after onResume
    private final Object focus = new Object();
    private volatile boolean focused;

    @Override
    public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        focused = has;
        if (has) synchronized (focus) { focus.notifyAll(); }
    }

    /** Waits (never on the main thread) until Flick's window has focus, at most ms. True when it has. */
    boolean awaitFocus(long ms) {
        long end = SystemClock.uptimeMillis() + ms;
        synchronized (focus) {
            while (!focused && !hasWindowFocus()) {
                long left = end - SystemClock.uptimeMillis();
                if (left <= 0) return false;
                try { focus.wait(left); } catch (InterruptedException e) { return false; }
            }
        }
        return true;
    }

    @Override
    protected void onPause() {
        onScreen = false;
        emitEvent("pause");
        if (lock != null) lock.onPause();
        super.onPause();
    }

    @Override
    protected void onStop() {
        visible = false;
        if (lock != null) lock.onStop();
        try { Peers.get(this).visible(false); } catch (Throwable e) { /* ignore */ }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (lock != null) lock.onDestroy();
        if (opened) { try { Peers.get(this).closed(); } catch (Throwable e) { /* ignore */ } }
        Page.detach(this);                           // features
        if (usb != null) { UsbWatch.forget(usb); usb = null; }
        Updater u = Updater.peek();
        if (u != null) u.detach(this);
        if (discovery != null) discovery.setActive(false);
        if (btLink != null) btLink.setWanted(false);
        if (web != null) { web.destroy(); web = null; }
        // this activity's own threads: work already handed to them finishes, nothing new starts
        synchronized (this) {
            if (ioPool != null) ioPool.shutdown();
            if (transfers != null) transfers.shutdown();
        }
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() { back(); }

    /**
     * Back: the lock screen, then the page (a sheet, Settings...), then Flick goes behind the other apps. Android 16
     * (for an app that targets it) no longer calls onBackPressed: Api33 registers this as the window's back callback,
     * which older targets ignore.
     */
    void back() {
        if (lock != null && lock.onBack()) return;
        if (web == null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("(window.__back&&window.__back())?'1':'0'", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
                if (v == null || !v.contains("1")) moveTaskToBack(true);
            }
        });
    }

    // ------------------------------------------------------------ window / insets
    @SuppressWarnings("deprecation")
    private void setupWindow() {
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
        if (Build.VERSION.SDK_INT >= 29) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            try { Api30.edgeToEdge(w); } catch (Throwable e) { Log.w(TAG, "edge to edge: " + e); }   // looks only: never fatal
        } else {
            w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @SuppressWarnings("deprecation")
    private void readInsets(WindowInsets in) {
        float d = getResources().getDisplayMetrics().density;
        int top, bottom, left, right;
        if (Build.VERSION.SDK_INT >= 30) {
            int[] tb = Api30.insets(in);
            top = tb[0]; bottom = tb[1]; left = tb[3]; right = tb[4];
            // Drawn edge to edge, Flick gets no adjustResize: the keyboard covered the page and the field being typed
            // in. The page is made shorter by the keyboard instead (the field then scrolls into view, as adjustResize
            // did), and the bars' inset under the keyboard no longer counts.
            keyboard(tb[2]);
            bottom = Math.max(0, bottom - tb[2]);
        } else {
            top = in.getSystemWindowInsetTop();
            bottom = in.getSystemWindowInsetBottom();
            left = in.getSystemWindowInsetLeft();
            right = in.getSystemWindowInsetRight();
            if (Build.VERSION.SDK_INT >= 28 && in.getDisplayCutout() != null) {
                top = Math.max(top, in.getDisplayCutout().getSafeInsetTop());
                left = Math.max(left, in.getDisplayCutout().getSafeInsetLeft());
                right = Math.max(right, in.getDisplayCutout().getSafeInsetRight());
            }
        }
        insetTop = top / d;
        insetBottom = bottom / d;
        insetLeft = left / d;
        insetRight = right / d;
        if (Build.VERSION.SDK_INT >= 31) {
            int r = Api31.corner(in);
            if (r > 0) cornerRadius = r / d;
        }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "insets");
            o.put("top", insetTop);
            o.put("bottom", insetBottom);
            o.put("left", insetLeft);
            o.put("right", insetRight);
            emit(o.toString());
        } catch (Throwable e) { /* ignore */ }
    }

    /** The keyboard's height over the bottom of the window (px): the page's view (with the lock's cover) ends above it. */
    private void keyboard(int px) {
        View box = web == null || !(web.getParent() instanceof View) ? null : (View) web.getParent();
        if (box != null && box.getPaddingBottom() != px) box.setPadding(0, 0, 0, px);
    }

    @TargetApi(30)
    static final class Api30 {
        @SuppressWarnings("deprecation")
        static void edgeToEdge(Window w) {
            if (Build.VERSION.SDK_INT < 35) w.setDecorFitsSystemWindows(false);
            // the controller belongs to the window's decor view: make it first (Android 17 crashes when there's none yet)
            w.getDecorView();
            WindowInsetsController c = w.getInsetsController();
            if (c != null) c.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
        /** {top, bottom, imeBottom, left, right} of the bars and cutout, and how far the keyboard reaches up from the bottom. */
        static int[] insets(WindowInsets in) {
            Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            return new int[]{i.top, i.bottom, in.getInsets(WindowInsets.Type.ime()).bottom, i.left, i.right};
        }
    }

    @TargetApi(33)
    static final class Api33 {
        static void onBack(final MainActivity a) {
            a.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    new android.window.OnBackInvokedCallback() {
                        @Override public void onBackInvoked() { a.back(); }
                    });
        }
    }

    @TargetApi(31)
    static final class Api31 {
        static int corner(WindowInsets in) {
            RoundedCorner rc = in.getRoundedCorner(RoundedCorner.POSITION_TOP_LEFT);
            return rc == null ? 0 : rc.getRadius();
        }
    }

    // ------------------------------------------------------------ JS events
    void pageReady() {
        ui.post(new Runnable() {
            @Override
            public void run() {
                ready = true;
                ArrayList<String> q;
                synchronized (queue) { q = new ArrayList<String>(queue); queue.clear(); }
                for (String s : q) evalScript(s);
                // ringing since before this page was there (opened from the ringing notification, say): its event went
                // to no page, and the page shows Stop only when told
                if (Ringer.ringing()) evalScript(script("{\"t\":\"ring\",\"on\":true}"));
            }
        });
    }

    void emit(String json) {
        // the script is made on the caller's thread (a folder of 8,000 photos is megabytes to quote): the main thread
        // only hands it to the page
        final String script = script(json);
        ui.post(new Runnable() {
            @Override
            public void run() {
                if (!ready) { synchronized (queue) { if (queue.size() < 200) queue.add(script); } return; }
                evalScript(script);
            }
        });
    }

    private void evalScript(String script) {
        if (web == null) return;
        web.evaluateJavascript(script, null);
    }

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    /** The script that hands an event to the page: its JSON as a JS string (the page's JSON.parse is the quick way in). */
    static String script(String json) {
        int n = json.length();
        StringBuilder b = new StringBuilder(n + n / 6 + 48);
        b.append("window.__native&&window.__native(\"");
        for (int i = 0; i < n; i++) {
            char ch = json.charAt(i);
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20 || ch == '\u2028' || ch == '\u2029') {
                b.append("\\u").append(HEX[ch >> 12 & 15]).append(HEX[ch >> 8 & 15]).append(HEX[ch >> 4 & 15]).append(HEX[ch & 15]);
            } else b.append(ch);
        }
        return b.append("\")").toString();
    }

    void toast(String msg) {
        try { JSONObject o = new JSONObject(); o.put("t", "toast"); o.put("msg", msg); emit(o.toString()); } catch (Throwable e) { /* ignore */ }
    }

    void emitEvent(String t) {
        try { JSONObject o = new JSONObject(); o.put("t", t); emit(o.toString()); } catch (Throwable e) { /* ignore */ }
    }

    // ------------------------------------------------------------ storage access
    private static final int REQ_STORAGE = 42;
    private static final int REQ_BT = 43;
    private static final int REQ_CAMERA = 45;
    private static final int REQ_NEARBY = 48;

    // ------------------------------------------------------------ the camera, for Air grab (asked once)
    boolean cameraGranted() {
        return Build.VERSION.SDK_INT < 23 || checkSelfPermission(android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }
    /** "granted", or "ask" (Android will show its question), or "blocked" (it won't anymore: only Settings can change it). */
    String cameraState() {
        if (cameraGranted()) return "granted";
        boolean asked = getSharedPreferences("flick", MODE_PRIVATE).getBoolean("camAsked", false);
        if (asked && Build.VERSION.SDK_INT >= 23 && !shouldShowRequestPermissionRationale(android.Manifest.permission.CAMERA)) return "blocked";
        return "ask";
    }
    void askCamera() {
        if (cameraGranted()) { emitEvent("camera"); return; }
        if ("blocked".equals(cameraState())) {
            try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }
            catch (Throwable e) { toast("Open Settings › Apps › Flick › Permissions to allow the camera"); }
            return;
        }
        getSharedPreferences("flick", MODE_PRIVATE).edit().putBoolean("camAsked", true).apply();
        requestPermissions(new String[]{android.Manifest.permission.CAMERA}, REQ_CAMERA);
    }

    // Not one of the app's files: answered "not found" here. Left to the WebView (null), the request went out to the
    // network, where there is no flick.local to ask.
    private static WebResourceResponse noAsset() {
        WebResourceResponse r = Thumbs.empty(404);
        java.util.Map<String, String> h = new java.util.HashMap<String, String>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-cache");
        r.setResponseHeaders(h);
        return r;
    }

    // the hand tracker's files (assets/www/hand/), for the page's fetch: a file:// page can't fetch files
    private WebResourceResponse handFile(String name) {
        if (!name.matches("[a-z0-9-]+\\.(wasm|fhm|js)")) return noAsset();
        try {
            String mime = name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".js") ? "text/javascript" : "application/octet-stream";
            WebResourceResponse r = new WebResourceResponse(mime, null, getAssets().open("www/hand/" + name));
            java.util.Map<String, String> h = new java.util.HashMap<String, String>();
            h.put("Access-Control-Allow-Origin", "*");
            h.put("Cache-Control", "no-cache");
            r.setResponseHeaders(h);
            return r;
        } catch (Throwable e) { return noAsset(); }
    }
    // a license's text (Settings > Help > Open-source notices), for the page's fetch, as the hand tracker's files are
    private WebResourceResponse noticeFile(String name) {
        String asset = "inter".equals(name) ? "www/fonts/Inter-LICENSE.txt" : "mediapipe".equals(name) ? "www/hand/LICENSE-MediaPipe.txt" : null;
        if (asset == null) return noAsset();
        try {
            WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", getAssets().open(asset));
            java.util.Map<String, String> h = new java.util.HashMap<String, String>();
            h.put("Access-Control-Allow-Origin", "*");
            h.put("Cache-Control", "no-cache");
            r.setResponseHeaders(h);
            return r;
        } catch (Throwable e) { return noAsset(); }
    }
    // an animation's sound (assets/www/sounds/), for the page's fetch, as the hand tracker's files are
    private WebResourceResponse soundFile(String name) {
        if (!name.matches("[a-z]+\\.ogg")) return noAsset();
        try {
            WebResourceResponse r = new WebResourceResponse("audio/ogg", null, getAssets().open("www/sounds/" + name));
            java.util.Map<String, String> h = new java.util.HashMap<String, String>();
            h.put("Access-Control-Allow-Origin", "*");
            h.put("Cache-Control", "no-cache");
            r.setResponseHeaders(h);
            return r;
        } catch (Throwable e) { return noAsset(); }
    }
    private BtLink btLink;

    synchronized BtLink btLink() {
        if (btLink == null) {
            btLink = new BtLink(this, new BtLink.Listener() {
                @Override
                public void onBt(String state, org.json.JSONObject pc) {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject();
                        o.put("t", "bt");
                        o.put("state", state);
                        if (pc != null) o.put("pc", pc);
                        emit(o.toString());
                    } catch (Throwable e) { /* ignore */ }
                }
            });
        }
        return btLink;
    }

    /** Finding phones that aren't on this Wi-Fi (Bluetooth): Android's "Nearby devices" question (location on 10 and 11). */
    void askNearby() {
        if (!BleLink.supported(this) || BleLink.permitted(this)) return;
        String[] what = Build.VERSION.SDK_INT >= 31
                ? new String[]{android.Manifest.permission.BLUETOOTH_SCAN, android.Manifest.permission.BLUETOOTH_ADVERTISE, android.Manifest.permission.BLUETOOTH_CONNECT}
                : new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION};
        if (wontAsk("nearbyAsked", what)) appSettings(REQ_NEARBY); else BleLink.ask(this, REQ_NEARBY);
    }

    // ------------------------------------------------------------ Android's questions
    // A button that asks for a permission never does nothing: once Android won't show its question any more (the user said
    // no twice, or "Don't ask again" on Android 9 and 10: Android then answers no at once and shows nothing), Flick's page
    // in Android's settings opens instead, where it can still be allowed.

    /** Android's question for perms, or Flick's settings when Android won't ask. key: see wontAsk. */
    private void ask(String key, String[] perms, int req) {
        if (wontAsk(key, perms)) appSettings(req); else requestPermissions(perms, req);
    }

    /**
     * Android was asked for perms before (noted under key, the first time this is asked) and wouldn't show its question
     * again for any of them that isn't allowed.
     */
    boolean wontAsk(String key, String... perms) {
        SharedPreferences p = getSharedPreferences("flick", MODE_PRIVATE);
        if (!p.getBoolean(key, false)) { p.edit().putBoolean(key, true).apply(); return false; }
        boolean missing = false;
        for (String x : perms) {
            if (checkSelfPermission(x) == android.content.pm.PackageManager.PERMISSION_GRANTED) continue;
            if (shouldShowRequestPermissionRationale(x)) return false;   // a no once: Android asks again
            missing = true;
        }
        return missing;
    }

    /** Flick's page in Android's settings (its permissions are there), in place of Android's question req. */
    void appSettings(int req) { settings(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())), req); }

    // what Flick asked for when it opened a settings page instead of Android's question: when the user is back, it's
    // taken as that question's answer (allowed there, or not)
    private int settingsFor;

    void settings(Intent i, int req) {
        try { startActivity(i); settingsFor = req; }
        catch (Throwable e) { toast("Open Settings › Apps › Flick › Permissions to allow it"); }
    }

    // Bluetooth's "Nearby devices" allowed (by an older Flick) but not Wi-Fi Direct's, the same question on Android 13 and
    // newer: asked once, which Android answers at once without asking the user again (the same group of permissions)
    private void nearbyWifiToo() {
        try {
            if (!WifiDirect.needsAsk(this) || !BleLink.supported(this) || !BleLink.permitted(this)) return;
            android.content.SharedPreferences p = getSharedPreferences("flick", MODE_PRIVATE);
            if (p.getBoolean("nearbyWifiAsked", false)) return;
            p.edit().putBoolean("nearbyWifiAsked", true).apply();
            requestPermissions(new String[]{android.Manifest.permission.NEARBY_WIFI_DEVICES}, REQ_NEARBY);
        } catch (Throwable e) { /* asked with Bluetooth's next time */ }
    }

    /** Android 12+ asks once before Flick may use paired Bluetooth devices. */
    void askBluetooth() {
        if (Build.VERSION.SDK_INT >= 31 && !BtLink.permitted(this)) ask("btAsked", new String[]{android.Manifest.permission.BLUETOOTH_CONNECT}, REQ_BT);
    }
    private java.util.concurrent.ExecutorService ioPool;

    synchronized java.util.concurrent.ExecutorService io() {
        if (ioPool == null) ioPool = java.util.concurrent.Executors.newFixedThreadPool(2);
        return ioPool;
    }

    /**
     * Answers the page's request req with json, a JSON object as Files and the rest make it: put into the event as it
     * is (a big folder's listing is megabytes; parsing it again and writing it out again took a while).
     */
    void result(String req, String json) {
        try {
            String t = json == null ? "" : json.trim();
            if (!t.startsWith("{") || !t.endsWith("}")) t = new JSONObject(t).toString();   // (throws when it isn't one)
            emit("{\"t\":\"res\",\"req\":" + JSONObject.quote(req) + ",\"data\":" + t + "}");
        } catch (Throwable e) { /* ignore */ }
    }

    @SuppressWarnings("deprecation")
    void askStorage() {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Throwable e) {
                try { startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)); }
                catch (Throwable x) { toast("Open Settings › Apps › Flick › Permissions to allow file access"); }
            }
        } else {
            ask("storageAsked", new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        answered(req);
    }

    // Android answered question req (or the user is back from the settings page opened instead): the page, and what
    // waits for that permission, hear so
    private void answered(int req) {
        if (req == REQ_STORAGE) emitEvent("storage");
        if (req == REQ_BT) emitEvent("bt-perm");
        if (req == REQ_CAMERA) emitEvent("camera");
        if (req == REQ_NEARBY) { try { Peers.get(this).bluetoothChanged(); } catch (Throwable e) { /* ignore */ } emitEvent("ble-perm"); }
        Page.onPermissions(this, req);               // features
    }

    // ------------------------------------------------------------ services
    synchronized Discovery discovery() {
        if (discovery == null) {
            discovery = new Discovery(this, deviceId(), deviceName(), new Discovery.Listener() {
                @Override
                public void onPcs(String json) {
                    try {
                        JSONObject o = new JSONObject();
                        o.put("t", "pcs");
                        o.put("list", new JSONArray(json));
                        emit(o.toString());
                    } catch (Throwable e) { /* ignore */ }
                }
            });
        }
        return discovery;
    }

    Updater updater() { return Updater.get(this); }

    private volatile boolean onScreen = false;
    boolean isOnScreen() { return onScreen; }

    synchronized Transfers transfers() {
        if (transfers == null) {
            transfers = new Transfers(this, Library.get(this), new Transfers.Emitter() {
                @Override public void emit(JSONObject o) { MainActivity.this.emit(o.toString()); }
            });
        }
        return transfers;
    }

    synchronized String deviceId() {
        if (devId == null) {
            SharedPreferences p = getSharedPreferences("flick", 0);
            devId = p.getString("device", null);
            if (devId == null) { devId = UUID.randomUUID().toString(); p.edit().putString("device", devId).apply(); }
        }
        return devId;
    }

    String deviceName() {
        if (devName == null) {
            String n = null;
            try { n = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME); } catch (Throwable e) { /* ignore */ }
            if (n == null || n.trim().length() == 0) {
                String model = Build.MODEL == null ? "Android" : Build.MODEL;
                String man = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
                n = model.toLowerCase().startsWith(man.toLowerCase()) ? model : (man.length() > 0 ? Character.toUpperCase(man.charAt(0)) + man.substring(1) + " " : "") + model;
            }
            devName = n.trim();
        }
        return devName;
    }

    // ------------------------------------------------------------ adding files
    private String pickTag;                          // what the page called the pick open now (its 'added' event says it)

    void launchPicker(String kind) { launchPicker(kind, null); }

    /** tag: the page's name for this pick (another phone the files go to, say), handed back with the 'added' event. */
    void launchPicker(String kind, String tag) {
        pickTag = tag;
        Intent i;
        if ("media".equals(kind) && Build.VERSION.SDK_INT >= 33) {
            i = new Intent(MediaStore.ACTION_PICK_IMAGES);
            int max = 50;
            try { max = Math.min(50, MediaStore.getPickImagesMaxLimit()); } catch (Throwable e) { /* ignore */ }
            if (max > 1) i.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, max);
        } else if ("media".equals(kind)) {
            i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        } else {
            i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        try { startActivityForResult(i, REQ_PICK); }
        catch (Throwable e) {
            try {
                Intent g = new Intent(Intent.ACTION_GET_CONTENT);
                g.addCategory(Intent.CATEGORY_OPENABLE);
                g.setType("*/*");
                g.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(g, REQ_PICK);
            } catch (Throwable x) { /* nothing can pick */ }
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (lock != null && lock.onResult(req, res)) return;
        if (req != REQ_PICK) return;
        String tag = pickTag;
        pickTag = null;
        if (res != RESULT_OK || data == null) return;
        ArrayList<Uri> uris = new ArrayList<Uri>();
        ClipData cd = data.getClipData();
        if (cd != null) for (int k = 0; k < cd.getItemCount(); k++) { Uri u = cd.getItemAt(k).getUri(); if (u != null) uris.add(u); }
        else if (data.getData() != null) uris.add(data.getData());
        importAll(uris, null, tag);
    }

    private void handleIntent(Intent in) {
        String act = in == null ? null : in.getAction();
        // Accept on a notification of files a PC offers, with Flick closed (Offers): answered here, as Flick opens
        if (Offers.YES.equals(act)) {
            try { Offers.answer(this, in, true); } catch (Throwable e) { Log.w(TAG, "offer: " + e); }
            in.setAction(Intent.ACTION_MAIN);
            return;
        }
        // another phone with Flick on the same USB cable (UsbPeer)
        if (android.hardware.usb.UsbManager.ACTION_USB_ACCESSORY_ATTACHED.equals(act) || android.hardware.usb.UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(act)) {
            try { UsbPeer.fromIntent(this, in); } catch (Throwable e) { Log.w(TAG, "usb: " + e); }
            in.setAction(Intent.ACTION_MAIN);        // (not again when the activity is made anew)
            return;
        }
        // what another app shared can hold anything (a class Flick doesn't know, say): it never takes Flick down
        try { share(in); } catch (Throwable e) { Log.w(TAG, "share: " + e); }
    }

    @SuppressWarnings("deprecation")
    private void share(Intent in) {
        // reopened from Recents, Android hands back the intent the app was first started with: an old share
        if (in == null || (in.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String act = in.getAction();
        ArrayList<Uri> uris = new ArrayList<Uri>();
        String text = null;
        if (Intent.ACTION_SEND.equals(act)) {
            Object u = in.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u instanceof Uri) uris.add((Uri) u);
            else {
                CharSequence t = in.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (t != null && t.length() > 0) text = t.toString();
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(act)) {
            // only the Uris in it: Android doesn't check what the list holds (Strings, say)
            ArrayList<?> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (l != null) for (Object o : l) if (o instanceof Uri) uris.add((Uri) o);
        } else {
            return;
        }
        if (uris.isEmpty() && in.getClipData() != null) {
            ClipData cd = in.getClipData();
            for (int k = 0; k < cd.getItemCount(); k++) { Uri u = cd.getItemAt(k).getUri(); if (u != null) uris.add(u); }
        }
        // a single web address goes to the page ("Open on <PC>" / "Save to the Flick list"), not into a .txt
        if (uris.isEmpty() && text != null && Page.sharedLink(this, text, in.getStringExtra(Intent.EXTRA_SUBJECT))) { in.setAction(Intent.ACTION_MAIN); return; }
        String subject = in.getStringExtra(Intent.EXTRA_SUBJECT);
        importAll(uris, text == null ? null : new String[]{text, subject}, null);
        in.setAction(Intent.ACTION_MAIN); // don't re-import on recreate
    }

    private void importAll(final ArrayList<Uri> uris, final String[] text, final String tag) {
        if ((uris == null || uris.isEmpty()) && text == null) return;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try { importNow(uris, text, tag); } catch (Throwable e) { Log.w(TAG, "import: " + e); }   // never a crash
            }
        }, "flick-import").start();
    }

    private void importNow(ArrayList<Uri> uris, String[] text, String tag) {
        JSONArray added = new JSONArray();
        Library lib = Library.get(this);
        final int n = (uris == null ? 0 : uris.size()) + (text != null ? 1 : 0);
        // a big video takes a while to copy in: said when it does, so the share doesn't look lost
        Runnable slow = new Runnable() {
            @Override public void run() { toast(n == 1 ? "Adding to Flick…" : "Adding " + n + " files to Flick…"); }
        };
        ui.postDelayed(slow, 1500);
        int failed = 0;
        boolean full = false;
        try {
            if (uris != null) for (Uri u : uris) {
                try { added.put(lib.importUri(u)); }
                catch (Throwable e) { failed++; full |= noSpace(e); Log.w(TAG, "import failed " + e); }
            }
            if (text != null) {
                try {
                    String title = text[1] != null && text[1].trim().length() > 0 ? text[1].trim() : "Shared text";
                    added.put(lib.importText(text[0], title.length() > 60 ? title.substring(0, 60) : title));
                } catch (Throwable e) { failed++; full |= noSpace(e); Log.w(TAG, "import failed " + e); }
            }
        } finally {
            ui.removeCallbacks(slow);
        }
        if (added.length() > 0) {
            try {
                JSONObject o = new JSONObject();
                o.put("t", "added");
                o.put("items", added);
                if (tag != null) o.put("tag", tag);
                emit(o.toString());
            } catch (Throwable e) { /* ignore */ }
        }
        // what couldn't be taken in (the sharing app didn't let Flick read it, no room): said, not just logged
        if (failed > 0) {
            toast(full ? "Not enough space on this phone to add " + (failed == 1 ? "it" : failed + " files") + " to Flick"
                    : failed < n ? "Couldn't add " + failed + " of the files to Flick"
                    : n == 1 ? "Couldn't add that to Flick" : "Couldn't add those files to Flick");
        }
    }

    private static boolean noSpace(Throwable e) {
        String m = String.valueOf(e.getMessage());
        return m.contains("ENOSPC") || m.contains("No space left");
    }
}
