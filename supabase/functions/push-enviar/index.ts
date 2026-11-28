// MediHora — Notificaciones push (versión web / iPhone): avisa de las tomas aunque la app esté cerrada.
// Lo llama pg_cron cada minuto con el encabezado x-cron-secret (clave en Vault: push_cron_secret).
// La primera vez genera las llaves VAPID y las guarda en private.push_keys.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import webpush from "npm:web-push@3.6.7";

const MAX_MIN = 180; // los avisos repetidos se detienen a las 3 horas
const SUBJECT = "https://alexoro87.github.io/Reloj/medicinas/";

type Med = {
  id: string; name: string; strength?: string; form?: string; qty?: number; paused?: boolean;
  freq?: { type?: string; days?: number[]; every?: number }; times: string[];
  startDate: string; endDate?: string | null; startAt?: number | null; endAt?: number | null;
};

const UNIDADES: Record<string, [string, string]> = {
  "comprimido": ["comprimido", "comprimidos"], "cápsula": ["cápsula", "cápsulas"], "gota": ["gota", "gotas"],
  "ml": ["ml", "ml"], "inyección": ["inyección", "inyecciones"], "inhalación": ["inhalación", "inhalaciones"],
  "sobre": ["sobre", "sobres"], "aplicación": ["aplicación", "aplicaciones"], "unidad": ["unidad", "unidades"],
};
const doseText = (m: Med) => {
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

  const { data: subs } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth, tz, profile_ids, repeat_min");
  const activas = (subs || []).filter((s) => s.profile_ids?.length);
  if (!activas.length) return Response.json({ enviados: 0 });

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
            if (med.endAt && due >= med.endAt) continue;
            cands.push({ sub, perfil, med, key: `${med.id}|${dia}|${hora}`, hora, minutos });
          }
        }
      }
    }
  }
  if (!cands.length) return Response.json({ enviados: 0 });

  const keys = [...new Set(cands.map((c) => c.key))];
  const { data: registradas } = await db.from("dose_logs").select("profile_id, dose_key").in("dose_key", keys).not("status", "is", null);
  const yaRegistrada = new Set((registradas || []).map((r) => `${r.profile_id}#${r.dose_key}`));
  const { data: enviados } = await db.from("push_sent").select("subscription_id, dose_key, count")
    .in("subscription_id", activas.map((s) => s.id)).in("dose_key", keys);
  const cuenta = new Map((enviados || []).map((e) => [`${e.subscription_id}#${e.dose_key}`, e.count as number]));

  let n = 0;
  const vencidas = new Set<number>();
  for (const c of cands) {
    if (yaRegistrada.has(`${c.perfil}#${c.key}`) || vencidas.has(c.sub.id)) continue;
    // aviso número k: el original (k = 0) y uno cada repeat_min minutos
    const cada = c.sub.repeat_min || 0;
    const k = cada ? Math.floor(c.minutos / cada) : (c.minutos < 3 ? 0 : -1);
    if (k < 0) continue;
    const ya = cuenta.get(`${c.sub.id}#${c.key}`) ?? 0;
    if (ya > k) continue;
    const titulo = ya === 0 ? "💊 Es hora de tu medicina" : "💊 ¿Ya tomaste tu medicina?";
    const cuerpo = `${nombre.get(c.perfil) ? nombre.get(c.perfil) + " · " : ""}${c.med.name}${c.med.strength ? " " + c.med.strength : ""} · ${doseText(c.med)} (${c.hora})`;
    try {
      await webpush.sendNotification(
        { endpoint: c.sub.endpoint, keys: { p256dh: c.sub.p256dh, auth: c.sub.auth } },
        JSON.stringify({ title: titulo, body: cuerpo, key: c.key, tag: c.key }),
        { TTL: 1800, urgency: "high" },
      );
      await db.from("push_sent").upsert({ subscription_id: c.sub.id, dose_key: c.key, count: ya + 1, last_at: ahora.toISOString() });
      cuenta.set(`${c.sub.id}#${c.key}`, ya + 1);
      n++;
    } catch (e) {
      // deno-lint-ignore no-explicit-any
      const status = (e as any)?.statusCode;
      if (status === 404 || status === 410) { vencidas.add(c.sub.id); await db.from("push_subscriptions").delete().eq("id", c.sub.id); }
      else console.error("push", status, String(e));
    }
  }
  // limpiar registros de más de 2 días
  await db.from("push_sent").delete().lt("last_at", new Date(Date.now() - 2 * 864e5).toISOString());
  return Response.json({ enviados: n });
});
