/* ==========================================
   Kcal Tracker — user-built food database
   + Supabase cloud sync for the foods table
   ========================================== */

const STORAGE_KEY = 'kcal-tracker-v2';
let state = {
    bmr: null,   // BMR — permanent, survives the reset button
    activity: 0, // Activity — resets to 0 on day reset
    deficit: 0,  // Daily deficit goal — permanent, survives the reset button
    weight: null, // Body weight (kg) — permanent, archived into each saved day
    totalDeficitGoal: 0, // Permanent total kcal deficit goal (0 = not set)
    dbOpen: true, // collapsible "Foods" panel open by default
    daySavedAt: 0, // last synced day-state timestamp (ms)
    aiOpen: true, // inline AI chat panel open by default
    foods: [],   // user-created: { id, name, kcal, protein, fat, carbs } per 100g
    log: [],     // { id, name, grams, kcal, protein, fat, carbs, groupId? }
    groups: [],  // per-day meal groups: { id, name, open } — log entries reference via groupId
    history: [], // archived days: { id:'YYYY-MM-DD', savedAt, kcal, protein, fat, carbs, bmr, activity, deficit, log, groups, open? }
    historyOpen: false // collapsible "History" panel open state
};

// ---------- Decimal input sanitizer (comma -> dot, digits only) ----------
// iOS decimal keyboards sometimes emit a locale comma (e.g. "0,3").
// Normalize it to "0.3" in-place so parseFloat never silently truncates.
function sanitizeDecimalInput(input) {
    input.addEventListener('input', () => {
        const cleaned = input.value.replace(/,/g, '.');
        if (cleaned !== input.value) {
            const pos = input.selectionStart;
            input.value = cleaned;
            try { input.setSelectionRange(pos, pos); } catch (e) {}
        }
    });
    // Safari blocks typing "," into type=number entirely; fall back gracefully:
    input.addEventListener('keydown', e => {
        if (e.key === ',') {
            e.preventDefault();
            const s = input.selectionStart;
            input.value = input.value.slice(0, s) + '.' + input.value.slice(input.selectionEnd);
            const p = s + 1;
            try { input.setSelectionRange(p, p); } catch (e2) {}
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
}

const el = {};
function cacheElements() {
    ['bmrInput', 'activityInput', 'deficitInput', 'weightInput', 'totalDeficitInput',
     'goalWrap', 'goalLeft', 'goalFill', 'goalNote', 'goalBf', 'addCommentBtn', 'addGroupBtn', 'searchInput', 'searchClear', 'foodList', 'customFoodForm',
     'customName', 'customKcal', 'customProtein', 'customFat', 'customCarbs',
     'cancelCustom', 'addCustomBtn', 'loggedList', 'loggedCount', 'emptyState',
     'totalKcal', 'totalProtein', 'totalFat', 'totalCarbs',
     'balanceCard', 'balanceChip', 'balanceValue', 'balanceLabel',
     'macroBar', 'proteinSegment', 'fatSegment', 'carbsSegment',
     'resetBtn', 'quantityModal', 'modalFoodName', 'modalFoodMacros',
     'quantityInput', 'qtyMinus', 'qtyPlus', 'quickAmounts', 'qtyGroup',
     'previewKcal', 'previewProtein', 'previewFat', 'previewCarbs',
     'modalCancel', 'modalConfirm', 'toastContainer',
     'commentModal', 'commentTitle', 'commentName', 'commentKcal', 'commentProtein',
     'commentFat', 'commentCarbs', 'commentGroup', 'commentCancel', 'commentSave',
     'dbToggle', 'dbBody', 'dbCount',
     'cloudBtn', 'syncDot', 'settingsModal',
     'supaUrl', 'supaKey', 'supaSave', 'supaDisconnect', 'settingsCancel',
     'proteinPct', 'fatPct', 'carbsPct',
     'aiBtn', 'aiPanel', 'aiToggle', 'aiBody', 'aiStatus', 'aiTranscript', 'aiMic',
     'aiTextInput', 'aiSend', 'aiExamples', 'aiSettingsToggle',
     'aiSettings', 'aiLang',
     'aiModel', 'aiModelList', 'aiModelNote', 'aiAudioEnabled', 'aiAudioWrap',
     'aiAudioModel', 'aiAudioModelList', 'aiAudioNote', 'aiSystemPrompt',
     'aiPromptDefault', 'aiPromptClear', 'aiSettingsSave',
     'historyToggle', 'historyBody', 'historyList', 'historyCount'
    ].forEach(id => el[id] = document.getElementById(id));
}

function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    scheduleDayPush(); // debounced cloud mirror of TDEE + log (no-op if unchanged/offline)
}

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') {
            state.bmr = typeof p.bmr === 'number' ? p.bmr : null;
            state.activity = typeof p.activity === 'number' ? p.activity : 0;
            state.deficit = typeof p.deficit === 'number' ? p.deficit : 0;
            state.weight = typeof p.weight === 'number' ? p.weight : null;
            state.totalDeficitGoal = typeof p.totalDeficitGoal === 'number' ? p.totalDeficitGoal : 0;
            state.foods = Array.isArray(p.foods) ? p.foods : [];
            state.log = Array.isArray(p.log) ? p.log : [];
            state.groups = Array.isArray(p.groups) ? p.groups : [];
            state.dbOpen = typeof p.dbOpen === 'boolean' ? p.dbOpen : true;
            state.daySavedAt = typeof p.daySavedAt === 'number' ? p.daySavedAt : 0;
            state.aiOpen = typeof p.aiOpen === 'boolean' ? p.aiOpen : true;
            state.history = Array.isArray(p.history) ? p.history : [];
            state.historyOpen = typeof p.historyOpen === 'boolean' ? p.historyOpen : false;
        }
    } catch (e) {}
}

// ---------- Helpers ----------
function fmt(n, d = 1) {
    const v = Math.round(n * 10 ** d) / 10 ** d;
    return Number.isInteger(v) ? String(v) : v.toFixed(d);
}

function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function toast(msg, dur = 2000) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    el.toastContainer.appendChild(t);
    setTimeout(() => {
        t.classList.add('hide');
        setTimeout(() => t.remove(), 260);
    }, dur);
}

function computeTotals() {
    return state.log.reduce((a, i) => ({
        kcal: a.kcal + i.kcal,
        protein: a.protein + i.protein,
        fat: a.fat + i.fat,
        carbs: a.carbs + i.carbs
    }), { kcal: 0, protein: 0, fat: 0, carbs: 0 });
}
// ---------- Groups (meal sections in the day log) ----------
function getGroup(id) {
    return state.groups.find(g => g.id === id) || null;
}

// Create-or-reuse (case-insensitive) — shared by the UI, the ＋ Group button and the AI
function ensureGroup(name) {
    const n = String(name || '').trim();
    if (!n) return null;
    let g = state.groups.find(x => x.name.toLowerCase() === n.toLowerCase());
    if (!g) {
        g = { id: uid(), name: n, open: true };
        state.groups.push(g);
    }
    return g;
}

// Delete a group; its entries stay logged but become ungrouped
function removeGroup(id) {
    state.groups = state.groups.filter(g => g.id !== id);
    state.log.forEach(i => { if (i.groupId === id) delete i.groupId; });
    saveState();
    renderLog();
}

// Fill the group <select> in the quantity sheet.
// preselect === undefined → default to the group of the most recent entry.
function fillGroupSelect(preselect, sel = el.qtyGroup) {
    if (!sel) return;
    const wanted = preselect !== undefined
        ? preselect
        : (state.log.length ? (state.log[state.log.length - 1].groupId || '') : '');
    sel.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No group';
    sel.appendChild(none);
    state.groups.forEach(g => {
        const o = document.createElement('option');
        o.value = g.id;
        o.textContent = g.name;
        sel.appendChild(o);
    });
    const newOpt = document.createElement('option');
    newOpt.value = '__new';
    newOpt.textContent = '＋ New group…';
    sel.appendChild(newOpt);
    sel.value = state.groups.some(g => g.id === wanted) ? wanted : '';
}

// ---------- History (archived daily logs) ----------
function todayStr(ts = Date.now()) {
    return new Date(ts).toISOString().slice(0, 10);
}

// Snapshot the current day into state.history. Called when the day ends:
// on the reset button and on the AI's clear_day. Same-day re-archive replaces.
function archiveDay() {
    if (!state.log.length && !state.groups.length) return;
    const t = computeTotals();
    const savedAt = Date.now();
    const entry = {
        id: todayStr(savedAt),
        savedAt,
        updatedAt: savedAt, // last-modified stamp for cloud conflict resolution
        kcal: +fmt(t.kcal, 0), protein: +fmt(t.protein), fat: +fmt(t.fat), carbs: +fmt(t.carbs),
        bmr: state.bmr, activity: state.activity, deficit: state.deficit, weight: state.weight,
        log: state.log, groups: state.groups
    };
    const i = state.history.findIndex(h => h.id === entry.id);
    if (i >= 0) state.history[i] = entry; else state.history.push(entry);
    renderHistory();
    pushHistoryEntry(entry);
}

// "Last modified" stamp used when merging a day with the cloud copy. Renaming a
// day moves its date (and therefore savedAt) without losing the edit, so the
// newer stamp lives in updatedAt when present.
function stampOf(h) {
    return (h && (h.updatedAt || h.savedAt)) || 0;
}

// Move a saved day to another date. The row's id (the cloud primary key) and
// its timestamp both move, so the label, the sort order and the total deficit
// keep matching the new date. An existing day on the target date is replaced
// only after confirmation.
function changeHistoryDate(id, newId) {
    const h = state.history.find(x => x.id === id);
    if (!h || typeof newId !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(newId) || newId === id) return;
    const [y, m, d] = newId.split('-').map(Number);
    const prev = new Date(h.savedAt);
    const moved = new Date(y, m - 1, d, prev.getHours(), prev.getMinutes(), prev.getSeconds(), prev.getMilliseconds());
    if (isNaN(moved.getTime()) || moved.getFullYear() !== y || moved.getMonth() !== m - 1 || moved.getDate() !== d) {
        toast('Invalid date');
        return;
    }
    const clash = state.history.find(x => x.id === newId);
    if (clash && !confirm(`A saved day already exists for ${newId}.\nReplace it with this day?`)) return;

    h.id = newId;
    h.savedAt = moved.getTime();
    h.updatedAt = Date.now();
    if (clash) state.history = state.history.filter(x => x !== clash);
    saveState();
    renderHistory();
    syncHistoryRename(id, clash ? newId : null, h);
    toast(`Day moved to ${newId}`);
}

// Cloud side of a rename: drop the old row (and the replaced one) before
// upserting the day under its new id.
async function syncHistoryRename(oldId, replacedId, entry) {
    await deleteHistoryCloud(oldId);
    if (replacedId) await deleteHistoryCloud(replacedId);
    await pushHistoryEntry(entry);
}

function deleteHistory(id) {
    const h = state.history.find(x => x.id === id);
    if (!h) return;
    if (!confirm(`Delete the saved day ${h.id} from history?\nThis clears it on ALL synced devices.`)) return;
    state.history = state.history.filter(x => x.id !== id);
    saveState();
    renderHistory();
    deleteHistoryCloud(id);
    toast('Day removed from history');
}

