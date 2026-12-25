/* MediHora — Puente con la app nativa (Capacitor).
   En el navegador no hace nada; dentro de la app de Android/iOS programa las
   alarmas en el sistema para que suenen aunque la app esté cerrada. */
"use strict";

const CAP = window.capacitorExports;
const NATIVE = !!(CAP?.Capacitor?.isNativePlatform?.());
// iOS admite 64 notificaciones programadas; Android, muchas más
const nativeMaxPending = () => (CAP?.Capacitor?.getPlatform?.() === "ios" ? 60 : 300);
const NATIVE_DAYS_AHEAD = 14;
const NATIVE_CHANNEL = "tomas-recordatorio";
const NATIVE_SOUND = "recordatorio.wav";
const NATIVE_OLD_CHANNELS = ["tomas-alarma"]; // canal anterior (sonido de alarma fuerte)

let LN = null, FS = null, SHARE = null, APP = null, MPUSH = null;
let nativePerm = "prompt";       // granted | denied | prompt
let nativeExact = "granted";     // Android 12+: alarmas exactas

if (NATIVE) {
  LN = CAP.registerPlugin("LocalNotifications");
  FS = CAP.registerPlugin("Filesystem");
  SHARE = CAP.registerPlugin("Share");
  APP = CAP.registerPlugin("App");
  MPUSH = CAP.registerPlugin("MediPush"); // avisos del servidor (Firebase), solo Android
  document.documentElement.classList.add("native");
}

// Identificador numérico estable para cada toma (las notificaciones nativas usan enteros)
function nativeId(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 1) || 1;
}

async function nativeInit() {
  if (!NATIVE) return;
  try {
    if (CAP.Capacitor.getPlatform() === "android") {
      // En Android el sonido de un canal no se puede cambiar: se crea uno nuevo y se borra el anterior
      for (const id of NATIVE_OLD_CHANNELS) { try { await LN.deleteChannel({ id }); } catch { /* no existía */ } }
      await LN.createChannel({
        id: NATIVE_CHANNEL, name: "Recordatorios de medicinas",
        description: "Aviso suave a la hora de cada toma",
        importance: 4, visibility: 1, vibration: true, lights: true, lightColor: "#0f9d8a",
        sound: NATIVE_SOUND
      });
    }
    await LN.registerActionTypes({
      types: [{
        id: "DOSE",
        actions: [
          { id: "take", title: "✓ Tomada" },
          { id: "snooze", title: "⏱ Posponer" }
        ]
      }]
    });
    await LN.addListener("localNotificationActionPerformed", ev => {
      const key = ev?.notification?.extra?.key;
      const act = ev.actionId === "tap" ? "open" : ev.actionId;
      if (key) setTimeout(() => handleExternalAction(act, key), 200);
    });
    await APP.addListener("resume", () => {
      try { sbClient()?.auth.startAutoRefresh(); } catch { /* sin conexión */ }
      tick(); renderAll(); nativeRefreshPerm(); syncAll();
    });
    // en segundo plano no se renueva la sesión (evita que una renovación quede a medias)
    await APP.addListener("pause", () => { try { sbClient()?.auth.stopAutoRefresh(); } catch { /* nada */ } });
    await APP.addListener("backButton", nativeBack);
    await nativeRefreshPerm();
    nativeReschedule();
  } catch (e) {
    console.error("Error iniciando funciones nativas", e);
  }
}

// Registra este teléfono en el servidor para que, si otra persona registra una toma,
// el servidor cancele aquí la alarma aunque la app esté cerrada.
let nativePushBusy = false;
async function nativePushSync() {
  if (!NATIVE || CAP.Capacitor.getPlatform() !== "android" || nativePushBusy) return;
  const profiles = state.profiles.filter(p => p.cloud && p.alarms !== false).map(p => p.id);
  if (!profiles.length) return;
  nativePushBusy = true;
  try {
    const { token } = await MPUSH.getToken();
    const sig = JSON.stringify([token, profiles, syncUserId()]);
    if (localStorage.getItem("medihora-fcm-sig") === sig) return;
    await syncSession();
    await rpc("fcm_register", { p_token: token, p_profiles: profiles });
    localStorage.setItem("medihora-fcm-sig", JSON.stringify([token, profiles, syncUserId()]));
  } catch (e) {
    console.warn("Avisos del servidor no disponibles", e?.message || e);
  } finally {
    nativePushBusy = false;
  }
}

