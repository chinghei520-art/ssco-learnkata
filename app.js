import {
  isPrivateCloudConfigured,
  loadLocalProgress,
  saveLocalProgress,
  createEmptyProgress,
  loadLocalSentenceProgress,
  saveLocalSentenceProgress,
  createEmptySentenceProgress,
  watchAuthState,
  signInWithGoogle,
  signOutGoogle,
  loadPack,
  loadSentencePack,
  saveSentencePack,
  loadVocabItems,
  saveVocabItemsToCloud,
  loadAiConfig,
  saveAiConfig,
  syncProgressCloud,
  syncSentenceProgressCloud,
  uploadPackToMyFirestore,
  loadAnkiDeck,
  saveAnkiDeck,
  loadAnkiSchedule,
  saveAnkiSchedule
} from './auth-sync.js';

import {
  DEFAULT_GEMINI_MODEL,
  normalizeModel,
  testGeminiConnection,
  aiSplitAndPolishParagraph,
  aiEvaluateSentenceAttempt
} from './gemini-ai.js';

import {
  DRILL_MODES,
  autoProofreadMtrText,
  splitParagraphIntoChunks,
  tokenizeSentence,
  renderCueHtml,
  gradeTypedSentence,
  getNextHintWord,
  getPassageMasterySummary,
  recordChunkPass
} from './sentences.js';

import {
  initVocabEngine,
  setVocabItems,
  getVocabItems,
  getVocabTodayStats,
  buildVocabV23Report,
  renderVocabTab
} from './vocab-tab.js';

import { mountSpeakButton, preparePracticeSpeech, speakControlHtml } from './speech.js';

import {
  ankiCounts,
  ankiEngine,
  applyAnkiGrade,
  emptyAnkiDeck,
  emptyAnkiSchedule,
  fallbackGradeButtons,
  formatInterval,
  importIntoDeck,
  parseAnkiImport,
  previewAnkiGrades
} from './anki.js';
import { renderAnkiTab } from './anki-tab.js';

const LETTERS = ['A', 'B', 'C', 'D'];

const state = {
  tab: 'vocab',             // vocab | sentences | roadmap | mixed | report | anki
  mixedSubTab: 'mix',       // mix | wrong
  trackFilter: 'all',       // all | A | B | todo
  pack: null,
  packSource: '',
  sentencePack: { packVersion: '1.0.0', updatedAt: '', passages: [] },
  sentenceSource: '',
  vocabSource: '',
  aiConfig: { apiKey: '', model: DEFAULT_GEMINI_MODEL, updatedAt: '' },
  aiBusy: false,
  user: null,
  progress: loadLocalProgress(),
  sentenceProg: loadLocalSentenceProgress(),
  activeModuleId: null,
  moduleStep: 'concepts',   // concepts | quiz
  quiz: null,               // { mode, title, moduleId, items, index, score, answered, selected }
  sentCatFilter: 'all',
  composerOpen: false,
  composerDraft: {
    code: '',
    title: '',
    rawText: '',
    appliedFixes: [],
    chunks: []
  },
  activePassageId: null,
  sentDrill: {
    mode: 'cloze',
    chunkIndex: 0,
    typed: '',
    result: null,
    aiResult: null,
    peekActive: false
  },
  ankiDeck: emptyAnkiDeck(),
  ankiSchedule: emptyAnkiSchedule(),
  ankiRevealed: false
};

let ankiRenderToken = 0;
let ankiGrading = false;

const appMain = document.getElementById('appMain');
const packSubtitle = document.getElementById('packSubtitle');
const modePill = document.getElementById('modePill');
const wrongTabLabel = document.getElementById('wrongTabLabel');
const toastEl = document.getElementById('toast');

function showToast(msg, duration = 2600) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.remove('show'), duration);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatHkt(iso) {
  try {
    return new Date(iso || Date.now()).toLocaleString('zh-HK', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch {
    return new Date().toISOString().slice(0, 16);
  }
}

function getModuleStatus(mod) {
  const rec = state.progress.modules[mod.id];
  if (!rec || !rec.attempts) return { key: 'todo', label: '未開' };
  const pct = rec.total ? Math.round((rec.bestScore / rec.total) * 100) : 0;
  if (pct >= 80) return { key: 'mastered', label: `已過關 ${pct}%` };
  return { key: 'in-progress', label: `進行中 ${pct}%` };
}

function getAllMcqs() {
  if (!state.pack) return [];
  return state.pack.modules.flatMap((m) =>
    m.mcqs.map((q) => ({ ...q, moduleId: m.id, moduleCode: m.code, moduleTitle: m.zhTitle }))
  );
}

function updateNavUI() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const isActive = !state.activeModuleId && btn.dataset.tab === state.tab;
    btn.classList.toggle('active', isActive);
  });
  const wc = state.progress.wrongIds.length;
  wrongTabLabel.textContent = wc > 0 ? `抽測(${wc})` : '抽測/錯題';
}

function persistProgress(opts = {}) {
  saveLocalProgress(state.progress, true);
  if (state.user) {
    syncProgressCloud(state.user, state.progress, opts);
  }
}

function persistSentenceProgress(opts = {}) {
  saveLocalSentenceProgress(state.sentenceProg, true);
  if (state.user) {
    syncSentenceProgressCloud(state.user, state.sentenceProg, opts);
  }
}

function startQuiz({ mode, title, moduleId = null, items }) {
  state.quiz = {
    mode,
    title,
    moduleId,
    items,
    index: 0,
    score: 0,
    answered: false,
    selected: null,
    finished: false
  };
  render();
}

function handleAnswer(optionIdx) {
  const qz = state.quiz;
  if (!qz || qz.answered) return;
  const item = qz.items[qz.index];
  qz.answered = true;
  qz.selected = optionIdx;
  const isCorrect = optionIdx === item.answerIndex;

  state.progress.totalAttempts += 1;
  if (isCorrect) {
    qz.score += 1;
    state.progress.totalCorrect += 1;
    state.progress.wrongIds = state.progress.wrongIds.filter((id) => id !== item.id);
  } else {
    if (!state.progress.wrongIds.includes(item.id)) {
      state.progress.wrongIds.push(item.id);
    }
    const trap = item.trapType || '一般';
    state.progress.trapMisses[trap] = (state.progress.trapMisses[trap] || 0) + 1;
  }

  persistProgress();
  render();
}

function handleNextQuestion() {
  const qz = state.quiz;
  if (!qz) return;
  if (qz.index + 1 < qz.items.length) {
    qz.index += 1;
    qz.answered = false;
    qz.selected = null;
    render();
    return;
  }

  qz.finished = true;
  if (qz.moduleId) {
    const prev = state.progress.modules[qz.moduleId] || { bestScore: 0, total: qz.items.length, attempts: 0 };
    state.progress.modules[qz.moduleId] = {
      ...prev,
      bestScore: Math.max(prev.bestScore || 0, qz.score),
      total: qz.items.length,
      attempts: (prev.attempts || 0) + 1,
      lastAt: new Date().toISOString()
    };
  }
  state.progress.history.unshift({
    at: new Date().toISOString(),
    label: qz.title,
    score: qz.score,
    total: qz.items.length
  });
  state.progress.history = state.progress.history.slice(0, 30);
  persistProgress();
  render();
}

