/* MediHora — Avisos con la app cerrada (versión web, sobre todo iPhone).
   El servidor revisa cada minuto las tomas pendientes y manda una notificación push.
   Para eso las medicinas tienen que estar en el servidor (perfiles compartidos). */
"use strict";

const PUSH_SIG = "medihora-push-sig";
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushSupported = () => !NATIVE && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function b64ToBytes(s) {
  const b = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}

// Llave pública del servidor (es pública: sirve para que el teléfono acepte avisos solo de MediHora)
const VAPID_PUBLIC = "BDKla4doBlmO49R0mo-Uug5Iexegp-og9lS-Q9EQBBdLrQcvJBIslJLvtXCvRzvqSRd60x-KaaHBw-gZHQdzcBI";

async function pushSubscription(create) {
  const reg = swReg || await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) });
  return sub;
}

// Sube los perfiles que aún están solo en el teléfono (con permiso de la persona)
async function pushShareLocal() {
  for (const p of state.profiles.filter(x => !x.cloud && x.alarms !== false)) await syncShareProfile(p);
}

async function pushSend(sub) {
  const j = sub.toJSON();
  const profiles = state.profiles.filter(p => p.cloud && p.alarms !== false).map(p => p.id);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Mexico_City";
  const repeat = Math.min(60, Number(state.settings.repeatMin) || 0);
  const sig = JSON.stringify([j.endpoint, profiles, tz, repeat]);
  if (localStorage.getItem(PUSH_SIG) === sig) return;
  await syncSession();
  await rpc("push_subscribe", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_tz: tz, p_profiles: profiles, p_repeat: repeat });
  localStorage.setItem(PUSH_SIG, sig);
}

function pushEnable() {
  if (isIOS() && !isStandalone()) return pushIOSHelp();
  if (!pushSupported()) {
    ask({ title: "No disponible", text: "Este teléfono no admite avisos con la app cerrada. En iPhone necesitas iOS 16.4 o más reciente (Ajustes → General → Actualización de software).", ok: "Entendido", cancel: false });
    return;
  }
  // En iPhone el permiso solo se puede pedir en el mismo instante del toque:
  // por eso se pide aquí mismo, antes de cualquier otra cosa.
  const reg = swReg;
  const subP = reg
    ? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) })
    : Promise.reject(new Error("La app aún está cargando. Intenta de nuevo en unos segundos."));
  pushEnableRest(subP);
}

async function pushEnableRest(subP) {
  let sub;
  try { sub = await subP; }
  catch (e) {
    const denied = Notification.permission === "denied";
    ask({
      title: "No se pudo activar",
      text: denied
        ? "Las notificaciones están bloqueadas. En iPhone: Ajustes → Notificaciones → MediHora → Permitir notificaciones. Luego vuelve a tocar Activar."
        : friendlyError(e),
      ok: "Entendido", cancel: false
    });
    renderPushUI(); return;
  }
  const local = state.profiles.filter(p => !p.cloud && p.alarms !== false);
  if (local.length && !(await ask({
    title: "Avisos con la app cerrada",
    text: "Para avisarte aunque la app esté cerrada, tus medicinas se guardarán en el servidor de MediHora " +
      "(privado: solo tú y quien invites pueden verlas). ¿Continuar?",
    ok: "Sí, activar"
  }))) { sub.unsubscribe().catch(() => {}); renderPushUI(); return; }
  try {
    toast("Activando…");
    await syncSession();
    await pushShareLocal();
    localStorage.removeItem(PUSH_SIG);
    await pushSend(sub);
    state.settings.pushOn = true;
    save();
    toast("✅ Listo: te avisaremos aunque la app esté cerrada");
  } catch (e) {
    ask({ title: "No se pudo activar", text: friendlyError(e), ok: "Entendido", cancel: false });
  }
  renderPushUI();
}

async function pushDisable() {
  try {
    const sub = await pushSubscription(false);
    if (sub) {
      await syncSession();
      await rpc("push_unsubscribe", { p_endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch (e) { console.warn("push off", e); }
  localStorage.removeItem(PUSH_SIG);
  state.settings.pushOn = false;
  save();
  renderPushUI();
}

function pushIOSHelp() {
  ask({
    title: "Primero instala la app",
    text: "En iPhone los avisos solo llegan si la app está en tu pantalla de inicio:\n\n" +
      "1. Abre esta página en Safari.\n2. Toca el botón Compartir (cuadro con flecha ↑).\n" +
      "3. Elige «Agregar a pantalla de inicio».\n4. Abre MediHora desde el ícono y vuelve aquí.",
    ok: "Entendido", cancel: false
  });
}

// Mantiene al servidor al día (perfiles, zona horaria, cada cuánto repetir)
let pushTimer = null;
function pushResync() {
  if (!pushSupported() || !state.settings.pushOn) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      if (Notification.permission !== "granted") return;
      await pushShareLocal();
      const sub = await pushSubscription(true);
      await pushSend(sub);
    } catch (e) { console.warn("push sync", e); }
  }, 1500);
}

function renderPushUI() {
  const box = document.getElementById("push-box");
  if (!box) return;
  box.classList.toggle("hidden", NATIVE || (!pushSupported() && !isIOS()));
  const on = !!state.settings.pushOn && pushSupported() && Notification.permission === "granted";
  document.getElementById("push-status").textContent = on
    ? "✅ Activados: te llegarán aunque la app esté cerrada."
    : (isIOS() && !isStandalone())
      ? "En iPhone, primero agrega la app a tu pantalla de inicio."
      : !pushSupported()
        ? "Tu iPhone necesita iOS 16.4 o más reciente para esto."
        : "Desactivados. Solo te avisamos con la app abierta.";
  document.getElementById("btn-push-on").classList.toggle("hidden", on);
  document.getElementById("btn-push-off").classList.toggle("hidden", !on);
}

function pushInit() {
  if (NATIVE) return;
  document.getElementById("btn-push-on").onclick = pushEnable;
  document.getElementById("btn-push-off").onclick = pushDisable;
  renderPushUI();
  pushResync();
}
pushInit();
