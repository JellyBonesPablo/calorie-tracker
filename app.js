'use strict';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, dp = 0) => Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: dp, minimumFractionDigits: 0 }) : '—';
const round = (n, dp = 1) => Math.round(n * 10 ** dp) / 10 ** dp;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/** Parse a number; accepts "1,200", "12,5", "1/2" and simple sums like "250+120". Returns NaN if empty/invalid. */
function num(v) {
  let s = String(v ?? '').trim();
  if (!s) return NaN;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(/,/g, '.');
  if (/^-?\d*\.?\d+$/.test(s)) return parseFloat(s);
  if (!/^[\d.\s+\-*/()]+$/.test(s)) return NaN;
  try {
    const r = Function(`"use strict";return (${s});`)();
    return Number.isFinite(r) ? r : NaN;
  } catch { return NaN; }
}
const optNum = v => { const n = num(v); return Number.isFinite(n) ? n : null; };

/* ---------- state ---------- */
const STORE_KEY = 'calorieTracker.v1';
const DEFAULTS = {
  settings: { target: 2000, resetHour: 0, weekStart: 1, macroTargets: { p: null, c: null, f: null } },
  entries: [],
  meals: [],
  foods: [],
  hiddenFoods: [],
  tdee: { units: 'metric', sex: 'male', age: '', heightCm: '', weightKg: '', heightFt: '', heightIn: '', weightSt: '', weightLb: '', activity: '1.55', bodyFat: '' },
};

function normalise(raw) {
  const d = structuredClone(DEFAULTS);
  if (!raw || typeof raw !== 'object') return d;
  const s = raw.settings || {};
  return {
    settings: {
      target: Number(s.target) > 0 ? Number(s.target) : d.settings.target,
      resetHour: Number.isInteger(s.resetHour) && s.resetHour >= 0 && s.resetHour < 24 ? s.resetHour : 0,
      weekStart: [0, 1, 6].includes(s.weekStart) ? s.weekStart : 1,
      macroTargets: { ...d.settings.macroTargets, ...(s.macroTargets || {}) },
    },
    entries: (Array.isArray(raw.entries) ? raw.entries : [])
      .filter(e => e && Number.isFinite(e.ts) && Number.isFinite(e.kcal))
      .map(e => ({ id: e.id || uid(), ts: e.ts, name: String(e.name || ''), kcal: e.kcal, p: e.p ?? null, c: e.c ?? null, f: e.f ?? null })),
    meals: (Array.isArray(raw.meals) ? raw.meals : [])
      .filter(m => m && Array.isArray(m.items))
      .map(m => ({
        id: m.id || uid(),
        name: String(m.name || 'Meal'),
        items: m.items.filter(i => i && Number.isFinite(i.kcal))
          .map(i => ({ name: String(i.name || ''), kcal: i.kcal, p: i.p ?? null, c: i.c ?? null, f: i.f ?? null })),
        uses: Number(m.uses) || 0,
        lastUsed: Number(m.lastUsed) || 0,
      })),
    foods: (Array.isArray(raw.foods) ? raw.foods : [])
      .filter(f => f && f.name && Number.isFinite(f.kcal))
      .map(f => ({
        id: f.id || uid(), name: String(f.name), kcal: f.kcal, p: f.p ?? null, c: f.c ?? null, f: f.f ?? null,
        aliases: (Array.isArray(f.aliases) ? f.aliases : []).filter(k => typeof k === 'string'),
        hidden: !!f.hidden,
      })),
    hiddenFoods: (Array.isArray(raw.hiddenFoods) ? raw.hiddenFoods : []).filter(k => typeof k === 'string'),
    tdee: { ...d.tdee, ...(raw.tdee || {}) },
  };
}

function load() {
  try { return normalise(JSON.parse(localStorage.getItem(STORE_KEY))); }
  catch { return normalise(null); }
}
let state = load();
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }

