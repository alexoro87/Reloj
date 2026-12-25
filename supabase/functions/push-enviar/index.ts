// MediHora — Notificaciones push (versión web / iPhone): avisa de las tomas aunque la app esté cerrada.
// Lo llama pg_cron cada minuto con el encabezado x-cron-secret (clave en Vault: push_cron_secret).
// La primera vez genera las llaves VAPID y las guarda en private.push_keys.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import webpush from "npm:web-push@3.6.7";
import { cancelarEnAndroid } from "./fcm.ts";

const MAX_MIN = 180; // los avisos repetidos se detienen a las 3 horas
const SUBJECT = "https://alexoro87.github.io/Reloj/medicinas/";

type Med = {
  id: string; name: string; strength?: string; form?: string; qty?: number; paused?: boolean;
  freq?: { type?: string; days?: number[]; every?: number }; times: string[];
  startDate: string; endDate?: string | null; startAt?: number | null; endAt?: number | null;
  kind?: string; vitalType?: string; ctx?: string | null; schedFrom?: number | null;
  mealType?: string; menu?: { mode?: string; text?: string; days?: Record<string, string> };
  bedTime?: string; wakeTime?: string;
};
const esSueno = (m: Med) => m.kind === "sleep";
const COMIDA: Record<string, string> = { desayuno: "el desayuno", col_am: "la colación", comida: "la comida", col_pm: "la colación", cena: "la cena", otra: "tu comida" };
const esComida = (m: Med) => m.kind === "meal";
const menuDe = (m: Med, fecha: string) => m.menu?.mode === "week"
  ? (m.menu.days || {})[String(new Date(Date.UTC(+fecha.slice(0, 4), +fecha.slice(5, 7) - 1, +fecha.slice(8, 10))).getUTCDay())] || ""
  : m.menu?.text || "";
const ARTICULO: Record<string, string> = { bp: "la presión", temp: "la temperatura", glu: "la glucosa" };
const esMedicion = (m: Med) => m.kind === "vital";

const UNIDADES: Record<string, [string, string]> = {
  "comprimido": ["comprimido", "comprimidos"], "cápsula": ["cápsula", "cápsulas"], "gota": ["gota", "gotas"],
  "ml": ["ml", "ml"], "inyección": ["inyección", "inyecciones"], "inhalación": ["inhalación", "inhalaciones"],
  "sobre": ["sobre", "sobres"], "aplicación": ["aplicación", "aplicaciones"], "unidad": ["unidad", "unidades"],
};
const doseText = (m: Med) => {
  if (esMedicion(m)) return m.vitalType === "glu" ? (m.ctx === "despues" ? "medir después de comer" : m.ctx === "otro" ? "medir" : "medir en ayunas") : "medir";
  const q = m.qty || 1;
  const [uno, varios] = UNIDADES[m.form || ""] || ["unidad", "unidades"];
  return `${q} ${q === 1 ? uno : varios}`;
};