// Muestra la versión instalada al final de Ajustes
async function showAppVersion() {
  const el = document.getElementById("app-version");
  if (!el) return;
  if (NATIVE) {
    try { const i = await APP.getInfo(); el.textContent = `Versión ${i.version}`; return; } catch { /* sin datos */ }
  }
  el.textContent = "Versión web";
}

async function nativeRefreshPerm() {
  try {
    const p = await LN.checkPermissions();
    nativePerm = p.display === "granted" ? "granted" : p.display === "denied" ? "denied" : "prompt";
    if (CAP.Capacitor.getPlatform() === "android" && LN.checkExactNotificationSetting) {
      const ex = await LN.checkExactNotificationSetting();
      nativeExact = ex.exact_alarm || "granted";
    }
  } catch { /* nada */ }
  renderNotifUI();
}

async function nativeRequestPermission() {
  try {
    const p = await LN.requestPermissions();
    nativePerm = p.display === "granted" ? "granted" : p.display === "denied" ? "denied" : "prompt";
    if (nativePerm === "granted") await nativeAskExact();
  } catch (e) { toast("No se pudo pedir el permiso: " + e.message); }
  await nativeRefreshPerm();
  if (nativePerm === "granted") { toast("Recordatorios activados"); nativeReschedule(); }
}

// Android 12+: sin este permiso las alarmas pueden llegar con minutos de retraso
async function nativeAskExact() {
  if (CAP.Capacitor.getPlatform() !== "android" || !LN.checkExactNotificationSetting) return;
  const ex = await LN.checkExactNotificationSetting();
  if (ex.exact_alarm === "granted") return;
  if (await ask({ title: "Un permiso más", text: "Para que los recordatorios lleguen a la hora exacta, activa «Alarmas y recordatorios» para MediHora en la siguiente pantalla.", ok: "Abrir ajustes", cancel: "Ahora no" })) {
    await LN.changeExactNotificationSetting();
  }
}

/* ---------- Programación de alarmas ---------- */

function nativeDesired() {
  const now = Date.now();
  const list = [];
  const today = startOfDay(new Date());
  for (let i = -1; i <= NATIVE_DAYS_AHEAD; i++) {
    for (const d of dosesFor(addDays(today, i), "alarm")) {
      if (d.entry || oldSchedule(d)) continue;
      // aviso original + repeticiones hasta que se marque (se cancelan al registrar la toma)
      // las repeticiones solo para las próximas 36 h (se renuevan al abrir la app),
      // así los avisos principales alcanzan para 14 días
      for (const f of upcomingFireTimes(d, now)) {
        if (f.rep && d.due.getTime() > now + 36 * 3600e3) continue;
        list.push({ ...d, at: f.at, rep: f.rep });
      }
    }
  }
  list.sort((a, b) => a.at - b.at);
  return list.slice(0, nativeMaxPending());
}

let nativeTimer = null;
function nativeReschedule() {
  if (!NATIVE) return;
  clearTimeout(nativeTimer);
  nativeTimer = setTimeout(nativeRescheduleNow, 600);
}

async function nativeRescheduleNow() {
  nativePushSync();
  if (nativePerm !== "granted") return;
  try {
    const desired = nativeDesired();
    const used = new Set();
    const notifs = desired.map(d => {
      let id = nativeId(d.rep ? `${d.key}#${d.rep}` : d.key);
      while (used.has(id)) id = (id + 1) % 2147483647 || 1;
      used.add(id);
      const extra = [d.med.food, d.med.notes].filter(Boolean).join(" · ");
      return {
        id,
        title: reminderTitle(d.med, !!d.rep, d.time),
        body: isSleepSched(d.med) ? `${whoPrefix(d.med)}${d.time === d.med.wakeTime ? "Toca para registrar la noche" : "Meta: dormir a las " + d.med.bedTime}` : `${whoPrefix(d.med)}${d.med.name}${d.med.strength ? " " + d.med.strength : ""} · ${doseText(d.med, d.date)}${extra ? " · " + extra : ""}`,
        schedule: { at: new Date(d.at), allowWhileIdle: true },
        channelId: NATIVE_CHANNEL,
        sound: NATIVE_SOUND,
        smallIcon: "ic_stat_medihora",
        iconColor: "#0f9d8a",
        actionTypeId: "DOSE",
        autoCancel: true,
        group: d.key,
        extra: { key: d.key, kind: "dose", rep: d.rep || 0 }
      };
    });
    const pending = (await LN.getPending()).notifications || [];
    const keep = new Set(notifs.map(n => n.id));
    const cancel = pending
      .filter(p => !keep.has(Number(p.id)) && p.extra?.kind !== "info") // no tocar la alarma de prueba
      .map(p => ({ id: Number(p.id) }));
    if (cancel.length) await LN.cancel({ notifications: cancel });
    if (notifs.length) await LN.schedule({ notifications: notifs });
    nativeSchedLog(`ok · ${notifs.length} avisos`);
  } catch (e) {
    console.error("No se pudieron programar las alarmas", e);
    nativeSchedLog("ERROR · " + (e?.message || e));
  }
  nativeNextInfo().then(t => { const el = document.getElementById("notif-next"); if (el) el.textContent = t; });
}

