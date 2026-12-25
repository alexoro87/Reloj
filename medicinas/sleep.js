/* MediHora — Sueño (pestaña Salud → Sueño): registrar a qué hora se durmió y despertó, calidad,
   despertares y etiquetas; meta de sueño con recordatorios; estadísticas y relación con medicinas.
   Cada noche se guarda en state.sleeps (tabla sleeps si el perfil está compartido).
   La meta es una "medicina" de tipo sueño (kind: "sleep") con dos avisos: prepararse y "¿Cómo dormiste?". */
"use strict";

let healthTab = "vitals";   // vitals | sleep
let sleepDays = 14;
let sleepEditing = null;     // id de la noche que se edita
let sleepForm = { profileId: null, quality: 0, wakes: 0, tags: [], nap: false };

const SLEEP_TAGS = ["café", "ejercicio", "estrés", "enfermo", "pantallas", "cena pesada", "medicina nueva"];
const QUALITY = ["", "😫", "😕", "😐", "🙂", "😴"];
const QUALITY_TXT = ["", "Muy mal", "Mal", "Regular", "Bien", "Muy bien"];
const QUALITY_COLOR = ["#94a3b8", "#e5484d", "#f97316", "#e8a317", "#84cc16", "#22a06b"];

const sleepGoalOf = pid => state.meds.find(m => isSleepSched(m) && m.profileId === pid) || null;
const sleepsInView = () => (state.sleeps || []).filter(v => state.currentProfile === "all" || v.profileId === state.currentProfile);
const openSleepOf = pid => (state.sleeps || []).find(v => v.profileId === pid && !v.end && Date.now() - v.start < 20 * 3600e3);
const toMin = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fromMin = m => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; };
const fmtDur = mins => `${Math.floor(mins / 60)} h${mins % 60 ? " " + pad(Math.round(mins % 60)) + " min" : ""}`;
// La noche "pertenece" al día en que empezó (si empezó de madrugada, al día anterior)
const nightOf = v => ymd(new Date(v.start - 12 * 3600e3));

/* ---------- Botones rápidos en «Hoy» ---------- */

function sleepQuickProfiles() {
  const ids = state.currentProfile === "all" ? state.profiles.map(p => p.id) : [state.currentProfile];
  const recent = Date.now() - 30 * 864e5;
  return ids.filter(pid => sleepGoalOf(pid) || (state.sleeps || []).some(v => v.profileId === pid && v.start > recent));
}

function renderSleepQuick() {
  const box = document.getElementById("sleep-quick");
  if (!box) return;
  const h = new Date().getHours();
  const isToday = ymd(selectedDate) === ymd(new Date());
  const btns = [];
  if (isToday) for (const pid of sleepQuickProfiles()) {
    const p = profileById(pid);
    const who = multiProfile() ? ` · ${esc(p?.name || "")}` : "";
    const open = openSleepOf(pid);
    if (open) btns.push(`<button type="button" class="btn full sleep-btn" data-sleep-wake="${esc(open.id)}">☀️ Ya desperté${who} <span class="muted small">(desde ${hhmm(new Date(open.start))})</span></button>`);
    else {
      const goal = sleepGoalOf(pid);
      const nearBed = goal ? (() => { const d = (h * 60 + new Date().getMinutes()) - toMin(goal.bedTime); return d > -150 && d < 360; })() : false;
      if (h >= 18 || h < 4 || nearBed) btns.push(`<button type="button" class="btn ghost full sleep-btn" data-sleep-start="${esc(pid)}">🌙 Me voy a dormir${who}</button>`);
    }
  }
  box.innerHTML = btns.join("");
  box.classList.toggle("hidden", !btns.length);
}

