package com.flick.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 2.2: the phone joins its PC's own Wi-Fi network by itself (Android 10 and newer). The PC is reached over Bluetooth
 * first (they're on different Wi-Fi networks); it turns on its network (POST /api/hotspot) and says its name and
 * password; this joins it as a local network for Flick only (no internet over it) and binds Flick to it, so the link
 * moves there and files go at Wi-Fi speed. Android shows its own "Connect to <name>?" the first time. leave() lets go:
 * the phone is back on its own Wi-Fi (Android does that by itself once Flick's request ends).
 */
final class HotJoin {
    private static ConnectivityManager.NetworkCallback cb;
    private static Network net;

    private HotJoin() {}

    static boolean supported() { return Build.VERSION.SDK_INT >= 29; }

    /** Joins ssid (WPA2, pass) and binds Flick to it; false when it couldn't within ms. Blocks: never the main thread. */
    static boolean join(Context c, String ssid, String pass, long ms) {
        if (!supported() || ssid == null || ssid.isEmpty() || pass == null || pass.length() < 8 || pass.length() > 63) return false;
        final ConnectivityManager cm = (ConnectivityManager) c.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        leave(c);
        final CountDownLatch done = new CountDownLatch(1);
        final Network[] got = new Network[1];
        WifiNetworkSpecifier spec = new WifiNetworkSpecifier.Builder().setSsid(ssid).setWpa2Passphrase(pass).build();
        NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .setNetworkSpecifier(spec)
                .build();
        ConnectivityManager.NetworkCallback k = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { got[0] = n; done.countDown(); }
            @Override public void onUnavailable() { done.countDown(); }
            @Override public void onLost(Network n) {
                synchronized (HotJoin.class) { if (n.equals(net)) { cm.bindProcessToNetwork(null); net = null; Page.event("hot-join", "on", false); } }
            }
        };
        try { cm.requestNetwork(req, k); } catch (Throwable e) { Bg.warn("hotjoin: request", e); return false; }
        synchronized (HotJoin.class) { cb = k; }
        try { done.await(ms, TimeUnit.MILLISECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        if (got[0] == null) { Bg.log("hotjoin: not joined " + ssid); leave(c); return false; }
        synchronized (HotJoin.class) { net = got[0]; cm.bindProcessToNetwork(got[0]); }
        Bg.log("hotjoin: joined " + ssid);
        return true;
    }

    static synchronized boolean joined() { return net != null; }

    /** Back to the phone's own Wi-Fi. */
    static synchronized void leave(Context c) {
        ConnectivityManager cm = (ConnectivityManager) c.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return;
        if (net != null) { try { cm.bindProcessToNetwork(null); } catch (Throwable e) { /* ignore */ } net = null; }
        if (cb != null) { try { cm.unregisterNetworkCallback(cb); } catch (Throwable e) { /* not registered */ } cb = null; }
    }
}