/* ---------- day logic ---------- */
/** The "logical day" an instant belongs to, shifted by the reset hour (e.g. 01:30 with a 02:00 reset → previous day). */
function dayKey(ts) {
  const d = new Date(ts);
  d.setHours(d.getHours() - state.settings.resetHour);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function keyToDate(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }
function dayLabel(k) {
  const today = dayKey(Date.now());
  const y = new Date(keyToDate(today)); y.setDate(y.getDate() - 1);
  const yk = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
  const base = keyToDate(k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return k === today ? `Today · ${base}` : k === yk ? `Yesterday · ${base}` : base;
}
function nextReset() {
  const now = new Date();
  const r = new Date(now);
  r.setHours(state.settings.resetHour, 0, 0, 0);
  if (r <= now) r.setDate(r.getDate() + 1);
  return r;
}
const hourLabel = h => `${pad(h)}:00${h === 0 ? ' (midnight)' : ''}`;

function totals(list) {
  const t = { kcal: 0, p: 0, c: 0, f: 0, hasMacros: false, present: { p: false, c: false, f: false } };
  for (const e of list) {
    t.kcal += e.kcal;
    for (const m of ['p', 'c', 'f']) if (e[m] != null) { t[m] += e[m]; t.hasMacros = true; t.present[m] = true; }
  }
  return t;
}
/** Macro summary for a totals object, leaving out macros that were never entered. */
const totalsMacroStr = t => macroStr({ p: t.present.p ? t.p : null, c: t.present.c ? t.c : null, f: t.present.f ? t.f : null });
const entriesForDay = k => state.entries.filter(e => dayKey(e.ts) === k).sort((a, b) => b.ts - a.ts);

/* ---------- entries ---------- */
const foodKey = e => `${e.name.trim().toLowerCase()}|${e.kcal}`;
/** Push an entry without saving/rendering. */
function pushEntry({ name = '', kcal, p = null, c = null, f = null }, ts = Date.now()) {
  const e = { id: uid(), ts, name: (name || '').trim(), kcal: round(kcal), p: p == null ? null : round(p), c: c == null ? null : round(c), f: f == null ? null : round(f) };
  state.entries.push(e);
  if (e.name) { // logging a food again un-hides it
    const k = foodKey(e);
    state.hiddenFoods = state.hiddenFoods.filter(x => x !== k);
    for (const f of state.foods) if (f.hidden && savedKeys(f).includes(k)) f.hidden = false;
  }
  return e;
}
function addEntry(data, ts = Date.now()) {
  const e = pushEntry(data, ts);
  save();
  renderAll();
  return e;
}
function removeEntries(ids) {
  state.entries = state.entries.filter(e => !ids.includes(e.id));
  save();
  renderAll();
}
function deleteEntry(id) {
  const i = state.entries.findIndex(e => e.id === id);
  if (i < 0) return;
  const [e] = state.entries.splice(i, 1);
  save();
  renderAll();
  toast(`Deleted ${e.name || fmt(e.kcal) + ' kcal'}`, 'Undo', () => { state.entries.push(e); save(); renderAll(); });
}

function macroStr(e) {
  const parts = [];
  if (e.p != null) parts.push(`P ${fmt(e.p, 1)}`);
  if (e.c != null) parts.push(`C ${fmt(e.c, 1)}`);
  if (e.f != null) parts.push(`F ${fmt(e.f, 1)}`);
  return parts.join(' · ');
}
function entryLi(e) {
  const t = new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (selection) {
    const on = selection.has(e.id);
    return `<li><button class="entry${on ? ' picked' : ''}" data-pick="${e.id}" aria-pressed="${on}">
      <span class="time"><span class="check">${on ? '✓' : ''}</span></span>
      <span class="nm">${esc(e.name || 'Quick add')}</span>
      <span class="kc">${fmt(e.kcal)}</span>
      <span class="mac">${macroStr(e)}</span>
    </button></li>`;
  }
  return `<li><button class="entry" data-edit="${e.id}">
      <span class="time">${t}</span>
      <span class="nm">${esc(e.name || 'Quick add')}</span>
      <span class="kc">${fmt(e.kcal)}</span>
      <span class="mac">${macroStr(e)}</span>
    </button><button class="del" data-del="${e.id}" aria-label="Delete">×</button></li>`;
}

/* ---------- Frequent foods & meals ---------- */
/*
 * The food library is built from two sources:
 *  - saved foods (state.foods): created or edited in the Foods tab. `aliases` holds the keys of
 *    the versions they replaced, so usage counts carry over after an edit.
 *  - foods found in the log: every distinct name + kcal pair not claimed by a saved food.
 * Keys: "saved:<id>" for saved foods, "<name>|<kcal>" for log foods.
 */
const savedKeys = f => [foodKey(f), ...f.aliases];
function foodLibrary() {
  const usage = new Map();
  for (const e of state.entries) {
    if (!e.name) continue;
    const k = foodKey(e);
    const u = usage.get(k);
    if (!u) usage.set(k, { count: 1, last: e.ts, e });
    else { u.count++; if (e.ts > u.last) { u.last = e.ts; u.e = e; } }
  }
  const claimed = new Set();
  const out = [];
  for (const f of state.foods) {
    let count = 0, last = 0;
    for (const k of savedKeys(f)) {
      claimed.add(k);
      const u = usage.get(k);
      if (u) { count += u.count; last = Math.max(last, u.last); }
    }
    out.push({ key: 'saved:' + f.id, id: f.id, saved: true, name: f.name, kcal: f.kcal, p: f.p, c: f.c, f: f.f, count, last, hidden: f.hidden });
  }
  const hidden = new Set(state.hiddenFoods);
  for (const [k, u] of usage) {
    if (claimed.has(k)) continue;
    out.push({ key: k, saved: false, name: u.e.name, kcal: u.e.kcal, p: u.e.p, c: u.e.c, f: u.e.f, count: u.count, last: u.last, hidden: hidden.has(k) });
  }
  return out;
}
const byUse = (a, b) => b.count - a.count || b.last - a.last || a.name.localeCompare(b.name);
/** Visible foods, most-used first (ties: most recent). */
const frequentFoods = () => foodLibrary().filter(f => !f.hidden).sort(byUse);
const findFood = key => foodLibrary().find(x => x.key === key);
const mealsByUse = () => [...state.meals].sort((a, b) => b.uses - a.uses || b.lastUsed - a.lastUsed || a.name.localeCompare(b.name));
const mealTotal = m => m.items.reduce((s, i) => s + i.kcal, 0);

let savedTab = 'foods', savedQuery = '', foodsLimit = 10;
function renderSaved() {
  const q = savedQuery.trim().toLowerCase();
  const list = $('#savedList');
  const empty = $('#savedEmpty');
  const more = $('#showMoreFoods');
  $('#newMealBtn').hidden = savedTab !== 'meals';
  $('#savedSearch').placeholder = savedTab === 'foods' ? "Search foods you've logged" : 'Search meals';

  if (savedTab === 'foods') {
    let foods = frequentFoods();
    const any = foods.length > 0;
    if (q) foods = foods.filter(f => f.name.toLowerCase().includes(q));
    const shown = q ? foods : foods.slice(0, foodsLimit);
    more.hidden = !!q || foods.length <= foodsLimit;
    list.innerHTML = shown.map(f => {
      const mac = macroStr(f);
      return `<li><button class="saved-main" data-addfood="${esc(f.key)}">
          <span class="nm">${esc(f.name)}</span>
          <span class="sub">${fmt(f.kcal)} kcal${mac ? ' · ' + mac : ''} · used ${f.count}×</span>
        </button>
        <button class="add-btn" data-addfood="${esc(f.key)}" aria-label="Add ${esc(f.name)}">+</button>
        <button class="del" data-hidefood="${esc(f.key)}" aria-label="Remove from list">×</button></li>`;
    }).join('');
    empty.hidden = shown.length > 0;
    empty.textContent = any ? 'No matching foods.' : 'Foods you log with a name will appear here, most used first.';
  } else {
    let meals = mealsByUse();
    if (q) meals = meals.filter(m => m.name.toLowerCase().includes(q) || m.items.some(i => i.name.toLowerCase().includes(q)));
    more.hidden = true;
    list.innerHTML = meals.map(m => `<li><button class="saved-main" data-addmeal="${m.id}">
          <span class="nm">${esc(m.name)}</span>
          <span class="sub">${fmt(mealTotal(m))} kcal · ${esc(m.items.map(i => i.name || 'Item').join(', '))}</span>
        </button>
        <button class="add-btn" data-addmeal="${m.id}" aria-label="Add ${esc(m.name)}">+</button>
        <button class="del edit" data-editmeal="${m.id}" aria-label="Edit ${esc(m.name)}">✎</button></li>`).join('');
    empty.hidden = meals.length > 0;
    empty.textContent = state.meals.length
      ? 'No matching meals.'
      : 'No meals yet. Tap “Select” on your log to save foods as a meal, or create one here.';
  }
}
for (const r of $$('input[name=savedTab]')) r.addEventListener('change', () => {
  savedTab = r.value; foodsLimit = 10; renderSaved();
});
$('#savedSearch').addEventListener('input', ev => { savedQuery = ev.target.value; renderSaved(); });
$('#showMoreFoods').addEventListener('click', () => { foodsLimit += 20; renderSaved(); });
$('#newMealBtn').addEventListener('click', () => openMealDialog({ name: '', items: [] }));

function addFood(key) {
  const f = findFood(key);
  if (!f) return;
  const e = addEntry(f);
  toast(`Added ${e.name}`, 'Undo', () => removeEntries([e.id]));
}
function setFoodHidden(key, hidden) {
  if (key.startsWith('saved:')) {
    const f = state.foods.find(x => 'saved:' + x.id === key);
    if (f) f.hidden = hidden;
  } else {
    state.hiddenFoods = state.hiddenFoods.filter(k => k !== key);
    if (hidden) state.hiddenFoods.push(key);
  }
  save();
  renderAll();
}
function hideFood(key) {
  const f = findFood(key);
  setFoodHidden(key, true);
  toast(`Hid ${f ? f.name : 'food'}`, 'Undo', () => setFoodHidden(key, false));
}
function addMeal(id) {
  const m = state.meals.find(x => x.id === id);
  if (!m || !m.items.length) return;
  const now = Date.now();
  // Slightly decreasing timestamps so the newest-first log lists items in meal order
  const ids = m.items.map((it, i) => pushEntry(it, now - i).id);
  m.uses++;
  m.lastUsed = now;
  save();
  renderAll();
  toast(`Added ${m.name} · ${fmt(mealTotal(m))} kcal`, 'Undo', () => { m.uses--; removeEntries(ids); });
}

/* ---------- Meal editor ---------- */
const mealDlg = $('#mealDialog');
const mf = $('#mealForm').elements;
let mealDraft = null;
function openMealDialog(meal) {
  mealDraft = { id: meal.id || null, items: meal.items.map(i => ({ name: i.name || '', kcal: i.kcal, p: i.p ?? null, c: i.c ?? null, f: i.f ?? null })) };
  mf.mname.value = meal.name || '';
  for (const k of ['iname', 'ikcal', 'ip', 'ic', 'ifat']) mf[k].value = '';
  $('#mealTitle').textContent = meal.id ? 'Edit meal' : 'New meal';
  $('#mealDelete').hidden = !meal.id;
  $('#mealAddBox').open = mealDraft.items.length === 0;
  $('#foodNames').innerHTML = [...new Set(frequentFoods().map(f => f.name))].map(n => `<option value="${esc(n)}">`).join('');
  renderMealItems();
  mealDlg.showModal();
  if (!meal.name) mf.mname.focus();
}
function renderMealItems() {
  $('#mealItems').innerHTML = mealDraft.items.map((it, i) => `<li>
      <button type="button" class="entry static" data-edititem="${i}" title="Edit item"><span class="nm">${esc(it.name || 'Item')}</span><span class="kc">${fmt(it.kcal)}</span><span class="mac">${macroStr(it)}</span></button>
      <button type="button" class="del" data-rmitem="${i}" aria-label="Remove item">×</button></li>`).join('');
  const t = totals(mealDraft.items);
  $('#mealTotal').textContent = mealDraft.items.length
    ? `${mealDraft.items.length} item${mealDraft.items.length > 1 ? 's' : ''} · ${fmt(t.kcal)} kcal${t.hasMacros ? ' · ' + totalsMacroStr(t) : ''}`
    : 'No items yet.';
}
// Picking a known food name fills in its calories/macros
mf.iname.addEventListener('input', () => {
  const v = mf.iname.value.trim().toLowerCase();
  const f = v && frequentFoods().find(x => x.name.toLowerCase() === v);
  if (!f) return;
  mf.ikcal.value = f.kcal;
  mf.ip.value = f.p ?? ''; mf.ic.value = f.c ?? ''; mf.ifat.value = f.f ?? '';
});
$('#mealAddItem').addEventListener('click', () => {
  const kcal = num(mf.ikcal.value);
  if (!Number.isFinite(kcal) || kcal < 0) { mf.ikcal.focus(); return; }
  mealDraft.items.push({ name: mf.iname.value.trim(), kcal: round(kcal), p: optNum(mf.ip.value), c: optNum(mf.ic.value), f: optNum(mf.ifat.value) });
  for (const k of ['iname', 'ikcal', 'ip', 'ic', 'ifat']) mf[k].value = '';
  renderMealItems();
  mf.iname.focus();
});
$('#mealForm').addEventListener('keydown', ev => {
  // Enter inside the "add item" fields adds the item instead of saving the meal
  if (ev.key === 'Enter' && ev.target.closest('#mealAddBox') && ev.target.tagName === 'INPUT') {
    ev.preventDefault();
    $('#mealAddItem').click();
  }
});
$('#mealForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const name = mf.mname.value.trim();
  if (!name) { mf.mname.focus(); toast('Give the meal a name'); return; }
  if (!mealDraft.items.length) { toast('Add at least one item'); return; }
  if (mealDraft.id) {
    const m = state.meals.find(x => x.id === mealDraft.id);
    if (m) Object.assign(m, { name, items: mealDraft.items });
  } else {
    state.meals.push({ id: uid(), name, items: mealDraft.items, uses: 0, lastUsed: 0 });
  }
  save();
  mealDlg.close();
  if (selection) endSelect();
  savedTab = 'meals';
  $('input[name=savedTab][value=meals]').checked = true;
  renderAll();
  toast(`Saved meal “${name}”`);
});
$('#mealCancel').addEventListener('click', () => mealDlg.close());
$('#mealDelete').addEventListener('click', () => {
  const i = state.meals.findIndex(x => x.id === mealDraft.id);
  if (i < 0) return;
  const [m] = state.meals.splice(i, 1);
  save();
  mealDlg.close();
  renderAll();
  toast(`Deleted meal “${m.name}”`, 'Undo', () => { state.meals.splice(i, 0, m); save(); renderAll(); });
});
mealDlg.addEventListener('click', ev => { if (ev.target === mealDlg) mealDlg.close(); });

function editMealItem(i) {
  const [it] = mealDraft.items.splice(i, 1);
  mf.iname.value = it.name;
  mf.ikcal.value = it.kcal;
  mf.ip.value = it.p ?? ''; mf.ic.value = it.c ?? ''; mf.ifat.value = it.f ?? '';
  $('#mealAddBox').open = true;
  renderMealItems();
  mf.ikcal.focus();
  toast('Editing item: change it and tap “Add item”');
}

/* ---------- Foods tab (manage foods & meals) ---------- */
let libTab = 'foods', libQuery = '', libSort = 'used';
function foodSub(f) {
  const mac = macroStr(f);
  return `${fmt(f.kcal)} kcal${mac ? ' · ' + mac : ''} · ${f.count ? `used ${f.count}×` : 'not used yet'}`;
}
function renderLibrary() {
  const q = libQuery.trim().toLowerCase();
  const list = $('#libList');
  const empty = $('#libEmpty');
  $('#libNew').textContent = libTab === 'foods' ? '+ New food' : '+ New meal';
  $('#libSort').hidden = libTab !== 'foods';
  $('#libSearch').placeholder = libTab === 'foods' ? 'Search foods' : 'Search meals';

  if (libTab === 'foods') {
    const all = foodLibrary();
    const sorters = {
      used: byUse,
      recent: (a, b) => b.last - a.last || a.name.localeCompare(b.name),
      az: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.kcal - b.kcal,
    };
    const match = f => !q || f.name.toLowerCase().includes(q);
    const visible = all.filter(f => !f.hidden && match(f)).sort(sorters[libSort]);
    const hidden = all.filter(f => f.hidden && match(f)).sort(sorters.az);
    list.innerHTML = visible.map(f => `<li>
        <button class="saved-main" data-editfood="${esc(f.key)}" title="Edit ${esc(f.name)}">
          <span class="nm">${esc(f.name)}</span><span class="sub">${foodSub(f)}</span>
        </button>
        <button class="add-btn" data-addfood="${esc(f.key)}" aria-label="Log ${esc(f.name)}">+</button></li>`).join('');
    empty.hidden = visible.length > 0;
    empty.textContent = all.length ? 'No matching foods.' : 'No foods yet. Foods you log with a name show up here automatically, or tap “+ New food”.';
    $('#libHiddenCard').hidden = hidden.length === 0;
    $('#libHiddenCount').textContent = hidden.length;
    $('#libHidden').innerHTML = hidden.map(f => `<li>
        <div class="saved-main static"><span class="nm">${esc(f.name)}</span><span class="sub">${foodSub(f)}</span></div>
        <button class="btn sm" data-unhide="${esc(f.key)}">Restore</button></li>`).join('');
  } else {
    $('#libHiddenCard').hidden = true;
    const meals = mealsByUse().filter(m => !q || m.name.toLowerCase().includes(q) || m.items.some(i => i.name.toLowerCase().includes(q)));
    list.innerHTML = meals.map(m => `<li>
        <button class="saved-main" data-editmeal="${m.id}" title="Edit ${esc(m.name)}">
          <span class="nm">${esc(m.name)}</span>
          <span class="sub">${fmt(mealTotal(m))} kcal · ${m.items.length} item${m.items.length === 1 ? '' : 's'}${m.uses ? ` · used ${m.uses}×` : ''}</span>
          <span class="sub">${esc(m.items.map(i => i.name || 'Item').join(', '))}</span>
        </button>
        <button class="del edit" data-dupmeal="${m.id}" aria-label="Duplicate ${esc(m.name)}" title="Duplicate">⧉</button>
        <button class="add-btn" data-addmeal="${m.id}" aria-label="Log ${esc(m.name)}">+</button></li>`).join('');
    empty.hidden = meals.length > 0;
    empty.textContent = state.meals.length ? 'No matching meals.' : 'No meals yet. Tap “+ New meal”, or use “Select” on your log to turn foods you ate into a meal.';
  }
}
for (const r of $$('input[name=libTab]')) r.addEventListener('change', () => { libTab = r.value; renderLibrary(); });
$('#libSearch').addEventListener('input', ev => { libQuery = ev.target.value; renderLibrary(); });
$('#libSort').addEventListener('change', ev => { libSort = ev.target.value; renderLibrary(); });
$('#libNew').addEventListener('click', () => {
  if (libTab === 'foods') openFoodDialog(null);
  else openMealDialog({ name: '', items: [] });
});
function duplicateMeal(id) {
  const m = state.meals.find(x => x.id === id);
  if (!m) return;
  openMealDialog({ name: `${m.name} (copy)`, items: m.items });
}

/* Food editor */
const foodDlg = $('#foodDialog');
const ff = $('#foodForm').elements;
let foodCtx = null; // { key } for an existing food, null for a new one
function openFoodDialog(key) {
  const f = key ? findFood(key) : null;
  foodCtx = f ? { key } : null;
  ff.fname.value = f ? f.name : '';
  ff.fkcal.value = f ? f.kcal : '';
  ff.fp.value = f?.p ?? ''; ff.fc.value = f?.c ?? ''; ff.ffat.value = f?.f ?? '';
  $('#foodTitle').textContent = f ? 'Edit food' : 'New food';
  $('#foodUsage').textContent = f ? (f.count ? `Logged ${f.count}×, last on ${dayLabel(dayKey(f.last)).replace(/^(Today|Yesterday) · /, '')}.` : 'Not logged yet.') : '';
  $('#foodPastNote').hidden = !f || !f.count;
  $('#foodDelete').hidden = !f;
  foodDlg.showModal();
  (f ? ff.fkcal : ff.fname).focus();
}
$('#foodForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const name = ff.fname.value.trim();
  const kcal = num(ff.fkcal.value);
  if (!name) { ff.fname.focus(); toast('Give the food a name'); return; }
  if (!Number.isFinite(kcal) || kcal < 0) { ff.fkcal.focus(); return; }
  const data = { name, kcal: round(kcal), p: optNum(ff.fp.value), c: optNum(ff.fc.value), f: optNum(ff.ffat.value) };
  for (const m of ['p', 'c', 'f']) if (data[m] != null) data[m] = round(data[m]);
  if (!foodCtx) {
    state.foods.push({ id: uid(), ...data, aliases: [], hidden: false });
  } else if (foodCtx.key.startsWith('saved:')) {
    const f = state.foods.find(x => 'saved:' + x.id === foodCtx.key);
    if (f) {
      const oldKey = foodKey(f);
      Object.assign(f, data);
      if (oldKey !== foodKey(f) && !f.aliases.includes(oldKey)) f.aliases.push(oldKey);
    }
  } else {
    // A food that only existed in the log: turn it into a saved food that keeps its usage history
    state.foods.push({ id: uid(), ...data, aliases: foodKey(data) === foodCtx.key ? [] : [foodCtx.key], hidden: false });
  }
  save();
  foodDlg.close();
  renderAll();
  toast(`Saved ${name}`);
});
$('#foodCancel').addEventListener('click', () => foodDlg.close());
$('#foodDelete').addEventListener('click', () => {
  const key = foodCtx.key;
  const before = { foods: structuredClone(state.foods), hiddenFoods: [...state.hiddenFoods] };
  const f = findFood(key);
  if (key.startsWith('saved:')) {
    const i = state.foods.findIndex(x => 'saved:' + x.id === key);
    const [sf] = state.foods.splice(i, 1);
    // keep its logged versions out of the list too (they can be restored from "Hidden")
    for (const k of savedKeys(sf)) if (!state.hiddenFoods.includes(k)) state.hiddenFoods.push(k);
  } else if (!state.hiddenFoods.includes(key)) state.hiddenFoods.push(key);
  save();
  foodDlg.close();
  renderAll();
  toast(`Removed ${f ? f.name : 'food'}`, 'Undo', () => {
    state.foods = before.foods; state.hiddenFoods = before.hiddenFoods; save(); renderAll();
  });
});
foodDlg.addEventListener('click', ev => { if (ev.target === foodDlg) foodDlg.close(); });

