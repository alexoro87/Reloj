package com.alexoro.medihora;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

/**
 * Recibe avisos del servidor aunque la app esté cerrada.
 * "cancel": otra persona ya registró la toma → se cancelan las alarmas programadas de esa toma
 * (la original y las repeticiones) y se quita la notificación si ya se mostró.
 */
public class MediPushService extends FirebaseMessagingService {
    // Donde el plugin de notificaciones locales guarda lo programado
    private static final String STORE = "NOTIFICATION_STORE";
    private static final String PUBLISHER = "com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher";

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"cancel".equals(data.get("type"))) return;
        String key = data.get("key");
        if (key == null || key.isEmpty()) return;
        cancelDose(getApplicationContext(), key);
    }

    @Override
    public void onNewToken(String token) {
        // la app lo vuelve a registrar en el servidor la próxima vez que se abre
    }

    static void cancelDose(Context ctx, String key) {
        SharedPreferences prefs = ctx.getSharedPreferences(STORE, Context.MODE_PRIVATE);
        List<String> ids = new ArrayList<>();
        for (Map.Entry<String, ?> e : prefs.getAll().entrySet()) {
            try {
                JSONObject n = new JSONObject(String.valueOf(e.getValue()));
                JSONObject extra = n.optJSONObject("extra");
                if (extra != null && key.equals(extra.optString("key"))) ids.add(e.getKey());
            } catch (Exception ignored) { }
        }
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        SharedPreferences.Editor ed = prefs.edit();
        for (String idStr : ids) {
            int id;
            try { id = Integer.parseInt(idStr); } catch (NumberFormatException ex) { continue; }
            Intent intent = new Intent();
            intent.setClassName(ctx, PUBLISHER);
            int flags = PendingIntent.FLAG_NO_CREATE;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(ctx, id, intent, flags);
            if (pi != null) { am.cancel(pi); pi.cancel(); }
            if (nm != null) nm.cancel(id);
            ed.remove(idStr);
        }
        ed.apply();
    }
}