function makeHistoryRow(h) {
    const row = document.createElement('div');
    row.className = 'hist-row';
    row.dataset.id = h.id;
    const d = new Date(h.savedAt);
    const dateLabel = d.toLocaleDateString(undefined, {
        weekday: 'short', month: 'short', day: 'numeric',
        year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined
    });
    const goal = (h.bmr != null || h.activity > 0)
        ? (+h.bmr || 0) + (+h.activity || 0) - (+h.deficit || 0)
        : null;
    const balance = goal > 0 ? (goal - h.kcal) : null;
    row.innerHTML = `
        <div class="hr-main">
            <div class="hr-top">
                <span class="hr-date"></span>
                <span class="hr-kcal"></span>
            </div>
            <div class="hr-meta"></div>
            <div class="hr-detail"></div>
            <input type="date" class="hist-date-input" style="display:none" aria-label="Date of this saved day">
        </div>
        <button class="lr-del hist-date-btn" aria-label="Change the date of this day">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/></svg>
        </button>
        <button class="lr-del hist-del" aria-label="Delete day">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
    `;
    row.querySelector('.hr-date').textContent = dateLabel;
    row.querySelector('.hr-kcal').textContent = `${fmt(h.kcal, 0)} kcal`;
    const metaParts = [`P ${fmt(h.protein)} · F ${fmt(h.fat)} · C ${fmt(h.carbs)}`];
    if (balance != null) {
        metaParts.push(balance > 0 ? `${fmt(balance, 0)} left of ${fmt(goal, 0)}`
                     : balance < 0 ? `+${fmt(-balance, 0)} over ${fmt(goal, 0)}`
                     : 'at target');
    }
    row.querySelector('.hr-meta').textContent = metaParts.join(' · ');

    // Expandable full-day detail
    const detail = row.querySelector('.hr-detail');
    if (h.bmr != null || (h.activity || 0) > 0 || (h.deficit || 0) > 0) {
        const tdee = document.createElement('div');
        tdee.className = 'hist-tdee';
        tdee.textContent = `BMR ${fmt(h.bmr, 0)} · Activity ${fmt(h.activity || 0, 0)} · Deficit ${fmt(h.deficit || 0, 0)}${goal > 0 ? ` → target ${fmt(goal, 0)}` : ''}${h.weight ? ` · Weight ${fmt(h.weight)} kg` : ''}`;
        detail.appendChild(tdee);
    }
    const items = [...h.log].reverse();
    if (items.length) {
        items.forEach(item => {
            const r = document.createElement('div');
            r.className = 'hist-item' + (item.comment ? ' comment' : '');
            const gname = item.groupId && h.groups ? (h.groups.find(g => g.id === item.groupId)?.name || null) : null;
            r.innerHTML = `
                <div class="hi-info">
                    <div class="lr-name"></div>
                    <div class="lr-meta"></div>
                </div>
                <div class="lr-kcal"></div>
            `;
            const nameEl = r.querySelector('.lr-name');
            const metaEl = r.querySelector('.lr-meta');
            const kcalEl = r.querySelector('.lr-kcal');
            const prefix = gname ? gname + ' · ' : '';
            nameEl.textContent = item.name;
            if (item.comment) {
                metaEl.textContent = prefix + 'comment';
            } else {
                metaEl.textContent = prefix + `${fmt(item.grams, 0)} g · P ${fmt(item.protein)} · F ${fmt(item.fat)} · C ${fmt(item.carbs)}`;
            }
            kcalEl.textContent = (item.kcal || 0) > 0 ? `${fmt(item.kcal, 0)} kcal` : '';
            detail.appendChild(r);
        });
    } else {
        const r = document.createElement('div');
        r.className = 'lr-meta';
        r.style.padding = '8px 2px';
        r.textContent = 'No items';
        detail.appendChild(r);
    }

    row.querySelector('.hr-main').addEventListener('click', () => {
        row.classList.toggle('open');
        detail.classList.toggle('show');
    });
    row.querySelector('.hist-del').addEventListener('click', e => {
        e.stopPropagation();
        deleteHistory(h.id);
    });

    // Change this day's date: reveal a native date picker, apply on selection.
    const dateBtn = row.querySelector('.hist-date-btn');
    const dateInput = row.querySelector('.hist-date-input');
    dateInput.value = h.id;
    const hidePicker = () => { dateInput.style.display = 'none'; };
    dateBtn.addEventListener('click', e => {
        e.stopPropagation();
        dateInput.style.display = '';
        try { if (typeof dateInput.showPicker === 'function') dateInput.showPicker(); else dateInput.focus(); }
        catch (err) { dateInput.focus(); }
    });
    dateInput.addEventListener('click', e => e.stopPropagation());
    dateInput.addEventListener('change', () => {
        const next = dateInput.value;
        hidePicker();
        if (next && next !== h.id) changeHistoryDate(h.id, next);
    });
    dateInput.addEventListener('blur', hidePicker);
    dateInput.addEventListener('keydown', e => { if (e.key === 'Escape') { hidePicker(); e.stopPropagation(); } });
    return row;
}

function renderHistory() {
    if (!el.historyList) return;
    const n = state.history.length;
    updateTotalGoal(); // archived days drive the remaining total deficit
    el.historyCount.textContent = n === 0 ? 'no days yet' : `${n} day${n > 1 ? 's' : ''}`;
    el.historyList.innerHTML = '';
    if (n === 0) {
        const d = document.createElement('div');
        d.className = 'db-empty';
        d.innerHTML = 'No saved days yet.<br>Days are archived when you tap the <b>reset</b> button.';
        el.historyList.appendChild(d);
        return;
    }
    [...state.history].sort((a, b) => b.savedAt - a.savedAt).forEach(h => el.historyList.appendChild(makeHistoryRow(h)));
}

// ---------- History cloud sync (per-day rows in the 'history' table) ----------
async function pushHistoryEntry(entry) {
    const client = getClient();
    if (!client) return;
    try {
        const { error } = await client.from('history').upsert({
            id: entry.id, data: entry, updated_at: new Date().toISOString()
        });
        if (error) throw error;
    } catch (e) {
        console.warn('history push failed:', e);
        daySyncFailed('History sync failed — re-run supabase.sql (history table)');
    }
}

async function deleteHistoryCloud(id) {
    const client = getClient();
    if (!client) return;
    try {
        const { error } = await client.from('history').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        console.warn('history delete failed:', e);
    }
}

// Merge-pull: per-day, the newest last-modified stamp (updatedAt, falling back
// to savedAt) wins; local-only days are pushed up.
async function pullHistory() {
    const client = getClient();
    if (!client) return;
    try {
        const { data, error } = await client.from('history').select('id,data');
        if (error) throw error;
        const rows = data || [];
        const cloudIds = new Set(rows.map(r => r.id));
        let changed = false;
        rows.forEach(r => {
            const c = r.data;
            if (!c || !c.id) return;
            const local = state.history.find(h => h.id === c.id);
            if (!local) { state.history.push(c); changed = true; }
            else if (stampOf(c) > stampOf(local)) { Object.assign(local, c); changed = true; }
        });
        state.history.filter(h => !cloudIds.has(h.id)).forEach(h => pushHistoryEntry(h));
        if (changed) { saveState(); renderHistory(); }
    } catch (e) {
        console.warn('history pull failed:', e);
    }
}

// ---------- Total deficit goal ----------
// A day's real deficit = its own TDEE (BMR + Activity as saved that day) minus
// the kcal eaten. Over-maintenance days produce a NEGATIVE day deficit, so the
// remaining total goes UP again instead of down.
function dayDeficit(h) {
    const tdee = (+h.bmr || 0) + (+h.activity || 0);
    if (tdee <= 0) return null; // no TDEE recorded for that day → can't measure
    return tdee - (+h.kcal || 0);
}

function totalDeficitDone() {
    let sum = 0;
    state.history.forEach(h => {
        const d = dayDeficit(h);
        if (d != null) sum += d;
    });
    return sum;
}

function updateTotalGoal() {
    if (!el.goalWrap) return;
    const goal = state.totalDeficitGoal || 0;
    if (goal <= 0) { el.goalWrap.style.display = 'none'; return; }
    el.goalWrap.style.display = '';
    const done = totalDeficitDone();
    const left = goal - done;
    el.goalLeft.textContent = fmt(left, 0);
    el.goalFill.style.width = Math.max(0, Math.min(100, done / goal * 100)) + '%';

    // BF%: (kcal left / 9000 / body weight) * 100  — 9000 kcal ≈ 1 kg of body fat
    const w = state.weight;
    if (left > 0 && w && w > 0) {
        const bf = (left / 9000 / w) * 100;
        el.goalBf.textContent = `BF% left to burn: ${fmt(bf, 2)}% (≈ ${fmt(left / 9000)} kg fat)`;
        el.goalBf.style.display = '';
    } else if (left <= 0) {
        el.goalBf.textContent = 'BF% 0% — goal reached';
        el.goalBf.style.display = '';
    } else {
        el.goalBf.textContent = 'BF% — set body weight';
        el.goalBf.style.display = '';
    }
    const parts = [`${fmt(done, 0)} of ${fmt(goal, 0)} kcal done`];
    const d = dayDeficit({ bmr: state.bmr, activity: state.activity, kcal: computeTotals().kcal });
    if (d != null) parts.push(`today ${d >= 0 ? '−' : '+'}${fmt(Math.abs(d), 0)} (not saved yet)`);
    el.goalNote.textContent = parts.join(' · ');
}

// ---------- Food database rendering ----------
function filteredFoods() {
    const q = el.searchInput.value.trim().toLowerCase();
    const list = q ? state.foods.filter(f => f.name.toLowerCase().includes(q)) : state.foods;
    // most recently used at top when no query
    return q ? list : [...list].reverse();
}

function renderFoods() {
    const list = el.foodList;
    list.innerHTML = '';
    const foods = filteredFoods();
    el.dbCount.textContent = state.foods.length === 1 ? '1 saved' : `${state.foods.length} saved`;

    if (state.foods.length === 0) {
        const d = document.createElement('div');
        d.className = 'db-empty';
        d.innerHTML = 'Your database is empty.<br><b>Tap “＋ New food”</b> to create your first food.';
        list.appendChild(d);
        return;
    }

    if (foods.length === 0) {
        const d = document.createElement('div');
        d.className = 'db-empty';
        d.textContent = `No foods match “${el.searchInput.value.trim()}”`;
        list.appendChild(d);
        return;
    }

    foods.forEach(food => {
        const row = document.createElement('div');
        row.className = 'food-row';
        row.innerHTML = `
            <div class="fr-info">
                <div class="fr-name"></div>
                <div class="fr-meta"><b>${food.kcal}</b> kcal · P ${fmt(food.protein)} · F ${fmt(food.fat)} · C ${fmt(food.carbs)}</div>
            </div>
            <button class="lr-del fr-del" aria-label="Delete food">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
            <div class="fr-add">＋</div>
        `;
        row.querySelector('.fr-name').textContent = food.name;
        row.addEventListener('click', () => openSheet(food));
        row.querySelector('.fr-del').addEventListener('click', e => {
            e.stopPropagation(); // don't open the quantity sheet
            deleteFood(food.id, food.name);
        });
        list.appendChild(row);
    });
}

