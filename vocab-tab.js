// vocab-tab.js
// 原裝 SSCO Vocab Type (v2.3 / FSRS-6) 無損整合模組：
// 直接共用 window.SSCOScheduler、window.SSCOProgressView、window.SSCOHistorySync 及 window.SSCOFirebaseSync，
// 100% 保留並實時同步 /users/{uid}/attempts、/users/{uid}/reviews 及 /users/{uid}/sync/state（1,138+ 筆歷史零流失），
// 並輸出與舊版完全一致嘅「# SSCO Vocab 進度報告 (v2.3)」供 SSCO Trainer 解析。

import { buildFilledSentence, mountSpeakButton, preparePracticeSpeech, speakControlHtml } from './speech.js';

const LOG_KEY = 'ssco-vocab-attempt-log-v1';
const UNIT_PREF_KEY = 'ssco-vocab-show-units-v1';
const REPORT_WRONG_CAP = 20;

let historyCtl = null;
let syncStatus = null;
let vocabItems = [];
let unitOrder = [];
let onExternalChange = null;

// Practice session state
const vs = {
  screen: 'home',         // home | answer | done
  selectedUnit: 'All',    // All | specific unit for extra practice
  order: [],              // indices into vocabItems
  index: 0,
  mainTotal: 0,
  correctCount: 0,
  missed: [],
  sessionMissed: [],
  inReview: false,
  roundMode: 'today',     // today | extra | unit
  practiceSessionId: '',
  hintShown: false,
  answerRevealed: false,
  locked: false,
  awaitingNext: false,
  feedbackKind: '',       // '' | 'ok' | 'bad'
  feedbackHtml: '',
  scheduleEffect: '',
  typedDraft: '',
  sortKey: 'status',
  sortDir: 'asc',
  progressTableOpen: false
};

let activeLetterCells = [];
let activeBlankTemplate = '';

function rebuildUnitOrder() {
  unitOrder = [];
  for (const it of vocabItems) {
    if (it && it.unit && !unitOrder.includes(it.unit)) {
      unitOrder.push(it.unit);
    }
  }
}

export function initVocabEngine({ onChange }) {
  onExternalChange = onChange;
  if (historyCtl || !window.SSCOHistorySync) return historyCtl;

  const cfg = window.SSCO_FIREBASE_CONFIG || window.FIREBASE_CONFIG;
  historyCtl = window.SSCOHistorySync.createHistoryController({
    storage: window.localStorage,
    config: cfg,
    openSession: async (handlers) => {
      if (!window.SSCOFirebaseSync) throw new Error('firebase-sync missing');
      return window.SSCOFirebaseSync.openSession(cfg, handlers);
    },
    onChange: () => {
      if (typeof onExternalChange === 'function') onExternalChange();
    },
    onStatus: (st) => {
      syncStatus = st;
      if (typeof onExternalChange === 'function') onExternalChange();
    }
  });
  window.SSCO_HISTORY = historyCtl;
  return historyCtl;
}

export function setVocabItems(items) {
  vocabItems = Array.isArray(items) ? items : [];
  rebuildUnitOrder();
}

export function getVocabItems() {
  return vocabItems;
}

export function getVocabHistoryCtl() {
  return historyCtl;
}

