package com.alexoro.medihora;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

/** Da a la app el identificador de este teléfono para recibir avisos del servidor (Firebase). */
@CapacitorPlugin(name = "MediPush")
public class MediPushPlugin extends Plugin {
    @PluginMethod
    public void getToken(PluginCall call) {
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (!task.isSuccessful() || task.getResult() == null) {
                    call.reject("No se pudo obtener el identificador de avisos");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("token", task.getResult());
                call.resolve(ret);
            });
        } catch (Exception e) {
            call.reject("Firebase no disponible: " + e.getMessage());
        }
    }
}
