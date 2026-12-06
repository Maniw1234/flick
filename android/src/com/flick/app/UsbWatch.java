package com.flick.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

import java.net.Inet4Address;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.Collections;

/**
 * The phone's USB cable, as Flick sees it: plugged into a computer (a data connection to it, not just a charger), and
 * whether USB tethering is on (a network over the cable, which Flick on the computer answers over: the fastest link).
 * Android says so in a sticky broadcast (android.hardware.usb.action.USB_STATE: connected, rndis/ncm); the cable's own
 * network shows up a moment after tethering is turned on, so that's looked for too. The page hears 'usb' {cable,
 * tether} as it changes, and while the cable is new, computers are looked for fast (over the cable within a second).
 * An app can't turn tethering on itself: openTethering() opens the screen where it's one switch.
 */
final class UsbWatch {
    static final String USB_STATE = "android.hardware.usb.action.USB_STATE";
    interface Listener { void changed(boolean cable, boolean tether); }

    private static boolean started;
    private static volatile boolean cable, tether, phone;   // phone: the other end is a phone with Flick (UsbPeer switched this one over)
    private static volatile Listener listener;
    private static Context app;

    private UsbWatch() {}

    /** Starts listening (once, for the whole app). Never throws. */
    static synchronized void start(Context c, Listener l) {
        listener = l;
        if (started) { report(); return; }
        app = c.getApplicationContext();
        try {
            BroadcastReceiver r = new BroadcastReceiver() {
                @Override public void onReceive(Context ctx, Intent i) { onState(i); }
            };
            IntentFilter f = new IntentFilter(USB_STATE);
            Intent sticky = Build.VERSION.SDK_INT >= 33 ? app.registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED) : app.registerReceiver(r, f);
            started = true;
            if (sticky != null) onState(sticky);
        } catch (Throwable e) { Bg.warn("usb", e); }
    }

    /** l's activity is going: it hears nothing more, and isn't kept (the broadcast is still listened to, for the next). */
    static synchronized void forget(Listener l) { if (listener == l) listener = null; }

    /** {cable, tether, phone}. */
    static JSONObject state() {
        JSONObject o = new JSONObject();
        try { o.put("cable", cable); o.put("tether", tether); o.put("phone", phone); } catch (Exception e) { /* empty */ }
        return o;
    }

    private static void onState(Intent i) {
        if (i == null) return;
        final boolean c = i.getBooleanExtra("connected", false);
        final boolean t = c && (i.getBooleanExtra("rndis", false) || i.getBooleanExtra("ncm", false));
        final boolean p = c && i.getBooleanExtra("accessory", false);
        set(c, t, p);
        // Check for a USB network interface off the main thread, and re-check while tethering comes up.
        if (c && !t) {
            checkCableNetworkAsync();
            for (int k = 1; k <= 6; k++) {
                Bg.mainDelayed(new Runnable() { @Override public void run() { checkCableNetworkAsync(); } }, k * 1000L);
            }
        }
    }

    private static void checkCableNetworkAsync() {
        if (!cable || tether) return;
        Bg.run("usb-net", new Runnable() {
            @Override public void run() {
                if (cable && !tether && cableNetwork()) set(true, true, phone);
            }
        });
    }

    private static void set(boolean c, boolean t, boolean p) {
        boolean changed;
        synchronized (UsbWatch.class) { changed = c != cable || t != tether || p != phone; cable = c; tether = t; phone = p; }
        if (changed) report();
    }

    private static void report() {
        Page.event("usb", "cable", cable, "tether", tether, "phone", phone);
        Listener l = listener;
        if (l != null) { try { l.changed(cable, tether); } catch (Throwable e) { Bg.warn("usb", e); } }
    }

    /** A network over the USB cable is up (tethering on): an interface of that kind with an address. */
    static boolean cableNetwork() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                if (!"usb".equals(NetKind.typeOf(ni.getName()))) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) if (ia.getAddress() instanceof Inet4Address) return true;
            }
        } catch (Throwable e) { /* none */ }
        return false;
    }

    /** Resolves Android's screen with the USB tethering switch (or null when unavailable). */
    static Intent tetheringIntent(Context c) {
        Intent[] tries = {
            new Intent(Intent.ACTION_MAIN).setClassName("com.android.settings", "com.android.settings.TetherSettings"),
            new Intent(Intent.ACTION_MAIN).setClassName("com.android.settings", "com.android.settings.Settings$TetherSettingsActivity"),
            new Intent(Settings.ACTION_WIRELESS_SETTINGS),
        };
        PackageManager pm = c.getPackageManager();
        for (Intent i : tries) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (pm != null && i.resolveActivity(pm) == null) continue;
                return i;
            } catch (Throwable e) { /* the next */ }
        }
        return null;
    }

    /** Opens Android's screen with the USB tethering switch (its own, a maker's, or the network settings). */
    static boolean openTethering(Context c) {
        Intent i = tetheringIntent(c);
        if (i == null) return false;
        try { c.startActivity(i); return true; } catch (Throwable e) { return false; }
    }
}