// ---------- Log rendering ----------
function renderLog() {
    const list = el.loggedList;
    const n = state.log.length;
    el.loggedCount.textContent = n === 0 ? 'empty' : `${n} item${n > 1 ? 's' : ''}`;
    list.querySelectorAll('.log-row, .group-head').forEach(r => r.remove());
    el.emptyState.style.display = (n === 0 && state.groups.length === 0) ? '' : 'none';

    const makeRow = entry => {
        const row = document.createElement('div');
        row.className = entry.comment ? 'log-row comment' : 'log-row editable';
        if (entry.groupId) row.classList.add('in-group');
        row.dataset.id = entry.id;
        row.innerHTML = `
            <div class="lr-info">
                <div class="lr-name"></div>
                <div class="lr-meta"></div>
            </div>
            <div class="lr-kcal"></div>
            <button class="lr-del" aria-label="Remove">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
        `;
        if (entry.comment) {
            row.querySelector('.lr-name').textContent = entry.name;
            const hasMacros = (entry.kcal || 0) > 0 || (entry.protein || 0) > 0 || (entry.fat || 0) > 0 || (entry.carbs || 0) > 0;
            row.querySelector('.lr-meta').textContent = hasMacros
                ? `P ${fmt(entry.protein)} · F ${fmt(entry.fat)} · C ${fmt(entry.carbs)}`
                : 'comment';
            row.querySelector('.lr-kcal').textContent = (entry.kcal || 0) > 0 ? `${fmt(entry.kcal, 0)} kcal` : '';
            row.addEventListener('click', e => {
                if (suppressNextRowClick) { suppressNextRowClick = false; return; }
                if (e.target.closest('.lr-del')) return;
                openCommentModal(entry.id);
            });
        } else {
            row.querySelector('.lr-name').textContent = entry.name;
            row.querySelector('.lr-meta').textContent = `${fmt(entry.grams, 0)} g · P ${fmt(entry.protein)} · F ${fmt(entry.fat)} · C ${fmt(entry.carbs)}`;
            row.querySelector('.lr-kcal').textContent = `${fmt(entry.kcal, 0)} kcal`;
            row.addEventListener('click', e => {
                if (suppressNextRowClick) { suppressNextRowClick = false; return; }
                if (e.target.closest('.lr-del')) return;
                openEditSheet(entry.id);
            });
        }
        row.querySelector('.lr-del').addEventListener('click', () => removeLog(entry.id));
        row.addEventListener('pointerdown', e => startLogDrag(entry, row, e));
        return row;
    };

    // Group sections first (creation order), then ungrouped entries newest-first
    state.groups.forEach(group => {
        const entries = state.log.filter(i => i.groupId === group.id);
        const head = document.createElement('div');
        head.className = 'group-head' + (group.open ? ' open' : '');
        head.dataset.id = group.id;
        const t = entries.reduce((a, i) => ({
            kcal: a.kcal + i.kcal,
            protein: a.protein + i.protein,
            fat: a.fat + i.fat,
            carbs: a.carbs + i.carbs
        }), { kcal: 0, protein: 0, fat: 0, carbs: 0 });
        head.innerHTML = `
            <button class="gh-toggle" aria-label="Collapse group">
                <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <div class="gh-name"></div>
            <div class="gh-totals"></div>
            <button class="gh-del" aria-label="Remove group">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
        `;
        head.querySelector('.gh-name').textContent = group.name;
        head.querySelector('.gh-totals').textContent = entries.length
            ? `${fmt(t.kcal, 0)} kcal · P ${fmt(t.protein)} · F ${fmt(t.fat)} · C ${fmt(t.carbs)}`
            : 'empty';
        head.querySelector('.gh-toggle').addEventListener('click', () => {
            group.open = !group.open;
            saveState();
            renderLog();
        });
        head.querySelector('.gh-name').addEventListener('click', () => {
            const name = prompt('Group name', group.name);
            if (name == null) return;
            const trimmed = name.trim();
            if (!trimmed) { toast('Group name cannot be empty'); return; }
            group.name = trimmed;
            saveState();
            renderLog();
        });
        head.querySelector('.gh-del').addEventListener('click', () => removeGroup(group.id));
        list.appendChild(head);
        if (group.open) [...entries].reverse().forEach(entry => list.appendChild(makeRow(entry)));
    });

    // Ungrouped entries (also covers entries whose group no longer exists)
    [...state.log].reverse().forEach(entry => {
        if (entry.groupId && getGroup(entry.groupId)) return;
        list.appendChild(makeRow(entry));
    });
}

// ---------- Drag & drop: move logged entries into/out of groups ----------
// Pointer-based so it works on touch: start a drag by moving a log row
// sideways ~10px (vertical scroll stays native thanks to touch-action: pan-y).
let dragState = null;
let suppressNextRowClick = false;

function dragCleanup() {
    if (!dragState) return;
    document.querySelectorAll('.drag-target').forEach(n => n.classList.remove('drag-target'));
    if (dragState.row) dragState.row.classList.remove('dragging');
    if (dragState.moved) suppressNextRowClick = true;
    dragState = null;
}

function dragMove(x, y) {
    if (!dragState) return;
    if (!dragState.moved && Math.hypot(x - dragState.x0, y - dragState.y0) < 10) return;
    dragState.moved = true;
    dragState.row.classList.add('dragging');
    dragState.lx = x; dragState.ly = y;
    document.querySelectorAll('.drag-target').forEach(n => n.classList.remove('drag-target'));
    const over = document.elementFromPoint(x, y);
    const head = over && over.closest ? over.closest('.group-head') : null;
    if (head) head.classList.add('drag-target');
}

function dragDrop(x, y) {
    const s = dragState;
    if (!s) return;
    let head = null;
    if (s.moved) {
        const over = document.elementFromPoint(x, y);
        head = over && over.closest ? over.closest('.group-head') : null;
    }
    dragCleanup();
    if (!s.moved) return;
    const entry = state.log.find(i => i.id === s.id);
    if (!entry) return;
    if (head) {
        const g = state.groups.find(x => x.id === head.dataset.id);
        if (g && entry.groupId !== g.id) {
            entry.groupId = g.id;
            saveState(); renderLog();
            toast(entry.name + ' → ' + g.name);
        }
    } else if (entry.groupId) {
        delete entry.groupId;
        saveState(); renderLog();
        toast(entry.name + ' ungrouped');
    }
}

function startLogDrag(entry, row, e) {
    if (e.button != null && e.button !== 0) return;
    dragState = { id: entry.id, row, x0: e.clientX, y0: e.clientY, moved: false, lx: e.clientX, ly: e.clientY };
    const mv = ev => dragMove(ev.clientX, ev.clientY);
    const up = ev => {
        window.removeEventListener('pointermove', mv);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (ev.type === 'pointercancel') { dragCleanup(); return; } // browser took over (scroll) — no action
        dragDrop(ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
}

let commentEditId = null;

function openCommentModal(id) {
    commentEditId = id || null;
    const entry = id != null ? state.log.find(i => i.id === id) : null;
    el.commentTitle.textContent = entry ? 'Edit comment' : 'Add comment';
    el.commentName.value = entry ? entry.name : '';
    el.commentKcal.value = entry && entry.kcal > 0 ? entry.kcal : '';
    el.commentProtein.value = entry && entry.protein > 0 ? entry.protein : '';
    el.commentFat.value = entry && entry.fat > 0 ? entry.fat : '';
    el.commentCarbs.value = entry && entry.carbs > 0 ? entry.carbs : '';
    fillGroupSelect(entry ? (entry.groupId || '') : undefined, el.commentGroup);
    el.commentModal.classList.add('open');
    setTimeout(() => el.commentName.focus(), 380);
}

function closeCommentModal() {
    el.commentModal.classList.remove('open');
    commentEditId = null;
}

function saveComment() {
    const name = el.commentName.value.trim();
    if (!name) { toast('Enter a comment'); return; }
    const num = input => {
        const v = parseFloat(input.value);
        return (!isNaN(v) && v > 0) ? v : 0;
    };
    const data = {
        name,
        kcal: num(el.commentKcal),
        protein: num(el.commentProtein),
        fat: num(el.commentFat),
        carbs: num(el.commentCarbs)
    };
    if (commentEditId != null) {
        const entry = state.log.find(i => i.id === commentEditId);
        if (entry) {
            Object.assign(entry, data);
            entry.groupId = el.commentGroup.value || null;
            saveState();
            renderLog();
            updateTotals();
            toast('Comment updated');
        }
    } else {
        state.log.push({ id: uid(), comment: true, grams: 0, groupId: el.commentGroup.value || null, ...data });
        saveState();
        renderLog();
        updateTotals();
        toast('Comment added');
    }
    closeCommentModal();
}

function removeLog(id) {
    const row = el.loggedList.querySelector(`[data-id="${id}"]`);
    const done = () => {
        state.log = state.log.filter(i => i.id !== id);
        saveState();
        renderLog();
        updateTotals();
    };
    if (row) { row.classList.add('out'); setTimeout(done, 200); } else done();
}

// ---------- Totals / hero ----------
function updateTotals() {
    const t = computeTotals();
    el.totalKcal.textContent = fmt(t.kcal, 0);
    el.totalProtein.textContent = fmt(t.protein);
    el.totalFat.textContent = fmt(t.fat);
    el.totalCarbs.textContent = fmt(t.carbs);

    const goal = getGoal();
    if (goal && goal > 0) {
        const left = goal - t.kcal;
        el.balanceCard.style.display = '';
        if (left > 0) {
            el.balanceChip.className = 'balance-chip deficit';
            el.balanceValue.textContent = fmt(left, 0);
            el.balanceLabel.textContent = `kcal left · target ${fmt(goal, 0)}`;
        } else if (left < 0) {
            el.balanceChip.className = 'balance-chip surplus';
            el.balanceValue.textContent = `+${fmt(-left, 0)}`;
            el.balanceLabel.textContent = `over target ${fmt(goal, 0)}`;
        } else {
            el.balanceChip.className = 'balance-chip even';
            el.balanceValue.textContent = '0';
            el.balanceLabel.textContent = 'at target';
        }
    } else {
        el.balanceCard.style.display = 'none';
    }

    const kp = t.protein * 4, kf = t.fat * 9, kc = t.carbs * 4;
    const sum = kp + kf + kc;
    if (sum > 0) {
        el.macroBar.style.display = 'flex';
        const pPct = kp / sum * 100, fPct = kf / sum * 100, cPct = kc / sum * 100;
        el.proteinSegment.style.width = pPct + '%';
        el.fatSegment.style.width = fPct + '%';
        el.carbsSegment.style.width = cPct + '%';
        el.proteinPct.textContent = Math.round(pPct) + '%';
        el.fatPct.textContent = Math.round(fPct) + '%';
        el.carbsPct.textContent = Math.round(cPct) + '%';
    } else {
        el.macroBar.style.display = 'none';
        el.proteinPct.textContent = '0%';
        el.fatPct.textContent = '0%';
        el.carbsPct.textContent = '0%';
    }

    updateTotalGoal(); // "today (not saved yet)" line follows the live log
}
// ---------- Quantity sheet ----------
let sheetFood = null;
let sheetEditId = null; // when set, the sheet edits an existing log entry

function openSheet(food) {
    sheetFood = food;
    sheetEditId = null;
    fillGroupSelect(); // defaults to the group of the most recent entry
    el.modalFoodName.textContent = food.name;
    el.modalFoodMacros.textContent = `Per 100 g — ${food.kcal} kcal · P ${fmt(food.protein)} · F ${fmt(food.fat)} · C ${fmt(food.carbs)}`;
    el.quantityInput.value = 100;

    el.quickAmounts.innerHTML = '';
    [30, 50, 100, 150, 200, 250].forEach(a => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.textContent = a + ' g';
        b.addEventListener('click', () => { el.quantityInput.value = a; updatePreview(); });
        el.quickAmounts.appendChild(b);
    });

    updatePreview();
    el.quantityModal.classList.add('open');
    setTimeout(() => el.quantityInput.select(), 380);
}

// Tap an already-logged food to change its grams. Per-100 g values are
// derived from the entry itself (macros scale linearly with grams).
function openEditSheet(id) {
    const entry = state.log.find(i => i.id === id);
    if (!entry || entry.comment) return;
    const g = entry.grams || 0;
    if (g <= 0) return;
    sheetEditId = id;
    fillGroupSelect(entry.groupId || '');
    const f = 100 / g;
    sheetFood = {
        name: entry.name,
        kcal: (entry.kcal || 0) * f,
        protein: (entry.protein || 0) * f,
        fat: (entry.fat || 0) * f,
        carbs: (entry.carbs || 0) * f
    };
    sheetEditId = id;
    el.modalFoodName.textContent = entry.name;
    el.modalFoodMacros.textContent = `Per 100 g — ${fmt(sheetFood.kcal, 0)} kcal · P ${fmt(sheetFood.protein)} · F ${fmt(sheetFood.fat)} · C ${fmt(sheetFood.carbs)}`;
    el.quantityInput.value = g;

    el.quickAmounts.innerHTML = '';
    [30, 50, 100, 150, 200, 250].forEach(a => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.textContent = a + ' g';
        b.addEventListener('click', () => { el.quantityInput.value = a; updatePreview(); });
        el.quickAmounts.appendChild(b);
    });

    updatePreview();
    el.quantityModal.classList.add('open');
    setTimeout(() => el.quantityInput.select(), 380);
}