function sleepStart(pid) {
  const v = { id: "s-" + uid(), profileId: pid, start: Date.now(), end: null, quality: 0, wakes: 0, tags: [], note: "", nap: false, by: myName(), byUser: syncUserId() };
  state.sleeps ||= [];
  state.sleeps.push(v);
  save(); syncSleep(v);
  markSleepReminder(pid, "bed");
  renderAll();
  toast("🌙 Buenas noches", { action: "Deshacer", onAction: () => { state.sleeps = state.sleeps.filter(x => x.id !== v.id); syncSleepDeleted(v); save(); renderAll(); } });
}

// Da por hecho el aviso del día (prepararse / ¿cómo dormiste?) para que no vuelva a sonar
function markSleepReminder(pid, which) {
  const g = sleepGoalOf(pid);
  if (!g) return;
  const t = which === "bed" ? g.times.find(x => x !== g.wakeTime) : g.wakeTime;
  if (!t) return;
  for (const d of [new Date(), addDays(new Date(), -1)]) {
    const key = doseKey(g.id, ymd(d), t);
    const dose = findDose(key);
    if (dose && !state.log[key] && Math.abs(dose.due - Date.now()) < 14 * 3600e3) { setDose(key, "taken"); break; }
  }
}

/* ---------- Registrar / editar una noche ---------- */

function openSleepSheet(id = null, opts = {}) {
  const v = id ? state.sleeps.find(x => x.id === id) : null;
  sleepEditing = id;
  const defPid = v?.profileId || opts.profileId || (state.currentProfile !== "all" ? state.currentProfile : state.profiles[0].id);
  sleepForm = { profileId: defPid, quality: v?.quality || 0, wakes: v?.wakes || 0, tags: [...(v?.tags || [])], nap: !!v?.nap };
  const f = document.getElementById("sleep-form");
  f.reset();
  const goal = sleepGoalOf(defPid);
  const now = new Date();
  const start = v?.start ? new Date(v.start) : (() => { const d = goal ? atTime(ymd(addDays(now, -1)), goal.bedTime) : new Date(now.getTime() - 8 * 3600e3); return d; })();
  const end = v ? (v.end ? new Date(v.end) : now) : now;
  f.start.value = `${ymd(start)}T${hhmm(start)}`;
  f.end.value = `${ymd(end)}T${hhmm(end)}`;
  f.note.value = v?.note || "";
  document.getElementById("sleep-sheet-title").textContent = v ? (v.end ? "Editar noche" : "¿Cómo dormiste?") : "Registrar sueño";
  document.getElementById("btn-sleep-delete").classList.toggle("hidden", !v);
  renderSleepForm();
  document.getElementById("sleep-sheet").classList.remove("hidden");
}

function renderSleepForm() {
  document.getElementById("sleep-for").classList.toggle("hidden", !multiProfile() || !!sleepEditing);
  document.getElementById("sleep-for-chips").innerHTML = state.profiles.map(p =>
    `<button type="button" class="pchip ${p.id === sleepForm.profileId ? "active" : ""}" data-sfor="${esc(p.id)}">${avatar(p, 22)} ${esc(p.name)}</button>`).join("");
  document.getElementById("sleep-quality").innerHTML = [1, 2, 3, 4, 5].map(q =>
    `<button type="button" class="${q === sleepForm.quality ? "active" : ""}" data-squal="${q}" title="${QUALITY_TXT[q]}">${QUALITY[q]}</button>`).join("");
  document.getElementById("sleep-wakes").innerHTML = [0, 1, 2, 3].map(n =>
    `<button type="button" class="${n === sleepForm.wakes ? "active" : ""}" data-swakes="${n}">${n === 3 ? "3+" : n}</button>`).join("");
  document.getElementById("sleep-tags").innerHTML = SLEEP_TAGS.map(t =>
    `<button type="button" class="mini-chip ${sleepForm.tags.includes(t) ? "on" : ""}" data-stag="${esc(t)}">${esc(t)}</button>`).join("");
  document.getElementById("sleep-nap").checked = sleepForm.nap;
}

function closeSleepSheet() {
  document.getElementById("sleep-sheet").classList.add("hidden");
  sleepEditing = null;
}