/* ---------- Selecting log entries to make a meal ---------- */
let selection = null;
function startSelect() {
  selection = new Set();
  updateSelBar();
  renderAll();
}
function endSelect() {
  selection = null;
  updateSelBar();
  renderAll();
}
function updateSelBar() {
  $('#selBar').hidden = !selection;
  for (const b of $$('[data-select]')) b.hidden = !!selection;
  if (!selection) return;
  const n = selection.size;
  const kcal = state.entries.filter(e => selection.has(e.id)).reduce((s, e) => s + e.kcal, 0);
  $('#selCount').textContent = n ? `${n} selected · ${fmt(kcal)} kcal` : 'Tap foods to select';
  $('#selSave').disabled = n === 0;
}
$$('[data-select]').forEach(b => b.addEventListener('click', startSelect));
$('#selCancel').addEventListener('click', endSelect);
$('#selSave').addEventListener('click', () => {
  const items = state.entries.filter(e => selection.has(e.id)).sort((a, b) => a.ts - b.ts);
  openMealDialog({ name: '', items });
});

/* ---------- Today ---------- */
const RING_C = 2 * Math.PI * 52;
function renderToday() {
  const key = dayKey(Date.now());
  const list = entriesForDay(key);
  const t = totals(list);
  const target = state.settings.target;
  const remaining = target - t.kcal;
  const over = remaining < 0;

  const ring = $('#ringFg');
  ring.style.strokeDasharray = RING_C;
  ring.style.strokeDashoffset = RING_C * (1 - Math.min(t.kcal / target, 1));
  ring.classList.toggle('over', over);
  $('#remainNum').textContent = fmt(Math.abs(remaining));
  $('#remainNum').classList.toggle('over', over);
  $('#remainLbl').textContent = over ? 'kcal over' : 'kcal left';
  $('#statEaten').textContent = fmt(t.kcal);
  $('#statTarget').textContent = fmt(target);
  $('#statCount').textContent = list.length;

  // Macros: only shown when there's macro data today or targets are set
  const mt = state.settings.macroTargets;
  const anyTarget = ['p', 'c', 'f'].some(m => mt[m] > 0);
  const mb = $('#macroBars');
  if (t.hasMacros || anyTarget) {
    mb.hidden = false;
    mb.innerHTML = [['p', 'Protein'], ['c', 'Carbs'], ['f', 'Fat']].map(([m, label]) => {
      const tgt = mt[m] > 0 ? mt[m] : null;
      const pct = tgt ? Math.min(t[m] / tgt * 100, 100) : 0;
      return `<div class="macro-row"><div class="lbl"><span>${label}</span><span>${fmt(t[m], 1)}${tgt ? ` / ${fmt(tgt)}` : ''} g</span></div>
        ${tgt ? `<div class="bar"><span style="width:${pct}%;background:var(--${m})"></span></div>` : ''}</div>`;
    }).join('');
  } else mb.hidden = true;

  $('#todayList').innerHTML = list.map(entryLi).join('');
  $('#todayEmpty').hidden = list.length > 0;
}

