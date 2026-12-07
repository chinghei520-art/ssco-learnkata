import {
  isPrivateCloudConfigured,
  loadLocalProgress,
  saveLocalProgress,
  createEmptyProgress,
  watchAuthState,
  signInWithGoogle,
  signOutGoogle,
  loadPack,
  syncProgressCloud,
  uploadPackToMyFirestore
} from './auth-sync.js';

const LETTERS = ['A', 'B', 'C', 'D'];

const state = {
  tab: 'roadmap',           // roadmap | mixed | wrong | report
  trackFilter: 'all',       // all | A | B | todo
  pack: null,
  packSource: '',
  user: null,
  progress: loadLocalProgress(),
  activeModuleId: null,
  moduleStep: 'concepts',   // concepts | quiz
  quiz: null                // { mode, title, moduleId, items, index, score, answered, selected }
};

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
    btn.classList.toggle('active', !state.activeModuleId && btn.dataset.tab === state.tab);
  });
  const wc = state.progress.wrongIds.length;
  wrongTabLabel.textContent = wc > 0 ? `錯題 (${wc})` : '錯題本';
}

function persistProgress(opts = {}) {
  saveLocalProgress(state.progress, true);
  if (state.user) {
    syncProgressCloud(state.user, state.progress, opts);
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
    // Remove from wrong bank if answered correctly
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

  // Quiz finished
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

  const lines = [
    `[WI Learning Tool 戰報 | ${formatHkt()} HKT]`,
    `題庫：${state.pack ? `${state.pack.packName} (${mods.length} 單元 / ${getAllMcqs().length} 題)` : '未載入'}`,
    `累計 MCQ：${state.progress.totalCorrect}/${state.progress.totalAttempts} (${acc}%)｜錯題本剩餘：${state.progress.wrongIds.length} 題`,
    `已過關 (≥80%)：${mastered.length ? mastered.map((m) => `${m.code}(${state.progress.modules[m.id].bestScore}/${state.progress.modules[m.id].total})`).join('、') : '未有'}`,
    `進行中：${inProg.length ? inProg.map((m) => `${m.code}(${state.progress.modules[m.id].bestScore}/${state.progress.modules[m.id].total})`).join('、') : '無'}`,
    `常見陷阱弱位：${trapEntries.length ? trapEntries.join('、') : '暫無錯題'}`,
    `最近紀錄：${state.progress.history.slice(0, 3).map((h) => `${h.label} ${h.score}/${h.total}`).join('；') || '未有'}`
  ];
  return lines.join('\n');
}

function renderAuthGate() {
  appMain.innerHTML = `
    <div class="auth-gate">
      <div style="font-size:36px;margin-bottom:8px;">🔒</div>
      <h2 style="margin:0 0 8px 0;font-size:18px;">私有題庫已鎖定</h2>
      <p style="font-size:13px;color:var(--muted);margin:0 0 18px 0;">
        為保障港鐵內部手冊／WI 保密，本頁不含任何公開題庫。請登入授權 Google 帳戶下載並快取私有題庫。
      </p>
      <button class="btn btn-primary" id="btnGoogleSignIn">使用 Google 帳戶登入</button>
    </div>
  `;
  document.getElementById('btnGoogleSignIn').addEventListener('click', async () => {
    try {
      await signInWithGoogle();
      showToast('登入成功，正在載入私有題庫…');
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

function renderMixedTab() {
  if (state.quiz && state.quiz.mode === 'mixed') {
    appMain.innerHTML = `
      <div class="back-row">
        <button class="btn btn-secondary btn-sm" id="btnAbortMixed">← 結束小測</button>
        <span style="font-size:12px;color:var(--muted);">Stage 1 混合模擬</span>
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
  appMain.innerHTML = `
    <div class="hero-card">
      <p class="hero-title">⚡ Stage 1 跨單元混合 MCQ 抽測</p>
      <p class="hero-desc">隨機打亂全部 6 個單元（附例、CMP、人手、L&E、擅闖路軌、EMU 車門），專練跨程序辨別力，防止分支撈亂。</p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-top:16px;">
        <button class="btn btn-primary" id="btnStartMix8">開始 8 題速測（約 4 分鐘）</button>
        <button class="btn btn-secondary" id="btnStartMixAll">全庫 ${all.length} 題大抽測</button>
      </div>
    </div>
  `;

  const shuffle = (arr) => [...arr].sort(() => Math.random() - 0.5);
  document.getElementById('btnStartMix8').addEventListener('click', () => {
    startQuiz({ mode: 'mixed', title: '跨單元 8 題混合 MCQ', items: shuffle(all).slice(0, 8) });
  });
  document.getElementById('btnStartMixAll').addEventListener('click', () => {
    startQuiz({ mode: 'mixed', title: `全庫 ${all.length} 題混合 MCQ`, items: shuffle(all) });
  });
}

function renderWrongTab() {
  if (state.quiz && state.quiz.mode === 'wrong') {
    appMain.innerHTML = `
      <div class="back-row">
        <button class="btn btn-secondary btn-sm" id="btnAbortWrong">← 返回錯題本</button>
        <span style="font-size:12px;color:var(--muted);">答啱即清出錯題本</span>
      </div>
      ${renderQuizMarkup()}
    `;
    document.getElementById('btnAbortWrong').addEventListener('click', () => {
      state.quiz = null;
      render();
    });
    bindQuizEvents();
    return;
  }

  const all = getAllMcqs();
  const wrongItems = all.filter((q) => state.progress.wrongIds.includes(q.id));

  if (!wrongItems.length) {
    appMain.innerHTML = `
      <div class="empty-state">
        <div style="font-size:34px;margin-bottom:8px;">✨</div>
        <strong style="color:var(--text);">錯題本已清空！</strong>
        <p style="margin:6px 0 0 0;">繼續去路線圖開新單元，或者做一次混合 MCQ 抽測。</p>
      </div>
    `;
    return;
  }

  appMain.innerHTML = `
    <div class="hero-card">
      <p class="hero-title">🎯 錯題清倉（${wrongItems.length} 題待清）</p>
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
  `;

  document.getElementById('btnClearWrong').addEventListener('click', () => {
    startQuiz({ mode: 'wrong', title: '錯題清倉重練', items: wrongItems });
  });
}

function renderReportTab() {
  const reportText = buildTrainerReport();
  const cloudEnabled = isPrivateCloudConfigured();

  appMain.innerHTML = `
    <div class="hero-card">
      <p class="hero-title">📋 一鍵複製戰報貼給 SSCO Trainer</p>
      <p class="hero-desc">做完 MCQ 闖關後，撳下面複製貼入 SSCO Trainer 對話，兩邊進度自動接軌。</p>
      <textarea class="report-box" id="reportArea" readonly>${escapeHtml(reportText)}</textarea>
      <button class="btn btn-primary" id="btnCopyReport">複製戰報</button>
    </div>

    <div class="hero-card">
      <p class="hero-title">🔒 私有 Google 登入與離線快取狀態</p>
      <p class="hero-desc" style="margin-bottom:12px;">
        ${cloudEnabled
          ? (state.user ? `已登入：${escapeHtml(state.user.email)}（題庫來源：${escapeHtml(state.packSource)}，已快取支援地鐵離線使用）` : '未登入私有帳戶')
          : '現正使用「本機 MVP 模式」（直接讀取本機題庫）。部署出街給 iPhone 用時，填入 firebase-config.js 即可啟用單人 Google 登入鎖死。'}
      </p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${cloudEnabled && state.user ? `
          <button class="btn btn-secondary btn-sm" id="btnSyncNow">立即同步雲端</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            揀選 JSON 題庫上傳至私有雲
            <input type="file" id="packFileInput" accept=".json,application/json" style="display:none;" />
          </label>
          <button class="btn btn-danger btn-sm" id="btnSignOut">登出</button>
        ` : ''}
        <button class="btn btn-danger btn-sm" id="btnResetProgress">重設本機進度</button>
      </div>
    </div>
  `;

  document.getElementById('btnCopyReport').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      showToast('已複製戰報！可直接貼給 SSCO Trainer');
    } catch {
      const ta = document.getElementById('reportArea');
      ta.select();
      document.execCommand('copy');
      showToast('已複製戰報！');
    }
  });

  document.getElementById('btnResetProgress').addEventListener('click', () => {
    if (!confirm('確定清除所有本機及雲端闖關紀錄同錯題本？')) return;
    state.progress = createEmptyProgress();
    persistProgress({ forceReset: true });
    showToast('已重設進度並同步雲端');
    render();
  });

  const btnSync = document.getElementById('btnSyncNow');
  if (btnSync) {
    btnSync.addEventListener('click', async () => {
      state.progress = await syncProgressCloud(state.user, state.progress);
      showToast('已同雲端同步');
      render();
    });
  }

  const fileInput = document.getElementById('packFileInput');
  if (fileInput) {
    fileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (!Array.isArray(json.modules)) throw new Error('JSON 格式唔正確（缺少 modules）');
        await uploadPackToMyFirestore(state.user, json);
        state.pack = json;
        state.packSource = 'firestore';
        showToast(`已安全上傳 ${json.modules.length} 個單元至你嘅私有 Firestore！`);
        render();
      } catch (e) {
        showToast('上傳失敗：' + (e.message || e));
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

function render() {
  updateNavUI();

  if (isPrivateCloudConfigured() && !state.user) {
    modePill.textContent = '私有鎖定';
    modePill.classList.add('private');
    packSubtitle.textContent = '請先登入 Google 帳戶';
    renderAuthGate();
    return;
  }

  if (!state.pack) {
    if (isPrivateCloudConfigured() && state.user && state.packSource === 'empty-cloud') {
      appMain.innerHTML = `
        <div class="auth-gate">
          <div style="font-size:36px;margin-bottom:8px;">☁️</div>
          <h2 style="margin:0 0 8px 0;font-size:18px;">私有雲暫未有題庫</h2>
          <p style="font-size:13px;color:var(--muted);margin:0 0 18px 0;">
            已登入 <strong>${escapeHtml(state.user.email)}</strong>。請喺 Mac 揀選本機 <code>data/pack-mvp.json</code> 上傳一次，之後 iPhone 登入就會自動下載並離線快取！
          </p>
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

  packSubtitle.textContent = `${state.pack.modules.length} 單元 · ${getAllMcqs().length} 題官方原文`;
  if (isPrivateCloudConfigured()) {
    modePill.textContent = state.packSource === 'offline-cache' ? '離線快取' : '私有雲已鎖';
    modePill.classList.add('private');
  } else {
    modePill.textContent = '本機 MVP';
    modePill.classList.remove('private');
  }

  if (state.activeModuleId) {
    renderModuleDetail();
    return;
  }

  if (state.tab === 'roadmap') renderRoadmap();
  else if (state.tab === 'mixed') renderMixedTab();
  else if (state.tab === 'wrong') renderWrongTab();
  else renderReportTab();
}

// Bottom nav events
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeModuleId = null;
    state.quiz = null;
    state.tab = btn.dataset.tab;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

// Register PWA service worker for offline MTR rides
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Bootstrap
async function boot() {
  await watchAuthState(async (user) => {
    state.user = user;
    try {
      const { pack, source } = await loadPack(user);
      state.pack = pack;
      state.packSource = source;
      if (user) {
        state.progress = await syncProgressCloud(user, state.progress);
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
  if (document.visibilityState === 'visible' && state.user && !state.quiz) {
    state.progress = await syncProgressCloud(state.user, state.progress);
    render();
  }
});

boot();