function closeSheet() {
    el.quantityModal.classList.remove('open');
    sheetFood = null;
    sheetEditId = null;
}

function updatePreview() {
    if (!sheetFood) return;
    const g = parseFloat(el.quantityInput.value) || 0;
    const f = g / 100;
    el.previewKcal.textContent = fmt(sheetFood.kcal * f, 0);
    el.previewProtein.textContent = fmt(sheetFood.protein * f) + 'g';
    el.previewFat.textContent = fmt(sheetFood.fat * f) + 'g';
    el.previewCarbs.textContent = fmt(sheetFood.carbs * f) + 'g';
}

function confirmSheet() {
    if (!sheetFood) return;
    const g = parseFloat(el.quantityInput.value);
    if (!g || g <= 0) { toast('Enter a valid amount'); return; }
    const f = g / 100;

    if (sheetEditId != null) {
        // Edit mode: update the existing entry in place
        const entry = state.log.find(i => i.id === sheetEditId);
        if (entry) {
            entry.grams = g;
            entry.kcal = sheetFood.kcal * f;
            entry.protein = sheetFood.protein * f;
            entry.fat = sheetFood.fat * f;
            entry.carbs = sheetFood.carbs * f;
            entry.groupId = el.qtyGroup.value || null;
            saveState();
            renderLog();
            updateTotals();
            toast(`Updated · ${fmt(g, 0)} g · ${entry.name}`);
        }
    } else {
        state.log.push({
            id: uid(),
            name: sheetFood.name,
            grams: g,
            kcal: sheetFood.kcal * f,
            protein: sheetFood.protein * f,
            fat: sheetFood.fat * f,
            carbs: sheetFood.carbs * f,
            groupId: el.qtyGroup.value || null
        });
        saveState();
        renderLog();
        updateTotals();
        toast(`Added ${fmt(g, 0)} g · ${sheetFood.name}`);
    }
    closeSheet();
}

// ---------- Custom food form ----------

function showForm() {
    el.customFoodForm.style.display = '';
    el.addCustomBtn.textContent = '✕ Close';
    el.customName.focus();
}

function hideForm() {
    el.customFoodForm.style.display = 'none';
    el.customFoodForm.reset();
    el.addCustomBtn.textContent = '＋ New food';
}

function submitForm(e) {
    e.preventDefault();
    const name = el.customName.value.trim();
    const kcal = parseFloat(el.customKcal.value);
    const protein = parseFloat(el.customProtein.value) || 0;
    const fat = parseFloat(el.customFat.value) || 0;
    const carbs = parseFloat(el.customCarbs.value) || 0;

    if (!name) { toast('Enter a food name'); return; }
    if (isNaN(kcal) || kcal < 0) { toast('Enter kcal per 100 g'); return; }
    if (state.foods.some(f => f.name.toLowerCase() === name.toLowerCase())) {
        toast('Already in your database'); return;
    }

    state.foods.push({ id: uid(), name, kcal, protein, fat, carbs });
    saveState();
    hideForm();
    el.searchInput.value = '';
    el.searchClear.classList.remove('show');
    renderFoods();
    toast(`Saved “${name}” to database`);
    // Fire-and-forget cloud push — UI is already updated from localStorage
    pushFood(state.foods[state.foods.length - 1]);
}
// ---------- Supabase cloud sync ----------
// Storage: foods live in localStorage (instant render) and are mirrored
// to a Supabase 'foods' table. Pull = merge (cloud wins by id), then any
// local-only foods are pushed up. New foods push immediately on save.
const CFG_KEY = 'kcal-supabase-cfg';
let sb = null;
let syncBusy = false;

function loadCfg() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch (e) { return null; }
}

function saveCfg(cfg) {
    try {
        if (cfg) localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
        else localStorage.removeItem(CFG_KEY);
    } catch (e) {}
}

function getClient() {
    if (sb) return sb;
    const cfg = loadCfg();
    if (!cfg || !cfg.url || !cfg.key) return null;
    try { sb = supabase.createClient(cfg.url, cfg.key); } catch (e) { return null; }
    return sb;
}

function setSyncStatus(cls, text) {
    if (el.syncDot) {
        el.syncDot.className = 'sync-dot ' + cls;
        el.syncDot.title = text || '';
    }
    if (el.cloudBtn) el.cloudBtn.classList.toggle('on', cls === 'ok');
}

async function syncPull() {
    const client = getClient();
    if (!client) { setSyncStatus('off', 'Cloud not configured — tap the cloud icon'); return; }
    if (syncBusy) return;
    syncBusy = true;
    setSyncStatus('busy', 'Syncing…');
    try {
        const { data, error } = await client
            .from('foods')
            .select('id,name,kcal,protein,fat,carbs')
            .order('created_at', { ascending: true });
        if (error) throw error;

        const cloud = (data || []).map(r => ({
            id: r.id, name: r.name,
            kcal: +r.kcal, protein: +r.protein, fat: +r.fat, carbs: +r.carbs
        }));
        const cloudIds = new Set(cloud.map(f => f.id));

        // Merge: cloud is source of truth; keep local-only foods and push them up
        const localOnly = state.foods.filter(f => !cloudIds.has(f.id));
        state.foods = [...cloud, ...localOnly];
        saveState();
        renderFoods();

        if (localOnly.length) {
            const { error: err2 } = await client.from('foods').insert(
                localOnly.map(f => ({ id: f.id, name: f.name, kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs }))
            );
            if (err2) throw err2;
            toast(`Uploaded ${localOnly.length} food${localOnly.length > 1 ? 's' : ''} to cloud`);
        }
        setSyncStatus('ok', `Synced · ${state.foods.length} foods`);
    } catch (e) {
        console.warn('syncPull failed:', e);
        setSyncStatus('err', 'Sync failed — check URL/key/table');
    } finally {
        syncBusy = false;
    }
}

async function pushFood(food) {
    const client = getClient();
    if (!client) return;
    setSyncStatus('busy', 'Uploading…');
    try {
        const { error } = await client.from('foods').insert({
            id: food.id, name: food.name,
            kcal: food.kcal, protein: food.protein, fat: food.fat, carbs: food.carbs
        });
        if (error) throw error;
        setSyncStatus('ok', 'Synced');
    } catch (e) {
        console.warn('pushFood failed:', e);
        setSyncStatus('err', 'Upload failed — will retry on next sync');
    }
}

// ---------- Delete food (local + cloud) ----------
async function pushDelete(id) {
    const client = getClient();
    if (!client) return;
    setSyncStatus('busy', 'Deleting…');
    try {
        const { error } = await client.from('foods').delete().eq('id', id);
        if (error) throw error;
        setSyncStatus('ok', 'Synced');
    } catch (e) {
        console.warn('pushDelete failed:', e);
        setSyncStatus('err', 'Cloud delete failed — will re-appear on next sync');
    }
}

function deleteFood(id, name) {
    if (!confirm(`Delete “${name}” from your food database?\nIt will also be removed from the cloud.`)) return;
    state.foods = state.foods.filter(f => f.id !== id);
    // Also drop any logged entries of this food from today's log
    state.log = state.log.filter(i => i.name.toLowerCase() !== (name || '').toLowerCase());
    saveState();
    renderFoods();
    renderLog();
    updateTotals();
    toast(`Deleted “${name}”`);
    pushDelete(id);
}

// ---------- Day state sync (TDEE + log) ----------
// Single 'day' row in Supabase. Newest updated_at wins. Local edits push
// (debounced, only when content actually changed); pulls adopt newer cloud
// state. Reset clears local AND cloud, so every device clears together.
let dayPushTimer = null;
let lastDaySig = null;
let suppressDayPush = false;

function getTdee() {
    const b = state.bmr || 0;
    const a = state.activity || 0;
    if (b <= 0 && a <= 0) return null;
    return b + a;
}

function getGoal() {
    const tdee = getTdee();
    if (tdee == null) return null;
    return tdee - (state.deficit || 0);
}

function daySig() {
    return JSON.stringify([state.bmr, state.activity, state.deficit, state.weight, state.totalDeficitGoal, state.log, state.groups]);
}

function scheduleDayPush() {
    const client = getClient();
    if (!client || suppressDayPush) return;
    const sig = daySig();
    if (sig === lastDaySig) return; // nothing changed since last push
    clearTimeout(dayPushTimer);
    dayPushTimer = setTimeout(() => pushDay(sig), 800);
}


// The groups column is OPTIONAL: databases created before grouping don't have
// it. We try to send groups; if the column is missing we remember that (per
// session) and keep pushing without it — groups just stay on this device.
let dayNoGroupsColumn = false;
let dayNoExtraColumns = false; // older schema without weight / total_deficit

async function pushDay(sig) {
    const client = getClient();
    if (!client) return;
    try {
        const ts = new Date().toISOString();
        const row = {
            id: 'day', bmr: state.bmr, activity: state.activity,
            deficit: state.deficit, log: state.log, updated_at: ts
        };
        if (!dayNoGroupsColumn) row.groups = state.groups;
        if (!dayNoExtraColumns) {
            row.weight = state.weight;
            row.total_deficit = state.totalDeficitGoal || 0;
        }
        const { error } = await client.from('day').upsert(row);
        if (error && !dayNoGroupsColumn && /groups/i.test(error.message || '')) {
            // Older schema without the groups column — retry without it
            dayNoGroupsColumn = true;
            delete row.groups;
            const { error: e2 } = await client.from('day').upsert(row);
            if (e2) throw e2;
        } else if (error && !dayNoExtraColumns && /weight|total_deficit/i.test(error.message || '')) {
            // Older schema without the weight / total_deficit columns — retry without them
            dayNoExtraColumns = true;
            delete row.weight;
            delete row.total_deficit;
            const { error: e3 } = await client.from('day').upsert(row);
            if (e3) throw e3;
        } else if (error) {
            throw error;
        }
        lastDaySig = sig;
        state.daySavedAt = Date.parse(ts);
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    } catch (e) {
        console.warn('day push failed:', e);
        daySyncFailed('Day sync failed — re-run supabase.sql (day table)');
    }
}

// Show the failure once per session instead of spamming toasts
let daySyncFailedShown = false;
function daySyncFailed(msg) {
    if (daySyncFailedShown) return;
    daySyncFailedShown = true;
    toast(msg);
    setSyncStatus('err', msg);
}

async function pullDay() {
    const client = getClient();
    if (!client) return;
    try {
        const { data, error } = await client.from('day').select('*').eq('id', 'day').maybeSingle();
        if (error) throw error;

        if (!data) {
            // First ever sync: seed the cloud with whatever is on this device
            lastDaySig = null;
            scheduleDayPush();
            return;
        }

        const cloudTs = Date.parse(data.updated_at) || 0;
        const localTs = state.daySavedAt || 0;

        if (cloudTs > localTs) {
            // Cloud is newer → adopt it (skip the echo push)
            suppressDayPush = true;
            state.bmr = data.bmr == null ? null : +data.bmr;
            state.activity = data.activity == null ? 0 : +data.activity;
            state.deficit = data.deficit == null ? 0 : +data.deficit;
            // Only adopt the new permanent fields when the columns exist
            if (data.weight !== undefined) state.weight = data.weight == null ? null : +data.weight;
            if (data.total_deficit !== undefined) state.totalDeficitGoal = data.total_deficit == null ? 0 : +data.total_deficit;
            state.log = Array.isArray(data.log) ? data.log : [];
            // Only adopt groups when the column exists — a schema without it must not wipe local groups
            if (Array.isArray(data.groups)) state.groups = data.groups;
            state.daySavedAt = cloudTs;
            lastDaySig = daySig();
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
            suppressDayPush = false;
            if (el.bmrInput) el.bmrInput.value = state.bmr || '';
            if (el.activityInput) el.activityInput.value = state.activity || '';
            if (el.deficitInput) el.deficitInput.value = state.deficit || '';
            if (el.weightInput) el.weightInput.value = state.weight || '';
            if (el.totalDeficitInput) el.totalDeficitInput.value = state.totalDeficitGoal || '';
            renderLog();
            updateTotals();
            if (state.log.length) toast('Day loaded from cloud');
        } else if (localTs > cloudTs) {
            // Local is newer → push it up
            lastDaySig = null;
            scheduleDayPush();
        }
    } catch (e) {
        console.warn('pullDay failed:', e);
        daySyncFailed('Day sync failed — re-run supabase.sql (day table)');
    }
}

