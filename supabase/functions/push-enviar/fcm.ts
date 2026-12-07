// Avisos a los teléfonos Android por Firebase (FCM): cuando otra persona registra una toma,
// se manda un mensaje de datos para que el teléfono cancele esa alarma aunque la app esté cerrada.
// Usa la llave de la cuenta de servicio de Firebase (JSON): secreto FCM_SERVICE_ACCOUNT o Vault «fcm_service_account».

type Cuenta = { project_id: string; client_email: string; private_key: string };
let cache: { token: string; vence: number } | null = null;

const b64u = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = ""; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function accessToken(c: Cuenta) {
  if (cache && cache.vence > Date.now() + 60_000) return cache.token;
  const pem = c.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({
    iss: c.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const firma = b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${body}.${firma}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Firebase: no se pudo autenticar " + JSON.stringify(j).slice(0, 200));
  cache = { token: j.access_token, vence: Date.now() + (j.expires_in || 3600) * 1000 };
  return cache.token;
}

// deno-lint-ignore no-explicit-any
export async function cancelarEnAndroid(db: any, ahora: Date): Promise<number> {
  // la llave puede estar como secreto de la función o guardada cifrada en la bóveda (Vault)
  const raw = Deno.env.get("FCM_SERVICE_ACCOUNT") || (await db.rpc("fcm_cuenta")).data;
  if (!raw) return 0;
  const { data: tokens } = await db.from("fcm_tokens").select("id, user_id, token, profile_ids");
  const activos = (tokens || []).filter((t: { profile_ids: string[] }) => t.profile_ids?.length);
  if (!activos.length) return 0;
  const perfiles = [...new Set(activos.flatMap((t: { profile_ids: string[] }) => t.profile_ids))];
  const { data: recientes } = await db.from("dose_logs").select("profile_id, dose_key, status, by_user, updated_at")
    .in("profile_id", perfiles).not("status", "is", null).gt("updated_at", new Date(ahora.getTime() - 3 * 60000).toISOString());
  if (!recientes?.length) return 0;
  const claves = recientes.map((r: { dose_key: string; updated_at: string }) => `${r.dose_key}|${r.updated_at}`);
  const { data: ya } = await db.from("fcm_sent").select("token_id, dose_key").in("dose_key", claves);
  const hecho = new Set((ya || []).map((x: { token_id: number; dose_key: string }) => `${x.token_id}#${x.dose_key}`));

  const cuenta: Cuenta = JSON.parse(raw);
  const bearer = await accessToken(cuenta);
  let n = 0;
  const muertos = new Set<number>();
  for (const r of recientes) {
    const clave = `${r.dose_key}|${r.updated_at}`;
    for (const t of activos) {
      if (muertos.has(t.id) || t.user_id === r.by_user || !t.profile_ids.includes(r.profile_id) || hecho.has(`${t.id}#${clave}`)) continue;
      const res = await fetch(`https://fcm.googleapis.com/v1/projects/${cuenta.project_id}/messages:send`, {
        method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: { token: t.token, data: { type: "cancel", key: r.dose_key }, android: { priority: "HIGH", ttl: "1800s" } } }),
      });
      if (res.ok) {
        await db.from("fcm_sent").upsert({ token_id: t.id, dose_key: clave, last_at: ahora.toISOString() });
        n++;
      } else {
        const txt = await res.text();
        if (res.status === 404 || /UNREGISTERED/.test(txt)) { muertos.add(t.id); await db.from("fcm_tokens").delete().eq("id", t.id); }
        else console.error("fcm", res.status, txt.slice(0, 300));
      }
    }
  }
  await db.from("fcm_sent").delete().lt("last_at", new Date(Date.now() - 2 * 864e5).toISOString());
  return n;
}