function buildTrainerReport() {
  const mods = state.pack ? state.pack.modules : [];
  const mastered = mods.filter((m) => getModuleStatus(m).key === 'mastered');
  const inProg = mods.filter((m) => getModuleStatus(m).key === 'in-progress');
  const acc = state.progress.totalAttempts
    ? Math.round((state.progress.totalCorrect / state.progress.totalAttempts) * 100)
    : 0;

  const trapEntries = Object.entries(state.progress.trapMisses)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}×${v}`);

  const passages = (state.sentencePack && state.sentencePack.passages) || [];
  const sentMastered = passages.filter((p) => getPassageMasterySummary(p, state.sentenceProg).key === 'mastered');
  const vst = getVocabTodayStats();

  const lines = [
    `[My Learning Tool 戰報 | ${formatHkt()} HKT]`,
    `生字 FSRS：今日 ${vst.correct}/${vst.total} (${vst.rate}%)｜合併歷史 ${vst.allCount} 筆｜現役 ${getVocabItems().length} 卡`,
    `WI 題庫：${state.pack ? `${state.pack.packName} (${mods.length} 單元 / ${getAllMcqs().length} 題)` : '未載入'}`,
    `累計 MCQ：${state.progress.totalCorrect}/${state.progress.totalAttempts} (${acc}%)｜錯題本剩餘：${state.progress.wrongIds.length} 題`,
    `已過關 (≥80%)：${mastered.length ? mastered.map((m) => `${m.code}(${state.progress.modules[m.id].bestScore}/${state.progress.modules[m.id].total})`).join('、') : '未有'}`,
    `進行中：${inProg.length ? inProg.map((m) => `${m.code}(${state.progress.modules[m.id].bestScore}/${state.progress.modules[m.id].total})`).join('、') : '無'}`,
    `背句打字：已背熟 ${sentMastered.length}/${passages.length} 段｜累計句塊過關 ${state.sentenceProg.totalChunksTyped || 0} 次（全盲滿分 ${state.sentenceProg.totalBlindExact || 0} 次）`,
    `常見陷阱弱位：${trapEntries.length ? trapEntries.join('、') : '暫無錯題'}`,
    `最近紀錄：${state.progress.history.slice(0, 3).map((h) => `${h.label} ${h.score}/${h.total}`).join('；') || '未有'}`
  ];
  return lines.join('\n');
}

function renderAuthGate() {
  appMain.innerHTML = `
    <div class="auth-gate">
      <div style="font-size:36px;margin-bottom:8px;">🔒</div>
      <h2 style="margin:0 0 8px 0;font-size:18px;">私有生字、句庫與 WI 題庫已鎖定</h2>
      <p style="font-size:13px;color:var(--muted);margin:0 0 18px 0;">
        登入授權 Google 帳戶後，將自動同步你全部 1,138+ 筆生字 FSRS 紀錄、背句打字庫及私有 WI MCQ 題庫。
      </p>
      <button class="btn btn-primary" id="btnGoogleSignIn">使用 Google 帳戶登入</button>
    </div>
  `;
  document.getElementById('btnGoogleSignIn').addEventListener('click', async () => {
    try {
      await signInWithGoogle();
      showToast('登入成功，正在合併雲端紀錄…');
    } catch (e) {
      showToast('登入失敗：' + (e.message || e));
    }
  });
}

function renderRoadmap() {
  const mods = state.pack.modules;
  const masteredCount = mods.filter((m) => getModuleStatus(m).key === 'mastered').length;
  const totalMcqs = getAllMcqs().length;
  const acc = state.progress.totalAttempts
    ? Math.round((state.progress.totalCorrect / state.progress.totalAttempts) * 100)
    : 0;

  const countA = mods.filter((m) => m.track.includes('A')).length;
  const countB = mods.filter((m) => m.track.includes('B')).length;
  const countTodo = mods.filter((m) => getModuleStatus(m).key !== 'mastered').length;
  const filteredMods = mods.filter((m) => {
    if (state.trackFilter === 'A') return m.track.includes('A');
    if (state.trackFilter === 'B') return m.track.includes('B');
    if (state.trackFilter === 'todo') return getModuleStatus(m).key !== 'mastered';
    return true;
  });

  appMain.innerHTML = `
    <div class="hero-card">
      <div class="hero-top">
        <div>
          <p class="hero-title">Stage 1 核心＋廣度雙軌闖關地圖</p>
          <p class="hero-desc">先用 30 秒概念卡清界線，再用 4 選 1 陷阱 MCQ 過關（≥80% 解鎖綠燈）。</p>
        </div>
      </div>
      <div class="stats-row">
        <div class="stat-box">
          <div class="stat-num green">${masteredCount}/${mods.length}</div>
          <div class="stat-label">已過關單元</div>
        </div>
        <div class="stat-box">
          <div class="stat-num">${acc}%</div>
          <div class="stat-label">MCQ 累計準確率</div>
        </div>
        <div class="stat-box">
          <div class="stat-num rose">${state.progress.wrongIds.length}</div>
          <div class="stat-label">待清錯題</div>
        </div>
      </div>
    </div>

    <div class="filter-row">
      <button class="filter-chip ${state.trackFilter === 'all' ? 'active' : ''}" data-filter="all">全部 (${mods.length})</button>
      <button class="filter-chip ${state.trackFilter === 'A' ? 'active' : ''}" data-filter="A">A 軌核心 (${countA})</button>
      <button class="filter-chip ${state.trackFilter === 'B' ? 'active' : ''}" data-filter="B">B 軌廣度 (${countB})</button>
      <button class="filter-chip ${state.trackFilter === 'todo' ? 'active' : ''}" data-filter="todo">未過關 (${countTodo})</button>
    </div>

    <div class="section-label">顯示 ${filteredMods.length} / ${mods.length} 單元 · 共 ${totalMcqs} 條官方原文 MCQ</div>
    <div class="roadmap-list">
      ${filteredMods.map((m, idx) => {
        const st = getModuleStatus(m);
        const trackClass = m.track.includes('A') ? 'track-a' : 'track-b';
        return `
          <div class="node-card ${st.key}" data-mod="${m.id}">
            <div class="node-head">
              <div>
                <div class="node-code">#${idx + 1} · ${escapeHtml(m.code)}</div>
                <div class="node-title">${escapeHtml(m.zhTitle)}</div>
                <div class="node-en">${escapeHtml(m.title)}</div>
              </div>
              <span class="status-pill ${st.key}">${st.label}</span>
            </div>
            <div class="badges">
              <span class="pill ${trackClass}">${escapeHtml(m.track)}</span>
              <span class="pill">${escapeHtml(m.pack)}</span>
              <span class="pill">約 ${m.estimatedMin} 分鐘</span>
            </div>
            <div class="node-foot">
              <span>${m.concepts.length} 張概念卡 · ${m.mcqs.length} 條 MCQ</span>
              <span style="color:var(--primary);font-weight:700;">進入學習 →</span>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  appMain.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.trackFilter = chip.dataset.filter;
      render();
    });
  });

  appMain.querySelectorAll('.node-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.activeModuleId = card.dataset.mod;
      state.moduleStep = 'concepts';
      state.quiz = null;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function renderSentencesTab() {
  const passages = (state.sentencePack && state.sentencePack.passages) || [];

  if (state.activePassageId) {
    renderSentenceDrillView(passages);
    return;
  }

  preparePracticeSpeech(null);

  const masteredCount = passages.filter((p) => getPassageMasterySummary(p, state.sentenceProg).key === 'mastered').length;
  const categories = ['all', ...new Set(passages.map((p) => p.category || '自訂句子'))];
  const filtered = passages.filter((p) => state.sentCatFilter === 'all' || (p.category || '自訂句子') === state.sentCatFilter);

  const composerHtml = state.composerOpen ? `
    <div class="concept-card" style="border-color:var(--primary);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <strong style="font-size:15px;color:var(--primary);">✨ 貼入新英文段落（自動執錯字＋拆細句塊）</strong>
        <button class="btn btn-secondary btn-sm" id="btnCloseComposer">收起</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:8px;margin-bottom:8px;">
        <input class="custom-input" style="padding:9px 10px;font-size:13px;" id="inpPassCode" placeholder="編號（如 L1a 038）" value="${escapeHtml(state.composerDraft.code)}" />
        <input class="custom-input" style="padding:9px 10px;font-size:13px;" id="inpPassTitle" placeholder="標題（如 關鍵事故通報）" value="${escapeHtml(state.composerDraft.title)}" />
      </div>
      <textarea class="custom-input" rows="4" id="inpPassRaw" placeholder="直接貼入你想背嘅整段英文（甚至夾雜少少中文草稿都得）…">${escapeHtml(state.composerDraft.rawText)}</textarea>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
        <button class="btn btn-primary btn-sm" style="flex:1.3;" id="btnAiSplit" ${state.aiBusy ? 'disabled' : ''}>
          ${state.aiBusy ? '⏳ AI 執文拆句中…' : '🤖 AI 執文＋拆句＋寫廣東話提示'}
        </button>
        <button class="btn btn-secondary btn-sm" style="flex:1;" id="btnAutoSplit" ${state.aiBusy ? 'disabled' : ''}>🪄 離線快速拆句</button>
      </div>
      ${state.composerDraft.appliedFixes.length ? `
        <div class="trap-box" style="margin-top:10px;">
          ✅ <strong>已自動幫你執正 ${state.composerDraft.appliedFixes.length} 處常見筆誤：</strong>${escapeHtml(state.composerDraft.appliedFixes.join('、'))}
        </div>
      ` : ''}
      ${state.composerDraft.chunks.length ? `
        <div class="section-label" style="margin-top:12px;">已拆成 ${state.composerDraft.chunks.length} 個短句塊（可直接微調文字或中文提示）：</div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
          ${state.composerDraft.chunks.map((ch, idx) => `
            <div style="background:var(--surface-2);padding:10px;border-radius:10px;border:1px solid var(--border);">
              <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;">
                <input class="custom-input chunk-zh-inp" data-idx="${idx}" style="padding:6px 8px;font-size:12px;" placeholder="中文提示（全盲打時顯示）" value="${escapeHtml(ch.zh)}" />
                ${state.composerDraft.chunks.length > 1 ? `<button class="btn btn-danger btn-sm btn-del-chunk" data-idx="${idx}">刪</button>` : ''}
              </div>
              <textarea class="custom-input chunk-en-inp" data-idx="${idx}" rows="2" style="padding:7px 9px;font-size:13.5px;">${escapeHtml(ch.en)}</textarea>
            </div>
          `).join('')}
        </div>
        <button class="btn btn-primary" id="btnSavePassage">💾 儲存並同步至私有雲（即刻開練）</button>
      ` : ''}
    </div>
  ` : '';

  appMain.innerHTML = `
    <div class="hero-card">
      <div class="hero-top">
        <div>
          <p class="hero-title">✍️ 英文常用句塊分拆背誦館</p>
          <p class="hero-desc">將長段標準答案拆成 6–15 字短句塊，隨時切換「睇住打／挖空詞／首字母／全盲打」同「全段連打」。</p>
        </div>
      </div>
      <div class="stats-row">
        <div class="stat-box">
          <div class="stat-num green">${masteredCount}/${passages.length}</div>
          <div class="stat-label">已背熟段落</div>
        </div>
        <div class="stat-box">
          <div class="stat-num">${state.sentenceProg.totalChunksTyped || 0}</div>
          <div class="stat-label">句塊過關次</div>
        </div>
        <div class="stat-box">
          <div class="stat-num" style="color:var(--purple);">${state.sentenceProg.totalBlindExact || 0}</div>
          <div class="stat-label">全盲滿分次</div>
        </div>
      </div>
      ${!state.composerOpen ? `
        <button class="btn btn-primary" style="margin-top:14px;" id="btnOpenComposer">＋ 貼入新英文段落自動拆句</button>
      ` : ''}
    </div>

    ${composerHtml}

    ${!passages.length ? `
      <div class="empty-state">
        <div style="font-size:32px;margin-bottom:8px;">✍️</div>
        <strong style="color:var(--text);">雲端暫未載入預設句庫</strong>
        <p style="margin:6px 0 12px 0;">你可以直接撳上面「＋ 貼入新英文段落」，或者去「📋 戰報/雲」上傳預載句庫 JSON。</p>
      </div>
    ` : `
      <div class="filter-row">
        ${categories.map((cat) => `
          <button class="filter-chip ${state.sentCatFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">
            ${cat === 'all' ? `全部 (${passages.length})` : escapeHtml(cat)}
          </button>
        `).join('')}
      </div>

      <div class="roadmap-list">
        ${filtered.map((p, idx) => {
          const st = getPassageMasterySummary(p, state.sentenceProg);
          return `
            <div class="node-card ${st.key}" data-pid="${escapeHtml(p.id)}">
              <div class="node-head">
                <div>
                  <div class="node-code">#${idx + 1} · ${escapeHtml(p.code)}</div>
                  <div class="node-title">${escapeHtml(p.title)}</div>
                </div>
                <span class="status-pill ${st.key}">${escapeHtml(st.label)}</span>
              </div>
              <div class="badges">
                <span class="pill track-a">${escapeHtml(p.category || '自訂句子')}</span>
                <span class="pill">共 ${p.chunks.length} 個短句塊</span>
                ${p.isCustom ? `<span class="pill track-b">自訂段落</span>` : ''}
              </div>
              <div class="node-foot">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:72%;">${escapeHtml(p.chunks[0] ? p.chunks[0].en : '')}</span>
                <span style="color:var(--primary);font-weight:700;">開練 →</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  const btnOpen = document.getElementById('btnOpenComposer');
  if (btnOpen) {
    btnOpen.addEventListener('click', () => {
      state.composerOpen = true;
      render();
    });
  }

  const btnClose = document.getElementById('btnCloseComposer');
  if (btnClose) {
    btnClose.addEventListener('click', () => {
      state.composerOpen = false;
      render();
    });
  }

  const syncComposerInputs = () => {
    const cEl = document.getElementById('inpPassCode');
    const tEl = document.getElementById('inpPassTitle');
    const rEl = document.getElementById('inpPassRaw');
    if (cEl) state.composerDraft.code = cEl.value;
    if (tEl) state.composerDraft.title = tEl.value;
    if (rEl) state.composerDraft.rawText = rEl.value;
    appMain.querySelectorAll('.chunk-zh-inp').forEach((el) => {
      const i = Number(el.dataset.idx);
      if (state.composerDraft.chunks[i]) state.composerDraft.chunks[i].zh = el.value;
    });
    appMain.querySelectorAll('.chunk-en-inp').forEach((el) => {
      const i = Number(el.dataset.idx);
      if (state.composerDraft.chunks[i]) state.composerDraft.chunks[i].en = el.value;
    });
  };

  const btnSplit = document.getElementById('btnAutoSplit');
  if (btnSplit) {
    btnSplit.addEventListener('click', () => {
      syncComposerInputs();
      if (!state.composerDraft.rawText.trim()) {
        showToast('請先貼入英文段落');
        return;
      }
      const { cleaned, applied } = autoProofreadMtrText(state.composerDraft.rawText);
      const hasMultiLines = state.composerDraft.rawText.trim().includes('\n');
      const sourceForSplit = hasMultiLines
        ? state.composerDraft.rawText.split('\n').map((l) => autoProofreadMtrText(l).cleaned).filter(Boolean).join('\n')
        : cleaned;
      state.composerDraft.rawText = sourceForSplit;
      state.composerDraft.appliedFixes = applied;
      state.composerDraft.chunks = splitParagraphIntoChunks(sourceForSplit);
      render();
    });
  }

  const btnAiSplit = document.getElementById('btnAiSplit');
  if (btnAiSplit) {
    btnAiSplit.addEventListener('click', async () => {
      syncComposerInputs();
      if (!state.composerDraft.rawText.trim()) {
        showToast('請先貼入英文段落');
        return;
      }
      if (!state.aiConfig.apiKey) {
        showToast('請先去「📋 戰報/雲」貼入 Gemini API Key，或先用旁邊「🪄 離線快速拆句」', 3800);
        return;
      }
      state.aiBusy = true;
      render();
      try {
        const res = await aiSplitAndPolishParagraph({
          apiKey: state.aiConfig.apiKey,
          model: state.aiConfig.model || DEFAULT_GEMINI_MODEL,
          rawText: state.composerDraft.rawText
        });
        if (res.polishedFull) state.composerDraft.rawText = res.polishedFull;
        if (!state.composerDraft.title.trim() && res.suggestedTitle) {
          state.composerDraft.title = res.suggestedTitle;
        }
        state.composerDraft.appliedFixes = Array.isArray(res.appliedFixes) ? res.appliedFixes : [];
        state.composerDraft.chunks = Array.isArray(res.chunks) && res.chunks.length
          ? res.chunks
          : splitParagraphIntoChunks(state.composerDraft.rawText);
        showToast('🤖 AI 已執正英文並自動寫好每句廣東話提示！');
      } catch (e) {
        showToast(e.message || String(e), 4200);
      } finally {
        state.aiBusy = false;
        render();
      }
    });
  }

  appMain.querySelectorAll('.btn-del-chunk').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncComposerInputs();
      const idx = Number(btn.dataset.idx);
      state.composerDraft.chunks.splice(idx, 1);
      render();
    });
  });

  const btnSave = document.getElementById('btnSavePassage');
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      syncComposerInputs();
      const validChunks = state.composerDraft.chunks
        .map((c) => ({ zh: (c.zh || '').trim() || '自訂句塊', en: (c.en || '').trim() }))
        .filter((c) => c.en.length > 0);
      if (!validChunks.length) {
        showToast('請先拆句並確認至少有一句英文');
        return;
      }
      const newPassage = {
        id: 'custom-' + Date.now(),
        code: state.composerDraft.code.trim() || '自訂背句',
        category: '自訂句子',
        title: state.composerDraft.title.trim() || validChunks[0].en.slice(0, 34) + '…',
        note: state.composerDraft.appliedFixes.length
          ? `入庫時已自動修正：${state.composerDraft.appliedFixes.join('、')}`
          : '自訂貼入拆句段落',
        isCustom: true,
        chunks: validChunks
      };
      if (!state.sentencePack) state.sentencePack = { packVersion: '1.0.0', updatedAt: '', passages: [] };
      state.sentencePack.passages.unshift(newPassage);
      await saveSentencePack(state.user, state.sentencePack);

      state.composerOpen = false;
      state.composerDraft = { code: '', title: '', rawText: '', appliedFixes: [], chunks: [] };
      state.activePassageId = newPassage.id;
      state.sentDrill = { mode: 'cloze', chunkIndex: 0, typed: '', result: null, aiResult: null, peekActive: false };
      showToast('已儲存並同步到你嘅私有雲！');
      render();
    });
  }

  appMain.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.sentCatFilter = chip.dataset.cat;
      render();
    });
  });

  appMain.querySelectorAll('.node-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.activePassageId = card.dataset.pid;
      state.sentDrill = {
        mode: state.sentDrill.mode || 'cloze',
        chunkIndex: 0,
        typed: '',
        result: null,
        aiResult: null,
        peekActive: false
      };
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function renderSentenceDrillView(passages) {
  const passage = passages.find((p) => p.id === state.activePassageId);
  if (!passage) {
    state.activePassageId = null;
    render();
    return;
  }

  const sd = state.sentDrill;
  const isFull = sd.chunkIndex === -1;
  const activeChunk = isFull
    ? {
        zh: `全段連打挑戰（共 ${passage.chunks.length} 句塊連成一段）`,
        en: passage.chunks.map((c) => c.en).join(' ')
      }
    : passage.chunks[sd.chunkIndex] || passage.chunks[0];
  preparePracticeSpeech(activeChunk.en || '');

  const rec = (state.sentenceProg.passages && state.sentenceProg.passages[passage.id]) || { masteredChunks: {} };
  const targetTokens = tokenizeSentence(activeChunk.en);

  const liveTokens = tokenizeSentence(sd.typed);
  let liveMatched = 0;
  for (let i = 0; i < Math.min(targetTokens.length, liveTokens.length); i++) {
    if (targetTokens[i].core.toLowerCase() === liveTokens[i].core.toLowerCase()) liveMatched++;
    else break;
  }

  const cueHtml = renderCueHtml(activeChunk.en, sd.mode, escapeHtml, sd.peekActive);

  let aiFeedbackHtml = '';
  if (sd.aiResult) {
    const ar = sd.aiResult;
    aiFeedbackHtml = `
      <div class="feedback-box ${ar.passed ? 'ok' : 'bad'}" style="margin-top:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>🤖 AI 評核：${escapeHtml(ar.score)}／10（${ar.passed ? '✅ 意思過關' : '❌ 欠關鍵要點'}）</strong>
        </div>
        <div style="margin-top:6px;">${escapeHtml(ar.verdictZh || '')}</div>
        ${Array.isArray(ar.grammarFixes) && ar.grammarFixes.length ? `
          <ul style="margin:8px 0 0 0;padding-left:18px;font-size:12.5px;color:#fde68a;">
            ${ar.grammarFixes.map((fx) => `<li>${escapeHtml(fx)}</li>`).join('')}
          </ul>
        ` : ''}
        <div class="cite-line">官方參考句：${escapeHtml(activeChunk.en)}</div>
      </div>
    `;
  }

  let feedbackHtml = '';
  if (sd.result) {
    const r = sd.result;
    const modeIdx = DRILL_MODES.findIndex((m) => m.id === sd.mode);
    const nextHarderMode = modeIdx >= 0 && modeIdx + 1 < DRILL_MODES.length ? DRILL_MODES[modeIdx + 1] : null;
    const hasNextChunk = !isFull && sd.chunkIndex + 1 < passage.chunks.length;

    feedbackHtml = `
      <div class="feedback-box ${r.passed ? 'ok' : 'bad'}">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${r.passed ? '✅ 全句精準過關！' : `💪 已對 ${r.matchedWords} / ${r.totalWords} 字（${r.accuracy}%）— 睇紅字執返正`}</strong>
        </div>
        <div class="diff-wrap">
          ${r.diff.map((d) => {
            if (d.type === 'ok') return `<span class="diff-tok ok">${escapeHtml(d.target)}</span>`;
            if (d.type === 'case') return `<span class="diff-tok case" title="官方大小寫：${escapeHtml(d.target)}">${escapeHtml(d.target)}</span>`;
            if (d.type === 'missing') return `<span class="diff-tok missing">+ ${escapeHtml(d.target)}</span>`;
            return `<span class="diff-tok extra">${escapeHtml(d.typed)}</span>`;
          }).join('')}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">
          <button class="btn btn-secondary btn-sm" id="btnRetryChunk">🔄 重打呢句</button>
          ${r.passed && nextHarderMode ? `
            <button class="btn btn-secondary btn-sm" style="border-color:var(--primary);color:var(--primary);" id="btnLevelUpChunk">
              ⬆️ 升難度挑戰（${nextHarderMode.label}）
            </button>
          ` : ''}
          ${hasNextChunk ? `
            <button class="btn btn-primary btn-sm" style="flex:1;" id="btnNextChunk">下一句塊 (${sd.chunkIndex + 2}/${passage.chunks.length}) →</button>
          ` : (!isFull ? `
            <button class="btn btn-primary btn-sm" style="flex:1;" id="btnGoFullPara">🔗 挑戰全段連打 →</button>
          ` : `
            <button class="btn btn-primary btn-sm" style="flex:1;" id="btnBackLibraryDone">🎉 完成返回句庫</button>
          `)}
        </div>
      </div>
    `;
  }

  appMain.innerHTML = `
    <div class="back-row">
      <button class="btn btn-secondary btn-sm" id="btnBackSentences">← 返回句庫</button>
      <div style="display:flex;gap:6px;align-items:center;">
        <span style="font-size:12px;color:var(--muted);">${escapeHtml(passage.code)}</span>
        ${passage.isCustom ? `<button class="btn btn-danger btn-sm" id="btnDeleteCustomPassage">刪除此段</button>` : ''}
      </div>
    </div>

    <h2 style="margin:0 0 8px 0;font-size:17.5px;">${escapeHtml(passage.title)}</h2>
    ${passage.note ? `<div class="trap-box" style="margin:0 0 12px 0;">💡 ${escapeHtml(passage.note)}</div>` : ''}

    <div class="mode-grid" role="tablist" aria-label="難度切換">
      ${DRILL_MODES.map((m) => `
        <button class="mode-tab ${sd.mode === m.id ? 'active' : ''}" data-mode="${m.id}">
          ${m.label}
        </button>
      `).join('')}
    </div>

    <div class="chunk-dots">
      ${passage.chunks.map((_, idx) => {
        const best = rec.masteredChunks && rec.masteredChunks[idx];
        return `
          <button class="chunk-dot ${!isFull && sd.chunkIndex === idx ? 'active' : ''} ${best ? 'done' : ''}" data-cidx="${idx}">
            ${idx + 1}${best === 'blind' ? '★' : (best ? '✓' : '')}
          </button>
        `;
      }).join('')}
      <button class="chunk-dot ${isFull ? 'active' : ''} ${rec.fullBlindPassed ? 'done' : ''}" data-cidx="-1">
        🔗 全段連打
      </button>
    </div>

    <div class="mcq-card">
      <div class="mcq-meta">
        <span>${isFull ? '🔗 全段連打' : `句塊 ${sd.chunkIndex + 1} / ${passage.chunks.length}`}</span>
        <span id="liveWordCounter" style="color:var(--primary);font-weight:700;">前綴連續命中：${liveMatched} / ${targetTokens.length} 字</span>
      </div>

      <div style="font-size:13.5px;font-weight:700;color:#fde68a;">🎯 意思提示：${escapeHtml(activeChunk.zh)}</div>
      ${speakControlHtml({ buttonId: 'btnSentenceSpeak', noteId: 'sentenceSpeakNote' })}
      <div class="cue-box" id="cueBoxEl">${cueHtml}</div>

      <textarea
        class="type-input"
        id="sentenceTypeInput"
        rows="${isFull ? 5 : 3}"
        autocapitalize="sentences"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        placeholder="喺度打出上面句英文（按 Enter 即時核對）…"
      >${escapeHtml(sd.typed)}</textarea>

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;">
        <button class="btn btn-secondary btn-sm" id="btnHintWord">💡 提示下一字</button>
        ${sd.mode !== 'shadow' ? `<button class="btn btn-secondary btn-sm" id="btnPeek2s">👀 偷睇 2 秒</button>` : ''}
        <button class="btn btn-secondary btn-sm" style="border-color:var(--purple);color:var(--purple);" id="btnAiEvalSentence" ${state.aiBusy ? 'disabled' : ''}>
          ${state.aiBusy ? '⏳ AI 評分中…' : '🤖 AI 評意思'}
        </button>
        <button class="btn btn-primary btn-sm" style="flex:1;" id="btnCheckSentence">逐字核對 ↵</button>
      </div>

      ${aiFeedbackHtml}
      ${feedbackHtml}
    </div>
  `;

  const inputEl = document.getElementById('sentenceTypeInput');
  const counterEl = document.getElementById('liveWordCounter');

  mountSpeakButton(document.getElementById('btnSentenceSpeak'), {
    getText: () => activeChunk.en || '',
    noteEl: document.getElementById('sentenceSpeakNote')
  });

  if (inputEl && !sd.result) {
    inputEl.focus();
    const len = inputEl.value.length;
    try { inputEl.setSelectionRange(len, len); } catch (_) {}
  }

  document.getElementById('btnBackSentences').addEventListener('click', () => {
    state.activePassageId = null;
    render();
  });

  const btnDel = document.getElementById('btnDeleteCustomPassage');
  if (btnDel) {
    btnDel.addEventListener('click', async () => {
      if (!confirm('確定刪除此自訂段落？')) return;
      state.sentencePack.passages = state.sentencePack.passages.filter((p) => p.id !== passage.id);
      await saveSentencePack(state.user, state.sentencePack);
      state.activePassageId = null;
      showToast('已刪除自訂段落');
      render();
    });
  }

  appMain.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      sd.mode = btn.dataset.mode;
      sd.typed = inputEl ? inputEl.value : sd.typed;
      render();
    });
  });

  appMain.querySelectorAll('.chunk-dot').forEach((btn) => {
    btn.addEventListener('click', () => {
      sd.chunkIndex = Number(btn.dataset.cidx);
      sd.typed = '';
      sd.result = null;
      sd.aiResult = null;
      sd.peekActive = false;
      render();
    });
  });

  if (inputEl) {
    inputEl.addEventListener('input', () => {
      sd.typed = inputEl.value;
      const curTokens = tokenizeSentence(sd.typed);
      let m = 0;
      for (let i = 0; i < Math.min(targetTokens.length, curTokens.length); i++) {
        if (targetTokens[i].core.toLowerCase() === curTokens[i].core.toLowerCase()) m++;
        else break;
      }
      if (counterEl) {
        counterEl.textContent = `前綴連續命中：${m} / ${targetTokens.length} 字`;
      }
    });

    inputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        document.getElementById('btnCheckSentence').click();
      }
    });
  }

  document.getElementById('btnHintWord').addEventListener('click', () => {
    sd.typed = inputEl ? inputEl.value : sd.typed;
    const hint = getNextHintWord(activeChunk.en, sd.typed);
    if (!hint) {
      showToast('已經打齊全部字！撳「核對呢句」睇結果');
      return;
    }
    sd.typed = hint.updatedText;
    sd.result = null;
    render();
  });

  const btnPeek = document.getElementById('btnPeek2s');
  if (btnPeek) {
    btnPeek.addEventListener('click', () => {
      sd.typed = inputEl ? inputEl.value : sd.typed;
      sd.peekActive = true;
      render();
      clearTimeout(renderSentenceDrillView._peekTimer);
      renderSentenceDrillView._peekTimer = setTimeout(() => {
        sd.peekActive = false;
        render();
      }, 2200);
    });
  }

  document.getElementById('btnCheckSentence').addEventListener('click', () => {
    sd.typed = inputEl ? inputEl.value : sd.typed;
    if (!sd.typed.trim()) {
      showToast('請先輸入英文句子');
      return;
    }
    const res = gradeTypedSentence(activeChunk.en, sd.typed);
    sd.result = res;
    sd.aiResult = null;
    if (res.passed) {
      recordChunkPass(state.sentenceProg, passage.id, sd.chunkIndex, sd.mode, isFull, passage.chunks.length);
      persistSentenceProgress();
    }
    render();
  });

  const btnAiEval = document.getElementById('btnAiEvalSentence');
  if (btnAiEval) {
    btnAiEval.addEventListener('click', async () => {
      sd.typed = inputEl ? inputEl.value : sd.typed;
      if (!sd.typed.trim()) {
        showToast('請先輸入你嘅英文作答');
        return;
      }
      if (!state.aiConfig.apiKey) {
        showToast('請先去「📋 戰報/雲」貼入 Gemini API Key 即可啟用 AI 評意思！', 3600);
        return;
      }
      state.aiBusy = true;
      render();
      try {
        const aiRes = await aiEvaluateSentenceAttempt({
          apiKey: state.aiConfig.apiKey,
          model: state.aiConfig.model || DEFAULT_GEMINI_MODEL,
          targetEn: activeChunk.en,
          targetZh: activeChunk.zh,
          studentTyped: sd.typed
        });
        sd.aiResult = aiRes;
        sd.result = null;
        if (aiRes && aiRes.passed) {
          recordChunkPass(state.sentenceProg, passage.id, sd.chunkIndex, sd.mode, isFull, passage.chunks.length);
          persistSentenceProgress();
        }
      } catch (e) {
        showToast(e.message || String(e), 4200);
      } finally {
        state.aiBusy = false;
        render();
      }
    });
  }

  const btnRetry = document.getElementById('btnRetryChunk');
  if (btnRetry) {
    btnRetry.addEventListener('click', () => {
      sd.typed = '';
      sd.result = null;
      sd.aiResult = null;
      render();
    });
  }

  const btnLvl = document.getElementById('btnLevelUpChunk');
  if (btnLvl) {
    btnLvl.addEventListener('click', () => {
      const idx = DRILL_MODES.findIndex((m) => m.id === sd.mode);
      if (idx >= 0 && idx + 1 < DRILL_MODES.length) {
        sd.mode = DRILL_MODES[idx + 1].id;
      }
      sd.typed = '';
      sd.result = null;
      sd.aiResult = null;
      render();
    });
  }

  const btnNext = document.getElementById('btnNextChunk');
  if (btnNext) {
    btnNext.addEventListener('click', () => {
      sd.chunkIndex += 1;
      sd.typed = '';
      sd.result = null;
      sd.aiResult = null;
      render();
    });
  }

  const btnFull = document.getElementById('btnGoFullPara');
  if (btnFull) {
    btnFull.addEventListener('click', () => {
      sd.chunkIndex = -1;
      sd.typed = '';
      sd.result = null;
      sd.aiResult = null;
      render();
    });
  }

  const btnDone = document.getElementById('btnBackLibraryDone');
  if (btnDone) {
    btnDone.addEventListener('click', () => {
      state.activePassageId = null;
      render();
    });
  }
}