// Re-sync when the user returns to the app (another device may have changed
// things while this page was in the background). Throttled to once per 30s.
let lastDayPull = 0;
function refreshDayOnFocus() {
    const now = Date.now();
    if (now - lastDayPull < 30000) return;
    lastDayPull = now;
    pullDay();
}

// Flush any pending debounced push immediately (app going to background /
// being closed right after an edit would otherwise lose the change).
function flushDayPush() {
    if (!dayPushTimer) return;
    clearTimeout(dayPushTimer);
    dayPushTimer = null;
    const sig = daySig();
    if (sig !== lastDaySig) pushDay(sig);
}

function openSettings() {
    const cfg = loadCfg();
    el.supaUrl.value = cfg?.url || '';
    el.supaKey.value = cfg?.key || '';
    el.settingsModal.classList.add('open');
}

function closeSettings() {
    el.settingsModal.classList.remove('open');
}

async function saveSettings() {
    const url = el.supaUrl.value.trim().replace(/\/+$/, '');
    const key = el.supaKey.value.trim();
    if (!/^https:\/\/.+\.supabase\.co$/.test(url)) { toast('Enter a valid *.supabase.co URL'); return; }
    if (key.length < 30) { toast('Enter your anon public key'); return; }
    saveCfg({ url, key });
    sb = null;
    closeSettings();
    toast('Cloud connected');
    syncPull();
    pullDay(); // also adopt/push today's log + inputs
}

function disconnectCloud() {
    saveCfg(null);
    sb = null;
    setSyncStatus('off', 'Cloud not configured');
    closeSettings();
    toast('Cloud disconnected — foods stay in localStorage');
}

function resetDay() {
    if (state.log.length === 0 && !state.activity) { toast('Nothing to reset'); return; }
    if (!confirm('Clear today\'s log and Activity?\nYour food database and BMR are kept.\nThe day is saved to History first.\nThis clears on ALL synced devices.')) return;
    archiveDay(); // keep a copy in history before wiping
    state.log = [];
    state.groups = [];
    state.activity = 0; // BMR stays untouched
    lastDaySig = null;          // force the empty-day push to the cloud
    state.daySavedAt = Date.now();
    saveState();
    el.activityInput.value = '';
    renderLog();
    updateTotals();
    toast('Day reset — cleared on all devices');
}

// ---------- Events ----------
function wireEvents() {
    el.bmrInput.addEventListener('input', () => {
        const v = parseFloat(el.bmrInput.value);
        state.bmr = (!isNaN(v) && v > 0) ? v : null;
        saveState();
        updateTotals();
    });

    el.activityInput.addEventListener('input', () => {
        const v = parseFloat(el.activityInput.value);
        state.activity = (!isNaN(v) && v > 0) ? v : 0;
        saveState();
        updateTotals();
    });

    el.deficitInput.addEventListener('input', () => {
        const v = parseFloat(el.deficitInput.value);
        state.deficit = (!isNaN(v) && v > 0) ? v : 0;
        saveState();
        updateTotals();
    });

    el.weightInput.addEventListener('input', () => {
        const v = parseFloat(el.weightInput.value);
        state.weight = (!isNaN(v) && v > 0) ? v : null;
        saveState();
        updateTotalGoal(); // BF% depends on body weight
    });

    el.totalDeficitInput.addEventListener('input', () => {
        const v = parseFloat(el.totalDeficitInput.value);
        state.totalDeficitGoal = (!isNaN(v) && v > 0) ? v : 0;
        saveState();
        updateTotalGoal();
    });

    el.addCommentBtn.addEventListener('click', () => openCommentModal());
    el.addGroupBtn.addEventListener('click', () => {
        const name = prompt('New group name');
        if (name == null) return;
        const trimmed = name.trim();
        if (!trimmed) { toast('Group name cannot be empty'); return; }
        ensureGroup(trimmed);
        saveState();
        renderLog();
        toast('Group added');
    });

    // "＋ New group…" option inside the quantity sheet group select
    el.qtyGroup.addEventListener('change', () => {
        if (el.qtyGroup.value !== '__new') return;
        const name = prompt('New group name');
        if (name == null || !name.trim()) { fillGroupSelect(); return; }
        const g = ensureGroup(name);
        saveState();
        renderLog();
        fillGroupSelect(g.id);
    });

    // Comment sheet
    el.commentCancel.addEventListener('click', closeCommentModal);
    el.commentSave.addEventListener('click', saveComment);
    el.commentModal.addEventListener('click', e => { if (e.target === el.commentModal) closeCommentModal(); });
    el.commentName.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveComment(); } });

    el.searchInput.addEventListener('input', () => {
        el.searchClear.classList.toggle('show', el.searchInput.value.length > 0);
        renderFoods();
    });

    el.searchClear.addEventListener('click', () => {
        el.searchInput.value = '';
        el.searchClear.classList.remove('show');
        renderFoods();
        el.searchInput.focus();
    });

    el.addCustomBtn.addEventListener('click', () => {
        el.customFoodForm.style.display === 'none' ? showForm() : hideForm();
    });
    el.cancelCustom.addEventListener('click', hideForm);
    el.customFoodForm.addEventListener('submit', submitForm);

    // Collapsible "Foods" database panel
    el.dbToggle.addEventListener('click', () => {
        state.dbOpen = !state.dbOpen;
        el.dbBody.classList.toggle('open', state.dbOpen);
        el.dbToggle.setAttribute('aria-expanded', String(state.dbOpen));
        saveState();
    });

    // Decimal inputs: allow "0.3" style entry regardless of keyboard locale
    [el.customKcal, el.customProtein, el.customFat, el.customCarbs,
     el.bmrInput, el.activityInput, el.deficitInput, el.quantityInput, el.weightInput, el.totalDeficitInput,
     el.commentKcal, el.commentProtein, el.commentFat, el.commentCarbs
    ].forEach(sanitizeDecimalInput);

    // Cloud sync settings
    el.cloudBtn.addEventListener('click', openSettings);
    el.settingsCancel.addEventListener('click', closeSettings);
    el.supaSave.addEventListener('click', saveSettings);
    el.supaDisconnect.addEventListener('click', disconnectCloud);
    el.settingsModal.addEventListener('click', e => { if (e.target === el.settingsModal) closeSettings(); });

    // Sheet
    el.modalCancel.addEventListener('click', closeSheet);
    el.modalConfirm.addEventListener('click', confirmSheet);
    el.quantityModal.addEventListener('click', e => { if (e.target === el.quantityModal) closeSheet(); });
    el.quantityInput.addEventListener('input', updatePreview);
    el.qtyMinus.addEventListener('click', () => {
        el.quantityInput.value = Math.max(1, (parseFloat(el.quantityInput.value) || 0) - 10);
        updatePreview();
    });
    el.qtyPlus.addEventListener('click', () => {
        el.quantityInput.value = Math.min(5000, (parseFloat(el.quantityInput.value) || 0) + 10);
        updatePreview();
    });
    el.quantityInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); confirmSheet(); }
    });

    el.resetBtn.addEventListener('click', resetDay);

    // History panel (collapsible)
    el.historyToggle.addEventListener('click', () => {
        state.historyOpen = !state.historyOpen;
        el.historyBody.classList.toggle('open', state.historyOpen);
        el.historyToggle.setAttribute('aria-expanded', String(state.historyOpen));
        saveState();
    });

    // AI voice module — inline panel next to the Foods panel
    el.aiBtn.addEventListener('click', toggleAiPanel);
    el.aiToggle.addEventListener('click', toggleAiPanel);
    el.aiMic.addEventListener('click', toggleAiListening);
    el.aiSend.addEventListener('click', sendAiText);
    el.aiTextInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); sendAiText(); }
    });
    el.aiSettingsToggle.addEventListener('click', () => {
        const show = el.aiSettings.style.display === 'none';
        el.aiSettings.style.display = show ? '' : 'none';
        el.aiSettingsToggle.textContent = show ? 'Hide settings' : 'AI settings';
        if (show) {
            fillAiSettings();
            // Model lists come from OpenRouter's public catalogue; the server
            // info tells us which model the deployment's env vars provide.
            loadAiModelLists();
            fetchAiServerInfo().then(renderAiServerNote);
        }
    });
    el.aiSettingsSave.addEventListener('click', saveAiCfgFromInputs);
    el.aiAudioEnabled.addEventListener('change', syncAiAudioField);
    el.aiPromptDefault.addEventListener('click', () => {
        el.aiSystemPrompt.value = aiSystemPrompt();
        toast('Built-in prompt loaded — press Save to keep it');
    });
    el.aiPromptClear.addEventListener('click', () => {
        el.aiSystemPrompt.value = '';
        toast('Prompt cleared — press Save to use the built-in one');
    });
    // The voice language is saved on change (it only affects browser STT).
    el.aiLang.addEventListener('change', () => {
        const cfg = loadAiCfg();
        cfg.lang = el.aiLang.value || '';
        saveAiCfg(cfg);
        toast('Voice language saved');
    });

    // Cross-device sync: adopt cloud changes when the app regains focus,
    // and never lose a pending push when it loses focus / is closed.
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) flushDayPush();
        else refreshDayOnFocus();
    });
    window.addEventListener('pagehide', flushDayPush);
    window.addEventListener('beforeunload', flushDayPush);

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            if (el.quantityModal.classList.contains('open')) closeSheet();
            if (el.commentModal.classList.contains('open')) closeCommentModal();
            if (state.aiOpen) toggleAiPanel();
        }
    });
}

// ---------- Init ----------
function init() {
    cacheElements();
    loadState();
    if (state.bmr) el.bmrInput.value = state.bmr;
    if (state.activity) el.activityInput.value = state.activity;
    if (state.deficit) el.deficitInput.value = state.deficit;
    if (state.weight) el.weightInput.value = state.weight;
    if (state.totalDeficitGoal) el.totalDeficitInput.value = state.totalDeficitGoal;
    // Apply saved collapsed/expanded state of the Foods panel
    el.dbBody.classList.toggle('open', state.dbOpen !== false);
    el.dbToggle.setAttribute('aria-expanded', String(state.dbOpen !== false));
    // Apply saved collapsed/expanded state of the AI chat panel
    state.aiOpen = state.aiOpen !== false;
    el.aiBody.classList.toggle('open', state.aiOpen);
    el.aiToggle.setAttribute('aria-expanded', String(state.aiOpen));
    renderFoods();
    renderLog();
    updateTotals();
    // Apply saved collapsed/expanded state of the History panel
    el.historyBody.classList.toggle('open', !!state.historyOpen);
    el.historyToggle.setAttribute('aria-expanded', String(!!state.historyOpen));
    renderHistory();
    wireEvents();
    // Learn the deployment's default model(s) so audio mode can resolve an env
    // default before the settings sheet is ever opened.
    fetchAiServerInfo();
    // Instant localStorage render is done above — now refresh from cloud in
    // the background (no spinner, no blocking; list is already visible).
    syncPull();     // foods database
    pullDay();      // TDEE + today's log
    pullHistory();  // archived days
}

document.addEventListener('DOMContentLoaded', init);

