/* MediHora — Signos vitales: presión arterial, temperatura y glucosa por persona.
   Se guardan en el teléfono y, si el perfil está compartido, se sincronizan con la familia. */
"use strict";

const VITAL_TYPES = {
  bp: { label: "Presión", icon: "🩺", unit: "mmHg" },
  temp: { label: "Temperatura", icon: "🌡️", unit: "°C" },
  glu: { label: "Glucosa", icon: "🩸", unit: "mg/dL" }
};
const GLU_CTX = { ayunas: "En ayunas", despues: "Después de comer", otro: "Otro momento" };

let vitalType = "bp";      // tipo que se ve en la pantalla
let vitalEditing = null;   // id del registro que se edita
let vitalForm = { type: "bp", profileId: null, ctx: "ayunas" };
let vitalSchedKey = null;  // toma programada que se está registrando

const vitalsInView = () => (state.vitals || []).filter(v => state.currentProfile === "all" || v.profileId === state.currentProfile);

// Clasificación orientativa (rangos generales para adultos). No sustituye al médico.
function vitalLevel(v) {
  if (v.type === "bp") {
    if (v.sys >= 140 || v.dia >= 90) return ["bad", "Alta"];
    if (v.sys < 90 || v.dia < 60) return ["warn", "Baja"];
    if (v.sys >= 130 || v.dia >= 80) return ["warn", "Elevada"];
    return ["ok", "Normal"];
  }
  if (v.type === "temp") {
    if (v.temp >= 38) return ["bad", "Fiebre"];
    if (v.temp >= 37.5) return ["warn", "Febrícula"];
    if (v.temp < 35.5) return ["warn", "Baja"];
    return ["ok", "Normal"];
  }
  if (v.glu < 70) return ["bad", "Baja"];
  const [hi, mid] = v.ctx === "ayunas" ? [126, 100] : [200, 140];
  if (v.glu >= hi) return ["bad", "Alta"];
  if (v.glu >= mid) return ["warn", "Elevada"];
  return ["ok", "Normal"];
}

function vitalValue(v) {
  if (v.type === "bp") return `${v.sys}/${v.dia}${v.pulse ? ` · ${v.pulse} lpm` : ""}`;
  if (v.type === "temp") return `${v.temp.toFixed(1)} °C`;
  return `${v.glu} mg/dL`;
}

/* ---------- Pantalla ---------- */

function renderVitalSched() {
  const box = document.getElementById("vital-sched");
  if (!box) return;
  const scheds = state.meds.filter(m => isVitalSched(m) && medInView(m));
  const now = Date.now();
  const ended = m => m.endAt ? now >= m.endAt : (m.endDate && startOfDay(new Date()) > parseYmd(m.endDate));
  const active = scheds.filter(m => !ended(m)).sort((a, b) => a.times[0].localeCompare(b.times[0]));
  const who = m => multiProfile() && state.currentProfile === "all" ? `<span class="who" style="--pc:${profileOf(m).color}">${esc(profileOf(m).name)}</span>` : "";
  box.innerHTML = `<div class="card">
    <div class="vsched-head"><h3>⏰ Mediciones programadas</h3><button type="button" class="mini-chip" id="btn-sched-vital">+ Programar</button></div>
    ${active.length ? active.map(m => `<button type="button" class="vsched" data-vsched="${esc(m.id)}">
      <span class="pill-ico" style="--c:${m.color}">${medIcon(m)}</span>
      <span class="dose-main"><span class="dose-name">${esc(m.name)}${m.vitalType === "glu" && m.ctx ? ` <span class="muted small">${esc(GLU_CTX[m.ctx].toLowerCase())}</span>` : ""} ${who(m)}${m.paused ? ' <span class="muted small">· en pausa</span>' : ""}</span>
      <span class="dose-sub">${freqText(m)} · 🕒 ${m.times.join(" · ")}</span>
      <span class="dose-sub">${durationText(m).replace(/Tomas/g, "Mediciones")}</span></span>
      <span class="muted">›</span></button>`).join("")
      : `<p class="muted small">Programa cuándo medir y te avisaremos, como con las medicinas. Aparecerán en «Hoy».</p>`}
  </div>`;
}