$('#quickAdd').addEventListener('submit', ev => {
  ev.preventDefault();
  const f = ev.target.elements;
  const kcal = num(f.qkcal.value);
  if (!Number.isFinite(kcal) || kcal < 0) { f.qkcal.focus(); toast('Enter a calorie amount'); return; }
  const e = addEntry({ name: f.qname.value, kcal, p: optNum(f.p.value), c: optNum(f.c.value), f: optNum(f.f.value) });
  ev.target.reset();
  toast(`Added ${e.name || fmt(e.kcal) + ' kcal'}`);
  f.qname.focus();
});

/* ---------- edit/add dialog ---------- */
let dialogCtx = null;
const dlg = $('#entryDialog');
const ef = $('#entryForm').elements;
function openEntryDialog(data, mode, id = null) {
  ef.ename.value = data.name || '';
  ef.ekcal.value = data.kcal != null ? round(data.kcal) : '';
  ef.ep.value = data.p != null ? round(data.p) : '';
  ef.ec.value = data.c != null ? round(data.c) : '';
  ef.ef.value = data.f != null ? round(data.f) : '';
  $('#entryDialogTitle').textContent = mode === 'edit' ? 'Edit food' : 'Add to today';
  $('#entrySave').textContent = mode === 'edit' ? 'Save' : 'Add';
  $('#entryDelete').hidden = mode !== 'edit';
  $('#entrySaveFoodRow').hidden = mode === 'edit';
  ef.esavefood.checked = false;
  dialogCtx = { mode, id };
  dlg.showModal();
  (mode === 'edit' ? ef.ekcal : ef.ename).focus();
}
$('#entryForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const kcal = num(ef.ekcal.value);
  if (!Number.isFinite(kcal) || kcal < 0) { ef.ekcal.focus(); return; }
  const data = { name: ef.ename.value.trim(), kcal: round(kcal), p: optNum(ef.ep.value), c: optNum(ef.ec.value), f: optNum(ef.ef.value) };
  if (dialogCtx.mode === 'edit') {
    const e = state.entries.find(x => x.id === dialogCtx.id);
    if (e) Object.assign(e, data);
    save();
    renderAll();
  } else {
    if (ef.esavefood.checked) {
      if (!data.name) { ef.ename.focus(); toast('Add a name to save it to Foods'); return; }
      const exists = state.foods.some(f => savedKeys(f).includes(foodKey(data)));
      const r1 = v => v == null ? null : round(v);
      if (!exists) state.foods.push({ id: uid(), name: data.name, kcal: data.kcal, p: r1(data.p), c: r1(data.c), f: r1(data.f), aliases: [], hidden: false });
    }
    const e = addEntry(data);
    toast(`Added ${e.name || fmt(e.kcal) + ' kcal'}${ef.esavefood.checked ? ' and saved to Foods' : ''}`);
  }
  dlg.close();
});
$('#entryCancel').addEventListener('click', () => dlg.close());
$('#entryDelete').addEventListener('click', () => { dlg.close(); deleteEntry(dialogCtx.id); });
dlg.addEventListener('click', ev => { if (ev.target === dlg) dlg.close(); });

