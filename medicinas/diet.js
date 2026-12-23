/* MediHora — Dieta: comidas y colaciones programadas, con lo que toca comer y estadísticas.
   Cada comida programada es una "medicina" de tipo comida (kind: "meal"), así usa los mismos
   recordatorios, avisos a la familia y conteos. Se registra: comió todo, la mitad o no comió. */
"use strict";

let dietDays = 7;

/* ---------- Formulario (paso 1 del asistente) ---------- */

function renderMealPick() {
  document.getElementById("meal-types").innerHTML = Object.entries(MEAL_TYPES).map(([k, x]) =>
    `<button type="button" class="${k === formMeal.type ? "active" : ""}" data-mtype="${k}">${x.icon} ${x.label}</button>`).join("");
  document.getElementById("meal-name-field").classList.toggle("hidden", formMeal.type !== "otra");
  document.querySelectorAll("#meal-mode [data-mmode]").forEach(b => b.classList.toggle("active", b.dataset.mmode === formMeal.mode));
  document.getElementById("meal-daily").classList.toggle("hidden", formMeal.mode !== "daily");
  document.getElementById("meal-week").classList.toggle("hidden", formMeal.mode !== "week");
}

function openMealForm(id = null, type = null) {
  openMedForm(id, "meal", type);
}

/* ---------- Pantalla Dieta ---------- */

const mealScheds = () => state.meds.filter(m => isMealSched(m) && medInView(m));
const mealEnded = m => m.endAt ? Date.now() >= m.endAt : (m.endDate && startOfDay(new Date()) > parseYmd(m.endDate));
const pctTxt = (a, b) => b ? Math.round((a / b) * 100) + "%" : "–";