function renderVitals() {
  const root = document.getElementById("vitals-body");
  if (!root) return;
  if (typeof renderHealthTab === "function") renderHealthTab();
  if (typeof healthTab !== "undefined" && healthTab === "sleep") { renderSleep(); return; }
  state.vitals ||= [];
  renderVitalSched();
  const all = vitalsInView().sort((a, b) => b.at - a.at);
  const list = all.filter(v => v.type === vitalType);
  const t = VITAL_TYPES[vitalType];
  const last = list[0];
  const who = v => multiProfile() && state.currentProfile === "all" ? `${esc(profileById(v.profileId)?.name || "")} · ` : "";

  document.getElementById("vital-types").innerHTML = Object.entries(VITAL_TYPES).map(([k, x]) =>
    `<button type="button" class="${k === vitalType ? "active" : ""}" data-vtype="${k}">${x.icon} ${x.label}</button>`).join("");

  let html = "";
  if (last) {
    const [lvl, txt] = vitalLevel(last);
    const d = new Date(last.at);
    html += `<div class="card vital-last">
      <div class="muted small">Última medición · ${who(last)}${d.toLocaleDateString("es", { day: "numeric", month: "short" })} ${hhmm(d)}</div>
      <div class="vital-big">${esc(vitalValue(last))}</div>
      <span class="vtag ${lvl}">${txt}</span>${last.type === "glu" ? ` <span class="muted small">${esc(GLU_CTX[last.ctx] || "")}</span>` : ""}
    </div>`;
  } else {
    html += `<div class="empty"><div class="big">${t.icon}</div><p>Aún no hay registros de ${t.label.toLowerCase()}.<br>Toca <b>+ Registrar</b> para agregar uno.</p></div>`;
  }
  if (list.length >= 2) html += `<div class="card"><h3>Últimos 30 días</h3><div id="vital-chart"></div></div>`;
  if (list.length) {
    html += `<div class="card"><h3>Historial</h3>${list.slice(0, 60).map(v => {
      const d = new Date(v.at); const [lvl, txt] = vitalLevel(v);
      const extra = [v.type === "glu" ? GLU_CTX[v.ctx] : "", v.note].filter(Boolean).join(" · ");
      const by = v.byUser && v.byUser !== syncUserId() && v.by ? ` · ${esc(v.by)}` : "";
      return `<button type="button" class="vital-row" data-vid="${esc(v.id)}">
        <span><b>${esc(vitalValue(v))}</b> <span class="vtag ${lvl}">${txt}</span><br>
        <span class="muted small">${who(v)}${d.toLocaleDateString("es", { day: "numeric", month: "short" })} ${hhmm(d)}${extra ? " · " + esc(extra) : ""}${by}</span></span>
        <span class="muted">›</span></button>`;
    }).join("")}</div>`;
  }
  html += `<p class="muted small center">Rangos orientativos para adultos. Consulta a tu médico para interpretar tus mediciones.</p>`;
  root.innerHTML = html;
  if (list.length >= 2) drawVitalChart(list);
}

function drawVitalChart(list) {
  const box = document.getElementById("vital-chart");
  const since = Date.now() - 30 * 864e5;
  const pts = list.filter(v => v.at >= since).sort((a, b) => a.at - b.at);
  if (pts.length < 2) { box.innerHTML = `<p class="muted small">Se necesitan al menos 2 mediciones en los últimos 30 días.</p>`; return; }
  const series = vitalType === "bp"
    ? [{ k: "sys", name: "Alta (sistólica)", c: "var(--bad)" }, { k: "dia", name: "Baja (diastólica)", c: "var(--primary)" }]
    : [{ k: vitalType, name: VITAL_TYPES[vitalType].label, c: "var(--primary)" }];
  const vals = pts.flatMap(p => series.map(s => p[s.k])).filter(x => typeof x === "number");
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const padY = Math.max((hi - lo) * 0.15, vitalType === "temp" ? 0.3 : 5);
  lo -= padY; hi += padY;
  const W = 320, H = 160, L = 34, R = 8, T = 10, B = 22;
  const x = t => L + (W - L - R) * (t - pts[0].at) / Math.max(1, pts[pts.length - 1].at - pts[0].at);
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const fmt = v => vitalType === "temp" ? v.toFixed(1) : Math.round(v);
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="vchart" role="img" aria-label="Gráfica de ${VITAL_TYPES[vitalType].label}">`;
  for (let i = 0; i <= 3; i++) {
    const v = lo + (hi - lo) * i / 3, yy = y(v);
    svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="grid"/><text x="${L - 4}" y="${yy + 3}" text-anchor="end" class="ax">${fmt(v)}</text>`;
  }
  const d0 = new Date(pts[0].at), d1 = new Date(pts[pts.length - 1].at);
  const dl = d => d.toLocaleDateString("es", { day: "numeric", month: "short" });
  svg += `<text x="${L}" y="${H - 6}" class="ax">${dl(d0)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" class="ax">${dl(d1)}</text>`;
  for (const s of series) {
    const p = pts.filter(q => typeof q[s.k] === "number");
    svg += `<polyline fill="none" stroke="${s.c}" stroke-width="2" points="${p.map(q => `${x(q.at).toFixed(1)},${y(q[s.k]).toFixed(1)}`).join(" ")}"/>`;
    svg += p.map(q => `<circle cx="${x(q.at).toFixed(1)}" cy="${y(q[s.k]).toFixed(1)}" r="3" fill="${s.c}"/>`).join("");
  }
  svg += `</svg>`;
  if (series.length > 1) svg += `<div class="vlegend">${series.map(s => `<span><i style="background:${s.c}"></i>${s.name}</span>`).join("")}</div>`;
  box.innerHTML = svg;
}