// Delegated clicks for entry lists and chips
document.addEventListener('click', ev => {
  const edit = ev.target.closest('[data-edit]');
  if (edit) {
    const e = state.entries.find(x => x.id === edit.dataset.edit);
    if (e) openEntryDialog(e, 'edit', e.id);
    return;
  }
  const del = ev.target.closest('[data-del]');
  if (del) { deleteEntry(del.dataset.del); return; }
  const pick = ev.target.closest('[data-pick]');
  if (pick && selection) {
    const id = pick.dataset.pick;
    if (selection.has(id)) selection.delete(id); else selection.add(id);
    updateSelBar();
    renderToday();
    renderHistory();
    return;
  }
  const af = ev.target.closest('[data-addfood]');
  if (af) { addFood(af.dataset.addfood); return; }
  const hf = ev.target.closest('[data-hidefood]');
  if (hf) { hideFood(hf.dataset.hidefood); return; }
  const am = ev.target.closest('[data-addmeal]');
  if (am) { addMeal(am.dataset.addmeal); return; }
  const em = ev.target.closest('[data-editmeal]');
  if (em) { const m = state.meals.find(x => x.id === em.dataset.editmeal); if (m) openMealDialog(m); return; }
  const ef_ = ev.target.closest('[data-editfood]');
  if (ef_) { openFoodDialog(ef_.dataset.editfood); return; }
  const un = ev.target.closest('[data-unhide]');
  if (un) { const f = findFood(un.dataset.unhide); setFoodHidden(un.dataset.unhide, false); toast(`Restored ${f ? f.name : 'food'}`); return; }
  const dm = ev.target.closest('[data-dupmeal]');
  if (dm) { duplicateMeal(dm.dataset.dupmeal); return; }
  const ei = ev.target.closest('[data-edititem]');
  if (ei && mealDraft) { editMealItem(Number(ei.dataset.edititem)); return; }
  const rm = ev.target.closest('[data-rmitem]');
  if (rm && mealDraft) { mealDraft.items.splice(Number(rm.dataset.rmitem), 1); renderMealItems(); }
});