function saveSleep() {
  const f = document.getElementById("sleep-form");
  const start = new Date(f.start.value).getTime(), end = new Date(f.end.value).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) { toast("Indica a qué hora se durmió y despertó"); return; }
  if (end <= start) { toast("La hora de despertar debe ser después de la de dormir"); return; }
  if (end - start > 20 * 3600e3) { toast("Revisa las horas: son más de 20 horas de sueño"); return; }
  if (end > Date.now() + 10 * 60000) { toast("La hora de despertar no puede ser en el futuro"); return; }
  state.sleeps ||= [];
  const prev = sleepEditing ? state.sleeps.find(x => x.id === sleepEditing) : null;
  const v = {
    id: prev?.id || "s-" + uid(), profileId: prev?.profileId || sleepForm.profileId, start, end,
    quality: sleepForm.quality, wakes: sleepForm.wakes, tags: sleepForm.tags, note: f.note.value.trim().slice(0, 200),
    nap: document.getElementById("sleep-nap").checked, by: myName(), byUser: syncUserId()
  };
  if (prev) Object.assign(prev, v); else state.sleeps.push(v);
  save(); syncSleep(prev || v);
  if (!v.nap) markSleepReminder(v.profileId, "wake");
  closeSleepSheet();
  renderAll();
  toast(`${v.nap ? "😴 Siesta" : "☀️ Noche"} registrada: ${fmtDur(Math.round((end - start) / 60000))}`);
}

async function deleteSleep() {
  const v = state.sleeps.find(x => x.id === sleepEditing);
  if (!v) return;
  if (!(await ask({ title: "¿Eliminar este registro de sueño?", ok: "Eliminar", danger: true }))) return;
  state.sleeps = state.sleeps.filter(x => x.id !== v.id);
  save(); syncSleepDeleted(v);
  closeSleepSheet();
  renderAll();
}

/* ---------- Meta de sueño ---------- */

function openSleepGoal() {
  const pid = state.currentProfile !== "all" ? state.currentProfile : state.profiles[0].id;
  const g = sleepGoalOf(pid);
  const f = document.getElementById("sleep-goal-form");
  f.bed.value = g?.bedTime || "21:00";
  f.wake.value = g?.wakeTime || "07:00";
  f.remind.checked = g ? !g.paused : true;
  document.getElementById("sleep-goal-who").textContent = multiProfile() ? `Para ${profileById(pid)?.name || ""}` : "";
  document.getElementById("sleep-goal-form").dataset.pid = pid;
  document.getElementById("btn-goal-delete").classList.toggle("hidden", !g);
  updateGoalHours();
  document.getElementById("sleep-goal-sheet").classList.remove("hidden");
}

function goalMinutes() {
  const f = document.getElementById("sleep-goal-form");
  if (!f.bed.value || !f.wake.value) return 0;
  return ((toMin(f.wake.value) - toMin(f.bed.value)) + 1440) % 1440 || 1440;
}
function updateGoalHours() { document.getElementById("sleep-goal-hours").textContent = `Meta: ${fmtDur(goalMinutes())} de sueño`; }

function saveSleepGoal() {
  const f = document.getElementById("sleep-goal-form");
  const pid = f.dataset.pid;
  if (!f.bed.value || !f.wake.value) { toast("Indica la hora de dormir y de despertar"); return; }
  const prep = fromMin(toMin(f.bed.value) - 30);
  const existing = sleepGoalOf(pid);
  const g = {
    id: existing?.id || uid(), profileId: pid, kind: "sleep", name: "Sueño", form: "sleep", qty: 1, color: "#6366f1",
    bedTime: f.bed.value, wakeTime: f.wake.value, hours: Math.round(goalMinutes() / 6) / 10,
    plan: "custom", freq: { type: "daily" }, times: [...new Set([prep, f.wake.value])].sort(),
    startDate: existing?.startDate || ymd(new Date()), endDate: null, startAt: null, endAt: null, durationDays: null,
    paused: !f.remind.checked, createdAt: existing?.createdAt || Date.now()
  };
  if (existing) Object.assign(existing, g); else state.meds.push(g);
  save(); syncMed(existing || g);
  scheduleFutureNotifications();
  document.getElementById("sleep-goal-sheet").classList.add("hidden");
  renderAll();
  toast(f.remind.checked ? `Meta guardada · aviso a las ${prep} y a las ${f.wake.value}` : "Meta guardada (sin avisos)");
}