/* ---------- Formulario ---------- */

function openVitalSheet(id = null, opts = {}) {
  vitalEditing = id;
  const v = id ? state.vitals.find(x => x.id === id) : null;
  const sched = opts.schedKey ? findDose(opts.schedKey) : null;
  vitalSchedKey = v?.schedKey || opts.schedKey || null;
  const defProfile = state.currentProfile !== "all" ? state.currentProfile : state.profiles[0].id;
  vitalForm = {
    type: v?.type || sched?.med.vitalType || vitalType,
    profileId: v?.profileId || sched?.med.profileId || defProfile,
    ctx: v?.ctx || sched?.med.ctx || "ayunas"
  };
  const f = document.getElementById("vital-form");
  f.reset();
  const d = new Date(v?.at || opts.at || Date.now());
  f.at.value = `${ymd(d)}T${hhmm(d)}`;
  if (v) {
    f.sys.value = v.sys ?? ""; f.dia.value = v.dia ?? ""; f.pulse.value = v.pulse ?? "";
    f.temp.value = v.temp ?? ""; f.glu.value = v.glu ?? ""; f.note.value = v.note || "";
  }
  document.getElementById("vital-sheet-title").textContent = v ? "Editar medición" : sched ? `Medición de las ${sched.time}` : "Registrar medición";
  document.getElementById("btn-vital-delete").classList.toggle("hidden", !v);
  renderVitalForm();
  document.getElementById("vital-sheet").classList.remove("hidden");
  setTimeout(() => (vitalForm.type === "bp" ? f.sys : vitalForm.type === "temp" ? f.temp : f.glu).focus(), 150);
}

function renderVitalForm() {
  const pf = document.getElementById("vital-for");
  pf.classList.toggle("hidden", !multiProfile());
  document.getElementById("vital-for-chips").innerHTML = state.profiles.map(p =>
    `<button type="button" class="pchip ${p.id === vitalForm.profileId ? "active" : ""}" data-vfor="${esc(p.id)}">${avatar(p, 22)} ${esc(p.name)}</button>`).join("");
  document.getElementById("vital-form-types").innerHTML = Object.entries(VITAL_TYPES).map(([k, x]) =>
    `<button type="button" class="${k === vitalForm.type ? "active" : ""}" data-vftype="${k}">${x.icon} ${x.label}</button>`).join("");
  document.querySelectorAll("#vital-form [data-vfields]").forEach(el => el.classList.toggle("hidden", el.dataset.vfields !== vitalForm.type));
  document.getElementById("vital-ctx").innerHTML = Object.entries(GLU_CTX).map(([k, txt]) =>
    `<button type="button" class="${k === vitalForm.ctx ? "active" : ""}" data-vctx="${k}">${txt}</button>`).join("");
}

function closeVitalSheet() {
  document.getElementById("vital-sheet").classList.add("hidden");
  vitalEditing = null;
  vitalSchedKey = null;
}

function readVitalForm() {
  const f = document.getElementById("vital-form");
  const num = el => { const n = parseFloat(String(el.value).replace(",", ".")); return Number.isFinite(n) ? n : null; };
  const at = f.at.value ? new Date(f.at.value).getTime() : Date.now();
  const base = { type: vitalForm.type, profileId: vitalForm.profileId, at: Number.isFinite(at) ? at : Date.now(), note: f.note.value.trim() };
  if (vitalForm.type === "bp") {
    const sys = num(f.sys), dia = num(f.dia), pulse = num(f.pulse);
    if (!sys || !dia) throw new Error("Escribe la presión alta y la baja.");
    if (sys < 50 || sys > 260 || dia < 30 || dia > 160 || dia >= sys) throw new Error("Revisa los números de la presión (por ejemplo 120 / 80).");
    if (pulse !== null && (pulse < 25 || pulse > 250)) throw new Error("Revisa el pulso (latidos por minuto).");
    return { ...base, sys: Math.round(sys), dia: Math.round(dia), pulse: pulse === null ? null : Math.round(pulse) };
  }
  if (vitalForm.type === "temp") {
    const temp = num(f.temp);
    if (temp === null) throw new Error("Escribe la temperatura.");
    if (temp < 30 || temp > 45) throw new Error("Revisa la temperatura (en °C, por ejemplo 36.8).");
    return { ...base, temp: Math.round(temp * 10) / 10 };
  }
  const glu = num(f.glu);
  if (glu === null) throw new Error("Escribe la glucosa.");
  if (glu < 10 || glu > 700) throw new Error("Revisa la glucosa (en mg/dL, por ejemplo 95).");
  return { ...base, glu: Math.round(glu), ctx: vitalForm.ctx };
}