function ahoraLocal(tz: string, base = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(base).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
const diaDe = (f: string) => Date.UTC(+f.slice(0, 4), +f.slice(5, 7) - 1, +f.slice(8, 10));
const diasEntre = (a: string, b: string) => Math.round((diaDe(b) - diaDe(a)) / 864e5);
const restarDia = (f: string) => new Date(diaDe(f) - 864e5).toISOString().slice(0, 10);

// Misma regla que la app (isScheduledOn)
function tocaEseDia(m: Med, fecha: string) {
  if (m.paused) return false;
  if (fecha < m.startDate) return false;
  if (m.endDate && fecha > m.endDate) return false;
  const f = m.freq || { type: "daily" };
  if (f.type === "weekdays") return (f.days || []).includes(new Date(diaDe(fecha)).getUTCDay());
  if (f.type === "interval") return diasEntre(m.startDate, fecha) % Math.max(1, f.every || 1) === 0;
  return true;
}

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// deno-lint-ignore no-explicit-any
async function llaves(db: any) {
  const { data } = await db.rpc("push_keys_get");
  if (data?.length) return data[0] as { public_key: string; private_key: string };
  const par = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = b64url(await crypto.subtle.exportKey("raw", par.publicKey));
  const priv = (await crypto.subtle.exportKey("jwk", par.privateKey)).d!;
  await db.rpc("push_keys_set", { p_public: pub, p_private: priv });
  const { data: d2 } = await db.rpc("push_keys_get"); // por si otra ejecución las creó al mismo tiempo
  return d2[0] as { public_key: string; private_key: string };
}

Deno.serve(async (req) => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: autorizado } = await db.rpc("push_cron_ok", { p: req.headers.get("x-cron-secret") ?? "" });
  if (!autorizado) return new Response("No autorizado", { status: 401 });

  const k = await llaves(db);
  webpush.setVapidDetails(SUBJECT, k.public_key, k.private_key);
  const ahora = new Date();

  // Android: cancelar alarmas de tomas que otra persona ya registró
  const android = await cancelarEnAndroid(db, ahora).catch((e) => { console.error("fcm", String(e)); return 0; });

  const { data: subs } = await db.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth, tz, profile_ids, repeat_min");
  const activas = (subs || []).filter((s) => s.profile_ids?.length);
  if (!activas.length) return Response.json({ enviados: 0, android });

  const perfiles = [...new Set(activas.flatMap((s) => s.profile_ids as string[]))];
  const [{ data: filas }, { data: nombres }] = await Promise.all([
    db.from("medications").select("id, profile_id, data").in("profile_id", perfiles).eq("deleted", false),
    db.from("profiles").select("id, name").in("id", perfiles),
  ]);
  const nombre = new Map((nombres || []).map((p) => [p.id, p.name]));
  const meds = new Map<string, Med[]>();
  for (const f of filas || []) {
    const l = meds.get(f.profile_id) || [];
    l.push({ ...(f.data as Med), id: f.id });
    meds.set(f.profile_id, l);
  }

  // Tomas pendientes de las últimas 3 horas por teléfono
  type Cand = { sub: typeof activas[number]; perfil: string; med: Med; key: string; hora: string; minutos: number };
  const cands: Cand[] = [];
  for (const sub of activas) {
    const { fecha, min } = ahoraLocal(sub.tz);
    const ayer = restarDia(fecha);
    for (const perfil of sub.profile_ids as string[]) {
      for (const med of meds.get(perfil) || []) {
        for (const hora of med.times || []) {
          const hm = Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
          for (const [dia, extra] of [[fecha, 0], [ayer, 1440]] as const) {
            const minutos = min + extra - hm;
            if (minutos < 0 || minutos > MAX_MIN) continue;
            if (!tocaEseDia(med, dia)) continue;
            const due = ahora.getTime() - minutos * 60000;
            if (med.startAt && due < med.startAt - 60000) continue;
            if (med.schedFrom && due < med.schedFrom - 60000) continue; // horario cambiado: el nuevo rige desde el cambio
            if (med.endAt && due >= med.endAt) continue;
            cands.push({ sub, perfil, med, key: `${med.id}|${dia}|${hora}`, hora, minutos });
          }
        }
      }
    }
  }
  let n = 0;
  const vencidas = new Set<number>();
  // deno-lint-ignore no-explicit-any
  async function enviar(sub: any, payload: Record<string, string>, clave: string, count: number) {
    if (vencidas.has(sub.id)) return false;
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload), { TTL: 1800, urgency: "high" },
      );
      await db.from("push_sent").upsert({ subscription_id: sub.id, dose_key: clave, count, last_at: ahora.toISOString() });
      n++;
      return true;
    } catch (e) {
      // deno-lint-ignore no-explicit-any
      const status = (e as any)?.statusCode;
      if (status === 404 || status === 410) { vencidas.add(sub.id); await db.from("push_subscriptions").delete().eq("id", sub.id); }
      else console.error("push", status, String(e));
      return false;
    }
  }

  // 1) Avisar a la familia cuando otra persona registra una toma (últimos 3 minutos)
  const { data: recientes } = await db.from("dose_logs").select("profile_id, dose_key, med_id, status, by_user, by_name, updated_at")
    .in("profile_id", perfiles).not("status", "is", null).gt("updated_at", new Date(ahora.getTime() - 3 * 60000).toISOString());
  if (recientes?.length) {
    const claves = recientes.map((r) => `reg|${r.dose_key}|${r.updated_at}`);
    const { data: ya } = await db.from("push_sent").select("subscription_id, dose_key").in("dose_key", claves);
    const hecho = new Set((ya || []).map((x) => `${x.subscription_id}#${x.dose_key}`));
    for (const r of recientes) {
      const clave = `reg|${r.dose_key}|${r.updated_at}`;
      const med = (meds.get(r.profile_id) || []).find((m) => m.id === r.med_id);
      if (!med || esSueno(med)) continue; // los avisos de sueño no se anuncian a la familia
      const hora = r.dose_key.split("|")[2] || "";
      for (const sub of activas) {
        if (sub.user_id === r.by_user || !(sub.profile_ids as string[]).includes(r.profile_id) || hecho.has(`${sub.id}#${clave}`)) continue;
        const quien = r.by_name || "Alguien";
        const titulo = esComida(med)
          ? `${r.status === "skipped" ? "✕" : "✓"} ${quien} registró ${COMIDA[med.mealType || ""] || "la comida"}${r.status === "partial" ? " (a medias)" : r.status === "skipped" ? " (no comió)" : ""}`
          : esMedicion(med)
          ? (r.status === "taken" ? `✓ ${quien} registró ${ARTICULO[med.vitalType || ""] || "una medición"}` : `⏭ ${quien} omitió una medición`)
          : (r.status === "taken" ? `✓ ${quien} registró una toma` : `⏭ ${quien} omitió una toma`);
        const cuerpo = `${nombre.get(r.profile_id) ? nombre.get(r.profile_id) + " · " : ""}${med.name}${med.strength ? " " + med.strength : ""} (${hora})`;
        // misma etiqueta que el recordatorio: lo reemplaza en la pantalla
        await enviar(sub, { title: titulo, body: cuerpo, key: r.dose_key, tag: r.dose_key }, clave, 1);
      }
    }
  }

  // 2) Recordatorios de tomas pendientes
  if (!cands.length) return Response.json({ enviados: n, android });

  const keys = [...new Set(cands.map((c) => c.key))];
  const { data: registradas } = await db.from("dose_logs").select("profile_id, dose_key").in("dose_key", keys).not("status", "is", null);
  const yaRegistrada = new Set((registradas || []).map((r) => `${r.profile_id}#${r.dose_key}`));
  const { data: enviados } = await db.from("push_sent").select("subscription_id, dose_key, count")
    .in("subscription_id", activas.map((s) => s.id)).in("dose_key", keys);
  const cuenta = new Map((enviados || []).map((e) => [`${e.subscription_id}#${e.dose_key}`, e.count as number]));

  for (const c of cands) {
    if (yaRegistrada.has(`${c.perfil}#${c.key}`) || vencidas.has(c.sub.id)) continue;
    // aviso número k: el original (k = 0) y uno cada repeat_min minutos
    const cada = esSueno(c.med) ? 0 : (c.sub.repeat_min || 0); // el sueño no repite avisos
    const k = cada ? Math.floor(c.minutos / cada) : (c.minutos < 3 ? 0 : -1);
    if (k < 0) continue;
    const ya = cuenta.get(`${c.sub.id}#${c.key}`) ?? 0;
    if (ya > k) continue;
    const art = ARTICULO[c.med.vitalType || ""] || "tus signos";
    const comida = COMIDA[c.med.mealType || ""] || "la comida";
    const titulo = esSueno(c.med)
      ? (c.hora === c.med.wakeTime ? "☀️ ¿Cómo dormiste?" : "🌙 En 30 min es hora de dormir")
      : esComida(c.med)
      ? (ya === 0 ? `🍽️ Hora de ${comida}` : `🍽️ ¿Ya se registró ${comida}?`)
      : esMedicion(c.med)
      ? (ya === 0 ? `🩺 Hora de medir ${art}` : `🩺 ¿Ya mediste ${art}?`)
      : (ya === 0 ? "💊 Es hora de tu medicina" : "💊 ¿Ya tomaste tu medicina?");
    const detalle = esSueno(c.med)
      ? (c.hora === c.med.wakeTime ? "toca para registrar la noche" : `meta: dormir a las ${c.med.bedTime}`)
      : esComida(c.med) ? (menuDe(c.med, c.key.split("|")[1]) || "sin menú") : doseText(c.med);
    const cuerpo = `${nombre.get(c.perfil) ? nombre.get(c.perfil) + " · " : ""}${c.med.name}${c.med.strength ? " " + c.med.strength : ""} · ${detalle} (${c.hora})`;
    if (await enviar(c.sub, { title: titulo, body: cuerpo, key: c.key, tag: c.key }, c.key, ya + 1)) cuenta.set(`${c.sub.id}#${c.key}`, ya + 1);
  }
  // limpiar registros de más de 2 días
  await db.from("push_sent").delete().lt("last_at", new Date(Date.now() - 2 * 864e5).toISOString());
  return Response.json({ enviados: n, android });
});