async function deleteSleepGoal() {
  const pid = document.getElementById("sleep-goal-form").dataset.pid;
  const g = sleepGoalOf(pid);
  if (!g) return;
  if (!(await ask({ title: "¿Quitar la meta de sueño?", text: "Se quitan también sus recordatorios. Los registros de sueño se conservan.", ok: "Quitar", danger: true }))) return;
  syncMedDeleted(g);
  state.meds = state.meds.filter(m => m.id !== g.id);
  for (const k of Object.keys(state.log)) if (k.startsWith(g.id + "|")) delete state.log[k];
  save();
  document.getElementById("sleep-goal-sheet").classList.add("hidden");
  renderAll();
}

/* ---------- Estadísticas ---------- */

function sleepStats(nights) {
  const dur = nights.map(v => (v.end - v.start) / 60000);
  const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  // horas de dormir medidas desde las 12:00 para promediar bien alrededor de medianoche
  const bedRel = nights.map(v => { const d = new Date(v.start); return ((d.getHours() * 60 + d.getMinutes()) - 720 + 1440) % 1440; });
  const wake = nights.map(v => { const d = new Date(v.end); return d.getHours() * 60 + d.getMinutes(); });
  const q = nights.filter(v => v.quality).map(v => v.quality);
  const bedAvg = avg(bedRel);
  const sd = bedRel.length > 1 ? Math.sqrt(avg(bedRel.map(x => (x - bedAvg) ** 2))) : null;
  return { n: nights.length, dur: avg(dur), bed: bedAvg === null ? null : fromMin(bedAvg + 720), wake: avg(wake) === null ? null : fromMin(avg(wake)), sd, q: avg(q), durs: dur };
}

function tagInsights(nights) {
  const out = [];
  for (const t of SLEEP_TAGS) {
    const w = nights.filter(v => v.tags?.includes(t)), wo = nights.filter(v => !v.tags?.includes(t));
    if (w.length < 2 || wo.length < 2) continue;
    const a = sleepStats(w), b = sleepStats(wo);
    const dd = Math.round(a.dur - b.dur);
    if (Math.abs(dd) >= 15) out.push(`Las noches con <b>${esc(t)}</b> durmió ${fmtDur(Math.abs(dd))} ${dd < 0 ? "menos" : "más"}.`);
    if (a.q && b.q && Math.abs(a.q - b.q) >= 0.5) out.push(`Con <b>${esc(t)}</b> la calidad ${a.q > b.q ? "sube" : "baja"} a ${a.q.toFixed(1)} (sin: ${b.q.toFixed(1)}).`);
  }
  return out;
}

// Medicinas que empezaron o cambiaron de horario en el periodo (para ver si afectan el sueño)
function medEvents(from) {
  const ev = [];
  for (const m of state.meds) {
    if (isSpecial(m) || !medInView(m)) continue;
    const st = m.startAt ? ymd(new Date(m.startAt)) : m.startDate;
    if (st >= ymd(from)) ev.push({ ds: st, txt: `Empezó ${m.name}` });
    if (m.schedFrom && ymd(new Date(m.schedFrom)) >= ymd(from)) ev.push({ ds: ymd(new Date(m.schedFrom)), txt: `Cambio de horario de ${m.name}` });
  }
  return ev;
}

/* ---------- Pantalla ---------- */