function saveVital() {
  let data;
  try { data = readVitalForm(); } catch (e) { toast(e.message); return; }
  state.vitals ||= [];
  const prev = vitalEditing ? state.vitals.find(v => v.id === vitalEditing) : null;
  const schedKey = vitalSchedKey;
  const v = { id: prev?.id || "v-" + uid(), ...data, by: myName(), byUser: syncUserId(), ...(schedKey ? { schedKey } : {}) };
  if (prev) Object.keys(prev).forEach(k => delete prev[k]), Object.assign(prev, v);
  else state.vitals.push(v);
  vitalType = v.type;
  save();
  syncVital(prev || v);
  closeVitalSheet();
  // si era una medición programada, queda registrada (cancela sus avisos)
  if (schedKey && findDose(schedKey) && state.log[schedKey]?.status !== "taken") setDose(schedKey, "taken", v.at);
  renderVitals();
  const [lvl, txt] = vitalLevel(v);
  toast(`✓ ${VITAL_TYPES[v.type].label}: ${vitalValue(v)}${lvl !== "ok" ? ` (${txt})` : ""}`);
}

async function deleteVital() {
  const v = state.vitals.find(x => x.id === vitalEditing);
  if (!v) return;
  if (!(await ask({ title: "¿Eliminar esta medición?", text: `${VITAL_TYPES[v.type].label}: ${vitalValue(v)}`, ok: "Eliminar", danger: true }))) return;
  state.vitals = state.vitals.filter(x => x.id !== v.id);
  save();
  syncVitalDeleted(v);
  closeVitalSheet();
  if (v.schedKey && state.log[v.schedKey] && !state.vitals.some(x => x.schedKey === v.schedKey)) setDose(v.schedKey, null);
  renderVitals();
}

function vitalsInit() {
  document.getElementById("vital-types").onclick = e => {
    const b = e.target.closest("[data-vtype]");
    if (b) { vitalType = b.dataset.vtype; renderVitals(); }
  };
  document.getElementById("btn-add-vital").onclick = () => (typeof healthTab !== "undefined" && healthTab === "sleep" ? openSleepSheet() : openVitalSheet());
  document.getElementById("vital-sched").onclick = e => {
    if (e.target.closest("#btn-sched-vital")) return openVitalSchedForm(null, vitalType);
    const b = e.target.closest("[data-vsched]");
    if (b) openMedForm(b.dataset.vsched);
  };
  // elegir qué medir en el formulario de programación
  document.getElementById("vs-types").onclick = e => {
    const b = e.target.closest("[data-vstype]");
    if (b) { formVType = b.dataset.vstype; renderVitalPick(); renderSummary(); }
  };
  document.getElementById("vs-ctx").onclick = e => {
    const b = e.target.closest("[data-vsctx]");
    if (b) { formVCtx = b.dataset.vsctx; renderVitalPick(); }
  };
  document.getElementById("vitals-body").onclick = e => {
    const b = e.target.closest("[data-vid]");
    if (b) openVitalSheet(b.dataset.vid);
  };
  const sheet = document.getElementById("vital-sheet");
  sheet.onclick = e => {
    if (e.target === sheet) return closeVitalSheet();
    const t = e.target.closest("[data-vftype],[data-vfor],[data-vctx]");
    if (!t) return;
    if (t.dataset.vftype) vitalForm.type = t.dataset.vftype;
    if (t.dataset.vfor) vitalForm.profileId = t.dataset.vfor;
    if (t.dataset.vctx) vitalForm.ctx = t.dataset.vctx;
    renderVitalForm();
  };
  document.getElementById("vital-form").onsubmit = e => { e.preventDefault(); saveVital(); };
  document.getElementById("btn-vital-cancel").onclick = closeVitalSheet;
  document.getElementById("btn-vital-delete").onclick = deleteVital;
}
vitalsInit();