/* ==========================================
   AI voice module — Web Speech API (STT) +
   OpenRouter chat completions (JSON actions)
   ========================================== */
const AI_CFG_KEY = 'kcal-ai-cfg';
const AI_DEFAULT_MODEL = 'openai/gpt-4o-mini';
// Used when the model list can't be fetched from OpenRouter (offline / blocked).
const AI_FALLBACK_TEXT_MODELS = ['openai/gpt-4o-mini', 'openai/gpt-4.1-mini', 'anthropic/claude-3.5-haiku',
    'google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct'];
const AI_FALLBACK_AUDIO_MODELS = ['google/gemini-2.5-flash', 'google/gemini-2.0-flash-001', 'openai/gpt-4o-audio-preview'];
let aiRecognition = null;   // active SpeechRecognition instance
let aiListening = false;
let aiBusy = false;

// Config shape (localStorage 'kcal-ai-cfg'):
//   lang: 'ru-RU' | ''              — browser speech-recognition language
//   model: 'openai/gpt-4o-mini' | '' — text model; '' = server env default
//   audioEnabled: bool               — voice goes to an audio model as real audio
//   audioModel: 'google/…' | ''      — audio model; '' = server env default
//   systemPrompt: '' | 'custom…'     — '' = built-in prompt
//   key: 'sk-or-…'                   — legacy, only for the no-server fallback
function loadAiCfg() {
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem(AI_CFG_KEY)) || null; } catch (e) { cfg = null; }
    if (!cfg || typeof cfg !== 'object') cfg = {};
    // Optional fallback to an env.js written at build time, if one exists.
    const env = (typeof window !== 'undefined' && window.ENV) || {};
    if (!cfg.key && env.OPENROUTER_API_KEY) cfg.key = env.OPENROUTER_API_KEY;
    if (!cfg.model && env.OPENROUTER_MODEL) cfg.model = env.OPENROUTER_MODEL;
    return cfg;
}

function saveAiCfg(cfg) {
    try { localStorage.setItem(AI_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
}

// ---- Server info (what the Vercel env vars provide) ----
let aiServerInfo = null; // { hasKey, defaultModel, defaultAudioModel } | null
async function fetchAiServerInfo() {
    try {
        const r = await fetch('/api/ai', { method: 'GET' });
        if (!r.ok) { aiServerInfo = null; return null; }
        const info = await r.json();
        aiServerInfo = (info && typeof info === 'object') ? info : null;
    } catch (e) { aiServerInfo = null; }
    return aiServerInfo;
}

function saveAiCfgFromInputs() {
    const cfg = loadAiCfg();
    cfg.lang = el.aiLang.value || '';
    cfg.model = el.aiModel.value.trim();
    cfg.audioEnabled = !!el.aiAudioEnabled.checked;
    cfg.audioModel = el.aiAudioModel.value.trim();
    cfg.systemPrompt = el.aiSystemPrompt.value.trim();
    saveAiCfg(cfg);
    if (cfg.audioEnabled && !aiAudioModel()) toast('Pick an audio model — voice needs an audio-capable model');
    else toast('AI settings saved');
    if (!aiListening && !aiRec && !aiBusy) el.aiStatus.textContent = aiIdleHint();
}

// ---- Model lists from OpenRouter's public catalogue ----
let aiModelsLoading = null;
function fillAiDatalist(dl, models) {
    if (!dl) return;
    dl.textContent = '';
    models.slice(0, 500).forEach(m => {
        const o = document.createElement('option');
        o.value = m.id;
        if (m.name && m.name !== m.id) o.label = m.name;
        dl.appendChild(o);
    });
}
function loadAiModelLists() {
    if (aiModelsLoading) return aiModelsLoading;
    aiModelsLoading = (async () => {
        let text = [], audio = [];
        try {
            const r = await fetch('https://openrouter.ai/api/v1/models');
            if (r.ok) {
                const j = await r.json();
                (Array.isArray(j.data) ? j.data : []).forEach(m => {
                    if (!m || !m.id) return;
                    const entry = { id: m.id, name: m.name || '' };
                    text.push(entry);
                    const mods = (m.architecture && m.architecture.input_modalities) || [];
                    if (Array.isArray(mods) && mods.includes('audio')) audio.push(entry);
                });
            }
        } catch (e) { /* offline / blocked — fall back to the static suggestions */ }
        if (!text.length) text = AI_FALLBACK_TEXT_MODELS.map(id => ({ id, name: '' }));
        if (!audio.length) audio = AI_FALLBACK_AUDIO_MODELS.map(id => ({ id, name: '' }));
        fillAiDatalist(el.aiModelList, text);
        fillAiDatalist(el.aiAudioModelList, audio);
    })();
    return aiModelsLoading;
}

// ---- Settings sheet helpers ----
function aiAudioModeOn() {
    return !!loadAiCfg().audioEnabled;
}
// Audio model: UI value → server env default → '' (nothing usable).
function aiAudioModel() {
    const cfg = loadAiCfg();
    return (cfg.audioModel || '').trim() || ((aiServerInfo && aiServerInfo.defaultAudioModel) || '').trim();
}

function syncAiAudioField() {
    if (!el.aiAudioWrap) return;
    el.aiAudioWrap.style.display = el.aiAudioEnabled.checked ? '' : 'none';
}

function fillAiSettings() {
    const cfg = loadAiCfg();
    el.aiLang.value = cfg.lang || '';
    el.aiModel.value = cfg.model || '';
    el.aiAudioEnabled.checked = !!cfg.audioEnabled;
    el.aiAudioModel.value = cfg.audioModel || '';
    el.aiSystemPrompt.value = cfg.systemPrompt || '';
    syncAiAudioField();
    renderAiServerNote();
}

function renderAiServerNote() {
    if (!el.aiModelNote) return;
    const note = el.aiModelNote;
    note.textContent = '';
    const line = (label, value) => {
        const d = document.createElement('div');
        if (value) { const b = document.createElement('b'); b.textContent = value; d.append(label, b); }
        else d.textContent = label;
        note.appendChild(d);
    };
    const info = aiServerInfo;
    if (info && info.defaultModel) line('Server default (Vercel env OPENROUTER_MODEL): ', info.defaultModel);
    else line('Server default unknown — the AI proxy only runs on the deployed site.');
    if (info && info.defaultAudioModel) line('Audio default (env OPENROUTER_AUDIO_MODEL): ', info.defaultAudioModel);
    if (info && info.hasKey === false) line('⚠️ No OPENROUTER_API_KEY on the server — AI calls will fail.');
    line('Leave a field empty to use the server default.');
}

// Idle hint shown under the mic — names the model when audio mode is on.
function aiIdleHint() {
    if (aiAudioModeOn()) {
        const m = aiAudioModel();
        return m ? `Tap the mic — voice goes to ${m} as audio` : 'Pick an audio model in AI settings';
    }
    return 'Tap the mic and speak';
}

// Fill the AI panel UI (examples chips, language, reset status).
// Called when the panel is opened (topbar mic button or after a day reset).
function openAiPanel() {
    el.aiStatus.textContent = aiIdleHint();
    el.aiStatus.className = 'ai-status';
    el.aiTranscript.textContent = '';
    el.aiTextInput.value = '';
    el.aiLang.value = loadAiCfg().lang || '';
    // Warm the server-info cache so audio mode can resolve an env default.
    fetchAiServerInfo();
    if (!el.aiExamples.childElementCount) {
        ['150 g chicken breast', 'breakfast: 2 eggs, 60 g oatmeal, 200 ml milk, one banana, coffee with milk',
     'set BMR to 1750', 'remove the coffee', 'add a comment cheat meal, about 1200 kcal',
     'add peanut butter, 590 kcal per 100 g'
    ].forEach(t => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip';
            b.textContent = t;
            b.addEventListener('click', () => { el.aiTextInput.value = t; sendAiText(); });
            el.aiExamples.appendChild(b);
        });
    }
    state.aiOpen = true;
    el.aiBody.classList.add('open');
    el.aiToggle.setAttribute('aria-expanded', 'true');
    saveState();
    el.aiPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function toggleAiPanel() {
    state.aiOpen ? (state.aiOpen = false, stopAiListening())
                 : openAiPanel();
    el.aiBody.classList.toggle('open', !!state.aiOpen);
    el.aiToggle.setAttribute('aria-expanded', String(!!state.aiOpen));
    saveState();
}

function sendAiText() {
    const text = el.aiTextInput.value.trim();
    if (!text || aiBusy) return;
    el.aiTextInput.value = '';
    el.aiTranscript.textContent = text;
    runAiCommand(text);
}

function aiSetStatus(msg, cls) {
    el.aiStatus.textContent = msg;
    el.aiStatus.className = cls ? 'ai-status ' + cls : 'ai-status';
}

// ---------- Speech recognition (browser STT) ----------
let aiSilenceTimer = null; // auto-send after this much silence while dictating
let aiBuffer = '';         // finalized text so far

// Voice recognition language: user-selected in AI settings, else the browser's
// locale. The transcript goes to OpenRouter, which replies in the user's language.
function getAiLang() {
    const cfg = loadAiCfg();
    return (cfg && cfg.lang) || navigator.language || 'en-US';
}

function getRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const rec = new SR();
    rec.lang = getAiLang();
    rec.interimResults = true;
    // continuous mode: allows dictating many foods in one session (e.g. 20+ items).
    // Browser engines cap a single recognition session (~60 s in Chrome) but the
    // silence auto-send below normally fires well before that. Chrome also
    // auto-restarts stopped sessions, which onend handling covers.
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onresult = e => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
            const t = e.results[i][0].transcript;
            if (e.results[i].isFinal) {
                aiBuffer += (aiBuffer ? ' ' : '') + t.trim();
            } else {
                interim += t;
            }
        }
        el.aiTranscript.textContent = (aiBuffer + (interim ? (aiBuffer ? ' ' : '') + interim : '')).trim();
        // Reset the send timer on ANY speech activity (interim included). Chrome
        // finalizes phrases late, so resetting only on finals could fire
        // mid-sentence while the user is still talking. The command is only sent
        // once the user has been quiet for 3 s (or taps the mic).
        scheduleAiSilenceSend();
    };
    rec.onerror = e => {
        // 'no-speech' and 'network' happen during normal pauses / engine hiccups —
        // never kill the session for them; onend keeps it alive.
        if (e.error === 'aborted' || e.error === 'no-speech' || e.error === 'network') return;
        stopAiListening();
        const msg = e.error === 'not-allowed'
            ? 'Microphone blocked — allow it in browser settings'
            : `Voice input error: ${e.error}`;
        aiSetStatus(msg, 'err');
    };
    rec.onend = () => {
        // Chrome ends recognition sessions on its own (network hiccups, engine
        // resets, ~60 s cap). While the user is still dictating, restart so the
        // mic never stops by itself — only silence (3 s) or a manual tap ends it.
        if (aiListening && aiRecognition === rec) {
            setTimeout(() => {
                if (!aiListening || aiRecognition !== rec) return;
                try { rec.start(); } catch (e) { /* already started or stopping */ }
            }, 250);
        }
    };
    return rec;
}

// While dictating, keep listening until 3 s of silence after the last final
// phrase, then send the whole buffer as one command — so long lists with
// natural pauses between items are sent as a single command.
function scheduleAiSilenceSend() {
    clearTimeout(aiSilenceTimer);
    aiSilenceTimer = setTimeout(() => {
        if (!aiListening) return;
        if (aiBusy) { scheduleAiSilenceSend(); return; } // wait for the previous command to finish
        stopAiListening();
        const text = aiBuffer.trim();
        if (text) runAiCommand(text);
    }, 3000);
}