function renderHealthTab() {
  document.querySelectorAll("#health-seg [data-htab]").forEach(b => b.classList.toggle("active", b.dataset.htab === healthTab));
  document.getElementById("vitals-pane").classList.toggle("hidden", healthTab !== "vitals");
  document.getElementById("sleep-pane").classList.toggle("hidden", healthTab !== "sleep");
  document.getElementById("btn-add-vital").textContent = healthTab === "sleep" ? "+ Registrar sueño" : "+ Registrar";
}

function renderSleep() {
  const root = document.getElementById("sleep-pane");
  if (!root) return;
  const pidView = state.currentProfile !== "all" ? state.currentProfile : null;
  const goal = sleepGoalOf(pidView || state.profiles[0].id);
  const today = startOfDay(new Date());
  const from = addDays(today, -(sleepDays - 1));
  const all = sleepsInView().filter(v => v.end).sort((a, b) => b.start - a.start);
  const nights = all.filter(v => !v.nap && nightOf(v) >= ymd(addDays(from, -1)));
  const s = sleepStats(nights);
  const goalMin = goal ? goal.hours * 60 : null;
  const met = goalMin ? nights.filter(v => (v.end - v.start) / 60000 >= goalMin - 15).length : 0;
  let html = `<div class="card">
    <div class="vsched-head"><h3>🎯 Meta de sueño</h3><button type="button" class="mini-chip" id="btn-sleep-goal">${goal ? "Cambiar" : "+ Poner meta"}</button></div>
    ${goal ? `<p>Dormir a las <b>${goal.bedTime}</b> y despertar a las <b>${goal.wakeTime}</b> · ${fmtDur(goal.hours * 60)}</p>
      <p class="muted small">${goal.paused ? "Sin recordatorios" : `Avisos: ${goal.times.find(t => t !== goal.wakeTime) || ""} (prepararse) y ${goal.wakeTime} (¿cómo dormiste?)`}${multiProfile() && !pidView ? ` · ${esc(profileOf(goal).name)}` : ""}</p>`
      : `<p class="muted small">Pon a qué hora dormir y despertar; te recordaremos prepararte y registrar la noche.</p>`}
  </div>`;
  html += `<div class="seg" id="sleep-range" style="margin:10px 0">${[7, 14, 30].map(n => `<button type="button" data-sdays="${n}" class="${n === sleepDays ? "active" : ""}">${n} días</button>`).join("")}</div>`;
  if (!nights.length) {
    html += `<div class="empty"><div class="big">🌙</div><p>Aún no hay noches registradas en este periodo.<br>Usa <b>🌙 Me voy a dormir</b> en «Hoy» o <b>+ Registrar sueño</b>.</p></div>`;
  } else {
    html += `<div class="card">
      <p class="rep-summary">Durmió <b>${fmtDur(Math.round(s.dur))}</b> en promedio${goalMin ? ` · meta ${fmtDur(goalMin)} · <b>${met} de ${s.n}</b> noches la cumplió` : ""}</p>
      <div class="diet-stats">
        <div><b>${s.bed || "–"}</b><span class="muted small">Se duerme</span></div>
        <div><b>${s.wake || "–"}</b><span class="muted small">Despierta</span></div>
        <div><b>${s.q ? QUALITY[Math.round(s.q)] + " " + s.q.toFixed(1) : "–"}</b><span class="muted small">Calidad</span></div>
      </div>
      ${s.sd !== null ? `<p class="muted small" style="margin-top:8px">Regularidad: ${s.sd <= 30 ? "✅ muy constante" : s.sd <= 60 ? "🙂 bastante constante" : "⚠️ irregular"} (la hora de dormir varía ±${Math.round(s.sd)} min)</p>` : ""}
    </div>
    <div class="card"><h3>Noches (${sleepDays} días)</h3><div id="sleep-chart"></div>
      <div class="vlegend"><span><i style="background:${QUALITY_COLOR[5]}"></i>Muy bien</span><span><i style="background:${QUALITY_COLOR[3]}"></i>Regular</span><span><i style="background:${QUALITY_COLOR[1]}"></i>Muy mal</span>${goal ? `<span><i style="background:var(--plan)"></i>Meta</span>` : ""}</div>
    </div>`;
    const ins = tagInsights(nights);
    const evs = medEvents(from);
    if (ins.length || evs.length) html += `<div class="card"><h3>💡 Qué influye</h3>${ins.map(t => `<p class="small">${t}</p>`).join("")}${evs.map(e => `<p class="small">💊 ${esc(e.txt)} el ${parseYmd(e.ds).toLocaleDateString("es", { day: "numeric", month: "short" })} (marcado en la gráfica)</p>`).join("")}</div>`;
  }
  const hist = all.slice(0, 20);
  if (hist.length) html += `<div class="card"><h3>Historial</h3>${hist.map(v => {
    const mins = Math.round((v.end - v.start) / 60000);
    const who = multiProfile() && !pidView ? `${esc(profileById(v.profileId)?.name || "")} · ` : "";
    const extra = [v.wakes ? `${v.wakes >= 3 ? "3+" : v.wakes} despertar${v.wakes === 1 ? "" : "es"}` : "", (v.tags || []).join(", "), v.note].filter(Boolean).map(esc).join(" · ");
    const by = v.byUser && v.byUser !== syncUserId() && v.by ? ` · ${esc(v.by)}` : "";
    return `<button type="button" class="vital-row" data-sleep="${esc(v.id)}">
      <span><b>${v.nap ? "😴 Siesta" : QUALITY[v.quality] || "🌙"} ${fmtDur(mins)}</b> <span class="muted small">${hhmm(new Date(v.start))} → ${hhmm(new Date(v.end))}</span><br>
      <span class="muted small">${who}${new Date(v.start).toLocaleDateString("es", { weekday: "short", day: "numeric", month: "short" })}${extra ? " · " + extra : ""}${by}</span></span>
      <span class="muted">›</span></button>`;
  }).join("")}</div>`;
  root.innerHTML = html;
  if (nights.length) drawSleepChart(nights, from, today, goal);
}