function todayKey(d = new Date()) {
  try {
    if (window.SSCOScheduler && typeof window.SSCOScheduler.hkDay === 'function') {
      return window.SSCOScheduler.hkDay(d.getTime());
    }
  } catch (_) {}
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function loadLog() {
  if (historyCtl) return historyCtl.getEntries();
  try {
    const raw = localStorage.getItem(LOG_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function recordAttempt({ item, typed, ok }) {
  if (!item) return;
  const entry = {
    day: todayKey(),
    unit: item.unit || '',
    zh: item.zh || '',
    answer: (item.answers && item.answers[0]) || '',
    typed: String(typed || '').trim(),
    ok: !!ok
  };
  if (historyCtl) {
    historyCtl.record(entry);
  }
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleString('zh-HK', {
      timeZone: 'Asia/Hong_Kong',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (_) {
    return '';
  }
}

export function getVocabTodayStats() {
  const day = todayKey();
  const log = loadLog().filter((e) => e.day === day);
  const total = log.length;
  const correct = log.filter((e) => e.ok).length;
  const wrong = total - correct;
  const rate = total ? Math.round((correct / total) * 100) : 0;
  return { total, correct, wrong, rate, day, allCount: loadLog().length };
}

function wrongLogUnique() {
  const log = loadLog().filter((e) => !e.ok && e.answer);
  const map = new Map();
  for (const e of log) {
    map.set(`${e.unit}||${e.answer}`, e);
  }
  return [...map.values()].sort((a, b) => b.t - a.t);
}

function unitAccuracy() {
  const log = loadLog();
  const map = new Map();
  for (const e of log) {
    const u = e.unit || '（未標單元）';
    if (!map.has(u)) map.set(u, { unit: u, total: 0, correct: 0 });
    const row = map.get(u);
    row.total += 1;
    if (e.ok) row.correct += 1;
  }
  return [...map.values()]
    .map((r) => ({
      ...r,
      rate: r.total ? Math.round((r.correct / r.total) * 100) : 0
    }))
    .sort((a, b) => a.rate - b.rate || b.total - a.total);
}

function retiredMark() {
  return (window.SSCOProgressView && window.SSCOProgressView.RETIRED_UNIT_MARK) || '已不在現役庫';
}

function metricDisclaimer() {
  return (window.SSCOProgressView && window.SSCOProgressView.METRIC_DISCLAIMER) ||
    '呢個數不係掌握率，亦不係考試分；補救唔計獨立。';
}

function todayMissList() {
  const day = todayKey();
  const log = loadLog();
  if (window.SSCOProgressView && typeof window.SSCOProgressView.todayMisses === 'function') {
    return window.SSCOProgressView.todayMisses(log, day);
  }
  return log.filter((e) => e && !e.ok && e.day === day);
}

function groupUnits(rows) {
  if (window.SSCOProgressView && typeof window.SSCOProgressView.groupUnitAccuracy === 'function') {
    return window.SSCOProgressView.groupUnitAccuracy(rows, vocabItems);
  }
  return { live: rows || [], retired: [] };
}

function shortUnitLabel(name) {
  if (name === 'All') return '全部未到期';
  const map = {
    'Point Secure (EAL/118)': 'EAL/118',
    'Track Access (EAL/014)': 'EAL/014',
    'Board English / Injury-Illness UE': 'Board Eng',
    'Station Ops / Service English': 'Station Ops',
    'Roles Contrast & Traps': 'Roles',
    'EAL022-spell-2026-10-22': 'EAL022 spell'
  };
  if (map[name]) return map[name];
  let s = String(name).replace(/\s*\(.*?\)\s*/g, ' ').trim();
  if (s.length > 16) s = s.slice(0, 15) + '…';
  return s || name;
}

function oneLine(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function formatWrongReportLine(e, i) {
  const unit = oneLine(e.unit) || '未標單元';
  const answer = oneLine(e.answer) || '（無答案）';
  const typedRaw = oneLine(e.typed);
  const typed = !typedRaw || typedRaw === '(skip)' ? '（跳過／空白）' : typedRaw;
  const when = formatTime(e.t);
  return `${i + 1}. ${unit} · ${answer} · 打咗 ${typed}` + (when ? ` · ${when}` : '');
}

function reportTimestamp() {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Hong_Kong',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).formatToParts(new Date()).map((p) => [p.type, p.value])
    );
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  } catch (_) {
    return formatTime(Date.now());
  }
}

export async function getScheduleSummaryView() {
  if (!window.SSCOScheduler) return null;
  const fsrs = await window.SSCOScheduler.engine();
  const reviews = historyCtl ? historyCtl.getReviews() : [];
  return window.SSCOScheduler.summarize(vocabItems, reviews, Date.now(), fsrs);
}

// 100% 相容舊版 v2.3 報告格式（SSCO Trainer 逐行解析）
export async function buildVocabV23Report() {
  const view = await getScheduleSummaryView();
  const st = getVocabTodayStats();
  const units = unitAccuracy();
  const grouped = groupUnits(units);
  const todayMisses = todayMissList();
  const allWrongs = wrongLogUnique();
  const wrongs = allWrongs.slice(0, REPORT_WRONG_CAP);
  const lines = [];

  lines.push('# SSCO Vocab 進度報告');
  lines.push(`時間：${reportTimestamp()}（香港）`);
  lines.push('版本：v2.3');
  if (historyCtl) lines.push(historyCtl.reportScopeLine());
  if (vocabItems.length) {
    const names = unitOrder.map((u) => shortUnitLabel(u)).filter(Boolean);
    lines.push(`題庫：${vocabItems.length} 題` + (names.length ? ` · 單元：${names.join('、')}` : ''));
  }
  lines.push('');
  lines.push('## 今日');
  lines.push(
    st.total
      ? `嘗試 ${st.total} · 正確 ${st.correct} · 正確率 ${st.rate}% · 錯 ${st.wrong}`
      : '未有練習紀錄'
  );
  const metricLines = window.SSCOProgressView
    ? window.SSCOProgressView.trialMetricLines(view)
    : ['延遲獨立拼寫率 —（排程未載入）'];
  metricLines.forEach((line) => lines.push(line));
  lines.push(metricDisclaimer());
  lines.push('');
  lines.push(`## 今日錯題（${todayMisses.length}）`);
  if (!todayMisses.length) {
    lines.push('今日未有錯題');
  } else {
    todayMisses.forEach((e, i) => lines.push(formatWrongReportLine(e, i)));
  }
  lines.push('');
  lines.push('## 各單元正確率（累計）');
  if (!grouped.live.length && !grouped.retired.length) {
    lines.push('未有練習紀錄');
  } else {
    if (!grouped.live.length) lines.push('現役單元未有練習紀錄');
    for (const r of grouped.live) {
      lines.push(`- ${oneLine(r.unit)}：${r.rate}%（${r.correct}/${r.total}）`);
    }
    if (grouped.retired.length) {
      const mark = retiredMark();
      lines.push('');
      lines.push(`### ${mark}（${grouped.retired.length}）`);
      for (const r of grouped.retired) {
        lines.push(`- ${oneLine(r.unit)}：${r.rate}%（${r.correct}/${r.total}） · ${mark}`);
      }
    }
  }
  lines.push('');
  lines.push(
    allWrongs.length > wrongs.length
      ? `## 最近錯題（${wrongs.length}／共 ${allWrongs.length}，每題最新一次）`
      : '## 最近錯題（每題最新一次）'
  );
  if (!wrongs.length) {
    lines.push('未有錯題紀錄');
  } else {
    wrongs.forEach((e, i) => lines.push(formatWrongReportLine(e, i)));
  }
  lines.push('');
  return lines.join('\n');
}

function normalize(s) {
  return String(s || '')
    .trim()
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[.,;:!?()[\]{}«»""]/g, '')
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim();
}

function expandAnswerVariants(a) {
  const out = new Set([a]);
  const n = normalize(a);
  out.add(n);
  out.add(n.replace(/\s*\/\s*/g, ' / '));
  return [...out];
}

function isCorrect(user, answers) {
  const u = normalize(user);
  if (!u) return false;
  return (answers || []).some((a) => expandAnswerVariants(a).some((v) => normalize(v) === u));
}

function findConfusedCard(userTyped, currentItem) {
  const u = normalize(userTyped);
  if (!u) return null;
  for (const it of vocabItems) {
    if (it === currentItem) continue;
    if ((it.answers || []).some((a) => normalize(a) === u)) {
      return it;
    }
  }
  return null;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function newPracticeSessionId() {
  return 's_' + Date.now().toString(16) + Math.random().toString(16).slice(2, 8);
}

function noteSchedule(item, outcome) {
  if (!window.SSCOScheduler || !historyCtl || !item) return '';
  if (!vs.practiceSessionId) vs.practiceSessionId = newPracticeSessionId();
  const observation = {
    id: 'r_' + Date.now().toString(16) + Math.random().toString(16).slice(2, 10),
    cardId: window.SSCOScheduler.cardId(item),
    t: Date.now(),
    sessionId: vs.practiceSessionId,
    kind: vs.inReview ? 'remediation' : (vs.roundMode === 'today' ? 'review' : 'manual'),
    outcome,
    hint: vs.hintShown,
    revealed: vs.answerRevealed && outcome !== 'incorrect',
    initial: !vs.inReview,
    v: 2
  };
  try {
    const planned = window.SSCOScheduler.plan(historyCtl.getReviews(), observation, null);
    if (!planned) return '';
    historyCtl.appendReview(planned.event);
    return planned.effect || '';
  } catch (_) {
    return '';
  }
}

function getBlankValue() {
  let out = '';
  let cellIdx = 0;
  for (let i = 0; i < activeBlankTemplate.length; i++) {
    const ch = activeBlankTemplate[i];
    if (ch === ' ') out += ' ';
    else if (!/[A-Za-z0-9]/.test(ch)) out += ch;
    else {
      const cell = activeLetterCells[cellIdx++];
      out += cell ? cell.value : '';
    }
  }
  return out;
}

function setBlankValue(str, stateCls = '') {
  const s = String(str || '');
  let cellIdx = 0;
  let si = 0;
  for (let i = 0; i < activeBlankTemplate.length; i++) {
    const ch = activeBlankTemplate[i];
    if (ch === ' ' || !/[A-Za-z0-9]/.test(ch)) {
      si += 1;
      continue;
    }
    const cell = activeLetterCells[cellIdx++];
    if (!cell) break;
    while (si < s.length && s[si] === ' ') si += 1;
    cell.value = si < s.length ? s[si] : '';
    si += 1;
    cell.classList.remove('ok', 'bad');
    if (stateCls) cell.classList.add(stateCls);
  }
}

function beginQueue(indexes, mode) {
  const valid = indexes.filter((n) => Number.isInteger(n) && n >= 0 && n < vocabItems.length);
  if (!valid.length) return false;
  vs.screen = 'answer';
  vs.roundMode = mode;
  vs.practiceSessionId = newPracticeSessionId();
  vs.order = valid;
  vs.mainTotal = valid.length;
  vs.index = 0;
  vs.correctCount = 0;
  vs.missed = [];
  vs.sessionMissed = [];
  vs.inReview = false;
  resetCardFlags();
  return true;
}

function resetCardFlags() {
  vs.hintShown = false;
  vs.answerRevealed = false;
  vs.locked = false;
  vs.awaitingNext = false;
  vs.feedbackKind = '';
  vs.feedbackHtml = '';
  vs.scheduleEffect = '';
  vs.typedDraft = '';
}

export async function renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot }) {
  if (!vocabItems.length) {
    preparePracticeSpeech(null);
    container.innerHTML = `
      <div class="empty-state">
        <div style="font-size:32px;margin-bottom:8px;">🔤</div>
        <strong style="color:var(--text);">正在載入 75 題生字庫…</strong>
        <p style="margin:6px 0 12px 0;">如處於離線狀態，請連線一次以快取最新詞庫。</p>
        <button class="btn btn-primary btn-sm" id="btnRetryLoadVocab">重新載入詞庫</button>
      </div>
    `;
    const b = document.getElementById('btnRetryLoadVocab');
    if (b && onRefreshAppbot) b.addEventListener('click', onRefreshAppbot);
    return;
  }

  if (vs.screen === 'answer') {
    renderVocabAnswerScreen({ container, escapeHtml, showToast });
    return;
  }

  if (vs.screen === 'done') {
    renderVocabDoneScreen({ container, escapeHtml, showToast });
    return;
  }

  preparePracticeSpeech(null);

  // Home view
  const view = await getScheduleSummaryView();
  const st = getVocabTodayStats();
  const scopeLine = historyCtl ? historyCtl.reportScopeLine() : '本機紀錄';
  const misses = todayMissList();
  const grouped = groupUnits(unitAccuracy());

  const dueCount = view ? view.due.length : 0;
  const freshCount = view ? view.fresh.length : 0;
  const waitingCount = view ? view.waiting.length : 0;
  const delayedStr = view ? `${view.delayedCount}/${view.denominator}` : `—/${vocabItems.length}`;
  const todayIndStr = view
    ? `${view.todayIndependent.correct}/${view.todayIndependent.total}`
    : '0/0';
  const remCount = view ? view.remediationCount : 0;

  const showUnits = localStorage.getItem(UNIT_PREF_KEY) === '1';
  const sortedRows = (view && window.SSCOProgressView)
    ? window.SSCOProgressView.sortRows(view.rows, vs.sortKey, vs.sortDir)
    : (view ? view.rows : []);

  container.innerHTML = `
    <div class="hero-card">
      <div class="hero-top">
        <div>
          <p class="hero-title">🔤 SSCO 生字拼寫熱身（FSRS-6 · v2.3 無損合併）</p>
          <p class="hero-desc">${escapeHtml(scopeLine)} · 現役 ${vocabItems.length} 題（${unitOrder.length} 單元）</p>
        </div>
      </div>

      <div class="stats-row" style="margin-top:12px;">
        <div class="stat-box">
          <div class="stat-num" style="color:var(--amber);">${dueCount}</div>
          <div class="stat-label">今日到期</div>
        </div>
        <div class="stat-box">
          <div class="stat-num">${freshCount}</div>
          <div class="stat-label">未學新卡</div>
        </div>
        <div class="stat-box">
          <div class="stat-num green">${waitingCount}</div>
          <div class="stat-label">未到期</div>
        </div>
      </div>

      <div style="background:rgba(11,17,32,0.6);border:1px solid var(--border);border-radius:12px;padding:12px;margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <div style="font-size:11.5px;color:var(--muted);">延遲獨立拼寫率（含未學）</div>
          <div style="font-size:26px;font-weight:800;color:var(--text);line-height:1.2;">${escapeHtml(delayedStr)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px;">${escapeHtml(metricDisclaimer())}</div>
        </div>
        <div style="text-align:right;font-size:12px;color:var(--muted);white-space:nowrap;">
          <div>今日獨立首次：<strong style="color:var(--emerald);">${escapeHtml(todayIndStr)}</strong></div>
          <div>今日補救：<strong>${remCount}</strong></div>
          <div>今日總計：<strong>${st.correct}/${st.total}</strong> (${st.rate}%)</div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:12px;">
        <button class="btn btn-primary" id="btnVocabStartToday">
          ▶️ 開始今日練習（到期 ${dueCount} ＋ 新卡 ${freshCount}）
        </button>
        <div style="display:flex;gap:8px;">
          <select class="custom-input" id="selExtraUnit" style="padding:9px 10px;font-size:12.5px;flex:1.2;">
            <option value="All" ${vs.selectedUnit === 'All' ? 'selected' : ''}>全部未到期卡 (${waitingCount})</option>
            ${unitOrder.map((u) => {
              const cnt = vocabItems.filter((it) => it.unit === u).length;
              return `<option value="${escapeHtml(u)}" ${vs.selectedUnit === u ? 'selected' : ''}>${escapeHtml(shortUnitLabel(u))} (${cnt})</option>`;
            }).join('')}
          </select>
          <button class="btn btn-secondary btn-sm" style="flex:1;" id="btnVocabStartExtra">➕ 額外練習</button>
        </div>
        <button class="btn btn-secondary btn-sm" style="border-color:var(--primary);color:var(--primary);" id="btnCopyVocabReport">
          📋 複製生字 App v2.3 報告（貼給 Trainer）
        </button>
      </div>
    </div>

    <div class="concept-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <h3 style="margin:0;font-size:15px;">今日錯題（${misses.length}）</h3>
        ${wrongLogUnique().length ? `<button class="btn btn-secondary btn-sm" id="btnDrillRecentWrongs">重練最近錯題 (${Math.min(wrongLogUnique().length, 15)})</button>` : ''}
      </div>
      ${!misses.length
        ? `<div style="font-size:12.5px;color:var(--muted);">今日未有錯題 ✨</div>`
        : `<div style="display:flex;flex-direction:column;gap:8px;">
            ${misses.slice(0, 12).map((e) => `
              <div style="background:var(--surface-2);padding:9px 11px;border-radius:10px;font-size:12.5px;">
                <div><strong style="color:var(--emerald);">${escapeHtml(e.answer)}</strong> · <span style="color:var(--muted);">${escapeHtml(e.unit)}</span></div>
                <div style="color:#fda4af;">你打咗：${escapeHtml(e.typed === '(skip)' || !e.typed ? '（跳過／空白）' : e.typed)} · <span style="color:var(--muted);">${escapeHtml(formatTime(e.t))}</span></div>
              </div>
            `).join('')}
          </div>`
      }
    </div>

    <div class="concept-card">
      <h3 style="margin:0 0 8px 0;font-size:15px;">各單元正確率（累計 · 低至高排方便睇 KEEP）</h3>
      ${!grouped.live.length
        ? `<div style="font-size:12.5px;color:var(--muted);">未有現役單元練習紀錄。</div>`
        : `<div style="display:flex;flex-direction:column;gap:6px;">
            ${grouped.live.map((r) => `
              <div style="display:flex;justify-content:space-between;font-size:12.5px;padding:6px 8px;background:var(--surface-2);border-radius:8px;">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:68%;">${escapeHtml(r.unit)}</span>
                <strong style="color:${r.rate < 75 ? 'var(--amber)' : 'var(--emerald)'};">${r.rate}% (${r.correct}/${r.total})</strong>
              </div>
            `).join('')}
          </div>`
      }
      ${grouped.retired.length ? `
        <details style="margin-top:10px;font-size:12px;color:var(--muted);">
          <summary style="cursor:pointer;">${escapeHtml(retiredMark())}（${grouped.retired.length}）</summary>
          <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px;">
            ${grouped.retired.map((r) => `
              <div style="display:flex;justify-content:space-between;padding:4px 8px;">
                <span>${escapeHtml(r.unit)}</span>
                <span>${r.rate}% (${r.correct}/${r.total})</span>
              </div>
            `).join('')}
          </div>
        </details>
      ` : ''}
    </div>

    <div class="concept-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <h3 style="margin:0;font-size:15px;">🗂️ ${vocabItems.length} 卡 FSRS 排程總表</h3>
        <button class="btn btn-secondary btn-sm" id="btnToggleProgTable">${vs.progressTableOpen ? '收起總表' : '展開總表'}</button>
      </div>
      ${vs.progressTableOpen ? `
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin:10px 0;">
          ${[['status', '按狀態'], ['due', '按到期時間'], ['result', '按上次結果']].map(([k, lbl]) => `
            <button class="filter-chip ${vs.sortKey === k ? 'active' : ''} vocab-sort-btn" data-sk="${k}">
              ${lbl}${vs.sortKey === k ? (vs.sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
            </button>
          `).join('')}
          <button class="filter-chip ${showUnits ? 'active' : ''}" id="btnToggleVocabUnits">${showUnits ? '隱藏單元' : '顯示單元'}</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;">
          ${sortedRows.map((row) => {
            const stLbl = window.SSCOProgressView ? window.SSCOProgressView.statusLabel(row.status) : row.status;
            const pillCls = row.status === 'due' ? 'in-progress' : (row.status === 'waiting' ? 'mastered' : 'todo');
            return `
              <div style="background:var(--surface-2);padding:10px;border-radius:10px;font-size:12.5px;">
                <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
                  <div style="font-weight:600;">${escapeHtml(row.zh)}</div>
                  <span class="status-pill ${pillCls}">${escapeHtml(stLbl)}</span>
                </div>
                <div style="color:var(--muted);font-size:11.5px;margin-top:4px;">
                  下次：${escapeHtml(row.dueLabel)} · 上次：${escapeHtml(row.lastLabel)}
                  ${showUnits ? ` · ${escapeHtml(row.unit)}` : ''}
                </div>
                <details style="margin-top:4px;font-size:12px;">
                  <summary style="cursor:pointer;color:var(--primary);">顯示答案</summary>
                  <strong style="color:var(--emerald);">${escapeHtml(row.answer)}</strong>
                </details>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}
    </div>
  `;

  document.getElementById('btnVocabStartToday').addEventListener('click', () => {
    if (!view || !view.order.length) {
      showToast('今日到期＋新卡已清晒！如需加練可用「➕ 額外練習」（唔會推後到期）');
      return;
    }
    const idxs = view.order.map((row) =>
      vocabItems.findIndex((it) => window.SSCOScheduler.cardId(it) === row.cardId)
    );
    if (beginQueue(idxs, 'today')) {
      renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  const selUnit = document.getElementById('selExtraUnit');
  if (selUnit) {
    selUnit.addEventListener('change', () => {
      vs.selectedUnit = selUnit.value;
    });
  }

  document.getElementById('btnVocabStartExtra').addEventListener('click', () => {
    let idxs = [];
    if (vs.selectedUnit === 'All') {
      const src = (view && view.waiting.length) ? view.waiting : (view ? view.rows : []);
      idxs = src.map((row) =>
        vocabItems.findIndex((it) => window.SSCOScheduler.cardId(it) === row.cardId)
      );
    } else {
      idxs = vocabItems
        .map((it, idx) => (it.unit === vs.selectedUnit ? idx : -1))
        .filter((idx) => idx >= 0);
      idxs = shuffle(idxs);
    }
    if (!beginQueue(idxs, 'extra')) {
      showToast('呢個範圍暫無生字卡可練');
      return;
    }
    renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('btnCopyVocabReport').addEventListener('click', async () => {
    const text = await buildVocabV23Report();
    try {
      await navigator.clipboard.writeText(text);
      showToast('已複製生字 App v2.3 報告！可直接貼給 SSCO Trainer');
    } catch {
      showToast('複製失敗，請去「📋 戰報/雲」分頁手動選取複製');
    }
  });

  const btnDrillWrongs = document.getElementById('btnDrillRecentWrongs');
  if (btnDrillWrongs) {
    btnDrillWrongs.addEventListener('click', () => {
      const recent = wrongLogUnique().slice(0, 15);
      const idxs = [];
      for (const w of recent) {
        const found = vocabItems.findIndex((it) => it.unit === w.unit && (it.answers || [])[0] === w.answer);
        if (found >= 0 && !idxs.includes(found)) idxs.push(found);
      }
      if (!beginQueue(idxs, 'extra')) {
        showToast('最近錯題均屬於已不在現役庫嘅舊單元');
        return;
      }
      renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
    });
  }

  document.getElementById('btnToggleProgTable').addEventListener('click', () => {
    vs.progressTableOpen = !vs.progressTableOpen;
    renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
  });

  container.querySelectorAll('.vocab-sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sk = btn.dataset.sk;
      if (vs.sortKey === sk) vs.sortDir = vs.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        vs.sortKey = sk;
        vs.sortDir = 'asc';
      }
      renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
    });
  });

  const btnUnits = document.getElementById('btnToggleVocabUnits');
  if (btnUnits) {
    btnUnits.addEventListener('click', () => {
      const next = localStorage.getItem(UNIT_PREF_KEY) === '1' ? '0' : '1';
      localStorage.setItem(UNIT_PREF_KEY, next);
      renderVocabTab({ container, escapeHtml, showToast, onRefreshAppbot });
    });
  }
}

function renderVocabAnswerScreen({ container, escapeHtml, showToast }) {
  if (vs.index >= vs.order.length) {
    if (vs.missed.length > 0) {
      vs.inReview = true;
      vs.order = shuffle(vs.missed.slice());
      vs.missed = [];
      vs.index = 0;
      resetCardFlags();
    } else {
      vs.screen = 'done';
      renderVocabDoneScreen({ container, escapeHtml, showToast });
      return;
    }
  }

  const item = vocabItems[vs.order[vs.index]];
  const speakText = buildFilledSentence(item);
  preparePracticeSpeech(speakText);
  const progressPct = Math.round(((vs.index + (vs.awaitingNext ? 1 : 0)) / vs.order.length) * 100);
  const blankWordObj = item.words[item.blankIndex] || {};

  container.innerHTML = `
    <div class="back-row">
      <button class="btn btn-secondary btn-sm" id="btnVocabExitHome">← 結束返回</button>
      <span style="font-size:12px;color:var(--muted);">
        第 <strong>${vs.index + 1}</strong> / ${vs.order.length} 題
        ${vs.inReview ? ' · <strong style="color:var(--rose);">錯題補救</strong>' : (vs.roundMode === 'extra' ? ' · 額外練習' : ' · 今日排程')}
      </span>
    </div>

    <div class="progress-bar"><div class="progress-fill" style="width:${progressPct}%"></div></div>

    <div class="mcq-card">
      <div class="mcq-meta">
        <span class="node-code">${escapeHtml(shortUnitLabel(item.unit))}</span>
        <span style="font-size:11.5px;color:var(--muted);">${escapeHtml((item.answers[0] || '').length)} 個字母</span>
      </div>

      <p style="font-size:16px;font-weight:700;margin:0 0 12px 0;color:#fde68a;line-height:1.5;">
        ${escapeHtml(item.zh)}
      </p>

      ${speakControlHtml({ buttonId: 'btnVocabSpeak', noteId: 'vocabSpeakNote' })}

      <div class="vocab-sentence" id="vocabSentenceBox"></div>

      ${blankWordObj.gloss ? `
        <div style="margin-top:10px;">
          <button class="btn btn-secondary btn-sm" id="btnToggleHint">
            ${vs.hintShown ? `💡 提示：${escapeHtml(blankWordObj.gloss)}` : '💡 顯示中文詞義提示（會記作有提示）'}
          </button>
        </div>
      ` : ''}

      <div style="display:flex;gap:8px;margin-top:14px;">
        <button class="btn btn-secondary btn-sm" id="btnVocabSkip" ${vs.awaitingNext ? 'disabled' : ''}>跳過</button>
        <button class="btn btn-primary btn-sm" style="flex:1;" id="btnVocabCheck">
          ${vs.awaitingNext ? '下一題 (Enter) →' : '檢查 (Enter) ↵'}
        </button>
      </div>

      ${vs.feedbackHtml ? `
        <div class="feedback-box ${vs.feedbackKind === 'ok' ? 'ok' : 'bad'}">
          ${vs.feedbackHtml}
          ${vs.scheduleEffect ? `<div class="cite-line">${escapeHtml(vs.scheduleEffect)}</div>` : ''}
        </div>
      ` : ''}
    </div>
  `;

  mountSpeakButton(document.getElementById('btnVocabSpeak'), {
    getText: () => speakText,
    noteEl: document.getElementById('vocabSpeakNote')
  });

  // Build the sentence. The blank is one underline per letter of answers[0],
  // inline with the other words (ssco-vocab-type letter-slot style).
  const sentBox = document.getElementById('vocabSentenceBox');
  activeLetterCells = [];
  activeBlankTemplate = String(item.answers[0] || '');

  item.words.forEach((w, idx) => {
    if (idx === item.blankIndex) {
      const row = document.createElement('span');
      row.className = 'vocab-letter-row';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', 'Type each letter');
      let wordGroup = document.createElement('span');
      wordGroup.className = 'vocab-letter-word';

      const flushGroup = () => {
        if (wordGroup.childNodes.length) {
          row.appendChild(wordGroup);
          wordGroup = document.createElement('span');
          wordGroup.className = 'vocab-letter-word';
        }
      };

      for (let ci = 0; ci < activeBlankTemplate.length; ci++) {
        const ch = activeBlankTemplate[ci];
        if (ch === ' ') {
          flushGroup();
          continue;
        }
        if (!/[A-Za-z0-9]/.test(ch)) {
          flushGroup();
          const p = document.createElement('span');
          p.className = 'vocab-punct';
          p.textContent = ch;
          row.appendChild(p);
          continue;
        }
        const slot = document.createElement('span');
        slot.className = 'vocab-letter-slot';
        const cell = document.createElement('input');
        cell.type = 'text';
        cell.maxLength = 1;
        cell.className = 'vocab-cell';
        cell.autocomplete = 'off';
        cell.autocapitalize = 'off';
        cell.spellcheck = false;
        cell.setAttribute('autocorrect', 'off');
        cell.setAttribute('inputmode', 'text');
        cell.setAttribute('enterkeyhint', 'done');
        cell.setAttribute('aria-label', 'Letter ' + (activeLetterCells.length + 1));
        cell.disabled = vs.locked;
        const myIdx = activeLetterCells.length;
        activeLetterCells.push(cell);
        slot.appendChild(cell);

        cell.addEventListener('input', (ev) => {
          let v = ev.target.value;
          if (v.length > 1) v = v.slice(-1);
          if (/\s/.test(v)) {
            ev.target.value = '';
            return;
          }
          ev.target.value = v;
          vs.typedDraft = getBlankValue();
          if (v && myIdx < activeLetterCells.length - 1) {
            activeLetterCells[myIdx + 1].focus();
            activeLetterCells[myIdx + 1].select();
          }
        });

        cell.addEventListener('keydown', (ev) => {
          if (ev.key === ' ' || ev.code === 'Space') {
            ev.preventDefault();
            if (myIdx < activeLetterCells.length - 1) {
              activeLetterCells[myIdx + 1].focus();
              activeLetterCells[myIdx + 1].select();
            }
            return;
          }
          if (ev.key === 'Backspace') {
            if (!cell.value && myIdx > 0) {
              ev.preventDefault();
              activeLetterCells[myIdx - 1].focus();
              activeLetterCells[myIdx - 1].value = '';
              vs.typedDraft = getBlankValue();
            }
            return;
          }
          if (ev.key === 'ArrowLeft' && myIdx > 0) {
            ev.preventDefault();
            activeLetterCells[myIdx - 1].focus();
            activeLetterCells[myIdx - 1].select();
            return;
          }
          if (ev.key === 'ArrowRight' && myIdx < activeLetterCells.length - 1) {
            ev.preventDefault();
            activeLetterCells[myIdx + 1].focus();
            activeLetterCells[myIdx + 1].select();
            return;
          }
          if (ev.key === 'Enter' && !ev.shiftKey) {
            ev.preventDefault();
            document.getElementById('btnVocabCheck').click();
          }
        });

        cell.addEventListener('paste', (ev) => {
          ev.preventDefault();
          const pasted = ((ev.clipboardData || window.clipboardData).getData('text') || '').trim();
          setBlankValue(pasted);
          vs.typedDraft = getBlankValue();
          const filled = Math.min(activeLetterCells.filter((c) => c.value).length, activeLetterCells.length - 1);
          if (activeLetterCells[filled]) activeLetterCells[filled].focus();
        });

        wordGroup.appendChild(slot);
      }
      flushGroup();
      row.addEventListener('pointerdown', (ev) => {
        if (vs.locked) return;
        const targetEl = ev.target;
        if (targetEl && targetEl.classList && targetEl.classList.contains('vocab-cell')) return;
        const target = activeLetterCells.find((c) => !c.disabled && !c.value) || activeLetterCells[0];
        if (!target) return;
        ev.preventDefault();
        target.focus();
        target.select();
      });
      sentBox.appendChild(row);
    } else {
      const sp = document.createElement('span');
      sp.className = 'vocab-word';
      sp.textContent = w.en || '';
      sentBox.appendChild(sp);
    }
  });

  if (vs.typedDraft) {
    setBlankValue(vs.typedDraft, vs.feedbackKind);
  }

  if (!vs.locked && activeLetterCells[0]) {
    requestAnimationFrame(() => {
      const firstEmpty = activeLetterCells.find((c) => !c.value) || activeLetterCells[0];
      firstEmpty.focus();
    });
  }

  // Global Enter support while awaitingNext (when inputs are disabled)
  const onWindowEnter = (ev) => {
    if (ev.key === 'Enter' && vs.screen === 'answer' && vs.awaitingNext) {
      ev.preventDefault();
      window.removeEventListener('keydown', onWindowEnter);
      advanceCard({ container, escapeHtml, showToast });
    }
  };
  if (vs.awaitingNext) {
    setTimeout(() => window.addEventListener('keydown', onWindowEnter, { once: true }), 60);
  }

  document.getElementById('btnVocabExitHome').addEventListener('click', () => {
    window.removeEventListener('keydown', onWindowEnter);
    vs.screen = 'home';
    renderVocabTab({ container, escapeHtml, showToast });
  });

  const btnHint = document.getElementById('btnToggleHint');
  if (btnHint) {
    btnHint.addEventListener('click', () => {
      vs.typedDraft = getBlankValue();
      vs.hintShown = true;
      renderVocabAnswerScreen({ container, escapeHtml, showToast });
    });
  }

  document.getElementById('btnVocabCheck').addEventListener('click', () => {
    window.removeEventListener('keydown', onWindowEnter);
    if (vs.awaitingNext) {
      advanceCard({ container, escapeHtml, showToast });
      return;
    }
    if (vs.locked) return;

    const userTyped = getBlankValue();
    vs.typedDraft = userTyped;
    vs.locked = true;
    const itemIdx = vs.order[vs.index];

    if (isCorrect(userTyped, item.answers)) {
      if (!vs.inReview) vs.correctCount += 1;
      vs.scheduleEffect = noteSchedule(item, 'correct');
      recordAttempt({ item, typed: userTyped, ok: true });
      vs.feedbackKind = 'ok';
      vs.feedbackHtml = `<strong>✅ 正確！</strong> <code>${escapeHtml(item.answers[0])}</code>`;
      setBlankValue(item.answers[0], 'ok');
      renderVocabAnswerScreen({ container, escapeHtml, showToast });
      setTimeout(() => {
        if (vs.screen === 'answer' && !vs.awaitingNext) {
          advanceCard({ container, escapeHtml, showToast });
        }
      }, 620);
    } else {
      if (!vs.missed.includes(itemIdx)) vs.missed.push(itemIdx);
      if (!vs.sessionMissed.includes(itemIdx)) vs.sessionMissed.push(itemIdx);
      vs.scheduleEffect = noteSchedule(item, 'incorrect');
      vs.answerRevealed = true;
      recordAttempt({ item, typed: userTyped, ok: false });

      const confused = findConfusedCard(userTyped, item);
      const confuseLine = confused
        ? `<div style="margin-top:6px;color:#fde68a;">⚠️ <strong>形近／鄰卡調亂提示：</strong>你打嘅 <code>${escapeHtml(userTyped.trim())}</code> 係另一張卡（${escapeHtml(confused.zh)}）嘅答案！</div>`
        : '';

      vs.feedbackKind = 'bad';
      vs.feedbackHtml = `
        <div><strong>❌ 未中</strong> · 你打咗：<code>${escapeHtml(userTyped.trim() || '（空白）')}</code></div>
        <div style="margin-top:4px;">正確答案：<strong style="color:var(--emerald);font-size:15px;">${escapeHtml(item.answers[0])}</strong></div>
        ${confuseLine}
      `;
      vs.awaitingNext = true;
      renderVocabAnswerScreen({ container, escapeHtml, showToast });
    }
  });

  document.getElementById('btnVocabSkip').addEventListener('click', () => {
    if (vs.locked || vs.awaitingNext) return;
    vs.locked = true;
    const itemIdx = vs.order[vs.index];
    if (!vs.missed.includes(itemIdx)) vs.missed.push(itemIdx);
    if (!vs.sessionMissed.includes(itemIdx)) vs.sessionMissed.push(itemIdx);
    vs.scheduleEffect = noteSchedule(item, 'skip');
    recordAttempt({ item, typed: '(skip)', ok: false });
    vs.typedDraft = item.answers[0] || '';
    vs.feedbackKind = 'bad';
    vs.feedbackHtml = `<div>⏭️ 已跳過 · 正確答案：<strong style="color:var(--emerald);font-size:15px;">${escapeHtml(item.answers[0])}</strong></div>`;
    vs.awaitingNext = true;
    renderVocabAnswerScreen({ container, escapeHtml, showToast });
  });
}

function advanceCard({ container, escapeHtml, showToast }) {
  vs.index += 1;
  resetCardFlags();
  renderVocabAnswerScreen({ container, escapeHtml, showToast });
}

function renderVocabDoneScreen({ container, escapeHtml, showToast }) {
  preparePracticeSpeech(null);
  const st = getVocabTodayStats();
  container.innerHTML = `
    <div class="hero-card" style="text-align:center;padding:24px 16px;">
      <div style="font-size:40px;margin-bottom:6px;">🎉</div>
      <h3 style="margin:0 0 6px 0;font-size:20px;">生字熱身完成！</h3>
      <div style="font-size:28px;font-weight:800;color:var(--emerald);margin:6px 0;">
        首次正確 ${vs.correctCount} / ${vs.mainTotal}
      </div>
      <p style="font-size:13px;color:var(--muted);margin:0 0 16px 0;">
        今日累計：${st.total} 試 · 正確 ${st.correct}（${st.rate}%）· 錯 ${st.wrong}
      </p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button class="btn btn-primary" id="btnDoneCopyVocab">📋 一鍵複製生字 v2.3 報告（貼給 Trainer）</button>
        ${vs.sessionMissed.length ? `
          <button class="btn btn-secondary" id="btnDoneRetryMissed">🔄 再練本輪錯過嘅 ${vs.sessionMissed.length} 個字</button>
        ` : ''}
        <button class="btn btn-secondary" id="btnDoneBackVocabHome">返回生字主頁</button>
      </div>
    </div>
  `;

  document.getElementById('btnDoneCopyVocab').addEventListener('click', async () => {
    const text = await buildVocabV23Report();
    try {
      await navigator.clipboard.writeText(text);
      showToast('已複製生字 App v2.3 報告！');
    } catch {
      showToast('請去「📋 戰報/雲」分頁複製');
    }
  });

  const btnRetry = document.getElementById('btnDoneRetryMissed');
  if (btnRetry) {
    btnRetry.addEventListener('click', () => {
      beginQueue(shuffle(vs.sessionMissed.slice()), 'extra');
      renderVocabTab({ container, escapeHtml, showToast });
    });
  }

  document.getElementById('btnDoneBackVocabHome').addEventListener('click', () => {
    vs.screen = 'home';
    renderVocabTab({ container, escapeHtml, showToast });
  });
}