/* ---------- calculators ---------- */
function scaled(el, factor, kcal) {
  const r = { kcal: kcal * factor };
  for (const m of ['p', 'c', 'f']) {
    const v = num(el[m]?.value);
    if (Number.isFinite(v)) r[m] = v * factor;
  }
  return r;
}
const CALCS = {
  weight(el) {
    const ra = num(el.refAmt.value), rk = num(el.refKcal.value), e = num(el.eaten.value);
    if (!(ra > 0 && rk >= 0 && e >= 0)) return null;
    return scaled(el, e / ra, rk);
  },
  serving(el) {
    const k = num(el.perKcal.value), n = num(el.count.value);
    if (!(k >= 0 && n >= 0)) return null;
    return scaled(el, n, k);
  },
  split(el) {
    const t = num(el.totalKcal.value), n = num(el.portions.value), a = num(el.ate.value);
    if (!(t >= 0 && n > 0 && a >= 0)) return null;
    return scaled(el, a / n, t);
  },
  kj(el) {
    const kj = num(el.kj.value);
    if (!(kj >= 0)) return null;
    return { kcal: kj / 4.184 };
  },
  macros(el) {
    const v = ['p', 'c', 'f', 'alc'].map(m => num(el[m].value));
    if (v.every(x => !Number.isFinite(x))) return null;
    const [p, c, f, a] = v.map(x => Number.isFinite(x) ? x : 0);
    if ([p, c, f, a].some(x => x < 0)) return null;
    return { kcal: p * 4 + c * 4 + f * 9 + a * 7, p, c, f };
  },
};
for (const form of $$('form.calc')) {
  const fn = CALCS[form.dataset.calc];
  const res = $('.res', form);
  const btn = $('.add', form);
  let last = null;
  const update = () => {
    last = fn(form.elements);
    btn.disabled = !last;
    if (!last) { res.textContent = '—'; return; }
    const m = macroStr({ p: last.p ?? null, c: last.c ?? null, f: last.f ?? null });
    res.innerHTML = `${fmt(last.kcal)} kcal${m ? `<small>${m}</small>` : ''}`;
  };
  form.addEventListener('input', update);
  form.addEventListener('submit', ev => ev.preventDefault());
  btn.addEventListener('click', () => { if (last) openEntryDialog(last, 'new'); });
  update();
}

/* ---------- TDEE ---------- */
const tdeeForm = $('#tdeeForm');
function fillTdee() {
  const el = tdeeForm.elements;
  for (const [k, v] of Object.entries(state.tdee)) {
    if (k === 'units') continue;
    if (el[k]) el[k].value = v;
  }
  for (const r of $$('input[name=units]', tdeeForm)) r.checked = r.value === state.tdee.units;
}
function readTdee() {
  const el = tdeeForm.elements;
  const t = { units: $('input[name=units]:checked', tdeeForm)?.value || 'metric' };
  for (const k of Object.keys(DEFAULTS.tdee)) if (k !== 'units' && el[k]) t[k] = el[k].value;
  return t;
}
function renderTdee() {
  const t = state.tdee;
  tdeeForm.classList.toggle('metric', t.units === 'metric');
  tdeeForm.classList.toggle('imperial', t.units === 'imperial');

  const age = num(t.age);
  let cm, kg;
  if (t.units === 'metric') { cm = num(t.heightCm); kg = num(t.weightKg); }
  else {
    const ft = num(t.heightFt), inch = num(t.heightIn), st = num(t.weightSt), lb = num(t.weightLb);
    cm = (Number.isFinite(ft) || Number.isFinite(inch)) ? ((ft || 0) * 12 + (inch || 0)) * 2.54 : NaN;
    kg = (Number.isFinite(st) || Number.isFinite(lb)) ? ((st || 0) * 14 + (lb || 0)) * 0.45359237 : NaN;
  }
  const bf = num(t.bodyFat);
  const act = parseFloat(t.activity) || 1.2;
  const out = $('#tdeeResult');
  if (!(age > 0 && cm > 0 && kg > 0)) { out.hidden = true; return; }

  let bmr, method;
  if (bf > 0 && bf < 70) { bmr = 370 + 21.6 * kg * (1 - bf / 100); method = 'Katch-McArdle'; }
  else { bmr = 10 * kg + 6.25 * cm - 5 * age + (t.sex === 'female' ? -161 : 5); method = 'Mifflin-St Jeor'; }
  const tdee = bmr * act;
  const r10 = n => Math.round(n / 10) * 10;
  const goals = t.units === 'metric'
    ? [['Lose 1 kg / week', -1100], ['Lose 0.5 kg / week', -550], ['Lose 0.25 kg / week', -275], ['Maintain', 0], ['Gain 0.25 kg / week', 275], ['Gain 0.5 kg / week', 550]]
    : [['Lose 2 lb / week', -1000], ['Lose 1 lb / week', -500], ['Lose 0.5 lb / week', -250], ['Maintain', 0], ['Gain 0.5 lb / week', 250], ['Gain 1 lb / week', 500]];

  out.hidden = false;
  out.innerHTML = `
    <div class="tdee-top">
      <div><span class="muted small">BMR (at rest)</span><strong>${fmt(r10(bmr))}</strong></div>
      <div><span class="muted small">TDEE (maintenance)</span><strong>${fmt(r10(tdee))}</strong></div>
    </div>
    <h2>Daily targets</h2>
    <table class="goal-table">${goals.map(([label, d]) => {
      const v = r10(tdee + d);
      const cur = v === state.settings.target;
      return `<tr class="${cur ? 'current' : ''}"><td>${label}</td><td class="n">${fmt(v)}</td>
        <td class="b"><button class="btn sm${cur ? '' : ' primary'}" type="button" data-settarget="${v}" ${cur ? 'disabled' : ''}>${cur ? 'Current' : 'Use'}</button></td></tr>`;
    }).join('')}</table>
    <p class="muted small hint">Calculated with ${method}. These are estimates — if your weight isn't moving as expected after 2–3 weeks, nudge the target by 100–200 kcal. Fast or large deficits aren't advised without medical advice.</p>`;
}
tdeeForm.addEventListener('input', () => { state.tdee = readTdee(); save(); renderTdee(); });
tdeeForm.addEventListener('change', () => { state.tdee = readTdee(); save(); renderTdee(); });
tdeeForm.addEventListener('submit', ev => ev.preventDefault());
$('#tdeeResult').addEventListener('click', ev => {
  const b = ev.target.closest('[data-settarget]');
  if (!b) return;
  state.settings.target = Number(b.dataset.settarget);
  save();
  fillSettings();
  renderAll();
  toast(`Daily target set to ${fmt(state.settings.target)} kcal`);
});