// Una barra por noche, de la hora en que se durmió a la de despertar (eje: 18:00 → 12:00)
function drawSleepChart(nights, from, today, goal) {
  const box = document.getElementById("sleep-chart");
  const days = [];
  for (let d = addDays(from, -1); d < today; d = addDays(d, 1)) days.push(ymd(d));
  const W = Math.max(280, box.clientWidth || 320), H = 220, L = 40, R = 8, T = 18, B = 24;
  const lo = 18 * 60, hi = 36 * 60; // 18:00 a 12:00 del día siguiente
  const y = mm => T + (H - T - B) * (Math.min(Math.max(mm, lo), hi) - lo) / (hi - lo);
  const rel = (ts, ds) => (ts - parseYmd(ds).getTime()) / 60000; // minutos desde la medianoche de esa noche
  const colW = (W - L - R) / days.length;
  const x = i => L + colW * i + colW / 2;
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="vchart" role="img" aria-label="Horas de sueño por noche">`;
  for (let m = lo; m <= hi; m += 180) svg += `<line x1="${L}" x2="${W - R}" y1="${y(m)}" y2="${y(m)}" class="grid"/><text x="${L - 4}" y="${y(m) + 3}" text-anchor="end" class="ax">${fromMin(m)}</text>`;
  if (goal) {
    for (const t of [goal.bedTime, goal.wakeTime]) {
      let m = toMin(t); if (m < 12 * 60) m += 1440;
      svg += `<line x1="${L}" x2="${W - R}" y1="${y(m)}" y2="${y(m)}" stroke="var(--plan)" stroke-dasharray="5 4" stroke-width="1.5"/>`;
    }
  }
  const bw = Math.max(4, Math.min(18, colW * 0.6));
  const evs = medEvents(from);
  days.forEach((ds, i) => {
    const v = nights.find(n => nightOf(n) === ds);
    if (v) {
      const a = rel(v.start, ds), b = rel(v.end, ds);
      svg += `<rect x="${x(i) - bw / 2}" y="${y(a)}" width="${bw}" height="${Math.max(2, y(b) - y(a))}" rx="${bw / 3}" fill="${QUALITY_COLOR[v.quality || 0]}"><title>${hhmm(new Date(v.start))} → ${hhmm(new Date(v.end))}</title></rect>`;
    }
    if (evs.some(e => e.ds === addDaysYmd(ds, 1) || e.ds === ds)) svg += `<text x="${x(i)}" y="12" text-anchor="middle" font-size="10">💊</text>`;
  });
  const every = Math.max(1, Math.ceil(days.length / 6));
  days.forEach((ds, i) => { const last = i === days.length - 1; if ((i % every === 0 && (last || days.length - 1 - i >= every)) || last) { const d = parseYmd(ds); svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" class="ax">${d.getDate()}/${d.getMonth() + 1}</text>`; } });
  box.innerHTML = svg + "</svg>";
}
const addDaysYmd = (ds, n) => ymd(addDays(parseYmd(ds), n));