function renderDiet() {
  const root = document.getElementById("diet-body");
  if (!root) return;
  const scheds = mealScheds();
  const who = m => multiProfile() && state.currentProfile === "all" ? `<span class="who" style="--pc:${profileOf(m).color}">${esc(profileOf(m).name)}</span>` : "";
  if (!scheds.length) {
    root.innerHTML = `<div class="empty"><div class="big">🍽️</div><p>Programa comidas y colaciones con lo que toca comer.<br>Te avisaremos a su hora, como con las medicinas.</p>
      <div class="btn-row" style="justify-content:center"><button class="btn" data-diet-add>+ Programar comida</button></div></div>`;
    return;
  }
  // Estadísticas del periodo
  const today = startOfDay(new Date());
  const from = addDays(today, -(dietDays - 1));
  const tot = { total: 0, taken: 0, partial: 0, skipped: 0, missed: 0 };
  const byType = {};
  for (const m of scheds) {
    const c = countDoses(m, from, today);
    // solo lo que ya tocaba (no las de más tarde hoy)
    const pending = medDosesOn(m, today, true).filter(d => !d.entry && d.due > new Date()).length;
    c.total -= pending;
    for (const k of Object.keys(tot)) tot[k] += c[k] || 0;
    const t = byType[m.mealType] ||= { total: 0, taken: 0 };
    t.total += c.total; t.taken += c.taken;
  }
  const full = tot.taken - tot.partial;
  let html = `<div class="seg" id="diet-range" style="margin:10px 0">
      ${[7, 14, 30].map(n => `<button type="button" data-ddays="${n}" class="${n === dietDays ? "active" : ""}">${n} días</button>`).join("")}
    </div>
    <div class="card">
      <h3>Cumplimiento (${dietDays} días)</h3>
      <p class="rep-summary">Comidas <b>${tot.taken} de ${tot.total}</b>${tot.partial ? ` · ${tot.partial} a medias` : ""}${tot.skipped + tot.missed ? ` · <span class="late-txt">${tot.skipped + tot.missed} sin comer</span>` : ""}</p>
      <div class="diet-stats">
        <div><b>${pctTxt(tot.taken, tot.total)}</b><span class="muted small">Cumplimiento</span></div>
        <div><b>${full}</b><span class="muted small">Completas</span></div>
        <div><b>${tot.partial}</b><span class="muted small">A medias</span></div>
      </div>
      ${Object.keys(byType).length > 1 ? `<h3 style="margin-top:14px">Por tipo de comida</h3>` + Object.entries(MEAL_TYPES).filter(([k]) => byType[k]).map(([k, x]) => {
        const t = byType[k]; const p = t.total ? Math.round((t.taken / t.total) * 100) : 0;
        return `<div class="bar-row"><span>${x.icon} ${x.label}</span><span class="bar"><i style="width:${p}%"></i></span><b>${t.total ? p + "%" : "–"}</b></div>`;
      }).join("") : ""}
      <button type="button" class="link small-link" data-diet-chart>📊 Ver horarios en Progreso</button>
    </div>`;
  // Comidas programadas
  const active = scheds.filter(m => !mealEnded(m)).sort((a, b) => a.times[0].localeCompare(b.times[0]));
  const ended = scheds.filter(mealEnded);
  const row = m => {
    const menu = m.menu?.mode === "week" ? `Menú de hoy: ${mealMenu(m, ymd(new Date())) || "—"}` : (m.menu?.text || "Sin menú");
    return `<button type="button" class="vsched" data-meal="${esc(m.id)}">
      <span class="pill-ico" style="--c:${m.color}">${medIcon(m)}</span>
      <span class="dose-main"><span class="dose-name">${esc(m.name)} ${who(m)}${m.paused ? ' <span class="muted small">· en pausa</span>' : ""}</span>
      <span class="dose-sub">🕒 ${m.times.join(" · ")} · ${freqText(m)}</span>
      <span class="dose-sub">${esc(menu)}${m.notes ? " · " + esc(m.notes) : ""}</span>
      <span class="dose-sub">${durationText(m).replace(/Tomas/g, "Comidas")}</span></span>
      <span class="muted">›</span></button>`;
  };
  html += `<div class="card"><div class="vsched-head"><h3>🍽️ Comidas programadas</h3><button type="button" class="mini-chip" data-diet-add>+ Programar</button></div>
    ${active.length ? active.map(row).join("") : `<p class="muted small">No hay comidas activas.</p>`}
    ${ended.length ? `<h3 class="section-title">Terminadas <span class="muted">${ended.length}</span></h3>${ended.map(row).join("")}` : ""}</div>`;
  // Historial reciente por día
  const days = [];
  for (let i = 0; i < Math.min(dietDays, 7); i++) {
    const d = addDays(today, -i);
    const doses = scheds.flatMap(m => medDosesOn(m, d, true)).filter(x => x.entry || x.due <= new Date()).sort((a, b) => a.time.localeCompare(b.time));
    if (doses.length) days.push({ d, doses });
  }
  if (days.length) {
    html += `<div class="card"><h3>Historial</h3>${days.map(({ d, doses }) => `<div class="diet-day">
      <b>${d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "short" })}</b>
      ${doses.map(x => {
        const st = x.entry?.status;
        const ico = st === "taken" ? "✅" : st === "partial" ? "½" : st === "skipped" ? "✕" : "⏳";
        const menu = mealMenu(x.med, x.date);
        return `<div>${ico} ${x.time} · ${esc(x.med.name)}${menu ? ` — <span class="muted">${esc(menu)}</span>` : ""}${x.entry ? ` <span class="muted small">(${esc(entryText(x.entry, x.key))})</span>` : st ? "" : ' <span class="late-txt small">sin registrar</span>'}</div>`;
      }).join("")}</div>`).join("")}</div>`;
  }
  root.innerHTML = html;
}

function dietInit() {
  document.getElementById("btn-add-meal").onclick = () => openMealForm();
  document.getElementById("diet-body").onclick = e => {
    if (e.target.closest("[data-diet-add]")) return openMealForm();
    const r = e.target.closest("[data-ddays]");
    if (r) { dietDays = Number(r.dataset.ddays); renderDiet(); return; }
    if (e.target.closest("[data-diet-chart]")) {
      const first = mealScheds()[0];
      if (first) { rep.medId = first.id; rep.time = "all"; rep.days = Math.min(30, dietDays); }
      showView("reports");
      return;
    }
    const b = e.target.closest("[data-meal]");
    if (b) openMedForm(b.dataset.meal);
  };
  document.getElementById("meal-types").onclick = e => {
    const b = e.target.closest("[data-mtype]");
    if (b) { formMeal.type = b.dataset.mtype; renderMealPick(); }
  };
  document.getElementById("meal-mode").onclick = e => {
    const b = e.target.closest("[data-mmode]");
    if (b) { formMeal.mode = b.dataset.mmode; renderMealPick(); }
  };
}
dietInit();