// Último intento de programar alarmas (se muestra en Ajustes para diagnosticar)
function nativeSchedLog(msg) {
  try { localStorage.setItem("medihora-sched-log", `${hhmm(new Date())} ${msg}`); } catch { /* sin espacio */ }
}

// Para revisar en Ajustes: cuántos avisos hay programados en el teléfono y cuándo es el próximo
async function nativeNextInfo() {
  if (!NATIVE) return "";
  const log = (() => { try { return localStorage.getItem("medihora-sched-log") || ""; } catch { return ""; } })();
  const diag = ` · Permiso: ${nativePerm}, alarmas exactas: ${nativeExact}${log ? " · Última programación: " + log : ""}`;
  if (nativePerm !== "granted") return "⚠️ Sin permiso de notificaciones" + diag;
  try {
    const list = ((await LN.getPending()).notifications || []).filter(n => n.extra?.kind === "dose");
    const ats = list.map(n => new Date(n.schedule?.at || 0).getTime()).filter(t => t > Date.now()).sort((a, b) => a - b);
    if (!ats.length) return "⚠️ No hay avisos programados en este teléfono." + diag;
    const d = new Date(ats[0]);
    const dia = ymd(d) === ymd(new Date()) ? "hoy" : d.toLocaleDateString("es", { weekday: "long", day: "numeric" });
    return `🔔 Próximo aviso: ${dia} a las ${hhmm(d)} · ${ats.length} programados` + diag;
  } catch (e) { return "⚠️ No se pudo leer: " + (e?.message || e) + diag; }
}

async function nativeNotifyNow(title, body, tag, delayMs = 0) {
  if (nativePerm !== "granted") return false;
  try {
    const n = {
      id: nativeId("now|" + tag), title, body,
      channelId: NATIVE_CHANNEL, sound: NATIVE_SOUND,
      smallIcon: "ic_stat_medihora", iconColor: "#0f9d8a", autoCancel: true,
      extra: { kind: "info" }
    };
    if (delayMs) n.schedule = { at: new Date(Date.now() + delayMs), allowWhileIdle: true };
    await LN.schedule({ notifications: [n] });
    return true;
  } catch { return false; }
}

async function nativeClear(key) {
  try {
    const delivered = (await LN.getDeliveredNotifications()).notifications || [];
    const mine = delivered.filter(n => n.extra?.key === key || Number(n.id) === nativeId(key));
    if (mine.length) await LN.removeDeliveredNotifications({ notifications: mine });
  } catch { /* nada */ }
}

/* ---------- Archivos: compartir / guardar ---------- */

const blobToBase64 = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1]);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

// Dentro de la app no existen las descargas del navegador: se guarda el
// archivo y se abre el menú «Compartir» (WhatsApp, correo, Drive, imprimir…)
async function nativeShareBlob(blob, filename, title) {
  const data = await blobToBase64(blob);
  const res = await FS.writeFile({ path: filename, data, directory: "CACHE" });
  try {
    await SHARE.share({ title: title || filename, dialogTitle: title || "Compartir", files: [res.uri] });
  } catch (e) {
    if (!/cancel/i.test(e?.message || "")) throw e;
  }
}

/* ---------- Botón «atrás» de Android ---------- */

function nativeBack() {
  const open = id => !document.getElementById(id).classList.contains("hidden");
  if (open("tour")) return closeTour();
  if (open("help")) return closeHelp();
  if (open("rx-viewer")) return rxCloseViewer();
  if (open("pdf-sheet")) return document.getElementById("pdf-sheet").classList.add("hidden");
  if (open("action-sheet")) return document.getElementById("action-sheet").classList.add("hidden");
  if (open("sheet")) return closeSheet();
  if (open("alarm")) return hideAlarm();
  if (currentView !== "today") return showView("today");
  APP.minimizeApp();
}