// Al tocar un aviso de sueño
function sleepFromReminder(key) {
  const d = findDose(key);
  if (!d) return;
  showView("vitals"); healthTab = "sleep"; renderVitals();
  if (d.time === d.med.wakeTime) {
    const open = openSleepOf(d.med.profileId);
    openSleepSheet(open ? open.id : null, { profileId: d.med.profileId });
  }
}

function sleepInit() {
  document.getElementById("health-seg").onclick = e => {
    const b = e.target.closest("[data-htab]");
    if (b) { healthTab = b.dataset.htab; renderVitals(); }
  };
  document.getElementById("sleep-pane").onclick = e => {
    if (e.target.closest("#btn-sleep-goal")) return openSleepGoal();
    const r = e.target.closest("[data-sdays]");
    if (r) { sleepDays = Number(r.dataset.sdays); renderSleep(); return; }
    const b = e.target.closest("[data-sleep]");
    if (b) openSleepSheet(b.dataset.sleep);
  };
  document.getElementById("sleep-quick").onclick = e => {
    const s = e.target.closest("[data-sleep-start]");
    if (s) return sleepStart(s.dataset.sleepStart);
    const w = e.target.closest("[data-sleep-wake]");
    if (w) openSleepSheet(w.dataset.sleepWake);
  };
  const sheet = document.getElementById("sleep-sheet");
  sheet.onclick = e => {
    if (e.target === sheet) return closeSleepSheet();
    const t = e.target.closest("[data-sfor],[data-squal],[data-swakes],[data-stag]");
    if (!t) return;
    if (t.dataset.sfor) sleepForm.profileId = t.dataset.sfor;
    if (t.dataset.squal) sleepForm.quality = Number(t.dataset.squal);
    if (t.dataset.swakes) sleepForm.wakes = Number(t.dataset.swakes);
    if (t.dataset.stag) { const tag = t.dataset.stag; sleepForm.tags = sleepForm.tags.includes(tag) ? sleepForm.tags.filter(x => x !== tag) : [...sleepForm.tags, tag]; }
    sleepForm.nap = document.getElementById("sleep-nap").checked;
    renderSleepForm();
  };
  document.getElementById("sleep-form").onsubmit = e => { e.preventDefault(); saveSleep(); };
  document.getElementById("btn-sleep-cancel").onclick = closeSleepSheet;
  document.getElementById("btn-sleep-delete").onclick = deleteSleep;
  const gsheet = document.getElementById("sleep-goal-sheet");
  gsheet.onclick = e => { if (e.target === gsheet) gsheet.classList.add("hidden"); };
  document.getElementById("sleep-goal-form").oninput = updateGoalHours;
  document.getElementById("sleep-goal-form").onsubmit = e => { e.preventDefault(); saveSleepGoal(); };
  document.getElementById("btn-goal-cancel").onclick = () => gsheet.classList.add("hidden");
  document.getElementById("btn-goal-delete").onclick = deleteSleepGoal;
}
sleepInit();
