/* MediHora — Sincronización de perfiles compartidos con Supabase.
   Los datos se guardan primero en el teléfono (funciona sin internet) y se envían
   al servidor en cuanto hay conexión. Los cambios de otros llegan en tiempo real. */
"use strict";

const SB_URL = "https://liixdnzdyxvobikjkrah.supabase.co";
// Clave pública (publishable): está pensada para ir dentro de la app; la seguridad
// la ponen las reglas del servidor (cada perfil solo lo ven sus miembros).
const SB_KEY = "sb_publishable_hTSHrIvD2ju9n4EtEsLKlQ_Vx-CiiQc";

let SB = null;
let sbUser = null;
let sbChannel = null;
let syncBusy = false;

// Ninguna petición puede quedarse colgada: si el teléfono pasa a segundo plano a media
// petición, se cancela a los 20 s y la siguiente sincronización lo reintenta.
function fetchConLimite(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  if (opts.signal) opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(t));
}

function sbClient() {
  if (!SB && window.supabase?.createClient) {
    SB = window.supabase.createClient(SB_URL, SB_KEY, {
      auth: {
        persistSession: true, autoRefreshToken: true, storageKey: "medihora-auth", detectSessionInUrl: false,
        // candado dentro de la app (el del navegador se puede trabar en Android al volver de segundo plano)
        ...(window.supabase.processLock ? { lock: window.supabase.processLock } : {})
      },
      global: { fetch: fetchConLimite }
    });
  }
  return SB;
}

const syncUserId = () => sbUser?.id || null;
const hasShared = () => state.profiles.some(p => p.cloud);

// Sesión anónima: cada teléfono es un usuario sin correo ni contraseña
let sessionP = null;
async function syncSession() {
  // una sola a la vez: si varias partes de la app piden sesión al mismo tiempo, comparten la misma
  if (!sessionP) sessionP = syncSessionOnce().finally(() => { sessionP = null; });
  return sessionP;
}
async function syncSessionOnce() {
  const sb = sbClient();
  if (!sb) throw new Error("No se pudo cargar la conexión con el servidor");
  const { data } = await sb.auth.getSession();
  if (data?.session?.user) { sbUser = data.session.user; rememberUser(); return sbUser; }
  const { data: d2, error } = await sb.auth.signInAnonymously();
  if (error) throw error;
  sbUser = d2.user;
  rememberUser();
  return sbUser;
}
// Si el teléfono pierde su sesión, el servidor le da una cuenta nueva que ya no es miembro
// de los perfiles compartidos: lo detectamos para explicar cómo volver a unirse.
function rememberUser() {
  const prev = state.sync.userId;
  if (prev && prev !== sbUser.id && hasShared()) state.sync.lostIdentity = true;
  if (prev !== sbUser.id) { state.sync.userId = sbUser.id; save(); }
}