function toggleAiListening() {
    // Audio mode: the mic records real audio for an audio-capable model.
    if (aiAudioModeOn()) { toggleAiAudioRecording(); return; }
    if (aiListening) {
        // manual stop: send whatever was captured so far
        stopAiListening();
        const text = aiBuffer.trim();
        if (text) runAiCommand(text);
        else aiSetStatus('Nothing captured — tap the mic and speak', 'err');
        return;
    }
    if (aiBusy) return;
    const rec = getRecognition();
    if (!rec) { aiSetStatus('Voice input not supported here — use Chrome / Edge / Safari, or type instead', 'err'); return; }
    aiRecognition = rec;
    aiListening = true;
    aiBuffer = '';
    clearTimeout(aiSilenceTimer);
    el.aiMic.classList.add('listening');
    aiSetStatus('Speak freely — it sends only after 3 s of silence or when you tap the mic.', 'listening');
    el.aiTranscript.textContent = '';
    try { rec.start(); } catch (e) { stopAiListening(); }
}

function stopAiListening() {
    aiListening = false;
    clearTimeout(aiSilenceTimer);
    aiSilenceTimer = null;
    el.aiMic.classList.remove('listening');
    if (aiRecognition) { try { aiRecognition.stop(); } catch (e) {} aiRecognition = null; }
    if (aiRec) finishAiAudioRecording(false); // discard — used when the panel closes
}

// ---------- Audio recording (audio-capable models) ----------
// Real microphone audio for models that accept audio input. The clip is
// recorded with MediaRecorder, down-mixed / resampled to 16 kHz mono WAV in
// the browser and sent as an `input_audio` part to the chosen audio model.
const AI_AUDIO_MAX_MS = 60000;     // hard cap — keeps the base64 WAV under the request limit
const AI_AUDIO_SILENCE_MS = 3000;  // auto-send after this much silence (same as STT mode)
const AI_AUDIO_IDLE_MS = 8000;     // give up when nobody speaks at all
const AI_AUDIO_VOICE_RMS = 0.02;   // speech activity threshold (time-domain RMS)
const AI_AUDIO_MAX_B64 = 3.6e6;    // refuse to send clips that are too large
let aiRec = null;                  // active recording session

function fmtAiClock(ms) {
    const s = Math.abs(Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function toggleAiAudioRecording() {
    if (aiRec) { finishAiAudioRecording(true); return; } // manual tap: send
    if (aiBusy) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined'
        || !(window.AudioContext || window.webkitAudioContext)) {
        aiSetStatus('Audio recording is not supported in this browser — type instead, or turn the audio model off in AI settings', 'err');
        return;
    }
    const model = aiAudioModel();
    if (!model) { aiSetStatus('No audio model set — pick one in AI settings (e.g. google/gemini-2.5-flash)', 'err'); return; }

    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { aiSetStatus('Microphone blocked — allow it in browser settings', 'err'); return; }

    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const level = new Float32Array(analyser.fftSize);

    let recorder;
    try { recorder = new MediaRecorder(stream); }
    catch (e) {
        stream.getTracks().forEach(t => { try { t.stop(); } catch (e2) {} });
        try { ctx.close(); } catch (e2) {}
        aiSetStatus('Audio recording is not supported in this browser', 'err');
        return;
    }
    const session = { stream, ctx, recorder, chunks: [], startedAt: Date.now(), finished: false };
    recorder.ondataavailable = e => { if (e.data && e.data.size) session.chunks.push(e.data); };
    aiRec = session;
    try { recorder.start(250); }
    catch (e) { finishAiAudioRecording(false); aiSetStatus('Could not start the recorder', 'err'); return; }

    el.aiMic.classList.add('listening');
    el.aiTranscript.textContent = '';
    aiSetStatus(`Recording audio for ${model} — it sends after 3 s of silence or when you tap the mic.`, 'listening');

    // Level meter + silence detection (speech is "heard" when RMS crosses the
    // threshold; the clip is sent once the room has been quiet for 3 s).
    let lastVoice = session.startedAt, heard = false;
    const tick = () => {
        if (aiRec !== session || session.finished) return;
        const now = Date.now();
        analyser.getFloatTimeDomainData(level);
        let sum = 0;
        for (let i = 0; i < level.length; i++) sum += level[i] * level[i];
        if (Math.sqrt(sum / level.length) > AI_AUDIO_VOICE_RMS) { lastVoice = now; heard = true; }
        const elapsed = now - session.startedAt;
        el.aiTranscript.textContent = `● ${fmtAiClock(elapsed)}${heard ? '' : ' — waiting for speech…'}`;
        if (heard && now - lastVoice > AI_AUDIO_SILENCE_MS) { finishAiAudioRecording(true); return; }
        if (!heard && now - lastVoice > AI_AUDIO_IDLE_MS) {
            finishAiAudioRecording(false);
            aiSetStatus('Nothing captured — tap the mic and speak', 'err');
            return;
        }
        if (elapsed > AI_AUDIO_MAX_MS) { finishAiAudioRecording(true); return; }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

// Stop the recorder; `send` decides whether the clip is forwarded to the model.
function finishAiAudioRecording(send) {
    const s = aiRec;
    if (!s || s.finished) return;
    s.finished = true;
    aiRec = null;
    el.aiMic.classList.remove('listening');
    const finish = () => {
        try { s.ctx.close(); } catch (e) {}
        s.stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        const blob = send && s.chunks.length ? new Blob(s.chunks, { type: s.recorder.mimeType || 'audio/webm' }) : null;
        s.chunks.length = 0;
        if (blob) sendAiAudio(blob);
    };
    try {
        if (s.recorder.state !== 'inactive') { s.recorder.onstop = finish; s.recorder.stop(); }
        else finish();
    } catch (e) { finish(); }
}

async function sendAiAudio(blob) {
    if (!blob.size) { aiSetStatus('Nothing captured — tap the mic and speak', 'err'); return; }
    aiSetStatus('Preparing audio…', 'busy');
    try {
        const wav = await encodeAiWavBase64(blob);
        if (wav.base64.length > AI_AUDIO_MAX_B64) throw new Error('recording too long — keep it under a minute');
        el.aiTranscript.textContent = `🎙 ${fmtAiClock(wav.seconds * 1000)} audio message`;
        runAiCommand('', { data: wav.base64, format: 'wav' });
    } catch (e) {
        aiSetStatus('Could not encode the recording: ' + (e.message || 'unsupported audio'), 'err');
    }
}

// Decode the recorded clip, down-mix to mono, resample to 16 kHz and return
// base64 16-bit PCM WAV — the format audio-capable models accept.
function decodeAiAudio(ctx, arrayBuffer) {
    return new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
}

function bytesToBase64(bytes) {
    let out = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(out);
}

async function encodeAiWavBase64(blob) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!window.OfflineAudioContext) throw new Error('this browser cannot resample audio');
    const ctx = new Ctx();
    let decoded;
    try { decoded = await decodeAiAudio(ctx, await blob.arrayBuffer()); }
    finally { try { await ctx.close(); } catch (e) {} }

    const rate = 16000;
    const frames = Math.max(1, Math.round(decoded.duration * rate));
    const offline = new OfflineAudioContext(1, frames, rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination); // stereo -> mono down-mix is automatic
    source.start();
    const samples = (await offline.startRendering()).getChannelData(0);

    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
    ascii(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    ascii(8, 'WAVE');
    ascii(12, 'fmt ');
    view.setUint32(16, 16, true);            // PCM header size
    view.setUint16(20, 1, true);             // PCM
    view.setUint16(22, 1, true);             // mono
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);      // byte rate
    view.setUint16(32, 2, true);             // block align
    view.setUint16(34, 16, true);            // bits per sample
    ascii(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return { base64: bytesToBase64(bytes), seconds: decoded.duration };
}

// ---------- OpenRouter call ----------
function aiStateSnapshot() {
    return {
        foods: state.foods.map(f => ({ id: f.id, name: f.name, kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs })), // per 100 g
        log: state.log.map(i => ({ id: i.id, name: i.name, grams: i.grams || 0, kcal: +fmt(i.kcal, 0), protein: +fmt(i.protein), fat: +fmt(i.fat), carbs: +fmt(i.carbs), group: (i.groupId && getGroup(i.groupId)) ? getGroup(i.groupId).name : null })),
        bmr: state.bmr, activity: state.activity, deficit: state.deficit,
        totals: { kcal: +fmt(computeTotals().kcal, 0) },
        groups: state.groups.map(g => ({ id: g.id, name: g.name }))
    };
}

// Built-in prompt; the settings sheet can override it per device.
function aiSystemPrompt() {
    return `You are the assistant inside a calorie tracker app. The user speaks casually (e.g. "had 150g chicken and some rice", "half the pasta left", "two eggs"). Respond ONLY with a JSON object, no markdown.

Allowed actions (put any number of them in "actions", in order):
- {"action":"create_group","name":"<group name>"} — create (or reuse) a named group / meal section (e.g. "Breakfast"). Groups get their own kcal + macro totals in the UI.
- {"action":"rename_group","name":"<existing group>","to":"<new name>"} — rename a group.
- {"action":"move_to_group","match":"<logged entry>","group":"<group name>"} — assign a logged entry to a group; an empty string ungroups it.
- {"action":"remove_group","name":"<group>"} — delete a group (its entries stay logged, just ungrouped).
- {"action":"log_food","match":"<name to find in foods list>","grams":<number>} — logs a food from the user's foods list (per-100 g values). Use when the food exists in the list. Optionally add "group":"<group name>" to also put it into a group.
- {"action":"log_estimated","name":"<display name>","grams":<number or omit>,"kcal":<total kcal>,"protein":<g>,"fat":<g>,"carbs":<g>} — log food NOT in the list. Estimate macros from general nutrition knowledge for the WHOLE eaten amount. Always fill kcal; macros if you can. Optionally add "group":"<group name>" to also put it into a group.
- {"action":"edit_log","match":"<name of logged entry>","index":<1-based position in log, optional>,"grams":<new grams, optional>,"kcal":<new total kcal, optional>,"protein":<g, optional>,"fat":<g, optional>,"carbs":<g, optional>} — change an existing logged entry. If only grams change, macros scale proportionally on the client; set kcal/macros only when the user says so.
- {"action":"remove_log","match":"<name of logged entry>","index":<optional>} — remove matching logged entries (first match unless index given).
- {"action":"add_food","name":"<name>","kcal":<per 100 g>,"protein":<per 100 g>,"fat":<per 100 g>,"carbs":<per 100 g>} — add to the foods database (per 100 g values).
- {"action":"update_food","match":"<name in foods list>","kcal":<per 100 g>,"protein":<per 100 g>,"fat":<per 100 g>,"carbs":<per 100 g>} — update a database food (omit fields to keep them).
- {"action":"delete_food","match":"<name in foods list>"} — remove from the foods database.
- {"action":"add_comment","name":"<comment text>","kcal":<total kcal>,"protein":<g>,"fat":<g>,"carbs":<g>} — add a note-style entry (e.g. "coffee with milk", "cheat meal", "fasting day") with optional kcal/macros for the WHOLE item. Omit or use 0 for unknown macros. Also use this when the user explicitly says "add a comment/note". Optionally add "group":"<group name>" to also put it into a group.
- {"action":"set_bmr","value":<number>} / {"action":"set_activity","value":<number>} / {"action":"set_deficit","value":<number>} — set TDEE inputs (kcal). "activity" is exercise kcal above BMR.
- {"action":"clear_day"} — clear today's log.

Rules:
- When the user prefixes foods with a meal/group name ("breakfast: 2 eggs, 60 g oatmeal"), FIRST create/reuse that group with create_group, then give EVERY log action of that command the same "group":"<name>". Reuse an existing group when the name matches case-insensitively (use the exact name from the groups list).
- The user often lists MANY foods in one message ("breakfast: 2 eggs, 60 g oatmeal, 200 ml milk, banana, coffee"). Create ONE action per food item — never merge several foods into one action, never log just the first item. Long lists of 20+ items are normal; output every single action.
- If the user mentions a food that exists in the foods list, ALWAYS prefer log_food with the exact "name" from the list.
- Quantities like "half", "a portion", "one serving" -> grams: use typical serving sizes (e.g. half of a typical cooked serving is about 150-200 g) and say so in the reply. "A bowl of X" when X is in the list -> estimate grams.
- Never invent numbers for log_food — it only needs match + grams.
- For log_estimated, kcal must be positive and realistic.
- reply: short friendly confirmation of what you did or asked, <= 2 sentences, same language as the user.

Response schema:
{"reply":"...","actions":[{...}]}
If the request is ambiguous or a food is not in the list and macros cannot be trusted, still reply and use the closest safe action or no actions.`;
}

// The prompt actually sent: the user's custom one from AI settings, else built-in.
function getAiSystemPrompt() {
    const custom = (loadAiCfg().systemPrompt || '').trim();
    return custom || aiSystemPrompt();
}

// Models sometimes wrap the JSON in prose or fences — take the object out.
function aiParseJsonReply(content) {
    const cleaned = String(content).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    try { return JSON.parse(cleaned); } catch (e) { /* fall through */ }
    const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('AI returned invalid JSON');
}

// audio: { data: '<base64 wav>', format: 'wav' } when the command came in as
// real recorded audio; otherwise `transcript` is the text the user sent.
async function runAiCommand(transcript, audio) {
    if (aiBusy) return;
    const cfg = loadAiCfg();
    const isAudio = !!(audio && audio.data);
    // Empty model = "use whatever the deployment's env vars define".
    const model = isAudio ? aiAudioModel() : (cfg.model || '').trim();
    if (isAudio && !model) {
        aiSetStatus('No audio model set — pick one in AI settings', 'err');
        return;
    }

    aiBusy = true;
    el.aiMic.disabled = true;
    aiSetStatus(isAudio ? 'Sending audio…' : 'Thinking…', 'busy');

    const stateText = `Current app state:\n${JSON.stringify(aiStateSnapshot())}`;
    const userContent = isAudio
        ? [
            { type: 'text', text: `${stateText}\n\nThe user's command is spoken in the attached audio — interpret it exactly as if it had been typed.${transcript ? ` (Browser speech-to-text transcript, may contain errors: "${transcript}")` : ''}` },
            { type: 'input_audio', input_audio: { data: audio.data, format: audio.format || 'wav' } }
        ]
        : `${stateText}\n\nUser command: "${transcript}"`;
    const messages = [
        { role: 'system', content: getAiSystemPrompt() },
        { role: 'user', content: userContent }
    ];
    const payload = { model, audio: isAudio, messages };

    try {
        // Primary path: same-origin serverless proxy (/api/ai) — the OpenRouter
        // key lives in Vercel env vars and the model falls back to
        // OPENROUTER_MODEL when `model` is empty. Fallback to a direct call with
        // a locally stored key only when the proxy doesn't exist (e.g.
        // index.html opened from disk without a server).
        let res = await fetch('/api/ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (res.status === 404) {
            if (!cfg.key) {
                throw new Error('AI proxy not available — open the deployed site (Vercel URL)');
            }
            const direct = { model: model || AI_DEFAULT_MODEL, messages };
            if (!isAudio) direct.response_format = { type: 'json_object' };
            res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${cfg.key}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': location.origin || 'https://kcal-tracker.local',
                    'X-Title': 'Kcal Tracker'
                },
                body: JSON.stringify(direct)
            });
        }
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new Error(res.status === 401 ? 'Invalid OpenRouter key'
                : res.status === 402 ? 'OpenRouter: out of credits'
                : res.status === 413 ? 'Recording too large — record a shorter clip'
                : res.status === 429 ? 'Rate limit — try again in a minute'
                : `AI error ${res.status}${body ? ': ' + body.slice(0, 160) : ''}`);
        }
        const data = await res.json();
        let content = data?.choices?.[0]?.message?.content;
        if (Array.isArray(content)) content = content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
        if (!content) throw new Error(data?.error?.message || 'Empty AI response');
        const parsed = aiParseJsonReply(content);
        const applied = applyAiActions(Array.isArray(parsed.actions) ? parsed.actions : []);
        aiSetStatus(parsed.reply || `Done — ${applied} change${applied === 1 ? '' : 's'}`, 'ok');
        if (applied > 0) toast(`AI applied ${applied} change${applied === 1 ? '' : 's'}`);
    } catch (e) {
        console.warn('AI command failed:', e);
        aiSetStatus(e.message || 'AI request failed', 'err');
    } finally {
        aiBusy = false;
        el.aiMic.disabled = false;
    }
}