function renderModuleDetail() {
  const mod = state.pack.modules.find((m) => m.id === state.activeModuleId);
  if (!mod) {
    state.activeModuleId = null;
    render();
    return;
  }

  let bodyHtml = '';
  if (state.moduleStep === 'concepts') {
    const tableHtml = mod.compareTable ? `
      <div class="section-label">一頁橫向決策對比表</div>
      <div class="table-wrap">
        <table>
          <thead><tr>${mod.compareTable.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
          <tbody>
            ${mod.compareTable.rows.map((r) => `<tr>${(Array.isArray(r) ? r : r.cells || []).map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      </div>
    ` : '';

    bodyHtml = `
      ${mod.concepts.map((c) => `
        <div class="concept-card">
          <span class="concept-tag">${escapeHtml(c.tag)}</span>
          <h3>${escapeHtml(c.title)}</h3>
          <ul>${c.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>
          ${c.trapNote ? `<div class="trap-box">⚠️ <strong>考試陷阱：</strong>${escapeHtml(c.trapNote)}</div>` : ''}
          <div class="cite-line">原文出處：${escapeHtml(c.citation)}</div>
        </div>
      `).join('')}
      ${tableHtml}
      <button class="btn btn-primary" id="btnStartModQuiz">進入 ${mod.code} MCQ 闖關（${mod.mcqs.length} 題）→</button>
    `;
  } else {
    bodyHtml = renderQuizMarkup();
  }

  appMain.innerHTML = `
    <div class="back-row">
      <button class="btn btn-secondary btn-sm" id="btnBackRoadmap">← 返回路線圖</button>
      <span style="font-size:12px;color:var(--muted);">${escapeHtml(mod.source)}</span>
    </div>
    <h2 style="margin:0 0 12px 0;font-size:19px;">${escapeHtml(mod.code)}｜${escapeHtml(mod.zhTitle)}</h2>
    <div class="stepper">
      <button class="step-tab ${state.moduleStep === 'concepts' ? 'active' : ''}" id="tabStepConcepts">① 概念速覽卡</button>
      <button class="step-tab ${state.moduleStep === 'quiz' ? 'active' : ''}" id="tabStepQuiz">② MCQ 闖關</button>
    </div>
    ${bodyHtml}
  `;

  document.getElementById('btnBackRoadmap').addEventListener('click', () => {
    state.activeModuleId = null;
    state.quiz = null;
    render();
  });
  document.getElementById('tabStepConcepts').addEventListener('click', () => {
    state.moduleStep = 'concepts';
    state.quiz = null;
    render();
  });
  document.getElementById('tabStepQuiz').addEventListener('click', () => {
    state.moduleStep = 'quiz';
    startQuiz({
      mode: 'module',
      title: `${mod.code} MCQ`,
      moduleId: mod.id,
      items: mod.mcqs.map((q) => ({ ...q, moduleCode: mod.code }))
    });
  });

  const btnStart = document.getElementById('btnStartModQuiz');
  if (btnStart) {
    btnStart.addEventListener('click', () => {
      state.moduleStep = 'quiz';
      startQuiz({
        mode: 'module',
        title: `${mod.code} MCQ`,
        moduleId: mod.id,
        items: mod.mcqs.map((q) => ({ ...q, moduleCode: mod.code }))
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  bindQuizEvents();
}

function renderQuizMarkup() {
  const qz = state.quiz;
  if (!qz) return '';

  if (qz.finished) {
    const pct = Math.round((qz.score / qz.items.length) * 100);
    const passed = pct >= 80;
    return `
      <div class="hero-card" style="text-align:center;padding:24px 16px;">
        <div style="font-size:40px;margin-bottom:6px;">${passed ? '🎉' : '💪'}</div>
        <h3 style="margin:0 0 6px 0;font-size:20px;">${escapeHtml(qz.title)} 完成！</h3>
        <div style="font-size:32px;font-weight:800;color:${passed ? 'var(--emerald)' : 'var(--amber)'};margin:6px 0;">
          ${qz.score} / ${qz.items.length} (${pct}%)
        </div>
        <p style="font-size:13px;color:var(--muted);margin:0 0 18px 0;">
          ${passed ? '已達 ≥80% 過關線！答錯嘅題目已自動收入錯題本。' : '未達 80% 過關線，錯題已自動收入錯題本，建議睇返概念卡再挑機！'}
        </p>
        <div style="display:flex;gap:10px;">
          <button class="btn btn-secondary" style="flex:1;" id="btnQuizRetry">再練一次</button>
          <button class="btn btn-primary" style="flex:1;" id="btnQuizDone">完成返回</button>
        </div>
      </div>
    `;
  }

  const item = qz.items[qz.index];
  const progressPct = Math.round(((qz.index + (qz.answered ? 1 : 0)) / qz.items.length) * 100);
  const isCorrect = qz.answered && qz.selected === item.answerIndex;

  return `
    <div class="progress-bar"><div class="progress-fill" style="width:${progressPct}%"></div></div>
    <div class="mcq-card">
      <div class="mcq-meta">
        <span>第 ${qz.index + 1} / ${qz.items.length} 題 · ${escapeHtml(item.moduleCode || '')}</span>
        <span class="trap-pill">陷阱：${escapeHtml(item.trapType || '綜合')}</span>
      </div>
      <p class="mcq-q">${escapeHtml(item.question)}</p>
      <div class="options">
        ${item.options.map((opt, i) => {
          let cls = '';
          if (qz.answered) {
            if (i === item.answerIndex) cls = 'correct';
            else if (i === qz.selected) cls = 'wrong';
          }
          return `
            <button class="opt-btn ${cls}" data-opt="${i}" ${qz.answered ? 'disabled' : ''}>
              <span class="opt-letter">${LETTERS[i]}</span>
              <span>${escapeHtml(opt)}</span>
            </button>
          `;
        }).join('')}
      </div>
      ${qz.answered ? `
        <div class="feedback-box ${isCorrect ? 'ok' : 'bad'}">
          <strong>${isCorrect ? '✅ 答啱！' : `❌ 答錯（正確答案係 ${LETTERS[item.answerIndex]}）`}</strong>
          <div style="margin-top:6px;">${escapeHtml(item.explanationZh)}</div>
          <div class="cite-line">出處：${escapeHtml(item.citation)}</div>
        </div>
        <button class="btn btn-primary" style="margin-top:14px;" id="btnNextQ">
          ${qz.index + 1 < qz.items.length ? '下一題 →' : '睇成績結算 →'}
        </button>
      ` : ''}
    </div>
  `;
}

function bindQuizEvents() {
  appMain.querySelectorAll('.opt-btn').forEach((btn) => {
    btn.addEventListener('click', () => handleAnswer(Number(btn.dataset.opt)));
  });
  const nextBtn = document.getElementById('btnNextQ');
  if (nextBtn) nextBtn.addEventListener('click', handleNextQuestion);

  const retryBtn = document.getElementById('btnQuizRetry');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      const qz = state.quiz;
      startQuiz({ mode: qz.mode, title: qz.title, moduleId: qz.moduleId, items: qz.items });
    });
  }

  const doneBtn = document.getElementById('btnQuizDone');
  if (doneBtn) {
    doneBtn.addEventListener('click', () => {
      state.quiz = null;
      if (state.activeModuleId) state.activeModuleId = null;
      render();
    });
  }
}

function renderMixedAndWrongTab() {
  if (state.quiz && (state.quiz.mode === 'mixed' || state.quiz.mode === 'wrong')) {
    appMain.innerHTML = `
      <div class="back-row">
        <button class="btn btn-secondary btn-sm" id="btnAbortMixed">← 返回</button>
        <span style="font-size:12px;color:var(--muted);">${state.quiz.mode === 'wrong' ? '答啱即清出錯題本' : 'Stage 1 混合模擬'}</span>
      </div>
      ${renderQuizMarkup()}
    `;
    document.getElementById('btnAbortMixed').addEventListener('click', () => {
      state.quiz = null;
      render();
    });
    bindQuizEvents();
    return;
  }

  const all = getAllMcqs();
  const wrongItems = all.filter((q) => state.progress.wrongIds.includes(q.id));

  const subHeader = `
    <div class="stepper">
      <button class="step-tab ${state.mixedSubTab === 'mix' ? 'active' : ''}" id="btnSubMix">⚡ 混合 MCQ 抽測</button>
      <button class="step-tab ${state.mixedSubTab === 'wrong' ? 'active' : ''}" id="btnSubWrong">🎯 MCQ 錯題本 (${wrongItems.length})</button>
    </div>
  `;

  if (state.mixedSubTab === 'wrong') {
    appMain.innerHTML = `
      ${subHeader}
      ${!wrongItems.length ? `
        <div class="empty-state">
          <div style="font-size:34px;margin-bottom:8px;">✨</div>
          <strong style="color:var(--text);">MCQ 錯題本已清空！</strong>
          <p style="margin:6px 0 0 0;">繼續去 WI 路線開新單元，或者做一次混合 MCQ 抽測。</p>
        </div>
      ` : `
        <div class="hero-card">
          <p class="hero-title">🎯 MCQ 錯題清倉（${wrongItems.length} 題待清）</p>
          <p class="hero-desc">喺呢度答啱一次就會自動移出錯題本；答錯會繼續留低直至掌握。</p>
          <button class="btn btn-primary" style="margin-top:14px;" id="btnClearWrong">即時重練全部 ${wrongItems.length} 條錯題 →</button>
        </div>
        <div class="roadmap-list">
          ${wrongItems.map((q) => `
            <div class="concept-card" style="margin:0;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span class="node-code">${escapeHtml(q.moduleCode)}</span>
                <span class="trap-pill">${escapeHtml(q.trapType || '錯題')}</span>
              </div>
              <div style="font-size:13.5px;">${escapeHtml(q.question)}</div>
            </div>
          `).join('')}
        </div>
      `}
    `;
  } else {
    appMain.innerHTML = `
      ${subHeader}
      <div class="hero-card">
        <p class="hero-title">⚡ Stage 1 跨單元混合 MCQ 抽測</p>
        <p class="hero-desc">隨機打亂全部 ${state.pack.modules.length} 個單元，專練跨程序辨別力，防止分支撈亂。</p>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:16px;">
          <button class="btn btn-primary" id="btnStartMix8">開始 8 題速測（約 4 分鐘）</button>
          <button class="btn btn-secondary" id="btnStartMixAll">全庫 ${all.length} 題大抽測</button>
        </div>
      </div>
    `;
  }

  document.getElementById('btnSubMix').addEventListener('click', () => {
    state.mixedSubTab = 'mix';
    render();
  });
  document.getElementById('btnSubWrong').addEventListener('click', () => {
    state.mixedSubTab = 'wrong';
    render();
  });

  const shuffle = (arr) => [...arr].sort(() => Math.random() - 0.5);
  const btn8 = document.getElementById('btnStartMix8');
  if (btn8) {
    btn8.addEventListener('click', () => {
      startQuiz({ mode: 'mixed', title: '跨單元 8 題混合 MCQ', items: shuffle(all).slice(0, 8) });
    });
  }
  const btnAll = document.getElementById('btnStartMixAll');
  if (btnAll) {
    btnAll.addEventListener('click', () => {
      startQuiz({ mode: 'mixed', title: `全庫 ${all.length} 題混合 MCQ`, items: shuffle(all) });
    });
  }
  const btnClr = document.getElementById('btnClearWrong');
  if (btnClr) {
    btnClr.addEventListener('click', () => {
      startQuiz({ mode: 'wrong', title: '錯題清倉重練', items: wrongItems });
    });
  }
}

async function renderReportTab() {
  const reportText = buildTrainerReport();
  const vocabReportText = await buildVocabV23Report();
  const cloudEnabled = isPrivateCloudConfigured();

  appMain.innerHTML = `
    <div class="hero-card">
      <p class="hero-title">🔤 生字 App v2.3 進度報告（原裝格式直貼 Trainer）</p>
      <p class="hero-desc">100% 同舊版生字 App 一致（含 Google 帳戶合併總筆數、延遲獨立拼寫率、今日錯題及各單元正確率）。</p>
      <textarea class="report-box" id="vocabReportArea" readonly>${escapeHtml(vocabReportText)}</textarea>
      <button class="btn btn-primary" id="btnCopyVocabReportTab">複製生字 v2.3 報告</button>
    </div>

    <div class="hero-card">
      <p class="hero-title">📋 My Learning Tool 綜合戰報（MCQ ＋ 背句打字）</p>
      <p class="hero-desc">做完 WI MCQ 闖關或背句打字後可複製貼入對話。</p>
      <textarea class="report-box" id="reportArea" readonly>${escapeHtml(reportText)}</textarea>
      <button class="btn btn-secondary" style="width:100%;" id="btnCopyReport">複製綜合戰報</button>
    </div>

    <div class="hero-card">
      <p class="hero-title">🤖 Gemini AI 私密金鑰設定（手機電腦自動共用）</p>
      <p class="hero-desc" style="margin-bottom:10px;">
        條 Key <strong>絕對唔會放上 GitHub</strong>，只存喺你個人鎖死嘅 Firestore（<code>chinghei02@gmail.com</code> 專屬）。貼一次之後，手機登入同一個 Google 帳號就會自動啟用「AI 執文拆句寫廣東話提示」同「AI 評意思」！
      </p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <input
          type="password"
          class="custom-input"
          id="inpGeminiKey"
          style="padding:9px 11px;font-size:13px;"
          placeholder="貼入 AIza... 開頭嘅 Gemini API Key"
          value="${escapeHtml(state.aiConfig.apiKey || '')}"
        />
        <div style="display:flex;gap:8px;">
          <input
            class="custom-input"
            id="selGeminiModel"
            list="geminiModelList"
            style="padding:8px 10px;font-size:12.5px;flex:1;min-width:0;"
            placeholder="模型名稱"
            value="${escapeHtml(normalizeModel(state.aiConfig.model))}"
          />
          <datalist id="geminiModelList">
            <option value="gemini-3.5-flash-lite"></option>
            <option value="gemini-3.5-flash"></option>
          </datalist>
          <button class="btn btn-primary btn-sm" style="width:auto;padding:8px 14px;" id="btnSaveAiKey">💾 儲存同步</button>
          <button class="btn btn-secondary btn-sm" id="btnTestAiKey">🧪 測試</button>
        </div>
        <div style="font-size:11.5px;color:${state.aiConfig.apiKey ? 'var(--emerald)' : 'var(--muted)'};">
          狀態：${state.aiConfig.apiKey ? `✅ 已設定金鑰（尾四碼 …${escapeHtml(state.aiConfig.apiKey.slice(-4))}｜模型：${escapeHtml(normalizeModel(state.aiConfig.model))}）` : '未設定金鑰'}
        </div>
      </div>
    </div>

    <div class="hero-card">
      <p class="hero-title">🔒 私有雲端合併與詞庫同步狀態</p>
      <p class="hero-desc" style="margin-bottom:12px;">
        ${cloudEnabled
          ? (state.user
              ? `已登入：${escapeHtml(state.user.email)}｜生字庫：${getVocabItems().length} 卡（${escapeHtml(state.vocabSource)}）｜MCQ：${escapeHtml(state.packSource)}｜背句庫：${(state.sentencePack && state.sentencePack.passages ? state.sentencePack.passages.length : 0)} 段`
              : '未登入私有帳戶')
          : '現正使用「本機 MVP 模式」。'}
      </p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${cloudEnabled && state.user ? `
          <button class="btn btn-secondary btn-sm" id="btnSyncNow">🔄 立即同步雲端＋最新詞庫</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            上傳 MCQ 題庫 JSON
            <input type="file" id="packFileInput" accept=".json,application/json" style="display:none;" />
          </label>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            上傳背句庫 JSON
            <input type="file" id="sentPackFileInput" accept=".json,application/json" style="display:none;" />
          </label>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            匯入生字 vocab.json
            <input type="file" id="vocabFileInput" accept=".json,application/json" style="display:none;" />
          </label>
          <button class="btn btn-danger btn-sm" id="btnSignOut">登出</button>
        ` : ''}
        <button class="btn btn-danger btn-sm" id="btnResetProgress">重設 MCQ/背句進度</button>
      </div>
    </div>
  `;

  document.getElementById('btnCopyVocabReportTab').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(vocabReportText);
      showToast('已複製生字 v2.3 報告！');
    } catch {
      const ta = document.getElementById('vocabReportArea');
      ta.select();
      document.execCommand('copy');
      showToast('已複製生字 v2.3 報告！');
    }
  });

  document.getElementById('btnCopyReport').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      showToast('已複製綜合戰報！');
    } catch {
      const ta = document.getElementById('reportArea');
      ta.select();
      document.execCommand('copy');
      showToast('已複製綜合戰報！');
    }
  });

  document.getElementById('btnResetProgress').addEventListener('click', () => {
    if (!confirm('確定重設 WI MCQ 及背句打字進度？（注：你嘅 1,138+ 筆生字歷史紀錄同自訂句子唔會被刪除！）')) return;
    state.progress = createEmptyProgress();
    state.sentenceProg = createEmptySentenceProgress();
    persistProgress({ forceReset: true });
    persistSentenceProgress({ forceReset: true });
    showToast('已重設 MCQ 及背句進度（生字紀錄完好保留）');
    render();
  });

  const btnSaveKey = document.getElementById('btnSaveAiKey');
  if (btnSaveKey) {
    btnSaveKey.addEventListener('click', async () => {
      const apiKey = document.getElementById('inpGeminiKey').value.trim();
      const model = document.getElementById('selGeminiModel').value;
      state.aiConfig = await saveAiConfig(state.user, { apiKey, model });
      showToast(apiKey ? '✅ 已儲存金鑰並私密同步上雲端！' : '已清除金鑰');
      render();
    });
  }

  const btnTestKey = document.getElementById('btnTestAiKey');
  if (btnTestKey) {
    btnTestKey.addEventListener('click', async () => {
      const apiKey = document.getElementById('inpGeminiKey').value.trim();
      const model = document.getElementById('selGeminiModel').value;
      if (!apiKey) {
        showToast('請先貼入 API Key');
        return;
      }
      showToast('⏳ 正在測試 Gemini API 連線…');
      try {
        state.aiConfig = await saveAiConfig(state.user, { apiKey, model });
        const res = await testGeminiConnection(apiKey, model);
        showToast(`🎉 連線成功！${(res && res.greeting) || 'Gemini AI 已就緒'}`, 3500);
        render();
      } catch (e) {
        showToast('❌ ' + (e.message || e), 4500);
      }
    });
  }

  const btnSync = document.getElementById('btnSyncNow');
  if (btnSync) {
    btnSync.addEventListener('click', async () => {
      const [sentRes, vocabRes] = await Promise.all([
        loadSentencePack(state.user),
        loadVocabItems(state.user)
      ]);
      if (sentRes.sentencePack) state.sentencePack = sentRes.sentencePack;
      if (vocabRes.items.length) {
        setVocabItems(vocabRes.items);
        state.vocabSource = vocabRes.source;
      }
      state.progress = await syncProgressCloud(state.user, state.progress);
      state.sentenceProg = await syncSentenceProgressCloud(state.user, state.sentenceProg);
      showToast(`同步完成！生字庫共 ${getVocabItems().length} 題`);
      render();
    });
  }

  const fileInput = document.getElementById('packFileInput');
  if (fileInput) {
    fileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const json = JSON.parse(await file.text());
        if (!Array.isArray(json.modules)) throw new Error('缺少 modules');
        await uploadPackToMyFirestore(state.user, json);
        state.pack = json;
        state.packSource = 'firestore';
        showToast(`已上傳 ${json.modules.length} 個 MCQ 單元！`);
        render();
      } catch (e) {
        showToast('上傳失敗：' + (e.message || e));
      }
    });
  }

  const sentFileInput = document.getElementById('sentPackFileInput');
  if (sentFileInput) {
    sentFileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const json = JSON.parse(await file.text());
        if (!Array.isArray(json.passages)) throw new Error('缺少 passages');
        const customExisting = ((state.sentencePack && state.sentencePack.passages) || []).filter((p) => p.isCustom);
        const newIds = new Set(json.passages.map((p) => p.id));
        const mergedPassages = [
          ...customExisting.filter((p) => !newIds.has(p.id)),
          ...json.passages
        ];
        state.sentencePack = { ...json, passages: mergedPassages };
        await saveSentencePack(state.user, state.sentencePack);
        state.sentenceSource = 'firestore';
        showToast(`已上傳並合併 ${mergedPassages.length} 段背句庫！`);
        render();
      } catch (e) {
        showToast('句庫上傳失敗：' + (e.message || e));
      }
    });
  }

  const vocabFileInput = document.getElementById('vocabFileInput');
  if (vocabFileInput) {
    vocabFileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const items = JSON.parse(await file.text());
        if (!Array.isArray(items) || !items.length) throw new Error('vocab.json 格式唔正確');
        setVocabItems(items);
        await saveVocabItemsToCloud(state.user, items);
        state.vocabSource = 'firestore';
        showToast(`已更新 ${items.length} 題生字庫並備份至私有雲！`);
        render();
      } catch (e) {
        showToast('生字庫匯入失敗：' + (e.message || e));
      }
    });
  }

  const btnOut = document.getElementById('btnSignOut');
  if (btnOut) {
    btnOut.addEventListener('click', async () => {
      await signOutGoogle();
      state.user = null;
      state.pack = null;
      render();
    });
  }
}

async function refreshAnki(user) {
  const [deckRes, schedRes] = await Promise.all([
    loadAnkiDeck(user),
    loadAnkiSchedule(user)
  ]);
  const prevId = ankiCounts(state.ankiDeck.cards, state.ankiSchedule, Date.now()).queue[0]?.id || '';
  state.ankiDeck = deckRes.deck;
  state.ankiSchedule = schedRes.schedule;
  const nextId = ankiCounts(state.ankiDeck.cards, state.ankiSchedule, Date.now()).queue[0]?.id || '';
  if (prevId !== nextId) state.ankiRevealed = false;
}

async function importAnkiText(text) {
  const parsed = parseAnkiImport(text);
  if (!parsed.ok) {
    showToast(parsed.error, 3600);
    return;
  }
  if (!parsed.deck.cards.length) {
    showToast('搵唔到卡片', 3200);
    return;
  }
  state.ankiDeck = importIntoDeck(state.ankiDeck, parsed.deck, new Date().toISOString());
  state.ankiRevealed = false;
  const saved = await saveAnkiDeck(state.user, state.ankiDeck);
  const cloudNote = saved.cloud === 'failed' ? '。私有雲暫時同步唔到，已存本機' : '';
  showToast(`已匯入，而家共 ${state.ankiDeck.cards.length} 張${cloudNote}`, 3600);
  render();
}

async function gradeAnki(grade) {
  if (ankiGrading || !state.ankiRevealed) return;
  const card = ankiCounts(state.ankiDeck.cards, state.ankiSchedule, Date.now()).queue[0];
  if (!card) return;
  ankiGrading = true;
  try {
    const fsrs = await ankiEngine();
    if (!fsrs) {
      showToast('排程元件未載入');
      return;
    }
    const now = Date.now();
    state.ankiSchedule = applyAnkiGrade(state.ankiSchedule, card.id, grade, now, fsrs);
    state.ankiRevealed = false;
    const saved = await saveAnkiSchedule(state.user, state.ankiSchedule);
    if (saved.cloud === 'failed') showToast('排程已存本機，私有雲暫時同步唔到', 3600);
    render();
  } catch (err) {
    showToast('排程失敗：' + (err.message || err));
  } finally {
    ankiGrading = false;
  }
}

async function renderAnki(token) {
  const now = Date.now();
  const counts = ankiCounts(state.ankiDeck.cards, state.ankiSchedule, now);
  const card = counts.queue[0] || null;
  let buttons = [];
  if (card && state.ankiRevealed) {
    try {
      const fsrs = await ankiEngine();
      if (token !== ankiRenderToken || state.tab !== 'anki') return;
      buttons = fsrs ? previewAnkiGrades(state.ankiSchedule, card.id, Date.now(), fsrs) : fallbackGradeButtons();
    } catch (err) {
      console.warn('Anki preview failed', err);
      buttons = fallbackGradeButtons();
    }
  }
  if (token !== ankiRenderToken || state.tab !== 'anki') return;
  renderAnkiTab({
    container: appMain,
    view: {
      deckName: state.ankiDeck.deckName,
      total: state.ankiDeck.cards.length,
      counts,
      card,
      revealed: !!(card && state.ankiRevealed),
      buttons,
      nextLabel: counts.nextDueAt ? formatInterval(counts.nextDueAt - Date.now()) : ''
    },
    onReveal: () => {
      if (state.ankiRevealed) return;
      state.ankiRevealed = true;
      render();
    },
    onGrade: (grade) => {
      void gradeAnki(grade);
    },
    onImport: (text) => {
      void importAnkiText(text);
    }
  });
}

function render() {
  ankiRenderToken += 1;
  updateNavUI();

  if (isPrivateCloudConfigured() && !state.user) {
    preparePracticeSpeech(null);
    modePill.textContent = '私有鎖定';
    modePill.classList.add('private');
    packSubtitle.textContent = '請先登入 Google 帳戶';
    renderAuthGate();
    return;
  }

  if (!state.pack && (state.tab === 'roadmap' || state.tab === 'mixed')) {
    preparePracticeSpeech(null);
    if (isPrivateCloudConfigured() && state.user && state.packSource === 'empty-cloud') {
      appMain.innerHTML = `
        <div class="auth-gate">
          <div style="font-size:36px;margin-bottom:8px;">☁️</div>
          <h2 style="margin:0 0 8px 0;font-size:18px;">私有雲暫未有 WI MCQ 題庫</h2>
          <label class="btn btn-primary" style="cursor:pointer;">
            揀選 pack-mvp.json 上傳至私有雲
            <input type="file" id="firstUploadInput" accept=".json,application/json" style="display:none;" />
          </label>
        </div>
      `;
      document.getElementById('firstUploadInput').addEventListener('change', async (ev) => {
        const file = ev.target.files && ev.target.files[0];
        if (!file) return;
        try {
          const json = JSON.parse(await file.text());
          await uploadPackToMyFirestore(state.user, json);
          state.pack = json;
          state.packSource = 'firestore';
          showToast(`成功上傳 ${json.modules.length} 個單元！`);
          render();
        } catch (e) {
          showToast('上傳失敗：' + (e.message || e), 6000);
        }
      });
      return;
    }
    appMain.innerHTML = `<div class="empty-state">正在載入題庫…</div>`;
    return;
  }

  const sentCount = (state.sentencePack && state.sentencePack.passages) ? state.sentencePack.passages.length : 0;
  const vocabCount = getVocabItems().length;
  packSubtitle.textContent = `${vocabCount} 生字 · ${sentCount} 背句 · ${state.pack ? state.pack.modules.length : 0} WI 單元`;

  if (isPrivateCloudConfigured()) {
    modePill.textContent = state.packSource === 'offline-cache' ? '離線快取' : '私有雲已鎖';
    modePill.classList.add('private');
  } else {
    modePill.textContent = '本機 MVP';
    modePill.classList.remove('private');
  }

  if (state.activeModuleId) {
    preparePracticeSpeech(null);
    renderModuleDetail();
    return;
  }

  if (state.tab === 'vocab') {
    renderVocabTab({
      container: appMain,
      escapeHtml,
      showToast,
      onRefreshAppbot: async () => {
        const res = await loadVocabItems(state.user);
        setVocabItems(res.items);
        state.vocabSource = res.source;
        render();
      }
    });
  } else if (state.tab === 'sentences') {
    renderSentencesTab();
  } else if (state.tab === 'roadmap') {
    preparePracticeSpeech(null);
    renderRoadmap();
  } else if (state.tab === 'mixed') {
    preparePracticeSpeech(null);
    renderMixedAndWrongTab();
  } else if (state.tab === 'anki') {
    preparePracticeSpeech(null);
    void renderAnki(ankiRenderToken);
  } else {
    preparePracticeSpeech(null);
    renderReportTab();
  }
}

// Bottom nav events
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeModuleId = null;
    state.activePassageId = null;
    state.quiz = null;
    state.tab = btn.dataset.tab;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

// The voice picker writes this device first, then asks for the same
// private ai_config sync as the saved Gemini key. No re-render: practice
// stays on the sentence that is already on screen.
window.addEventListener('learnkata-tts-voice', (ev) => {
  const ttsVoice = ev && ev.detail ? ev.detail.ttsVoice : '';
  if (!ttsVoice) return;
  saveAiConfig(state.user, { ttsVoice }).then((cfg) => {
    state.aiConfig = { ...state.aiConfig, ...cfg, model: normalizeModel(cfg.model) };
  }).catch((err) => {
    console.warn('TTS voice sync skipped:', err);
  });
});

// Register PWA service worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Bootstrap
async function boot() {
  initVocabEngine({
    onChange: () => {
      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (state.tab === 'vocab' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        render();
      }
    }
  });

  await watchAuthState(async (user) => {
    state.user = user;
    try {
      const [packRes, sentRes, vocabRes, aiCfg] = await Promise.all([
        loadPack(user),
        loadSentencePack(user),
        loadVocabItems(user),
        loadAiConfig(user)
      ]);
      state.pack = packRes.pack;
      state.packSource = packRes.source;
      state.aiConfig = { ...aiCfg, model: normalizeModel(aiCfg.model) };
      if (sentRes.sentencePack) {
        state.sentencePack = sentRes.sentencePack;
        state.sentenceSource = sentRes.source;
      }
      if (vocabRes.items.length) {
        setVocabItems(vocabRes.items);
        state.vocabSource = vocabRes.source;
      }
      if (user) {
        const [p1, p2] = await Promise.all([
          syncProgressCloud(user, state.progress),
          syncSentenceProgressCloud(user, state.sentenceProg)
        ]);
        state.progress = p1;
        state.sentenceProg = p2;
      }
      try {
        await refreshAnki(user);
      } catch (err) {
        console.warn('Anki load skipped', err);
      }
    } catch (e) {
      appMain.innerHTML = `<div class="empty-state">載入失敗：${escapeHtml(e.message)}</div>`;
      return;
    }
    render();
  });
}

// Auto-pull latest cloud progress when switching back to the app on iPhone or Mac
document.addEventListener('visibilitychange', async () => {
  const tag = document.activeElement ? document.activeElement.tagName : '';
  if (document.visibilityState === 'visible' && state.user && !state.quiz && !state.activePassageId && tag !== 'INPUT' && tag !== 'TEXTAREA') {
    const [p1, p2, sPack, vRes] = await Promise.all([
      syncProgressCloud(state.user, state.progress),
      syncSentenceProgressCloud(state.user, state.sentenceProg),
      loadSentencePack(state.user),
      loadVocabItems(state.user)
    ]);
    state.progress = p1;
    state.sentenceProg = p2;
    if (sPack && sPack.sentencePack) state.sentencePack = sPack.sentencePack;
    if (vRes && vRes.items.length) setVocabItems(vRes.items);
    try {
      await refreshAnki(state.user);
    } catch (err) {
      console.warn('Anki refresh skipped', err);
    }
    render();
  }
});

boot();