/* ---------- History ---------- */
const openDays = new Set();
function renderHistory() {
  const groups = new Map();
  for (const e of state.entries) {
    const k = dayKey(e.ts);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const keys = [...groups.keys()].sort().reverse();
  const target = state.settings.target;
  const today = dayKey(Date.now());

  renderWeek(groups, today, target);

  $('#histEmpty').hidden = keys.length > 0;
  $('#histList').innerHTML = keys.map(k => {
    const list = groups.get(k).sort((a, b) => b.ts - a.ts);
    const t = totals(list);
    const over = t.kcal > target;
    const pct = Math.min(t.kcal / target * 100, 100);
    const mac = t.hasMacros ? `<div class="muted small" style="margin-top:4px">${totalsMacroStr(t)}</div>` : '';
    return `<details class="day" data-day="${k}" ${openDays.has(k) ? 'open' : ''}>
      <summary><div class="head"><span>${dayLabel(k)}</span><span class="v${over ? ' over' : ''}">${fmt(t.kcal)} / ${fmt(target)}</span></div>
      <div class="bar"><span class="${over ? 'over' : ''}" style="width:${pct}%"></span></div>${mac}</summary>
      <ul class="entries">${list.map(entryLi).join('')}</ul></details>`;
  }).join('');
}
/* ---------- Week view ---------- */
let weekOffset = 0;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function weekKeys(offset) {
  const t = keyToDate(dayKey(Date.now()));
  const diff = (t.getDay() - state.settings.weekStart + 7) % 7;
  const start = addDays(t, -diff + offset * 7);
  return Array.from({ length: 7 }, (_, i) => dateKey(addDays(start, i)));
}
function renderWeek(groups, today, target) {
  const keys = weekKeys(weekOffset);
  const days = keys.map(k => {
    const list = groups.get(k) || [];
    return { k, date: keyToDate(k), kcal: totals(list).kcal, logged: list.length > 0, future: k > today, isToday: k === today };
  });
  const first = days[0].date, last = days[6].date;
  const sameMonth = first.getMonth() === last.getMonth();
  $('#weekTitle').textContent = weekOffset === 0 ? 'This week' : weekOffset === -1 ? 'Last week' : 'Week';
  $('#weekRange').textContent =
    `${first.toLocaleDateString(undefined, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${last.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(last.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })}`;
  $('#weekNext').disabled = weekOffset >= 0;

  // --- chart (SVG, single series; red = over target, dashed line = daily target) ---
  const W = 340, H = 180, top = 22, bottom = 26, plotH = H - top - bottom;
  const maxV = Math.max(target * 1.15, ...days.map(d => d.kcal)) || 1;
  const y = v => top + plotH - (v / maxV) * plotH;
  const colW = W / 7, barW = Math.min(30, colW * 0.6);
  const ty = y(target);
  const bars = days.map((d, i) => {
    const cx = colW * i + colW / 2;
    const over = d.kcal > target;
    const h = Math.max(0, top + plotH - y(d.kcal));
    const r = Math.min(4, h / 2, barW / 2);
    const x0 = cx - barW / 2, y0 = top + plotH - h, base = top + plotH;
    // bar with 4px rounded top, square at the baseline
    const path = h > 0
      ? `M${x0},${base}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + barW - r}Q${x0 + barW},${y0} ${x0 + barW},${y0 + r}V${base}Z`
      : '';
    const wd = d.date.toLocaleDateString(undefined, { weekday: 'short' });
    const tip = `${d.date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}: ` +
      (d.future ? 'not yet' : d.logged ? `${fmt(d.kcal)} kcal (${over ? fmt(d.kcal - target) + ' over' : fmt(target - d.kcal) + ' under'})` : 'nothing logged');
    return `<g class="wk-col${d.isToday ? ' today' : ''}${d.future ? ' future' : ''}" ${d.logged ? `data-weekday="${d.k}" tabindex="0" role="button"` : ''} aria-label="${esc(tip)}">
      <title>${esc(tip)}</title>
      <rect class="hit" x="${colW * i}" y="0" width="${colW}" height="${H}"/>
      ${path ? `<path class="wk-bar${over ? ' over' : ''}" d="${path}"/>` : ''}
      ${d.logged ? `<text class="wk-val" x="${cx}" y="${y0 - 6}">${d.kcal >= 10000 ? fmt(d.kcal / 1000, 1) + 'k' : fmt(d.kcal)}</text>` : ''}
      <text class="wk-lbl" x="${cx}" y="${H - 8}">${esc(wd)}</text>
    </g>`;
  }).join('');
  $('#weekChart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Calories per day this week">
      <line class="wk-base" x1="0" x2="${W}" y1="${top + plotH}" y2="${top + plotH}"/>
      ${bars}
      <line class="wk-target" x1="0" x2="${W}" y1="${ty}" y2="${ty}"/>
      <text class="wk-tlbl" x="${W - 2}" y="${ty - 5}">target ${fmt(target)}</text>
    </svg>`;

  // --- stats ---
  const elapsed = days.filter(d => !d.future);
  const logged = elapsed.filter(d => d.logged);
  const total = days.reduce((s, d) => s + d.kcal, 0);
  const budget = target * 7;
  const avg = logged.length ? logged.reduce((s, d) => s + d.kcal, 0) / logged.length : NaN;
  const remaining = budget - total;
  let third;
  if (weekOffset === 0) {
    third = remaining >= 0
      ? `<div><strong>${fmt(remaining)}</strong><span class="muted small">kcal left</span></div>`
      : `<div><strong class="over-text">${fmt(-remaining)}</strong><span class="muted small">kcal over</span></div>`;
  } else {
    third = `<div><strong class="${remaining < 0 ? 'over-text' : ''}">${remaining < 0 ? '+' : '−'}${fmt(Math.abs(remaining))}</strong><span class="muted small">vs weekly budget</span></div>`;
  }
  $('#weekStats').innerHTML = `
    <div><strong>${fmt(total)}</strong><span class="muted small">of ${fmt(budget)}</span></div>
    <div><strong>${fmt(avg)}</strong><span class="muted small">daily avg</span></div>
    ${third}`;

  // --- note ---
  const notes = [];
  if (weekOffset === 0) {
    const daysLeft = days.filter(d => d.k >= today).length; // including today
    if (remaining > 0 && daysLeft > 0) {
      const todayEaten = days.find(d => d.isToday)?.kcal || 0;
      // budget left for today (minus what's eaten) and the remaining days
      notes.push(`That's about ${fmt((remaining + todayEaten) / daysLeft)} kcal a day for the ${daysLeft} day${daysLeft > 1 ? 's' : ''} left, including today.`);
    }
  }
  const missed = elapsed.filter(d => !d.logged && !d.isToday).length;
  if (missed) notes.push(`${missed} day${missed > 1 ? 's' : ''} with nothing logged ${missed > 1 ? 'count' : 'counts'} as 0 in the total and ${missed > 1 ? 'are' : 'is'} left out of the average.`);
  if (logged.length) notes.push('Tap a bar to see that day.');
  $('#weekNote').textContent = notes.join(' ');
}
$('#weekPrev').addEventListener('click', () => { weekOffset--; renderHistory(); });
$('#weekNext').addEventListener('click', () => { if (weekOffset < 0) { weekOffset++; renderHistory(); } });
function openHistoryDay(k) {
  openDays.add(k);
  renderHistory();
  $(`#histList details[data-day="${k}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#weekChart').addEventListener('click', ev => {
  const g = ev.target.closest('[data-weekday]');
  if (g) openHistoryDay(g.dataset.weekday);
});
$('#weekChart').addEventListener('keydown', ev => {
  const g = ev.target.closest('[data-weekday]');
  if (g && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); openHistoryDay(g.dataset.weekday); }
});

$('#histList').addEventListener('toggle', ev => {
  const d = ev.target.closest('details.day');
  if (!d) return;
  if (d.open) openDays.add(d.dataset.day); else openDays.delete(d.dataset.day);
}, true);

/* ---------- Settings ---------- */
const sf = $('#settingsForm').elements;
sf.resetHour.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${hourLabel(h)}</option>`).join('');
function fillSettings() {
  sf.target.value = state.settings.target;
  sf.resetHour.value = state.settings.resetHour;
  sf.weekStart.value = state.settings.weekStart;
  for (const m of ['p', 'c', 'f']) sf[m].value = state.settings.macroTargets[m] ?? '';
}
$('#settingsForm').addEventListener('change', () => {
  const t = num(sf.target.value);
  if (t > 0) state.settings.target = Math.round(t);
  else sf.target.value = state.settings.target;
  state.settings.resetHour = parseInt(sf.resetHour.value, 10) || 0;
  state.settings.weekStart = parseInt(sf.weekStart.value, 10);
  for (const m of ['p', 'c', 'f']) {
    const v = num(sf[m].value);
    state.settings.macroTargets[m] = v > 0 ? Math.round(v) : null;
  }
  save();
  renderAll();
  toast('Settings saved');
});
$('#settingsForm').addEventListener('submit', ev => ev.preventDefault());

$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `calorie-tracker-${dayKey(Date.now())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#importFile').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = normalise(JSON.parse(await file.text()));
    if (!confirm(`Import ${data.entries.length} entries? This replaces all current data on this device.`)) return;
    state = data;
    save();
    fillSettings(); fillTdee(); renderAll();
    toast('Data imported');
  } catch { toast('That file could not be read'); }
});
$('#clearBtn').addEventListener('click', () => {
  if (!confirm('Delete all logged food and settings on this device? This cannot be undone.')) return;
  state = normalise(null);
  save();
  fillSettings(); fillTdee(); renderAll();
  toast('All data deleted');
});

/* ---------- Install ---------- */
let installEvt = null;
window.addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); installEvt = ev; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null;
  $('#installBtn').hidden = true;
});
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
$('#iosHint').hidden = !(isIOS && !standalone);

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, actionLabel, action) {
  const t = $('#toast');
  $('#toastMsg').textContent = msg;
  const b = $('#toastAction');
  b.hidden = !actionLabel;
  b.textContent = actionLabel || '';
  b.onclick = () => { t.hidden = true; action?.(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, actionLabel ? 5000 : 2200);
}

/* ---------- Navigation & header ---------- */
const TITLES = { foods: 'Foods', today: 'Today', calc: 'Calculators', tdee: 'TDEE', history: 'History', settings: 'Settings' };
let currentView = 'today';
function showView(v) {
  currentView = v;
  for (const s of $$('.view')) s.hidden = s.id !== `view-${v}`;
  for (const b of $$('.tabbar button')) b.classList.toggle('active', b.dataset.view === v);
  $('#viewTitle').textContent = TITLES[v];
  updateMeta();
  window.scrollTo(0, 0);
}
for (const b of $$('.tabbar button')) b.addEventListener('click', () => showView(b.dataset.view));

function updateMeta() {
  if (currentView !== 'today') { $('#dayMeta').textContent = ''; return; }
  const k = dayKey(Date.now());
  const ms = nextReset() - Date.now();
  const h = Math.floor(ms / 3600e3), m = Math.floor(ms % 3600e3 / 60e3);
  const date = keyToDate(k).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#dayMeta').textContent = `${date} · new day at ${pad(state.settings.resetHour)}:00 (in ${h}h ${m}m)`;
}

function renderAll() {
  renderToday();
  renderSaved();
  renderLibrary();
  renderHistory();
  renderTdee();
  updateMeta();
}

// Roll over to a new day automatically while the app is open
let lastKey = dayKey(Date.now());
function tick() {
  const k = dayKey(Date.now());
  if (k !== lastKey) { lastKey = k; renderAll(); } else updateMeta();
}
setInterval(tick, 30e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
window.addEventListener('storage', ev => { if (ev.key === STORE_KEY) { state = load(); fillSettings(); fillTdee(); renderAll(); } });

/* ---------- boot ---------- */
fillSettings();
fillTdee();
renderAll();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