// ---------- Apply actions (full edit permissions) ----------
function aiNum(v, fallback = 0) {
    const n = parseFloat(v);
    return (!isNaN(n) && n >= 0) ? n : fallback;
}

function aiFindFood(match) {
    const q = String(match || '').trim().toLowerCase();
    if (!q) return null;
    return state.foods.find(f => f.name.toLowerCase() === q)
        || state.foods.find(f => f.name.toLowerCase().includes(q))
        || state.foods.find(f => q.includes(f.name.toLowerCase()));
}

function aiFindLogEntry(match, index) {
    const n = parseInt(index, 10);
    if (Number.isInteger(n) && n >= 1 && n <= state.log.length) return state.log[n - 1];
    const q = String(match || '').trim().toLowerCase();
    if (!q) return null;
    return state.log.find(i => i.name.toLowerCase().includes(q)) || null;
}

function applyAiActions(actions) {
    let applied = 0;
    let needRenderFoods = false, needRenderLog = false;

    actions.forEach(a => {
        if (!a || typeof a !== 'object') return;
        switch (a.action) {
            case 'log_food': {
                const food = aiFindFood(a.match);
                const g = aiNum(a.grams, 0);
                if (!food || g <= 0) return;
                const f = g / 100;
                const gr = a.group != null && String(a.group).trim() ? ensureGroup(a.group) : null;
                const entry = {
                    id: uid(), name: food.name, grams: g,
                    kcal: food.kcal * f, protein: food.protein * f,
                    fat: food.fat * f, carbs: food.carbs * f
                };
                if (gr) entry.groupId = gr.id;
                state.log.push(entry);
                needRenderLog = true; applied++;
                break;
            }
            case 'log_estimated': {
                const kcal = aiNum(a.kcal, 0);
                const name = String(a.name || 'Food').trim();
                if (!name || kcal <= 0) return;
                const gr = a.group != null && String(a.group).trim() ? ensureGroup(a.group) : null;
                const entry = {
                    id: uid(), name, grams: aiNum(a.grams, 0),
                    kcal, protein: aiNum(a.protein, 0), fat: aiNum(a.fat, 0), carbs: aiNum(a.carbs, 0)
                };
                if (gr) entry.groupId = gr.id;
                state.log.push(entry);
                needRenderLog = true; applied++;
                break;
            }
            case 'edit_log': {
                const entry = aiFindLogEntry(a.match, a.index);
                if (!entry) return;
                const newGrams = a.grams != null ? aiNum(a.grams, -1) : null;
                if (newGrams != null && newGrams > 0 && (entry.grams || 0) > 0) {
                    const k = newGrams / entry.grams;
                    entry.grams = newGrams;
                    entry.kcal *= k; entry.protein *= k; entry.fat *= k; entry.carbs *= k;
                }
                if (a.kcal != null) entry.kcal = aiNum(a.kcal, entry.kcal);
                if (a.protein != null) entry.protein = aiNum(a.protein, entry.protein);
                if (a.fat != null) entry.fat = aiNum(a.fat, entry.fat);
                if (a.carbs != null) entry.carbs = aiNum(a.carbs, entry.carbs);
                needRenderLog = true; applied++;
                break;
            }
            case 'remove_log': {
                const entry = aiFindLogEntry(a.match, a.index);
                if (!entry) return;
                state.log = state.log.filter(i => i.id !== entry.id);
                needRenderLog = true; applied++;
                break;
            }
            case 'add_food': {
                const name = String(a.name || '').trim();
                const kcal = aiNum(a.kcal, -1);
                if (!name || kcal < 0) return;
                if (aiFindFood(name)) return; // duplicate — skip, like submitForm
                const food = { id: uid(), name, kcal, protein: aiNum(a.protein, 0), fat: aiNum(a.fat, 0), carbs: aiNum(a.carbs, 0) };
                state.foods.push(food);
                needRenderFoods = true; applied++;
                pushFood(food);
                break;
            }
            case 'update_food': {
                const food = aiFindFood(a.match);
                if (!food) return;
                if (a.kcal != null) food.kcal = aiNum(a.kcal, food.kcal);
                if (a.protein != null) food.protein = aiNum(a.protein, food.protein);
                if (a.fat != null) food.fat = aiNum(a.fat, food.fat);
                if (a.carbs != null) food.carbs = aiNum(a.carbs, food.carbs);
                needRenderFoods = true; needRenderLog = true; applied++;
                pushFood(food);
                break;
            }
            case 'delete_food': {
                const food = aiFindFood(a.match);
                if (!food) return;
                state.foods = state.foods.filter(f => f.id !== food.id);
                state.log = state.log.filter(i => i.name.toLowerCase() !== food.name.toLowerCase());
                needRenderFoods = true; needRenderLog = true; applied++;
                pushDelete(food.id);
                break;
            }
            case 'add_comment': {
                const name = String(a.name || '').trim();
                if (!name) return;
                const gr = a.group != null && String(a.group).trim() ? ensureGroup(a.group) : null;
                const entry = {
                    id: uid(), comment: true, grams: 0, name,
                    kcal: aiNum(a.kcal, 0), protein: aiNum(a.protein, 0),
                    fat: aiNum(a.fat, 0), carbs: aiNum(a.carbs, 0)
                };
                if (gr) entry.groupId = gr.id;
                state.log.push(entry);
                needRenderLog = true; applied++;
                break;
            }
            case 'create_group': {
                const g = ensureGroup(a.name);
                if (!g) return;
                needRenderLog = true; applied++;
                break;
            }
            case 'rename_group': {
                const q = String(a.name || '').trim().toLowerCase();
                const g = state.groups.find(x => x.name.toLowerCase() === q);
                const to = String(a.to || '').trim();
                if (!g || !to) return;
                g.name = to;
                needRenderLog = true; applied++;
                break;
            }
            case 'move_to_group': {
                const entry = aiFindLogEntry(a.match, a.index);
                if (!entry) return;
                if (a.group == null || !String(a.group).trim()) {
                    delete entry.groupId;
                } else {
                    const g = ensureGroup(a.group);
                    if (!g) return;
                    entry.groupId = g.id;
                }
                needRenderLog = true; applied++;
                break;
            }
            case 'remove_group': {
                const q = String(a.name || '').trim().toLowerCase();
                const g = state.groups.find(x => x.name.toLowerCase() === q);
                if (!g) return;
                state.groups = state.groups.filter(x => x.id !== g.id);
                state.log.forEach(i => { if (i.groupId === g.id) delete i.groupId; });
                needRenderLog = true; applied++;
                break;
            }
            case 'set_bmr': {
                const v = aiNum(a.value, -1);
                if (v <= 0) return;
                state.bmr = v;
                el.bmrInput.value = v;
                applied++;
                break;
            }
            case 'set_activity':
                state.activity = aiNum(a.value, 0);
                el.activityInput.value = state.activity || '';
                applied++;
                break;
            case 'set_deficit':
                state.deficit = aiNum(a.value, 0);
                el.deficitInput.value = state.deficit || '';
                applied++;
                break;
            case 'clear_day':
                if (state.log.length) applied++;
                archiveDay(); // keep a copy in history before wiping
                state.log = [];
                state.groups = [];
                needRenderLog = true;
                break;
        }
    });

    if (applied > 0) {
        saveState(); // persists + debounced Supabase push of TDEE & log
        if (needRenderFoods) renderFoods();
        if (needRenderLog) renderLog();
        updateTotals();
    }
    return applied;
}