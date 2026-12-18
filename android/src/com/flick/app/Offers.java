package com.flick.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

/**
 * 2.2: files a PC offers ({t:'offer', oid, from, what, count, size}) before it sends them. Asked in a notification with
 * Accept and Decline when Flick isn't in front: from the background link (Flick closed; the answer is posted to the
 * PC's /api/offer-answer, and Accept opens Flick, which the files then come to), or from the page (Flick open behind
 * other apps; the page sends the answer over its link). A PC set to "Save as they come" here (pref p:offerSave:<pc id>)
 * is answered yes at once. No answer within 2 minutes: the PC counts it as no, and the notification goes.
 */
final class Offers {
    static final String YES = "com.flick.app.OFFER_YES", NO = "com.flick.app.OFFER_NO";
    private static final int NOTE = 7400, NOTES = 20;
    private static final long MS = 120000;
    private static int next;

    private Offers() {}

    static boolean saveAsTheyCome(Context c, String pcId) {
        return pcId != null && "1".equals(Bg.prefs(c).getString("p:offerSave:" + pcId, ""));
    }

    /** An offer heard over the background link (Flick closed). */
    static void fromLink(final Context c, final PcClient.Target t, JSONObject e, String pcName) {
        final String oid = e.optString("oid", "");
        if (oid.isEmpty() || t == null) return;
        if (saveAsTheyCome(c, t.id)) { post(c, t.id, oid, true); open(c); return; }
        show(c, t.id, oid, "link", pcName, e);
    }

    /** The page asks for the notification (Flick open, not in front). */
    static void fromPage(Context c, String pcId, String json) {
        try {
            JSONObject e = new JSONObject(json);
            show(c, pcId, e.optString("oid", ""), "page", e.optString("from", ""), e);
        } catch (Exception x) { /* nothing to show */ }
    }

    @SuppressWarnings("deprecation")
    private static void show(Context c, String pcId, String oid, String via, String pcName, JSONObject e) {
        try {
            Context app = c.getApplicationContext();
            Features.channels(app);
            NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || oid.isEmpty()) return;
            int id;
            synchronized (Offers.class) { id = NOTE + next; next = (next + 1) % NOTES; }
            // (Accept with Flick closed opens Flick itself: Android 12+ lets no notification button start an activity
            // from a receiver, and the files come once Flick is open)
            Intent yes = ("link".equals(via) ? new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) : new Intent(app, ActionReceiver.class)).setAction(YES).putExtra("oid", oid).putExtra("pc", pcId).putExtra("via", via).putExtra("note", id);
            Intent no = new Intent(app, ActionReceiver.class).setAction(NO).putExtra("oid", oid).putExtra("pc", pcId).putExtra("via", via).putExtra("note", id);
            PendingIntent py = "link".equals(via) ? PendingIntent.getActivity(app, 9000 + id * 2, yes, Features.piFlags()) : PendingIntent.getBroadcast(app, 9000 + id * 2, yes, Features.piFlags());
            PendingIntent pn = PendingIntent.getBroadcast(app, 9001 + id * 2, no, Features.piFlags());
            PendingIntent openPi = PendingIntent.getActivity(app, 9500 + id, new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), Features.piFlags());
            String from = pcName == null || pcName.isEmpty() ? "Your PC" : pcName;
            long size = e.optLong("size", 0);
            String what = e.optString("what", "files");
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(app, Features.CH_ASK) : new Notification.Builder(app).setPriority(Notification.PRIORITY_HIGH);
            b.setSmallIcon(Features.icon(app, "ic_stat_flick", android.R.drawable.stat_sys_download))
                .setContentTitle(from + " wants to send " + what + (size > 0 ? " (" + Peers.human(size) + ")" : ""))
                .setContentText("Accept to save it on this phone.")
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(openPi)
                .addAction(new Notification.Action.Builder(null, "Decline", pn).build())
                .addAction(new Notification.Action.Builder(null, "Accept", py).build());
            if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(MS);
            nm.notify(id, b.build());
        } catch (Throwable x) { Bg.warn("offers: show", x); }
    }

    /** Accept or Decline in the notification. */
    static void answer(Context c, Intent i, boolean yes) {
        String oid = i.getStringExtra("oid"), pc = i.getStringExtra("pc"), via = i.getStringExtra("via");
        try { NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE); if (nm != null) nm.cancel(i.getIntExtra("note", 0)); } catch (Throwable e) { /* ignore */ }
        if (oid == null) return;
        if ("page".equals(via)) Page.event("offer-answer", "oid", oid, "yes", yes);
        else post(c, pc, oid, yes);
        if (yes && !(c instanceof MainActivity)) open(c);
    }

    private static void open(Context c) {
        try { c.startActivity(new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Throwable e) { /* Android may not let it from here: the notification tap does */ }
    }

    private static void post(final Context c, final String pcId, final String oid, final boolean yes) {
        Thread th = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    PcClient client = Bg.client(c);
                    client.post(client.target(pcId, null), "/api/offer-answer", null, new JSONObject().put("oid", oid).put("yes", yes));
                } catch (Throwable e) { Bg.warn("offers: answer", e); }
            }
        }, "flick-offer");
        th.setDaemon(true);
        th.start();
    }
}