async function rpc(fn, args) {
  const { data, error } = await sbClient().rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/* ---------- Conversión entre el formato local y el del servidor ---------- */

function medToRow(med) {
  const { profileId, ...data } = med;
  return { id: med.id, profile_id: profileId, data, deleted: false };
}

function applyMedRow(row) {
  if (pendingFor("med", row.id)) return false; // hay un cambio local sin enviar: gana el local
  const i = state.meds.findIndex(m => m.id === row.id);
  if (row.deleted) {
    if (i >= 0) { rxDeleteForMed(state.meds[i]); state.meds.splice(i, 1); return true; }
    return false;
  }
  const med = { ...row.data, id: row.id, profileId: row.profile_id };
  if (i >= 0) state.meds[i] = med; else state.meds.push(med);
  return true;
}

function applyLogRow(row) {
  if (pendingFor("log", row.dose_key)) return false;
  if (!row.status) {
    if (!state.log[row.dose_key]) return false;
    delete state.log[row.dose_key];
    return true;
  }
  state.log[row.dose_key] = {
    status: row.status,
    at: row.taken_at ? Date.parse(row.taken_at) : Date.parse(row.updated_at),
    by: row.by_name || "",
    byUser: row.by_user || null,
    ...(row.note ? { note: row.note } : {})
  };
  delete state.snooze[row.dose_key];
  return true;
}

function vitalToRow(v) {
  const { id, profileId, by, byUser, ...data } = v;
  return { id, profile_id: profileId, data, deleted: false };
}

function applyVitalRow(row) {
  if (pendingFor("vital", row.id)) return false;
  state.vitals ||= [];
  const i = state.vitals.findIndex(v => v.id === row.id);
  if (row.deleted) {
    if (i >= 0) { state.vitals.splice(i, 1); return true; }
    return false;
  }
  const v = { ...row.data, id: row.id, profileId: row.profile_id, by: row.by_name || "", byUser: row.by_user || null };
  if (i >= 0) state.vitals[i] = v; else state.vitals.push(v);
  return true;
}

function sleepToRow(v) {
  const { id, profileId, by, byUser, ...data } = v;
  return { id, profile_id: profileId, data, deleted: false };
}

function applySleepRow(row) {
  if (pendingFor("sleep", row.id)) return false;
  state.sleeps ||= [];
  const i = state.sleeps.findIndex(v => v.id === row.id);
  if (row.deleted) {
    if (i >= 0) { state.sleeps.splice(i, 1); return true; }
    return false;
  }
  const v = { ...row.data, id: row.id, profileId: row.profile_id, by: row.by_name || "", byUser: row.by_user || null };
  if (i >= 0) state.sleeps[i] = v; else state.sleeps.push(v);
  return true;
}

/* ---------- Cola de cambios pendientes (funciona sin internet) ---------- */

const pendingFor = (t, id) => state.sync.outbox.some(o => o.t === t && o.id === id);

function queue(op) {
  const ob = state.sync.outbox;
  const i = ob.findIndex(o => o.t === op.t && o.id === op.id);
  if (i >= 0) ob.splice(i, 1);
  ob.push(op);
  save();
  flushSoon();
}

let flushTimer = null;
function flushSoon(ms = 400) {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(syncFlush, ms);
}

// Llamadas desde la app cuando algo cambia
function syncMed(med) {
  if (!isShared(profileOf(med))) return;
  queue({ t: "med", id: med.id, profileId: med.profileId });
  for (const pid of med.rx?.photoIds || []) {
    if (!state.sync.uploaded[pid]) queue({ t: "photo", id: pid, profileId: med.profileId });
  }
}
function syncMedDeleted(med) {
  if (!isShared(profileOf(med))) return;
  queue({ t: "meddel", id: med.id, profileId: med.profileId, data: medToRow(med).data });
}
function syncLog(key) {
  const med = state.meds.find(m => m.id === key.split("|")[0]);
  if (!med || !isShared(profileOf(med))) return;
  queue({ t: "log", id: key, profileId: med.profileId, medId: med.id });
}
function syncVital(v) {
  if (!isShared(profileById(v.profileId))) return;
  queue({ t: "vital", id: v.id, profileId: v.profileId });
}
function syncVitalDeleted(v) {
  if (!isShared(profileById(v.profileId))) return;
  queue({ t: "vitaldel", id: v.id, profileId: v.profileId, data: vitalToRow(v).data });
}
function syncSleep(v) {
  if (!isShared(profileById(v.profileId))) return;
  queue({ t: "sleep", id: v.id, profileId: v.profileId });
}
function syncSleepDeleted(v) {
  if (!isShared(profileById(v.profileId))) return;
  queue({ t: "sleepdel", id: v.id, profileId: v.profileId, data: sleepToRow(v).data });
}
function syncPhotosRemoved(med, photoIds) {
  if (!isShared(profileOf(med))) return;
  for (const id of photoIds) queue({ t: "photodel", id, profileId: med.profileId });
}
function syncProfileMeta(p) {
  queue({ t: "profile", id: p.id, profileId: p.id });
}

async function syncFlush() {
  if (syncBusy || !state.sync.outbox.length || !navigator.onLine) return;
  syncBusy = true;
  try {
    await syncSession();
    const sb = sbClient();
    for (const op of [...state.sync.outbox]) {
      let error = null;
      if (op.t === "med") {
        const med = state.meds.find(m => m.id === op.id);
        if (med) ({ error } = await sb.from("medications").upsert(medToRow(med)));
      } else if (op.t === "meddel") {
        ({ error } = await sb.from("medications").upsert({ id: op.id, profile_id: op.profileId, data: op.data, deleted: true }));
        // y sus fotos de receta
        const files = (op.data?.rx?.photoIds || []).map(pid => `${op.profileId}/${pid}.jpg`);
        if (!error && files.length) await sb.storage.from("recetas").remove(files);
      } else if (op.t === "log") {
        const e = state.log[op.id];
        ({ error } = await sb.from("dose_logs").upsert({
          profile_id: op.profileId, dose_key: op.id, med_id: op.medId,
          status: e?.status || null, taken_at: e ? new Date(e.at).toISOString() : null, note: e?.note || null
        }));
      } else if (op.t === "vital") {
        const v = (state.vitals || []).find(x => x.id === op.id);
        if (v) ({ error } = await sb.from("vitals").upsert(vitalToRow(v)));
      } else if (op.t === "vitaldel") {
        ({ error } = await sb.from("vitals").upsert({ id: op.id, profile_id: op.profileId, data: op.data, deleted: true }));
      } else if (op.t === "sleep") {
        const v = (state.sleeps || []).find(x => x.id === op.id);
        if (v) ({ error } = await sb.from("sleeps").upsert(sleepToRow(v)));
      } else if (op.t === "sleepdel") {
        ({ error } = await sb.from("sleeps").upsert({ id: op.id, profile_id: op.profileId, data: op.data, deleted: true }));
      } else if (op.t === "profile") {
        const p = profileById(op.id);
        if (p) ({ error } = await sb.from("profiles").update({ name: p.name, color: p.color }).eq("id", p.id));
      } else if (op.t === "photodel") {
        ({ error } = await sb.storage.from("recetas").remove([`${op.profileId}/${op.id}.jpg`]));
        if (!error) delete state.sync.uploaded[op.id];
      } else if (op.t === "photo") {
        const rec = await rxGet(op.id).catch(() => null);
        if (rec) {
          ({ error } = await sb.storage.from("recetas").upload(`${op.profileId}/${op.id}.jpg`, rec.blob, { upsert: true, contentType: "image/jpeg" }));
          if (!error) state.sync.uploaded[op.id] = true;
        }
      }
      if (error && /fetch|network/i.test(error.message || "")) break; // sin conexión: reintentar después
      if (error) {
        op.tries = (op.tries || 0) + 1;
        console.warn("Sincronización rechazada", op, error.message);
        if (op.tries < 5) continue;
      }
      state.sync.outbox = state.sync.outbox.filter(o => o !== op);
    }
    save();
  } catch (e) {
    console.warn("No se pudo sincronizar", e);
  } finally {
    syncBusy = false;
  }
}

/* ---------- Traer cambios del servidor ---------- */

async function syncPull(profileId) {
  const sb = sbClient();
  const since = state.sync.cursors[profileId];
  // margen de 5 minutos por si algún cambio se guardó con hora ligeramente anterior
  const from = since ? new Date(Date.parse(since) - 5 * 60000).toISOString() : "1970-01-01T00:00:00Z";
  let maxTs = since || null;
  let changed = false;

  const { data: prof, error: pe } = await sb.from("profiles").select("*").eq("id", profileId).maybeSingle();
  if (pe) throw pe;
  if (!prof) return "removed"; // ya no eres miembro (o el perfil se borró)
  const p = profileById(profileId);
  if (p && !pendingFor("profile", profileId) && (p.name !== prof.name || p.color !== prof.color)) {
    p.name = prof.name; p.color = prof.color; changed = true;
  }

  for (const [table, apply] of [["medications", applyMedRow], ["dose_logs", applyLogRow], ["vitals", applyVitalRow], ["sleeps", applySleepRow]]) {
    let page = 0;
    for (;;) {
      const { data, error } = await sb.from(table).select("*")
        .eq("profile_id", profileId).gt("updated_at", from)
        .order("updated_at").range(page * 1000, page * 1000 + 999);
      if (error) throw error;
      for (const row of data) {
        if (apply(row)) changed = true;
        if (!maxTs || row.updated_at > maxTs) maxTs = row.updated_at;
      }
      if (data.length < 1000) break;
      page++;
    }
  }
  if (maxTs) state.sync.cursors[profileId] = maxTs;
  await syncRefreshMembers(profileId).catch(() => {});
  return changed;
}

async function syncRefreshMembers(profileId) {
  await syncSession();
  const { data, error } = await sbClient().from("profile_members")
    .select("user_id, display_name, role, joined_at").eq("profile_id", profileId).order("joined_at");
  if (error) throw error;
  state.members[profileId] = data;
  save();
}

let syncAllP = null, syncAllAgain = false;
function syncAll() {
  // una sincronización a la vez; si piden otra mientras corre, se hace una más al terminar
  if (syncAllP) { syncAllAgain = true; return syncAllP; }
  syncAllP = syncAllOnce().finally(() => {
    syncAllP = null;
    if (syncAllAgain) { syncAllAgain = false; syncAll(); }
  });
  return syncAllP;
}

async function syncAllOnce() {
  if (!hasShared() || !navigator.onLine) return;
  try {
    await syncSession();
    await syncFlush();
    let changed = false;
    for (const p of state.profiles.filter(x => x.cloud)) {
      const r = await syncPull(p.id);
      if (r === "removed") {
        // te quitaron del perfil: se conserva una copia solo en este teléfono
        p.cloud = false;
        p.name = p.name + " (copia)";
        delete state.members[p.id];
        if (state.sync.lostIdentity) {
          ask({ title: "Se perdió la conexión con tu familia",
            text: `Este teléfono perdió su sesión y ya no está unido a «${p.name.replace(" (copia)", "")}». Tus medicinas siguen aquí. ` +
              "Pide a alguien de tu familia un código (Ajustes → Personas → el perfil → Invitar) y toca «🔑 Unirme con código».",
            ok: "Entendido", cancel: false });
        } else toast(`Ya no tienes acceso compartido a ${p.name.replace(" (copia)", "")}`);
        changed = true;
      } else if (r) changed = true;
    }
    save();
    if (changed) { renderAll(); scheduleFutureNotifications(); }
    syncSubscribe();
  } catch (e) {
    console.warn("Sincronización pendiente", e?.message || e);
  }
}

/* ---------- Tiempo real ---------- */

let rtTimer = null;
function rtChanged() {
  clearTimeout(rtTimer);
  rtTimer = setTimeout(() => { save(); renderAll(); scheduleFutureNotifications(); }, 250);
}

function syncSubscribe() {
  if (sbChannel || !hasShared()) return;
  const sb = sbClient();
  const mine = pid => state.profiles.some(p => p.cloud && p.id === pid);
  const ch = sbChannel = sb.channel("medihora-cambios")
    .on("postgres_changes", { event: "*", schema: "public", table: "medications" }, ev => {
      const row = ev.new;
      if (row?.id && mine(row.profile_id) && applyMedRow(row)) rtChanged();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "dose_logs" }, ev => {
      const row = ev.new;
      if (!row?.dose_key || !mine(row.profile_id)) return;
      const before = state.log[row.dose_key]?.status;
      if (applyLogRow(row)) {
        rtChanged();
        // aviso suave si otra persona registró una toma
        if ((row.status === "taken" || row.status === "partial") && before !== row.status && row.by_user !== syncUserId()) {
          const med = state.meds.find(m => m.id === row.med_id);
          if (med) {
            toast(`${row.status === "partial" ? "½" : "✓"} ${row.by_name || "Alguien"} registró ${med.name}${row.status === "partial" ? " (a medias)" : ""}`);
            closeNotification(row.dose_key);
            // con la app en segundo plano, también como notificación (en la web con push la manda el servidor)
            if (document.hidden && (NATIVE || !state.settings.pushOn)) {
              const hora = row.dose_key.split("|")[2] || "";
              notify(`✓ ${row.by_name || "Alguien"} registró una toma`, `${whoPrefix(med)}${med.name}${med.strength ? " " + med.strength : ""} (${hora})`, "reg-" + row.dose_key);
            }
          }
        }
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "vitals" }, ev => {
      const row = ev.new;
      if (row?.id && mine(row.profile_id) && applyVitalRow(row)) {
        rtChanged();
        if (!row.deleted && row.by_user !== syncUserId() && typeof VITAL_TYPES !== "undefined" && VITAL_TYPES[row.data?.type]) {
          toast(`${VITAL_TYPES[row.data.type].icon} ${row.by_name || "Alguien"} registró ${VITAL_TYPES[row.data.type].label.toLowerCase()}`);
        }
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "sleeps" }, ev => {
      const row = ev.new;
      if (row?.id && mine(row.profile_id) && applySleepRow(row)) rtChanged();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, ev => {
      const p = profileById(ev.new?.id);
      if (p && (p.name !== ev.new.name || p.color !== ev.new.color)) { p.name = ev.new.name; p.color = ev.new.color; rtChanged(); }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "profile_members" }, () => {
      for (const p of state.profiles.filter(x => x.cloud)) syncRefreshMembers(p.id).catch(() => {});
    })
    .subscribe(status => {
      // si la conexión en vivo se cae (teléfono en segundo plano, sin señal), se rehace en la próxima sincronización
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        if (sbChannel !== ch) return; // ya se reemplazó
        sbChannel = null;
        sbClient().removeChannel(ch).catch(() => {});
        if (status !== "CLOSED") setTimeout(syncAll, 5000);
      }
    });
}

/* ---------- Compartir, invitar, unirse, salir ---------- */

// Convierte un perfil local en compartido: lo crea en el servidor y sube todo
async function syncShareProfile(p) {
  await syncSession();
  const created = await rpc("create_profile", { p_name: p.name, p_color: p.color, p_display_name: myName() || "Yo" });
  const oldId = p.id;
  const newId = created.id;
  p.id = newId;
  p.cloud = true;
  for (const m of state.meds) if (m.profileId === oldId) m.profileId = newId;
  for (const v of state.vitals || []) if (v.profileId === oldId) v.profileId = newId;
  for (const v of state.sleeps || []) if (v.profileId === oldId) v.profileId = newId;
  if (state.currentProfile === oldId) state.currentProfile = newId;
  save();

  try {
    await syncShareUpload(p, newId);
  } catch (e) {
    // deshacer: el perfil vuelve a ser solo de este teléfono
    p.id = oldId; p.cloud = false;
    for (const m of state.meds) if (m.profileId === newId) m.profileId = oldId;
    for (const v of state.vitals || []) if (v.profileId === newId) v.profileId = oldId;
    for (const v of state.sleeps || []) if (v.profileId === newId) v.profileId = oldId;
    if (state.currentProfile === newId) state.currentProfile = oldId;
    save();
    rpc("leave_profile", { p_profile: newId }).catch(() => {});
    if (/row-level security/i.test(e?.message || "")) {
      throw new Error("Estas medicinas ya pertenecen a un perfil compartido. Pide un código a tu familia y usa «🔑 Unirme con código».");
    }
    throw e;
  }
  return p;
}

async function syncShareUpload(p, newId) {
  const sb = sbClient();
  const meds = state.meds.filter(m => m.profileId === newId);
  if (meds.length) {
    const { error } = await sb.from("medications").upsert(meds.map(medToRow));
    if (error) throw error;
  }
  const medIds = new Set(meds.map(m => m.id));
  const logs = Object.entries(state.log).filter(([k]) => medIds.has(k.split("|")[0]))
    .map(([k, e]) => ({ profile_id: newId, dose_key: k, med_id: k.split("|")[0], status: e.status, taken_at: new Date(e.at).toISOString(), note: e.note || null }));
  for (let i = 0; i < logs.length; i += 500) {
    const { error } = await sb.from("dose_logs").upsert(logs.slice(i, i + 500));
    if (error) throw error;
  }
  const vitals = (state.vitals || []).filter(v => v.profileId === newId);
  for (let i = 0; i < vitals.length; i += 500) {
    const { error } = await sb.from("vitals").upsert(vitals.slice(i, i + 500).map(vitalToRow));
    if (error) throw error;
  }
  const sleeps = (state.sleeps || []).filter(v => v.profileId === newId);
  for (let i = 0; i < sleeps.length; i += 500) {
    const { error } = await sb.from("sleeps").upsert(sleeps.slice(i, i + 500).map(sleepToRow));
    if (error) throw error;
  }
  for (const m of meds) for (const pid of m.rx?.photoIds || []) queue({ t: "photo", id: pid, profileId: newId });
  await syncRefreshMembers(newId);
  syncSubscribe();
  renderAll();
}

async function syncCreateInvite(profileId) {
  await syncSession();
  return rpc("create_invite", { p_profile: profileId });
}

async function syncJoin(code) {
  await syncSession();
  const pid = await rpc("join_profile", { p_code: code, p_display_name: myName() || "Familiar" });
  let p = profileById(pid);
  if (!p) {
    p = { id: pid, name: "…", color: COLORS[0], cloud: true, alarms: true };
    state.profiles.push(p);
  }
  delete state.sync.cursors[pid];
  state.sync.lostIdentity = false;
  // Lo del servidor manda: se trae todo sin que lo bloqueen cambios locales pendientes
  const pending = state.sync.outbox;
  state.sync.outbox = [];
  await syncPull(pid);
  // Si ya tenías estas medicinas (volver a unirte), se sube solo lo que el servidor no tiene
  const mine = new Set(state.meds.filter(m => m.profileId === pid).map(m => m.id));
  if (mine.size) {
    const onServer = new Set();
    for (let page = 0; ; page++) {
      const { data, error } = await sbClient().from("dose_logs").select("dose_key").eq("profile_id", pid).range(page * 1000, page * 1000 + 999);
      if (error) break;
      data.forEach(r => onServer.add(r.dose_key));
      if (data.length < 1000) break;
    }
    for (const k of Object.keys(state.log)) {
      const medId = k.split("|")[0];
      if (mine.has(medId) && !onServer.has(k)) state.sync.outbox.push({ t: "log", id: k, profileId: pid, medId });
    }
  }
  for (const op of pending) {
    if ((op.t === "med" || op.t === "log") && (mine.has(op.id) || mine.has(op.medId))) continue; // ya resuelto arriba
    state.sync.outbox.push(op);
  }
  save();
  flushSoon();
  syncSubscribe();
  scheduleFutureNotifications();
  return p;
}

async function syncLeave(profileId) {
  await syncSession();
  // Si eres la última persona, el perfil se borra: antes se borran sus fotos de recetas
  await syncRefreshMembers(profileId).catch(() => {});
  if ((state.members[profileId] || []).length <= 1) {
    const bucket = sbClient().storage.from("recetas");
    const { data } = await bucket.list(profileId, { limit: 1000 });
    if (data?.length) await bucket.remove(data.map(f => `${profileId}/${f.name}`));
  }
  await rpc("leave_profile", { p_profile: profileId });
}

async function syncRemoveMember(profileId, userId) {
  await syncSession();
  await rpc("remove_member", { p_profile: profileId, p_user: userId });
  await syncRefreshMembers(profileId);
}

// Cambio de nombre propio: se actualiza en todos los perfiles compartidos
async function syncMyName() {
  if (!hasShared() || !myName()) return;
  try {
    await syncSession();
    await sbClient().from("profile_members").update({ display_name: myName() }).eq("user_id", syncUserId());
  } catch { /* se reintenta en otro momento */ }
}

/* ---------- Eliminar la cuenta del servidor (Ajustes → Borrar todos mis datos) ---------- */

async function syncDeleteAccount() {
  const sb = sbClient();
  if (!sb) return;
  const { data } = await sb.auth.getSession();
  if (!data?.session) return; // nunca se conectó al servidor: no hay cuenta que borrar
  if (!navigator.onLine) throw new Error("Necesitas internet para borrar tu cuenta del servidor.");
  sbUser = data.session.user;
  // Fotos de recetas de los perfiles que solo usaba esta persona (el servidor borra el resto)
  for (const p of state.profiles.filter(x => x.cloud)) {
    await syncRefreshMembers(p.id).catch(() => {});
    if ((state.members[p.id] || []).length <= 1) {
      const bucket = sb.storage.from("recetas");
      const { data: files } = await bucket.list(p.id, { limit: 1000 });
      if (files?.length) await bucket.remove(files.map(f => `${p.id}/${f.name}`));
    }
  }
  try {
    await rpc("delete_my_account", {});
  } catch (e) {
    if (!/delete_my_account|function|schema cache/i.test(e.message || "")) throw e;
    // El servidor aún no tiene la función: salir de cada perfil compartido
    // (si eras la última persona, el servidor borra el perfil con sus datos)
    for (const p of state.profiles.filter(x => x.cloud)) await rpc("leave_profile", { p_profile: p.id });
  }
  if (sbChannel) { sb.removeChannel(sbChannel); sbChannel = null; }
  await sb.auth.signOut({ scope: "local" }).catch(() => {});
  sbUser = null;
}

/* ---------- Antes de marcar una toma: ¿ya la dio alguien más? ---------- */

async function syncCheckDose(key) {
  const med = state.meds.find(m => m.id === key.split("|")[0]);
  if (!med || !isShared(profileOf(med)) || !navigator.onLine) return null;
  try {
    await syncSession();
    const q = sbClient().from("dose_logs").select("*").eq("profile_id", med.profileId).eq("dose_key", key).maybeSingle();
    const timeout = new Promise(res => setTimeout(() => res({ data: null }), 2500));
    const { data } = await Promise.race([q, timeout]);
    if (data?.status === "taken" && data.by_user !== syncUserId()) { applyLogRow(data); return data; }
  } catch { /* sin conexión: se sigue normalmente */ }
  return null;
}

/* ---------- Fotos de recetas que subió otra persona ---------- */

async function syncDownloadPhoto(photoId) {
  const med = state.meds.find(m => m.rx?.photoIds?.includes(photoId));
  if (!med || !isShared(profileOf(med))) return null;
  try {
    await syncSession();
    const { data, error } = await sbClient().storage.from("recetas").download(`${med.profileId}/${photoId}.jpg`);
    if (error || !data) return null;
    await rxPut({ id: photoId, blob: data, w: 0, h: 0, createdAt: Date.now() });
    state.sync.uploaded[photoId] = true;
    return data;
  } catch { return null; }
}

/* ---------- Inicio ---------- */

function syncInit() {
  window.addEventListener("online", () => syncAll());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncAll(); });
  setInterval(() => { if (!document.hidden) syncAll(); }, 5 * 60000);
  syncAll();
}
